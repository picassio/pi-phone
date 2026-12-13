// Plan limits (usage-limits.ts): each provider's answer read as its app shows it, an answer of another shape is
// "usage unavailable", figures are kept a minute, and each is asked with the account's own sign-in.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { accountProvider } from "../src/server/accounts.ts";
import * as usageLimits from "../src/server/usage-limits.ts";
import { type AccountUsage, parseClaudeUsage, parseCodexUsage, parseCopilotUsage, UsageLimits } from "../src/server/usage-limits.ts";

test("Claude's answer: the 5-hour and weekly windows, and per-model ones only where the plan has them", () => {
    assert.deepEqual(
        parseClaudeUsage({
            five_hour: { utilization: 19, resets_at: "2026-10-19T14:00:00+00:00" },
            seven_day: { utilization: 7.5, resets_at: "2026-10-23T21:00:00+00:00" },
            seven_day_oauth_apps: { utilization: 0, resets_at: null },
            seven_day_opus: null,
        }),
        [
            { label: "5-hour", usedPercent: 19, resetsAt: Date.parse("2026-10-19T14:00:00Z") },
            { label: "Weekly", usedPercent: 7.5, resetsAt: Date.parse("2026-10-23T21:00:00Z") },
        ],
    );
    assert.throws(() => parseClaudeUsage({ credits: 10 }), /no 5-hour or weekly window/);
    assert.throws(() => parseClaudeUsage({ five_hour: { utilization: "lots" } }), /not a number/);
});

test("Codex's answer: its windows named by their length, and the plan", () => {
    assert.deepEqual(
        parseCodexUsage({
            plan_type: "plus",
            rate_limit: {
                primary_window: { used_percent: 6, reset_at: 1_792_400_000, limit_window_seconds: 18_000 },
                secondary_window: { used_percent: 24, reset_at: 1_792_900_000, limit_window_seconds: 604_800 },
            },
        }),
        {
            plan: "plus",
            windows: [
                { label: "5-hour", usedPercent: 6, resetsAt: 1_792_400_000_000 },
                { label: "Weekly", usedPercent: 24, resetsAt: 1_792_900_000_000 },
            ],
        },
    );
    assert.throws(() => parseCodexUsage({ plan_type: "plus" }), /no rate limit windows/);
});

test("Copilot's answer: the month's premium requests, or unlimited", () => {
    assert.deepEqual(
        parseCopilotUsage({
            copilot_plan: "pro",
            quota_reset_date: "2026-11-01T00:00:00Z",
            quota_snapshots: { premium_interactions: { percent_remaining: 80, entitlement: 300, remaining: 240 } },
        }),
        {
            plan: "pro",
            windows: [{ label: "Premium requests", usedPercent: 20, resetsAt: Date.parse("2026-11-01T00:00:00Z"), detail: "240 of 300 left" }],
        },
    );
    assert.equal(
        parseCopilotUsage({ quota_snapshots: { premium_interactions: { unlimited: true } } }).windows[0]!.detail,
        "unlimited",
    );
    assert.throws(() => parseCopilotUsage({ limited_user_quotas: {} }), /no premium requests/);
});

