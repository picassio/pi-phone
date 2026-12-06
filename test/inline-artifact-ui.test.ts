// An inline artifact in a real browser (PP-255), at 390, 1280 and 1920 px, in a dark theme and a light one: Pi's page
// (three button styles and a bar chart) shows in the chat above Pi's reply, its frame as tall as the page (no scrolling
// inside), in the app's colours; a change of theme reaches it live, without loading it again; its text goes into the
// message box; zoom, full screen (over the whole app, Esc back) and Open in the viewer (in the theme too) work. With
// PHONE_SHOTS, screenshots go there.
import { type App, cleanUp, cleanUpAll, context, home, lastText, owner, pastWelcome, root, scriptedModel, until, work } from "./helpers.ts";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS, type Viewport } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const { PocketApp } = await import("../src/server/app.ts");

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
const REPLY = "Primary reads strongest; Ghost suits a quiet third action.";

/**
 * The sample: three button styles and a chart, only in the theme's variables. The Primary button sends what the page
 * sees (its colour, its colour scheme, whether it scrolls, a mark made at load) to the message box.
 */
const SAMPLE = `<!doctype html><html><head><title>Button styles</title><style>
.row{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px}
.row button{min-height:44px;padding:0 20px;border-radius:var(--radius);font:inherit;font-weight:600;cursor:pointer}
.primary{background:var(--primary);color:var(--primary-foreground);border:0}
.secondary{background:var(--secondary);color:var(--secondary-foreground);border:1px solid var(--border)}
.ghost{background:transparent;color:var(--foreground);border:1px dashed var(--border)}
h3{margin:0 0 8px;font-size:1em;font-weight:600;color:var(--card-foreground)}
.chart{display:flex;align-items:flex-end;gap:12px;height:160px;padding:16px;background:var(--card);border:1px solid var(--border);border-radius:var(--radius)}
.bar{flex:1;border-radius:8px 8px 0 0;display:flex;justify-content:center;padding-top:4px;color:var(--background);font-size:12px;font-weight:700}
.legend{display:flex;gap:16px;margin-top:8px;color:var(--muted-foreground);font-size:.85em}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px}
</style></head><body>
<div class="row"><button class="primary" id="primary">Primary</button><button class="secondary">Secondary</button><button class="ghost">Ghost</button></div>
<h3>Clicks in a week of testing</h3>
<div class="chart"><div class="bar" style="height:62%;background:var(--chart-1)">62</div><div class="bar" style="height:38%;background:var(--chart-2)">38</div><div class="bar" style="height:20%;background:var(--chart-3)">20</div></div>
<div class="legend"><span><i style="background:var(--chart-1)"></i>Primary</span><span><i style="background:var(--chart-2)"></i>Secondary</span><span><i style="background:var(--chart-3)"></i>Ghost</span></div>
<script>
var mark = Math.random().toString(36).slice(2);
document.getElementById("primary").onclick = function () {
  var root = document.documentElement;
  parent.postMessage({ type: "pi-compose", text: JSON.stringify({ mark: mark, primary: getComputedStyle(this).backgroundColor, scheme: getComputedStyle(root).colorScheme, scrolls: root.scrollHeight > innerHeight + 1 }) }, "*");
};
</script></body></html>`;

