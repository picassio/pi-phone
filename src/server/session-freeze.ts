/**
 * Freeze (PP-723, after Kurowire's Freeze, epic PP-700; PP-699's idea 3, "Hold"): sessions that start no new run until a
 * person unfreezes them. What runs now goes on to its end; what would set one of them working again waits here, kept in
 * `<data>/session-freeze.json` (written whole, renamed into place), and goes, in its order, once they are unfrozen:
 *
 * - what another session sends one of them (`session_send`), or one of them sends (`SessionControl.send`): held, with a
 *   number of its own (negative, as no submission has it) that `session_unsend` takes back;
 * - every other message sent for a person (`commands.submit` with `via`: a task run's report, a line's word, a review's
 *   findings): held the same way;
 * - a message waiting on a drawn line (`session-routes.ts` delivers none to a frozen session), and a schedule that comes
 *   due (`schedules.ts` waits, checking again every `FROZEN_RETRY_MS`);
 * - a session one of them starts (`session_start`) is refused.
 *
 * The person's own words still go: they can write to every frozen session (Kurowire's "You can still write to every
 * agent"). A subagent counts as its session. Nothing is lost and nothing is sent twice: each held message goes with the
 * request id it came with.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";

/** How often a schedule that came due in a frozen session looks again. */
export const FROZEN_RETRY_MS = 15_000;
/** The most messages held, beyond which a send is refused (two frozen sessions never fill the disk). */
const MOST_HELD = 2_000;

/**
 * A message held: `send`, one session's `session_send` to another (sent again as it, with its own answer back when it
 * wanted one); `submit`, a message sent for a person (`via`), sent again as it was.
 */
export type HeldMessage = {
    id: number;
    kind: "send" | "submit";
    to: number;
    /** The session that sent it (`send`). */
    from?: number;
    /** The person it goes as. */
    by: string;
    text: string;
    key: string;
    at: number;
    mode?: "steer" | "followUp";
    replies?: boolean;
    via?: string;
};

type Store = { seq: number; frozen: Record<string, { by: string; at: number }>; held: HeldMessage[] };

export class SessionFreeze {
    readonly #app: PocketApp;
    readonly #file: string;
    #store: Store;
    /** One release at a time: held messages go in their order. */
    #turn: Promise<unknown> = Promise.resolve();

    constructor(app: PocketApp, dataDir: string) {
        this.#app = app;
        this.#file = join(dataDir, "session-freeze.json");
        this.#store = existsSync(this.#file) ? (JSON.parse(readFileSync(this.#file, "utf8")) as Store) : { seq: 0, frozen: {}, held: [] };
    }

    /** Whether session `id` (or the session a subagent belongs to) is frozen. */
    isFrozen(id: ConversationId | number): boolean {
        return this.#store.frozen[String(this.#app.rootOf(id as ConversationId))] !== undefined;
    }

    /** The frozen sessions `user` may see. */
    frozen(user: User): number[] {
        return Object.keys(this.#store.frozen)
            .map(Number)
            .filter((id) => this.#app.sessionMeta(id as unknown as ConversationId) !== undefined && this.#app.canSee(user, id as unknown as ConversationId));
    }

    /** The messages held for (or from) these sessions, oldest first. */
    held(ids: readonly number[]): HeldMessage[] {
        const wanted = new Set(ids);

        return this.#store.held.filter((each) => wanted.has(each.to) || (each.from !== undefined && wanted.has(each.from)));
    }

    /**
     * Freeze sessions `user` may steer, or unfreeze them; unfreezing sends what waited for them (held messages whose other
     * end is not frozen still), then lets their lines deliver again. Answers the sessions that changed, and how many held
     * messages went.
     */
    async set(user: User, ids: readonly number[], frozen: boolean): Promise<{ changed: number[]; released: number }> {
        // The step check (PP-730): the person as they are now, with nothing awaited before the store changes.
        this.#app.rightNow(user, undefined, "steer");

        for (const id of ids) {
            if (!Number.isSafeInteger(id) || this.#app.sessionMeta(id as unknown as ConversationId) === undefined) {
                throw new Error(`There is no session #${String(id)}.`);
            }

            this.#app.rightNow(user, id as unknown as ConversationId, "steer");
        }

        const changed = [...new Set(ids)].filter((id) => (this.#store.frozen[String(id)] !== undefined) !== frozen);

        for (const id of changed) {
            if (frozen) {
                this.#store.frozen[String(id)] = { by: user.id, at: Date.now() };
            } else {
                delete this.#store.frozen[String(id)];
            }
        }

        if (changed.length > 0) {
            this.#save();
        }

        const released = frozen ? 0 : await this.#release();

        if (!frozen && changed.length > 0) {
            void this.#app.sessionRoutes.pump();
        }

        return { changed, released };
    }

    /** Keep a message for a frozen session; answers its number (negative: no submission has it). */
    hold(message: Omit<HeldMessage, "id" | "at">): number {
        if (this.#store.held.length >= MOST_HELD) {
            throw new Error(`${MOST_HELD} messages wait for frozen sessions already: unfreeze them before more.`);
        }

        const known = this.#store.held.find((each) => each.key === message.key && each.to === message.to);

        if (known !== undefined) {
            return -known.id;
        }

        const id = ++this.#store.seq;

        this.#store.held.push({ ...message, id, at: Date.now() });
        this.#save();

        return -id;
    }

    /** Take back a held message (`number`, as `hold` answered it), when `from` sent it (or a person takes any back). */
    take(number: number, from?: number): HeldMessage | undefined {
        const found = this.#store.held.find((each) => each.id === -number && (from === undefined || each.from === from));

        if (found !== undefined) {
            this.#store.held = this.#store.held.filter((each) => each !== found);
            this.#save();
        }

        return found;
    }

    /** Send, in order, every held message neither end of which is frozen now; answers how many went. */
    #release(): Promise<number> {
        const run = this.#turn.then(async () => {
            let sent = 0;

            for (const message of [...this.#store.held]) {
                if (this.isFrozen(message.to) || (message.from !== undefined && this.isFrozen(message.from))) {
                    continue;
                }

                this.#store.held = this.#store.held.filter((each) => each !== message);
                this.#save();

                try {
                    await this.#send(message);
                    sent += 1;
                } catch (error) {
                    this.#app.log(`freeze: a held message to #${message.to} did not go: ${error instanceof Error ? error.message : String(error)}`);
                }
            }

            return sent;
        });

        this.#turn = run.catch(() => undefined);

        return run;
    }

    async #send(message: HeldMessage): Promise<void> {
        const app = this.#app;
        const user = app.config.userById(message.by);

        if (user === undefined || app.sessionMeta(message.to as unknown as ConversationId) === undefined) {
            return;
        }

        if (message.kind === "send" && message.from !== undefined && app.sessionMeta(message.from as unknown as ConversationId) !== undefined) {
            await app.sessionControl.deliverHeld(message);

            return;
        }

        await app.commands.submit(message.to as unknown as ConversationId, user, { text: message.text, requestId: message.key, mode: message.mode ?? "followUp" }, message.via);
    }

    #save(): void {
        mkdirSync(dirname(this.#file), { recursive: true });
        writeFileSync(`${this.#file}.tmp`, JSON.stringify(this.#store));
        renameSync(`${this.#file}.tmp`, this.#file);
    }
}
