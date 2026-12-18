// A session's own system prompt (PP-560) and the owner's saved prompts (PP-661) in a real browser at 390, 1280 and 1920
// px. Menu › System prompt lists Pi's own prompt, each saved prompt and one written for the session: written here, Base
// starts from Pi's own part with the kept sections named, Full from the whole prompt, both with the size and the cache
// warning, and more than 30% of the model's window warns. A saved one is copied in and edited there (Edited, Update,
// Save as new); going to Pi's own prompt and back keeps the edited copy. Settings › System prompts adds, edits,
// duplicates and deletes them, with their versions. Pi's cards (a session's prompt, a saved prompt's save) show the text
// and the change, and Approve answers them. Nothing runs past the screen, text keeps its contrast and size, and controls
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
const WIDTHS = [[VIEWPORTS.mobile, "390"], [VIEWPORTS.desktop, "1280"], [LARGE, "1920"]] as const;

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
            // What the screen says then: the sheet and any notice.
            const shown = await page.evaluate(`return JSON.stringify([...document.querySelectorAll(".sheet, .toast, [role=alert], [role=status]")].map((each) => each.innerText.replace(/\\s+/g, " ").slice(0, 600)))`);

            throw new Error(`Timed out waiting for ${what}. On screen: ${shown}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const present = (selector: string, what: string) => until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`), what);
const absent = (selector: string, what: string) => until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) === null)`), what);
const has = (selector: string) => inPage<boolean>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`);
const textOf = (selector: string) => inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}).innerText.trim().replace(/\\s+/g, " "))`);
const valueOf = (selector: string) => inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}).value)`);
const SHEET = "[data-sheet=system-prompt]";
const LIBRARY = "[data-sheet=system-prompts]";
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

/** Measured, and nothing to fix inside `within`. */
async function clean(name: string, width: number, within: string) {
    // A save's notice passes over the sheet for a few seconds: dismissed, as a person taps it away.
    await page.evaluate(`document.querySelectorAll("button.notice").forEach((each) => each.click()); return "true";`);
    await absent("button.notice", "the notices gone");

    const report = await measure(name, width);

    assert.deepEqual(await mustFix(report, within), [], describeLayout(report));
}

