/**
 * The cache keeper (PP-209, from pi-pocket 0.26.0's #180 by @Haichiu): while a run waits on a tool call (bash, a
 * subagent, machine_run, session_wait), it sends the run's last model request again with a one-token output cap just
 * before its prompt cache entry expires, so the cache is still warm when the tool ends and the run's next request reads
 * it instead of writing the whole context again. Pi's own warmer (`cache-warmer.ts` in pi-coding-agent) does this for
 * Pi's CLI; Pi Durable has none. The numbers are pi-ai's (`cache-warming.ts`: when a refresh is due, whether a request
 * can be replayed, what a refresh and a miss cost); the scheduling is this module's.
 *
 * When it warms:
 * - Only between the requests of one run: after a request that ended in a tool call, while the run goes on. It never
 *   warms an idle session (a finished answer; the run ended or was stopped: `runEnded`).
 * - Only the 5-minute cache: a session on the 1-hour cache (PP-475, `cache-retention.ts`) needs no keeper, as its first
 *   refresh would fall after the age cap.
 * - At each refresh point (90% of the lifetime), when `TOOL_HAZARD * missCost - warmCost` is at least pi-ai's
 *   `CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS` ($0.05): `warmCost` is a cache read of the whole prompt plus one output
 *   token, `missCost` what the next real request pays more without it (a cache write instead of a read), `TOOL_HAZARD`
 *   the chance that the run's next request comes in the next interval.
 * - At most `MAX_WARMS` warms, and never past `MAX_AGE_MS` (30 minutes) after the real request, for one tool call: that
 *   bounds the loss when a tool waits much longer.
 * - Not while the app holds it (`held`): the session compacts (Pi Durable's compaction, or a self-compaction whose
 *   summary is ready, PP-472: the context changes, so the old prefix is never read again), or a call waits for a
 *   person's approval. A held entry is dropped: once its cache lapses, a later warm would only write it again.
 * - Not when the payer reached a spend limit (`accountFor().check`), and not when the owner turned it off (`enabled`,
 *   setting sessions.cacheKeeper, on by default as upstream).
 * - Not on a subscription account (OAuth: Claude Pro/Max and the like) when the owner left them out (`accountRefused`,
 *   setting sessions.cacheKeeperSubscriptions, on by default): a warm costs nothing there in money, but uses the plan.
 *
 * A new real request, the run ending, an error, a payload that no longer matches the cached request, shutdown, or a cap
 * stops it. Each warm's usage goes into the conversation's usage and its payer's spend at once (`recordUsage`); when a
 * tool call's warms end, `settled` tells what they cost and saved: the miss they avoided less their cost when the run's
 * next request came while the cache was warm, else only their cost. Each decision not to warm a tool call's cache is one
 * line in the app's log with why (`#skip`).
 *
 * `install` wraps `models.streamSimple` in place, as `timing.ts` and `limit-gate.ts` do, inside the prompt cache setting
 * (`installCacheRetention`) so it sees each request's retention; the warm goes to the wrapped function, so it is not
 * seen as a real request. `installPayloadObserver` goes in first, under every request shaper, so it compares the JSON
 * that goes out.
 */
