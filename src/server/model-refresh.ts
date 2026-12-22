/** Manual model-list refresh: local configuration first, then independent, bounded provider catalogs. */
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { PocketApp } from "./app.ts";

export interface ModelRefreshResult {
    added: number;
    removed: number;
    total: number;
    offline?: true;
    errors: { provider: string; message: string }[];
}

type Bounded<T> = { value: T } | { problem: "timed out" | "failed" | "interrupted" };

type Refresh = ModelRuntime["refresh"];

/** The providers whose refresh in Pi an operation may replace: every one, or those it names (none for a sign-in). */
type Touches = "all" | ReadonlySet<string>;

/** How many times a provider's network refresh runs while operations beside it may replace it (PP-604). */
const RUNS = 3;

/**
 * A provider's network refresh that operations under way beside it may have replaced each of its runs: Pi then drops
 * what it found and says nothing (PP-603), so the refresh says so with this error under the provider's id (PP-604).
 */
export class SupersededRefresh extends Error {
    constructor(provider: string) {
        super(`Other model refreshes replaced ${provider}'s network refresh ${RUNS} times; its models may be missing until the next refresh`);
        this.name = "SupersededRefresh";
    }
}

/** A refresh is shared by all tabs; it never changes a session's chosen model or waits for its run. */
export class ModelRefresh {
    readonly #app: PocketApp;
    readonly #timeoutMs: number;
    #pending: Promise<ModelRefreshResult> | undefined;
    #closed = false;
    #refreshRuntime: Refresh | undefined;
    readonly #controllers = new Set<AbortController>();
    /**
     * Refreshes and credential changes under way, Pi's fire-and-forget ones from a provider's registration included,
     * with the providers whose refresh in Pi each may replace.
     */
    readonly #running = new Map<Promise<unknown>, Touches>();
    /** Network refreshes under way, told of each operation that starts beside them. */
    readonly #beside = new Set<(running: Promise<unknown>, touches: Touches) => void>();
    /** Each provider's network refresh under way or waiting its turn (`#landing`). */
    readonly #networkRefreshes = new Map<string, Promise<unknown>>();

    constructor(app: PocketApp, timeoutMs = 8_000) {
        this.#app = app;
        this.#timeoutMs = timeoutMs;
    }

    /**
     * Pi drops a provider's refresh, with no error, when another refresh, credential change or registration recomposes
     * that provider while it runs (PP-603). Track them all, and run a provider's network refresh again until it ran with
     * none beside it that could replace it (PP-604).
     */
    watch(models: ModelRuntime): void {
        const changed =
            <Args extends unknown[], Result>(run: (...args: Args) => Promise<Result>, touches: (...args: NoInfer<Args>) => Touches) =>
            (...args: Args): Promise<Result> => {
                const running: Promise<Result> = run(...args).finally(() => {
                    this.#running.delete(running);
                });
                const touched = touches(...args);

                this.#running.set(running, touched);

                for (const tell of this.#beside) {
                    tell(running, touched);
                }

                return running;
            };
        const none: Touches = new Set();
        const one = (...[providerId]: [string, ...unknown[]]): Touches => new Set([providerId]);

        // Registration and unregistration also call the public refresh method, including their fire-and-forget passes:
        // a refresh of every provider, which rebuilds them all in Pi once it has read models.json.
        const refresh = this.#landing(changed(models.refresh.bind(models), (options?) => (options?.providers === undefined ? "all" : new Set(options.providers))));

        const tracked = changed(refresh, () => none);

        this.#refreshRuntime = tracked;
        // A catalog that came with it may list a family whose old ids sessions still use (`model-upgrade.ts`).
        models.refresh = (...args) =>
            tracked(...args).finally(() => {
                void this.#app.upgradeModels().catch((error: unknown) => this.#app.log(`models: old ids not moved: ${String(error)}`));
            });
        // A sign-in recomposes its provider only once its person is done; it is tracked for settled() alone, so a refresh
        // never waits for a person.
        models.login = changed(models.login.bind(models), () => none);
        models.logout = changed(models.logout.bind(models), one);
        models.setRuntimeApiKey = changed(models.setRuntimeApiKey.bind(models), one);
        models.removeRuntimeApiKey = changed(models.removeRuntimeApiKey.bind(models), one);
    }

