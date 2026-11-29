// A session's own system prompt (PP-560) in a real browser at 390, 1280 and 1920 px: Menu › System prompt opens Off,
// Base starts from Pi's own part with the kept sections named, Full from the whole prompt, both with the size and the
// cache warning, and more than 30% of the model's window warns; Save keeps it; Pi's card for the setting shows the text
// and the change, and Approve answers it. Nothing runs past the screen, text keeps its contrast and size, and controls
// take a 40 px tap on a phone. With PHONE_SHOTS, screenshots and the layout check's reports go there.
import { type App, cleanUp, cleanUpAll, context, newSession, openApp, owner, root, scriptedModel } from "./helpers.ts";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createHandler } from "../src/server/http.ts";
import { describeLayout, layoutCheck, parseLayout } from "../src/server/layout-check.ts";
import { appSettings } from "../src/server/settings-registry.ts";
import { SystemPromptDoc } from "../src/server/system-prompt.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
const LARGE = { width: 1920, height: 1080, scale: 1, mobile: false };

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let cards = 0;

before(async () => {
    if (real.skip) {
        return;
    }

    // A small window, so that Pi's whole prompt passes 30% of it.
    app = await openApp(scriptedModel(() => fauxAssistantMessage([fauxText("ok")]), { contextWindow: 32_000 }));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "system-prompt-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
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

async function until(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> {
    const started = Date.now();

    while (!(await check())) {
        if (Date.now() - started > timeoutMs) {
            throw new Error(`Timed out waiting for ${what}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const present = (selector: string, what: string) => until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`), what);
const textOf = (selector: string) => inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}).innerText.trim().replace(/\\s+/g, " "))`);
const SHEET = "[data-sheet=system-prompt]";
const CARD = "[data-system-prompt]";

async function measure(name: string, width: number) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const report = parseLayout(JSON.parse(await page.evaluate(`return JSON.stringify(${layoutCheck(width)})`)), width);

    assert.ok(report !== undefined, "the layout check answered");

    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        writeFileSync(join(SHOTS, `${name}.layout.txt`), `${describeLayout(report)}\nRAW ${JSON.stringify(report.found)}\n`);
    }

    return report;
}

/** The kinds the ui-verify skill must bring to zero, of what is inside `within`. */
async function mustFix(report: Awaited<ReturnType<typeof measure>>, within: string) {
    const kinds = report.found.filter((each) => ["cut", "covered", "contrast", "small-text", "emoji", "small-target", "nested-cards", "spills", "off-grid", "css-tell"].includes(each.kind));
    const inside = await inPage<boolean[]>(
        `return JSON.stringify(${JSON.stringify(kinds.map((each) => each.what.split(" ")[0]))}.map((selector) => { try { return document.querySelector(${JSON.stringify(within)}).querySelector(selector) !== null; } catch { return true; } }))`,
    );

    return kinds.filter((_, index) => inside[index]);
}

const press = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); return "true";`);

for (const [viewport, label] of [[VIEWPORTS.mobile, "390"], [VIEWPORTS.desktop, "1280"], [LARGE, "1920"]] as const) {
    test(`at ${label} px: the editor's Off, Base and Full, the window warning, Save; then Pi's card`, real, async () => {
        const session: ConversationId = await newSession(app);

        await page.setViewport(viewport);
        await page.navigate(`${base}/s/${Number(session)}?sheet=system-prompt`);
        await present(`${SHEET} [data-mode=base]`, "the editor");
        assert.match(await textOf(SHEET), /^System prompt Pi reads this in place of its own prompt in this session and its subagents\. Only you can see or change it\. Off Base Full Pi uses its own prompt\. Save$/);
        assert.deepEqual(await mustFix(await measure(`system-prompt-off-${label}`, viewport.width), SHEET), []);

        await press(`${SHEET} [data-mode=base]`);
        await present(`${SHEET} textarea`, "the text");
        const own = await inPage<string>(`return JSON.stringify(document.querySelector("${SHEET} textarea").value)`);

        assert.match(own, /^You are Pi, a coding agent/);
        assert.doesNotMatch(own, /<secrets>/);
        assert.match(await textOf(`${SHEET} [data-part=system-prompt-mode]`), /^Replaces Pi's own part\. Kept as they are: .*secrets.*, and Instructions for Pi\.$/);
        assert.match(await textOf(`${SHEET} [data-part=system-prompt-size]`), /^[\d,]+ characters · about [\d,]+ tokens · \d+% of the model's window$/);
        assert.deepEqual(await mustFix(await measure(`system-prompt-base-${label}`, viewport.width), SHEET), []);

        await press(`${SHEET} [data-mode=full]`);
        const whole = await inPage<string>(`return JSON.stringify(document.querySelector("${SHEET} textarea").value)`);

        assert.ok(whole.length > own.length && whole.includes("<secrets>"), "Full starts from the whole prompt");
        await present(`${SHEET} [data-part=system-prompt-big]`, "the window warning");
        await present(`${SHEET} [data-part=system-prompt-cache]`, "the cache warning");
        const report = await measure(`system-prompt-full-${label}`, viewport.width);

        assert.deepEqual(await mustFix(report, SHEET), [], describeLayout(report));

        // A short prompt of one's own, saved.
        await page.evaluate(
            `const area = document.querySelector("${SHEET} textarea"); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(area, "Answer only in rhymes."); area.dispatchEvent(new Event("input", { bubbles: true })); return "true";`,
        );
        await until(async () => (await textOf(`${SHEET} [data-part=system-prompt-size]`)).startsWith("22 characters"), "the size to follow the text");
        assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector("${SHEET} [data-part=system-prompt-big]") !== null)`), false);
        await press(`${SHEET} .button.primary`);
        await until(async () => (await app.harness.snapshot(SystemPromptDoc, session, context))?.text === "Answer only in rhymes.", "the save");
        assert.equal((await app.harness.snapshot(SystemPromptDoc, session, context))?.mode, "full");

        // Pi's card for the setting: the change from it, and the whole text a tap away.
        const setting = appSettings(app).settings.find((each) => each.id === "sessions.systemPrompt")!;
        const card = await setting.card!("base:\nYou are Rhyme, a poet.\nAnswer in four lines.", String(Number(session)));

        cards += 1;
        const answer = app.approvals.request(
            { id: `system-prompt-ui-${cards}`, conversationId: session, taskId: cards as never, callId: `call-${cards}`, tool: "setting_change", subject: card.subject, reason: "the owner asked for a poet", form: card.form, createdAt: Date.now() },
            context,
        );

        await page.navigate(`${base}/s/${Number(session)}`);
        await present(`${CARD} .dv-block`, "the card's diff");
        assert.match(await textOf(CARD), /^Change this session's system prompt\? Pi reads it from its next message, its subagents too\. A change drops the prompt cache\. Session Session \d+[^]*? Now Full, 22 characters After Base, 44 characters [^]*Whole text after the change Deny Approve$/);
        assert.deepEqual(await mustFix(await measure(`system-prompt-card-${label}`, viewport.width), CARD), []);
        await press(`${CARD} .library-whole-toggle`);
        await present(`${CARD} .library-whole pre`, "the whole text");
        assert.deepEqual(await mustFix(await measure(`system-prompt-card-open-${label}`, viewport.width), CARD), []);
        await page.evaluate(`[...document.querySelectorAll("${CARD} button")].find((each) => each.innerText.trim() === "Approve").click(); return "true";`);
        assert.deepEqual(await answer, { allow: true, by: owner(app).name });
    });
}
