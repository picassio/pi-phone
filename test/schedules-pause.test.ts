// Schedules (PP-574, from pi-pocket 0.29–0.30: #303 vitalNohj, #324 Tanner Middleton): a repeat every so many minutes
// inside a time window, and Pause and Resume, by people (the sheet's route) and by Pi's schedule tool.
import { type App, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { ChatDoc, ScheduleDoc } from "../src/server/docs.ts";
import { runningBoard } from "../src/server/running.ts";
import { describeRepeat, nextRepeat, outsideWindow, parseWhen, type Repeat } from "../src/server/when.ts";

const york = "America/New_York";
/** Friday, October 9, 2026, 16:00 in New York (20:00 UTC). */
const friday = Date.UTC(2026, 9, 9, 20, 0);
const clock = new Intl.DateTimeFormat("en-US", { timeZone: york, hourCycle: "h23", weekday: "short", hour: "2-digit", minute: "2-digit" });

function runs(every: Repeat, after: number, count: number): string {
    const times: string[] = [];

    for (let at = after; times.length < count; times.push(clock.format(at).replace(",", ""))) {
        at = nextRepeat(every, at, york);
    }

    return times.join(", ");
}

test("a window reads as people write it, and a bad one is refused", () => {
    const parsed = parseWhen("every 30m between 8:00 and 10pm on weekdays check it", friday, york);
    const weekdays = { minutes: 30, window: { from: "08:00", to: "22:00", days: [1, 2, 3, 4, 5] } };

    assert.deepEqual(parsed.every, weekdays);
    assert.equal(parsed.rest, "check it");
    assert.equal(describeRepeat(weekdays), "every 30 minutes, 08:00 to 22:00 on weekdays");
    assert.deepEqual(parseWhen("every 1h between 9:00 and 17:00 x", friday, york).every, { minutes: 60, window: { from: "09:00", to: "17:00" } });
    // "between" with no time after it is a message, as before windows.
    assert.equal(parseWhen("every 30m between us", friday, york).rest, "between us");
    assert.equal(parseWhen("every day 8:00 between us", friday, york).rest, "between us");

    for (const [text, error] of [
        ["every 30m between 9:00 17:00 x", /Say a window as/],
        ["every 30m between 9:00 and 9:00 x", /end at another time/],
        ["every 30m between 9:00 and 17:00 on someday x", /window's days/],
        ["every day 8:00 between 9:00 and 17:00 x", /Only a repeat every so many minutes/],
    ] as const) {
        assert.throws(() => parseWhen(text, friday, york), error, text);
    }
});

test("a window runs from its start, every so often, before its end, across midnight and DST", () => {
    const weekdays = parseWhen("every 30m between 9:00 and 17:00 on weekdays x", friday, york);
    const fridays: Repeat = { minutes: 60, window: { from: "22:00", to: "02:00", days: [5] } };

    assert.equal(runs(weekdays.every!, friday, 3), "Fri 16:30, Mon 09:00, Mon 09:30");
    // Longer than its window: once a day, at the start.
    assert.equal(runs({ minutes: 180, window: { from: "09:00", to: "10:00" } }, friday, 2), "Sat 09:00, Sun 09:00");
    assert.equal(runs(fridays, friday, 5), "Fri 22:00, Fri 23:00, Sat 00:00, Sat 01:00, Fri 22:00");
    // Saturday 00:30 is inside Friday's window.
    assert.equal(runs(fridays, Date.UTC(2026, 9, 10, 4, 30), 1), "Sat 01:00");
    assert.equal(outsideWindow(fridays, Date.UTC(2026, 9, 10, 4, 30), york), false);
    assert.equal(outsideWindow(fridays, Date.UTC(2026, 9, 10, 7, 30), york), true, "Saturday 3:30 is past its end");
    // November 1, 2026: at 2:00 the clocks go back to 1:00, so the night's window has a run more.
    assert.equal(
        runs({ minutes: 60, window: { from: "23:00", to: "03:00" } }, Date.UTC(2026, 9, 31, 20), 6),
        "Sat 23:00, Sun 00:00, Sun 01:00, Sun 01:00, Sun 02:00, Sun 23:00",
    );
});

/** Pi pauses or resumes a schedule as the last message asks, and lists them. */
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    const call = (args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall("schedule", args)], { stopReason: "toolUse" });

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(`tool said: ${text}`)]);
    }

    const asked = /(pause|resume) (\w+)$/.exec(text);

    if (asked !== null) {
        return call({ action: asked[1]!, id: asked[2]! });
    }

    if (text.endsWith("list them")) {
        return call({ action: "list" });
    }

    if (text.endsWith("compacting repeat")) {
        return call({ action: "add", when: "every 30m", message: "tidy the notes", compact_before: true });
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};

let app: App;
let offset = 0;

before(async () => {
    app = await openApp(scriptedModel(route), join(root, "schedules-pause"), () => Date.now() + offset);
});

after(() => cleanUpAll(() => app?.close()));

/** Move the server's clock on, and let the tasks whose time came run. */
function later(minutes: number): void {
    offset += minutes * 60_000;
    app.harness.resume();
}

