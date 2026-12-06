import {
    type App,
    cleanUp,
    newSession,
    openApp,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { createHandler } from "../src/server/http.ts";
import type { Provider } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { SupersededRefresh } from "../src/server/model-refresh.ts";

let app: App;
const configPath = join(root, "agent", "models.json");
const authPath = join(root, "agent", "auth.json");

before(async () => {
    app = await openApp(scriptedModel());
});
after(async () => {
    await app?.close();
    cleanUp();
});

function config(id: string) {
    writeFileSync(
        configPath,
        JSON.stringify({
            providers: {
                local: {
                    baseUrl: "http://127.0.0.1:1/v1",
                    api: "openai-completions",
                    models: [{ id }],
                },
            },
        }),
    );
}

test("refresh reloads model edits and sign-ins, but keeps working models on invalid configuration", async () => {
    config("first");
    writeFileSync(authPath, JSON.stringify({ local: { type: "api_key", key: "test-only" } }));
    assert.equal((await app.providers.modelRefresh.refresh()).added, 1);
    assert.ok(app.models.getAvailableSnapshot().some((model) => model.id === "first"));
    config("second");
    const changed = await app.providers.modelRefresh.refresh();

    assert.equal(changed.added, 1);
    assert.equal(changed.removed, 1);
    writeFileSync(configPath, "{ invalid");
    assert.equal((await app.providers.modelRefresh.refresh()).errors[0]?.provider, "models.json");
    assert.ok(app.models.getModel("local", "second"));
    config("second");
    writeFileSync(authPath, "{}");
    assert.equal((await app.providers.modelRefresh.refresh()).removed, 1);
    rmSync(configPath);
});

test("refresh isolates failed and slow providers without blocking sessions", async () => {
    const { ModelRefresh } = await import("../src/server/model-refresh.ts");
    const base = app.models.getProvider("faux")!;
    const providers = ["healthy", "broken", "slow"].map((id) => {
        const provider: Provider = {
            ...base,
            id,
            name: id,
            getModels: () => [{ ...base.getModels()[0]!, provider: id, id: "old" }],
            refreshModels: async (context) => {
                if (!context.allowNetwork) {
                    return;
                }

                if (id === "broken") {
                    throw new Error("secret API key");
                }

                if (id === "slow") {
                    await new Promise(() => {});
                }

                await context.publish({
                    update: () => {
                        provider.getModels = () => [
                            { ...base.getModels()[0]!, provider: id, id: "new" },
                        ];
                    },
                });
            },
        };

        app.models.registerNativeProvider(provider);

        return provider;
    });

    await until(async () => {
        await app.models.getAvailable();

        return providers.every(({ id }) => app.models.getModel(id, "old") !== undefined);
    }, "provider registration");
    const session = await newSession(app);
    // A second ModelRefresh watches the app's runtime too: the app's own watch comes back after.
    const { refresh: watched, login, logout, setRuntimeApiKey, removeRuntimeApiKey } = app.models;
    const refresh = new ModelRefresh(app, 400);
    const pending = refresh.refresh();

    assert.equal(refresh.refresh(), pending);
    await until(() => app.models.getModel("healthy", "new") !== undefined, "healthy models");
    await say(app, session, "Still working");
    const result = await pending;

    Object.assign(app.models, { refresh: watched, login, logout, setRuntimeApiKey, removeRuntimeApiKey });

    assert.deepEqual(result.errors.map(({ provider }) => provider).sort(), ["broken", "slow"]);
    assert.doesNotMatch(JSON.stringify(result), /secret API key/);
    assert.ok(app.models.getModel("broken", "old"));
    assert.ok(app.models.getModel("slow", "old"));
    assert.deepEqual((await app.agentState(session))?.model, {
        provider: "faux",
        modelId: "faux-1",
    });

    for (const { id } of providers) {
        app.models.unregisterProvider(id);
    }
});

/** A provider whose catalog, asked of the network, answers when the test says; its asks and cache-only passes counted. */
function catalogProvider() {
    const base = app.models.getProvider("faux")!;
    const model = (id: string) => ({ ...base.getModels()[0]!, provider: "catalog", id });
    const state = { listed: [model("old")], asked: 0, cached: 0, release: undefined as (() => void) | undefined };
    const provider: Provider = {
        ...base,
        id: "catalog",
        name: "catalog",
        getModels: () => state.listed,
        refreshModels: async (context) => {
            if (!context.allowNetwork) {
                state.cached++;

                return;
            }

            state.asked++;
            await new Promise<void>((resolve) => {
                state.release = resolve;
            });
            await context.publish({
                update: () => {
                    state.listed = [model("new")];
                },
            });
        },
    };

    return { provider, state };
}

/** The catalog's network refresh in `models`: at each ask of the catalog, `between` runs (with the ask's number), then it answers. */
async function network(models: ModelRuntime, state: ReturnType<typeof catalogProvider>["state"], between: (ask: number) => Promise<void>) {
    const asked = state.asked;
    let done = false;
    const refreshed = models.refresh({ providers: ["catalog"], allowNetwork: true, force: true });

    void refreshed.finally(() => (done = true));

    for (let answered = asked; ; ) {
        await until(() => done || state.asked > answered, "the catalog asked, or the refresh done");

        if (state.asked === answered) {
            return refreshed;
        }

        answered++;
        await between(answered - asked);
        state.release!();
    }
}

test("Pi drops a provider's network refresh with no error when a refresh of every provider, as a registration starts one, begins during it (PP-603)", async () => {
    // Pi's own runtime, not the app's: if Pi starts saying so, this test tells.
    const models = await ModelRuntime.create({ refreshOnCreate: false });
    const { provider, state } = catalogProvider();

    models.registerNativeProvider(provider);
    await models.refresh({ allowNetwork: false });
    const superseded = await network(models, state, async () => {
        await models.refresh({ allowNetwork: false });
    });

    assert.deepEqual({ aborted: superseded.aborted, errors: [...superseded.errors.keys()] }, { aborted: false, errors: [] });
    assert.equal(models.getModel("catalog", "new"), undefined, "the catalog's models dropped");
    assert.equal(state.asked, 1);
});

test("in the app, a provider's network refresh runs again after a refresh of every provider begun beside it, and its models land; replaced on every run, it says so; settled() waits for a refresh under way (PP-603, PP-604)", async () => {
    const { provider, state } = catalogProvider();

    app.models.registerNativeProvider(provider);
    await app.providers.modelRefresh.settled();

    // A refresh of every provider during the first run: it is waited for, and the catalog asked again.
    const landed = await network(app.models, state, async (ask) => {
        if (ask === 1) {
            await app.models.refresh({ allowNetwork: false });
        }
    });

    assert.deepEqual({ aborted: landed.aborted, errors: [...landed.errors.keys()], asked: state.asked }, { aborted: false, errors: [], asked: 2 });
    assert.ok(app.models.getModel("catalog", "new"), "the catalog's models listed");

    // One during every run: after three runs it says so, under the provider's id.
    const replaced = await network(app.models, state, async () => {
        await app.models.refresh({ allowNetwork: false });
    });

    assert.equal(state.asked, 5);
    assert.ok(replaced.errors.get("catalog") instanceof SupersededRefresh, String(replaced.errors.get("catalog")));

    // A registration's refresh, not waited for by Pi: settled() ends after it.
    const before = state.cached;

    void app.models.refresh({ allowNetwork: false });
    await app.providers.modelRefresh.settled();
    assert.equal(state.cached, before + 1, "settled() waited for the refresh under way");
    app.models.unregisterProvider("catalog");
});

test("the refresh endpoint requires an owner and the CSRF header", async () => {
    const server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/models/refresh`;
    const guest = app.config.addUser("Guest", "guest");
    const post = (token: string, csrf = true) =>
        fetch(url, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, ...(csrf ? { "X-Pocket": "1" } : {}) },
        });

    try {
        assert.equal((await post(guest.token)).status, 403);
        assert.equal((await post(app.config.ownerToken, false)).status, 403);
        assert.equal((await post(app.config.ownerToken)).status, 200);
    } finally {
        server.closeAllConnections();
        server.close();
    }
});
