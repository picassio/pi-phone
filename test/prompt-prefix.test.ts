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
