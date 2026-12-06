// The cache keeper in the app (PP-209): each warm's usage goes into the session's usage under the account it went to,
// and its cost to whoever pays for the run, at once and once across a restart; a team account's part counts as the
// team's; Spend shows the warms; the setting (sessions.cacheKeeper) turns it off, and sessions.cacheKeeperSubscriptions
// leaves subscription (OAuth) accounts out; a spend limit and a session whose self-compaction is ready get none. Scripted streams on isolated data; no provider is used.
import { cleanUp, context, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Api, type AssistantMessage, createAssistantMessageEventStream, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, ProviderDoc, UsageDoc } from "@earendil-works/pi-durable";
import { SelfCompactDoc } from "../src/server/docs.ts";
import { appSettings } from "../src/server/settings-registry.ts";
import { TeamAccountsClient } from "../src/server/team-accounts.ts";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createServer } from "node:http";

const usage = {
    input: 10,
    output: 1,
    cacheRead: 50_000,
    cacheWrite: 0,
    totalTokens: 50_011,
    cost: { input: 0, output: 0.001, cacheRead: 0.014, cacheWrite: 0, total: 0.015 },
};
/** A Claude-priced model whose 11-second cache refreshes 10 seconds early: the first warm goes out after 1 second. */
const modelOf = (provider: string) =>
    ({ id: "warm", provider, api: "anthropic-messages", cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, promptCache: { short: 11 } }) as unknown as Model<Api>;
