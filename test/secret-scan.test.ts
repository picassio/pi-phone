// Keys found by their shape (PP-578, pi-pocket's secret-scan.ts): a key someone pastes into a message, or a command
// prints, is hidden as [hidden <kind>] though no one saved it as a secret: in what Pi is sent, the transcript, bash's
// stream, and what the phone and push say. Ordinary text that shares a shape's start stays, as do examples and
// placeholders, a PEM header alone (code that names it), and the URLs PP-589 is about. Every key here is made as the
// test runs: this file holds none, so reading it shows nothing hidden.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { translator } from "../src/server/i18n.ts";
import { doingText } from "../src/server/progress.ts";
import { findSecrets, hideSecrets, secretTail } from "../src/server/secret-scan.ts";
import { Secrets } from "../src/server/secrets.ts";

/** `length` characters that look random, of `alphabet`, the same each run. */
function noise(seed: string, length: number, alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"): string {
    let out = "";

    for (let round = 0; out.length < length; round++) {
        for (const byte of createHash("sha512").update(`${seed}:${round}`).digest()) {
            out += alphabet[byte % alphabet.length];
        }
    }

    return out.slice(0, length);
}

/** Joined at run time, so no shape is in this file. */
const k = (...parts: string[]) => parts.join("");
const HEX = "0123456789abcdef";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const github = k("gh", "p_", noise("github", 36));
const jwt = k("ey", "J", noise("jwt header", 24), ".", "ey", "J", noise("jwt payload", 60), ".", noise("jwt signature", 43));
const pemLines = [...Array.from({ length: 6 }, (_, at) => noise(`pem ${at}`, 64, `${UPPER}abcdefghijklmnopqrstuvwxyz+/`)), noise("pem end", 22)];
const pem = (lines = pemLines, kind = "OPENSSH ") => k("-----BEGIN ", kind, "PRIVATE ", "KEY-----\n", lines.join("\n"), "\n-----END ", kind, "PRIVATE ", "KEY-----");

/** One key of each kind the scanner knows. */
const KEYS: [string, string][] = [
    ["github-token", github],
    ["github-token", k("github", "_pat_", noise("fine-grained", 22), "_", noise("fine-grained 2", 59))],
    ["anthropic-key", k("sk-", "ant-", "api03-", noise("anthropic", 93), "AA")],
    ["anthropic-key", k("sk-", "ant-", "oat01-", noise("claude oauth", 95))],
    ["openai-key", k("sk-", "proj-", noise("openai", 120))],
    ["openai-key", k("sk-", noise("openai legacy", 20), "T3Blbk", "FJ", noise("openai legacy 2", 20))],
    ["openrouter-key", k("sk-", "or-", "v1-", noise("openrouter", 64, HEX))],
    ["stripe-live-key", k("sk", "_live_", noise("stripe", 24))],
    ["slack-token", k("xo", "xb-", noise("slack 1", 12, "0123456789"), "-", noise("slack 2", 13, "0123456789"), "-", noise("slack 3", 24))],
    ["slack-webhook", k("https://hooks.", "slack.com/services/T", noise("team", 10, UPPER), "/B", noise("bot", 10, UPPER), "/", noise("hook", 24))],
    ["aws-access-key", k("AK", "IA", noise("aws", 16, UPPER))],
    ["google-api-key", k("AI", "za", noise("google", 35))],
    ["google-oauth-token", k("ya", "29.", noise("google oauth", 120))],
    ["sendgrid-key", k("SG", ".", noise("sendgrid 1", 22), ".", noise("sendgrid 2", 43))],
    ["npm-token", k("np", "m_", noise("npm", 36))],
    ["pypi-token", k("py", "pi-", "AgEI", noise("pypi", 80))],
    ["gitlab-token", k("gl", "pat-", noise("gitlab", 20))],
    ["huggingface-token", k("h", "f_", noise("huggingface", 34))],
    ["discord-webhook", k("https://discord", ".com/api/webhooks/", noise("discord id", 18, "0123456789"), "/", noise("discord token", 68))],
    ["digitalocean-token", k("do", "p_v1_", noise("digitalocean", 64, HEX))],
    ["linear-key", k("li", "n_api_", noise("linear", 40))],
    ["telegram-bot-token", k(noise("telegram id", 10, "123456789"), ":", "AA", noise("telegram", 33))],
    ["jwt", jwt],
    ["private-key", pem()],
];

