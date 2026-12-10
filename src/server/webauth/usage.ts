/**
 * How a web account is used (PP-632): one request at a time per account, a rest after the site answers 429 (doubling
 * each time, from `BACKOFF_FIRST_MS` to `BACKOFF_MAX_MS`, ended by an answer that works), and a count of requests per
 * day (the server's local day), kept in a file so a restart does not reset it, with the owner's daily limit.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { WebAuthError } from "./types.ts";

export const BACKOFF_FIRST_MS = 60_000;
export const BACKOFF_MAX_MS = 30 * 60_000;

type Counts = { day: string; counts: Record<string, number> };

/** The local day of `now`, as YYYY-MM-DD. */
export function dayOf(now: number): string {
    const date = new Date(now);

    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export class WebAuthUsage {
    readonly #file: string | undefined;
    readonly #now: () => number;
    readonly #limit: () => number;
    #counts: Counts;
    /** Each account's queue: the request before (its end). */
    readonly #lanes = new Map<string, Promise<void>>();
    /** Each account's rest after a 429: until when, and how long the last one was. */
    readonly #rests = new Map<string, { until: number; ms: number }>();

    /** `file`: where the day's counts are kept (none: memory only). `limit`: the owner's daily limit per account now. */
    constructor({ file, now = Date.now, limit }: { file?: string; now?: () => number; limit: () => number }) {
        this.#file = file;
        this.#now = now;
        this.#limit = limit;
        this.#counts = { day: dayOf(now()), counts: {} };

        if (file !== undefined) {
            try {
                const kept = JSON.parse(readFileSync(file, "utf8")) as Partial<Counts>;

                if (typeof kept.day === "string" && kept.counts !== null && typeof kept.counts === "object") {
                    this.#counts = { day: kept.day, counts: Object.fromEntries(Object.entries(kept.counts).filter(([, count]) => typeof count === "number")) };
                }
            } catch {
                // None kept yet.
            }
        }
    }

    /** Requests to `account` today. */
    today(account: string): number {
        return this.#day().counts[account] ?? 0;
    }

    /** How long `account` still rests after a 429, in ms (0: it does not). */
    resting(account: string): number {
        return Math.max(0, (this.#rests.get(account)?.until ?? 0) - this.#now());
    }

    #day(): Counts {
        const day = dayOf(this.#now());

        if (this.#counts.day !== day) {
            this.#counts = { day, counts: {} };
        }

        return this.#counts;
    }

    /**
     * `account`'s turn, once the requests before it ended: how to end it. Refused while it rests after a 429 or reached
     * the daily limit; counted when it starts. Aborted while it waits: it leaves the queue.
     */
    async acquire(account: string, signal: AbortSignal): Promise<() => void> {
        const before = this.#lanes.get(account) ?? Promise.resolve();
        let release!: () => void;
        const mine = new Promise<void>((resolve) => (release = resolve));

        this.#lanes.set(account, before.then(() => mine));

        let stop: (() => void) | undefined;

        try {
            await Promise.race([
                before,
                new Promise<never>((_, reject) => {
                    stop = () => reject(signal.reason);

                    if (signal.aborted) {
                        stop();
                    }

                    signal.addEventListener("abort", stop, { once: true });
                }),
            ]);
            this.#admit(account);

            return release;
        } catch (error) {
            release();

            throw error;
        } finally {
            if (stop !== undefined) {
                signal.removeEventListener("abort", stop);
            }
        }
    }

    #admit(account: string): void {
        const rest = this.resting(account);

        if (rest > 0) {
            throw new WebAuthError("limit", `The ${account} account rests after its site answered 429: ${Math.ceil(rest / 1000)} s more.`, rest / 1000);
        }

        const counts = this.#day();
        const limit = this.#limit();
        const used = counts.counts[account] ?? 0;

        if (used >= limit) {
            throw new WebAuthError(
                "limit",
                `The ${account} account reached its daily limit (${limit} requests today); it resets at midnight. The setting webauth.dailyLimit changes it.`,
                (new Date(new Date(this.#now()).setHours(24, 0, 0, 0)).getTime() - this.#now()) / 1000,
            );
        }

        counts.counts[account] = used + 1;
        this.#save();
    }

    /** The site answered 429: the account rests, twice as long as last time (`BACKOFF_FIRST_MS` the first time). */
    limited(account: string): number {
        const last = this.#rests.get(account)?.ms;
        const ms = last === undefined ? BACKOFF_FIRST_MS : Math.min(BACKOFF_MAX_MS, last * 2);

        this.#rests.set(account, { until: this.#now() + ms, ms });

        return ms;
    }

    /** An answer that worked: the rests start again from the first. */
    worked(account: string): void {
        this.#rests.delete(account);
    }

    #save(): void {
        if (this.#file !== undefined) {
            const temporary = `${this.#file}.${process.pid}.tmp`;

            writeFileSync(temporary, JSON.stringify(this.#counts), { mode: 0o600 });
            renameSync(temporary, this.#file);
        }
    }
}
