/**
 * The team's provider accounts (PP-69, wiki: pi-phone-team-providers): a provider's sign-in or key, set up once for the
 * team, whose models people's roles let them use. They live only here, in the gateway's own model runtime and its own
 * auth file (`<data>/team-providers/auth.json`); people's pi-phones never get them, and call their models through the
 * gateway (S2). Each is a provider of its own, `<provider>~team-<slug>`, made as a pi-phone makes an extra account
 * (`accounts.ts`): the provider's own code, sign-in and renewal included, runs as it would on the phone.
 *
 * Signing one in is a person's, from their pi-phone's Providers sheet: the flow runs here, and its steps (a link, a code
 * to paste, a device code) wait here for that pi-phone to fetch them (`wait`) and send the answers back (`answer`).
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Api, AssistantMessageEventStream, AuthPrompt, Context, Model, Provider, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createModelRuntime } from "../server/pi-only-providers.ts";
import { ACCOUNT_PROVIDERS, accountProvider, baseProvider, isTeamAccount, TEAM_SEPARATOR } from "../server/accounts.ts";
import { AGY_NAME, AGY_PROVIDER, type AgyOptions, type AgyRuntime, antigravity } from "../server/antigravity.ts";
import { patchClaudeCodePayload } from "../server/cc-patch.ts";
import { DEFAULT_SETTINGS, raiseClaudeCodeVersion } from "../server/phone-settings.ts";
import { type AccountUsage, UsageLimits } from "../server/usage-limits.ts";
import { HttpError } from "../server/errors.ts";
import { recording } from "../server/limit-gate.ts";
import type { ResponseFacts } from "../server/limits.ts";

export type TeamAccount = {
    /** `<provider>~team-<slug>`. */
    id: string;
    /** The provider it is an account of. */
    provider: string;
    name: string;
    createdAt: number;
    createdBy: string;
};

/** What a sign-in says next, as a pi-phone's Providers sheet shows a sign-in's steps (`providers.ts`). */
export type FlowStep =
    | { step: "event"; event: unknown }
    | { step: "prompt"; promptId: string; prompt: Omit<AuthPrompt, "signal"> }
    | { step: "prompt-closed"; promptId: string }
    | { step: "done"; ok: boolean; loginType: "oauth" | "api_key"; error?: string; details?: string };

type Flow = {
    id: string;
    account: string;
    userId: string;
    steps: FlowStep[];
    waiters: Set<() => void>;
    prompts: Map<string, { resolve: (value: string) => void; reject: (error: Error) => void; requiresKey: boolean }>;
    abort: AbortController;
    done: boolean;
};

/** Where the team accounts are kept: the gateway's store, as plain rows (no secrets). */
export interface TeamAccountRows {
    teamAccounts(): TeamAccount[];
    saveTeamAccount(account: TeamAccount): void;
    deleteTeamAccount(id: string): void;
    /** A stable id for this server, for sign-ins that identify the installation (ChatGPT). */
    deviceId(): string;
}

const MAX_NAME = 40;
/** The options a pi-phone's request may carry: how the model answers, never where to or with what credential. */
const RELAYED = ["temperature", "samplingParams", "maxTokens", "cacheRetention", "sessionId", "metadata", "toolChoice", "reasoning", "thinkingBudgets"] as const;
/** How long a finished sign-in's steps wait to be fetched. */
const FLOW_KEPT_MS = 10 * 60_000;

// A team account's id, `<provider>~team-<slug>`: in `accounts.ts`, as each pi-phone tells team accounts apart by it too.
export { isTeamAccount, TEAM_SEPARATOR } from "../server/accounts.ts";

function checkName(name: unknown): string {
    const label = typeof name === "string" ? name.trim() : "";

    if (label === "" || label.length > MAX_NAME) {
        throw new HttpError(400, `A name is 1 to ${MAX_NAME} characters.`);
    }

    return label;
}