test("each kind of key is found by its shape and hidden, in a sentence, a JSON string, or an assignment", () => {
    for (const [kind, key] of KEYS) {
        assert.equal(hideSecrets(`the key ${key} works`), `the key [hidden ${kind}] works`, kind);
        assert.equal(hideSecrets(`TOKEN="${key}"`), `TOKEN="[hidden ${kind}]"`, kind);
        assert.equal(hideSecrets(`{"token":${JSON.stringify(key)}}`), `{"token":"[hidden ${kind}]"}`, kind);
        assert.deepEqual(findSecrets(`a ${key}`).map((each) => each.kind), [kind], kind);
    }

    // Two keys in one text, and a key next to the Bearer word.
    assert.equal(hideSecrets(`${github}\nAuthorization: Bearer ${jwt}\n`), "[hidden github-token]\nAuthorization: Bearer [hidden jwt]\n");
});

test("ordinary text that shares a shape stays: URLs (PP-589), words, examples, placeholders, hashes, labels", () => {
    const ordinary = [
        'Get "https://api.github.com/repos/picassio/pi-phone/actions/runs": dial tcp: lookup api.github.com',
        "https://hooks.slack.com/services/ and https://discord.com/api/webhooks/ are where they go",
        "pip install scikit-learn; sk-learn, task-ant-api03-thing, desk-proj-plan, risk_live_feed",
        k("sk-", "ant-", "oat01-", "something-else-entirely"),
        k("sk-", "ant-", "api03-", "your-key-here-0000000000000000"),
        k("AK", "IAIOSFODNN7", "EXAMPLE"),
        k("gh", "p_", "x".repeat(36)),
        k("gh", "p_", "a".repeat(40)),
        k("xo", "xb-", "your-token-here"),
        // jwt.io's example token.
        k("ey", "JhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.", "ey", "JzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"),
        // A JWT without a signature, and a JSON header alone.
        k("ey", "J", noise("unsigned header", 20), ".", "ey", "J", noise("unsigned payload", 40), "."),
        k("data:application/json;base64,", "ey", "J", noise("data url", 80)),
        "commit 0755d1a7c3b1e2f4a5d6e7f8a9b0c1d2e3f4a5b6, id 8f14e45f-ceea-467a-9575-a1b2c3d4e5f6",
        "npm_config_cache=/tmp/npm hf_hub_download glpat- lin_api_ dop_v1_",
        "[secret GITHUB_TOKEN] [hidden github-token] [auth anthropic] [owner token]",
        noise("a base64 blob", 2000, `${UPPER}abcdefghijklmnopqrstuvwxyz+/`),
        // Code that names a private key's header, and docs that show its shape.
        k('if (text.startsWith("-----BEGIN ', "OPENSSH PRIVATE ", 'KEY-----")) {'),
        k("-----BEGIN ", "PRIVATE ", "KEY-----\n...\n-----END ", "PRIVATE ", "KEY-----"),
        k('const pem = "-----BEGIN ', "RSA PRIVATE ", 'KEY-----\\n" + body + "\\n-----END ', "RSA PRIVATE ", 'KEY-----";'),
        // Public keys and certificates are no secret.
        k("-----BEGIN ", "PUBLIC KEY-----\n", pemLines.join("\n"), "\n-----END PUBLIC KEY-----"),
        k("-----BEGIN ", "CERTIFICATE-----\n", pemLines.join("\n"), "\n-----END CERTIFICATE-----"),
    ];

    for (const text of ordinary) {
        assert.equal(hideSecrets(text), text, text.slice(0, 60));
    }
});

test("a private key: whole with its END, in a JSON string, cut off without its END; the text around it stays", () => {
    assert.equal(hideSecrets(`key:\n${pem()}\nnext line`), "key:\n[hidden private-key]\nnext line");
    assert.equal(hideSecrets(pem(pemLines, "RSA ")), "[hidden private-key]");
    assert.equal(hideSecrets(pem(pemLines, "")), "[hidden private-key]");

    // A service account's JSON: the key in one string, its line breaks written \n.
    const account = JSON.stringify({ type: "service_account", private_key: `${pem(pemLines, "")}\n`, client_email: "bot@project.iam.gserviceaccount.com" });

    assert.equal(hideSecrets(account), JSON.stringify({ type: "service_account", private_key: "[hidden private-key]\n", client_email: "bot@project.iam.gserviceaccount.com" }));

    // `head -c` that stops in the body: the header and the lines that came are hidden, no line of the body shows.
    const cut = pem().slice(0, 300);
    const shown = hideSecrets(`${cut}`);

    assert.equal(shown, "[hidden private-key]");
    assert.ok(pemLines.every((line) => !shown.includes(line.slice(0, 16))));
});

