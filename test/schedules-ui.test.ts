// Archiving a session with repeating schedules (PP-338, from pi-pocket #215): a notice says how many keep running and
// leads to them; the Schedules sheet marks each schedule of an archived session. With PHONE_SHOTS set to a folder,
// screenshots at 390 and 1280 px go there.
import { type App, cleanUp, cleanUpAll, context, newSession, openApp, owner, recordCost, root, scriptedModel, until } from "./helpers.ts";
import { ScheduleDoc } from "../src/server/docs.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;

async function shot(name: string): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
}

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel(() => fauxAssistantMessage([fauxText("done")])));
    const handler = createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} });

    server = createServer((request, response) => {
        void handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "schedules-ui-")), load: async () => undefined, save: () => {} });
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

const notice = () => inPage<string>(`return JSON.stringify([...document.querySelectorAll(".notice .notice-text")].map((each) => each.textContent).join(" | "))`);
const marked = () => inPage<string>(`return JSON.stringify(document.querySelector(".schedule [data-part=state-tag]")?.textContent.trim() ?? "")`);

for (const [size, viewport] of [["390", VIEWPORTS.mobile], ["1280", VIEWPORTS.desktop]] as const) {
    test(`at ${size} px, archiving says the repeating schedules keep running, and leads to them, marked`, real, async () => {
        const id = await newSession(app);

        await app.commands.updateSession(id, owner(app), { title: `Nightly checks ${size}` });
        await app.commands.schedule(id, owner(app), { when: "every 20m ping", zone: "UTC" });
        await page.setViewport(viewport);
        await page.navigate(`${base}/`);
        await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part=session-row][data-id="${Number(id)}"]') !== null)`), "the row", 20_000);

        // As the row's Archive does.
        await inPage(`(await import("/sessions.js")).setArchived([${Number(id)}], true); return "null";`);
        await until(async () => (await notice()).includes("keeps 1 repeating schedule running"), "the notice");
        assert.match(await notice(), new RegExp(`“Nightly checks ${size}” keeps 1 repeating schedule running\\. (Tap|Click) to see it\\.`));
        await shot(`archive-notice-${size}`);

        await inPage(`[...document.querySelectorAll(".notice")].find((each) => each.textContent.includes("repeating schedule")).click(); return "null";`);
        await until(async () => (await marked()) === "Session archived", "the schedule marked in the sheet", 20_000);
        assert.equal(await inPage<string>(`return JSON.stringify(location.pathname)`), `/s/${Number(id)}`);
        await shot(`schedules-archived-${size}`);
    });
}

for (const [size, viewport] of [["390", VIEWPORTS.mobile], ["1280", VIEWPORTS.desktop]] as const) {
    test(`at ${size} px, the Schedules sheet says how often a repeat skipped while its last message waited (PP-571)`, real, async () => {
        const id = await newSession(app);
        const repeat = await app.commands.schedule(id, owner(app), { when: "every 20m check the deploy", zone: "UTC" });
        const skippedLine = () => inPage<string>(`return JSON.stringify(document.querySelector('[data-part="schedule-skipped"]')?.textContent.trim() ?? "")`);

        // As the schedule's task counts a skipped time (`Schedules.#skip`, test/schedules-queue.test.ts).
        await app.harness.commit(async (tx) => {
            const item = (await tx.doc(ScheduleDoc, id)).items[repeat.id]!;

            item.skipped = 2;
            item.skippedAt = Date.now();
        }, context);
        await page.setViewport(viewport);
        await page.navigate(`${base}/s/${Number(id)}`);
        await until(
            async () => await inPage<boolean>(`
                const { store, openSheet } = await import("/store.js");
                if (store.state.sessions.length === 0) return JSON.stringify(false);
                openSheet({ type: "schedules" });
                return JSON.stringify(document.querySelector(".schedule") !== null);
            `),
            "the sheet",
            20_000,
        );
        await until(async () => (await skippedLine()) !== "", "the skipped line");
        assert.equal(await skippedLine(), "Skipped 2 times: its last message still waited.");
        await shot(`schedules-skipped-${size}`);
        await app.commands.cancelSchedule(id, owner(app), repeat.id);
    });
}

const LARGE = { width: 1920, height: 1080, scale: 1, mobile: false };