async function scheduled(id: ConversationId, text: string): Promise<number> {
    const page = await (await app.harness.conversation(id, context))!.entries({}, 200, undefined, context);

    return page.items.filter((entry) => entry.kind === "pi.user" && JSON.stringify(entry.model).includes(`[scheduled] ${text}`)).length;
}

const items = async (id: ConversationId) => Object.values((await app.harness.snapshot(ScheduleDoc, id, context))?.items ?? {});

/** Ask Pi, which calls its schedule tool: what the tool said. */
async function ask(id: ConversationId, text: string): Promise<string> {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    const page = await (await app.harness.conversation(id, context))!.entries({}, 200, undefined, context);
    const results = page.items.filter((entry) => entry.kind === "pi.tool-result").map((entry) => (entry.model as unknown as { timestamp: number; content: { text: string }[] }[])[0]!);

    return results.sort((a, b) => a.timestamp - b.timestamp).at(-1)?.content[0]?.text ?? "";
}

test("a windowed repeat due while the server was away waits for its window's next run", async () => {
    const id = await newSession(app);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + offset) / 60_000) * 60_000 + 60_000;
    const repeat = await app.commands.schedule(id, owner(app), { when: `every 10m between ${hhmm(from)} and ${hhmm(from + 30 * 60_000)} missed`, zone: "UTC" });

    assert.equal(repeat.next, from);
    assert.equal(describeRepeat(repeat.every!), `every 10 minutes, ${hhmm(from)} to ${hhmm(from + 30 * 60_000)}`);
    later(60);
    const startsAt = Date.now() + offset;

    await until(async () => (await items(id))[0]!.next > startsAt, "the next window");
    assert.equal((await items(id))[0]?.runs, 0);
    assert.equal(await scheduled(id, "missed"), 0, "nothing went out past the window's end");
    await app.commands.cancelSchedule(id, owner(app), repeat.id);
});

test("a person pauses a schedule and resumes it: paused, nothing goes out; resumed, it goes on", async () => {
    const id = await newSession(app);
    const repeat = await app.commands.schedule(id, owner(app), { when: "every 10m paused ping", zone: "UTC" });
    const once = await app.commands.schedule(id, owner(app), { when: "in 5m once while paused", zone: "UTC" });
    const viewer = app.config.addUser("Vee", "viewer").user;

    await assert.rejects(app.commands.pauseSchedule(id, viewer, repeat.id, true), { status: 403 });
    await assert.rejects(app.commands.pauseSchedule(id, owner(app), "nope", true), { status: 404 });
    await assert.rejects(app.commands.pauseSchedule(id, owner(app), "__proto__", true), { status: 404 });
    await assert.rejects(app.commands.pauseSchedule(id, owner(app), repeat.id, "yes"), { status: 400 });

    const paused = await app.commands.pauseSchedule(id, owner(app), repeat.id, true);

    assert.equal(paused.paused?.by, owner(app).id);
    assert.notEqual(String(paused.taskId), String(repeat.taskId), "a new task holds it");
    await app.commands.pauseSchedule(id, owner(app), once.id, true);
    // Pausing again changes nothing.
    assert.equal(String((await app.commands.pauseSchedule(id, owner(app), repeat.id, true)).taskId), String(paused.taskId));
    await until(async () => (await app.harness.getTask(repeat.taskId, context))?.state.status === "terminal", "the old task to end");

    // Pause and Resume at once: one wins, and only a call that changed it says so in the chat.
    const chatLines = async () => JSON.stringify((await app.harness.snapshot(ChatDoc, id, context)) ?? {}).match(/(paused|resumed) the scheduled “once while paused”/g) ?? [];
    const linesBefore = (await chatLines()).length;

    await Promise.all([app.commands.pauseSchedule(id, owner(app), once.id, false), app.commands.pauseSchedule(id, owner(app), once.id, true)]);
    const nowPaused = (await items(id)).find((each) => each.id === once.id)?.paused !== undefined;
    const lines = await chatLines();

    assert.ok(lines.length - linesBefore <= 2, "no line for a call that changed nothing");
    assert.equal(lines.at(-1)?.startsWith("paused") ?? !nowPaused, nowPaused, "the last line says how it is");
    await app.commands.pauseSchedule(id, owner(app), once.id, true);

    // The board shows it paused, with no times to come (the sheet's "Paused by you": test/schedules-ui.test.ts).
    const board = (await runningBoard(app, owner(app))).schedules.find((each) => each.id === repeat.id);

    assert.equal(board?.paused, true);
    assert.deepEqual(board?.upcoming, []);

    // Past both times: nothing goes out, and both are kept.
    later(25);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(await scheduled(id, "paused ping") + (await scheduled(id, "once while paused")), 0);
    assert.equal((await items(id)).length, 2);

    // Resumed: the one whose time passed goes out now; the repeat goes on from a time still to come.
    await app.commands.pauseSchedule(id, owner(app), once.id, false);
    const resumed = await app.commands.pauseSchedule(id, owner(app), repeat.id, false);

    assert.equal(resumed.paused, undefined);
    assert.ok(resumed.next > app.now(), "the next time is still to come");
    await until(async () => (await scheduled(id, "once while paused")) === 1, "the missed one to go out on resume");
    later(11);
    await until(async () => (await scheduled(id, "paused ping")) === 1, "the repeat to go on");
    await app.commands.cancelSchedule(id, owner(app), repeat.id);
});

