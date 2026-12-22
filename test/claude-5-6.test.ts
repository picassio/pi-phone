// Claude Opus 5.6 and Sonnet 5.6 (PP-684, Pi 1.11): in the model menu with their effort levels low to max and their
// prices, and a session on each, signed in with a Claude subscription (OAuth) through the Claude Code billing patch,
// answers with a tool call. Claude 5.6 refuses a strict tool whose schema holds a word that is not JSON Schema ("property
// '~optional' ... is not supported, because it is not a JSON Schema keyword"), and pi-ai then sends the tools non-strict
// and asks again: so no tool pi-phone sends carries one (TypeBox 1's `Type.Optional` marks a property "~optional",
// which pi-para's wiki tools had). The provider is a fake Anthropic API over real HTTP that refuses as 5.6 does.
import { type App, cleanUp, context, home, owner, root, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Api, getSupportedThinkingLevels, type Model, type Provider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { UsageDoc } from "@earendil-works/pi-durable";
import { installClaudeCodeBilling } from "../src/server/claude-billing.ts";
import { PhoneSettingsFile } from "../src/server/phone-settings.ts";
import { localAnthropic, signIns } from "./support/fake-anthropic.ts";

const { PocketApp } = await import("../src/server/app.ts");

const MODELS = { "claude-opus-5-6": { name: "Claude Opus 5.6", input: 4, output: 20 }, "claude-sonnet-5-6": { name: "Claude Sonnet 5.6", input: 2, output: 10 } } as const;
type Id = keyof typeof MODELS;
const agentDir = join(root, "agent");

/** JSON Schema's keywords (2020-12 and draft 7): any other key in a schema is one Claude 5.6 refuses in a strict tool. */
const KEYWORDS = new Set([
    "$schema", "$id", "$ref", "$defs", "definitions", "$comment", "$anchor", "$dynamicRef", "$dynamicAnchor", "$vocabulary",
    "type", "enum", "const", "title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly",
    "properties", "required", "additionalProperties", "patternProperties", "propertyNames", "minProperties", "maxProperties",
    "dependentRequired", "dependentSchemas", "dependencies", "unevaluatedProperties",
    "items", "prefixItems", "additionalItems", "contains", "minContains", "maxContains", "minItems", "maxItems", "uniqueItems", "unevaluatedItems",
    "anyOf", "oneOf", "allOf", "not", "if", "then", "else",
    "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
    "minLength", "maxLength", "pattern", "format", "contentMediaType", "contentEncoding", "contentSchema",
]);
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
const SCHEMA_LISTS = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const SCHEMA_ONE = new Set(["not", "if", "then", "else", "additionalProperties", "contains", "propertyNames", "unevaluatedProperties", "unevaluatedItems", "additionalItems", "contentSchema"]);

/** Where a schema holds a key that is not JSON Schema: `path.key` for each. */
function foreignKeys(schema: unknown, path = "#"): string[] {
    if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
        return [];
    }

    return Object.entries(schema).flatMap(([key, value]): string[] => {
        const at = `${path}/${key}`;

        if (!KEYWORDS.has(key)) {
            return [at];
        }

        if (SCHEMA_MAPS.has(key) && typeof value === "object" && value !== null) {
            return Object.entries(value).flatMap(([name, each]) => foreignKeys(each, `${at}/${name}`));
        }

        if (SCHEMA_LISTS.has(key) && Array.isArray(value)) {
            return value.flatMap((each, index) => foreignKeys(each, `${at}/${index}`));
        }

        if (key === "items") {
            return Array.isArray(value) ? value.flatMap((each, index) => foreignKeys(each, `${at}/${index}`)) : foreignKeys(value, at);
        }

        return SCHEMA_ONE.has(key) ? foreignKeys(value, at) : [];
    });
}

