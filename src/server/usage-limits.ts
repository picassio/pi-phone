/**
 * Plan limits of the subscription accounts (owner's decisions of 2026-10-19, wiki: provider-accounts-and-usage): how much
 * of each window an account has used, and when the window resets, as the providers' own apps show it. Claude and Codex
 * have a 5-hour and a weekly window; Copilot has its monthly premium requests; Google Antigravity a 5-hour and a weekly
 * window per group of models, read as agy reads them in the background (`agy-wire.ts`, PP-558); xAI's sign-in (SuperGrok,
 * The X Subscription) its plan's weekly included usage, as the Grok Build CLI reads it (PP-660). Each is asked with the account's own
 * sign-in (renewed by Pi's runtime when needed, so a renewed token is kept), through endpoints the providers' apps use and
 * do not document: an answer of another shape is "usage unavailable", with why, never a guess.
 *
 * Asked when the Providers sheet or the model menu opens (`fresh`), and after a run on the account, and kept a minute;
 * every tab gets the new figures (`usage` events).
 *
 * The last figures are kept across restarts too (from pi-pocket 10c60bcc, PP-562): `provider-usage.json` in the data
 * folder holds each account's windows (numbers, labels and reset times; no sign-in), so the top bar's meter has them at
 * once after a restart. A saved account more than 7 days old, or whose every window has reset since, is left out when
 * read; a sign-in or sign-out forgets the account's (the figures were another account's).
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { readStoredCredential } from "@earendil-works/pi-coding-agent";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { baseProvider } from "./accounts.ts";
import { describe } from "./errors.ts";

export type UsageWindow = {
    /** "5-hour", "Weekly", "Weekly Opus", "Premium requests". */
    label: string;
    /** The group of models it counts, in the provider's words ("Gemini Models"), when its windows are per group. */
    group?: string;
    /**
     * The one model it counts, when the provider's windows are per model (a Gemini Enterprise license's): the model's id
     * with its effort (`gemini-4-carbon-high`); a model of a family (`gemini-4-carbon`) has those of its efforts.
     */
    model?: string;
    /** 0–100. */
    usedPercent: number;
    /** When it resets, in ms; undefined when the provider does not say. */
    resetsAt?: number;
    /** More, in words: "240 of 300 left". */
    detail?: string;
};

/**
 * The windows that count a model: all of them, except a per-model window of another model (a Gemini Enterprise
 * license's), as `web/usage.js` picks them too. A family's model (`gemini-4-carbon`) has its efforts' windows.
 */
export function windowsOf(windows: readonly UsageWindow[], modelId: string): UsageWindow[] {
    return windows.filter((window) => window.model === undefined || window.model === modelId || window.model.startsWith(`${modelId}-`));
}

export type AccountUsage =
    | { provider: string; at: number; windows: UsageWindow[]; plan?: string }
    | { provider: string; at: number; error: string };

/** The providers with plan limits: their accounts' too (`anthropic~work`). */
const LIMITED = new Set(["anthropic", "openai-codex", "github-copilot", "google-antigravity", "xai"]);

/**
 * The Grok Build CLI's proxy, where it reads the plan's usage for its `/usage` (`xai-org/grok-build`; not a docs.x.ai
 * contract): `GET /v1/user` names the account, `GET /v1/billing?format=credits` gives its included usage, both with the
 * xAI sign-in's own token and the CLI's token header. pi-phone's xAI sign-in is the same device-code OAuth with the
 * `grok-cli:access` scope (pi-ai `auth/oauth/xai.js`).
 */
const XAI_PROXY = "https://cli-chat-proxy.grok.com/v1";
const KEEP_MS = 60_000;
const TIMEOUT_MS = 10_000;

class UnexpectedAnswer extends Error {}

const percent = (value: unknown): number => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new UnexpectedAnswer("a usage figure that is not a number");
    }

    return Math.max(0, Math.min(100, value));
};

const isoTime = (value: unknown): number | undefined => {
    if (typeof value !== "string") {
        return undefined;
    }

    const at = Date.parse(value);

    return Number.isNaN(at) ? undefined : at;
};

