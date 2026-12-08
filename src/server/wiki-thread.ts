/**
 * The main thread's side of the wiki's worker (PP-615, `wiki-worker.ts`): it starts the worker, opens the wiki's store
 * there, and asks it over the worker's port (`wiki-rpc.ts`). `store()` is a stand-in for qmd's store whose methods are
 * the worker's; `searchWiki` and `tool` run pi-para's search and tools there. What the worker asks of the app (an API
 * key, an embedding's cost, the wiki changed, a line for the log) goes to the host.
 *
 * A worker that stops (an uncaught error, out of memory) is started again and the store reopened, after 1 s, doubling
 * each time it stops within a minute of its start, up to a minute; each stop and start is said in the log, and the
 * calls it had not answered fail saying it stopped. `close` closes the store and the scheduler there, then ends it.
 *
 * The worker holds the process open only while a call waits for it, as the store on the main thread did.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import type { QMDStore, WikiSearchOptions, WikiSearchResult } from "pi-para/store";
import { SLOW_CALLS } from "./slow-calls-shared.ts";
import { Rpc } from "./wiki-rpc.ts";
import type { WikiOpenOptions, WikiToolExtra, WikiWorkerTool } from "./wiki-worker.ts";

/** What the worker needs of the app. */
export interface WikiThreadHost {
    apiKey(provider: string): Promise<string | undefined>;
    /** An embedding request qmd made (indexing, or a query's), for Spend. */
    usage(usage: { model: string; promptTokens: number; cost?: number }): void;
    /** The wiki changed (a tool's write, the scheduler's refresh). */
    markDirty(): void;
    log(message: string): void;
}

/** How long a call may wait for the worker before it fails: generous, as a phone with a large wiki is slow. */
export const WIKI_THREAD = {
    /** Opening: the first index of the whole wiki. */
    openMs: 15 * 60_000,
    /** Embedding what is not embedded yet: remote requests for every changed page. */
    embedMs: 60 * 60_000,
    /** Everything else: a search, a refresh, a tool. */
    callMs: 10 * 60_000,
    /** Closing the store and stopping the scheduler; the worker is ended after it either way. */
    closeMs: 60_000,
    /** The first wait before a stopped worker starts again, and the longest. */
    restartMs: 1_000,
    restartMaxMs: 60_000,
    /** The worker's timed calls (`slow-calls.ts`): over `slowMs` writes a `pi-phone slow:` line. */
    slow: SLOW_CALLS,
};

/** The thread the other side of the port is, for errors. */
const WORKER = "the wiki's worker thread";

export class WikiThread {
    readonly #host: WikiThreadHost;
    readonly #options: WikiOpenOptions;
    readonly #limits: typeof WIKI_THREAD;
    #worker: Worker | undefined;
    #rpc: Rpc | undefined;
    /** The worker with the store open in it, or why it could not open. */
    #ready: Promise<Rpc> | undefined;
    #dbPath = "";
    /** The store is open in the worker now. */
    #open = false;
    #closing = false;
    /** Stops within a minute of a start, in a row: the wait before the next start doubles with each. */
    #quickStops = 0;

    constructor(host: WikiThreadHost, options: WikiOpenOptions, limits = WIKI_THREAD) {
        this.#host = host;
        this.#options = options;
        this.#limits = limits;
    }

    /** Start the worker and open the store in it; rejects with why it could not open. */
    start(): Promise<void> {
        if (this.#ready !== undefined) {
            throw new Error("The wiki's worker is started already.");
        }

        this.#start(0, false);

        return this.#ready!.then(() => undefined);
    }

    /** End the worker as a crash would (tests): it starts again. */
    async crashForTest(): Promise<void> {
        await this.#worker?.terminate();
    }

