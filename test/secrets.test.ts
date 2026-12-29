// The owner's secrets: Pi uses them in bash by name and never sees their values. The store keeps values to itself, a
// command that names a secret runs with it, any output that holds a value shows [secret NAME], a person's pasted value
// is replaced before it is sent, and Pi asks for one through a hidden field, never the chat.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { namesIn, Secrets } from "../src/server/secrets.ts";
import { browserSecretNames, failedSaveStderr, redactToolResult } from "../src/server/extensions/secrets.ts";
import { appSettings } from "../src/server/settings-registry.ts";

const VALUE = "s3cr3t-value-0123456789";
const notes = join(work, "secret-notes.txt");
let told = "";

const calls: Record<string, [string, Record<string, unknown>]> = {
    "use the token": ["bash", { command: 'printf \'%s\' "$TEST_TOKEN" | wc -c; echo "token is $TEST_TOKEN"; echo "$TEST_TOKEN" | base64' }],
    "use the other one": ["bash", { command: 'echo "$ELSEWHERE_TOKEN"' }],
    // Pi's browser typing a secret by name (PP-32): the same folder rule, before the browser is touched.
    "type the other one": ["browser_type", { index: 2, secret: "ELSEWHERE_TOKEN" }],
    "read the notes": ["read", { path: notes }],
    // The secrets' own file: the key-store guard refuses it, whether or not values are hidden (PP-657).
    "read the store": ["read", { path: join(root, "data", "secrets.json") }],
    "ask for a key": ["secret_request", { name: "NEW_KEY", description: "The test service's key" }],
    "save a key": ["secret_save", { name: "MADE_KEY", command: "printf 'generated-%s-%s' abcdefgh 123", description: "made by a command" }],
    "list them": ["secrets_list", {}],
    "find the test one": ["secrets_list", { query: "test service" }],
    "find none": ["secrets_list", { query: "no such words" }],
    "save over the app's ssh": ["secret_save", { name: "SSH_MADE", command: "pi-ssh-fake devbox 'cat token'", description: "read over pi-ssh" }],
    // A command that fails after printing a token on stderr and half a value on stdout: both are made in the shell, so
    // this text holds neither; its stderr's words say why it failed.
    "save a failing key": [
        "secret_save",
        { name: "FAILED_KEY", command: "printf 'half-%s' $((4000+56)); printf 'token %s%s\\n' abcdef0123456789 $((10000+23)) >&2; echo 'op: not signed in' >&2; exit 3", description: "fails" },
    ],
    // The secret it names reaches the command, as in bash (PP-439): without it the command exits 9.
    "save from a secret": ["secret_save", { name: "FROM_TOKEN", command: 'test -n "$TEST_TOKEN" || exit 9; printf "from-env-%s-chars" "${#TEST_TOKEN}"', description: "made with a secret" }],
    "save from the other one": ["secret_save", { name: "FROM_ELSEWHERE", command: 'printf "%s" "$ELSEWHERE_TOKEN"', description: "not allowed here" }],
    // Declined: nothing runs, so the marker file is never made.
    "save with a marker": ["secret_save", { name: "MARKED_KEY", command: `touch ${join(work, "secret-save-ran")}; printf marked-value`, description: "leaves a mark" }],
    "save a long one": ["secret_save", { name: "LONG_KEY", command: `printf x # ${"y".repeat(1600)}`, description: "too long to show" }],
};
/** Every request the model was sent, whole: what reached it, besides the transcript. */
const requests: string[] = [];

const route: FauxResponseStep = (request) => {
    requests.push(JSON.stringify(request));

    for (const message of (request as { messages: { role: string; sections?: Record<string, string | null> }[] }).messages) {
        if (message.role === "system" && message.sections?.secrets) {
            told = message.sections.secrets;
        }
    }

    const { role, text } = lastText(request as never);

    for (const [ask, [tool, args]] of Object.entries(calls)) {
        if (role === "user" && text.endsWith(ask)) {
            return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
        }
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : `heard: ${text}`)]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
    app.secrets.set("TEST_TOKEN", { value: VALUE, description: "the test service" });
    app.secrets.set("ELSEWHERE_TOKEN", { value: "elsewhere-value-987654", folders: [join(root, "elsewhere")] });
});