test("Secrets.redact hides keys by shape with no secrets saved; a saved secret keeps its name", () => {
    const secrets = new Secrets(mkdtempSync(join(root, "scan-")));

    assert.equal(secrets.redact(`token ${github}`), "token [hidden github-token]");
    assert.equal(secrets.redact(`token ${github}`, 7), "token [hidden github-token]");

    secrets.set("GITHUB_TOKEN", { value: github });
    assert.equal(secrets.redact(`token ${github} and ${jwt}`), "token [secret GITHUB_TOKEN] and [hidden jwt]");

    // A URL secret (PP-589): ordinary text with its host stays, beside a key found by its shape.
    secrets.set("WEBHOOK", { value: `https://api.example.net/v2/incidents/api/${noise("webhook", 40)}` });
    assert.equal(secrets.redact(`Get "https://api.github.com/repos/x" ${jwt}`), 'Get "https://api.github.com/repos/x" [hidden jwt]');
});

/** An environment whose command prints `pieces` one by one, on `stream`. */
const printing = (pieces: readonly string[], stream: "stdout" | "stderr" = "stdout") =>
    ({
        cwd: "/",
        exec: async (_command: unknown, options: { onOutput?: (text: string, context: unknown, info: { stream: string }) => void }) => {
            for (const piece of pieces) {
                options.onOutput?.(piece, context, { stream });
            }

            return { ok: true, value: { exitCode: 0 } };
        },
    }) as unknown as ExecutionEnv;

async function streamed(pieces: readonly string[]): Promise<{ seen: string; chunks: string[] }> {
    const secrets = new Secrets(mkdtempSync(join(root, "scan-stream-")));
    const chunks: string[] = [];

    await secrets.guard(printing(pieces), 3).exec("x", { onOutput: (text) => void chunks.push(text) }, context);

    return { seen: chunks.join(""), chunks };
}

test("bash's stream with no secrets saved: a key split across chunks is hidden whole, and ordinary output passes as it came", async () => {
    // A token in three pieces, its start cut short at a chunk's end.
    const token = await streamed(["clone with g", `${github.slice(1, 20)}`, `${github.slice(20)} done\n`]);

    assert.equal(token.seen, "clone with [hidden github-token] done\n");
    assert.ok(token.chunks.every((chunk) => !chunk.includes(github.slice(4, 16))), "no piece of it went out");

    // A private key as `cat` prints it, a line at a time.
    const lines = pem().split("\n").map((line) => `${line}\n`);
    const key = await streamed(["id_ed25519:\n", ...lines, "ok\n"]);

    assert.equal(key.seen, "id_ed25519:\n[hidden private-key]\nok\n");

    // A JWT whose second half comes in the next chunk.
    assert.equal((await streamed([`Bearer ${jwt.slice(0, 50)}`, `${jwt.slice(50)}\n`])).seen, "Bearer [hidden jwt]\n");

    // Ordinary output goes out as it comes, chunk by chunk; only an end that may start a key waits, until the end.
    const plain = await streamed(["building 1/3\n", "building 2/3\n", "done: 3 files, 0 errors\n"]);

    assert.deepEqual(plain.chunks, ["building 1/3\n", "building 2/3\n", "done: 3 files, 0 errors\n"]);
    assert.deepEqual((await streamed(["see gh", " for more\n"])).seen, "see gh for more\n");
    assert.equal(secretTail("progress 45%\r"), "progress 45%\r".length);
    assert.equal(secretTail("token gh"), "token ".length);
});

test("what the phone's notification says Pi does hides a key in a command it runs", () => {
    const said = doingText({ kind: "shell", command: `curl -H "Authorization: Bearer ${jwt}" https://api.example.com` } as never, translator("en"));

    assert.match(said, /^running curl -H "Authorization: Bearer \[hidden jwt\]"/);
    assert.ok(!said.includes(jwt.slice(0, 20)));
});

// In the app: a person's message, a tool's result, bash's output, and what the phone and push are told.
const notes = join(work, "scan-notes.txt");
const body = noise("printed by bash", 36);
const calls: Record<string, [string, Record<string, unknown>]> = {
    "read the notes": ["read", { path: notes }],
    // The key is made in the shell: the call holds no shape.
    "print a key": ["bash", { command: `printf 'clone: gh%s_%s\\n' p ${body}` }],
};
const requests: string[] = [];

const route: FauxResponseStep = (request) => {
    requests.push(JSON.stringify(request));

    const { role, text } = lastText(request as never);

    for (const [ask, [tool, args]] of Object.entries(calls)) {
        if (role === "user" && text.endsWith(ask)) {
            return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
        }
    }

    // Pi repeating a key it read in a picture, say: the phone must not show it.
    if (role === "user" && text.endsWith("say a key")) {
        return fauxAssistantMessage([fauxText(`I read ${github} on the screen`)]);
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : `heard: ${text}`)]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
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

