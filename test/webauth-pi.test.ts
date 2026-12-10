// Web account providers in Pi (PP-632): the loopback server registered as a provider in memory (no models.json, no
// process.env), and Pi's own OpenAI-compatible client streaming text and a tool call through it with the token; the
// site's browser in a folder of its own on the machine, which Pi's browser's scripts never touch.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { checkBrowserDir, launchScript, stopScript } from "../src/server/browser/machine-engine.ts";
import { CustomProviders } from "../src/server/custom-providers.ts";
import { Secrets } from "../src/server/secrets.ts";
import { webauthDir } from "../src/server/webauth/profiles.ts";
import { LoopbackServer } from "../src/server/webauth/server.ts";
import type { ChatEvent, ChatMessage } from "../src/server/webauth/types.ts";

test("Pi streams a web account's text and tool call through the loopback provider, its token given in memory only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "webauth-pi-"));
    const seen: ChatMessage[][] = [];
    const server = new LoopbackServer({
        models: () => [{ id: "gemini", owner: "webauth-gemini" }],
        chat: async function* (_model, messages): AsyncGenerator<ChatEvent> {
            seen.push([...messages]);
            yield { type: "text", text: "Reading " };
            yield { type: "text", text: "it." };
            yield { type: "tools", calls: [{ name: "read", arguments: { path: "a.txt" } }] };
        },
    });

    await server.start();

    try {
        const runtime = await ModelRuntime.create({
            modelsPath: join(dir, "models.json"),
            modelsStorePath: join(dir, "models-store.json"),
            authPath: join(dir, "auth.json"),
            refreshOnCreate: false,
        });
        const providers = new CustomProviders({
            secrets: new Secrets(dir),
            models: () => runtime,
            reload: async () => {},
            changed: () => {},
            log: () => {},
            file: () => join(dir, "models.json"),
            authFile: () => join(dir, "auth.json"),
        });

        await providers.registerLoopback("webauth-gemini", {
            name: "Gemini (web account)",
            baseUrl: server.baseUrl,
            token: server.token,
            models: [{ id: "gemini", name: "Gemini (web account)", contextWindow: 200_000, maxTokens: 32_768 }],
        });

        assert.equal(existsSync(join(dir, "models.json")), false, "nothing written to models.json");
        assert.ok(!Object.values(process.env).includes(server.token), "the token is in no environment variable");
        assert.deepEqual(providers.list(), [], "not listed with the owner's providers");
        await assert.rejects(
            providers.registerLoopback("webauth-x", { name: "x", baseUrl: "http://example.com:1/v1", token: server.token, models: [] }),
            /127\.0\.0\.1 only/,
        );

        const model = runtime.getModel("webauth-gemini", "gemini");

        assert.ok(model !== undefined, "Pi has webauth-gemini/gemini");

        const answer = await runtime.complete(model, {
            systemPrompt: "Be brief.",
            messages: [{ role: "user", content: "Read a.txt", timestamp: Date.now() }],
            tools: [{ name: "read", description: "Read a file.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } as never }],
        });

        assert.equal(answer.stopReason, "toolUse", answer.errorMessage ?? "");
        assert.deepEqual(
            answer.content.map((part) => (part.type === "text" ? ["text", part.text] : part.type === "toolCall" ? ["call", part.name, part.arguments] : [part.type])),
            [
                ["text", "Reading it."],
                ["call", "read", { path: "a.txt" }],
            ],
        );
        assert.equal(seen.length, 1);
        assert.deepEqual(
            seen[0]!.map((message) => message.role),
            ["system", "user"],
        );

        await providers.unregisterLoopback("webauth-gemini");
        assert.equal(runtime.getModel("webauth-gemini", "gemini"), undefined, "taken away");
    } finally {
        await server.stop();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a web account's Chrome has its own folder on the machine; Pi's browser's scripts stay as they were", () => {
    const dir = webauthDir("gemini");

    assert.equal(dir, ".pi/mobile/webauth/gemini");
    assert.match(launchScript({ mode: "window", dir, stealth: true }), /^P="\$HOME\/\.pi\/mobile\/webauth\/gemini"$/m);
    assert.match(launchScript({ mode: "window", dir }), /user-data-dir="\$P\/profile"/);
    assert.match(stopScript(dir), /^P="\$HOME\/\.pi\/mobile\/webauth\/gemini"$/m);
    assert.match(stopScript(dir), /-like "\*mobile\*webauth\*gemini\*profile\*"/);
    // Pi's browser's, as before.
    assert.match(launchScript(), /^P="\$HOME\/\.pi\/mobile\/browser"$/m);
    assert.match(stopScript(), /^P="\$HOME\/\.pi\/mobile\/browser"$/m);
    assert.match(stopScript(), /-like "\*mobile\*browser\*profile\*"/);
    assert.throws(() => checkBrowserDir(".pi/../etc"), /Not a browser folder/);
    assert.throws(() => checkBrowserDir("a b"), /Not a browser folder/);
});