test("an account's figures are asked with its own sign-in, kept a minute, and told; a strange answer is unavailable", async () => {
    const folder = mkdtempSync(join(tmpdir(), "pi-phone-usage-"));
    const authPath = join(folder, "auth.json");
    const later = Date.now() + 3_600_000;

    writeFileSync(
        authPath,
        JSON.stringify({
            anthropic: { type: "oauth", access: "default-token", refresh: "r1", expires: later },
            "anthropic~work": { type: "oauth", access: "work-token", refresh: "r2", expires: later },
        }),
    );
    const models = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });

    models.registerNativeProvider(accountProvider(anthropicProvider() as never, "anthropic~work", "Work"));
    const asked: { url: string; headers: Record<string, string> }[] = [];
    let answer: unknown = { five_hour: { utilization: 42, resets_at: "2026-10-19T14:00:00Z" }, seven_day: { utilization: 61, resets_at: null } };
    const told: AccountUsage[] = [];
    let now = 1_000_000;
    const limits = new UsageLimits({
        models: () => models,
        claudeVersion: () => "2.1.322",
        publish: (usage) => told.push(usage),
        now: () => now,
        fetch: (async (url: string, init: { headers: Record<string, string> }) => {
            asked.push({ url, headers: init.headers });

            return new Response(JSON.stringify(answer), { status: 200 });
        }) as never,
    });

    assert.equal(await limits.limited("anthropic~work"), true);
    assert.equal(await limits.limited("openrouter"), false, "only subscription providers have plan limits");

    const work = await limits.get("anthropic~work");

    assert.deepEqual("windows" in work! ? work.windows.map((each) => each.usedPercent) : work, [42, 61]);
    assert.equal(asked[0]!.url, "https://api.anthropic.com/api/oauth/usage");
    assert.equal(asked[0]!.headers.authorization, "Bearer work-token", "the account's own sign-in");
    assert.equal(asked[0]!.headers["anthropic-beta"], "oauth-2025-04-20");
    assert.equal(asked[0]!.headers["user-agent"], "claude-code/2.1.322");
    assert.equal(told.length, 1, "every tab is told");

    await limits.get("anthropic~work");
    assert.equal(asked.length, 1, "kept a minute");
    now += 61_000;
    answer = { credits: 5 };
    const strange = await limits.get("anthropic~work");

    assert.equal(asked.length, 2);
    assert.match("error" in strange! ? strange.error : "", /^usage unavailable: no 5-hour or weekly window/);
    assert.deepEqual(
        (await limits.all(true)).map((each) => each.provider).sort(),
        ["anthropic", "anthropic~work"],
        "every signed-in subscription account",
    );
    assert.equal(asked.find((each) => each.headers.authorization === "Bearer default-token") !== undefined, true);
});

test("a ChatGPT (Codex) account's figures are asked with its own token and ChatGPT account id, never the original's", async () => {
    const folder = mkdtempSync(join(tmpdir(), "pi-phone-usage-codex-"));
    const authPath = join(folder, "auth.json");
    const later = Date.now() + 3_600_000;
    const jwt = (account: string) => `e30.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: account } })).toString("base64url")}.c2ln`;

    writeFileSync(
        authPath,
        JSON.stringify({
            "openai-codex": { type: "oauth", access: jwt("acct-default"), refresh: "r1", expires: later, accountId: "acct-default" },
            "openai-codex~work": { type: "oauth", access: jwt("acct-work"), refresh: "r2", expires: later, accountId: "acct-work" },
        }),
    );
    const models = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });

    models.registerNativeProvider(accountProvider(openaiCodexProvider() as never, "openai-codex~work", "Work"));
    const asked: Record<string, string>[] = [];
    const limits = new UsageLimits({
        models: () => models,
        claudeVersion: () => "2.1.322",
        publish: () => undefined,
        fetch: (async (_url: string, init: { headers: Record<string, string> }) => {
            asked.push(init.headers);

            return new Response(JSON.stringify({ plan_type: "pro", rate_limit: { primary_window: { used_percent: 12, reset_at: 1_792_400_000, limit_window_seconds: 18_000 } } }), { status: 200 });
        }) as never,
    });
    const work = await limits.get("openai-codex~work");

    assert.deepEqual("windows" in work! ? [work.plan, work.windows.map((each) => each.usedPercent)] : work, ["pro", [12]]);
    assert.deepEqual(asked.map((each) => [each.authorization, each["chatgpt-account-id"]]), [[`Bearer ${jwt("acct-work")}`, "acct-work"]]);
});