test("Pi pauses and resumes with its tool, and asks before it resumes a person's pause; it sets up a repeat that compacts first", async () => {
    const id = await newSession(app);
    const mine = await app.commands.schedule(id, owner(app), { when: "every 10m the owner's", zone: "UTC" });

    assert.match(await ask(id, `pause ${mine.id}`), /Paused/);
    assert.equal((await items(id))[0]?.paused?.by, "pi");
    assert.match(await ask(id, "list them"), /paused by you/);
    assert.match(await ask(id, `resume ${mine.id}`), /Resumed/);
    assert.equal((await items(id))[0]?.paused, undefined);

    await app.commands.pauseSchedule(id, owner(app), mine.id, true);
    assert.match(await ask(id, "list them"), /paused by Owner \(resuming asks them\)/);
    await app.commands.pauseSchedule(id, owner(app), mine.id, false);
    assert.match(await ask(id, "pause nosuch"), /There is no schedule nosuch/);

    assert.match(await ask(id, "add a compacting repeat"), /compacts first/);
    assert.equal((await items(id)).find((each) => each.text === "tidy the notes")?.compactBefore, true);
});

test("Pi resumes a person's pause only once that person, or the owner, allows it on a card (PP-574)", async () => {
    const alex = app.config.addUser("Alex", "guest").user;
    const bea = app.config.addUser("Bea", "guest").user;

    try {
        const id = await newSession(app);
        const item = await app.commands.schedule(id, owner(app), { when: "every 10m check the deploy", zone: "UTC" });
        const card = async () => {
            await until(async () => app.approvals.forConversation(id).some((each) => each.tool === "schedule"), "the card");

            return app.approvals.forConversation(id).find((each) => each.tool === "schedule")!;
        };
        const pausedBy = async () => (await items(id))[0]?.paused?.by;

        // Alex paused it: the card says which, who and when; Bea may not allow it, but may deny it.
        await app.commands.pauseSchedule(id, alex, item.id, true);
        const at = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hourCycle: "h23", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format((await items(id))[0]!.paused!.at).replace(",", "");
        let said = ask(id, `resume ${item.id}`);
        let asked = await card();

        assert.equal(asked.allowedBy, alex.id);
        assert.match(asked.subject, /check the deploy/);
        assert.ok(asked.subject.includes(`paused by Alex, ${at}`), asked.subject);
        await assert.rejects(app.answerApproval(asked.id, true, bea), { status: 403, message: /Only Alex or the owner/ });
        assert.equal(await app.answerApproval(asked.id, false, bea), true, "anyone who can steer denies");
        assert.match(await said, /Bea said no: .* stays paused/);
        assert.equal(await pausedBy(), alex.id);

        // Alex allows: resumed.
        said = ask(id, `resume ${item.id}`);
        asked = await card();
        assert.equal(await app.answerApproval(asked.id, true, alex), true);
        assert.match(await said, /Resumed, Alex allowed it/);
        assert.equal(await pausedBy(), undefined);

        // The owner may allow it too.
        await app.commands.pauseSchedule(id, alex, item.id, true);
        said = ask(id, `resume ${item.id}`);
        asked = await card();
        assert.equal(await app.answerApproval(asked.id, true, owner(app)), true);
        assert.match(await said, /Resumed, Owner allowed it/);
        assert.equal(await pausedBy(), undefined);

        // Paused again by someone else while the card waits: Allow changes nothing.
        await app.commands.pauseSchedule(id, alex, item.id, true);
        said = ask(id, `resume ${item.id}`);
        asked = await card();
        await app.commands.pauseSchedule(id, bea, item.id, false);
        await app.commands.pauseSchedule(id, bea, item.id, true);
        assert.equal(await app.answerApproval(asked.id, true, alex), true);
        assert.match(await said, /changed while the card waited/);
        assert.equal(await pausedBy(), bea.id);
        await app.commands.cancelSchedule(id, owner(app), item.id);
    } finally {
        // Gone again: with two people, messages carry who wrote them, which later tests here do not expect.
        app.config.removeUser(alex.id);
        app.config.removeUser(bea.id);
    }
});

test("only a repeat compacts first, and only true or false sets it", async () => {
    const id = await newSession(app);

    await assert.rejects(app.commands.schedule(id, owner(app), { when: "every 20m briefing", compactBefore: "yes" }), /compactBefore must be true or false/);
    await assert.rejects(app.commands.schedule(id, owner(app), { when: "in 20m briefing", compactBefore: true }), /Only a repeat can compact/);
    assert.equal((await app.commands.schedule(id, owner(app), { when: "every 20m briefing", compactBefore: true })).compactBefore, true);
});
