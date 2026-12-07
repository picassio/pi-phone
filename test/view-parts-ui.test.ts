// A long session's view comes in parts, newest first (PP-607), and the web works with it as it did with a whole one: the
// newest rows show first, all of the transcript is there once the parts came (scrolling back reaches its first message,
// and the history before its compaction), Find searches all of it and jumps to an old message, and a Find opened while
// parts still come waits for them. In a real Chromium, at phone size, against the app's own server.
import { type App, cleanUp, cleanUpAll, context, fakeTab, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AssistantEntry, CompactionEntry, type ConversationId, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import { viewParts } from "../src/server/room.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let long: ConversationId;
/** The long session's order of entries, as a tab of older code gets it whole. */
let whole: number[] = [];
const sizes = { ...viewParts };
/** Turns before the compaction (in earlier history), and after it (the active transcript). */
const EARLIER = 30;
const TURNS = 250;

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });

/** What a turn's question says: a word of its own for the turns Find looks for. */
const question = (n: number) => `Question ${n}${n === 5 ? " kumquat" : n === EARLIER + 2 ? " persimmon" : ""}`;

/** Turns `from` to `to` (not included): a question, Pi's call, its result, and Pi's answer. */
async function addTurns(id: ConversationId, from: number, to: number): Promise<void> {
    for (let n = from; n < to; ) {
        await app.harness.commit(async (tx) => {
            for (let batch = 0; batch < 50 && n < to; batch++, n++) {
                const call = fauxToolCall("bash", { command: `echo ${n}` }, { id: `call-${n}` });

                await tx.appendEntry(UserEntry, id, { model: [user(question(n))] });
                await tx.appendEntry(AssistantEntry, id, { model: [fauxAssistantMessage([call], { stopReason: "toolUse" })] });
                await tx.appendEntry(ToolResultEntry, id, {
                    model: [{ role: "toolResult", toolCallId: call.id, toolName: "bash", content: [{ type: "text", text: `${n}` }], isError: false, timestamp: Date.now() }],
                    data: { diagnostics: [] },
                });
                await tx.appendEntry(AssistantEntry, id, { model: [fauxAssistantMessage([fauxText(`Answer ${n}: ${"words ".repeat(200)}`)])] });
            }
        }, context);
    }
}

/** Run a script in the page and read back the JSON it returns. */
async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

/**
 * Run `script` in the page and wait for what it returns, kept on the page: a promise a script waits on across frames
 * can be collected before it settles, which fails the call.
 */
async function settled<T>(script: string): Promise<T> {
    await page.evaluate(`
        window.settled = undefined;
        window.settling = (async () => { ${script} })().then(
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

/** Wait until a script in the page returns true. */
const waitFor = (script: string, what: string, timeoutMs = 10_000) =>
    until(async () => (await settled<boolean>(script)) === true, what, timeoutMs);

/** The user rows the transcript draws now, by their text. */
const userRows = () =>
    inPage<string[]>(`return JSON.stringify([...document.querySelectorAll(".transcript .user-row")].map((row) => row.textContent.trim()))`);

/** Whether a user row with exactly this question shows (`Question 3` is not `Question 30`). */
const hasRow = (rows: string[], n: number) => rows.some((row) => new RegExp(`${question(n)}(?!\\d)`).test(row));

/**
 * The session list, freshly loaded at phone size, then the long session opened from inside the app, as a person taps
 * it: each view the store takes from then on is noted (`window.views`: how many entries it has, and how many more come).
 */
async function openLong(): Promise<void> {
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/`);
    await waitFor(`return JSON.stringify((await import("/store.js")).store.state.sessionsLoaded === true)`, "the session list");
    await settled(`
        const { store, navigate } = await import("/store.js");
        let before = store.state.view;

        window.views = [];
        store.subscribe((state) => {
            if (state.view !== before && state.view.conversation?.id === ${Number(long)}) {
                window.views.push({ order: state.view.order.length, more: state.view.more });
            }

            before = state.view;
        });
        navigate(${Number(long)});

        return "null";
    `);
    await waitFor(
        `
        const { view } = (await import("/store.js")).store.state;

        return JSON.stringify(view.conversation?.id === ${Number(long)} && view.more === 0 && view.order.length === ${whole.length});
    `,
        "the whole view",
        20_000,
    );
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    long = await newSession(app);
    await addTurns(long, 0, EARLIER);
    await app.harness.commit(async (tx) => {
        await tx.appendEntry(CompactionEntry, long, { model: [user("Summary of the first turns")], head: "self", data: { reason: "threshold" } });
    }, context);
    await addTurns(long, EARLIER, EARLIER + TURNS);
    // Small parts, so that this session's view comes in many.
    viewParts.bytes = 16 * 1024;
    const tab = fakeTab(long, owner(app), 2);

    await app.attach(tab.client);
    whole = (tab.last("view")!.order as number[]) ?? [];
    app.detach(tab.client);
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "view-parts-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await waitFor(`return JSON.stringify((await import("/store.js")).store.state.sessionsLoaded === true)`, "the session list", 20_000);
});

