/**
 * The date with the messages (PP-598, with PP-216; pi-pocket 0.33.0's #518 by Tanner Middleton keeps volatile facts out
 * of the system prompt, and 0.26.0's #179 by @Haichiu the date). The system prompt said `Today: <date>`, so the first
 * request of each day rewrote the whole prompt and every session lost its prompt cache, and a model without system
 * messages in mid-conversation saw a new head. Now each request carries the date as a short user message of its own
 * just before the first message of the transcript and before the first message of each new day, each from that
 * message's own time: the same transcript always gives the same request, so what went before stays a cached prefix.
 *
 * The date is the app's local one (its time zone, as schedules' clock times are), with the weekday.
 */
import type { Message, TextContent } from "@earendil-works/pi-ai";

/** How a date note starts: what reads a request (prompt-eval, tests) tells it from a person's words by it. */
export const DATE_NOTE = "<date>";

/** The note for a message stamped `at`: its day in `zone`, with the weekday and the zone. */
export function dateNote(at: number, zone: string): string {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((each) => each.type === type)!.value;

    return `${DATE_NOTE}Today: ${part("weekday")} ${part("year")}-${part("month")}-${part("day")}, ${zone}</date>`;
}

/**
 * `messages` with a date note before the first user message, and before each user message on a later day than the one
 * before it noted. A message without a time (none in a durable transcript) gets none.
 */
export function withDates(messages: readonly Message[], zone: string): Message[] {
    const dated: Message[] = [];
    let last: string | undefined;

    for (const message of messages) {
        if (message.role === "user" && Number.isFinite(message.timestamp) && message.timestamp > 0) {
            const note = dateNote(message.timestamp, zone);

            if (note !== last) {
                dated.push({ role: "user", content: [{ type: "text", text: note }], timestamp: message.timestamp });
                last = note;
            }
        }

        dated.push(message);
    }

    return dated;
}

/** A date note as `withDates` makes it: a user message of that one text. */
const NOTE_TEXT = /^<date>Today: \w+ \d{4}-\d{2}-\d{2}, [^<]+<\/date>$/;

function dateNoteOf(message: Message): TextContent | undefined {
    const only = message.role === "user" && Array.isArray(message.content) && message.content.length === 1 ? message.content[0] : undefined;

    return only?.type === "text" && NOTE_TEXT.test(only.text) ? only : undefined;
}

/**
 * `messages` with each date note as the first part of the user message it stands before, for a transport that numbers
 * its requests by the messages (Antigravity: its trajectory by the person's messages, its step by the contents). A note
 * of its own would count as one more message and turn: agy's steps were 2, 3, 4 where agy sends 1, 2, 3.
 */
export function foldDateNotes(messages: readonly Message[]): Message[] {
    const folded: Message[] = [];

    for (let index = 0; index < messages.length; index++) {
        const message = messages[index]!;
        const next = messages[index + 1];
        const note = dateNoteOf(message);

        if (note !== undefined && next?.role === "user") {
            const content = typeof next.content === "string" ? [{ type: "text" as const, text: next.content }] : next.content;

            folded.push({ ...next, content: [note, ...content] });
            index++;
            continue;
        }

        folded.push(message);
    }

    return folded;
}
