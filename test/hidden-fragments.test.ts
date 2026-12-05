// A cut-off part of a hidden value is hidden too (PP-582, a follow-up to PP-563): `head -c` that stops inside a token,
// `cut -c`, a token `fold` splits across lines, and a stream that ends inside one. Any part of 12 characters or more is
// hidden, unless it is only a well-known prefix (`sk-ant-oat01-`). And the key-store guard refuses a folder spelled with
// a variable, as best it can: the hiding is what holds when a command spells a path some other way.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { keyStoreRefusal } from "../src/server/extensions/secrets.ts";
import { HiddenValues } from "../src/server/hidden.ts";
import { Secrets } from "../src/server/secrets.ts";

const PREFIX = "sk-ant-oat01-";
/** A sign-in's tokens as Pi's auth.json holds them: a public prefix, then 86 characters that look random (the same each run). */
const noise = (seed: string) => createHash("sha512").update(seed).digest("base64url");
const access = `${PREFIX}${noise("PP-582 access")}`;
const refresh = `sk-ant-ort01-${noise("PP-582 refresh")}`;
const authJson = `${JSON.stringify({ anthropic: { type: "oauth", access, refresh, expires: 1767225600000 } }, null, 2)}\n`;

/** A part of `value` (`min` characters) that `text` shows, past its public prefix: none, when it is hidden. */
function leaked(text: string, value: string, prefix = 0, min = 5): string | undefined {
    for (let at = Math.max(0, prefix - min + 1); at + min <= value.length; at++) {
        if (text.includes(value.slice(at, at + min))) {
            return value.slice(at, at + min);
        }
    }

    return undefined;
}

function sessionSecrets(): { hidden: HiddenValues; secrets: Secrets } {
    const hidden = new HiddenValues();
    const secrets = new Secrets(mkdtempSync(join(root, "fragments-")), Date.now, () => {}, hidden);

    hidden.add({ value: access, label: "auth anthropic" });
    hidden.add({ value: refresh, label: "auth anthropic" });

    return { hidden, secrets };
}

/** What a command prints from a copy of auth.json. */
function run(program: string, args: string[]): string {
    const folder = mkdtempSync(join(root, "fragments-run-"));

    writeFileSync(join(folder, "auth.json"), authJson);

    return execFileSync(program, [...args, join(folder, "auth.json")], { encoding: "utf8" });
}