const route: FauxResponseStep = (ctx) => {
    const { role, text } = lastText(ctx as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(REPLY)]);
    }

    if (text.includes("compare three button styles")) {
        return fauxAssistantMessage([fauxToolCall("artifact", { id: "button-styles", title: "Button styles", inline: true, content: SAMPLE })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("ok")]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

const see = (script: string, what: string) =>
    until(async () => (await inPage<boolean>(script)) === true, what, 30_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}; the page shows: ${(await inPage<string>("return JSON.stringify(document.body.innerText.slice(0, 1500))")).replace(/\s+/g, " ")}`);
    });

async function shot(name: string): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 600));
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
}

before(async () => {
    if (real.skip !== false) {
        return;
    }

    const faux = scriptedModel(route);

    app = await PocketApp.open({
        dataDir: join(root, "inline-artifact-ui-data"),
        defaultCwd: work,
        supervised: false,
        log: () => {},
        home,
        configureModels: (models) => models.registerNativeProvider(faux.provider),
        officecli: { runs: false },
    });
    pastWelcome(app);
    app.setHook(owner(app), "artifactCheck", false);
    // Its message would come after the turn and move the chat under the frame.
    app.setHook(owner(app), "uiReminder", false);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "inline-artifact-ui-browser-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

const FIGURE = `document.querySelector('[data-part="inline-artifact"]')`;
const MESSAGE_BOX = `document.querySelector('[data-part="composer"] textarea')`;

/** The app's colour for one of its variables, as the browser paints it in sRGB (its mixes are oklab): `rgb(r, g, b)`. */
const appColor = (name: string) =>
    `(() => { const probe = document.createElement("span"); probe.style.color = "var(${name})"; document.body.append(probe); const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1; const paint = canvas.getContext("2d"); paint.fillStyle = getComputedStyle(probe).color; probe.remove(); paint.fillRect(0, 0, 1, 1); const [r, g, b] = paint.getImageData(0, 0, 1, 1).data; return \`rgb(\${r}, \${g}, \${b})\`; })()`;

/** Channels of a colour the page or the app wrote (`rgb(…)` or `#rrggbb`). */
function channels(color: string): number[] {
    const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);

    return hex === null ? (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).map(Math.round) : hex.slice(1).map((part) => Number.parseInt(part, 16));
}

const said = `${MESSAGE_BOX}.value.startsWith('{"mark"')`;

/**
 * Tap the page's Primary button and read what it put in the message box. The chat may still move under the frame (the
 * reminder's message comes after the turn, and the chat follows the newest), so a tap that landed elsewhere is made
 * again where the button is now.
 */
async function report(phone: boolean): Promise<{ mark: string; primary: string; scheme: string; scrolls: boolean }> {
    await page.evaluate(`const box = ${MESSAGE_BOX}; box.value = ""; box.dispatchEvent(new Event("input", { bubbles: true })); return "true";`);

    for (let attempt = 0; attempt < 5 && !(await inPage<boolean>(`return JSON.stringify(${said})`)); attempt++) {
        const at = await inPage<{ x: number; y: number }>(`
            const box = ${FIGURE}.querySelector("iframe").getBoundingClientRect();
            return JSON.stringify({ x: box.left + 40, y: box.top + 30 });`);

        await (phone ? page.tap(at) : page.click(at));
        await until(async () => await inPage<boolean>(`return JSON.stringify(${said})`), "the words", 3000).catch(() => undefined);
    }

    await see(`return JSON.stringify(${said})`, "the page's words in the message box");

    return JSON.parse(await inPage<string>(`return JSON.stringify(${MESSAGE_BOX}.value)`));
}

const WIDE: Viewport = { width: 1920, height: 1080, scale: 1, mobile: false };

test("an inline artifact: above the reply, as tall as its page, in the app's theme live, with zoom, full screen and the viewer, at 390, 1280 and 1920 px (PP-255)", real, async () => {
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    const { id } = await app.commands.createSession(owner(app), { cwd: work });
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "compare three button styles", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    assert.equal((await app.artifactBody(id, "button-styles", 1)).inline, true);

    for (const [name, viewport] of [["390", VIEWPORTS.mobile], ["1280", VIEWPORTS.desktop], ["1920", WIDE]] as const) {
        const phone = viewport.mobile;

        await page.setViewport(viewport);
        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");
        await page.evaluate(`(await import("/theme.js")).chooseTheme("tokyo-night"); return "true";`);
        await page.evaluate(`(await import("/store.js")).navigate(${id}); return "true";`);
        await see(`return JSON.stringify(${FIGURE}?.querySelector("iframe") !== null && document.body.innerText.includes(${JSON.stringify(REPLY)}))`, "the inline artifact and the reply");

        // Above the reply, in the sandbox, its address carrying the theme.
        const placed = await inPage<{ above: boolean; sandbox: string; src: string; title: string }>(`
            const figure = ${FIGURE};
            const reply = [...document.querySelectorAll('[data-part="reply"]')].find((each) => each.innerText.includes(${JSON.stringify(REPLY)}));
            const frame = figure.querySelector("iframe");
            return JSON.stringify({ above: figure.getBoundingClientRect().bottom <= reply.getBoundingClientRect().top + 1 && !!(figure.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING), sandbox: frame.getAttribute("sandbox"), src: frame.getAttribute("src"), title: figure.querySelector(".inline-artifact-title").textContent });`);

        assert.equal(placed.above, true, "above Pi's reply");
        assert.ok(!placed.sandbox.includes("allow-same-origin"), "no way into the app's origin");
        assert.match(placed.src, new RegExp(`^a/${id}/button-styles/1#pi-theme=`));
        assert.equal(placed.title, "Button styles");

        // The frame grows to its page: past the 160 px it starts at, and nothing scrolls inside.
        await see(`return JSON.stringify(${FIGURE}.querySelector(".inline-artifact-stage").getBoundingClientRect().height > 200)`, "the frame fits its page");
        await page.evaluate(`${FIGURE}.scrollIntoView({ block: "start" }); return "true";`);
        await new Promise((resolve) => setTimeout(resolve, 800));
        await shot(`inline-dark-${name}`);

        const dark = await report(phone);

        assert.equal(dark.scheme, "dark");
        assert.equal(dark.scrolls, false, "the page does not scroll inside its frame");
        assert.deepEqual(channels(dark.primary), channels(await inPage<string>(`return JSON.stringify(${appColor("--accent-fill")})`)), "Primary is the app's accent fill");

        // A light theme reaches the page live: same page (its mark), light scheme, the new accent.
        await page.evaluate(`(await import("/theme.js")).chooseTheme("catppuccin-latte"); return "true";`);
        await see(`return JSON.stringify(document.documentElement.dataset.mode === "light")`, "the light theme");
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await page.evaluate(`${FIGURE}.scrollIntoView({ block: "start" }); return "true";`);
        await shot(`inline-light-${name}`);

        const light = await report(phone);

        assert.equal(light.mark, dark.mark, "not loaded again");
        assert.equal(light.scheme, "light");
        // The light accent fill is an oklab mix in the app: the page gets plain sRGB, which chart libraries read.
        assert.match(light.primary, /^rgb\(/);
        assert.deepEqual(channels(light.primary), channels(await inPage<string>(`return JSON.stringify(${appColor("--accent-fill")})`)), "Primary follows the new accent fill");
        assert.notDeepEqual(channels(light.primary), channels(dark.primary));

        // Zoom: the stage zooms, the page lays out again and the frame fits it.
        await page.evaluate(`${FIGURE}.querySelector('[data-part="inline-zoom-in"]').click(); return "true";`);
        await see(`return JSON.stringify(${FIGURE}.querySelector(".inline-artifact-stage").style.zoom === "1.25" && ${FIGURE}.querySelector('[data-part="inline-zoom"]').textContent === "125%")`, "zoomed to 125 %");
        await page.evaluate(`${FIGURE}.querySelector('[data-part="inline-zoom"]').click(); return "true";`);

        // Full screen: the same frame over the whole app; Esc goes back.
        await page.evaluate(`${FIGURE}.querySelector('[data-part="inline-full"]').click(); return "true";`);
        await see(`return JSON.stringify((() => { const box = ${FIGURE}.getBoundingClientRect(); return box.left === 0 && box.top === 0 && Math.round(box.width) === innerWidth && Math.round(box.height) === innerHeight; })())`, "full screen covers the window");
        await shot(`inline-full-${name}`);
        assert.equal((await report(phone)).mark, dark.mark, "full screen keeps the page");
        // The tap left the keys in the page: its Esc comes to the app (`pi-escape`).
        await page.press("Escape");
        await see(`return JSON.stringify(!${FIGURE}.classList.contains("full"))`, "back in the chat");

        // The viewer: the same version, in the theme too.
        await page.evaluate(`${FIGURE}.querySelector('[data-part="inline-open"]').click(); return "true";`);
        await see(`return JSON.stringify(/\\/button-styles\\/1#pi-theme=/.test(document.querySelector(".viewer iframe")?.getAttribute("src") ?? ""))`, "the viewer, in the theme");
        await shot(`inline-viewer-${name}`);
        await page.evaluate(`(await import("/store.js")).closeSheet(); return "true";`);
        await see(`return JSON.stringify(document.querySelector(".viewer") === null)`, "the viewer closed");
    }
});
