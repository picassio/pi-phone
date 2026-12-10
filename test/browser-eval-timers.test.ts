// browser_eval should leave the page's own scripts as they are (PP-624, found by Build #581): while Pi's isolated world
// reads the page, its scripts are off (`Emulation.setScriptExecutionDisabled`, which keeps a `javascript:` address
// the eval world navigates a frame to from running), and a timer or an event that comes then is dropped, never run: a
// page polled with browser_eval loses its setTimeout callbacks and its events (browser-stealth.test.ts's probe lost
// both its ICE-complete event and its 3 s timeout, and never answered). Measured on Chrome 157 and 158, read for 8 s
// without a pause: 34-53 of 300 timers and 31-48 messages ran while the scripts were off for the whole read; 168-206
// and 155-203 since PP-624's first step keeps them off only while the script itself runs (the frames are made so before,
// and only read again with them off). Marked todo until they stay on: it runs, and says what it measured.
import { cleanUp } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { ChromeEngine, PiBrowser } from "../src/server/browser/pi-browser.ts";

after(() => cleanUp());

const chrome = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].find((name) => {
    try {
        execFileSync("which", [name], { stdio: "ignore" });

        return true;
    } catch {
        return false;
    }
});
const real = { skip: chrome === undefined ? "no Chrome on this machine (CI runs it)" : false } as const;

/** 300 timers 10 ms apart, and 300 messages to itself through a MessageChannel, each counted when it runs. */
const PAGE = `<!doctype html><title>Timers</title><pre id="out">waiting</pre><pre id="progress"></pre><script>
  const r = { timers: 0, messages: 0 };
  const shown = () => { document.getElementById('progress').textContent = JSON.stringify(r); };
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { r.messages++; shown(); };
  for (let i = 0; i < 300; i++) {
    setTimeout(() => { r.timers++; shown(); channel.port2.postMessage(i); }, 10 * i);
  }
  setTimeout(() => { document.getElementById('out').textContent = JSON.stringify(r); }, 3000 + 500);
</script>`;

let server: Server;
let port = 0;

before(async () => {
    server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
});

after(() => server?.close());

for (const stealth of [false, true]) {
    test(`a page read with browser_eval over and over runs every timer and every message it has${stealth ? ", with stealth" : ""} (PP-624)`, { ...real, todo: "PP-624: browser_eval still drops those that come while the script runs" }, async () => {
        const browser = new PiBrowser({
            // pi.test is the test server (Pi's browser opens no local address).
            engine: new ChromeEngine(chrome!, [`--host-resolver-rules=MAP pi.test 127.0.0.1:${port}`, "--no-sandbox"], stealth ? { stealth: () => true } : {}),
            changed: () => {},
            frame: () => {},
            log: () => {},
        });

        try {
            await browser.open(1, "http://pi.test/");

            let reads = 0;
            let text = "waiting";

            for (const end = Date.now() + 8000; Date.now() < end && text === "waiting"; reads++) {
                const answer = await browser.evaluate(1, "document.getElementById('out').textContent", false);

                text = "json" in answer ? (JSON.parse(answer.json) as string) : "waiting";
            }

            const progress = await browser.evaluate(1, "document.getElementById('progress').textContent", false);

            assert.notEqual(text, "waiting", `the page's last timer ran; after ${reads} reads it had run ${"json" in progress ? progress.json : "?"}`);
            assert.ok(reads > 20, `read ${reads} times while its timers ran`);
            assert.deepEqual(JSON.parse(text), { timers: 300, messages: 300 }, `after ${reads} reads`);
        } finally {
            await browser.close();
        }
    });
}
