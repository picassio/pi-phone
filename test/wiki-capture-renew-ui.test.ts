// Wiki settings' Capture session (PP-586), in a real browser at 390 and 1280 px: it names the capture session, New capture
// session asks once more in place, and Start new makes a fresh one and removes the old one for good. With PHONE_SHOTS,
// screenshots and the layout check's report go there.
import { type App, cleanUp, cleanUpAll, context, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { createHandler } from "../src/server/http.ts";
import { describeLayout, layoutCheck, parseLayout } from "../src/server/layout-check.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel(() => fauxAssistantMessage([fauxText("done")])));
    await app.setDefaultModel(owner(app), { provider: "faux", modelId: "faux-1" });
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "wiki-renew-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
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

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const text = (selector: string) => inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, " ").trim() ?? "")`);
const present = (selector: string, what: string) => until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`), what, 20_000);

async function shot(name: string, width: number): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 600));
    const report = parseLayout(JSON.parse(await page.evaluate(`return JSON.stringify(${layoutCheck(width)})`)), width);

    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
    writeFileSync(join(SHOTS, `${name}.layout.txt`), `${report === undefined ? "no report" : describeLayout(report)}\nRAW ${JSON.stringify(report?.found ?? [])}\n`);
}

/** A capture, so there is a capture session: a session with something said, captured now. */
async function captured(): Promise<number> {
    const { id } = await app.commands.createSession(owner(app), { cwd: work });
    const { submissionId } = await app.commands.submit(id, owner(app), { text: `note ${Date.now()}`, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    assert.equal((await app.paraCapture.capture(id)).sent, true);
    await app.paraCapture.settled();
    await app.harness.waitForIdle(context);

    return (await app.paraCapture.status()).conversation!;
}

for (const [viewport, label] of [[VIEWPORTS.mobile, "390"], [VIEWPORTS.desktop, "1280"]] as const) {
    test(`at ${label} px: Wiki settings starts a new capture session and removes the old one, after asking (PP-586)`, real, async () => {
        const old = await captured();

        await page.setViewport(viewport);
        await page.navigate(`${base}/?sheet=para:settings`);
        await present('[data-part="wiki-capture-new"]', "New capture session");
        assert.match(await text('[data-part="wiki-capture-session"]'), new RegExp(`Capture session Session #${old} · It grows with every capture`));
        await shot(`wiki-capture-session-${label}`, viewport.width);

        await inPage(`document.querySelector('[data-part="wiki-capture-new"]').click(); return "null";`);
        await present('[data-part="wiki-capture-renew"]', "the question");
        assert.match(await text('[data-part="wiki-capture-renew"]'), /Start a new capture session\? The current one is removed for good/);
        assert.equal(app.sessionMeta(old as never)?.wikiCapture, true, "nothing changed before the answer");
        await shot(`wiki-capture-renew-${label}`, viewport.width);

        await inPage(`[...document.querySelectorAll('[data-part="wiki-capture-renew"] button')].find((each) => each.textContent.includes("Start new")).click(); return "null";`);
        await until(async () => app.sessionMeta(old as never) === undefined, "the old one removed", 20_000);
        const fresh = (await app.paraCapture.status()).conversation!;

        assert.notEqual(fresh, old);
        await until(async () => (await text('[data-part="wiki-capture-session"]')).includes(`Session #${fresh}`), "the new one named", 20_000);
        assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="wiki-capture-renew"]') === null)`), true);
        await shot(`wiki-capture-renewed-${label}`, viewport.width);
    });
}