const object = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/**
 * Claude's `GET /api/oauth/usage`: `five_hour` and `seven_day`, each `{ utilization, resets_at }`, and per-model weekly
 * windows (`seven_day_opus`, `seven_day_sonnet`) that are null where the plan has none.
 */
export function parseClaudeUsage(json: unknown): UsageWindow[] {
    const body = object(json);
    const windows: UsageWindow[] = [];
    const names: [string, string][] = [
        ["five_hour", "5-hour"],
        ["seven_day", "Weekly"],
        ["seven_day_opus", "Weekly Opus"],
        ["seven_day_sonnet", "Weekly Sonnet"],
    ];

    for (const [key, label] of names) {
        const window = object(body?.[key]);

        if (window === undefined) {
            continue;
        }

        const resetsAt = isoTime(window.resets_at);

        windows.push({ label, usedPercent: percent(window.utilization), ...(resetsAt === undefined ? {} : { resetsAt }) });
    }

    if (!windows.some((window) => window.label === "5-hour" || window.label === "Weekly")) {
        throw new UnexpectedAnswer("no 5-hour or weekly window in Claude's answer");
    }

    return windows;
}

/** A window's length in words: 18000 s is "5-hour", 604800 s "Weekly". */
function windowName(seconds: unknown): string {
    if (seconds === 18_000) {
        return "5-hour";
    }

    if (seconds === 604_800) {
        return "Weekly";
    }

    return typeof seconds === "number" && seconds > 0 ? `${Math.round(seconds / 3600)}-hour` : "Window";
}

/** Codex's `GET /backend-api/wham/usage`: `rate_limit.primary_window` and `secondary_window`, and the plan. */
export function parseCodexUsage(json: unknown): { windows: UsageWindow[]; plan?: string } {
    const body = object(json);
    const limits = object(body?.rate_limit);
    const windows: UsageWindow[] = [];

    for (const key of ["primary_window", "secondary_window"]) {
        const window = object(limits?.[key]);

        if (window === undefined) {
            continue;
        }

        windows.push({
            label: windowName(window.limit_window_seconds),
            usedPercent: percent(window.used_percent),
            ...(typeof window.reset_at === "number" ? { resetsAt: window.reset_at * 1000 } : {}),
        });
    }

    if (windows.length === 0) {
        throw new UnexpectedAnswer("no rate limit windows in Codex's answer");
    }

    return { windows, ...(typeof body?.plan_type === "string" ? { plan: body.plan_type } : {}) };
}

/** Copilot's `GET /copilot_internal/user`: the month's premium requests, and the plan. */
export function parseCopilotUsage(json: unknown): { windows: UsageWindow[]; plan?: string } {
    const body = object(json);
    const premium = object(object(body?.quota_snapshots)?.premium_interactions);
    const plan = typeof body?.copilot_plan === "string" ? { plan: body.copilot_plan } : {};

    if (premium === undefined) {
        throw new UnexpectedAnswer("no premium requests in Copilot's answer");
    }

    if (premium.unlimited === true) {
        return { windows: [{ label: "Premium requests", usedPercent: 0, detail: "unlimited" }], ...plan };
    }

    const resetsAt = isoTime(body?.quota_reset_date);

    return {
        windows: [
            {
                label: "Premium requests",
                usedPercent: 100 - percent(premium.percent_remaining),
                ...(resetsAt === undefined ? {} : { resetsAt }),
                ...(typeof premium.remaining === "number" && typeof premium.entitlement === "number"
                    ? { detail: `${Math.floor(premium.remaining)} of ${premium.entitlement} left` }
                    : {}),
            },
        ],
        ...plan,
    };
}

/** A money figure of xAI's billing answer (`{ val }` in cents, a proto3 int64: a number or a string), in dollars. */
function xaiDollars(value: unknown): number | undefined {
    const cents = object(value)?.val;
    const number = typeof cents === "string" && /^-?\d+$/.test(cents) ? Number(cents) : cents;

    return typeof number === "number" && Number.isFinite(number) ? number / 100 : undefined;
}

/** A moment of xAI's answer: an ISO date, or seconds (or milliseconds) since 1970. */
const xaiTime = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? (value < 1e11 ? value * 1000 : value) : isoTime(value);