type Tool = { name: string; strict?: boolean; input_schema: unknown };
type Call = { body: { model: string; tools?: Tool[]; system?: { text?: string }[]; messages?: unknown } };
const calls: Call[] = [];
/** A session's first request gets a bash call, the one after its result a text; the app's own (a title) a text. */
const answer = (body: Call["body"]): { tool: string; input: Record<string, unknown> } | { text: string } =>
    (body.tools ?? []).length > 0 && !JSON.stringify(body.messages).includes('"type":"tool_result"') ? { tool: "bash", input: { command: "echo five-six" } } : { text: "done" };
let url = "";
let close = () => {};
const apps: App[] = [];

function sse(response: ServerResponse, model: string, reply: { tool: string; input: Record<string, unknown> } | { text: string }): void {
    const send = (event: string, data: unknown) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    send("message_start", {
        type: "message_start",
        message: { id: `msg_${calls.length}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1_000_000, output_tokens: 1 } },
    });

    if ("tool" in reply) {
        send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${calls.length}`, name: reply.tool, input: {} } });
        send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(reply.input) } });
    } else {
        send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
        send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply.text } });
    }

    send("content_block_stop", { type: "content_block_stop", index: 0 });
    send("message_delta", { type: "message_delta", delta: { stop_reason: "tool" in reply ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1_000_000 } });
    send("message_stop", { type: "message_stop" });
    response.end();
}

/** pi-ai's Anthropic provider with its real 5.6 models (prices, levels, adaptive thinking), at the fake, signed in by OAuth. */
function claude(): Provider {
    const base = localAnthropic(url);
    const real = (anthropicProvider() as unknown as Provider).getModels().filter((model) => model.id in MODELS) as Model<Api>[];
    const models = real.map((model) => ({ ...model, baseUrl: url }) as Model<Api>);

    return { ...base, getModels: () => models, getAllModels: () => models } as unknown as Provider;
}

before(async () => {
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
        let body = "";

        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => {
            const parsed = JSON.parse(body) as Call["body"];

            calls.push({ body: parsed });

            // As Claude 5.6 refuses a strict tool with a word outside JSON Schema (pi-ai's strict-tool-rejections.ts).
            for (const tool of parsed.tools ?? []) {
                const foreign = tool.strict === true ? foreignKeys(tool.input_schema)[0] : undefined;

                if (foreign !== undefined) {
                    response.writeHead(400, { "content-type": "application/json" });
                    response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `tools.${tool.name}.input_schema: property '${foreign.split("/").at(-1)}' at '${foreign}' is not supported, because it is not a JSON Schema keyword. Remove it.` } }));

                    return;
                }
            }

            sse(response, parsed.model, answer(parsed));
        });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    close = () => {
        server.closeAllConnections();
        server.close();
    };
    mkdirSync(agentDir, { recursive: true });
    // A Claude Pro/Max sign-in's token, as pi-ai knows one (`sk-ant-oat`): it sends Claude Code's identity, which the
    // billing patch replaces.
    writeFileSync(join(agentDir, "auth.json"), signIns({ anthropic: "sk-ant-oat01-test" }));
});

after(async () => {
    for (const app of apps) {
        await app.close();
    }

    close();
    cleanUp();
});

async function open(dir: string): Promise<App> {
    const phone = new PhoneSettingsFile(dir);
    const app = await PocketApp.open({
        dataDir: dir,
        defaultCwd: work,
        supervised: false,
        log: () => {},
        home,
        // As main.ts: the Claude Code billing patch on every request, then the provider.
        configureModels: (models) => {
            installClaudeCodeBilling(models, phone);
            models.registerNativeProvider(claude());
        },
        accountProviders: { anthropic: () => claude() },
        usageFetch: (async () => new Response("{}", { status: 404 })) as typeof fetch,
        officecli: { runs: false },
    });

    apps.push(app);

    return app;
}