/** A run that waits on a long tool call: its model asks for `sleep 30`. */
const longTool = () => scriptedModel(() => fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 30" })], { stopReason: "toolUse" }));

after(cleanUp);

/** A runtime whose requests end in a tool call; `hold` keeps warm responses until `finish`. */
function runtime(model: Model<Api>, hold = false) {
    let calls = 0;
    let finish: ((message: AssistantMessage) => void) | undefined;
    const reply = (stopReason: AssistantMessage["stopReason"]): AssistantMessage => ({
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage,
        stopReason,
        timestamp: Date.now(),
    });
    const models = {
        streamSimple(_model: Model<Api>, _context: unknown, options?: SimpleStreamOptions) {
            const stream = createAssistantMessageEventStream();

            calls++;
            queueMicrotask(async () => {
                await options?.onPayload?.({ model: model.id, max_tokens: options.maxTokens }, model);

                if (hold && options?.maxTokens === 1) {
                    finish = (message) => stream.push({ type: "done", reason: "stop", message } as never);
                } else {
                    stream.push({ type: "done", reason: "toolUse", message: reply("toolUse") } as never);
                }
            });

            return stream;
        },
    };

    return { models, calls: () => calls, finish: (stopReason: AssistantMessage["stopReason"]) => finish!(reply(stopReason)), held: () => finish !== undefined };
}

/** Start a run of `id` for `user`, and the provider session id its requests carry. */
async function started(app: Awaited<ReturnType<typeof openApp>>, id: ConversationId, user: { id: string }) {
    await app.commands.submit(id, app.config.userById(user.id)!, { text: "work", requestId: crypto.randomUUID() });
    await until(async () => (await app.harness.snapshot(ProviderDoc, id, context))?.sessionId !== undefined, "the provider identity");

    return (await app.harness.snapshot(ProviderDoc, id, context))!.sessionId;
}

test("a warm's usage counts in the session and the payer's spend, under the account it went to, once across a restart", async () => {
    const dataDir = join(root, "keeper-spend");
    const app = await openApp(longTool(), dataDir);
    const model = modelOf("anthropic~team-acme");
    let id: ConversationId;
    let alex = "";

    try {
        id = await newSession(app);
        alex = app.config.addUser("Alex", "guest", [String(id)]).user.id;
        const bea = app.config.addUser("Bea", "guest", [String(id)]).user.id;
        const sessionId = await started(app, id, { id: alex });
        const fake = runtime(model, true);

        app.cacheKeeper.installPayloadObserver(fake.models);
        app.cacheKeeper.install(fake.models);
        await fake.models.streamSimple(model, {}, { sessionId }).result();
        await until(() => fake.held(), "a warm request", 5000);
        fake.finish("stop");
        await until(() => Math.abs(app.spend.personSpent(alex) - 0.015) < 1e-12, "the warm's cost to Alex");
        assert.equal(fake.calls(), 2, "the real request and one warm");

        // Someone else starts the next run while a second warm is on its way: Alex, who asked for the first, pays for it.
        await until(() => fake.calls() === 3, "a second warm request", 5000);
        await (await app.conversation(id)).abort(context);
        await until(() => !app.isBusy(id), "the old run to stop");
        await app.commands.submit(id, app.config.userById(bea)!, { text: "another run", requestId: crypto.randomUUID() });
        await until(() => app.attribution.requesterOf(id) === bea, "the new payer");
        fake.finish("aborted");
        await until(() => Math.abs(app.spend.personSpent(alex) - 0.03) < 1e-12, "the late warm charged to Alex");

        const totals = await app.harness.snapshot(UsageDoc, id, context);

        assert.equal(totals?.models["anthropic~team-acme/warm"]?.cacheRead, 100_000, "under the account's provider");
        assert.ok(Math.abs(totals!.models["anthropic~team-acme/warm"]!.cost.total - 0.03) < 1e-12);
        assert.ok(Math.abs(app.spend.sessionSpent(id) - 0.03) < 1e-12);
        assert.equal(app.spend.personSpent(bea), 0);
        assert.equal(app.spend.personSpent(owner(app).id), 0);

        const shown = app.spend.summary(owner(app)).cacheWarms;

        assert.equal(shown?.count, 2);
        assert.ok(Math.abs(shown!.cost - 0.03) < 1e-12);
        assert.ok(Math.abs(shown!.saved + 0.015) < 1e-12, "the run went no further after the first warm: only its cost");
    } finally {
        await app.close();
    }

    const restarted = await openApp(scriptedModel(), dataDir);

    try {
        assert.ok(Math.abs(restarted.spend.personSpent(alex) - 0.03) < 1e-12, "not charged again after a restart");
        assert.ok(Math.abs(restarted.spend.sessionSpent(id!) - 0.03) < 1e-12);
        assert.equal(restarted.spend.summary(owner(restarted)).cacheWarms?.count, 2);
        assert.equal(restarted.cacheKeeper.status().warming, 0, "a restart replays no warm");
    } finally {
        await restarted.close();
    }
});

test("turned off with sessions.cacheKeeper, the keeper sends no warm; on again, it does", async () => {
    const app = await openApp(longTool(), join(root, "keeper-setting"));
    const setting = appSettings(app).settings.find((each) => each.id === "sessions.cacheKeeper")!;

    try {
        assert.equal(await setting.read(undefined), "on", "on by default, as upstream");
        await setting.apply(owner(app), "off", undefined);
        assert.equal(app.config.cacheKeeper, false);

        const id = await newSession(app);
        const sessionId = await started(app, id, owner(app));
        const model = modelOf("anthropic");
        const fake = runtime(model);

        app.cacheKeeper.installPayloadObserver(fake.models);
        app.cacheKeeper.install(fake.models);
        await fake.models.streamSimple(model, {}, { sessionId }).result();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        assert.equal(fake.calls(), 1, "only the real request");
        assert.equal(app.cacheKeeper.status().warming, 0);

        await setting.apply(owner(app), "on", undefined);
        await fake.models.streamSimple(model, {}, { sessionId }).result();
        await until(() => fake.calls() >= 3, "a warm once it is on again", 5000);
    } finally {
        await app.close();
    }
});

test("with sessions.cacheKeeperSubscriptions off, a subscription (OAuth) account gets no warm and an API-key account does", async () => {
    const app = await openApp(longTool(), join(root, "keeper-subscriptions"));
    const setting = appSettings(app).settings.find((each) => each.id === "sessions.cacheKeeperSubscriptions")!;
    // pi-phone's own test of a subscription (`UsageLimits.limited`): a Claude, Codex, Copilot or Antigravity sign-in
    // that is OAuth. Here the sign-in's type is stood in; what reads it is the app's.
    let signIn: "oauth" | "api_key" = "oauth";
    const checkAuth = app.models.checkAuth.bind(app.models);

    app.models.checkAuth = (async (provider: string, options?: never) => (provider === "anthropic" ? { type: signIn } : await checkAuth(provider, options))) as never;

    try {
        assert.equal(await setting.read(undefined), "on", "subscriptions are warmed by default");
        await setting.apply(owner(app), "off", undefined);
        assert.equal(app.config.cacheKeeperSubscriptions, false);
        assert.equal(((await app.hello(owner(app))) as unknown as { server: { cacheKeeperSubscriptions: boolean } }).server.cacheKeeperSubscriptions, false, "the sheet sees it");

        const id = await newSession(app);
        const sessionId = await started(app, id, owner(app));
        const model = modelOf("anthropic");
        const fake = runtime(model);

        app.cacheKeeper.installPayloadObserver(fake.models);
        app.cacheKeeper.install(fake.models);
        await fake.models.streamSimple(model, {}, { sessionId }).result();
        await until(() => app.cacheKeeper.status().warming === 1, "a pending warm");
        await until(() => app.cacheKeeper.status().warming === 0, "the subscription check", 5000);
        assert.equal(fake.calls(), 1, "a subscription: only the real request");

        // An API key on the same provider: warmed.
        signIn = "api_key";
        await fake.models.streamSimple(model, {}, { sessionId }).result();
        await until(() => fake.calls() >= 3, "an API-key account's warm", 5000);

        // On again: the subscription is warmed too.
        await setting.apply(owner(app), "on", undefined);
        signIn = "oauth";
        const before = fake.calls();

        await fake.models.streamSimple(model, {}, { sessionId }).result();
        await until(() => fake.calls() >= before + 2, "a subscription's warm once it is on", 5000);
    } finally {
        app.models.checkAuth = checkAuth as never;
        await app.close();
    }
});

test("a team account is a subscription as the team server says (its sign-in is OAuth there)", async () => {
    const accounts = [
        { id: "anthropic~team-max", provider: "anthropic", name: "Max", oauth: true },
        { id: "anthropic~team-key", provider: "anthropic", name: "Key", oauth: false },
    ].map((each) => ({ ...each, providerName: "Anthropic", configured: true, signIn: { oauth: "Claude Pro/Max", apiKey: true }, models: 0, roles: [], usable: true }));
    const server = createServer((request, response) => {
        let body = "";

        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
            const { action } = JSON.parse(body) as { action: string };

            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify({ value: action === "list" ? { manage: false, accounts } : { models: [] } }));
        });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
        const client = new TeamAccountsClient({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: "t" }, () => {}, () => ({ enabled: false, version: "" }));
        const models = await ModelRuntime.create({ authPath: join(root, "keeper-team-auth.json"), modelsPath: null, refreshOnCreate: false });

        await client.sync(models);
        assert.equal(client.subscription("anthropic~team-max"), true);
        assert.equal(client.subscription("anthropic~team-key"), false);
        assert.equal(client.subscription("anthropic"), undefined, "not a team account: the app asks its own sign-in");
    } finally {
        server.close();
    }
});