    #start(delayMs: number, again: boolean): void {
        const ready = (async () => {
            if (delayMs > 0) {
                await sleep(delayMs, undefined, { ref: false });
            }

            if (this.#closing) {
                throw new Error("The wiki is closed.");
            }

            const worker = new Worker(new URL("./wiki-worker.ts", import.meta.url), { workerData: { slow: this.#limits.slow } });
            const started = Date.now();
            // Its listeners before `unref`: one added after kept the process from ending (PP-612).
            const rpc = new Rpc(
                worker,
                {
                    apiKey: (provider: string) => this.#host.apiKey(provider),
                    usage: (usage: { model: string; promptTokens: number; cost?: number }) => this.#host.usage(usage),
                    markDirty: () => this.#host.markDirty(),
                    log: (message: string) => this.#host.log(message),
                },
                {
                    other: WORKER,
                    busy: (busy) => (busy ? worker.ref() : worker.unref()),
                    noteFailed: (method, error) => this.#host.log(`the wiki's worker's note ${method} failed: ${error instanceof Error ? error.message : String(error)}`),
                },
            );

            worker.on("error", (error: unknown) => this.#host.log(`the wiki's worker failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`));
            worker.on("exit", (code) => this.#exited(worker, rpc, code, started));
            worker.unref();
            this.#worker = worker;
            this.#rpc = rpc;
            const { dbPath } = await rpc.call<{ dbPath: string }>("open", [this.#options], this.#limits.openMs);

            this.#dbPath = dbPath;
            this.#open = this.#worker === worker;

            if (again) {
                this.#host.log("the wiki's worker started again, its store open");
            }

            return rpc;
        })();

        // Its callers see the failure; a worker that stops is started again by `#exited`.
        ready.catch(() => undefined);
        this.#ready = ready;
    }

    #exited(worker: Worker, rpc: Rpc, code: number, started: number): void {
        if (this.#worker === worker) {
            this.#open = false;
        }

        rpc.failAll((method) => new Error(`The wiki's worker stopped (exit code ${code}) before it answered ${method}.`));

        if (this.#closing || this.#worker !== worker) {
            return;
        }

        this.#quickStops = Date.now() - started < 60_000 ? this.#quickStops + 1 : 0;
        const delay = Math.min(this.#limits.restartMaxMs, this.#limits.restartMs * 2 ** Math.max(0, this.#quickStops - 1));

        this.#host.log(`the wiki's worker stopped (exit code ${code}); it starts again in ${delay / 1000} s`);
        this.#start(delay, true);
    }

    /** A call to the worker once its store is open. */
    async call<T>(method: string, args: unknown[], timeoutMs = this.#limits.callMs): Promise<T> {
        if (this.#ready === undefined || this.#closing) {
            throw new Error(this.#closing ? "The wiki is closed." : "The wiki's worker is not started.");
        }

        return (await this.#ready).call<T>(method, args, timeoutMs);
    }

    /**
     * qmd's store as pi-para's code uses it, its methods run in the worker: their arguments and results are plain data.
     * `internal` (qmd's SQLite and models) is the worker's alone: asking for it here throws, rather than a search that
     * quietly leaves out what it could not reach.
     */
    store(): QMDStore {
        const timeout = (method: string) => (method === "embed" ? this.#limits.embedMs : this.#limits.callMs);

        return new Proxy({} as QMDStore, {
            get: (_target, name) => {
                if (typeof name === "symbol" || name === "then") {
                    return undefined;
                }

                if (name === "internal") {
                    throw new Error("qmd's internal store is in the wiki's worker thread (PP-615): ask it through WikiThread there, not here.");
                }

                if (name === "dbPath") {
                    return this.#dbPath;
                }

                return (...args: unknown[]) => this.call("store", [name, args], timeout(name));
            },
        });
    }

    /** pi-para's `searchWiki` (keywords, and meaning with embeddings), in the worker. */
    searchWiki(query: string, options: WikiSearchOptions): Promise<WikiSearchResult[]> {
        return this.call<WikiSearchResult[]>("searchWiki", [query, options]);
    }

    /** One of pi-para's tools that take the store, in the worker. */
    tool<T>(name: WikiWorkerTool, args: unknown, extra: WikiToolExtra): Promise<T> {
        return this.call<T>("tool", [name, args, extra]);
    }

    /** Close the store and stop the scheduler in the worker, then end it. A close that fails is said in the log. */
    async close(): Promise<void> {
        if (this.#closing) {
            return;
        }

        this.#closing = true;
        const worker = this.#worker;
        const rpc = this.#rpc;

        // Not while it still opens: a store half open is closed by ending its worker.
        if (rpc !== undefined && this.#open) {
            await rpc.call("close", [], this.#limits.closeMs).catch((error: unknown) => {
                this.#host.log(`the wiki's worker did not close its store: ${error instanceof Error ? error.message : String(error)}`);
            });
        }

        await worker?.terminate();
    }
}
