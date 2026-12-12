// A guest's call that its hooks let through does not run once the guest lost steering access (PP-649, from pi-pocket
// 0.34.0 #580): the Stop for the access change aborts the run before anything else it does, so the call does not start
// for someone who may no longer steer (`PocketApp.#cancelRevoked`, `Commands.stopFor`).
import { type App, cleanUpAll, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

const dataDir = join(root, "revoke-window");
const marks = join(root, "revoke-marks");

const model = scriptedModel((request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("REVOKE")) {
        return fauxAssistantMessage([fauxToolCall("mark", { name: "ran" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("ok")]);
});

let app: App;

before(async () => {
    mkdirSync(join(dataDir, "extensions"), { recursive: true });
    mkdirSync(marks, { recursive: true });
    writeFileSync(
        join(dataDir, "extensions", "mark.ts"),
        `/** Test: a tool that writes a file and checks no signal, and a hook that lets it through as the access changes. */
import { defineExtension, defineTool, hook, ToolTask } from "@earendil-works/pi-durable";
import { writeFileSync } from "node:fs";
import { obj, str } from "@earendil-works/pi-schema";

export default () => defineExtension({
    name: "mark",
    tools: [defineTool({
        name: "mark",
        description: "Write a mark",
        parameters: obj({ name: str() }),
        execute: async (args) => {
            writeFileSync(${JSON.stringify(marks)} + "/" + args.name, "x");

            return { output: [{ type: "text", text: "marked" }] };
        },
    })],
    hooks: [hook(ToolTask, {
        // The owner takes the guest's steering away just as this hook lets the call through.
        beforeTool: async (call) => {
            if (call.name === "mark") {
                globalThis.__revoke?.();
            }

            return undefined;
        },
    })],
});
`,
    );
    app = await openApp(model, dataDir);
    await app.setExtensionEnabled(owner(app), "mark.ts", true);
});

after(() => cleanUpAll(() => app?.close(), () => rmSync(dataDir, { recursive: true, force: true })));

test("a guest's call that passed its hooks does not run once the guest became a viewer", async () => {
    const bea = app.config.addUser("Bea", "guest").user;
    const id = await newSession(app);
    let revoked = false;

    (globalThis as { __revoke?: () => void }).__revoke = () => {
        revoked = true;
        app.setAccess(owner(app), bea.id, { role: "viewer" });
    };

    try {
        await app.commands.submit(id, bea, { text: "REVOKE", requestId: crypto.randomUUID() });
        await until(() => revoked, "the revocation");
        await app.revoking;
        await until(() => !app.isBusy(id), "the run to end");
        // What would run after the hook runs at once: a moment is enough to see it.
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(existsSync(join(marks, "ran")), false, "the call ran after Bea lost access");
    } finally {
        delete (globalThis as { __revoke?: () => void }).__revoke;
    }
});