after(async () => {
    await app?.close();
    cleanUp();
});

/** One turn as the owner; with `card`, the card it waits on is answered so (and its subject kept in `asked`). */
let asked: { tool: string; subject: string; reason: string } | undefined;

async function turn(id: Parameters<App["commands"]["submit"]>[0], text: string, card?: boolean): Promise<string> {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    if (card !== undefined) {
        await until(() => app.approvals.forConversation(id).length > 0, "the card");
        const request = app.approvals.forConversation(id)[0]!;

        asked = { tool: request.tool, subject: request.subject, reason: request.reason };
        await app.answerApproval(request.id, card, owner(app));
    }

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    return (await modelTexts(app, id)).at(-1)!;
}

test("a write that fails changes nothing, and a broken file's log line holds none of it (TannerMidd/pi-pocket-extensions#28)", () => {
    const dir = mkdtempSync(join(root, "secrets-write-"));
    const secrets = new Secrets(dir);

    secrets.set("KEPT_KEY", { value: "kept-value-1234" });
    // A folder where the file goes: every write fails.
    rmSync(join(dir, "secrets.json"));
    mkdirSync(join(dir, "secrets.json"));

    assert.throws(() => secrets.set("NEW_KEY", { value: "unsaved-value-5678" }));
    assert.equal(secrets.get("NEW_KEY"), undefined, "an unsaved secret is not kept");
    assert.deepEqual(secrets.environment(["NEW_KEY"], "/work"), {}, "nor given to commands");
    assert.throws(() => secrets.set("KEPT_KEY", { value: "changed-value-0000" }));
    assert.deepEqual(secrets.environment(["KEPT_KEY"], "/work"), { KEPT_KEY: "kept-value-1234" }, "a change unsaved is not made");
    assert.throws(() => secrets.remove("KEPT_KEY"));
    assert.ok(secrets.has("KEPT_KEY"), "a removal unsaved is not made");

    // A broken file holding a value: the log says so, without the parser's message, which quotes the file.
    const broken = mkdtempSync(join(root, "secrets-broken-"));
    const lines: string[] = [];

    writeFileSync(join(broken, "secrets.json"), '{"version":1,"secrets":{"A_KEY":{"value":"leaky-value-999" oops');
    new Secrets(broken, Date.now, (line) => {
        lines.push(line);
    });

    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /is not valid JSON; moved it to/);
    assert.ok(!lines[0]!.includes("leaky-value-999"), lines[0]!);
});

test("the store keeps values to itself, in a file only the app reads, and checks what it is given", () => {
    const dir = mkdtempSync(join(root, "secrets-"));
    const secrets = new Secrets(dir);

    secrets.set("API_KEY", { value: "abcdefgh12345", description: "x", folders: ["/work/a/"], machines: false });

    assert.deepEqual(Object.keys(secrets.get("API_KEY")!).sort(), ["ask", "createdAt", "description", "folders", "machines", "name", "updatedAt"]);
    assert.ok(!JSON.stringify(secrets.list()).includes("abcdefgh12345"));
    assert.equal(statSync(join(dir, "secrets.json")).mode & 0o777, 0o600);
    assert.equal(new Secrets(dir).environment(["API_KEY"], "/work/a/b")["API_KEY"], "abcdefgh12345", "it reloads");

    // Where it may be used: the folder and below, on the phone alone.
    assert.ok(secrets.allowed("API_KEY", "/work/a"));
    assert.ok(secrets.allowed("API_KEY", "/work/a/b"));
    assert.ok(!secrets.allowed("API_KEY", "/work/ab"));
    assert.ok(!secrets.allowed("API_KEY", "machine:m1:/work/a"));
    assert.deepEqual(secrets.environment(["API_KEY", "OTHER"], "/elsewhere"), {});

    assert.throws(() => secrets.set("lower", { value: "abcdefgh12345" }), /environment variable/);
    assert.throws(() => secrets.set("SHORT", { value: "abc" }), /shorter than 8/);
    assert.throws(() => secrets.set("NO_VALUE", {}), /needs a value/);

    // A change without a value keeps it.
    secrets.set("API_KEY", { description: "changed" });
    assert.equal(secrets.environment(["API_KEY"], "/work/a")["API_KEY"], "abcdefgh12345");
    assert.deepEqual(namesIn('echo "$API_KEY" ${OTHER} $3 \\$NOPE'), ["API_KEY", "OTHER", "NOPE"]);
});

