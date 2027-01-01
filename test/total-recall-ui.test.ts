// Total Recall in the app (PP-651): a summary's e#id is a link, and a tap shows that message with the earlier history
// joined above the transcript; one the transcript cannot reach opens with the messages around it in a sheet; Menu ›
// Compact context has the two switches (Total Recall, and recall across providers). In a real Chromium, at phone size,
// against the app's own server.
import { type App, cleanUp, cleanUpAll, context, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { AssistantEntry, CompactionEntry, type ConversationId, UserEntry } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import { describeLayout, layoutCheck, parseLayout } from "../src/server/layout-check.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

/** With PHONE_SHOTS set to a folder, each layout check's picture and report go there. */
const SHOTS = process.env.PHONE_SHOTS;
const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;
/** The entry ids of the questions before the compaction, by turn. */
const asked: number[] = [];

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

/** Run `script` in the page and wait for what it returns (kept on the page, as test/view-parts-ui.test.ts does). */
async function settled<T>(script: string): Promise<T> {
    await page.evaluate(`
        window.settled = undefined;
        (async () => { ${script} })().then(
            (value) => (window.settled = { value }),
            (error) => (window.settled = { error: String(error?.stack ?? error) }),
        );
        return "started";
    `);
    await until(async () => (await inPage<boolean>(`return JSON.stringify(window.settled !== undefined)`)) === true, "the script's end");
    const result = await inPage<{ value?: string; error?: string }>(`return JSON.stringify(window.settled)`);

    if (result.error !== undefined) {
        throw new Error(result.error);
    }

    return JSON.parse(result.value ?? "null") as T;
}

const waitFor = (script: string, what: string, timeoutMs = 10_000) => until(async () => (await settled<boolean>(script)) === true, what, timeoutMs);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    session = await newSession(app);
    await app.harness.commit(async (tx) => {
        for (let n = 0; n < 12; n++) {
            asked.push(Number((await tx.appendEntry(UserEntry, session, { model: [user(`Question ${n}${n === 3 ? ": the bucket is called heron-archive" : ""}`)] })).id));
            await tx.appendEntry(AssistantEntry, session, { model: [fauxAssistantMessage([fauxText(`Answer ${n}`)])] });
        }

        const summary = `The conversation history before this point was compacted into the following summary:\n\n<summary>\n## Goal\n- Archive the logs [src: e#${asked[3]}]\n</summary>`;

        await tx.appendEntry(CompactionEntry, session, { model: [user(summary)], head: "self", data: { reason: "manual" } });

        for (let n = 12; n < 16; n++) {
            await tx.appendEntry(UserEntry, session, { model: [user(`Question ${n}`)] });
            await tx.appendEntry(AssistantEntry, session, { model: [fauxAssistantMessage([fauxText(`Answer ${n}`)])] });
        }
    }, context);
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "total-recall-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await waitFor(`return JSON.stringify((await import("/store.js")).store.state.sessionsLoaded === true)`, "the session list", 20_000);
    await page.navigate(`${base}/s/${Number(session)}`);
    await waitFor(`return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${Number(session)} && document.querySelector(".divider button[aria-expanded]") !== null)`, "the session", 20_000);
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

test("a summary's e#id is a link: a tap shows that message, with the earlier history joined above the transcript", real, async () => {
    // The compaction's line, not "Show earlier messages" above it.
    await page.evaluate(`document.querySelector(".divider button[aria-expanded]").click(); return "null";`);
    await waitFor(`return JSON.stringify(document.querySelector(".divider-body a.cite") !== null)`, "the summary's source link");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector(".divider-body a.cite").textContent)`), `e#${asked[3]}`);
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.getElementById("entry-${asked[3]}") === null)`), true, "not drawn before the tap");

    await page.evaluate(`document.querySelector(".divider-body a.cite").click(); return "null";`);
    await waitFor(
        `
        const row = document.getElementById("entry-${asked[3]}");
        const box = row?.getBoundingClientRect();

        return JSON.stringify(box !== undefined && box.bottom > 0 && box.top < innerHeight && row.textContent.includes("heron-archive"));
    `,
        "the message on screen",
    );
});

test("a message the transcript cannot reach opens with those around it in a sheet", real, async () => {
    await settled(`(await import("/store.js")).openSheet({ type: "around", entryId: ${asked[3]} }); return "null";`);
    await waitFor(`return JSON.stringify(document.querySelector("[data-part=around] [data-target]")?.textContent.includes("heron-archive") === true)`, "the sheet's message");

    const shown = await inPage<string[]>(`return JSON.stringify([...document.querySelectorAll("[data-part=around] .around-entry")].map((each) => each.dataset.entry))`);

    assert.ok(shown.includes(String(asked[2])) && shown.includes(String(asked[4])), `the messages around it (${shown.join(", ")})`);
    await settled(`(await import("/store.js")).closeSheet(); return "null";`);
});

// What this change draws, checked at each width: the summary's links, the sheet of messages around one, the switches.
const OURS = /a\.cite|around|total-recall|Total Recall|Recall across|After compacting/i;

for (const [size, viewport] of [
    ["390", VIEWPORTS.mobile],
    ["1280", VIEWPORTS.desktop],
    ["1920", { width: 1920, height: 1080, scale: 1, mobile: false }],
] as const) {
    test(`at ${size} px: the summary's links, the sheet around a message and the switches pass the layout check`, real, async () => {
        await page.setViewport(viewport);
        await new Promise((resolve) => setTimeout(resolve, 400));

        const views = [
            ["summary", `document.querySelector(".divider button[aria-expanded=false]")?.click(); await new Promise((r) => setTimeout(r, 300)); document.querySelector(".divider-body").scrollIntoView({ block: "center" });`],
            ["around", `(await import("/store.js")).openSheet({ type: "around", entryId: ${asked[3]} }); await new Promise((r) => setTimeout(r, 800));`],
            ["switches", `(await import("/store.js")).openSheet({ type: "compact" }); await new Promise((r) => setTimeout(r, 500)); document.querySelector("[data-part=total-recall]").scrollIntoView({ block: "center" });`],
        ] as const;

        for (const [name, script] of views) {
            await settled(`${script} return "null";`);
            await new Promise((resolve) => setTimeout(resolve, 500));

            const report = parseLayout(JSON.parse(await page.evaluate(`return JSON.stringify(${layoutCheck(viewport.width)})`)), viewport.width);

            assert.ok(report, "a layout report");

            if (SHOTS !== undefined) {
                mkdirSync(SHOTS, { recursive: true });
                writeFileSync(join(SHOTS, `total-recall-${name}-${size}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
                writeFileSync(join(SHOTS, `total-recall-${name}-${size}.txt`), `${describeLayout(report)}\n`);
            }

            const ours = [...report.issues, ...report.found].filter((each) => OURS.test(JSON.stringify(each)));

            await settled(`(await import("/store.js")).closeSheet(); return "null";`);
            assert.deepEqual(ours, [], `${name} at ${size} px: ${describeLayout(report)}`);
        }

        await page.setViewport(VIEWPORTS.mobile);
    });
}

test("Menu › Compact context has Total Recall's two switches, on by default", real, async () => {
    await settled(`(await import("/store.js")).openSheet({ type: "compact" }); return "null";`);
    await waitFor(`return JSON.stringify(document.querySelector("[data-part=total-recall-cross-provider] [role=switch]") !== null)`, "the switches");

    const on = () => inPage<boolean[]>(`return JSON.stringify(["total-recall-on", "total-recall-cross-provider"].map((part) => document.querySelector("[data-part=" + part + "] [role=switch]").getAttribute("aria-checked") === "true"))`);

    assert.deepEqual(await on(), [true, true]);
    await page.evaluate(`document.querySelector("[data-part=total-recall-cross-provider] [role=switch]").click(); return "null";`);
    await until(() => !app.config.crossProviderRecall, "recall across providers off");
    await waitFor(`return JSON.stringify(document.querySelector("[data-part=total-recall-cross-provider] [role=switch]").getAttribute("aria-checked") === "false")`, "the switch off");
    await page.evaluate(`document.querySelector("[data-part=total-recall-on] [role=switch]").click(); return "null";`);
    await until(() => !app.totalRecall.enabled(), "Total Recall off");
    assert.equal(app.loader.enabled("total-recall.ts"), false);
    await page.evaluate(`document.querySelector("[data-part=total-recall-on] [role=switch]").click(); return "null";`);
    await until(() => app.totalRecall.enabled(), "Total Recall on again");
    app.config.crossProviderRecall = true;
    assert.ok(owner(app));
});
