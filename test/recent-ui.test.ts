// The session list's Recent view in a real Chromium (PP-613): one flat list, sessions at work first (running, or waiting
// for an approval), then the rest by last update; Today, 7 days, 30 days, All, kept after a reload; a search in the same
// order; pins and folder groups shaping nothing; archived ones out; `sessions.listOpens: recent`; and a session whose
// subagent works shown at work, by its subagent's time (PP-753). At phone size; with
// PHONE_SHOTS, screenshots at 390 and 1280 px go there.
import { type App, cleanUp, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { SessionsDoc, SubagentsDoc } from "../src/server/docs.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
const DAY = 86_400_000;

/**
 * "hold on" keeps its run going until `release`; "start a helper" starts the subagent "helper", whose run goes on until
 * `releaseHelper` (PP-753); the rest is echoed.
 */
let release: () => void = () => {};
const held = new Promise<void>((resolve) => (release = resolve));
let releaseHelper: () => void = () => {};
const helperHeld = new Promise<void>((resolve) => (releaseHelper = resolve));
const route: FauxResponseStep = async (request) => {
    const { role, text } = lastText(request as never);

    if (/You are the subagent \\"helper\\"/.test(JSON.stringify((request as { messages: unknown[] }).messages))) {
        await helperHeld;

        return fauxAssistantMessage([fauxText("helped")]);
    }

    if (role === "user" && text.endsWith("start a helper")) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "helper", message: "look around" })], { stopReason: "toolUse" });
    }

    if (text.endsWith("hold on")) {
        await held;
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
/** Sessions by what they are: one running, one waiting for an approval (updated long ago), then older and older. */
const ids = {} as Record<"running" | "asking" | "fresh" | "week" | "month" | "old" | "gone", ConversationId>;

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

const shot = async (name: string) => {
    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        await new Promise((resolve) => setTimeout(resolve, 400));
        writeFileSync(join(SHOTS, name), Buffer.from((await page.screenshot()).data, "base64"));
    }
};

const LIST = ".home-list";
const exists = (selector: string) => inPage<boolean>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`);
const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); return "null";`);
const present = (selector: string, what: string) => until(() => exists(selector), what);
const scopeLabel = () => inPage<string>(`return JSON.stringify(document.querySelector('${LIST} [data-part="session-scope"] .scope-label')?.textContent.trim() ?? "")`);
/** The rows' session ids, top to bottom. */
const order = () => inPage<number[]>(`return JSON.stringify([...document.querySelectorAll('${LIST} .session-row')].map((row) => Number(row.dataset.id)))`);
const n = (id: ConversationId) => Number(id);
/** The ids we made, in `order()`'s order: the list may hold none else, but say so if it does. */
const ours = async () => {
    const all = new Set(Object.values(ids).map(n));

    return (await order()).filter((id) => all.has(id));
};

async function chooseScope(label: string): Promise<void> {
    await click(`${LIST} [data-part="session-scope"] .session-scope-button`);
    await present(`${LIST} [data-part="session-scope"] [role="option"]`, "the scope menu");
    await page.evaluate(`[...document.querySelectorAll('${LIST} [data-part="session-scope"] [role="option"]')].find((option) => option.querySelector(".scope-label")?.textContent.trim() === ${JSON.stringify(label)}).click(); return "null";`);
}

const span = (key: string) => click(`${LIST} [data-part="session-recent-spans"] [data-span="${key}"]`);