test("a session whose self-compaction summary is ready gets no warm: it compacts when the run ends", async () => {
    const app = await openApp(longTool(), join(root, "keeper-held"));

    try {
        const id = await newSession(app);
        const sessionId = await started(app, id, owner(app));

        await app.harness.commit(async (tx) => {
            (await tx.doc(SelfCompactDoc, id)).ready = { reason: "pi", summary: "s", before: 50_000, cost: 0.01, read: 50_000, written: 100, model: "anthropic/warm", at: Date.now() };
        }, context);

        const model = modelOf("anthropic");
        const fake = runtime(model);

        app.cacheKeeper.installPayloadObserver(fake.models);
        app.cacheKeeper.install(fake.models);
        await fake.models.streamSimple(model, {}, { sessionId }).result();
        await until(() => app.cacheKeeper.status().warming === 1, "a pending warm");
        await until(() => app.cacheKeeper.status().warming === 0, "the hold", 5000);
        assert.equal(fake.calls(), 1, "only the real request");
        await app.harness.commit(async (tx) => {
            delete (await tx.doc(SelfCompactDoc, id)).ready;
        }, context);
    } finally {
        await app.close();
    }
});

test("the keeper sends no warm once its payer reached a spend limit", async () => {
    const app = await openApp(longTool(), join(root, "keeper-limit"));

    try {
        const id = await newSession(app);
        const alex = app.config.addUser("Limited", "guest", [String(id)]).user;
        const sessionId = await started(app, id, alex);
        const model = modelOf("anthropic");
        const fake = runtime(model);

        app.cacheKeeper.installPayloadObserver(fake.models);
        app.cacheKeeper.install(fake.models);
        await fake.models.streamSimple(model, {}, { sessionId }).result();
        await until(() => app.cacheKeeper.status().warming === 1, "a pending warm");
        // The limit changes while the run goes on: the keeper checks it when the warm is due.
        app.config.updateUser(alex.id, { budget: 0 });
        await until(() => app.cacheKeeper.status().warming === 0, "the spend check", 5000);
        assert.equal(fake.calls(), 1, "only the real request");
    } finally {
        await app.close();
    }
});