/** A name of xAI's in words: `GrokBuild` is "Grok Build", `Api` "API", `XPremiumPlus` "X Premium Plus". */
export function xaiName(raw: string): string {
    if (/^api$/i.test(raw)) {
        return "API";
    }

    return raw
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .replace(/[\s_]+/g, " ")
        .trim()
        .slice(0, 80);
}

/**
 * xAI's `GET /v1/billing?format=credits` (a proto3 `GetGrokCreditsConfig` as JSON, under `config`): the plan's included
 * usage of its period, `creditUsagePercent` of `currentPeriod` (weekly on The X Subscription, monthly on legacy plans),
 * with each product's share of it (`productUsage`), and money beyond it (on-demand, prepaid credit). Proto3 leaves a zero
 * out: a period under way with no share is 0 used. Legacy plans give `used` of `monthlyLimit` instead. `now`: to tell a
 * period under way.
 */
export function parseXaiUsage(json: unknown, now: number): { windows: UsageWindow[]; plan?: string } {
    const body = object(json);
    const config = object(body?.config) ?? body;

    if (config === undefined) {
        throw new UnexpectedAnswer("no billing in xAI's answer");
    }

    const period = object(config.currentPeriod);
    const type = typeof period?.type === "string" ? period.type : "";
    const start = xaiTime(period?.start) ?? xaiTime(config.billingPeriodStart);
    const resetsAt = xaiTime(period?.end) ?? xaiTime(config.billingPeriodEnd);
    const legacyUsed = xaiDollars(config.used);
    const legacyLimit = xaiDollars(config.monthlyLimit);
    let usedPercent: number;

    if (config.creditUsagePercent !== undefined && config.creditUsagePercent !== null) {
        usedPercent = percent(config.creditUsagePercent);
    } else if (legacyUsed !== undefined && legacyLimit !== undefined && legacyLimit > 0) {
        usedPercent = percent((legacyUsed / legacyLimit) * 100);
    } else if (period !== undefined && resetsAt !== undefined && resetsAt > now && (start === undefined || start <= now)) {
        usedPercent = 0;
    } else {
        throw new UnexpectedAnswer("no included usage in xAI's answer");
    }

    const days = start !== undefined && resetsAt !== undefined ? (resetsAt - start) / 86_400_000 : undefined;
    const label = /WEEKLY$/i.test(type) || (days !== undefined && Math.abs(days - 7) < 0.1)
        ? "Weekly"
        : /MONTHLY$/i.test(type) || (type === "" && legacyLimit !== undefined) || (days !== undefined && days >= 28 && days <= 31.1)
          ? "Monthly"
          : "Window";
    const details: string[] = [];
    const products = Array.isArray(config.productUsage) ? config.productUsage.slice(0, 20) : [];

    for (const each of products.map(object)) {
        if (typeof each?.product === "string" && each.product !== "" && typeof each.usagePercent === "number" && Number.isFinite(each.usagePercent)) {
            details.push(`${xaiName(each.product)} ${String(Math.round(percent(each.usagePercent)))}%`);
        }
    }

    const onDemandCap = xaiDollars(config.onDemandCap);
    const onDemandUsed = xaiDollars(config.onDemandUsed) ?? 0;
    const prepaid = xaiDollars(config.prepaidBalance);

    if (onDemandCap !== undefined && onDemandCap > 0) {
        details.push(`$${onDemandUsed.toFixed(2)} of $${onDemandCap.toFixed(2)} on-demand`);
    }

    if (prepaid !== undefined && prepaid > 0) {
        details.push(`$${prepaid.toFixed(2)} credit`);
    }

    const tier = typeof body?.subscriptionTier === "string" && body.subscriptionTier.trim() !== "" ? xaiName(body.subscriptionTier.trim()) : undefined;

    return {
        windows: [{ label, usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }), ...(details.length === 0 ? {} : { detail: details.join(" · ") }) }],
        ...(tier === undefined ? {} : { plan: tier }),
    };
}