const press = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); return "true";`);
const pressText = (within: string, text: string) =>
    page.evaluate(`[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].find((each) => each.innerText.trim() === ${JSON.stringify(text)}).click(); return "true";`);
/** Type into a field as a person does: its value, then an input event. */
const fill = (selector: string, value: string) =>
    page.evaluate(
        `const field = document.querySelector(${JSON.stringify(selector)}); const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(field, ${JSON.stringify(value)}); field.dispatchEvent(new Event("input", { bubbles: true })); return "true";`,
    );
const state = (session: ConversationId) => app.harness.snapshot(SystemPromptDoc, session, context);
/**
 * Another address, once the page is still: a sheet closed by a save takes its history entry back off 40 ms later
 * (back.js's `history.go`), and that step, landing while the next address loads, cancels that load or brings the old
 * entry back over it (PP-663: the old page's sheet read, or no sheet at all). So no sheet closing, and with none open,
 * history back at the session's own entry.
 */
const go = async (address: string) => {
    await until(
        () =>
            inPage<boolean>(
                `const sheets = [...document.querySelectorAll("[data-part=sheet]")]; return JSON.stringify(sheets.every((each) => each.dataset.state !== "closing") && (sheets.length > 0 || (history.state?.pocket?.layers ?? 0) === 0))`,
            ),
        "the page still",
    );
    await page.navigate(`${base}${address}`);
};
const openSheet = async (session: ConversationId) => {
    await go(`/s/${Number(session)}?sheet=system-prompt`);
    await present(`${SHEET} [data-choice=pi]`, "the session's choices");
};

for (const [viewport, label] of WIDTHS) {
    test(`at ${label} px: a session's prompt written here, Base and Full, the window warning, Save; then Pi's card`, real, async () => {
        const session: ConversationId = await newSession(app);

        await page.setViewport(viewport);
        await openSheet(session);
        assert.match(
            await textOf(SHEET),
            /^System prompt Pi reads this in place of its own prompt in this session and its subagents\. Only you can see or change it\. Pi's own prompt In use As Pi writes it, with your settings and this session's .*Written for this session Not one of your saved prompts Pi uses its own prompt\. Save$/,
        );
        await clean(`system-prompt-off-${label}`, viewport.width, SHEET);

        await press(`${SHEET} [data-choice=custom]`);
        await present(`${SHEET} textarea`, "the text");
        const own = await valueOf(`${SHEET} textarea`);

        assert.match(own, /^You are Pi, a coding agent/);
        assert.doesNotMatch(own, /<secrets>/);
        assert.equal(await textOf(`${SHEET} [data-part=system-prompt-source]`), "Written for this session only.");
        assert.match(await textOf(`${SHEET} [data-part=system-prompt-mode]`), /^Replaces Pi's own part\. Kept as they are: .*secrets.*, and Instructions for Pi\.$/);
        assert.match(await textOf(`${SHEET} [data-part=system-prompt-size]`), /^[\d,]+ characters · about [\d,]+ tokens · \d+% of the model's window$/);
        await clean(`system-prompt-base-${label}`, viewport.width, SHEET);

        await press(`${SHEET} [data-mode=full]`);
        const whole = await valueOf(`${SHEET} textarea`);

        assert.ok(whole.length > own.length && whole.includes("<secrets>"), "Full starts from the whole prompt");
        await present(`${SHEET} [data-part=system-prompt-big]`, "the window warning");
        await present(`${SHEET} [data-part=system-prompt-cache]`, "the cache warning");
        await clean(`system-prompt-full-${label}`, viewport.width, SHEET);

        // A short prompt of one's own, saved.
        await fill(`${SHEET} textarea`, "Answer only in rhymes.");
        await until(async () => (await textOf(`${SHEET} [data-part=system-prompt-size]`)).startsWith("22 characters"), "the size to follow the text");
        assert.equal(await has(`${SHEET} [data-part=system-prompt-big]`), false);
        await press(`${SHEET} [data-part=system-prompt-apply]`);
        await until(async () => (await state(session))?.text === "Answer only in rhymes.", "the save");
        assert.equal((await state(session))?.mode, "full");
        assert.equal((await state(session))?.from, undefined);

        // Pi's card for the setting: the change from it, and the whole text a tap away.
        const setting = appSettings(app).settings.find((each) => each.id === "sessions.systemPrompt")!;
        const card = await setting.card!("base:\nYou are Rhyme, a poet.\nAnswer in four lines.", String(Number(session)));

        cards += 1;
        const answer = app.approvals.request(
            { id: `system-prompt-ui-${cards}`, conversationId: session, taskId: cards as never, callId: `call-${cards}`, tool: "setting_change", subject: card.subject, reason: "the owner asked for a poet", form: card.form, createdAt: Date.now() },
            context,
        );

        await go(`/s/${Number(session)}`);
        await present(`${CARD} .dv-block`, "the card's diff");
        assert.match(await textOf(CARD), /^Change this session's system prompt\? Pi reads it from its next message, its subagents too\. A change drops the prompt cache\. Session Session \d+[^]*? Now Full, 22 characters After Base, 44 characters [^]*Whole text after the change Deny Approve$/);
        await clean(`system-prompt-card-${label}`, viewport.width, CARD);
        await press(`${CARD} .library-whole-toggle`);
        await present(`${CARD} .library-whole pre`, "the whole text");
        await clean(`system-prompt-card-open-${label}`, viewport.width, CARD);
        await pressText(CARD, "Approve");
        assert.deepEqual(await answer, { allow: true, by: owner(app).name });
    });

    test(`at ${label} px: a saved prompt copied into a session, edited there, Pi's own and back, Update and Save as new`, real, async () => {
        const session: ConversationId = await newSession(app);
        const saved = app.savedPrompts.create(owner(app).id, { name: `Rhymes ${label}`, mode: "full", text: "Answer only in rhymes." });
        const choice = `${SHEET} [data-choice="saved:${saved.id}"]`;

        await page.setViewport(viewport);
        await openSheet(session);
        assert.match(await textOf(choice), new RegExp(`^Rhymes ${label} Full, 22 characters, version 1$`));

        // Chosen: its text, copied; edited here, the saved one offers Update and Copy it again.
        await press(choice);
        await until(async () => (await has(`${SHEET} textarea`)) && (await valueOf(`${SHEET} textarea`)) === "Answer only in rhymes.", "the saved prompt's text");
        assert.equal(await textOf(`${SHEET} [data-part=system-prompt-source]`), `A copy of Rhymes ${label}, version 1: edits here change only this session.`);
        assert.equal(await has(`${SHEET} [data-part=system-prompt-update]`), false);
        await fill(`${SHEET} textarea`, "Answer only in rhymes. Four lines.");
        await present(`${SHEET} [data-part=system-prompt-update]`, "Update");
        assert.match(await textOf(`${SHEET} [data-part=system-prompt-source]`), /Edited$/);
        await present(`${SHEET} [data-part=system-prompt-again]`, "Copy it again");
        await clean(`system-prompt-saved-edited-${label}`, viewport.width, SHEET);
        await press(`${SHEET} [data-part=system-prompt-apply]`);
        await until(async () => (await state(session))?.text === "Answer only in rhymes. Four lines.", "the copy saved");
        assert.deepEqual((await state(session))?.from, { id: saved.id, name: `Rhymes ${label}`, version: 1 });
        assert.equal(app.savedPrompts.get(owner(app).id, saved.id).text, "Answer only in rhymes.", "the saved one is unchanged");

        // Pi's own prompt: the copy is kept and said so.
        await openSheet(session);
        assert.match(await textOf(choice), /In use/);
        await press(`${SHEET} [data-choice=pi]`);
        await present(`${SHEET} [data-part=system-prompt-apply]:not([disabled])`, "Save");
        await press(`${SHEET} [data-part=system-prompt-apply]`);
        await until(async () => (await state(session))?.off === true, "Pi's own prompt");
        await openSheet(session);
        assert.match(await textOf(choice), /Copy kept/);
        assert.match(await textOf(`${SHEET} [data-part=system-prompt-mode]`), /This session keeps its copy for when you choose it again\.$/);
        await clean(`system-prompt-kept-${label}`, viewport.width, SHEET);

        // Back to it: the edited copy, not the saved text. Update saves it over the saved one and uses it.
        await press(choice);
        await until(async () => (await has(`${SHEET} textarea`)) && (await valueOf(`${SHEET} textarea`)) === "Answer only in rhymes. Four lines.", "the edited copy back");
        await press(`${SHEET} [data-part=system-prompt-update]`);
        await until(async () => (await state(session))?.off === undefined && (await state(session))?.from?.version === 2, "the update");
        assert.equal(app.savedPrompts.get(owner(app).id, saved.id).text, "Answer only in rhymes. Four lines.");

        // Save as new: named here, saved, and the session's copy is of it.
        await openSheet(session);
        await present(`${SHEET} textarea`, "the copy");
        await fill(`${SHEET} textarea`, "Answer only in limericks.");
        await press(`${SHEET} [data-part=system-prompt-new]`);
        await present(`${SHEET} [data-part=system-prompt-name] input`, "the name");
        await fill(`${SHEET} [data-part=system-prompt-name] input`, `Limericks ${label}`);
        await clean(`system-prompt-save-new-${label}`, viewport.width, SHEET);
        await press(`${SHEET} [data-part=system-prompt-save-new]`);
        await until(async () => (await state(session))?.from?.name === `Limericks ${label}`, "the new prompt used");
        assert.equal(app.savedPrompts.get(owner(app).id, `Limericks ${label}`).text, "Answer only in limericks.");
        assert.equal((await state(session))?.text, "Answer only in limericks.");

        // Pi's card for a saved prompt's save: its name, the version it replaces, the diff and the whole text.
        cards += 1;
        const answer = app.approvals.request(
            {
                id: `saved-prompt-ui-${cards}`,
                conversationId: session,
                taskId: cards as never,
                callId: `call-${cards}`,
                tool: "system_prompt_save",
                subject: `Save the system prompt Rhymes ${label}`,
                reason: "an edit",
                form: {
                    type: "system-prompt",
                    saved: { name: `Rhymes ${label}`, from: 2, note: "shorter" },
                    before: { mode: "full", text: "Answer only in rhymes. Four lines." },
                    after: { mode: "full", text: "Answer only in rhymes. Two lines." },
                    diff: "--- Rhymes\n+++ Rhymes\n@@ -1,2 +1,2 @@\n full:\n-Answer only in rhymes. Four lines.\n+Answer only in rhymes. Two lines.\n",
                },
                createdAt: Date.now(),
            },
            context,
        );

        await go(`/s/${Number(session)}`);
        await present(`${CARD}[data-saved-prompt] .dv-block`, "the saved prompt card's diff");
        assert.match(await textOf(CARD), new RegExp(`^Save the system prompt Rhymes ${label}\\? Sessions that use a copy of it keep their copy\\. The old version is kept\\. Name Rhymes ${label} Version 2 → a new version Note shorter Now Full, 34 characters After Full, 33 characters [^]*Whole text after the change Deny Approve$`));
        await clean(`saved-prompt-card-${label}`, viewport.width, CARD);
        await pressText(CARD, "Deny");
        assert.equal((await answer).allow, false);
    });

    test(`at ${label} px: Settings › System prompts adds, edits, duplicates and deletes, with versions`, real, async () => {
        for (const each of app.savedPrompts.list(owner(app).id)) {
            app.savedPrompts.remove(owner(app).id, each.id);
        }

        await page.setViewport(viewport);
        await go(`/?sheet=system-prompts`);
        await present(`${LIBRARY} [data-part=saved-prompt-new]`, "the list");
        assert.match(await textOf(LIBRARY), /No saved prompts yet\. Make one here, or save a session's from its Menu › System prompt\. 0 prompts New prompt$/);
        await clean(`system-prompts-empty-${label}`, viewport.width, LIBRARY);

        // Add.
        await press(`${LIBRARY} [data-part=saved-prompt-new]`);
        await present(`${LIBRARY} [data-part=saved-prompt-name]`, "the editor");
        await fill(`${LIBRARY} [data-part=saved-prompt-name]`, "Reviewer");
        await press(`${LIBRARY} [data-mode=full]`);
        await fill(`${LIBRARY} [data-part=saved-prompt-text]`, "You review code. Be brief.");
        await press(`${LIBRARY} [data-part=saved-prompt-save]`);
        await present(`${LIBRARY} [data-part=saved-prompt-version]`, "its versions");
        assert.deepEqual([app.savedPrompts.get(owner(app).id, "Reviewer").mode, app.savedPrompts.get(owner(app).id, "Reviewer").version], ["full", 1]);

        // Edit: a new version.
        await fill(`${LIBRARY} [data-part=saved-prompt-text]`, "You review code. Be brief. Name the file.");
        await press(`${LIBRARY} [data-part=saved-prompt-save]`);
        await until(() => app.savedPrompts.get(owner(app).id, "Reviewer").version === 2, "version 2");
        await until(async () => (await inPage<number>(`return JSON.stringify(document.querySelectorAll("${LIBRARY} [data-part=saved-prompt-version]").length)`)) === 2, "two versions listed");
        await clean(`system-prompts-editor-${label}`, viewport.width, LIBRARY);

        // Duplicate, then back to the list: two.
        await press(`${LIBRARY} [data-part=saved-prompt-duplicate]`);
        await until(() => app.savedPrompts.find(owner(app).id, "Reviewer (copy)") !== undefined, "the copy");
        // The copy opens once its answer is in: back from there, not from the one copied while the answer is on its way.
        await until(async () => (await has(`${LIBRARY} .sp-editor-head h3`)) && (await textOf(`${LIBRARY} .sp-editor-head h3`)) === "Reviewer (copy)", "the copy open");
        await press(`${LIBRARY} .sp-editor-head .icon-button`);
        await until(async () => (await inPage<number>(`return JSON.stringify(document.querySelectorAll("${LIBRARY} [data-part=saved-prompt]").length)`)) === 2, "two in the list");
        assert.match(await textOf(LIBRARY), /Reviewer Full, 41 characters, version 2 Reviewer \(copy\) Full, 41 characters, version 1 2 prompts New prompt$/);
        await clean(`system-prompts-list-${label}`, viewport.width, LIBRARY);

        // Delete the copy, asked first.
        const copy = app.savedPrompts.get(owner(app).id, "Reviewer (copy)");

        await press(`${LIBRARY} [data-part=saved-prompt][data-id="${copy.id}"]`);
        await present(`${LIBRARY} [data-part=saved-prompt-delete]`, "Delete");
        await press(`${LIBRARY} [data-part=saved-prompt-delete]`);
        await present(`${LIBRARY} [data-part=saved-prompt-delete-confirm]`, "the question");
        await clean(`system-prompts-delete-${label}`, viewport.width, LIBRARY);
        await press(`${LIBRARY} [data-part=saved-prompt-delete-confirm]`);
        await absent(`${LIBRARY} [data-part=saved-prompt-editor]`, "back to the list");
        await until(() => app.savedPrompts.find(owner(app).id, "Reviewer (copy)") === undefined, "deleted");
        assert.deepEqual(app.savedPrompts.list(owner(app).id).map((each) => each.name), ["Reviewer"]);

        // Back while Duplicate is on its way: the list stays, and the copy's answer, come later, does not open it (PP-663).
        await press(`${LIBRARY} [data-part=saved-prompt]`);
        await present(`${LIBRARY} [data-part=saved-prompt-duplicate]`, "Reviewer open");
        await page.evaluate(
            `window.realFetch = window.fetch; window.fetch = (url, init) => String(url).endsWith("/duplicate") ? new Promise((done) => setTimeout(done, 400)).then(() => window.realFetch(url, init)) : window.realFetch(url, init); return "true";`,
        );
        await press(`${LIBRARY} [data-part=saved-prompt-duplicate]`);
        await press(`${LIBRARY} .sp-editor-head .icon-button`);
        await until(() => app.savedPrompts.find(owner(app).id, "Reviewer (copy)") !== undefined, "the late copy");
        await until(async () => (await inPage<number>(`return JSON.stringify(document.querySelectorAll("${LIBRARY} [data-part=saved-prompt]").length)`)) === 2, "the copy listed");
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(await has(`${LIBRARY} [data-part=saved-prompt-editor]`), false, "still the list");
        await page.evaluate(`window.fetch = window.realFetch; return "true";`);
        app.savedPrompts.remove(owner(app).id, app.savedPrompts.get(owner(app).id, "Reviewer (copy)").id);
    });
}
