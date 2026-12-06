// The prompt's head stays the same byte for byte across days (PP-598, PP-216; pi-pocket 0.33.0's test/prompt-prefix.test.ts
// from #518 by Tanner Middleton): each request of a session starts with the one before it, as a model without system
// messages in mid-conversation gets it (`resolveTranscript(context, false)`), so the provider's prompt cache holds. The
// date comes as a note before the first message and before the first message of each new day, each from its own time.
import { cleanUp, newSession, openApp, root, say, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import type { Message, TranscriptContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemPrompt, resolveTranscript } from "@earendil-works/pi-ai/utils/transcript";
import { frozenUpdates } from "../src/server/extensions/prompt.ts";
import { TOOLS } from "../src/server/machine-tools.ts";
import type { Machine } from "../src/server/machines.ts";
import { DATE_NOTE, dateNote, withDates } from "../src/server/message-dates.ts";

after(() => {
    mock.timers.reset();
    cleanUp();
});

const DAY = 24 * 60 * 60_000;
const ZONE = "Asia/Saigon";
/** 2026-12-06 09:00 in Saigon, a Sunday. */
const SUNDAY = Date.parse("2026-12-06T02:00:00Z");

const user = (text: string, timestamp: number): Message => ({ role: "user", content: text, timestamp });
const notes = (messages: readonly Message[]) =>
    messages.flatMap((message) =>
        message.role === "user" && Array.isArray(message.content) && message.content[0]?.type === "text" && message.content[0].text.startsWith(DATE_NOTE)
            ? [message.content[0].text]
            : [],
    );

test("the date note: the message's own day in the zone, with the weekday", () => {
    assert.equal(dateNote(SUNDAY, ZONE), "<date>Today: Sunday 2026-12-06, Asia/Saigon</date>");
    // 23:30 UTC on Sunday is already Monday in Saigon: the app's day, as schedules' clock times are.
    assert.equal(dateNote(Date.parse("2026-12-06T23:30:00Z"), ZONE), "<date>Today: Monday 2026-12-07, Asia/Saigon</date>");
});

test("a note goes before the first message and before the first message of each new day, none in between", () => {
    const messages = [user("one", SUNDAY), user("two", SUNDAY + 60_000), user("three", SUNDAY + DAY), user("four", SUNDAY + DAY + 1)];
    const dated = withDates(messages, ZONE);

    assert.deepEqual(
        dated.map((message) => (typeof message.content === "string" ? message.content : notes([message])[0])),
        [dateNote(SUNDAY, ZONE), "one", "two", dateNote(SUNDAY + DAY, ZONE), "three", "four"],
    );
    // The same transcript gives the same request, and a longer one starts with it.
    assert.deepEqual(withDates(messages.slice(0, 2), ZONE), dated.slice(0, 3));
    assert.deepEqual(withDates(messages, ZONE), dated);
});

test("across days the requests of a session each start with the one before, and the system prompt names no date", async () => {
    // The clock of the whole process, as the old prompt read it (new Date()); the app's clock follows it.
    mock.timers.enable({ apis: ["Date"], now: SUNDAY });
    const captured: TranscriptContext[] = [];
    const model = scriptedModel((request) => {
        captured.push(structuredClone(request as TranscriptContext));

        return fauxAssistantMessage([fauxText("ok")]);
    });
    const app = await openApp(model, join(root, "prefix-data"));

    try {
        const id = await newSession(app);

        await say(app, id, "turn 1");
        mock.timers.setTime(SUNDAY + 60 * 60_000);
        await say(app, id, "turn 2");
        mock.timers.setTime(SUNDAY + DAY);
        await say(app, id, "turn 3");

        assert.equal(captured.length, 3);

        const resolved = captured.map((request) => resolveTranscript(request, false).messages);
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

        for (let index = 1; index < resolved.length; index++) {
            assert.deepEqual(resolved[index]![0], resolved[0]![0], `request ${index + 1}'s system prompt`);
            assert.deepEqual(resolved[index]!.slice(0, resolved[index - 1]!.length), resolved[index - 1], `request ${index + 1} starts with request ${index}`);
        }

        for (const request of captured) {
            assert.doesNotMatch(getCurrentSystemPrompt(request.messages), /Today:/);
        }

        assert.deepEqual(notes(resolved[1]!), [dateNote(SUNDAY, zone)]);
        assert.deepEqual(notes(resolved[2]!), [dateNote(SUNDAY, zone), dateNote(SUNDAY + DAY, zone)]);
    } finally {
        await app.close();
        mock.timers.reset();
    }
});

test("the machine tools' updates the environment section names: the fresh ones for a new session, else the session's own", () => {
    assert.equal(frozenUpdates(undefined, "rg 1 → 2 on box"), "rg 1 → 2 on box");
    assert.equal(frozenUpdates("Platform: linux\nmachine_tools shows … to the owner. Updates there when this session started: rg 1 → 2 on box: offer them.", ""), "rg 1 → 2 on box");
    // A section of before keeps its list; one that named none names none.
    assert.equal(frozenUpdates("machine_tools shows … to the owner. Updates there now: ocu 1 → 2 on pc: offer them.\nToday: 2026-12-05", ""), "ocu 1 → 2 on pc");
    assert.equal(frozenUpdates("machine_tools shows … to the owner.", "rg 1 → 2 on box"), "");
});

test("the machine tools' updates: as the session first had them, whatever is installed later", async () => {
    const captured: { session: number; request: TranscriptContext }[] = [];
    let session = 0;
    const model = scriptedModel((request) => {
        captured.push({ session, request: structuredClone(request as TranscriptContext) });

        return fauxAssistantMessage([fauxText("ok")]);
    });
    const app = await openApp(model, join(root, "updates-data"));
    const rg = TOOLS.find((tool) => tool.id === "rg")!;
    // A connected machine whose ripgrep is behind, as its record says (`Machine.tools`).
    const machine: Machine = {
        id: "m-box",
        name: "box",
        host: "10.0.0.9",
        user: "u",
        keyId: "k",
        createdAt: 0,
        hostKey: "SHA256:box",
        remote: { platform: "linux", arch: "x64", home: "/home/u" },
        tools: { rg: "15.0.0" },
    };

    app.machines.sshHosts = () => [{ machine, alias: "box" }];
    app.machines.list = () => [machine];

    const heads = (of: number) => captured.filter((each) => each.session === of).map((each) => resolveTranscript(each.request, false).messages[0]!);
    const prompt = (of: number) => getCurrentSystemPrompt(captured.findLast((each) => each.session === of)!.request.messages);

    try {
        session = 1;
        const first = await newSession(app);

        await say(app, first, "turn 1");
        assert.match(prompt(1), new RegExp(`Updates there [^:]*: rg 15\\.0\\.0 → ${rg.version.replaceAll(".", "\\.")} on box: offer them\\.`));

        // The owner updates it (Install tools, or machine_tools on a card): the open session's prompt stays as it was.
        machine.tools = { rg: rg.version };
        await say(app, first, "turn 2");

        // A session started now has none; a tool behind later rewrites nothing there either.
        session = 2;
        const second = await newSession(app);

        await say(app, second, "turn 1");
        assert.doesNotMatch(prompt(2), /Updates there/);
        machine.tools = { rg: "14.0.0" };
        await say(app, second, "turn 2");

        for (const each of [1, 2]) {
            const [one, two] = heads(each);

            assert.deepEqual(two, one, `session ${each}'s system prompt`);
        }

        assert.match(prompt(2), /machine_tools shows the tools/);
    } finally {
        await app.close();
    }
});
