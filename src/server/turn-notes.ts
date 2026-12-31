/**
 * Turn notes (`host.annotateTurns`, PP-579, from pi-pocket 0.30's #366 and #368 by Tanner Middleton): text extensions
 * add for the model right after a person's message, as an entry of its own. Only a message Pi Durable places at once
 * gets notes, so the note goes in the same commit: a queued message is placed at the next boundary, where a note could
 * not follow it. A note is stored once and never made again, so the provider's prompt cache holds.
 */
import type { Context } from "@earendil-works/chord/context";
import { type Conversation, type ConversationId, InboxDoc, type InputSubmissionDraft, LiveDoc, type SubmissionId, type Tx } from "@earendil-works/pi-durable";
import { TURN_NOTE_ENTRY, type TurnNoteData } from "./entry-format.ts";
import { describe } from "./errors.ts";

export type Turn = {
    readonly conversationId: number;
    /** The person whose message it is. */
    readonly by: string;
    /** What sent it for them (a session's agent, an extension's session), when not their own typing. */
    readonly via?: string;
    /** As stored: secrets and hidden values hidden, attachments left out. */
    readonly text: string;
    readonly at: number;
    /** The newest time of a message, an answer or a tool result among the conversation's last 32 entries. */
    readonly previousActivityAt?: number;
    /** Aborts when the annotators' time ends. */
    readonly signal: AbortSignal;
};

export type TurnAnnotator = (turn: Turn) => string | undefined | Promise<string | undefined>;

/** For all annotators together: the message goes without the late ones. */
export const ANNOTATE_TIMEOUT_MS = 2000;
export const NOTE_MAX = 4000;

const NAME = /^[A-Za-z0-9][\w.:-]{0,59}$/;

/** No string an annotator can return. */
const LATE = Symbol("late");

/** What the notes need of the app. */
export interface TurnNotesApp {
    commit<T>(run: (tx: Tx) => Promise<T>, context: Context): Promise<T>;
    /** The owner's secrets and the values extensions hide, as a message's text is. */
    redact(text: string, id: ConversationId): string;
    notice(level: "info" | "warning" | "error", message: string, id?: ConversationId): void;
    /** The app's clock, as Pi Durable stamps entries. */
    now(): number;
}

export class TurnNotes {
    readonly #annotators: { name: string; annotate: TurnAnnotator }[] = [];
    readonly #app: TurnNotesApp;

    constructor(app: TurnNotesApp) {
        this.#app = app;
    }

    get size(): number {
        return this.#annotators.length;
    }

    add(name: string, annotate: TurnAnnotator): () => void {
        if (typeof name !== "string" || !NAME.test(name)) {
            throw new Error("host.annotateTurns: the name must be 1 to 60 letters, digits, `.`, `_`, `:`, or `-`");
        }

        if (typeof annotate !== "function") {
            throw new Error("host.annotateTurns: give it a function");
        }

        const entry = { name, annotate };

        this.#annotators.push(entry);

        return () => {
            const index = this.#annotators.indexOf(entry);

            if (index >= 0) {
                this.#annotators.splice(index, 1);
            }
        };
    }