test("head -c that stops inside a token: the cut-off start is hidden, past the public prefix", () => {
    const { secrets } = sessionSecrets();
    const cutAt = authJson.indexOf(access) + PREFIX.length + 5;
    const shown = secrets.redact(run("head", ["-c", String(cutAt)]), 5);

    assert.equal(leaked(shown, access, PREFIX.length), undefined, shown);
    assert.match(shown, /"access": "\[auth anthropic\]$/);
});

test("cut -c1-40: each line's cut-off token is hidden", () => {
    const { secrets } = sessionSecrets();
    const shown = secrets.redact(run("cut", ["-c1-40"]), 5);

    assert.equal(leaked(shown, access, PREFIX.length), undefined, shown);
    assert.equal(leaked(shown, refresh, PREFIX.length), undefined, shown);
    assert.match(shown, /"access": "\[auth anthropic\]\n/);
});

test("fold -w 40: a token split across lines is hidden, its short pieces too", () => {
    const { secrets } = sessionSecrets();
    const shown = secrets.redact(run("fold", ["-w", "40"]), 5);

    assert.equal(leaked(shown, access, PREFIX.length), undefined, shown);
    assert.equal(leaked(shown, refresh, PREFIX.length), undefined, shown);
    // Each token is one region, line breaks and all: no short piece of it is left at a line's end or start.
    assert.match(shown.replaceAll("\n", ""), /"access": "\[auth anthropic\]",\s*"refresh": "\[auth anthropic\]",/, shown);
});

test("a part of a token in what tools give back, and a middle part, is hidden; its public prefix alone and other text stay", () => {
    const { hidden } = sessionSecrets();

    assert.equal(hidden.replace(`x ${access.slice(30, 50)} y`, 1), "x [auth anthropic] y");
    assert.equal(hidden.replace(`tail ${access.slice(-12)}`, 1), "tail [auth anthropic]");
    assert.equal(hidden.replace(`${PREFIX} and sk-ant-oat01-something-else-entirely`, 1), `${PREFIX} and sk-ant-oat01-something-else-entirely`);
    assert.equal(hidden.replace(`short ${access.slice(30, 41)}`, 1), `short ${access.slice(30, 41)}`, "11 characters are not matched alone");
});

/** Output as a command streams it, in `pieces`, through the session's guard: what goes out. */
async function streamed(secrets: Secrets, pieces: string[]): Promise<{ seen: string; seenAfter: string[] }> {
    const seenAfter: string[] = [];
    let seen = "";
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

    return { seen, seenAfter };
}

test("a stream whose chunk ends inside a token: the cut-off start, and a middle part split between chunks, are hidden", async () => {
    const { secrets } = sessionSecrets();
    // head -c streamed: the token's start ends a chunk, and the token never comes whole.
    const cutOff = await streamed(secrets, [`  "access": "${access.slice(0, PREFIX.length + 5)}`, `\n}\n`]);

    assert.equal(leaked(cutOff.seen, access, PREFIX.length), undefined, cutOff.seen);
    assert.equal(cutOff.seen, `  "access": "[auth anthropic]\n}\n`);

    // A middle part, split between two chunks: neither piece goes out before the next is known.
    const middle = await streamed(secrets, [`x ${access.slice(20, 40)}`, `${access.slice(40, 70)} y\n`]);

    assert.equal(leaked(middle.seen, access, PREFIX.length), undefined, middle.seen);
    assert.equal(middle.seen, "x [auth anthropic] y\n");
    assert.equal(middle.seenAfter[0], "x ", "ordinary output before it shows at once");
});

test("the key-store guard refuses Pi's folder spelled with a variable", () => {
    const where = { dataDir: "/home/me/.pi-pocket", home: "/home/me", cwd: "/home/me/work" };
    const refused = (command: string) => assert.match(keyStoreRefusal("bash", { command }, where) ?? "", /keeps its keys/, command);

    refused("H=$HOME; cd $H/.pi/agent && head -c 200 auth.json");
    refused('cat "${D}/.pi/agent/auth.json"');
    refused("X=~; jq . $X/.pi-pocket/config.json");
    assert.equal(keyStoreRefusal("bash", { command: "cd $PROJECT/src && cat config.json" }, where), undefined, "a project's own file");
});

// The app: a command the guard does not catch still shows no part of a sign-in's token, in what the model has.
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("head the sign-ins")) {
        const cutAt = authJson.indexOf(access) + PREFIX.length + 5;

        // The file's name spelled with a variable: neither the path nor the name is in the command.
        return fauxAssistantMessage(
            [fauxToolCall("bash", { command: `F=auth; head -c ${cutAt} ${process.env.PI_CODING_AGENT_DIR!}/$F.json` })],
            { stopReason: "toolUse" },
        );
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : `heard: ${text}`)]);
};

let app: App;

before(async () => {
    mkdirSync(process.env.PI_CODING_AGENT_DIR!, { recursive: true });
    writeFileSync(join(process.env.PI_CODING_AGENT_DIR!, "auth.json"), authJson);
    app = await openApp(scriptedModel(route), join(root, "fragments-app"));
});

after(async () => {
    await app?.close();
    cleanUp();
});

test("head -c of auth.json through a path the guard does not see: no part of the token past its prefix reaches the model", async () => {
    const id = await newSession(app);
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "please head the sign-ins", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    const transcript = (await modelTexts(app, id)).join("\n");

    // The transcript as JSON: its quotes are escaped.
    assert.match(transcript, /access\\": \\"\[auth anthropic\]/);
    assert.equal(leaked(transcript, access, PREFIX.length), undefined, transcript);
});