/** The account id a ChatGPT token is for (its claim `https://api.openai.com/auth`), as Codex's own requests send it. */
function chatgptAccount(token: string): string | undefined {
    try {
        const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
        const id = object(claims["https://api.openai.com/auth"])?.chatgpt_account_id;

        return typeof id === "string" && id !== "" ? id : undefined;
    } catch {
        return undefined;
    }
}

export type UsageLimitsOptions = {
    models: () => ModelRuntime;
    /** Claude Code's version for the user agent its endpoint wants (the billing patch's, phone settings). */
    claudeVersion: () => string;
    /** Every tab hears of new figures. */
    publish: (usage: AccountUsage) => void;
    /** The auth file the sign-ins are in, when not Pi's own (the team server's team accounts, PP-74). */
    authPath?: string;
    /** Google Antigravity's quota, as agy's background reads last said it (`AgyBackground.usage`). */
    antigravity?: (provider: string) => Promise<{ windows: UsageWindow[]; plan?: string }>;
    fetch?: typeof fetch;
    now?: () => number;
    /** Where the last figures are kept across restarts (`provider-usage.json` in the data folder); none: memory only. */
    file?: string;
    log?: (line: string) => void;
};

/** Saved figures older than this are left out when read. */
const MAX_SAVED_AGE_MS = 7 * 86_400_000;

/** A saved window as it was written, or undefined when it is not one (a damaged or older file). */
function savedWindow(raw: unknown): UsageWindow | undefined {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return undefined;
    }

    const each = raw as Record<string, unknown>;
    const text = (value: unknown, max: number) => (typeof value === "string" && value !== "" && value.length <= max ? value : undefined);
    const label = text(each.label, 120);
    const used = each.usedPercent;

    if (label === undefined || typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) {
        return undefined;
    }

    const group = text(each.group, 120);
    const model = text(each.model, 120);
    const detail = text(each.detail, 200);
    const resetsAt = typeof each.resetsAt === "number" && Number.isFinite(each.resetsAt) && each.resetsAt > 0 ? each.resetsAt : undefined;

    return {
        label,
        ...(group === undefined ? {} : { group }),
        ...(model === undefined ? {} : { model }),
        usedPercent: used,
        ...(resetsAt === undefined ? {} : { resetsAt }),
        ...(detail === undefined ? {} : { detail }),
    };
}

export class UsageLimits {
    readonly #options: UsageLimitsOptions;
    readonly #fetch: typeof fetch;
    readonly #now: () => number;
    readonly #kept = new Map<string, AccountUsage>();
    readonly #asking = new Map<string, Promise<AccountUsage | undefined>>();
    /** Each xAI account's id at Grok's proxy (`/v1/user`), asked once a run: its billing is asked with it. Never shown. */
    readonly #xaiUsers = new Map<string, { id: string; tier?: string }>();

    constructor(options: UsageLimitsOptions) {
        this.#options = options;
        this.#fetch = options.fetch ?? fetch;
        this.#now = options.now ?? Date.now;
        this.#load();
    }

    /** A sign-in or sign-out of `provider`: its figures were another account's. */
    forget(provider: string): void {
        this.#xaiUsers.delete(provider);

        if (this.#kept.delete(provider)) {
            this.#save();
        }
    }

    /** The figures with windows, written whole to a new file that then takes the old one's place. */
    #save(): void {
        const file = this.#options.file;

        if (file === undefined) {
            return;
        }

        const accounts: Record<string, { at: number; windows: UsageWindow[]; plan?: string }> = {};

        for (const [provider, usage] of this.#kept) {
            if (!("error" in usage)) {
                accounts[provider] = { at: usage.at, windows: usage.windows, ...(usage.plan === undefined ? {} : { plan: usage.plan }) };
            }
        }