test("output with a value, raw, base64, or URL-encoded, shows the name instead, even split across chunks", async () => {
    const secrets = new Secrets(mkdtempSync(join(root, "secrets-")));

    // A value with a random part: one of words alone is not hidden (PP-657).
    secrets.set("API_KEY", { value: "hunter2-Xq7vT9w-hunter2" });

    assert.equal(secrets.redact("a hunter2-Xq7vT9w-hunter2 b"), "a [secret API_KEY] b");
    assert.equal(secrets.redact(Buffer.from("hunter2-Xq7vT9w-hunter2").toString("base64")), "[secret API_KEY]");
    assert.equal(secrets.redact(encodeURIComponent("hunter2-Xq7vT9w-hunter2")), "[secret API_KEY]");

    // An environment whose command prints the value in three pieces.
    const pieces = ["start hunt", "er2-Xq7vT9w-hun", "ter2 end\n"];
    const env = {
        cwd: "/",
        exec: async (_command: unknown, options: { onOutput?: (text: string, context: unknown, info: { stream: "stdout" }) => void }) => {
            for (const piece of pieces) {
                options.onOutput?.(piece, context, { stream: "stdout" });
            }

            return { ok: true, value: { exitCode: 0 } };
        },
    } as unknown as ExecutionEnv;
    let seen = "";

    await secrets.guard(env).exec("x", { onOutput: (text) => (seen += text) }, context);

    assert.equal(seen, "start [secret API_KEY] end\n");
    assert.equal(secrets.guard(env), secrets.guard(env), "one guard per environment");
});

test("Pi uses a secret in bash by name: the command keeps the name, the output and transcript never show the value", async () => {
    const id = await newSession(app);
    const answer = await turn(id, "use the token");

    assert.match(answer, /\b23\b/, "the command had the value: 23 characters");
    assert.match(answer, /token is \[secret TEST_TOKEN\]/);
    assert.match(answer, /\[secret TEST_TOKEN\]/);

    const transcript = (await modelTexts(app, id)).join("\n");

    assert.ok(!transcript.includes(VALUE), "no value in what the model has");
    assert.ok(!transcript.includes(Buffer.from(`${VALUE}\n`).toString("base64").slice(0, 20)), "nor its base64");
    assert.match(transcript, /\$TEST_TOKEN/, "the call keeps the name");
    assert.ok(app.secrets.get("TEST_TOKEN")!.usedAt !== undefined, "its use is noted");
    // Secrets found with a tool (PP-276, the default): the prompt names none, so it does not change as secrets come.
    assert.match(told, /secrets_list/, "the prompt says how to find them");
    assert.doesNotMatch(told, /TEST_TOKEN|ELSEWHERE_TOKEN/, "and lists none");
});

