// PP-635: the network recorder on real browsers, before and after. Not part of `npm test`: run on a machine with Chrome
// (devbox-01), `node test/perf/network-recorder.ts`. A shop page on 127.0.0.1 (no other network) calls its API with
// fetch and XHR (a GET with a token in its query, a POST with a body and an Authorization header) and loads a script
// and a picture. On two of Pi's browser's engines, as the app makes them:
//   machine   MachineEngine: Chrome started by the launch script, reached through the "forward" (here, its own port)
//   attached  AttachedEngine: a Chrome pi-phone did not start, with its DevTools port, reached by its browser endpoint
// each once with the setting off (before: browser_network refuses; Pi has the page only) and once on (after: the
// snapshot's line, the API calls listed, one read with its body). It prints what Pi would be told, and checks that no
// token, cookie or key value shows. The phone's WebView is the third engine: the same page connection (DevTools over
// the app's socket), measured on the phone itself.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AttachedEngine, connectBrowser } from "../../src/server/browser/attached-engine.ts";
import { MachineEngine } from "../../src/server/browser/machine-engine.ts";
import { type BrowserEngine, PiBrowser } from "../../src/server/browser/pi-browser.ts";
import { SessionEngine, TabOwners } from "../../src/server/browser/session-engine.ts";

const TOKEN = "tok_9f8e7d6c5b4a39281706f5e4d3c2b1a0";
const COOKIE = "sid=cookie-secret-123";
const KEY = "key-abcdef0123456789";

const SHOP = `<!doctype html><title>Shop</title><h1>Shop</h1><ul id="items"></ul><img src="/logo.png" alt="">
<script src="/app.js"></script>`;
const APP = `document.cookie = ${JSON.stringify(COOKIE)};
fetch('/api/items?page=2&q=shoes&access_token=${TOKEN}').then(r => r.json()).then(items => {
  document.getElementById('items').innerHTML = items.map(i => '<li>' + i.name + '</li>').join('');
});
const x = new XMLHttpRequest(); x.open('POST', '/api/cart'); x.setRequestHeader('Authorization', 'Bearer ${TOKEN}');
x.setRequestHeader('x-api-key', '${KEY}'); x.setRequestHeader('content-type', 'application/json');
x.send(JSON.stringify({ sku: 'shoe-42', qty: 1 }));`;

function serve(): Promise<Server> {
    const server = createServer((request, response) => {
        const path = (request.url ?? "/").split("?")[0];

        if (path === "/") {
            response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            response.end(SHOP);
        } else if (path === "/app.js") {
            response.writeHead(200, { "content-type": "text/javascript" });
            response.end(APP);
        } else if (path === "/api/items") {
            response.writeHead(200, { "content-type": "application/json", "set-cookie": "session=set-cookie-secret-456" });
            response.end(JSON.stringify([{ id: 1, name: "Runner" }, { id: 2, name: "Trail" }]));
        } else if (path === "/api/cart") {
            response.writeHead(201, { "content-type": "application/json" });
            response.end(JSON.stringify({ cart: "c-1", items: 1, access_token: TOKEN }));
        } else if (path === "/logo.png") {
            response.writeHead(200, { "content-type": "image/png" });
            response.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
        } else {
            response.writeHead(404);
            response.end();
        }
    });

    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const run = (home: string) => (script: string): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => {
        const child = spawn("sh", ["-c", script], { env: { ...process.env, HOME: home } });
        let out = "";

        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.on("close", (code) => resolve({ code: code ?? 1, out }));
    });

const owners = new TabOwners(undefined);

function machine(home: string): { engine: BrowserEngine; chrome: MachineEngine } {
    const chrome = new MachineEngine({
        name: "devbox",
        home,
        run: run(home),
        writeFile: async (path, bytes) => {
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, bytes);
        },
        forward: async (remote) => ({ port: remote, close: () => {} }),
    });

    return { engine: new SessionEngine(chrome, "machine:devbox", 1, owners), chrome };
}