for (const [size, viewport] of [["390", VIEWPORTS.mobile], ["1280", VIEWPORTS.desktop], ["1920", LARGE]] as const) {
    test(`at ${size} px, a repeat a spend limit holds back says it skips, and how often it did (PP-596)`, real, async () => {
        const id = await newSession(app);
        const repeat = await app.commands.schedule(id, owner(app), { when: "every 20m check the deploy", zone: "UTC" });
        const text = (selector: string) => inPage<string>(`return JSON.stringify(document.querySelector('${selector}')?.textContent.replace(/\\s+/g, " ").trim() ?? "")`);

        // As the schedule's task counts a time a spend limit held back (`Schedules`, test/schedules.test.ts).
        await app.harness.commit(async (tx) => {
            const item = (await tx.doc(ScheduleDoc, id)).items[repeat.id]!;

            item.spendSkipped = 3;
            item.spendSkippedAt = Date.now();
        }, context);
        await app.spend.setSessionBudget(owner(app), id, 1);
        await recordCost(app, id, 2);
        await until(() => app.spend.sessionSpent(id) === 2, "the spend to be known");

        try {
            await page.setViewport(viewport);
            await page.navigate(`${base}/s/${Number(id)}`);
            await until(
                async () => await inPage<boolean>(`
                    const { store, openSheet } = await import("/store.js");
                    if (store.state.sessions.length === 0) return JSON.stringify(false);
                    openSheet({ type: "schedules" });
                    return JSON.stringify(document.querySelector(".schedule") !== null);
                `),
                "the sheet",
                20_000,
            );
            await until(async () => (await text('[data-part="schedule-spend-skipped"]')) !== "", "the skipped line");
            assert.equal(await text('[data-part="schedule-spend-skipped"]'), "Skipped 3 times for a spend limit.");
            await shot(`schedules-spend-skipped-${size}`);

            await inPage(`(await import("/store.js")).openSheet({ type: "running" }); return "null";`);
            await until(async () => (await text('[data-part="running-spend-skipped"]')) !== "", "the board's skipped line", 20_000);
            assert.equal(await text('[data-part="running-spend-skipped"]'), "Skipped 3 times for a spend limit.");
            assert.match(await text(".rb-held"), /this session reached its \$1\.00 spend limit\. At its time it is skipped, unless that changes first\./);
            await inPage(`document.querySelector(".rb-held").scrollIntoView({ block: "center" }); return "null";`);
            await shot(`running-spend-skipped-${size}`);
        } finally {
            await app.commands.cancelSchedule(id, owner(app), repeat.id);
            await app.spend.setSessionBudget(owner(app), id, null);
        }
    });
}

for (const [size, viewport] of [["390", VIEWPORTS.mobile], ["1280", VIEWPORTS.desktop]] as const) {
    test(`at ${size} px, the Schedules sheet pauses and resumes a schedule, and sets up a repeat that compacts first (PP-574)`, real, async () => {
        const id = await newSession(app);
        const repeat = await app.commands.schedule(id, owner(app), { when: "every 30m between 8:00 and 22:00 on weekdays check the deploy", zone: "UTC" });
        const row = () =>
            inPage<{ meta: string; button: string; icon: boolean }>(`
                const row = [...document.querySelectorAll('[data-part="schedule"]')].find((each) => each.textContent.includes("check the deploy"));
                return JSON.stringify({ meta: row?.querySelector(".muted.small")?.textContent.replace(/\\s+/g, " ").trim() ?? "", button: row?.querySelector('[data-part="schedule-pause"]')?.getAttribute("title") ?? "", icon: row?.classList.contains("paused") ?? false });
            `);
        const paused = async () => (await app.harness.snapshot(ScheduleDoc, id, context))?.items[repeat.id]?.paused;

        await page.setViewport(viewport);
        await page.navigate(`${base}/s/${Number(id)}`);
        await until(
            async () => await inPage<boolean>(`
                const { store, openSheet } = await import("/store.js");
                if (store.state.sessions.length === 0) return JSON.stringify(false);
                openSheet({ type: "schedules" });
                return JSON.stringify(document.querySelector('[data-part="schedule-pause"]') !== null);
            `),
            "the sheet",
            20_000,
        );
        assert.match((await row()).meta, /every 30 minutes, 08:00 to 22:00 on weekdays · next/);
        assert.equal((await row()).button, "Pause");

        await inPage(`document.querySelector('[data-part="schedule-pause"]').click(); return "null";`);
        await until(async () => (await paused()) !== undefined, "the schedule paused");
        await until(async () => (await row()).button === "Resume", "Resume in its row", 20_000);
        assert.match((await row()).meta, /^Paused by you · every 30 minutes, 08:00 to 22:00 on weekdays · set by you$/);
        assert.equal((await row()).icon, true);
        await shot(`schedules-paused-${size}`);

        await inPage(`document.querySelector('[data-part="schedule-pause"]').click(); return "null";`);
        await until(async () => (await paused()) === undefined, "the schedule resumed");
        await until(async () => (await row()).button === "Pause", "Pause in its row again", 20_000);

        // The box under quick add: a repeat set up with it compacts first, and its row says so.
        await inPage(`
            const box = document.querySelector('[data-part="schedule-compact-before"] input');
            box.click();
            const input = document.querySelector(".sheet .row input");
            input.value = "every 2h tidy the notes";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            return "null";
        `);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await inPage(`[...document.querySelectorAll(".sheet .row button")].find((each) => each.textContent.trim() === "Add").click(); return "null";`);
        await until(async () => Object.values((await app.harness.snapshot(ScheduleDoc, id, context))?.items ?? {}).some((each) => each.text === "tidy the notes" && each.compactBefore === true), "the repeat that compacts first");
        await until(async () => await inPage<boolean>(`return JSON.stringify([...document.querySelectorAll('[data-part="schedule"]')].some((each) => each.textContent.includes("tidy the notes") && each.textContent.includes("compacts first")))`), "its row", 20_000);
        await shot(`schedules-compact-${size}`);
        await app.commands.cancelSchedule(id, owner(app), repeat.id);
    });
}

