// Settings › Machines › Chrome relay and Settings › Pi's browser › Chrome relay in a real browser (PP-636): with the
// setting browser.relay off (the default) no relay row shows and the machine tool is not offered; on, a connected
// machine's row says where the relay stands, the steps to load the extension, its folder there with Copy and Open
// folder, and Check connection; nothing runs past the row or the screen. The sheet's layout check at 390, 1280 and
// 1920 px, off (before) and on (after), is logged for the report. With RELAY_SHOTS, screenshots go there.
import { type App, cleanUp, cleanUpAll, home, owner, pastWelcome, root, scriptedModel, until, work } from "./helpers.ts";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { layoutCheck, parseLayout } from "../src/server/layout-check.ts";

const { PocketApp } = await import("../src/server/app.ts");

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.RELAY_SHOTS;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let laptop = "";

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;

before(async () => {
    if (real.skip !== false) {
        return;
    }

    const faux = scriptedModel(() => fauxAssistantMessage([fauxText("ok")]));

    app = await PocketApp.open({
        dataDir: join(root, "chrome-relay-ui-data"),
        defaultCwd: work,
        supervised: false,
        log: () => {},
        home,
        configureModels: (models) => models.registerNativeProvider(faux.provider),
        officecli: { runs: false },
    });
    pastWelcome(app);

    const key = await app.sshKeys.generate("relay-ui");

    laptop = app.machines.add({ name: "laptop-01", address: "me@laptop", keyId: key.id }).id;
    Object.assign(app.machines.get(laptop), {
        hostKey: "SHA256:test (ED25519)",
        remote: { platform: "linux", arch: "x64", home: "/home/me" },
        daemon: "1.0.0",
        connectedAt: Date.now(),
        tools: { relay: "1.0.0" },
    });
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "chrome-relay-ui-browser-")), load: async () => undefined, save: () => {} });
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

async function shot(name: string): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
}

/** The relay row: its text, and whatever in it runs past its box or the screen. */
const relayRow = () =>
    inPage<{ text: string; spills: string[]; page: number; screen: number } | null>(`
        const box = document.querySelector('[data-part=machine-relay]');

        if (box === null) {
            return JSON.stringify(null);
        }

        const edge = box.getBoundingClientRect().right;
        const spills = [...box.querySelectorAll("*")]
            .filter((each) => each.getClientRects().length > 0 && each.getBoundingClientRect().right > Math.min(edge, innerWidth) + 1)
            .map((each) => each.tagName + "." + each.className + " " + Math.round(each.getBoundingClientRect().right));

        return JSON.stringify({ text: box.innerText, spills, page: document.documentElement.scrollWidth, screen: innerWidth });`);

const counts = async (width: number) => {
    const report = parseLayout(await page.evaluate(`return ${layoutCheck(width)}`), width);

    assert.ok(report !== undefined, "the layout check answered");

    return { issues: report.issues.length, totals: report.totals, found: report.found.map((each) => JSON.stringify(each).slice(0, 300)) };
};

for (const [width, viewport] of [
    [390, VIEWPORTS.mobile],
    [1280, VIEWPORTS.desktop],
    [1920, { ...VIEWPORTS.desktop, width: 1920, height: 1080 }],
] as const) {
    test(`Settings › Machines at ${width} px: no relay row while browser.relay is off; on, the row with its steps, folder and Check connection, fitting (PP-636)`, real, async () => {
        app.setBrowserRelay(owner(app), false);
        await page.setViewport(viewport);
        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}&next=${encodeURIComponent("/?sheet=machines")}`);
        await until(async () => (await inPage<string>(`return JSON.stringify(document.body.innerText)`)).includes("laptop-01"), "the machine's row", 30_000);
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.equal(await relayRow(), null, "off: no relay row");
        console.log(`layout ${width} relay off: ${JSON.stringify(await counts(width))}`);
        await shot(`machines-relay-off-${width}`);

        app.setBrowserRelay(owner(app), true);
        await page.navigate(`${base}/?sheet=machines`);
        await until(async () => (await relayRow())?.text.includes("not running") === true, "the relay row", 30_000);

        const row = (await relayRow())!;

        assert.match(row.text, /Chrome relay · not running/);
        assert.match(row.text, /In Chrome on laptop-01, open chrome:\/\/extensions and turn on Developer mode\./);
        assert.match(row.text, /Load unpacked, and choose this folder:\n?\/home\/me\/\.pi\/mobile\/tools\/relay\/1\.0\.0\/extension/);
        assert.match(row.text, /Copy/);
        assert.match(row.text, /Open folder/);
        assert.match(row.text, /Check connection/);
        assert.deepEqual(row.spills, [], "nothing runs past the row");
        assert.ok(row.page <= row.screen, JSON.stringify(row));
        console.log(`layout ${width} relay on: ${JSON.stringify(await counts(width))}`);
        await page.evaluate(`document.querySelector('[data-part=machine-relay]').scrollIntoView({ block: "center" }); return "true";`);
        await shot(`machines-relay-on-${width}`);
    });
}

test("Settings › Pi's browser › Chrome relay: Off by default, On saved as browser.relay (PP-636)", real, async () => {
    app.setBrowserRelay(owner(app), false);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/?sheet=browser`);
    await until(async () => (await inPage<string>(`return JSON.stringify(document.body.innerText)`)).includes("Off: no relay runs"), "the relay setting", 30_000);
    await page.evaluate(`[...document.querySelectorAll('.sheet-list')].find((each) => each.innerText.includes('Off: no relay runs')).querySelectorAll('button')[0].click(); return "true";`);
    await until(() => app.config.browserRelay, "saved as browser.relay on");
    await until(async () => (await inPage<string>(`return JSON.stringify(document.body.innerText)`)).includes("load pi-phone's extension there once"), "On said");
    await page.evaluate(`[...document.querySelectorAll('.label')].find((each) => each.innerText.trim() === 'Chrome relay').scrollIntoView({ block: "start" }); return "true";`);
    await shot("browser-relay-setting-390");
});