    /**
     * Submit a person's input with the notes annotators give, in one commit, when the conversation places it at once.
     * Undefined when no note goes with it: the caller submits it as usual. A retry of a request already stored asks no
     * annotator again.
     */
    async submit(
        conversation: Conversation,
        draft: InputSubmissionDraft & { requestId: string },
        turn: Omit<Turn, "signal" | "previousActivityAt" | "conversationId">,
        context: Context,
        /** In the admission's commit, before it writes: throws to hold the message back (a Stop under way, PP-646). */
        gate: (tx: Tx) => Promise<void> = async () => {},
        /** Last in the admission's commit: throws to refuse it (the sender's right to send, PP-730's step check). */
        check: (tx: Tx) => Promise<void> = async () => {},
    ): Promise<SubmissionId | undefined> {
        if (this.#annotators.length === 0) {
            return undefined;
        }

        const id = conversation.id;
        // A Stop under way holds the message back before any annotator is asked (pi-pocket #568: asked once).
        const placed = await this.#app.commit(async (tx) => {
            if ((await tx.submissionByRequest(id, draft.requestId)) !== undefined) {
                return false;
            }

            await gate(tx);

            return await idle(tx, id);
        }, context);

        if (!placed) {
            return undefined;
        }

        const notes = await this.#notes(conversation, turn, context);

        if (notes.length === 0) {
            return undefined;
        }

        return this.#app.commit(async (tx) => {
            // A retry of the request finds its first submission: no second input, and no second note.
            const known = await tx.submissionByRequest(id, draft.requestId);

            if (known !== undefined) {
                return known.id;
            }

            await gate(tx);

            // Read before the admission: it places the input now only when no run works and nothing waits.
            const now = await idle(tx, id);
            const submissionId = await conversation.admit(tx, draft);

            if (now && (await tx.doc(LiveDoc, id)).run?.inputs.includes(submissionId) === true) {
                // The time of this commit, as the input's own: Durable stamps it here too.
                const timestamp = this.#app.now();

                for (const note of notes) {
                    await tx.appendEntry(id, {
                        kind: TURN_NOTE_ENTRY,
                        data: note,
                        model: [{ role: "user", content: [{ type: "text", text: modelText(note) }], timestamp }],
                    });
                }
            }

            await check(tx);

            return submissionId;
        }, context);
    }

    /** One that throws, is late, or is too long gives none, and the session hears why. */
    async #notes(conversation: Conversation, turn: Omit<Turn, "signal" | "previousActivityAt" | "conversationId">, context: Context): Promise<TurnNoteData[]> {
        const id = conversation.id;
        const previousActivityAt = await lastActivity(conversation, context);
        const controller = new AbortController();
        const given: Turn = Object.freeze({
            ...turn,
            conversationId: Number(id),
            ...(previousActivityAt === undefined ? {} : { previousActivityAt }),
            signal: controller.signal,
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<typeof LATE>((resolve) => {
            timer = setTimeout(() => {
                controller.abort(new Error("Time for turn notes ended"));
                resolve(LATE);
            }, ANNOTATE_TIMEOUT_MS);
        });
        const results = await Promise.all(
            [...this.#annotators].map(async ({ name, annotate }) => {
                try {
                    const text = await Promise.race([Promise.resolve().then(() => annotate(given)), late]);

                    if (text === LATE) {
                        throw new Error(`no note after ${ANNOTATE_TIMEOUT_MS} ms`);
                    }

                    if (text === undefined || text === null) {
                        return undefined;
                    }

                    if (typeof text !== "string") {
                        throw new Error("a note must be a string or undefined");
                    }

                    const trimmed = text.trim();

                    if (trimmed === "") {
                        return undefined;
                    }

                    if (trimmed.length > NOTE_MAX) {
                        throw new Error(`a note must be at most ${NOTE_MAX} characters`);
                    }

                    return { source: name, text: this.#app.redact(trimmed, id) };
                } catch (error) {
                    try {
                        this.#app.notice("warning", `Turn note from ${name}: ${describe(error)}`, id);
                    } catch {
                        // A notice that fails must not stop the message.
                    }

                    return undefined;
                }
            }),
        ).finally(() => clearTimeout(timer));

        return results.filter((note) => note !== undefined);
    }
}

async function idle(tx: Tx, id: ConversationId): Promise<boolean> {
    return (await tx.doc(LiveDoc, id)).run === undefined && (await tx.doc(InboxDoc, id)).items.length === 0;
}

/** The source comes before the text, so a note that looks like a person or another source still shows its source. */
export function modelText(note: TurnNoteData): string {
    return `Note from extension ${note.source}:\n${note.text}`;
}

/** Among the conversation's last 32 entries, a reset's or not. */
async function lastActivity(conversation: Conversation, context: Context): Promise<number | undefined> {
    const page = await conversation.entries({}, 32, undefined, context);
    const times = page.items
        .flatMap((entry) => entry.model ?? [])
        .map((message) => (message as { timestamp?: unknown }).timestamp)
        .filter((time): time is number => typeof time === "number" && Number.isFinite(time));

    return times.length === 0 ? undefined : Math.max(...times);
}