/** Each session's last update, set as if it was that long ago. */
async function updated(times: Partial<Record<keyof typeof ids, number>>): Promise<void> {
    await app.harness.commit(async (tx) => {
        const doc = await tx.doc(SessionsDoc);

        for (const [name, at] of Object.entries(times)) {
            doc.items[String(ids[name as keyof typeof ids])]!.updatedAt = at;
        }
    }, context);
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(route));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "recent-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);

    for (const name of ["old", "month", "week", "fresh", "asking", "running", "gone"] as const) {
        ids[name] = await newSession(app);
    }

    await app.commands.updateSession(ids.gone, owner(app), { archived: true, title: "gone narwhal" });

    // Every title has "narwhal"; three have "zebra" too, for a search that keeps some.
    for (const name of ["old", "month", "week", "fresh", "asking", "running"] as const) {
        await app.commands.updateSession(ids[name], owner(app), { title: `${name} narwhal${["running", "week", "old"].includes(name) ? " zebra" : ""}` });
    }

    const now = Date.now();

    // Never answered: the app closing at the end ends it.
    app.approvals
        .request({ id: "recent-ui-1", conversationId: ids.asking, taskId: 1 as never, callId: "call-1", tool: "bash", subject: "npm publish", reason: "Publishes", createdAt: now }, context)
        .catch(() => undefined);
    await until(() => app.sessions(owner(app)).find((each) => each.id === n(ids.asking))?.waiting === true, "the call waiting");
    await app.commands.submit(ids.running, owner(app), { text: "please hold on", requestId: "recent-hold-1" });
    await until(() => app.sessions(owner(app)).find((each) => each.id === n(ids.running))?.busy === true, "the running session");
    // The one waiting for an approval was last updated 50 days ago: at work, it still comes first, in every span.
    await updated({ asking: now - 50 * DAY, fresh: now - 2_000, week: now - 3 * DAY, month: now - 20 * DAY, old: now - 60 * DAY, gone: now - 1_000 });
    // The running one was started from "week" (PP-616): Recent goes by a session's own work, so "week" keeps its place in
    // time, without a working ring, though its linked session runs.
    await app.harness.commit(async (tx) => {
        (await tx.doc(SessionsDoc)).items[String(ids.running)]!.linkedFrom = { id: n(ids.week) };
    }, context);
    await page.navigate(`${base}/`);
    await until(async () => await exists(`${LIST} .session-row[data-id="${n(ids.old)}"]`), "the session list", 20_000);
});