import { createHash } from "node:crypto";
import {
    type Api,
    type AssistantMessage,
    type AssistantMessageEventStream,
    CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS,
    evaluateCacheWarming,
    getCacheWarmingDelayMs,
    getCacheWarmingRequestOptions,
    getPromptCacheTtlMs,
    isCacheWarmingReplayable,
    type Model,
    type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { noWait } from "./limit-gate.ts";

type StreamSimple<C = never> = (model: Model<Api>, context: C, options?: SimpleStreamOptions) => AssistantMessageEventStream;

const FINAL_PAYLOAD = Symbol("cache-keeper-final-payload");

type ObservedOptions = SimpleStreamOptions & { [FINAL_PAYLOAD]?: (payload: unknown) => void };

/** Hash the JSON sent to the provider. Only provider output-cap fields may differ on a warm. */
function payloadHash(payload: unknown): string {
    const caps = new Set(
        [
            ["max_tokens"],
            ["max_completion_tokens"],
            ["max_output_tokens"],
            ["maxTokens"],
            ["options", "maxTokens"],
            ["config", "maxOutputTokens"],
            ["inferenceConfig", "maxTokens"],
            ["generationConfig", "maxOutputTokens"],
        ].map((path) => JSON.stringify(path)),
    );

    const canonical = (value: unknown, path: string[] = []): unknown => {
        if (Array.isArray(value)) {
            return value.map((item, index) => canonical(item, [...path, String(index)]));
        }

        if (value !== null && typeof value === "object") {
            return Object.fromEntries(
                Object.entries(value)
                    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                    .flatMap(([key, item]) => {
                        const next = [...path, key];

                        return caps.has(JSON.stringify(next)) ? [] : [[key, canonical(item, next)]];
                    }),
            );
        }

        return value;
    };

    // Match wire JSON semantics (undefined fields, toJSON), without retaining another prompt copy.
    return createHash("sha256")
        .update(JSON.stringify(canonical(JSON.parse(JSON.stringify(payload)))))
        .digest("hex");
}

/** Warming never goes on past this long after the real request that started it. */
export const MAX_AGE_MS = 30 * 60_000;
/** Warms for one tool call at most: six at 4.5 minutes keep a 5-minute cache for about half an hour. */
export const MAX_WARMS = 6;
/** Chance of a real request in the next interval after a tool call: the run goes on when the tool ends. */
export const TOOL_HAZARD = 0.9;

export type Decision = { action: "warm" | "stop"; warmCost: number; missCost: number; expectedSavings: number };

/** Whether one more refresh of a `promptTokens`-token prompt on `model` pays for itself, in dollars. */
export function decide(model: Model<Api>, promptTokens: number): Decision {
    const { warmCost, missCost, economicsAvailable } = evaluateCacheWarming(model, promptTokens, "streaming");
    const expectedSavings = TOOL_HAZARD * missCost - warmCost;

    return {
        action: economicsAvailable && expectedSavings >= CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS ? "warm" : "stop",
        warmCost,
        missCost,
        expectedSavings,
    };
}

type Entry = {
    model: Model<Api>;
    context: unknown;
    options: SimpleStreamOptions;
    promptTokens: number;
    ttlMs: number;
    payloadHash: string;
    /** What the next real request pays more without the cache: what a kept cache saved. */
    missCost: number;
    /** The conversation this session belongs to, once known. */
    conversationId?: number;
    warms: number;
    spent: number;
    /** When the real request ended; the age cap counts from here, not from a refresh. */
    endedAt: number;
    /** When the next refresh should go out; a refresh later than the slack after it would pay a full rewrite. */
    dueAt: number;
    timer?: ReturnType<typeof setTimeout>;
    abort?: AbortController;
    deadline?: ReturnType<typeof setTimeout>;
    account?: WarmAccount;
};

export type WarmAccount = {
    /** Check the captured payer's current spend limits immediately before each warm. */
    check: () => boolean;
    /** Count even failed, aborted, or superseded responses when the provider reports usage. */
    recordUsage: (message: AssistantMessage) => Promise<void>;
};

/** What one tool call's warms came to: `kept`, the run's next request came while the cache was warm. */
export type WarmSettlement = { warms: number; spent: number; saved: number; kept: boolean };

export type KeeperStatus = { warming: number; warms: number; spent: number };
export type KeeperDeps = {
    /** Whether the keeper is on (setting sessions.cacheKeeper). Read at each decision. */
    enabled: () => boolean;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
    log?: (line: string) => void;
    /** The conversation that sends requests under a provider session id, so `runEnded` can find its warm. */
    conversationOf?: (sessionId: string) => Promise<number | undefined>;
    /** Whether a conversation is in a run now. */
    isRunning?: (conversationId: number) => boolean;
    /** Capture who pays for this run, with its spend check and usage recorder. */
    accountFor?: (conversationId: number) => WarmAccount | undefined;
    /** Why the app holds a conversation's warms now (it compacts, a call waits for approval); undefined: it does not. */
    held?: (conversationId: number) => Promise<string | undefined>;
    /**
     * Why the app warms no cache of this account (the model's provider): a subscription, with
     * sessions.cacheKeeperSubscriptions off. Undefined: it may. Asked at each warm, as the setting can change meanwhile.
     */
    accountRefused?: (provider: string) => Promise<string | undefined>;
    /** One tool call's warms ended, after at least one went out. */
    settled?: (conversationId: number, settlement: WarmSettlement) => void;
};

export class CacheKeeper {
    readonly #deps: Required<Pick<KeeperDeps, "enabled" | "now" | "setTimer" | "clearTimer" | "log">> & KeeperDeps;
    readonly #entries = new Map<string, Entry>();
    readonly #requests = new Map<string, { conversationId?: number }>();
    readonly #pending = new Set<Promise<void>>();
    #underlying: StreamSimple<unknown> | undefined;
    #closed = false;
    #warms = 0;
    #spent = 0;

    constructor(deps: KeeperDeps) {
        this.#deps = {
            now: Date.now,
            setTimer: (fn, ms) => {
                const timer = setTimeout(fn, ms);

                timer.unref();

                return timer;
            },
            clearTimer: clearTimeout,
            log: () => {},
            ...deps,
        };
    }

    status(): KeeperStatus {
        return { warming: this.#entries.size, warms: this.#warms, spent: this.#spent };
    }

    /** Shutdown: no warm goes out after this. */
    async close(): Promise<void> {
        this.#closed = true;
        this.#requests.clear();

        for (const key of [...this.#entries.keys()]) {
            this.#drop(key, false);
        }

        // Keep the usage recorder and storage open until aborted responses have been counted.
        await Promise.allSettled([...this.#pending]);
    }

    /** Install before request shaping, so this callback sees its final output at the adapter boundary. */
    installPayloadObserver<C>(models: { streamSimple: StreamSimple<C> }): void {
        const underlying = models.streamSimple.bind(models);

        models.streamSimple = (model, context, options) => {
            const observe = (options as ObservedOptions | undefined)?.[FINAL_PAYLOAD];

            if (observe === undefined) {
                return underlying(model, context, options);
            }

            return underlying(model, context, {
                ...options,
                onPayload: async (payload, payloadModel) => {
                    const shaped = await options?.onPayload?.(payload, payloadModel);

                    observe(shaped === undefined ? payload : shaped);

                    return shaped;
                },
            });
        };
    }

    install<C>(models: { streamSimple: StreamSimple<C> }): void {
        const underlying = models.streamSimple.bind(models);

        this.#underlying = underlying as StreamSimple<unknown>;
        models.streamSimple = (model, context, options) => this.#stream(underlying as StreamSimple<unknown>, model, context, options);
    }

    #stream(underlying: StreamSimple<unknown>, model: Model<Api>, context: unknown, options: SimpleStreamOptions | undefined): AssistantMessageEventStream {
        const key = options?.sessionId;
        const ttlMs = getPromptCacheTtlMs(model, options);

        // Uncached calls leave an existing entry alone and need no payload bookkeeping.
        if (key === undefined || ttlMs === undefined) {
            return underlying(model, context, options);
        }

        const delay = getCacheWarmingDelayMs(ttlMs);
        const eligible = !this.#closed && this.#deps.enabled() && isCacheWarmingReplayable(model, options) && delay !== undefined && delay < MAX_AGE_MS;
        let fingerprint: string | undefined;
        const observed: ObservedOptions = {
            ...options,
            [FINAL_PAYLOAD]: (payload) => {
                try {
                    fingerprint = payloadHash(payload);
                } catch {
                    // A payload we cannot compare can serve the real request, but must never be warmed.
                    fingerprint = undefined;
                }
            },
        };
        const stream = underlying(model, context, eligible ? observed : options);

        // A real request replaces the entry: the cache was warm for it when warms went out (`kept`).
        this.#drop(key, true);
        const request: { conversationId?: number } = {};

        this.#requests.set(key, request);
        void this.#deps.conversationOf?.(key).then(
            (id) => {
                if (id !== undefined) {
                    request.conversationId = id;
                }
            },
            () => {},
        );
        void stream.result().then(
            (message) => {
                if (this.#requests.get(key) !== request) {
                    return;
                }

                this.#requests.delete(key);
                this.#onSettled(key, model, context, options, message, fingerprint);
            },
            () => {
                if (this.#requests.get(key) === request) {
                    this.#requests.delete(key);
                }
            },
        );

        return stream;
    }

    #onSettled(key: string, model: Model<Api>, context: unknown, options: SimpleStreamOptions | undefined, message: AssistantMessage, fingerprint: string | undefined): void {
        // Only a request that ended in a tool call is followed by another one soon: a tool runs now.
        if (message.stopReason !== "toolUse" || options === undefined || this.#closed || !this.#deps.enabled()) {
            return;
        }

        const ttlMs = getPromptCacheTtlMs(model, options);
        const usage = message.usage;
        const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
        const delay = ttlMs === undefined ? undefined : getCacheWarmingDelayMs(ttlMs);
        // The first refresh must fall inside the cap: a longer cache (the 1-hour one) outlives any wait the cap allows.
        const skipped = !isCacheWarmingReplayable(model, options)
            ? "its thinking budget follows max_tokens, so a one-token replay would not hit the cache"
            : ttlMs === undefined || delay === undefined
              ? "the model has no cache lifetime for this request"
              : delay >= MAX_AGE_MS
                ? `its cache lasts ${String(Math.round(ttlMs / 60_000))} minutes, longer than the keeper's ${String(MAX_AGE_MS / 60_000)}`
                : promptTokens === 0
                  ? "the provider reported no prompt tokens"
                  : fingerprint === undefined
                    ? "the request's payload was not seen"
                    : undefined;

        if (skipped !== undefined || ttlMs === undefined || delay === undefined || fingerprint === undefined) {
            this.#skip(key, undefined, model, skipped ?? "");

            return;
        }

        const now = this.#deps.now();
        const entry: Entry = {
            model,
            context,
            options,
            promptTokens,
            ttlMs,
            payloadHash: fingerprint,
            missCost: decide(model, promptTokens).missCost,
            endedAt: now,
            dueAt: now + delay,
            warms: 0,
            spent: 0,
        };

        this.#entries.set(key, entry);
        this.#schedule(key, entry, delay);

        // Which conversation it is, so that the run's end can stop it, and who pays.
        void this.#deps.conversationOf?.(key).then(
            (id) => {
                if (id === undefined || this.#entries.get(key) !== entry) {
                    return;
                }

                entry.conversationId = id;
                entry.account = this.#deps.accountFor?.(id);

                // The run ended before the lookup came back: its end was missed, so stop now.
                if (this.#deps.isRunning?.(id) === false) {
                    this.#drop(key, false);
                }
            },
            () => {},
        );
    }

    /** A run ended or was stopped: no request follows its last tool call, so its warm stops. */
    runEnded(conversationId: number): void {
        // An unresolved lookup cannot prove which run owns the request. Discard it rather than charge a later run.
        for (const [key, request] of this.#requests) {
            if (request.conversationId === undefined || request.conversationId === conversationId) {
                this.#requests.delete(key);
            }
        }

        for (const [key, entry] of [...this.#entries]) {
            if (entry.conversationId === undefined || entry.conversationId === conversationId) {
                this.#drop(key, false);
            }
        }
    }

    #schedule(key: string, entry: Entry, delay: number): void {
        entry.dueAt = this.#deps.now() + delay;
        entry.timer = this.#deps.setTimer(
            () => {
                const pending = this.#tick(key, entry);

                this.#pending.add(pending);
                void pending.finally(() => this.#pending.delete(pending));
            },
            Math.min(delay, Math.max(0, entry.endedAt + MAX_AGE_MS - this.#deps.now())),
        );
    }

    /** Why this refresh does not go out, or undefined when it does. */
    async #refused(entry: Entry): Promise<string | undefined> {
        const now = this.#deps.now();
        const delay = getCacheWarmingDelayMs(entry.ttlMs) as number;
        // A timer that fired late (the machine slept) would send its refresh after the entry expired.
        const slack = (entry.ttlMs - delay) / 2;

        if (!this.#deps.enabled()) {
            return "turned off";
        }

        if (now - entry.endedAt >= MAX_AGE_MS || entry.warms >= MAX_WARMS) {
            return "the tool call's cap";
        }

        if (now > entry.dueAt + slack) {
            return "late";
        }

        if (decide(entry.model, entry.promptTokens).action === "stop") {
            return "it would not pay for itself";
        }

        if (this.#deps.accountFor !== undefined && entry.account === undefined) {
            return "nobody to pay for it";
        }

        if (entry.conversationId !== undefined && this.#deps.isRunning?.(entry.conversationId) === false) {
            return "the run ended";
        }

        if (entry.account?.check() === false) {
            return "a spend limit";
        }

        const account = await this.#deps.accountRefused?.(entry.model.provider);

        if (account !== undefined) {
            return account;
        }

        return entry.conversationId === undefined ? undefined : await this.#deps.held?.(entry.conversationId);
    }

    async #tick(key: string, entry: Entry): Promise<void> {
        if (this.#entries.get(key) !== entry) {
            return;
        }

        const refused = await this.#refused(entry);

        if (this.#entries.get(key) !== entry) {
            return;
        }

        if (refused !== undefined) {
            this.#skip(key, entry.conversationId, entry.model, refused);

            return this.#drop(key, false);
        }

        // What belonged to the real request's own call stays with it: its signal, its telemetry, and its caller's
        // `onPayload`. Pi Durable's runs the conversation's `beforeProviderRequest` hooks in the request task's
        // invocation, which has ended by the time a tool has run 4.5 minutes: called from a warm, it fails with "Task N
        // invocation has ended" before anything is sent (the live check of build #559). Without it, the payload check
        // below still makes sure the warm sends what the real request sent: a hook that changed it fails the check.
        const {
            signal: _signal,
            telemetry: _telemetry,
            onPayload: _onPayload,
            ...rest
        } = entry.options as SimpleStreamOptions & { telemetry?: unknown };
        const abort = new AbortController();
        const now = this.#deps.now();
        const delay = getCacheWarmingDelayMs(entry.ttlMs) as number;

        entry.abort = abort;
        entry.deadline = this.#deps.setTimer(
            () => {
                if (this.#entries.get(key) === entry) {
                    this.#drop(key, false);
                }
            },
            entry.endedAt + MAX_AGE_MS - now,
        );

        let rejected = true;
        let rejection = "its request was not sent";
        const options: ObservedOptions = {
            ...getCacheWarmingRequestOptions(rest as SimpleStreamOptions, abort.signal),
            [FINAL_PAYLOAD]: (payload) => {
                rejected = true;
                abort.signal.throwIfAborted();

                let matches = false;

                try {
                    matches = payloadHash(payload) === entry.payloadHash;
                } catch {
                    // Fail closed when the shaped payload no longer has a comparable JSON representation.
                }

                if (!matches) {
                    rejection = "its payload differs from the cached request's";

                    if (this.#entries.get(key) === entry) {
                        this.#skip(key, entry.conversationId, entry.model, rejection);
                        this.#drop(key, false);
                    }

                    // This callback runs after all shapers, outside their error handlers, before transmission.
                    throw new Error("The warm payload differs from the cached request.");
                }

                rejected = false;
            },
        };

        try {
            // `noWait`: a warm request that meets a limit fails; it must not queue behind the limit gate.
            const stream = (this.#underlying as StreamSimple<unknown>)(entry.model, entry.context, noWait(options));
            const message = await stream.result();

            if (rejected) {
                if (this.#entries.get(key) === entry) {
                    this.#skip(key, entry.conversationId, entry.model, `${rejection}${message.errorMessage === undefined ? "" : ` (${message.errorMessage})`}`);
                    this.#drop(key, false);
                }

                return;
            }

            // A request can cost money even when a new request or Stop superseded it.
            await entry.account?.recordUsage(message);
            this.#warms++;
            this.#spent += message.usage.cost.total;
            entry.warms++;
            entry.spent += message.usage.cost.total;

            if (this.#entries.get(key) !== entry) {
                return;
            }

            if (message.stopReason === "error" || message.stopReason === "aborted") {
                this.#skip(key, entry.conversationId, entry.model, `the last warm failed${message.errorMessage === undefined ? "" : ` (${message.errorMessage})`}`);

                return this.#drop(key, false);
            }

            this.#schedule(key, entry, delay);
        } catch (error) {
            this.#deps.log(`Cache keeper stopped for a session: ${error instanceof Error ? error.message : String(error)}`);

            if (this.#entries.get(key) === entry) {
                this.#drop(key, false);
            }
        } finally {
            if (entry.deadline !== undefined) {
                this.#deps.clearTimer(entry.deadline);
            }
        }
    }

    /**
     * One line in the app's log each time the keeper decides not to warm a tool call's cache, with why (PP-209): a
     * real request that came first, the run's end and shutdown are not decisions, and say nothing.
     */
    #skip(key: string, conversationId: number | undefined, model: Model<Api>, why: string): void {
        const say = (id: number | undefined) =>
            this.#deps.log(`Cache keeper: no warm for ${id === undefined ? "a session" : `session ${String(id)}`} on ${model.provider}/${model.id}: ${why}.`);

        if (conversationId !== undefined || this.#deps.conversationOf === undefined) {
            say(conversationId);

            return;
        }

        void this.#deps.conversationOf(key).then(say, () => say(undefined));
    }

    /** Stop warming `key`; `kept`: a real request replaced it, so the warm cache served it. */
    #drop(key: string, kept: boolean): void {
        const entry = this.#entries.get(key);

        if (entry === undefined) {
            return;
        }

        if (entry.timer !== undefined) {
            this.#deps.clearTimer(entry.timer);
        }

        if (entry.deadline !== undefined) {
            this.#deps.clearTimer(entry.deadline);
        }

        entry.abort?.abort();
        this.#entries.delete(key);

        if (entry.warms > 0) {
            // A warm still on its way when a real request came adds its cost later; the saving is counted now.
            const settlement: WarmSettlement = { warms: entry.warms, spent: entry.spent, saved: kept ? entry.missCost - entry.spent : -entry.spent, kept };

            this.#deps.log(`Cache keeper: ${String(entry.warms)} warm requests for one tool call, $${entry.spent.toFixed(4)}${kept ? `, saved about $${settlement.saved.toFixed(4)}` : ""}.`);

            if (entry.conversationId !== undefined) {
                this.#deps.settled?.(entry.conversationId, settlement);
            }
        }
    }
}
