// A custom provider's key goes only to the address it was saved for (PP-482; pi-pocket #255's review fixes by Tanner
// Middleton: 13249dc8, b00536de, f44708ed, e8294733, d95eeddd, a2c3a08e). Find models with the saved key asks only the
// saved address; a save that moves a provider needs its key again; a sign-in Pi in a terminal kept for it does not go
// to a new address; while a save moves one, neither key reaches the other address; a refused save keeps its key.
import { type App, cleanUp, openApp, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { CustomProviders } from "../src/server/custom-providers.ts";
import { Secrets } from "../src/server/secrets.ts";

const KEY = "sk-saved-for-a-0123456789";
const TERMINAL_KEY = "sk-terminal-sign-in-0123456789";
const agentDir = process.env.PI_CODING_AGENT_DIR!;
const modelsFile = join(agentDir, "models.json");
const authFile = join(agentDir, "auth.json");

let app: App;
/** Two servers: the address a provider was saved for, and another. */
const servers: Server[] = [];
let addressA = "";
let addressB = "";
/** Each request the servers got: which one, its path, and its Authorization. */
const seen: { server: "A" | "B"; path: string; authorization: string | undefined }[] = [];

async function serve(name: "A" | "B"): Promise<string> {
    const server = createServer((request, response) => {
        seen.push({ server: name, path: request.url ?? "", authorization: request.headers.authorization });

        if (request.method === "GET" && request.url === "/v1/models") {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ data: [{ id: "m1" }] }));

            return;
        }

        if (request.method === "POST" && request.url === "/v1/chat/completions") {
            request.resume();
            request.on("end", () => {
                response.writeHead(200, { "content-type": "text/event-stream" });
                response.end('data: {"id":"1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
            });

            return;
        }

        response.writeHead(404).end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);

    return `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
}

before(async () => {
    addressA = await serve("A");
    addressB = await serve("B");
    writeFileSync(modelsFile, JSON.stringify({ providers: {} }));
    app = await openApp(scriptedModel(), join(root, "custom-moved-data"));
});

after(async () => {
    await app?.close();

    for (const server of servers) {
        server.close();
    }

    rmSync(modelsFile, { force: true });
    rmSync(authFile, { force: true });
    cleanUp();
});

const fileBase = (id: string) => (JSON.parse(readFileSync(modelsFile, "utf8")) as { providers: Record<string, { baseUrl: string }> }).providers[id]?.baseUrl;

/** One request to the provider's model through Pi: what the servers saw of it. */
async function ask(provider: string) {
    const found = app.models.getModel(provider, "m1");

    assert.ok(found, `${provider}/m1 is a model`);
    seen.length = 0;

    for await (const event of app.models.streamSimple(found, { messages: [{ role: "user", content: "hello", timestamp: Date.now() }] } as never)) {
        if (event.type === "error") {
            break;
        }
    }

    return seen.find((each) => each.path === "/v1/chat/completions");
}

test("Find models sends a provider's saved key only to its saved address", async () => {
    await app.customProviders.save("ep", { name: "Endpoint", baseUrl: addressA, key: { kind: "new", value: KEY }, models: [{ id: "m1" }] }, true);
    seen.length = 0;

    await assert.rejects(app.customProviders.findModels({ baseUrl: addressB, key: { kind: "keep" }, id: "ep" }), /only to/);
    assert.ok(!seen.some((each) => each.server === "B" && each.authorization?.includes(KEY)), "B never got the key");

    // Its own address: asked with its key.
    assert.deepEqual((await app.customProviders.findModels({ baseUrl: `${addressA}/`, key: { kind: "keep" }, id: "ep" })).map((each) => each.id), ["m1"]);
    assert.equal(seen.at(-1)?.authorization, `Bearer ${KEY}`);
});

test("a save that moves a provider needs its key again: kept as it is, it is refused and nothing changes", async () => {
    await assert.rejects(app.customProviders.save("ep", { name: "Endpoint", baseUrl: addressB, key: { kind: "keep" }, models: [{ id: "m1" }] }, false), /new address/);
    assert.equal(fileBase("ep"), addressA);
    assert.equal((await ask("ep"))?.authorization, `Bearer ${KEY}`, "it still asks its address with its key");

    // The key chosen again, by its secret: it goes to the new address, as the owner chose.
    await app.customProviders.save("ep", { name: "Endpoint", baseUrl: addressB, key: { kind: "secret", name: "EP_API_KEY" }, models: [{ id: "m1" }] }, false);
    assert.equal(fileBase("ep"), addressB);
    assert.deepEqual(await ask("ep").then((each) => [each?.authorization]), [`Bearer ${KEY}`]);
    assert.equal(seen.find((each) => each.path === "/v1/chat/completions")?.server, "B");
});

test("a sign-in Pi in a terminal kept for a provider does not go to a new address", async () => {
    await app.customProviders.save("tp", { name: "Terminal", baseUrl: addressA, key: { kind: "none" }, models: [{ id: "m1" }] }, true);
    writeFileSync(authFile, JSON.stringify({ tp: { type: "api_key", key: TERMINAL_KEY } }));

    await assert.rejects(app.customProviders.save("tp", { name: "Terminal", baseUrl: addressB, key: { kind: "none" }, models: [{ id: "m1" }] }, false), /sign-in/);
    assert.equal(fileBase("tp"), addressA);

    const asked = await ask("tp");

    assert.ok(!(asked?.server === "B" && asked.authorization?.includes(TERMINAL_KEY)), "B never got the terminal's key");
    rmSync(authFile, { force: true });
});

/**
 * A provider's store with Pi standing in: its runtime keys, and the address it has for `ep` as of its last reload.
 * `violations` says each moment a key was in effect with an address it was not saved for.
 */
function standIn(old: string, now: string, oldKey: string, newKey: string, onRemove?: (file: string) => void) {
    const dir = mkdtempSync(join(root, "moved-"));
    const secrets = new Secrets(dir);
    const file = join(dir, "models.json");
    const overrides = new Map<string, string>();
    const violations: string[] = [];
    let address = old;
    const check = (when: string) => {
        const key = overrides.get("ep");

        if (address === now && key === oldKey) {
            violations.push(`${when}: the old key with the new address`);
        }

        if (address === old && key === newKey) {
            violations.push(`${when}: the new key with the old address`);
        }
    };
    const models = {
        setRuntimeApiKey: async (id: string, value: string) => {
            overrides.set(id, value);
            check("set");
        },
        removeRuntimeApiKey: async (id: string) => {
            overrides.delete(id);
            onRemove?.(file);
        },
        getProvider: () => undefined,
        hasConfiguredAuth: () => true,
        getAuth: async (id: string) => (overrides.has(id) ? { auth: { apiKey: overrides.get(id) } } : undefined),
    };
    const reload = async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        address = (JSON.parse(readFileSync(file, "utf8")) as { providers: { ep: { baseUrl: string } } }).providers.ep.baseUrl;
        check("reload");
    };

    secrets.set("OLD_EP_KEY", { value: oldKey });
    writeFileSync(file, JSON.stringify({ providers: { ep: { name: "EP", baseUrl: old, api: "openai-completions", apiKey: "$OLD_EP_KEY", models: [{ id: "m1" }] } } }));

    const providers = new CustomProviders({ secrets, models: () => models as never, reload, changed: () => {}, log: () => {}, file: () => file, fetch: (async () => new Response("{}")) as typeof fetch });

    // As the app does: a change to the secrets gives Pi the keys again.
    secrets.onChange(() => void providers.sync());

    return { providers, overrides, violations, file, secrets };
}

test("while a save moves a provider, neither key reaches the other address", async () => {
    const old = "http://old.example.test/v1";
    const now = "http://new.example.test/v1";
    const { providers, overrides, violations } = standIn(old, now, "sk-old-key-0123456789", "sk-new-key-0123456789");

    await providers.sync();
    assert.equal(overrides.get("ep"), "sk-old-key-0123456789");

    await providers.save("ep", { name: "EP", baseUrl: now, key: { kind: "new", value: "sk-new-key-0123456789" }, models: [{ id: "m1" }] }, false);
    await providers.sync();

    assert.deepEqual(violations, []);
    assert.equal(overrides.get("ep"), "sk-new-key-0123456789");
});

test("a models.json that is a link stays a link: the file it points to is changed", async () => {
    const old = "http://old.example.test/v1";
    const { providers, file } = standIn(old, old, "sk-old-key-0123456789", "sk-new-key-0123456789");
    const real = `${file}.real`;

    renameSync(file, real);
    symlinkSync(real, file);
    await providers.save("ep", { name: "EP renamed", baseUrl: old, key: { kind: "keep" }, models: [{ id: "m1" }] }, false);

    assert.ok(lstatSync(file).isSymbolicLink(), "still a link");
    assert.match(readFileSync(real, "utf8"), /EP renamed/);
});

test("a change someone else makes to models.json while a move's key goes is not written over", async () => {
    const old = "http://old.example.test/v1";
    const now = "http://new.example.test/v1";
    const { providers, overrides, file } = standIn(old, now, "sk-old-key-0123456789", "sk-new-key-0123456789", (path) => {
        const text = JSON.parse(readFileSync(path, "utf8")) as { providers: Record<string, unknown> };

        text.providers.other = { baseUrl: "http://other.example.test/v1", api: "openai-completions", apiKey: "no-key", models: [{ id: "o1" }] };
        writeFileSync(path, JSON.stringify(text));
    });

    await providers.sync();
    await assert.rejects(providers.save("ep", { name: "EP", baseUrl: now, key: { kind: "new", value: "sk-new-key-0123456789" }, models: [{ id: "m1" }] }, false), /changed meanwhile/);
    await providers.sync();

    assert.match(readFileSync(file, "utf8"), /other\.example\.test/, "the other change stays");
    assert.match(readFileSync(file, "utf8"), /old\.example\.test/);
    assert.equal(overrides.get("ep"), "sk-old-key-0123456789", "its key comes back");
});

test("a save that is refused keeps the provider's key and address", async () => {
    const old = "http://old.example.test/v1";
    const now = "http://new.example.test/v1";
    const { providers, overrides, violations, file } = standIn(old, now, "sk-old-key-0123456789", "short");

    await providers.sync();
    // A typed key the secrets refuse (shorter than 8): nothing changes.
    await assert.rejects(providers.save("ep", { name: "EP", baseUrl: now, key: { kind: "new", value: "short" }, models: [{ id: "m1" }] }, false), /shorter than 8/);
    await providers.sync();

    assert.deepEqual(violations, []);
    assert.equal(overrides.get("ep"), "sk-old-key-0123456789");
    assert.match(readFileSync(file, "utf8"), /old\.example\.test/);
});