after(() =>
    cleanUpAll(
        () => release(),
        () => releaseHelper(),
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

test("Recent lists sessions at work first, then the rest by last update, and its spans filter them", real, async () => {
    // A pinned session keeps its place in time: Recent has no Pinned section.
    await page.evaluate(`(async () => (await import("/theme.js")).togglePin(${n(ids.month)}))(); return "null";`);
    await chooseScope("Recent");
    await present(`${LIST} [data-part="session-recent-spans"]`, "Recent's spans");
    assert.equal(await scopeLabel(), "Recent");
    await span("all");
    await until(async () => (await ours()).length === 6, "every session but the archived one");

    const all = [ids.running, ids.asking, ids.fresh, ids.week, ids.month, ids.old].map(n);

    assert.deepEqual(await ours(), all, "running, waiting, then by last update");
    assert.deepEqual(await order(), all, "nothing else in the list, no archived session");
    assert.equal(await exists(`${LIST} [data-group="pinned"]`), false, "no Pinned section");
    assert.equal(await exists(`${LIST} .session-row[data-id="${n(ids.gone)}"]`), false, "the archived session left out");
    assert.equal(await exists(`${LIST} [data-part="session-group-head"]`), false, "one flat list, no heads");
    // Started the running one, runs nothing itself: no ring in Recent (PP-616); the running one has its own.
    assert.equal(await exists(`${LIST} .session-row[data-id="${n(ids.week)}"] .status-work`), false, "no working ring for linked work");
    assert.equal(await exists(`${LIST} .session-row[data-id="${n(ids.running)}"] .status-work`), true, "the running one's ring");

    // Each row says when it was last updated, in the row's time.
    const times = await inPage<Record<string, string>>(
        `return JSON.stringify(Object.fromEntries([...document.querySelectorAll('${LIST} .session-row')].map((row) => [row.dataset.id, row.querySelector(".session-time").textContent.trim()])))`,
    );

    assert.equal(times[n(ids.asking)], "waits");
    assert.match(times[n(ids.running)]!, /^\d+(s|m \d+s)$/, "the running one: how long it works");
    assert.equal(times[n(ids.fresh)], "now");
    // Past yesterday, a date (with its year when it is another year's).
    assert.match(times[n(ids.week)]!, /^[A-Z][a-z]{2} \d{1,2}(, \d{4})?$/);
    assert.match(times[n(ids.old)]!, /^[A-Z][a-z]{2} \d{1,2}(, \d{4})?$/);

    // Each span's chip is a 40 px target on a phone: measured at rest, as PP-682's row.
    await page.still(`${LIST} [data-part="session-recent-spans"]`);
    const chips = await inPage<{ text: string; height: number; pressed: string }[]>(
        `return JSON.stringify([...document.querySelectorAll('${LIST} [data-part="session-recent-spans"] button')].map((chip) => ({ text: chip.textContent.trim(), height: chip.getBoundingClientRect().height, pressed: chip.getAttribute("aria-pressed") })))`,
    );

    assert.deepEqual(chips.map((chip) => chip.text), ["Today", "7 days", "30 days", "All"]);
    assert.ok(chips.every((chip) => chip.height >= 40), `chips 40 px tall: ${chips.map((chip) => chip.height)}`);
    assert.deepEqual(chips.map((chip) => chip.pressed), ["false", "false", "false", "true"]);
    await shot("recent-390.jpg");
    await page.setViewport(VIEWPORTS.desktop);
    await shot("recent-1280.jpg");
    await page.setViewport(VIEWPORTS.mobile);

    // A span keeps the rows it shares with the last one: the same elements, not drawn anew.
    await page.evaluate(`window.keptRow = document.querySelector('${LIST} .session-row[data-id="${n(ids.fresh)}"]'); return "null";`);
    await span("30d");
    await until(async () => (await ours()).length === 5, "30 days");
    assert.deepEqual(await ours(), [ids.running, ids.asking, ids.fresh, ids.week, ids.month].map(n));
    assert.equal(await inPage<boolean>(`return JSON.stringify(window.keptRow === document.querySelector('${LIST} .session-row[data-id="${n(ids.fresh)}"]'))`), true, "the row kept");
    await span("7d");
    await until(async () => (await ours()).length === 4, "7 days");
    assert.deepEqual(await ours(), [ids.running, ids.asking, ids.fresh, ids.week].map(n));
    await span("today");
    await until(async () => (await ours()).length === 3, "today");
    // At work shows whatever the span: the one waiting was updated 50 days ago.
    assert.deepEqual(await ours(), [ids.running, ids.asking, ids.fresh].map(n));
    assert.equal(await inPage<boolean>(`return JSON.stringify(window.keptRow === document.querySelector('${LIST} .session-row[data-id="${n(ids.fresh)}"]'))`), true, "the row kept across spans");
});

test("Recent's span and scope are kept after a reload, and a search keeps its order", real, async () => {
    await span("7d");
    await until(async () => (await ours()).length === 4, "7 days");
    await page.navigate(`${base}/`);
    await present(`${LIST} [data-part="session-recent-spans"]`, "Recent again after the reload");
    assert.equal(await scopeLabel(), "Recent");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('${LIST} [data-part="session-recent-spans"] [aria-pressed="true"]')?.dataset.span ?? "")`), "7d");
    await until(async () => (await ours()).length === 4, "the rows of 7 days");
    assert.deepEqual(await ours(), [ids.running, ids.asking, ids.fresh, ids.week].map(n));

    // A search, in the same order, within the span.
    await span("all");
    await until(async () => (await ours()).length === 6, "all");
    await page.evaluate(
        `const field = document.querySelector('${LIST} [data-part="session-search"] input'); field.value = "narwhal"; field.dispatchEvent(new Event("input", { bubbles: true })); return "null";`,
    );
    await until(async () => await exists(`${LIST} [data-part="session-group-head"]`), "the matches' head");
    assert.deepEqual(await ours(), [ids.running, ids.asking, ids.fresh, ids.week, ids.month, ids.old].map(n));
    await page.evaluate(
        `const field = document.querySelector('${LIST} [data-part="session-search"] input'); field.value = "zebra"; field.dispatchEvent(new Event("input", { bubbles: true })); return "null";`,
    );
    await until(async () => (await ours()).length === 3, "the search narrowed");
    assert.deepEqual(await ours(), [ids.running, ids.week, ids.old].map(n), "matches in Recent's order");
    // Within the span too: 7 days leaves the old one out.
    await span("7d");
    await until(async () => (await ours()).length === 2, "the search within 7 days");
    assert.deepEqual(await ours(), [ids.running, ids.week].map(n));
    await span("all");
    await page.evaluate(
        `const field = document.querySelector('${LIST} [data-part="session-search"] input'); field.value = ""; field.dispatchEvent(new Event("input", { bubbles: true })); return "null";`,
    );
});

test("the list opens on Recent when the person chose it, and Appearance names it", real, async () => {
    await chooseScope("All");
    app.setListOpens(owner(app), "recent");
    await page.navigate(`${base}/`);
    await until(async () => await exists(`${LIST} .session-row`), "the session list again");
    await until(async () => (await scopeLabel()) === "Recent", "Recent as the app opens");
    await page.evaluate(`(async () => (await import("/store.js")).openSheet({ type: "appearance" }))(); return "null";`);
    await until(
        async () => await inPage<boolean>(`return JSON.stringify([...document.querySelectorAll(".setting-row")].some((row) => row.textContent.includes("Session list opens on") && row.querySelector("button.on")?.textContent.trim() === "Recent"))`),
        "the setting in Appearance",
    );
    await inPage(`[...document.querySelectorAll(".setting-row")].find((row) => row.textContent.includes("Session list opens on")).scrollIntoView({ block: "center" }); return "null";`);
    await shot("recent-setting-390.jpg");
    app.setListOpens(owner(app), "last");
});

test("a session idle long ago whose subagent works shows at work: on top, the ring, the subagent's time; then its own place again (PP-753)", real, async () => {
    await page.navigate(`${base}/`);
    await until(async () => await exists(`${LIST} .session-row`), "the session list again");

    if ((await scopeLabel()) !== "Recent") {
        await chooseScope("Recent");
    }

    await span("all");
    const parent = await newSession(app);

    await app.commands.updateSession(parent, owner(app), { title: "parent narwhal" });
    await app.commands.submit(parent, owner(app), { text: "please start a helper", requestId: "recent-helper-1" });
    const helper = async () => (await app.harness.snapshot(SubagentsDoc, parent, context))?.agents.helper;

    await until(async () => {
        const record = await helper();

        return record !== undefined && app.isBusy(record.conversationId) && !app.isBusy(parent);
    }, "the helper at work, its parent idle", 20_000);

    // The parent last updated 22 minutes ago; its subagent last active a minute ago (asked, and the stall watch's mark of
    // its progress). Written again if the watch's look lands after it.
    const now = Date.now();
    const agentAt = now - 60_000;

    await until(async () => {
        const record = (await helper())!;

        if (record.askedAt !== agentAt || record.stall?.since !== agentAt || record.step !== undefined) {
            await app.harness.commit(async (tx) => {
                const kept = (await tx.doc(SubagentsDoc, parent)).agents.helper!;

                kept.askedAt = agentAt;
                kept.stall = { since: agentAt };
                delete kept.step;
            }, context);
            await app.harness.commit(async (tx) => {
                (await tx.doc(SessionsDoc)).items[String(parent)]!.updatedAt = now - 22 * 60_000;
            }, context);
        }

        return (await inPage<string>(`return JSON.stringify(document.querySelector('${LIST} .session-row[data-id="${n(parent)}"] .session-time')?.textContent.trim() ?? "")`)) === "1m";
    }, "the parent's time from its subagent", 20_000);

    const row = `${LIST} .session-row[data-id="${n(parent)}"]`;
    const top = await order();

    await shot("recent-subagent-390.jpg");
    await page.setViewport(VIEWPORTS.desktop);
    await shot("recent-subagent-1280.jpg");
    await page.setViewport(VIEWPORTS.mobile);

    assert.equal(await exists(`${row} .status-work`), true, "the working ring, as on a busy row");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('${row} .session-fork')?.textContent.trim() ?? "")`), "1", "the ⑂ 1 badge stays");
    assert.deepEqual(new Set(top.slice(0, 3)), new Set([n(ids.running), n(parent), n(ids.asking)]), `at work on top: ${top}`);
    assert.ok(top.indexOf(n(parent)) < top.indexOf(n(ids.asking)), "by its subagent's time, above the one waiting since 50 days");

    // The subagent answers; its report runs in the parent, which then rests. Set 22 minutes back, it drops to its own
    // place, below the fresh one, with its own time and no ring.
    releaseHelper();
    await until(async () => {
        const record = await helper();

        return record?.answeredAt !== undefined && !app.isBusy(record.conversationId) && !app.isBusy(parent);
    }, "the helper done, its report read", 20_000);
    await until(() => {
        const agents = app.sessions(owner(app)).find((each) => each.id === n(parent))?.subagents;

        return agents !== undefined && (agents.working ?? 0) + (agents.waiting ?? 0) === 0 && !("at" in agents);
    }, "no subagent at work, and no time of theirs");
    await app.harness.commit(async (tx) => {
        (await tx.doc(SessionsDoc)).items[String(parent)]!.updatedAt = Date.now() - 22 * 60_000;
    }, context);
    await until(async () => (await inPage<string>(`return JSON.stringify(document.querySelector('${row} .session-time')?.textContent.trim() ?? "")`)) === "22m", "its own time again");
    const after = await order();

    assert.equal(await exists(`${row} .status-work`), false, "no ring");
    assert.ok(after.indexOf(n(ids.fresh)) < after.indexOf(n(parent)) && after.indexOf(n(parent)) < after.indexOf(n(ids.week)), `by its own update: ${after}`);
});
