/**
 * Nothing vanishes around a Stop (PP-646, from pi-pocket 0.34.0 #556, #564 and #569 by Tanner Middleton).
 *
 * A person's Stop marks what waits in the queue to stay (`onAbort: "keep"`), then aborts the run: two commits. A message
 * admitted between them was withdrawn by the abort; one admitted while the aborted run wound down waited behind a run
 * that starts no next one, until someone sent another. A scheduled message or a report admitted then went the same
 * way. So every admission of a message checks here, in its own commit, before it writes: while a Stop of this process
 * still ends the run (`begin` until its end), or the run carries an abort mark (a spend limit's stop, the stall
 * watch's, one from before a restart), it throws `StopUnderway`, and `afterStops` sends it again once that is over. The
 * message then goes in after the Stop, as if sent a moment later.
 *
 * An Interrupt is a Stop too, whose own message goes first: it is admitted past its own stop (`own`), and what comes
 * meanwhile waits until that message is in, then queues behind it.
 */
import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness, LiveDoc, type Tx } from "@earendil-works/pi-durable";

/** Thrown in an admission's commit while a Stop ends the run: `wait` settles once it is over. */
export class StopUnderway extends Error {
    readonly wait: Promise<unknown>;

    constructor(wait: Promise<unknown>) {
        super("A Stop is under way: the message goes in after it");
        this.name = "StopUnderway";
        this.wait = wait;
    }
}

/** Run `admit` (whose commit may throw `StopUnderway`) again after each Stop that held it, until it goes in. */
export async function afterStops<T>(admit: () => Promise<T>): Promise<T> {
    for (;;) {
        try {
            return await admit();
        } catch (error) {
            if (!(error instanceof StopUnderway)) {
                throw error;
            }

            await error.wait.catch(() => {});
        }
    }
}

export class StopGate {
    readonly #harness: () => Harness;
    readonly #context: Context;
    /** The Stops of each session that have not ended its run yet. */
    readonly #stopping = new Map<ConversationId, Set<Promise<void>>>();

    constructor(harness: () => Harness, context: Context) {
        this.#harness = harness;
        this.#context = context;
    }

    /** A Stop of `id` begins: admissions wait until the function it answers is called (its run ended, or it failed). */
    begin(id: ConversationId): () => void {
        let ended!: () => void;
        const stopping = new Promise<void>((resolve) => {
            ended = resolve;
        });
        const stops = this.#stopping.get(id) ?? new Set<Promise<void>>();

        stops.add(stopping);
        this.#stopping.set(id, stops);

        return () => {
            ended();
            stops.delete(stopping);

            if (stops.size === 0 && this.#stopping.get(id) === stops) {
                this.#stopping.delete(id);
            }
        };
    }

    /** Whether a Stop of this process still ends the run of `id`. */
    stopping(id: ConversationId): boolean {
        return (this.#stopping.get(id)?.size ?? 0) > 0;
    }

    /** Until every Stop of `id` begun so far, and any begun meanwhile, has ended. */
    async stopped(id: ConversationId): Promise<void> {
        for (let stops = this.#stopping.get(id); stops !== undefined && stops.size > 0; stops = this.#stopping.get(id)) {
            await Promise.all(stops);
        }
    }

    /**
     * In an admission's commit, before its first table write: throws `StopUnderway` while a Stop ends the run of `id`,
     * or the run has an abort mark. `own`: the Interrupt's own message, which goes in past the stop it made.
     */
    async check(tx: Tx, id: ConversationId, own = false): Promise<void> {
        if (own) {
            return;
        }

        if (this.stopping(id)) {
            throw new StopUnderway(this.stopped(id));
        }

        const run = (await tx.doc(LiveDoc, id)).run;

        if (run !== undefined && (await tx.task(run.taskId))?.abortRequested === true) {
            throw new StopUnderway(this.#harness().waitForTask(run.taskId, this.#context));
        }
    }
}
