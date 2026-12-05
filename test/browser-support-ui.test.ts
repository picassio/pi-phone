// The tests' own browser (test/support/browser): its clicks land as a person's would, and what is measured is at rest,
// though the page still moves (PP-532: UI tests that failed on CI under load). With a real Chromium.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { cleanUp, cleanUpAll, root } from "./helpers.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const HEAD = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">`;
/** A page whose button slides in, and a veil that covers it a moment; each click on the button is kept. */
const MOVING = `${HEAD}<style>
@keyframes slide { from { transform: translateX(-600px); } }
@keyframes grow { from { transform: scale(0.5); } }
#go { position: absolute; left: 600px; top: 100px; width: 120px; height: 40px; }
#go.in { animation: slide 1.2s linear; }
#veil { position: fixed; inset: 0; background: rgb(0 0 0 / 0.3); }
#box { position: absolute; left: 100px; top: 300px; width: 200px; height: 32px; background: #888; }
#box.in { animation: grow 1.2s linear; }
</style>
<button id="go">Go</button><div id="box"></div>
<script>
window.clicks = [];
document.getElementById("go").addEventListener("click", (event) => clicks.push({ x: event.clientX, y: event.clientY }));
window.again = (id) => { const el = document.getElementById(id); el.classList.remove("in"); void el.offsetWidth; el.classList.add("in"); };
window.veil = () => { const veil = document.createElement("div"); veil.id = "veil"; document.body.append(veil); setTimeout(() => veil.remove(), 700); };
</script></body></html>`;

let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

before(async () => {
    if (real.skip !== false) {
        return;
    }

    server = createServer((request, response) => {
        const path = new URL(request.url ?? "/", "http://x").pathname;
        const pages: Record<string, string> = { "/moving": MOVING };

        response.writeHead(pages[path] === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
        response.end(pages[path] ?? "not found");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "browser-support-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => cleanUp(),
    ),
);

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;

test("a click waits until its control comes to rest, and until nothing covers it, then lands on it (PP-532)", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/moving`);

    // Sliding in from 600 px to the left: the click lands where the button stays, not where it passed.
    await page.evaluate(`again("go"); return "null"`);
    await page.click({ selector: "#go" });
    const slid = await inPage<{ x: number; y: number }[]>(`return JSON.stringify(clicks)`);

    assert.equal(slid.length, 1, "one click on the button");
    assert.ok(slid[0]!.x >= 600 && slid[0]!.x <= 720, `on the button at rest (600 to 720), at ${slid[0]!.x}`);

    // Under a veil for a moment (a sheet's backdrop on its way out): the click waits for it to go.
    await page.evaluate(`clicks.length = 0; veil(); return "null"`);
    await page.click({ selector: "#go" });
    assert.equal(await inPage<number>(`return JSON.stringify(clicks.length)`), 1, "the click reached the button, not the veil");
});

test("still waits until an element and the boxes around it have stopped moving, so it is measured at rest (PP-532)", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/moving`);
    await page.evaluate(`again("box"); return "null"`);
    await page.still("#box");
    assert.equal(await inPage<number>(`return JSON.stringify(document.getElementById("box").getBoundingClientRect().height)`), 32);
    await assert.rejects(page.still("#nothing", 300), /#nothing was not at rest after 300 ms: not on the page/);
});