test("secrets in the prompt (PP-276): found with secrets_list and its query by default, listed when the session says so", async () => {
    const id = await newSession(app);

    assert.match(await turn(id, "find the test one"), /\$TEST_TOKEN — the test service/);
    assert.match(await turn(id, "find none"), /None of the \d+ secrets here match \\?"no such words/);
    assert.doesNotMatch(told, /TEST_TOKEN/);

    await app.setContextPart(owner(app), "secrets", "list", id);
    await turn(id, "list them");
    assert.match(told, /\$TEST_TOKEN \(the test service\)/, "listed: the prompt names what it may use");
    assert.doesNotMatch(told, /ELSEWHERE_TOKEN/, "and not what it may not");

    await assert.rejects(app.setContextPart(owner(app), "secrets", "everything", id), /tool, list\. Or inherit/);
    await app.setContextPart(owner(app), "secrets", "inherit", id);
    assert.equal(app.contextPolicy(id).secrets, "tool");
});

test("a secret is refused outside its folders, and other tools' results are redacted too", async () => {
    const id = await newSession(app);

    assert.match(await turn(id, "use the other one"), /may not be used in this folder/);
    assert.match(await turn(id, "type the other one"), /\$ELSEWHERE_TOKEN may not be used in this folder/);

    mkdirSync(work, { recursive: true });
    writeFileSync(notes, `the key: ${VALUE}\n`);
    const read = await turn(id, "read the notes");

    assert.match(read, /the key: \[secret TEST_TOKEN\]/);
    assert.ok(!(await modelTexts(app, id)).join("\n").includes(VALUE));
    assert.match(await turn(id, "list them"), /\$TEST_TOKEN — the test service/);
});

test("a value someone pastes into a message is replaced by its name before it is sent", async () => {
    const id = await newSession(app);
    const heard = await turn(id, `here it is ${VALUE}`);

    assert.match(heard, /here it is \[secret TEST_TOKEN\]/);
    assert.ok(!(await modelTexts(app, id)).join("\n").includes(VALUE));
});

test("a value pasted into an edited message sent again is replaced by its name too (PP-92)", async () => {
    const id = await newSession(app);

    await turn(id, "first words");
    const entries = await (await app.conversation(id)).entries({}, 50, undefined, context);
    const user = entries.items.find((entry) => entry.kind === "pi.user")!;
    const { id: fork } = await app.commands.resend(id, owner(app), { entryId: Number(user.id), text: `edited with ${VALUE}` });

    const ofFork = async () => (await (await app.conversation(fork)).entries({}, 50, undefined, context)).items;

    await until(async () => (await ofFork()).some((entry) => entry.kind === "pi.assistant"), "the answer to the edit");
    const sent = JSON.stringify((await ofFork()).filter((entry) => entry.kind === "pi.user").map((entry) => entry.model));

    assert.match(sent, /edited with \[secret TEST_TOKEN\]/);
    assert.ok(!sent.includes(VALUE));
});

test("a tool's diagnostics are redacted with the rest of its result (PP-92)", () => {
    const redact = (text: string) => text.replaceAll(VALUE, "[secret TEST_TOKEN]");
    const result = redactToolResult(
        {
            output: [{ type: "text", text: `out ${VALUE}` }],
            diagnostics: [{ severity: "warn", message: `lint saw ${VALUE}`, code: "x1" }],
        } as never,
        redact,
    );

    assert.deepEqual(result.diagnostics, [{ severity: "warn", message: "lint saw [secret TEST_TOKEN]", code: "x1" }]);
    assert.ok(!JSON.stringify(result).includes(VALUE));
});

test("a secrets file that cannot be read is moved aside, and the app starts with no secrets (PP-92)", () => {
    const dir = mkdtempSync(join(root, "secrets-"));
    const lines: string[] = [];

    writeFileSync(join(dir, "secrets.json"), "{ not json");
    const secrets = new Secrets(dir, () => 1234, (line) => lines.push(line));

    assert.deepEqual(secrets.list(), []);
    assert.deepEqual(readdirSync(dir), ["secrets.json.broken-1234"]);
    assert.equal(readFileSync(join(dir, "secrets.json.broken-1234"), "utf8"), "{ not json", "kept as it was");
    assert.match(lines.join("\n"), /secrets\.json is not valid JSON; moved it to .*secrets\.json\.broken-1234/);

    // One without a "secrets" object, the same.
    writeFileSync(join(dir, "secrets.json"), "[]");
    assert.deepEqual(new Secrets(dir, () => 5678, (line) => lines.push(line)).list(), []);
    assert.match(lines.at(-1)!, /has no "secrets" object/);
});

test("Pi asks for a secret through a hidden field: the value goes to the store, never the chat", async () => {
    const id = await newSession(app);
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "ask for a key", requestId: crypto.randomUUID() });

    await until(() => app.approvals.forConversation(id).some((each) => each.form?.type === "secret"), "the request");
    const asked = app.approvals.forConversation(id).find((each) => each.form?.type === "secret")!;

    assert.equal(asked.form?.type === "secret" && asked.form.name, "NEW_KEY");
    await assert.rejects(app.answerApproval(asked.id, true, owner(app)), /type it into the card/);
    await assert.rejects(app.answerSecretRequest(asked.id, "short", owner(app)), /shorter than 8/);
    assert.ok(await app.answerSecretRequest(asked.id, "new-key-value-424242", owner(app)));

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);
    const transcript = (await modelTexts(app, id)).join("\n");

    assert.match(transcript, /Saved NEW_KEY\. Use it in bash as \$NEW_KEY/);
    assert.ok(!transcript.includes("new-key-value-424242"));
    assert.equal(app.secrets.get("NEW_KEY")?.description, "The test service's key");
    assert.deepEqual(app.secrets.environment(["NEW_KEY"], work), { NEW_KEY: "new-key-value-424242" });
});