async function attached(): Promise<{ engine: BrowserEngine; chrome: ChildProcess }> {
    const profile = mkdtempSync(join(tmpdir(), "pp635-attach-"));
    const binary = process.env.CHROME ?? "google-chrome";
    const chrome = spawn(binary, ["--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", ...(process.env.PI_CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore" });
    const file = join(profile, "DevToolsActivePort");
    const until = Date.now() + 20_000;
    let lines: string[] = [];

    while (Date.now() < until) {
        try {
            lines = readFileSync(file, "utf8").split("\n");

            if (lines.length >= 2 && lines[1] !== "") {
                break;
            }
        } catch {
            // Not written yet.
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const port = Number(lines[0]);
    const endpoint = await connectBrowser(port, lines[1]);
    const engine = new AttachedEngine({
        name: "devbox",
        home: tmpdir(),
        writeFile: async () => {},
        forward: { port, close: () => {} },
        endpoint,
        remotePort: port,
        label: "a Chrome of the owner's",
        session: 1,
        owners,
        ownerKey: `attach:${endpoint.id}`,
        own: false,
    });

    return { engine, chrome };
}

/** What Pi is told on one engine, with the setting off and then on. */
async function measure(name: string, engine: BrowserEngine, base: string): Promise<{ name: string; ok: boolean }> {
    let on = false;
    const browser = new PiBrowser({ engine, place: name, where: "devbox", session: 1, changed: () => {}, frame: () => {}, log: (line) => console.error(`  log: ${line}`), network: () => on, redact: (text) => text });
    const leaks: string[] = [];
    const told: string[] = [];
    const tell = (text: string) => {
        told.push(text);

        for (const secret of [TOKEN, "cookie-secret-123", "set-cookie-secret-456", KEY, '"qty"']) {
            if (text.includes(secret)) {
                leaks.push(secret);
            }
        }
    };

    try {
        console.log(`\n=== ${name}: ${engine.label}`);
        console.log("--- before (browser.network off)");
        await browser.open(1, `${base}/`);
        await new Promise((resolve) => setTimeout(resolve, 500));

        const before = await browser.snapshot(1);

        console.log(before.split("\n").slice(0, 4).join("\n"));
        console.log(before.includes("Network:") ? "snapshot: has a Network line (wrong)" : "snapshot: no Network line");
        await browser.network(1, "list").then(
            () => console.log("browser_network: answered (wrong)"),
            (error: Error) => console.log(`browser_network: ${error.message.slice(0, 90)}…`),
        );

        console.log("--- after (browser.network on)");
        const started = Date.now();

        on = true;
        await browser.networkChanged();
        await browser.open(1, `${base}/`);
        await new Promise((resolve) => setTimeout(resolve, 800));

        const snapshot = await browser.snapshot(1);
        const line = snapshot.split("\n").find((each) => each.startsWith("Network:")) ?? "(no Network line)";

        tell(snapshot);
        console.log(`snapshot: ${line}`);

        const list = await browser.network(1, "list");

        tell(list);
        console.log(list);

        const apis = await browser.network(1, "list", { api: true });

        tell(apis);
        console.log(`\nlist api:true\n${apis}`);

        const cart = /\n(\d+) \| POST \| \/api\/cart/.exec(apis)?.[1];
        const items = /\n(\d+) \| GET \| \/api\/items/.exec(apis)?.[1];

        for (const seq of [cart, items]) {
            if (seq !== undefined) {
                const got = await browser.network(1, "get", { seq: Number(seq), body: true });

                tell(got);
                console.log(`\nget ${seq} body:true\n${got}`);
            }
        }

        console.log(`\n${Date.now() - started} ms with Network on; leaks: ${leaks.length === 0 ? "none" : leaks.join(", ")}`);

        return { name, ok: leaks.length === 0 && line.startsWith("Network:") && cart !== undefined && items !== undefined };
    } finally {
        await browser.close().catch(() => {});
    }
}

const server = await serve();
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const results: { name: string; ok: boolean }[] = [];
const home = mkdtempSync(join(tmpdir(), "pp635-home-"));

try {
    const onMachine = machine(home);

    try {
        results.push(await measure("machine", onMachine.engine, base));
    } finally {
        // Its Chrome stops (a session's close leaves the machine's Chrome running for the others).
        await onMachine.chrome.close();
    }

    const { engine, chrome } = await attached();

    try {
        results.push(await measure("attached", engine, base));
    } finally {
        chrome.kill();
    }
} finally {
    server.close();
}

console.log(`\n${results.map((each) => `${each.name}: ${each.ok ? "ok" : "FAILED"}`).join("\n")}`);
process.exit(results.every((each) => each.ok) ? 0 : 1);
