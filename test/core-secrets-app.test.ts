// The app's own secrets in its sessions (PP-563; pi-pocket #308 by @0xSamman, e79a61f4, and Tanner Middleton's
// follow-ups ecc77ef8, 944f5e2c): the owner token, the push private key, and the keys in Pi's auth.json show as labels in
// what Pi's tools give back, in every session; the key-store guard keeps Pi's tools from their files; and a long hidden
// value does not hold back ordinary output as it streams. Only the app's own modules: these fail on the code before.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { keyStoreRefusal } from "../src/server/extensions/secrets.ts";
import { HiddenValues } from "../src/server/hidden.ts";
import { Secrets } from "../src/server/secrets.ts";

const where = { dataDir: "/home/me/.pi-pocket", home: "/home/me", cwd: "/home/me/work" };
const refused = (tool: string, args: Record<string, unknown>, at: typeof where & { agentDir?: string } = where) =>
    assert.match(keyStoreRefusal(tool, args, at) ?? "", /keeps its keys/, `${tool} ${JSON.stringify(args)}`);
const allowed = (tool: string, args: Record<string, unknown>) => assert.equal(keyStoreRefusal(tool, args, where), undefined, `${tool} ${JSON.stringify(args)}`);

test("the key-store guard keeps Pi's tools from the owner token's, the push keys' and Pi's sign-ins' files", () => {
    for (const file of ["/home/me/.pi-pocket/config.json", "~/.pi-pocket/web-push.json", "/home/me/.pi/agent/auth.json", "../.pi-pocket/config.json"]) {
        refused("read", { path: file });
        refused("write", { path: file, content: "{}" });
        refused("browser_upload", { index: 1, paths: [file] });
        refused("machine_copy", { from: file, to: "box:/tmp/" });
        refused("file_to_markdown", { path: file });
    }

    refused("bash", { command: "cat ~/.pi-pocket/config.json" });
    refused("bash", { command: "jq .privateKey /home/me/.pi-pocket/web-push.json" });
    refused("bash", { command: 'cat "$HOME/.pi/agent/auth.json"' });
    refused("bash", { command: "cat ${HOME}/.pi-pocket/config.json | head" });
    // The folder named, and the file by its name.
    refused("bash", { command: "cd ~/.pi-pocket && cat config.json" });
    refused("bash", { command: "cd /home/me/.pi/agent; grep -o access auth.json" });
    // Pi's folder where Pi says it is.
    refused("read", { path: "/data/agent/auth.json" }, { ...where, agentDir: "/data/agent" });

    // A project's own files, and the data folder's others, stay Pi's.
    allowed("read", { path: "/home/me/work/app/config.json" });
    allowed("bash", { command: "cat ~/work/app/config.json" });
    allowed("bash", { command: "ls ~/.pi-pocket/uploads && cat config.json" });
    allowed("bash", { command: "cd ~/.pi-pocket/uploads && ssh box uptime" });
    allowed("read", { path: "/home/me/.pi-pocket/uploads/auth.json" });
});

test("a long hidden value does not hold back ordinary output as it streams, and is still hidden across chunks", async () => {
    const hidden = new HiddenValues();
    const secrets = new Secrets(mkdtempSync(join(root, "core-stream-")), Date.now, () => {}, hidden);
    // A sign-in's access token (a JWT) is about 2,000 characters.
    const long = `eyJ${"a1B2c3D4".repeat(250)}`;

    hidden.add({ value: long, label: "auth openai-codex" });

    const seenAfter: string[] = [];
    let seen = "";
    const pieces = ["building 1 of 3\n", `token ${long.slice(0, 900)}`, `${long.slice(900)} done\n`];
    const env = {
        cwd: "/",
        exec: async (_command: unknown, options: { onOutput?: (text: string, context: unknown, info: { stream: "stdout" }) => void }) => {
            for (const piece of pieces) {
                options.onOutput?.(piece, context, { stream: "stdout" });
                seenAfter.push(seen);
            }

            return { ok: true, value: { exitCode: 0 } };
        },
    } as unknown as ExecutionEnv;

    await secrets.guard(env, 5).exec("x", { onOutput: (text) => (seen += text) }, context);

    assert.equal(seenAfter[0], "building 1 of 3\n", "ordinary output shows at once");
    assert.ok(!seenAfter.join("").includes(long.slice(0, 900)), "no piece of the value goes out before the rest is known");
    assert.equal(seen, "building 1 of 3\ntoken [auth openai-codex] done\n");
});

// The app: every session hides the app's own secrets in what tools give back, and Pi's tools cannot read their files.
const SIGN_IN_KEY = "zz-signin-key-0123456789";
const dataDir = join(root, "core-app");
let app: App;
let notes = "";

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    const calls: Record<string, [string, Record<string, unknown>]> = {
        "cat the notes": ["bash", { command: `cat ${notes}` }],
        "read the notes": ["read", { path: notes }],
        "read the config": ["read", { path: join(dataDir, "config.json") }],
        "cat the sign-ins": ["bash", { command: `cat ${join(process.env.PI_CODING_AGENT_DIR!, "auth.json")}` }],
    };

    for (const [ask, [tool, args]] of Object.entries(calls)) {
        if (role === "user" && text.endsWith(ask)) {
            return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
        }
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : `heard: ${text}`)]);
};

before(async () => {
    mkdirSync(process.env.PI_CODING_AGENT_DIR!, { recursive: true });
    writeFileSync(join(process.env.PI_CODING_AGENT_DIR!, "auth.json"), JSON.stringify({ "zz-test": { type: "api_key", key: SIGN_IN_KEY } }));
    app = await openApp(scriptedModel(route), dataDir);
});

after(async () => {
    await app?.close();
    cleanUp();
});

async function turn(id: Parameters<App["commands"]["submit"]>[0], text: string): Promise<string> {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    return (await modelTexts(app, id)).at(-1)!;
}

test("the owner token, the push private key and a sign-in's key show as labels in what Pi's tools give back, in every session", async () => {
    const ownerToken = app.config.ownerToken;

    // The push keys are made on first use, after the app opened: the next tool call finds them.
    app.webPush.publicKey();
    const pushKey = (JSON.parse(readFileSync(join(dataDir, "web-push.json"), "utf8")) as { privateKey: string }).privateKey;

    notes = join(work, "core-notes.txt");
    writeFileSync(notes, `login ${ownerToken}\npush ${pushKey}\nsign-in ${SIGN_IN_KEY}\n`);

    for (const ask of ["cat the notes", "read the notes"]) {
        const id = await newSession(app);
        const answer = await turn(id, ask);

        assert.match(answer, /login \[owner token\]/, ask);
        assert.match(answer, /push \[push private key\]/, ask);
        assert.match(answer, /sign-in \[auth zz-test\]/, ask);

        const transcript = (await modelTexts(app, id)).join("\n");

        for (const value of [ownerToken, pushKey, SIGN_IN_KEY]) {
            assert.ok(!transcript.includes(value), `${ask}: no value in what the model has`);
        }
    }
});

test("Pi's tools cannot read the owner token's file or Pi's sign-ins", async () => {
    const id = await newSession(app);

    assert.match(await turn(id, "read the config"), /keeps its keys/);
    assert.match(await turn(id, "cat the sign-ins"), /keeps its keys/);
});