for (const [size, viewport] of [["390", VIEWPORTS.mobile], ["1280", VIEWPORTS.desktop]] as const) {
    test(`at ${size} px, the card for Pi's resume of a person's pause has Allow only for that person and the owner (PP-574)`, real, async () => {
        const alex = app.config.addUser("Alex", "guest");
        const bea = app.config.addUser("Bea", "guest");

        try {
            const id = await newSession(app);
            // As the schedule tool asks (test/schedules-pause.test.ts runs the tool itself).
            const asked = app.approvals.request(
                {
                    id: `schedule-ui-${size}`,
                    conversationId: id,
                    taskId: 1 as never,
                    tool: "schedule",
                    subject: "Resume “check the deploy” (every 10 minutes), paused by Alex, Dec 5 14:00",
                    reason: "Pi asks to resume a schedule Alex paused: they or the owner allow it.",
                    allowedBy: alex.user.id,
                    createdAt: Date.now(),
                },
                context,
            );
            const card = () =>
                inPage<{ allow: boolean; deny: boolean; only: string }>(`
                    const card = document.querySelector('[data-part="approval"]');
                    const buttons = [...(card?.querySelectorAll("button") ?? [])].map((each) => each.textContent.trim());
                    return JSON.stringify({ allow: buttons.includes("Allow"), deny: buttons.includes("Deny"), only: card?.querySelector('[data-part="approval-only"]')?.textContent.replace(/\\s+/g, " ").trim() ?? "" });
                `);
            // A browser signed in as someone asks before it switches accounts: the switch page's form, as a person sends it.
            const as = async (token: string) => {
                await page.navigate(`${base}/login?token=${encodeURIComponent(token)}`);
                await page.evaluate(`if (document.querySelector('form[action="/login"]') !== null) await fetch("/login", { method: "POST", body: new URLSearchParams({ token: ${JSON.stringify(token)}, next: "/" }), redirect: "manual" }); return "null";`);
                await page.navigate(`${base}/s/${Number(id)}`);
                await until(async () => (await card()).deny, "the card", 20_000);
            };

            await page.setViewport(viewport);
            await as(bea.token);
            assert.deepEqual(await card(), { allow: false, deny: true, only: "Only Alex or the owner can allow this. You can deny it." });
            await shot(`schedule-resume-card-${size}`);
            await as(app.config.ownerToken);
            assert.deepEqual(await card(), { allow: true, deny: true, only: "" });
            await as(alex.token);
            assert.deepEqual(await card(), { allow: true, deny: true, only: "" });
            await inPage(`[...document.querySelectorAll('[data-part="approval"] button')].find((each) => each.textContent.trim() === "Allow").click(); return "null";`);
            assert.deepEqual(await asked, { allow: true, by: "Alex" });
        } finally {
            await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
            await page.evaluate(`if (document.querySelector('form[action="/login"]') !== null) await fetch("/login", { method: "POST", body: new URLSearchParams({ token: ${JSON.stringify(app.config.ownerToken)}, next: "/" }), redirect: "manual" }); return "null";`);
            app.config.removeUser(alex.user.id);
            app.config.removeUser(bea.user.id);
        }
    });
}

test("a session not archived has no mark", real, async () => {
    const id = await newSession(app);

    await app.commands.schedule(id, owner(app), { when: "every 20m ping", zone: "UTC" });
    await page.navigate(`${base}/s/${Number(id)}`);
    await until(
        async () =>
            await inPage<boolean>(`
                const { store, openSheet } = await import("/store.js");
                if (store.state.sessions.length === 0) return JSON.stringify(false);
                openSheet({ type: "schedules" });
                return JSON.stringify(document.querySelector(".schedule") !== null);
            `),
        "the sheet",
        20_000,
    );
    assert.equal(await marked(), "");
});