test("a key pasted into a message is hidden before Pi gets it, and stays out of the transcript", async () => {
    const id = await newSession(app);
    const from = requests.length;
    const heard = await turn(id, `here is my token ${github} use it`);

    assert.match(heard, /heard: here is my token \[hidden github-token\] use it/);
    assert.ok(!(await modelTexts(app, id)).join("\n").includes(github), "not in the transcript");
    assert.ok(requests.slice(from).every((request) => !request.includes(github)), "not in any request");
});

test("a key in a tool's result, and in bash's output, is hidden in what Pi gets", async () => {
    const id = await newSession(app);

    mkdirSync(work, { recursive: true });
    writeFileSync(notes, `deploy key:\n${pem()}\nsession: ${jwt}\n`);

    const read = await turn(id, "read the notes");

    assert.match(read, /deploy key:.*\[hidden private-key\]/);
    assert.match(read, /session: \[hidden jwt\]/);

    const printed = await turn(id, "print a key");

    assert.match(printed, /clone: \[hidden github-token\]/);

    const transcript = (await modelTexts(app, id)).join("\n");

    for (const leak of [jwt, pemLines[2]!, k("gh", "p_", body)]) {
        assert.ok(!transcript.includes(leak.slice(0, 30)), "nothing of a key in the transcript");
    }
});

test("a key in Pi's last words is hidden in what the phone and push are told", async () => {
    const id = await newSession(app);
    const told: string[] = [];
    // This session's end: an earlier test's session may be told of late.
    const stop = app.phoneEvents.subscribe((event) => void (event.session === Number(id) && told.push(JSON.stringify(event))));

    try {
        await turn(id, "say a key");
        await until(() => told.some((event) => event.includes('"kind":"done"')), "the phone hears the run end");
    } finally {
        stop();
    }

    const done = told.find((event) => event.includes('"kind":"done"'));

    assert.ok(done !== undefined, "the phone heard the run end");
    assert.match(done, /I read \[hidden github-token\] on the screen/);
    assert.ok(!done.includes(github));
});

test("a ! command that holds a key found by its shape runs with it; its entry, output, Running now and Pi show [hidden <kind>], and nothing stores it", async () => {
    // A key of its own: other tests here leave theirs in the app's data (Pi's own words are not rewritten).
    const key = k("gh", "p_", noise("bang command", 36));
    const folder = mkdtempSync(join(root, "bang-"));
    const id = await newSession(app, folder);
    const shells = async () => (await app.transcripts.history(id, Number.MAX_SAFE_INTEGER)).filter((entry) => entry.kind === "shell");

    // A running one: what Running now (and so the progress notification) shows.
    const { taskId } = await app.shell.start(id, owner(app), { command: `printf '%s' ${key} > key.txt; echo "got $(cat key.txt)"; sleep 30` });

    await until(() => app.shell.printed(taskId) !== undefined, "the command's first output");
    assert.equal(await app.shell.describe(taskId as never), `printf '%s' [hidden github-token] > key.txt; echo "got $(cat key.txt)"; sleep 30`);
    assert.equal(app.shell.printed(taskId), "got [hidden github-token]\n");
    await app.shell.stop(id, owner(app), taskId);
    await until(async () => (await shells()).length === 1, "the stopped command's entry");

    // It ran with the key itself.
    assert.equal(readFileSync(join(folder, "key.txt"), "utf8"), key);

    await app.shell.start(id, owner(app), { command: `test "$(cat key.txt)" = ${key} && echo same: ${key}` });
    await until(async () => (await shells()).length === 2, "the second command's entry");
    const [stopped, done] = await shells();

    assert.equal(stopped?.kind === "shell" && stopped.output, "got [hidden github-token]\n");
    assert.equal(done?.kind === "shell" && done.command, "test \"$(cat key.txt)\" = [hidden github-token] && echo same: [hidden github-token]");
    assert.equal(done?.kind === "shell" && done.output, "same: [hidden github-token]\n");
    assert.equal(done?.kind === "shell" && done.code, 0);

    const seen = (await modelTexts(app, id)).join("\n");

    assert.match(seen, /Ran `test .* = \[hidden github-token\] && echo same: \[hidden github-token\]`/);
    assert.ok(!seen.includes(key), "Pi never gets the key");
    assert.ok(!JSON.stringify(await app.transcripts.history(id, Number.MAX_SAFE_INTEGER)).includes(key));

    // Nothing the app keeps on disk holds it: the task's input is the hidden command.
    const stored = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((each) => (each.isDirectory() ? stored(join(dir, each.name)) : each.isFile() ? [join(dir, each.name)] : []));
    const files = stored(join(root, "data"));

    assert.ok(files.some((file) => readFileSync(file).includes("[hidden github-token] > key.txt; echo")), "the task is stored there");
    assert.deepEqual(files.filter((file) => readFileSync(file).includes(key)), []);
    await assert.doesNotReject(app.shell.start(id, owner(app), { command: "echo https://api.github.com/repos" }));
});
