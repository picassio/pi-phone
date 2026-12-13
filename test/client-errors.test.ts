// Errors the web app did not catch (PP-606): the page (web/index.html) sends each `error` and `unhandledrejection` to
// `POST /api/client-errors`, at most 10 a page and each once; the server writes them to server.log with the time, who
// and where, its secrets redacted, each field cut, at most 20 a person in 10 minutes. Only people signed in may send.
import { cleanUpAll, openApp, owner, scriptedModel, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { runInNewContext } from "node:vm";
import { ClientErrorLog, CLIENT_ERRORS } from "../src/server/client-errors.ts";
import { createHandler } from "../src/server/http.ts";

const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const person = { id: "u1", name: "Tuan", role: "owner" as const };

test("an error is one line with the time, who, the page and where, then its stack indented; secrets redacted", () => {
    const written: string[] = [];
    const log = new ClientErrorLog((text) => written.push(text), (text) => text.replaceAll("sk-ant-secret", "[secret ANTHROPIC]"), () => T0);

    log.take(person, {
        kind: "error",
        message: "TypeError: cannot read 'rows' of undefined (key sk-ant-secret)",
        source: "http://127.0.0.1:8787/transcript.js",
        line: 812,
        column: 9,
        page: "/s/993",
        stack: "TypeError: cannot read 'rows'\n    at draw (transcript.js:812:9)\n    at render (app.js:20:1)",
    });
    assert.deepEqual(written, [
        "pi-phone web: 2026-12-07T10:00:00.000Z an uncaught error in Tuan's page /s/993: TypeError: cannot read 'rows' of undefined (key [secret ANTHROPIC]) (at http://127.0.0.1:8787/transcript.js:812:9)\n" +
            "    TypeError: cannot read 'rows'\n    at draw (transcript.js:812:9)\n    at render (app.js:20:1)\n",
    ]);
});

test("fields are cut, and a rejection without a stack is one line", () => {
    const written: string[] = [];
    const log = new ClientErrorLog((text) => written.push(text), (text) => text, () => T0);

    log.take(person, { kind: "rejection", message: "x".repeat(5000), page: "/" });
    assert.equal(written.length, 1);
    assert.match(written[0]!, /^pi-phone web: \S+ an unhandled rejection in Tuan's page \/: x+…\n$/);
    assert.equal(written[0]!.match(/x/g)!.length, CLIENT_ERRORS.cut.message);
    assert.throws(() => log.take(person, { kind: "other", message: "m" }), /error or rejection/);
    assert.throws(() => log.take(person, { kind: "error" }), /message/);
});

test("past 20 a person in 10 minutes the rest are counted, and the next logged line says how many", () => {
    const written: string[] = [];
    let now = T0;
    const log = new ClientErrorLog((text) => written.push(text), (text) => text, () => now);

    for (let n = 0; n < CLIENT_ERRORS.perWindow + 3; n++) {
        log.take(person, { kind: "error", message: `e${n}`, page: "/" });
    }

    assert.equal(written.length, CLIENT_ERRORS.perWindow);
    now += CLIENT_ERRORS.windowMs;
    log.take(person, { kind: "error", message: "later", page: "/" });
    assert.match(written.at(-1)!, /: later \(3 errors before this one not logged: more than 20 in 10 minutes\)\n$/);
});

let app: App;
let server: Server;
let base: string;

before(async () => {
    app = await openApp(scriptedModel());
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => cleanUpAll(() => server.closeAllConnections(), () => server.close(), () => app.close()));

test("the owner's page posts one, and it is in the log; nobody signed in cannot", async () => {
    // With a random part: a value of words and digits alone is not hidden in output (PP-657).
    const secret = "demo-pass-Xq7vT9wK4m-secret";

    app.secrets.set("DEMO_PW", { value: secret, description: "the demo's password" });
    const body = JSON.stringify({ kind: "error", message: `boom ${secret}`, page: "/s/4" });
    const headers = { "content-type": "application/json", "x-pocket": "1" };
    const stderr = process.stderr.write.bind(process.stderr);
    const written: string[] = [];

    process.stderr.write = ((text: string) => (written.push(String(text)), true)) as typeof process.stderr.write;

    try {
        const anonymous = await fetch(`${base}/api/client-errors`, { method: "POST", headers, body });

        assert.equal(anonymous.status, 401);
        const signedIn = await fetch(`${base}/api/client-errors`, {
            method: "POST",
            headers: { ...headers, authorization: `Bearer ${app.config.ownerToken}` },
            body,
        });

        assert.equal(signedIn.status, 200);
    } finally {
        process.stderr.write = stderr;
    }

    const line = written.find((each) => each.startsWith("pi-phone web: "));

    assert.match(line ?? "", new RegExp(`an uncaught error in ${owner(app).name}'s page /s/4: boom `));
    assert.equal(line?.includes(secret), false, "the secret is redacted");
    assert.match(line ?? "", /boom \[secret DEMO_PW\]/);
});

/** The page's reporter, run on a stand-in window: what it would post. */
function pageReporter() {
    const html = readFileSync(join(import.meta.dirname, "../web/index.html"), "utf8");
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!).find((each) => each.includes("api/client-errors"));

    assert.ok(script, "index.html has the reporter");
    const listeners: Record<string, (event: unknown) => void> = {};
    const posted: { url: string; init: { method: string; headers: Record<string, string>; body: string; keepalive: boolean } }[] = [];

    class ErrorEvent {
        message: string;
        filename: string;
        lineno: number;
        colno: number;
        error: Error;

        constructor(message: string, filename: string, lineno: number, colno: number, error: Error) {
            this.message = message;
            this.filename = filename;
            this.lineno = lineno;
            this.colno = colno;
            this.error = error;
        }
    }

    runInNewContext(script, {
        addEventListener: (type: string, listener: (event: unknown) => void) => (listeners[type] = listener),
        fetch: (url: string, init: never) => (posted.push({ url, init }), Promise.resolve({})),
        location: { pathname: "/s/993" },
        ErrorEvent,
        JSON,
        String,
    });

    return { listeners, posted, ErrorEvent };
}

test("the page sends each uncaught error and rejection once, at most 10, and not a file that failed to load", () => {
    const { listeners, posted, ErrorEvent } = pageReporter();
    const error = new TypeError("rows of undefined");

    listeners.error!(new ErrorEvent("TypeError: rows of undefined", "http://127.0.0.1:8787/transcript.js", 812, 9, error));
    listeners.error!(new ErrorEvent("TypeError: rows of undefined", "http://127.0.0.1:8787/transcript.js", 812, 9, error));
    // A script or image that did not load: an Event, not an ErrorEvent (index.html's own boot watch says those).
    listeners.error!({ type: "error", target: {} });
    listeners.unhandledrejection!({ reason: new Error("fetch failed") });
    assert.equal(posted.length, 2);
    assert.equal(posted[0]!.url, "api/client-errors");
    assert.equal(posted[0]!.init.method, "POST");
    assert.equal(posted[0]!.init.headers["X-Pocket"], "1");
    assert.equal(posted[0]!.init.keepalive, true);
    assert.deepEqual(
        { ...JSON.parse(posted[0]!.init.body), stack: "…" },
        { kind: "error", message: "TypeError: rows of undefined", source: "http://127.0.0.1:8787/transcript.js", line: 812, column: 9, page: "/s/993", stack: "…" },
    );
    assert.match(JSON.parse(posted[0]!.init.body).stack, /TypeError: rows of undefined/);
    assert.deepEqual({ ...JSON.parse(posted[1]!.init.body), stack: "" }, { kind: "rejection", message: "fetch failed", page: "/s/993", stack: "" });

    for (let n = 0; n < 20; n++) {
        listeners.unhandledrejection!({ reason: `reason ${n}` });
    }

    assert.equal(posted.length, 10);
});