export class TeamAccounts {
    readonly #rows: TeamAccountRows;
    readonly #dir: string;
    readonly #now: () => number;
    #runtime: ModelRuntime | undefined;
    /** Whether `open` made the runtime (else a caller gave it, and retires it). */
    #own = false;
    readonly #flows = new Map<string, Flow>();
    /** Each team account's provider instance, made once. */
    readonly #instances = new Map<string, Provider>();
    /** Google Antigravity's runtime, made at its first team account; tests answer for Google with `agyOptions.send`. */
    #agy: AgyRuntime | undefined;
    readonly #agyOptions: Partial<AgyOptions>;

    /** The team subscriptions' plan limits (PP-74), asked with their sign-ins here; kept a minute. */
    readonly #usage: UsageLimits;
    /** Claude Code's version for the billing patch and the usage endpoint: the last caller's setting (`phone.json`). */
    #claudeVersion = DEFAULT_SETTINGS.claudeCodeBilling.version;

    constructor(rows: TeamAccountRows, dataDir: string, now: () => number = Date.now, usageFetch?: typeof fetch, agyOptions: Partial<AgyOptions> = {}) {
        this.#rows = rows;
        this.#dir = join(dataDir, "team-providers");
        this.#now = now;
        this.#agyOptions = agyOptions;
        this.#usage = new UsageLimits({
            // Antigravity's quota is what its background reads keep (never a call of its own).
            antigravity: (provider) => this.#antigravity().background.usage(provider),
            models: () => this.runtime,
            claudeVersion: () => this.#claudeVersion,
            publish: () => undefined,
            authPath: join(this.#dir, "auth.json"),
            now,
            ...(usageFetch === undefined ? {} : { fetch: usageFetch }),
        });
    }

    /** The plan limits of these team accounts that have them (a subscription of Claude, Codex or Copilot). */
    async usage(ids: readonly string[], fresh: boolean): Promise<AccountUsage[]> {
        const found = await Promise.all(ids.map((id) => this.#usage.get(id, fresh)));

        return found.filter((each): each is AccountUsage => each !== undefined);
    }

    /** An answer on `id` ended: its figures are asked again, at most once a minute. */
    answered(id: string): void {
        this.#usage.afterRun(id);
    }

    /** The gateway's own model runtime, with the team's sign-ins only; each team account registered on it. */
    async open(runtime?: ModelRuntime): Promise<void> {
        mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
        this.#own = runtime === undefined;
        this.#runtime =
            runtime ??
            // Without the sign-ins Pi's own clients hold for Pi alone (`pi-only-providers.ts`, PP-645).
            (await createModelRuntime({
                authPath: join(this.#dir, "auth.json"),
                modelsPath: null,
                modelsStorePath: join(this.#dir, "models-store.json"),
            }));

        for (const account of this.#rows.teamAccounts()) {
            this.#register(account);
        }

        await this.#runtime.getAvailable().catch(() => []);
        // Google Antigravity's models come from its own list: restored from the store, then asked again, as a pi-phone does.
        const agy = this.#rows.teamAccounts().filter((account) => account.provider === AGY_PROVIDER).map((account) => account.id);

        if (agy.length > 0) {
            void this.#runtime.refresh({ providers: agy, allowNetwork: true }).catch((error: unknown) => this.#agyLog(`models not loaded: ${error instanceof Error ? error.message : String(error)}`));
        }
    }

    /**
     * Google Antigravity on the team server (`antigravity.ts`): made at its first team account, with this runtime's
     * sign-ins; each team account an instance of its own (its catalog, background reads, quota and telemetry).
     */
    #antigravity(): AgyRuntime {
        this.#agy ??= antigravity({
            auth: async (provider) => (await this.runtime.getAuth(provider))?.auth.apiKey,
            log: (line) => this.#agyLog(line),
            ...this.#agyOptions,
        });

        return this.#agy;
    }

    #agyLog(line: string): void {
        console.error(`team accounts: ${AGY_PROVIDER}: ${line}`);
    }

    /** No more Antigravity reads or telemetry: the gateway closes. */
    close(): void {
        this.#agy?.close();
    }

    /**
     * The gateway stops: as `close`, and its own runtime retires (Pi 1.11's `dispose`, PP-684): it starts no OAuth refresh
     * of the team's sign-ins, and one it started is saved before the process ends, so a rotated token is not lost.
     */
    async retire(): Promise<void> {
        this.close();

        if (this.#own) {
            await this.#runtime?.dispose();
        }
    }

    get runtime(): ModelRuntime {
        if (this.#runtime === undefined) {
            throw new Error("Team accounts are not open yet.");
        }

        return this.#runtime;
    }

    /**
     * The provider a team account is made from: a new instance for the subscription ones (Google Antigravity's for the
     * account `id`), else the runtime's own.
     */
    #base(provider: string, id = `${provider}${TEAM_SEPARATOR}check`): Provider {
        if (isTeamAccount(provider) || provider.includes("~")) {
            throw new HttpError(400, `No provider ${provider} here.`);
        }

        const make = ACCOUNT_PROVIDERS[provider];
        const base =
            provider === AGY_PROVIDER ? this.#antigravity().accountProvider(id) : make === undefined ? this.runtime.getProvider(provider) : make();

        if (base === undefined) {
            throw new HttpError(400, `No provider ${provider} here.`);
        }

        return base;
    }

    #register(account: TeamAccount): void {
        // One instance per account: a rename keeps what it holds (Antigravity's model list).
        const base = this.#instances.get(account.id) ?? this.#base(account.provider, account.id);

        this.#instances.set(account.id, base);
        // The name a model menu shows after the provider's: "Team Work" (`<provider> · Team Work account`).
        this.runtime.registerNativeProvider(accountProvider(base, account.id, `Team ${account.name}`));
    }

    get(id: string): TeamAccount | undefined {
        return this.#rows.teamAccounts().find((account) => account.id === id);
    }

    /** Every team account, with what its sign-in can do and whether it is signed in. */
    list() {
        const rows = this.#rows.teamAccounts();

        // None made yet: nothing to ask the runtime about.
        if (rows.length === 0) {
            return [];
        }

        const runtime = this.runtime;

        return rows.map((account) => {
            const provider = runtime.getProvider(account.id);
            const auth = (provider as { auth?: { apiKey?: unknown; oauth?: { name?: string; loginLabel?: string } } } | undefined)?.auth;
            const status = runtime.getProviderAuthStatus(account.id);

            return {
                ...account,
                providerName: runtime.getProvider(account.provider)?.name ?? (account.provider === AGY_PROVIDER ? AGY_NAME : account.provider),
                configured: status.configured,
                oauth: runtime.isUsingOAuth(account.id),
                // What it can be signed in with: the provider's own subscription sign-in, an API key, or both.
                signIn: {
                    oauth: auth?.oauth === undefined ? null : (auth.oauth.loginLabel ?? auth.oauth.name ?? "Subscription"),
                    apiKey: auth?.apiKey !== undefined,
                },
                models: runtime.getModels(account.id).length,
            };
        });
    }

    /** A new team account of `provider`, named `name`: registered at once, then signed in from a Providers sheet. */
    add(provider: unknown, name: unknown, by: string): TeamAccount {
        if (typeof provider !== "string" || provider === "") {
            throw new HttpError(400, "Say which provider.");
        }

        const label = checkName(name);

        this.#base(provider);
        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "account";
        let id = `${provider}${TEAM_SEPARATOR}${slug}`;

        for (let n = 2; this.get(id) !== undefined || this.runtime.getProvider(id) !== undefined; n++) {
            id = `${provider}${TEAM_SEPARATOR}${slug}-${n}`;
        }

        const account: TeamAccount = { id, provider, name: label, createdAt: this.#now(), createdBy: by };

        this.#register(account);
        this.#rows.saveTeamAccount(account);

        return account;
    }

    rename(id: string, name: unknown): TeamAccount {
        const account = this.#need(id);
        const renamed = { ...account, name: checkName(name) };

        this.#rows.saveTeamAccount(renamed);
        this.#register(renamed);

        return renamed;
    }

    /** Signed out and gone: its sign-in deleted, and its provider with it. */
    async remove(id: string): Promise<void> {
        this.#need(id);
        await this.runtime.logout(id).catch(() => undefined);
        this.runtime.unregisterProvider(id);
        this.#instances.delete(id);
        this.#agy?.background.stop(id);
        this.#rows.deleteTeamAccount(id);
    }

    async logout(id: string): Promise<void> {
        this.#need(id);
        await this.runtime.logout(id);
    }

    #need(id: string): TeamAccount {
        const account = this.get(id);

        if (account === undefined) {
            throw new HttpError(404, "No such team account.");
        }

        return account;
    }

    // ─── Its models, used through the gateway (S2) ───

    /** A team account's models, as its people's pi-phones list them. */
    models(id: string): readonly Model<Api>[] {
        this.#need(id);

        return this.runtime.getModels(id);
    }

    /**
     * One answer of a team account's model, with its sign-in: the gateway's own copy of the model, and only the options a
     * pi-phone may set (`RELAYED`), so what it sends cannot change where the request goes or what it carries.
     */
    /**
     * One answer of a team account's model. `billing` is the caller's Claude Code billing setting: a Claude subscription's
     * requests get the patch here, where they are made (the caller's own `onPayload` can't come along). A pi-phone from
     * before Pi 1.5.2 sends 2.1.280, which Anthropic refuses newer models to: it is raised as the phone's own setting is.
     * A patched request is sent whole, as `installClaudeCodeBilling` sends it: a thread's continuation would leave out
     * the billing header.
     */
    stream(
        id: string,
        modelId: string,
        context: Context,
        given: Record<string, unknown>,
        signal: AbortSignal,
        billing?: { enabled: boolean; version: string },
        onFacts?: (facts: ResponseFacts) => void,
    ): AssistantMessageEventStream {
        this.#need(id);
        const model = this.runtime.getModel(id, modelId);

        if (model === undefined) {
            throw new HttpError(404, `The team account has no model ${modelId}.`);
        }

        const options: SimpleStreamOptions = { signal };

        for (const key of RELAYED) {
            if (given[key] !== undefined) {
                (options as Record<string, unknown>)[key] = given[key];
            }
        }

        if (billing?.enabled === true && /^\d+\.\d+\.\d+$/.test(billing.version)) {
            const version = raiseClaudeCodeVersion(billing.version);

            this.#claudeVersion = version;
            options.disableContinuation = true;
            options.onPayload = (payload, requestModel) => patchClaudeCodePayload(payload, baseProvider(requestModel.provider), { version });
        }

        // The provider's response (its status and limit headers) is seen here, so a refusal can go on to the pi-phone that
        // asked: its limit gate decides whether to wait (PP-135). The gateway itself never waits.
        return this.runtime.streamSimple(model, context, onFacts === undefined ? options : recording(model.api, options, onFacts));
    }

    // ─── Signing in, from a person's Providers sheet ───

    /** Start a sign-in of a team account, for `userId`: its steps wait in `wait`. */
    startLogin(id: string, userId: string, type: "oauth" | "api_key"): string {
        this.#need(id);

        // A sign-in of this account left waiting (its page closed before the code came) would hold this one back: it ends.
        for (const other of this.#flows.values()) {
            if (other.account === id && !other.done) {
                this.#stop(other);
            }
        }

        const flow: Flow = { id: randomUUID(), account: id, userId, steps: [], waiters: new Set(), prompts: new Map(), abort: new AbortController(), done: false };
        const push = (step: FlowStep) => {
            flow.steps.push(step);

            for (const wake of flow.waiters) {
                wake();
            }

            flow.waiters.clear();
        };
        let lastPromptType: AuthPrompt["type"] | undefined;

        this.#flows.set(flow.id, flow);

        const interaction = {
            signal: flow.abort.signal,
            prompt: (prompt: AuthPrompt) =>
                new Promise<string>((resolve, reject) => {
                    const promptId = randomUUID();
                    const { signal, ...shown } = prompt;

                    lastPromptType = prompt.type;
                    flow.prompts.set(promptId, { resolve, reject, requiresKey: type === "api_key" && prompt.type === "secret" });
                    signal?.addEventListener("abort", () => {
                        flow.prompts.delete(promptId);
                        push({ step: "prompt-closed", promptId });
                        reject(new Error("cancelled"));
                    });
                    push({ step: "prompt", promptId, prompt: shown as Omit<AuthPrompt, "signal"> });
                }),
            notify: (event: unknown) => push({ step: "event", event }),
        };

        void this.runtime
            .login(id, type, interaction as never, { getDeviceId: () => this.#rows.deviceId() })
            .then(
                async () => {
                    // Google Antigravity's models come from its own list: asked now, as a pi-phone asks at a sign-in.
                    if (baseProvider(id) === AGY_PROVIDER) {
                        const refreshed = await this.runtime.refresh({ providers: [id], allowNetwork: true, force: true });
                        const failed = refreshed.errors.get(id);

                        if (failed !== undefined) {
                            this.#agyLog(`${id}: models not loaded after signing in: ${failed.message}`);
                        }
                    }

                    await this.runtime.getAvailable(id).catch(() => []);
                    push({ step: "done", ok: true, loginType: type });
                },
                (error: unknown) =>
                    push({
                        step: "done",
                        ok: false,
                        loginType: type,
                        // A provider's own words for the person (an `HttpError`: a Google Cloud project to set up) as they are.
                        error:
                            error instanceof HttpError
                                ? error.message
                                : type === "oauth" && lastPromptType === "manual_code"
                                  ? "That code was not accepted."
                                  : "Sign-in did not finish. Try again.",
                        ...(error instanceof HttpError ? {} : { details: error instanceof Error ? error.message : String(error) }),
                    }),
            )
            .finally(() => {
                flow.done = true;
                setTimeout(() => this.#flows.delete(flow.id), FLOW_KEPT_MS).unref();
            });

        return flow.id;
    }

    /** The steps of a sign-in after the first `after`, as soon as there are any (or none after `waitMs`). */
    async wait(flowId: string, userId: string, after: number, waitMs = 25_000): Promise<{ steps: FlowStep[]; done: boolean }> {
        const flow = this.#flow(flowId, userId);

        if (flow.steps.length <= after && !flow.done) {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, waitMs);

                flow.waiters.add(() => {
                    clearTimeout(timer);
                    resolve();
                });
            });
        }

        return { steps: flow.steps.slice(after), done: flow.done && flow.steps.length > 0 && flow.steps.at(-1)!.step === "done" };
    }

    answer(flowId: string, userId: string, promptId: string, value: string | undefined): void {
        const flow = this.#flow(flowId, userId);
        const prompt = flow.prompts.get(promptId);

        if (prompt === undefined) {
            throw new HttpError(404, "No such prompt");
        }

        if (prompt.requiresKey && value !== undefined && value.trim() === "") {
            throw new HttpError(400, "Enter an API key.");
        }

        flow.prompts.delete(promptId);

        if (value === undefined) {
            prompt.reject(new Error("cancelled"));
            flow.abort.abort();
        } else {
            prompt.resolve(value);
        }
    }

    cancel(flowId: string, userId: string): void {
        const flow = this.#flows.get(flowId);

        if (flow !== undefined && flow.userId === userId) {
            this.#stop(flow);
        }
    }

    /** End a sign-in: its runtime call is aborted, and a question it waits on is answered with "cancelled". */
    #stop(flow: Flow): void {
        flow.abort.abort();

        for (const [promptId, waiting] of flow.prompts) {
            flow.prompts.delete(promptId);
            waiting.reject(new Error("cancelled"));
        }
    }

    #flow(flowId: string, userId: string): Flow {
        const flow = this.#flows.get(flowId);

        if (flow === undefined || flow.userId !== userId) {
            throw new HttpError(404, "No such sign-in");
        }

        return flow;
    }
}