        try {
            writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, accounts }), { mode: 0o600 });
            renameSync(`${file}.tmp`, file);
        } catch (error) {
            this.#options.log?.(`Plan limits not saved: ${describe(error)}`);
        }
    }

    /** The figures saved before a restart: a missing or damaged file, an account too old or reset since, count for nothing. */
    #load(): void {
        const file = this.#options.file;

        if (file === undefined) {
            return;
        }

        let saved: { version?: unknown; accounts?: unknown };

        try {
            saved = JSON.parse(readFileSync(file, "utf8")) as typeof saved;
        } catch {
            return;
        }

        if (saved.version !== 1 || typeof saved.accounts !== "object" || saved.accounts === null || Array.isArray(saved.accounts)) {
            return;
        }

        const now = this.#now();

        for (const [provider, raw] of Object.entries(saved.accounts as Record<string, unknown>).slice(0, 100)) {
            if (provider === "" || provider.length > 100 || typeof raw !== "object" || raw === null) {
                continue;
            }

            const { at, windows, plan } = raw as { at?: unknown; windows?: unknown; plan?: unknown };

            if (typeof at !== "number" || !Number.isFinite(at) || at > now + 60_000 || at < now - MAX_SAVED_AGE_MS || !Array.isArray(windows)) {
                continue;
            }

            const kept = windows.slice(0, 40).map(savedWindow).filter((each): each is UsageWindow => each !== undefined);

            // Every window has reset since: the figures say nothing true any more.
            if (kept.length === 0 || kept.every((each) => each.resetsAt !== undefined && each.resetsAt <= now)) {
                continue;
            }

            this.#kept.set(provider, { provider, at, windows: kept, ...(typeof plan === "string" && plan.length <= 120 ? { plan } : {}) });
        }
    }

    /** The figures known now, without asking anyone. */
    known(): AccountUsage[] {
        return [...this.#kept.values()];
    }

    /**
     * Whether a provider's account has plan limits to show: a subscription (OAuth) sign-in of Claude, Codex, Copilot,
     * Google Antigravity, or xAI (an xAI API key is billed by the token, with no plan).
     * Asked of the sign-in itself (`checkAuth`), not the runtime's status, which a new account has only once its first
     * check is done.
     */
    async limited(provider: string): Promise<boolean> {
        const models = this.#options.models();

        if (!LIMITED.has(baseProvider(provider)) || models.getProvider(provider) === undefined) {
            return false;
        }

        return (await models.checkAuth(provider).catch(() => undefined))?.type === "oauth";
    }

    /** Every signed-in subscription account's figures: kept ones under a minute old, unless `fresh`. */
    async all(fresh = false): Promise<AccountUsage[]> {
        const ids = this.#options
            .models()
            .getProviders()
            .map((provider) => provider.id)
            .filter((id) => LIMITED.has(baseProvider(id)));
        const found = await Promise.all(ids.map((id) => this.get(id, fresh)));

        return found.filter((each): each is AccountUsage => each !== undefined);
    }

    /** One account's figures; undefined for one without plan limits. */
    async get(provider: string, fresh = false): Promise<AccountUsage | undefined> {
        if (!(await this.limited(provider))) {
            return undefined;
        }

        const kept = this.#kept.get(provider);

        if (!fresh && kept !== undefined && this.#now() - kept.at < KEEP_MS) {
            return kept;
        }

        let asking = this.#asking.get(provider);

        if (asking === undefined) {
            asking = this.#ask(provider).finally(() => this.#asking.delete(provider));
            this.#asking.set(provider, asking);
        }

        return asking;
    }

    /** A run on `provider` ended: its figures changed, so it is asked again (at most once a minute) and every tab told. */
    afterRun(provider: string): void {
        const kept = this.#kept.get(provider);

        if (!LIMITED.has(baseProvider(provider)) || (kept !== undefined && this.#now() - kept.at < KEEP_MS)) {
            return;
        }

        void this.get(provider, true);
    }

    async #ask(provider: string): Promise<AccountUsage> {
        let usage: AccountUsage;

        try {
            usage = { provider, at: this.#now(), ...(await this.#request(provider)) };
        } catch (error) {
            usage = {
                provider,
                at: this.#now(),
                error: error instanceof UnexpectedAnswer ? `usage unavailable: ${error.message}` : `usage unavailable: ${describe(error)}`,
            };
        }

        this.#kept.set(provider, usage);
        this.#save();
        this.#options.publish(usage);

        return usage;
    }

    async #request(provider: string): Promise<{ windows: UsageWindow[]; plan?: string }> {
        const base = baseProvider(provider);
        const call = async (url: string, headers: Record<string, string>) => {
            const response = await this.#fetch(url, { headers: { accept: "application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });

            if (!response.ok) {
                throw new Error(`${new URL(url).host} answered ${response.status}`);
            }

            return (await response.json()) as unknown;
        };

        if (base === "github-copilot") {
            // Its usage is the GitHub account's: asked with the GitHub token the sign-in keeps, not the short Copilot one.
            const credential = readStoredCredential(provider, this.#options.authPath);
            const github = credential?.type === "oauth" ? credential.refresh : undefined;

            if (typeof github !== "string" || github === "") {
                throw new Error("no GitHub sign-in kept for Copilot");
            }

            return parseCopilotUsage(
                await call("https://api.github.com/copilot_internal/user", {
                    authorization: `token ${github}`,
                    "editor-version": "vscode/1.96.2",
                    "editor-plugin-version": "copilot-chat/0.26.7",
                    "user-agent": "GitHubCopilotChat/0.26.7",
                    "x-github-api-version": "2025-04-01",
                }),
            );
        }

        if (base === "google-antigravity") {
            // Never a call of its own: the quota agy's background reads keep, as agy's own screen shows it.
            if (this.#options.antigravity === undefined) {
                throw new Error("no Antigravity quota reader here");
            }

            return await this.#options.antigravity(provider);
        }

        const token = (await this.#options.models().getAuth(provider))?.auth.apiKey;

        if (token === undefined || token === "") {
            throw new Error("not signed in");
        }

        if (base === "xai") {
            return await this.#xai(provider, token);
        }

        if (base === "openai-codex") {
            const account = chatgptAccount(token);

            return parseCodexUsage(
                await call("https://chatgpt.com/backend-api/wham/usage", {
                    authorization: `Bearer ${token}`,
                    ...(account === undefined ? {} : { "chatgpt-account-id": account }),
                }),
            );
        }

        return {
            windows: parseClaudeUsage(
                await call("https://api.anthropic.com/api/oauth/usage", {
                    authorization: `Bearer ${token}`,
                    "anthropic-beta": "oauth-2025-04-20",
                    "user-agent": `claude-code/${this.#options.claudeVersion()}`,
                }),
            ),
        };
    }

    /**
     * An xAI account's included usage, as the Grok Build CLI asks it: its id at the proxy (`/v1/user`, once a run), then
     * its billing with that id. A proxy that names no id is still asked for the billing without one; a refused sign-in is
     * not.
     */
    async #xai(provider: string, token: string): Promise<{ windows: UsageWindow[]; plan?: string }> {
        const headers = { accept: "application/json", authorization: `Bearer ${token}`, "x-xai-token-auth": "xai-grok-cli" };
        const get = async (path: string, extra: Record<string, string> = {}) => {
            const response = await this.#fetch(`${XAI_PROXY}${path}`, {
                headers: { ...headers, ...extra },
                redirect: "error",
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });

            if (!response.ok) {
                throw Object.assign(new Error(`cli-chat-proxy.grok.com answered ${response.status}`), { status: response.status });
            }

            return (await response.json()) as unknown;
        };
        let user = this.#xaiUsers.get(provider);

        if (user === undefined) {
            try {
                const answer = object(await get("/user?include=subscription"));
                const tier = typeof answer?.subscriptionTier === "string" && answer.subscriptionTier.trim() !== "" ? xaiName(answer.subscriptionTier.trim()) : undefined;

                if (typeof answer?.userId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(answer.userId)) {
                    user = { id: answer.userId, ...(tier === undefined ? {} : { tier }) };
                    this.#xaiUsers.set(provider, user);
                }
            } catch (error) {
                const status = (error as { status?: unknown }).status;

                if (status === 401 || status === 403) {
                    throw error;
                }
            }
        }

        let billing: unknown;

        try {
            billing = await get("/billing?format=credits", user === undefined ? {} : { "x-userid": user.id });
        } catch (error) {
            // The id may be what it refused: asked again next time.
            this.#xaiUsers.delete(provider);

            throw error;
        }

        const usage = parseXaiUsage(billing, this.#now());

        return usage.plan === undefined && user?.tier !== undefined ? { ...usage, plan: user.tier } : usage;
    }
}