test("secret_save asks the owner on a card with the whole command: declined, nothing runs; a command too long to show is refused before asking", async () => {
    const id = await newSession(app);
    const declined = await turn(id, "save with a marker", false);

    assert.equal(asked?.tool, "secret_save");
    assert.equal(asked?.subject, `touch ${join(work, "secret-save-ran")}; printf marked-value`, "the whole command");
    assert.match(asked?.reason ?? "", /save its output as \$MARKED_KEY: leaves a mark/);
    assert.match(declined, /declined: nothing ran, and nothing was saved/);
    assert.ok(!existsSync(join(work, "secret-save-ran")), "the command did not run");
    assert.equal(app.secrets.get("MARKED_KEY"), undefined);

    const long = await turn(id, "save a long one");

    assert.match(long, /The command is 1611 characters; the card that asks the owner shows at most 1,500/);
    assert.equal(app.approvals.forConversation(id).length, 0, "no card");
    assert.equal(app.secrets.get("LONG_KEY"), undefined);
});

test("secret_save keeps a command's output as a secret without showing it", async () => {
    const id = await newSession(app);
    const answer = await turn(id, "save a key", true);

    assert.match(answer, /Saved MADE_KEY \(22 characters\)/);
    assert.ok(!(await modelTexts(app, id)).join("\n").includes("generated-abcdefgh-123"));
    assert.deepEqual(app.secrets.environment(["MADE_KEY"], work), { MADE_KEY: "generated-abcdefgh-123" });
    assert.match(readFileSync(join(root, "data", "secrets.json"), "utf8"), /generated-abcdefgh-123/, "in the store's file");
});

test("secret_save says why a command failed, from its stderr, and never its stdout: a token it printed reaches neither Pi nor the transcript (PP-439)", async () => {
    const id = await newSession(app);
    const answer = await turn(id, "save a failing key", true);

    assert.match(answer, /The command failed \(exit 3\); nothing was saved\. Its standard output is not shown/);
    // The answer is the model's request as JSON: its line break written \n.
    assert.match(answer, /token \[hidden\]\\nop: not signed in/, "its stderr, the token hidden");

    for (const leaked of ["abcdef012345678910023", "half-4056"]) {
        assert.ok(!(await modelTexts(app, id)).join("\n").includes(leaked), `${leaked} not in the transcript`);
        assert.ok(!requests.some((each) => each.includes(leaked)), `${leaked} not in any model request`);
    }

    assert.equal(app.secrets.get("FAILED_KEY"), undefined);
});

test("secret_save gives its command the secrets it names, as bash does, and refuses one not allowed in the folder before asking (PP-439)", async () => {
    const id = await newSession(app);
    const answer = await turn(id, "save from a secret", true);

    assert.match(answer, /Saved FROM_TOKEN/);
    assert.deepEqual(app.secrets.environment(["FROM_TOKEN"], work), { FROM_TOKEN: `from-env-${VALUE.length}-chars` });

    const other = await newSession(app);
    const refused = await turn(other, "save from the other one");

    assert.match(refused, /\$ELSEWHERE_TOKEN may not be used in this folder.*Nothing ran/);
    assert.equal(app.approvals.forConversation(other).length, 0, "no card");
    assert.equal(app.secrets.get("FROM_ELSEWHERE"), undefined);
});