test("Pi's catalog has Claude Opus 5.6 and Sonnet 5.6 on anthropic, with effort low to max and their prices", () => {
    const catalog = (anthropicProvider() as unknown as Provider).getModels() as Model<Api>[];

    for (const [id, want] of Object.entries(MODELS)) {
        const model = catalog.find((each) => each.id === id);

        assert.ok(model, `${id} in pi-ai's anthropic catalog`);
        assert.equal(model.name, want.name);
        assert.deepEqual(getSupportedThinkingLevels(model), ["low", "medium", "high", "xhigh", "max"], id);
        assert.equal(model.cost.input, want.input);
        assert.equal(model.cost.output, want.output);
    }
});

let app: App;

test("the model menu offers both with a Claude subscription, each with its levels low to max", async () => {
    app = await open(join(root, "menu"));
    await until(async () => (await app.modelList()).some((model) => model.id === "claude-sonnet-5-6"), "the models listed");

    const listed = await app.modelList();

    for (const [id, want] of Object.entries(MODELS)) {
        const model = listed.find((each) => each.provider === "anthropic" && each.id === id);

        assert.ok(model, `${id} in the menu: ${listed.map((each) => each.id).join(", ")}`);
        assert.equal(model.name, want.name);
        assert.equal(model.reasoning, true);
        assert.equal(model.images, true);
        assert.deepEqual(model.levels, ["low", "medium", "high", "xhigh", "max"]);
    }
});

for (const id of Object.keys(MODELS) as Id[]) {
    test(`a session on anthropic/${id}, signed in with a subscription, answers with a tool call; no tool carries a word outside JSON Schema, and its usage is priced`, async () => {
        app.config.lastModel ??= { provider: "anthropic", modelId: id, thinkingLevel: "high" };
        const { id: session } = await app.commands.createSession(owner(app), { cwd: work });

        await app.commands.configure(session, owner(app), { model: { provider: "anthropic", modelId: id }, thinkingLevel: "max" });
        // Every tool, the rarer ones too (the wiki's upkeep among them).
        await app.setContextPart(owner(app), "tools", "all", session);

        const from = calls.length;

        const { submissionId } = await app.commands.submit(session, owner(app), { text: "run it", requestId: crypto.randomUUID() });

        await (await app.harness.submission(submissionId, context))!.wait(context);

        // The session's requests, not the app's own without tools (its title).
        const sent = calls.slice(from).filter((each) => (each.body.tools ?? []).length > 0);

        assert.equal(sent.length, 2, `the request, then the one after the tool call: ${sent.map((each) => each.body.model).join(", ")}`);

        for (const { body } of sent) {
            assert.equal(body.model, id);
            assert.ok(body.system?.[0]?.text?.startsWith("x-anthropic-billing-header"), "billed as Claude Code");

            const foreign = (body.tools ?? []).flatMap((tool) => foreignKeys(tool.input_schema).map((at) => `${tool.name} ${at}`));

            assert.deepEqual(foreign, [], `tools with words outside JSON Schema:\n${foreign.join("\n")}`);
            assert.ok((body.tools ?? []).some((tool) => tool.name === "wiki_query"), "the wiki's tools are among them");
        }

        assert.match(JSON.stringify(sent[1]!.body), /five-six/, "the tool's result went back");

        // A million tokens in and out a request at the catalog's price: the session's two, and its title's, which counts
        // as the session's spend (`side-model.ts`).
        const usage = await app.harness.commit(async (tx) => JSON.parse(JSON.stringify((await tx.doc(UsageDoc, session)).models)) as Record<string, { cost: { input: number; output: number } }>, context);
        const ours = Object.entries(usage).filter(([key]) => key.includes(id));
        const total = ours.reduce((sum, [, each]) => sum + each.cost.input + each.cost.output, 0);

        assert.ok(ours.length > 0, `usage under ${id}: ${Object.keys(usage).join(", ")}`);
        assert.ok(Math.abs(total - calls.slice(from).length * (MODELS[id].input + MODELS[id].output)) < 0.01, `priced at the catalog's ${MODELS[id].input}/${MODELS[id].output}: ${total}`);
    });
}