    /**
     * A network refresh of named providers that runs again while an operation that may replace it ran beside it: a
     * registration's refresh of every provider, begun before it, reads models.json and only then rebuilds the providers,
     * so which of them Pi kept is not known (PP-604). It waits for those operations, not for others (a sign-in waiting for
     * its person), and after {@link RUNS} runs says so with {@link SupersededRefresh} under each provider. Network
     * refreshes of the same provider take turns, so two never replace each other's runs to the last.
     */
    #landing(refresh: Refresh): Refresh {
        return (options = {}) => {
            const providers = options.providers;

            if (providers === undefined || options.allowNetwork !== true) {
                return refresh(options);
            }

            const mine = new Set(providers);
            const before = [...mine].flatMap((id) => this.#networkRefreshes.get(id) ?? []);
            const landing = Promise.allSettled(before).then(() => this.#runs(refresh, options, mine));
            const turn = landing.catch(() => undefined);

            for (const id of mine) {
                this.#networkRefreshes.set(id, turn);
            }

            void turn.then(() => {
                for (const id of mine) {
                    if (this.#networkRefreshes.get(id) === turn) {
                        this.#networkRefreshes.delete(id);
                    }
                }
            });

            return landing;
        };
    }

    /** `#landing`'s runs, in its turn: each run and the operations that started beside it, or were under way. */
    async #runs(refresh: Refresh, options: NonNullable<Parameters<Refresh>[0]>, mine: ReadonlySet<string>): ReturnType<Refresh> {
        const replaces = (touches: Touches) => touches === "all" || [...touches].some((id) => mine.has(id));

        for (let run = 1; ; run++) {
            const own = refresh(options);
            const beside = new Set(
                [...this.#running].filter(([running, touches]) => running !== own && replaces(touches)).map(([running]) => running),
            );
            const tell = (running: Promise<unknown>, touches: Touches) => {
                if (replaces(touches)) {
                    beside.add(running);
                }
            };

            this.#beside.add(tell);
            let value: Awaited<ReturnType<Refresh>>;

            try {
                value = await own;
            } finally {
                this.#beside.delete(tell);
            }

            if (beside.size === 0 || options.signal?.aborted === true || this.#closed) {
                return value;
            }

            if (run === RUNS) {
                const errors = new Map(value.errors);

                for (const id of mine) {
                    if (!errors.has(id)) {
                        errors.set(id, new SupersededRefresh(id));
                    }
                }

                return { ...value, errors };
            }

            await Promise.allSettled(beside);
        }
    }

    /**
     * Resolves once no model refresh, sign-in, sign-out or key change is under way (a sign-in waits for its person).
     * Registering a provider (an account added) starts a refresh of every provider that Pi does not wait for; when it
     * starts reading after a provider's own network refresh began, it supersedes that one (PP-603), which then runs again
     * (`#landing`, PP-604). Tests wait for this before reading what the refreshes left.
     */
    async settled(): Promise<void> {
        while (this.#running.size > 0 || this.#pending !== undefined) {
            await Promise.allSettled([...this.#running.keys(), ...(this.#pending === undefined ? [] : [this.#pending])]);
        }
    }

    refresh(): Promise<ModelRefreshResult> {
        this.#pending ??= this.#refresh().finally(() => {
            this.#pending = undefined;
        });

        return this.#pending;
    }

    /**
     * A refresh that reads the model configuration after a change the app just made to it (`custom-providers.ts`): one
     * already under way may have read it before, so it is waited for and a new one started.
     */
    async refreshAfterChange(): Promise<ModelRefreshResult> {
        await this.#pending?.catch(() => undefined);

        return this.refresh();
    }

    async #refresh(): Promise<ModelRefreshResult> {
        // Scope belongs to Pi settings, not models.json. Read it before publishing refreshed choices.
        await this.#app.settings.reload();
        const models = this.#app.models;
        const keys = () =>
            new Set(models.getAvailableSnapshot().map((model) => `${model.provider}/${model.id}`));

        if (this.#refreshRuntime === undefined) {
            this.watch(models);
        }

        const refreshRuntime = this.#refreshRuntime!;
        const before = keys();
        const errors = new Map<string, string>();
        const offline = process.env.PI_OFFLINE !== undefined;

        const result = () => {
            const after = keys();

            return {
                added: [...after].filter((key) => !before.has(key)).length,
                removed: [...before].filter((key) => !after.has(key)).length,
                total: after.size,
                ...(offline ? { offline: true as const } : {}),
                errors: [...errors].map(([provider, message]) => ({ provider, message })),
            };
        };

        // Pi treats an invalid models.json as empty. Check through its public API before reloading the live runtime,
        // so a typo does not remove working custom providers. No credentials, cache restoration or network here.
        const checked = await this.#bounded(() => ModelRuntime.create({ refreshOnCreate: false }));
        // Only its error is read: the check retires it at once (Pi 1.11's `dispose`, PP-684), so a runtime that reads the
        // same sign-ins as the app's own starts no OAuth refresh of them, and one it started is saved before it goes.
        const invalid = "value" in checked && /Failed to (?:load|parse) models.json|Invalid models.json schema/.test(checked.value.getError() ?? "");

        if ("value" in checked) {
            await checked.value.dispose();
        }

        if (this.#closed) {
            return result();
        }

        if (!("value" in checked)) {
            errors.set("Configuration", `Model configuration check ${checked.problem}. Try again.`);

            return result();
        }

        if (invalid) {
            errors.set(
                "models.json",
                "Could not load model configuration. Check models.json and try again.",
            );

            return result();
        }

        const local = await this.#bounded(
            (signal) => refreshRuntime({ allowNetwork: false, signal }),
            Math.max(this.#timeoutMs, 8_000),
        );

        if (this.#closed) {
            return result();
        }

        if (/Availability refresh:/.test(models.getError() ?? "")) {
            // A corrupt/unreadable credential store otherwise produces the same misleading error for every catalog.
            errors.set("Sign-ins", "Could not read sign-ins. Check auth.json and try again.");
            this.#app.providers.modelsChanged();

            return result();
        }

        if (!("value" in local)) {
            errors.set("Configuration", `Model reload ${local.problem}. Try again.`);
        } else if (local.value.aborted) {
            errors.set("Configuration", "Model reload was interrupted. Try again.");
        } else {
            for (const provider of local.value.errors.keys()) {
                errors.set(provider, "Could not reload cached models. Try again.");
            }
        }

        this.#app.providers.modelsChanged();
        // Only configured providers need network discovery. Each partial refresh leaves the other providers alone,
        // publishes its result as soon as it ends, and uses Pi's existing generation-checked cache publication.
        await Promise.all(
            models
                .getProviders()
                .filter((provider) => models.hasConfiguredAuth(provider.id))
                .map(async (provider) => {
                    // Run again while a registration or another refresh beside it may have replaced it (`#landing`).
                    const refreshed = await this.#bounded(async (signal) => {
                        const value = await refreshRuntime({
                            providers: [provider.id],
                            allowNetwork: !offline,
                            force: true,
                            signal,
                        });

                        // A sign-in fixed in Pi outside Pocket can leave an old needs-sign-in mark in Pocket.
                        if (!signal.aborted && this.#app.providers.needsSignIn(provider.id) !== undefined) {
                            await this.#app.providers.check(provider.id);
                        }

                        return value;
                    });

                    if (this.#closed) {
                        return;
                    }

                    if (!("value" in refreshed)) {
                        errors.set(provider.id, `Refresh ${refreshed.problem}. Try again.`);
                    } else if (refreshed.value.aborted || refreshed.value.errors.get(provider.id) instanceof SupersededRefresh) {
                        errors.set(provider.id, "Refresh was interrupted. Try again.");
                    } else if (refreshed.value.errors.has(provider.id)) {
                        // Provider exceptions can include request headers or keys. Do not send them to a browser.
                        errors.set(
                            provider.id,
                            "Could not refresh models. Check the provider and try again.",
                        );
                    } else {
                        errors.delete(provider.id);
                    }

                    this.#app.providers.modelsChanged();
                }),
        );
        // This refresh goes past `watch`'s wrapper: the catalogs it fetched may list a family old ids stand for.
        await this.#app.upgradeModels().catch((error: unknown) => this.#app.log(`models: old ids not moved: ${String(error)}`));

        return result();
    }

    async #bounded<T>(
        run: (signal: AbortSignal) => Promise<T>,
        timeoutMs = this.#timeoutMs,
    ): Promise<Bounded<T>> {
        if (this.#closed) {
            return { problem: "interrupted" };
        }

        const controller = new AbortController();
        let timer: NodeJS.Timeout | undefined;
        let stop: (() => void) | undefined;

        this.#controllers.add(controller);

        try {
            return await Promise.race([
                run(controller.signal).then(
                    (value) => ({ value }),
                    () => ({ problem: "failed" as const }),
                ),
                new Promise<Bounded<T>>((resolve) => {
                    stop = () => resolve({ problem: "interrupted" });
                    controller.signal.addEventListener("abort", stop, { once: true });
                    timer = setTimeout(() => {
                        resolve({ problem: "timed out" });
                        controller.abort();
                    }, timeoutMs);
                }),
            ]);
        } finally {
            clearTimeout(timer);

            if (stop !== undefined) {
                controller.signal.removeEventListener("abort", stop);
            }

            controller.abort();
            this.#controllers.delete(controller);
        }
    }

    close(): void {
        this.#closed = true;

        for (const controller of this.#controllers) {
            controller.abort();
        }
    }
}