test("a failed secret_save's stderr: the half-written value, the secrets and token-shaped words are hidden, its words kept (PP-439)", () => {
    const redact = (text: string) => text.split(VALUE).join("[secret TEST_TOKEN]");

    assert.equal(failedSaveStderr(`bad ${VALUE} and partial-value-xyz\n`, "partial-value-xyz", redact), "bad [secret TEST_TOKEN] and [hidden]");
    assert.equal(failedSaveStderr("[ERROR] 2026/11/07 16:46:55 item njs4plazdwqzuo3rflzxqekgta not found\n", "", redact), "[ERROR] 2026/11/07 16:46:55 item [hidden] not found");
    assert.equal(failedSaveStderr("", "", redact), "");
    assert.equal(failedSaveStderr(`${"x ".repeat(2000)}end`, "", redact).length, 2001);
});

test("secret_save's command finds the app's tools, as bash does: pi-ssh's folder is on its PATH (PP-30)", async () => {
    // A stand-in for pi-ssh, in the folder pi-ssh lives in.
    const bin = join(app.machines.piSsh, "..");

    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pi-ssh-fake"), "#!/bin/sh\nprintf 'from-%s-%s' \"$1\" over-ssh\n", { mode: 0o755 });

    const id = await newSession(app);
    const answer = await turn(id, "save over the app's ssh", true);

    assert.match(answer, /Saved SSH_MADE/);
    assert.deepEqual(app.secrets.environment(["SSH_MADE"], work), { SSH_MADE: "from-devbox-over-ssh" });
});

test("hiding values in output is the owner's to turn off, for all sessions and for one; the key-store guard stays (PP-657)", async () => {
    const { settings } = appSettings(app);
    const setting = (id: string) => settings.find((each) => each.id === id)!;
    const off = await newSession(app);
    const kept = await newSession(app);

    try {
        assert.equal(await setting("secrets.redact").read(undefined), "on");
        await setting("secrets.redact").apply(owner(app), "off", undefined);
        await setting("sessions.redactSecrets").apply(owner(app), "on", String(kept));
        assert.equal(await setting("sessions.redactSecrets").read(String(kept)), "on");
        assert.equal(await setting("sessions.redactSecrets").read(String(off)), "inherit (off)");

        assert.match(await turn(off, "use the token"), new RegExp(`token is ${VALUE}`), "off: the value shows");
        assert.match(await turn(kept, "use the token"), /token is \[secret TEST_TOKEN\]/, "the session's own: hidden");
        assert.match(await turn(off, "read the store"), /keeps its keys/, "the store stays out of reach");
    } finally {
        await setting("secrets.redact").apply(owner(app), "on", undefined);
        await setting("sessions.redactSecrets").apply(owner(app), "inherit", String(kept));
    }

    assert.match(await turn(off, "use the token"), /token is \[secret TEST_TOKEN\]/, "on again");
});

test("Pi's browser names the secrets it types, for the folder and ask-first rules (PP-32)", async () => {
    assert.deepEqual(browserSecretNames("browser_type", { index: 3, secret: "LOGIN" }), { names: ["LOGIN"], subject: "Type [secret LOGIN] into [3]" });
    assert.equal(browserSecretNames("browser_type", { index: 3, text: "hello" }), undefined);
    assert.deepEqual(browserSecretNames("browser_run", { goal: "Sign in", values: { user: "tuan", password: { secret: "LOGIN" } } })?.names, ["LOGIN"]);
    assert.equal(browserSecretNames("browser_run", { goal: "Search", values: { q: "lamp" } }), undefined);
    assert.equal(browserSecretNames("bash", { command: "echo $LOGIN" }), undefined);
    // Pi's computer fills a field with a saved secret by name the same way (PP-178).
    assert.deepEqual(browserSecretNames("computer_act", { action: "type", index: 3, app: "Pi OCU Demo", secret: "LOGIN", replace: true }), {
        names: ["LOGIN"],
        subject: "Fill [secret LOGIN] into [3] of Pi OCU Demo on the computer",
    });
    assert.equal(browserSecretNames("computer_act", { action: "type", secret: "LOGIN" })?.subject, "Fill [secret LOGIN] into the field in focus on the computer");
    assert.equal(browserSecretNames("computer_act", { action: "type", label: "Password", secret: "LOGIN" })?.subject, 'Fill [secret LOGIN] into "Password" on the computer');
    assert.equal(browserSecretNames("computer_act", { action: "type", text: "hello" }), undefined);
});