test("the last figures are kept across restarts, without sign-ins; too old, all reset, damaged or signed out, they are left out (pi-pocket 10c60bcc)", async () => {
    const folder = mkdtempSync(join(tmpdir(), "pi-phone-usage-kept-"));
    const authPath = join(folder, "auth.json");
    const file = join(folder, "provider-usage.json");
    const later = Date.now() + 3_600_000;

    writeFileSync(authPath, JSON.stringify({ anthropic: { type: "oauth", access: "secret-token", refresh: "secret-refresh", expires: later } }));
    const models = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });
    let now = Date.parse("2026-12-04T10:00:00Z");
    const fiveHours = "2026-12-04T14:00:00Z";
    const options = (fetch: typeof globalThis.fetch) => ({ models: () => models, claudeVersion: () => "2.1.322", publish: () => undefined, now: () => now, fetch, file });
    const first = new UsageLimits(
        options((async () => new Response(JSON.stringify({ five_hour: { utilization: 42, resets_at: fiveHours }, seven_day: { utilization: 61, resets_at: "2026-12-09T10:00:00Z" } }), { status: 200 })) as never),
    );

    await first.get("anthropic");
    const saved = readFileSync(file, "utf8");

    assert.doesNotMatch(saved, /secret/, "no sign-in in the file");

    // A restart: the figures are known at once, before anyone is asked.
    now += 120_000;
    const asked: string[] = [];
    const quiet = (async (url: string) => {
        asked.push(url);

        return new Response("{}", { status: 500 });
    }) as never;
    const again = new UsageLimits(options(quiet));

    assert.deepEqual(
        again.known().map((each) => [each.provider, "windows" in each ? each.windows.map((window) => window.usedPercent) : each.error]),
        [["anthropic", [42, 61]]],
    );
    assert.deepEqual(asked, []);

    // One window still to reset: kept. Both reset: left out. Over 7 days old: left out.
    now = Date.parse("2026-12-05T10:00:00Z");
    assert.equal(new UsageLimits(options(quiet)).known().length, 1);
    now = Date.parse("2026-12-10T10:00:00Z");
    assert.equal(new UsageLimits(options(quiet)).known().length, 0);
    writeFileSync(file, saved.replace("2026-12-09", "2027-01-09").replace(/"resetsAt":\d+/g, `"resetsAt":${Date.parse("2027-01-09T00:00:00Z")}`));
    now = Date.parse("2026-12-12T10:00:01Z");
    assert.equal(new UsageLimits(options(quiet)).known().length, 0, "more than 7 days old");

    // A damaged file counts for nothing.
    writeFileSync(file, "{not json");
    now = Date.parse("2026-12-04T10:05:00Z");
    assert.deepEqual(new UsageLimits(options(quiet)).known(), []);

    // Signed in or out: the account's figures go, from the file too.
    writeFileSync(file, saved);
    const kept = new UsageLimits(options(quiet));

    assert.equal(kept.known().length, 1);
    kept.forget("anthropic");
    assert.deepEqual(kept.known(), []);
    assert.deepEqual(new UsageLimits(options(quiet)).known(), []);
});

// ─── xAI (PP-660) ──────────────────────────────────────────────────────────────────────────────────

/** The billing answer of the Grok Build CLI's proxy, in the shape its readers record (CodexBar, oh-my-pi #4874). */
const XAI_WEEK = {
    config: {
        currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-12-13T00:00:00Z", end: "2026-12-20T00:00:00Z" },
        creditUsagePercent: 8,
        productUsage: [{ product: "Api", usagePercent: 8 }, { product: "GrokChat" }],
        onDemandCap: { val: 0 },
        onDemandUsed: { val: 0 },
        prepaidBalance: { val: "0" },
    },
};