after(() =>
    cleanUpAll(
        () => Object.assign(viewParts, sizes),
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

test("a long session opens with its newest rows, and the rest of its transcript comes after them", real, async () => {
    assert.equal(whole.length, 1 + TURNS * 4, "the compaction, then four entries a turn");
    await openLong();
    const views = await inPage<{ order: number; more: number }[]>(`return JSON.stringify(window.views)`);

    assert.ok(views[0]!.more > 0, "the first view says more is to come");
    assert.ok(views[0]!.order < whole.length / 5, `the first view is a part (${views[0]!.order} of ${whole.length})`);
    assert.ok(new Set(views.map((view) => view.order)).size > 10, "it grew in many parts");
    assert.equal(views.at(-1)!.more, 0);

    // The newest rows show, at the bottom, and the oldest wait behind "Show earlier messages".
    const rows = await userRows();

    assert.ok(hasRow(rows, EARLIER + TURNS - 1), `the newest message (${rows.length} rows, the last: ${rows.slice(-2).join(" | ")})`);
    assert.ok(!hasRow(rows, EARLIER), "not the oldest");
    assert.ok(rows.length <= 40, `a fresh open's rows (${rows.length})`);
});

test("scrolling back reaches the first message, and the history before the compaction", real, async () => {
    await openLong();

    // "Show earlier messages" until the transcript's first row shows, then the history's button.
    for (let step = 0; step < 40; step++) {
        const clicked = await settled<boolean>(`
            const button = [...document.querySelectorAll(".transcript .divider button")]
                .find((each) => each.textContent.trim() === "Show earlier messages");

            button?.click();
            await new Promise((resolve) => setTimeout(resolve, 150));

            return JSON.stringify(button !== undefined);
        `);

        if (!clicked || hasRow(await userRows(), 0)) {
            break;
        }
    }

    const rows = await userRows();

    for (let n = 0; n < EARLIER + TURNS; n++) {
        assert.ok(hasRow(rows, n), `the message of turn ${n}`);
    }
});

test("a jump to a message whose part has not come yet waits for it", real, async () => {
    await openLong();
    // As while parts still come: only the newest entries are here.
    await settled(`
        const { store } = await import("/store.js");
        const { jumpToEntry } = await import("/chat.js");
        const full = store.state.view;
        const target = [...full.entries.values()].find((entry) => entry.kind === "user" && entry.text.includes("persimmon")).id;
        const newest = full.order.slice(-24);

        store.set({ transcriptFrom: null, view: { ...full, order: newest, entries: new Map(newest.map((id) => [id, full.entries.get(id)])), more: full.order.length - 24 } });
        window.full = full;
        jumpToEntry(target);

        return "null";
    `);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(
        await settled<unknown[]>(`return JSON.stringify((await import("/store.js")).store.state.notices ?? [])`),
        [],
        "no notice that it is in earlier history",
    );
    // Its part comes.
    await settled(`(await import("/store.js")).store.set({ view: { ...window.full, more: 0 } }); return "null";`);
    await waitFor(
        `
        const row = [...document.querySelectorAll(".transcript .user-row")].find((each) => each.textContent.includes("persimmon"));
        const box = row?.getBoundingClientRect();

        return JSON.stringify(box !== undefined && box.bottom > 0 && box.top < innerHeight);
    `,
        "the message on screen",
    );
});

test("Find searches the whole session, waits for parts still to come, and jumps to an old message", real, async () => {
    await openLong();

    // As while parts still come: Find says so, and searches the earlier history once they all came.
    await settled(`
        const { store, openSheet } = await import("/store.js");

        store.set((state) => ({ view: { ...state.view, more: 40 } }));
        openSheet({ type: "find", query: "kumquat" });

        return "null";
    `);
    await waitFor(`return JSON.stringify(document.querySelector("[data-part=find-loading]")?.textContent.includes("Loading the rest of this session") === true)`, "Find waits for the parts");
    assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll(".find-result").length)`), 0);
    await settled(`
        const { store } = await import("/store.js");

        store.set((state) => ({ view: { ...state.view, more: 0 } }));

        return "null";
    `);
    await waitFor(`return JSON.stringify(document.querySelectorAll(".find-result").length === 1 && document.querySelector("[data-part=find-loading]") === null)`, "the message in earlier history");

    // A message of the transcript's oldest part, not drawn: Find finds it, and the jump shows it.
    await settled(`(await import("/store.js")).closeSheet(); return "null";`);
    await waitFor(`return JSON.stringify(document.querySelector(".find-input") === null)`, "Find closed");
    await settled(`
        const { openSheet } = await import("/store.js");

        openSheet({ type: "find", query: "persimmon" });

        return "null";
    `);
    await waitFor(
        `return JSON.stringify(document.querySelector(".find-input")?.value === "persimmon" && [...document.querySelectorAll(".find-result")].map((each) => each.textContent.includes("persimmon")).join() === "true")`,
        "the oldest part's message",
    );
    assert.equal(hasRow(await userRows(), EARLIER + 2), false, "not drawn before the jump");
    await page.evaluate(`document.querySelector(".find-result").click(); return "null";`);
    await waitFor(
        `
        const row = [...document.querySelectorAll(".transcript .user-row")].find((each) => each.textContent.includes("persimmon"));
        const box = row?.getBoundingClientRect();

        return JSON.stringify(box !== undefined && box.bottom > 0 && box.top < innerHeight);
    `,
        "the old message on screen",
    );
});
