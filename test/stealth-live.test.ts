// Stealth on a machine's pages, the way the app opens them (PP-625): `browser_open machine:` makes a `PiBrowser` over a
// `SessionEngine` (one session's view of the place's engine) over the `MachineEngine`. The view did not pass on the
// engine's `stealth()` nor `keepsWindow`, so on build #584 every machine's page was a Pixel 8 (the phone's emulation),
// with no preload and no hand's input, while the tests and `scripts/stealth-detectors.ts`, which used the machine's
// engine itself, passed. Here: the same three, with this computer as the machine.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { MachineEngine, stopScript } from "../src/server/browser/machine-engine.ts";
import type { StealthOptions } from "../src/server/browser/page.ts";
import { type BrowserEngine, PiBrowser } from "../src/server/browser/pi-browser.ts";
import { SessionEngine, TabOwners } from "../src/server/browser/session-engine.ts";
import { findBrowser } from "./support/browser/discovery.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;

const PAGE = `<!doctype html><title>Who</title><body><script>
const worker = new Worker("/worker.js");
worker.onmessage = (event) => { document.body.dataset.worker = event.data; };
</script></body>`;
const WORKER = "postMessage(navigator.userAgent);";

let server: Server;
let base = "";

before(async () => {
    server = createServer((request, response) => {
        const worker = request.url === "/worker.js";

        response.writeHead(200, { "Content-Type": worker ? "text/javascript" : "text/html" });
        response.end(worker ? WORKER : PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
    server?.closeAllConnections();
    server?.close();
});

/** This computer as a machine, its home a folder of the test's. */
function localMachine() {
    const home = mkdtempSync(join(tmpdir(), "pi-stealth-live-"));
    const run = (script: string): Promise<{ code: number; out: string }> =>
        new Promise((resolve) => {
            const child = spawn("sh", ["-c", script], { env: { ...process.env, HOME: home } });
            let out = "";

            child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
            child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
            child.on("close", (code) => resolve({ code: code ?? 1, out }));
        });

    return {
        run,
        access: {
            name: "box",
            home,
            run,
            writeFile: async (path: string, bytes: Uint8Array) => {
                mkdirSync(dirname(path), { recursive: true });
                writeFileSync(path, bytes);
            },
            forward: async (remote: number) => ({ port: remote, close: () => {} }),
        },
    };
}

test("a session's view of an engine passes on its stealth and whether it keeps its window (PP-625)", async () => {
    const stealth: StealthOptions = { asIs: true };
    const asked: string[] = [];
    const engine = { stealth: async (tab: string) => (asked.push(tab), stealth), keepsWindow: true } as unknown as BrowserEngine;
    const view = new SessionEngine(engine, "machine:box", 7, new TabOwners(undefined));

    assert.equal(await view.stealth("tab-1"), stealth);
    // The tab goes on to the engine: the phone's stealth is per tab (PP-620).
    assert.deepEqual(asked, ["tab-1"]);
    assert.equal(view.keepsWindow, true);

    const plain = new SessionEngine({} as unknown as BrowserEngine, "phone", 7, new TabOwners(undefined));

    assert.equal(await plain.stealth("tab-1"), undefined);
    assert.equal(plain.keepsWindow, false);
});

test("with Chrome: a machine's page opened as the app opens it has the computer's own identity, not a phone's; its worker says the same (PP-625)", real, async () => {
    const machine = localMachine();
    const logs: string[] = [];
    const engine = new MachineEngine(machine.access, { stealth: () => true, log: (line) => logs.push(line) });
    // As the app's `#makeBrowser` makes it for `browser_open machine:`.
    const browser = new PiBrowser({
        engine: new SessionEngine(engine, "machine:box", 1, new TabOwners(undefined)),
        place: "machine:box",
        where: "box",
        session: 1,
        size: "phone",
        changed: () => {},
        frame: () => {},
        log: (line) => logs.push(line),
    });

    try {
        await browser.open(1, `${base}/`);

        type Seen = { ua: string; platform: string; touch: number; webdriver: boolean; worker: string | undefined };
        // What browser_eval may read of the navigator (not its userAgentData).
        const read = async (): Promise<Seen> => {
            const answer = await browser.evaluate(
                1,
                "({ ua: navigator.userAgent, platform: navigator.platform, touch: navigator.maxTouchPoints, webdriver: navigator.webdriver, worker: document.body.dataset.worker })",
                false,
            );

            assert.ok(!("withheld" in answer));

            return JSON.parse(answer.json) as Seen;
        };
        let seen = await read();

        for (const until = Date.now() + 5000; seen.worker === undefined && Date.now() < until; ) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            seen = await read();
        }

        assert.doesNotMatch(seen.ua, /Android|Mobile|Pixel/, `not a phone: ${seen.ua}`);
        assert.doesNotMatch(seen.ua, /HeadlessChrome/, seen.ua);
        assert.equal(seen.touch, 0, "no touch screen");
        assert.match(seen.platform, process.platform === "darwin" ? /^MacIntel$/ : process.platform === "win32" ? /^Win32$/ : /^Linux/);
        assert.equal(seen.webdriver, false);
        assert.equal(seen.worker, seen.ua, "the worker says what the page says");
        assert.deepEqual(
            logs.filter((line) => /stealth/i.test(line)),
            [],
            "stealth said nothing went wrong",
        );
    } finally {
        await browser.close().catch(() => {});
        await machine.run(stopScript());
    }
});