test("xAI's billing answer: the plan's weekly included usage with its reset, each product's share, and money beyond it", () => {
    const parse = usageLimits.parseXaiUsage;
    const now = Date.parse("2026-12-14T12:00:00Z");

    assert.equal(typeof parse, "function", "xAI's answer is read");
    assert.deepEqual(parse(XAI_WEEK, now), {
        windows: [{ label: "Weekly", usedPercent: 8, resetsAt: Date.parse("2026-12-20T00:00:00Z"), detail: "API 8%" }],
    });

    // A week under way with no share yet: proto3 leaves the zero out.
    const fresh = structuredClone(XAI_WEEK) as { config: Record<string, unknown>; subscriptionTier?: string };

    delete fresh.config.creditUsagePercent;
    fresh.config.productUsage = [];
    fresh.config.prepaidBalance = { val: 1250 };
    fresh.config.onDemandCap = { val: "2000" };
    fresh.config.onDemandUsed = { val: 500 };
    fresh.subscriptionTier = "SuperGrokHeavy";
    assert.deepEqual(parse(fresh, now), {
        plan: "Super Grok Heavy",
        windows: [{ label: "Weekly", usedPercent: 0, resetsAt: Date.parse("2026-12-20T00:00:00Z"), detail: "$5.00 of $20.00 on-demand · $12.50 credit" }],
    });

    // A legacy plan: cents used of a monthly limit.
    assert.deepEqual(parse({ config: { used: { val: 7500 }, monthlyLimit: { val: "30000" }, billingPeriodEnd: "2027-01-01T00:00:00Z" } }, now), {
        windows: [{ label: "Monthly", usedPercent: 25, resetsAt: Date.parse("2027-01-01T00:00:00Z") }],
    });

    // Another shape is unavailable, never a guess: no period under way, or a share that is not a number.
    assert.throws(() => parse({ config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-12-01T00:00:00Z" } } }, now), /no included usage in xAI's answer/);
    assert.throws(() => parse({ config: { ...XAI_WEEK.config, creditUsagePercent: "8" } }, now), /not a number/);
    assert.throws(() => parse([], now), /no billing in xAI's answer/);
});

/** A model runtime whose xAI sign-in is `credential`: OAuth (the subscription), or an API key. */
async function xaiSignIn(credential: Record<string, unknown>) {
    const folder = mkdtempSync(join(tmpdir(), "pi-phone-usage-xai-"));
    const authPath = join(folder, "auth.json");

    writeFileSync(authPath, JSON.stringify({ xai: credential }));

    return await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });
}

test("an xAI subscription sign-in has plan limits, asked as the Grok Build CLI asks them (an API key has none)", async () => {
    const models = await xaiSignIn({ type: "oauth", access: "xai-oauth-token", refresh: "r1", expires: Date.now() + 3_600_000 });
    const asked: { url: string; headers: Record<string, string> }[] = [];
    let user: { status: number; body: unknown } = { status: 200, body: { userId: "user-1", subscriptionTier: "XSubscriptionPlus" } };
    let now = Date.parse("2026-12-14T12:00:00Z");
    const told: AccountUsage[] = [];
    const limits = new UsageLimits({
        models: () => models,
        claudeVersion: () => "2.1.322",
        publish: (usage) => told.push(usage),
        now: () => now,
        fetch: (async (url: string, init: { headers: Record<string, string> }) => {
            asked.push({ url, headers: init.headers });

            return url.includes("/v1/user") ? new Response(JSON.stringify(user.body), { status: user.status }) : new Response(JSON.stringify(XAI_WEEK), { status: 200 });
        }) as never,
    });

    assert.equal(await limits.limited("xai"), true, "the subscription sign-in has a plan");

    const usage = await limits.get("xai");

    assert.deepEqual("windows" in usage! ? [usage.plan, usage.windows] : usage, [
        "X Subscription Plus",
        [{ label: "Weekly", usedPercent: 8, resetsAt: Date.parse("2026-12-20T00:00:00Z"), detail: "API 8%" }],
    ]);
    assert.deepEqual(
        asked.map((each) => [each.url, each.headers.authorization, each.headers["x-xai-token-auth"], each.headers["x-userid"]]),
        [
            ["https://cli-chat-proxy.grok.com/v1/user?include=subscription", "Bearer xai-oauth-token", "xai-grok-cli", undefined],
            ["https://cli-chat-proxy.grok.com/v1/billing?format=credits", "Bearer xai-oauth-token", "xai-grok-cli", "user-1"],
        ],
    );
    assert.equal(told.length, 1, "every tab is told: the top bar's meter");
    assert.deepEqual(
        (await limits.all()).map((each) => each.provider),
        ["xai"],
        "among every subscription account's figures",
    );

    // A minute on: the billing only, the id and plan kept.
    now += 61_000;
    const again = await limits.get("xai");

    assert.equal(asked.length, 3);
    assert.equal(asked[2]!.headers["x-userid"], "user-1");
    assert.equal("windows" in again! ? again.plan : again, "X Subscription Plus");

    // Signed in again: the id is asked again. A proxy that names none is still asked for the billing, without one.
    limits.forget("xai");
    user = { status: 404, body: {} };
    now += 61_000;
    assert.equal("windows" in (await limits.get("xai"))! ? "windows" : "error", "windows");
    assert.deepEqual(
        asked.slice(3).map((each) => [new URL(each.url).pathname, each.headers["x-userid"]]),
        [
            ["/v1/user", undefined],
            ["/v1/billing", undefined],
        ],
    );

    // A refused sign-in is usage unavailable, with why; the billing is not asked.
    limits.forget("xai");
    user = { status: 401, body: {} };
    now += 61_000;
    const refused = await limits.get("xai");

    assert.match("error" in refused! ? refused.error : "", /^usage unavailable: cli-chat-proxy\.grok\.com answered 401/);
    assert.equal(asked.length, 6);

    // An API key is billed by the token: no plan, and the key never goes to Grok's proxy.
    const keyed = await xaiSignIn({ type: "api_key", key: "xai-api-key" });
    const keyLimits = new UsageLimits({ models: () => keyed, claudeVersion: () => "2.1.322", publish: () => undefined, fetch: (async (url: string) => {
        asked.push(url as never);

        return new Response("{}", { status: 200 });
    }) as never });

    assert.equal(await keyLimits.limited("xai"), false);
    assert.equal(await keyLimits.get("xai", true), undefined);
    assert.equal(asked.length, 6);
});
