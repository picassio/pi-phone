// A cut-off part of a hidden value is hidden too (PP-582, a follow-up to PP-563): `head -c` that stops inside a token,
// `cut -c`, a token `fold` splits across lines, and a stream that ends inside one. Any part of 12 characters or more is
// hidden, unless it is only a well-known prefix (`sk-ant-oat01-`), or for a URL or a header word (`Bearer `) reaches
// fewer than 8 characters past its public part (PP-589). A value with structure, a service account's JSON or a PEM key,
// is secret only in its secret values (PP-590). And the key-store guard refuses a folder spelled with
// a variable, as best it can: the hiding is what holds when a command spells a path some other way.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

// PP-589: a secret that is a URL shares its scheme, host and port, and the words its path starts with, with ordinary
// text (a gh error's api.github.com URL); a header word (`Bearer `) and a userinfo's user too. A part is hidden only
// when it reaches 8 characters past those.
const webhookToken = noise("PP-589 webhook").slice(0, 40);
const webhook = `https://api.squadcast.com/v2/incidents/api/${webhookToken}`;
const database = `postgres://user:${noise("PP-589 database").slice(0, 24)}@db.internal:5432/app`;
const bearer = `Bearer sk-ant-oat01-${noise("PP-589 bearer").slice(0, 40)}`;

function urlSecrets(): HiddenValues {
    const hidden = new HiddenValues();

    hidden.add({ value: webhook, label: "secret SQUADCAST_TA_AZMON_WEBHOOK" });
    hidden.add({ value: database, label: "secret DATABASE_URL" });
    hidden.add({ value: bearer, label: "secret AUTH_HEADER" });

    return hidden;
}

test("a URL secret's scheme, host and path words stay in ordinary text; its token's cut-off parts are hidden (PP-589)", () => {
    const hidden = urlSecrets();
    const ghError = 'error connecting to api.github.com\nGet "https://api.github.com/repos/acme/app/actions/runs/1": dial tcp: i/o timeout';

    assert.equal(hidden.replace(ghError, 1), ghError);
    assert.equal(hidden.replace("see https://api.squadcast.com/v2/incidents/api/ for the docs", 1), "see https://api.squadcast.com/v2/incidents/api/ for the docs");
    assert.equal(hidden.replace(`curl ${webhook.slice(0, -1)}`, 1), "curl [secret SQUADCAST_TA_AZMON_WEBHOOK]");
    // A cut-off start: the public part and 8 characters of the token; its end; a middle of the token.
    const publicLength = webhook.length - webhookToken.length;

    assert.equal(hidden.replace(`head ${webhook.slice(0, publicLength + 8)}\n`, 1), "head [secret SQUADCAST_TA_AZMON_WEBHOOK]\n");
    assert.equal(hidden.replace(`tail ${webhookToken.slice(-12)}`, 1), "tail [secret SQUADCAST_TA_AZMON_WEBHOOK]");
    assert.equal(hidden.replace(`mid ${webhookToken.slice(10, 22)} end`, 1), "mid [secret SQUADCAST_TA_AZMON_WEBHOOK] end");
    // Fewer than 8 characters of the token after its public part is not a part of it.
    assert.equal(hidden.replace(`${webhook.slice(0, publicLength + 5)}zzzz`, 1), `${webhook.slice(0, publicLength + 5)}zzzz`);
});

test("postgres:// with the same user, and a Bearer header with the same key prefix, stay; their secret parts are hidden (PP-589)", () => {
    const hidden = urlSecrets();

    assert.equal(hidden.replace("psql postgres://user@localhost:5432/test", 1), "psql postgres://user@localhost:5432/test");
    assert.equal(hidden.replace("Authorization: Bearer sk-ant-oat01-<your token>", 1), "Authorization: Bearer sk-ant-oat01-<your token>");
    assert.equal(hidden.replace(`dsn ${database.slice(0, 30)}`, 1), "dsn [secret DATABASE_URL]");
    assert.equal(hidden.replace(`h ${bearer.slice(0, 30)}`, 1), "h [secret AUTH_HEADER]");
});

// PP-590: a secret with structure, a service account's JSON or a PEM key, shares most of itself with ordinary text: its
// field names, `"type": "service_account"`, its URLs and email, the armor lines, and the DER start every key of its
// kind has. Only its secret values count, and a part must reach 8 characters into one. The keys are made as the test
// runs, and the armor is joined at run time: this file holds none.
const armor = (edge: "BEGIN" | "END", kind: string) => `-----${edge} ${kind}-----`;
const rsaKey = () => generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const pkcs8 = rsaKey();
/** A PEM key's body lines. */
const bodyLines = (pem: string) => pem.trim().split("\n").slice(1, -1);
/** How much of a 2048-bit RSA key's PKCS#8 body every such key starts with: 37 bytes of DER, 48 base64 characters. */
const SHARED = 48;
const account = `${JSON.stringify(
    {
        type: "service_account",
        project_id: "zh-gchat-demo",
        private_key_id: createHash("sha1").update("PP-590 key id").digest("hex"),
        private_key: pkcs8,
        client_email: "bot@zh-gchat-demo.iam.gserviceaccount.com",
        client_id: "10".concat(String(BigInt(`0x${createHash("sha1").update("PP-590 client").digest("hex").slice(0, 15)}`)).padStart(19, "0")),
        auth_uri: "https://accounts.google.com/o/oauth2/auth",
        token_uri: "https://oauth2.googleapis.com/token",
        auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
        client_x509_cert_url: "https://www.googleapis.com/robot/v1/metadata/x509/bot%40zh-gchat-demo.iam.gserviceaccount.com",
        universe_domain: "googleapis.com",
    },
    null,
    2,
)}\n`;
const fields = JSON.parse(account) as Record<string, string>;

function structuredSecrets(): HiddenValues {
    const hidden = new HiddenValues();

    hidden.add({ value: account, label: "secret SA_KEY" });

    return hidden;
}

test("a service account's JSON as a secret: its names, type, email, URLs, armor and DER start stay in ordinary text (PP-590)", () => {
    const hidden = structuredSecrets();
    const other = rsaKey();
    const ordinary = [
        '{"type": "service_account", "project_id": "other"}',
        `{\n  "type": "service_account",\n  "project_id": "zh-gchat-demo",\n  "private_key_id": "`,
        // PP-590's own title, as the board showed it garbled.
        `A secret that is JSON or a PEM key hides ordinary text: "service_account", "project_id": and "${armor("BEGIN", "PRIVATE KEY").slice(0, 12)}" become [secret …]`,
        `if (pem.startsWith("${armor("BEGIN", "PRIVATE KEY")}")) { /* service_account */ }`,
        `gcloud iam service-accounts list: ${fields.client_email} enabled`,
        `POST ${fields.token_uri} 200, then GET ${fields.client_x509_cert_url}`,
        // Another key's public half, and another private key: the same armor and DER start, other bits.
        generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }) as string,
        other,
        JSON.stringify({ private_key: other }),
        `${bodyLines(pkcs8)[0]!.slice(0, SHARED)} is how every such key starts`,
    ];

    for (const text of ordinary) {
        assert.equal(hidden.replace(text, 1), text, text.slice(0, 60));
    }
});

test("a service account's JSON as a secret: its key's body cut off, a middle part, its key id and client id are hidden (PP-590)", () => {
    const hidden = structuredSecrets();
    const lines = bodyLines(pkcs8);
    const noLine = (shown: string) => {
        lines.forEach((line, at) => assert.equal(leaked(shown, line, at === 0 ? SHARED : 0, 12), undefined, shown));
    };

    // head -c of the file, stopping 200 characters into the key: its body lines as JSON writes them, `\n` between.
    const escaped = JSON.stringify(pkcs8).slice(1, -1);
    const headC = hidden.replace(account.slice(0, account.indexOf(escaped) + escaped.indexOf(lines[0]!) + 200), 1);

    noLine(headC);
    assert.match(headC, /"private_key": "-----BEGIN PRIVATE KEY-----\\n\[secret SA_KEY\]$/);

    // jq -r .private_key | head -c 600: the armor line stays, each body line is hidden.
    const jq = hidden.replace(pkcs8.slice(0, 600), 1);

    noLine(jq);
    assert.ok(jq.startsWith(`${armor("BEGIN", "PRIVATE KEY")}\n[secret SA_KEY]\n[secret SA_KEY]\n`), jq.slice(0, 80));

    // A middle part of 12; the key id and the client id alone.
    assert.equal(hidden.replace(`x ${lines[5]!.slice(20, 32)} y`, 1), "x [secret SA_KEY] y");
    assert.equal(hidden.replace(`id ${fields.private_key_id}`, 1), "id [secret SA_KEY]");
    assert.equal(hidden.replace(`client ${fields.client_id}\n`, 1), "client [secret SA_KEY]\n");

    // A part must reach 8 characters past the start every such key shares.
    assert.equal(hidden.replace(`k ${lines[0]!.slice(0, SHARED + 7)}`, 1), `k ${lines[0]!.slice(0, SHARED + 7)}`);
    assert.equal(hidden.replace(`k ${lines[0]!.slice(0, SHARED + 8)}`, 1), "k [secret SA_KEY]");
});

test("a PEM key as a secret (EC, Ed25519, OpenSSH): its armor and the start its kind shares stay; its body is hidden (PP-590)", (t) => {
    const keys: [string, () => string][] = [
        ["EC PRIVATE KEY", () => generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "sec1", format: "pem" }) as string],
        ["PRIVATE KEY", () => generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string],
    ];

    try {
        execFileSync("ssh-keygen", ["-V"], { stdio: "ignore" });
        keys.push([
            "OPENSSH PRIVATE KEY",
            () => {
                const file = join(mkdtempSync(join(root, "openssh-")), "id");

                execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file], { stdio: "ignore" });

                return readFileSync(file, "utf8");
            },
        ]);
    } catch {
        t.diagnostic("no ssh-keygen: OpenSSH keys not tried");
    }

    for (const [kind, make] of keys) {
        const key = make();
        const other = make();
        const hidden = new HiddenValues();

        hidden.add({ value: key, label: "secret DEPLOY_KEY" });

        for (const text of [other, `${armor("BEGIN", kind)}\n...\n${armor("END", kind)}`, `grep -l "${armor("BEGIN", kind)}" ~/.ssh/*`]) {
            assert.equal(hidden.replace(text, 1), text, `${kind}: ${text.slice(0, 40)}`);
        }

        // Cut off a character before its END (an Ed25519 key is one line, its first 20 characters what every one has).
        const last = bodyLines(key).at(-1)!;
        const cut = hidden.replace(key.slice(0, key.indexOf(last) + last.length - 1), 1);

        assert.ok(cut.startsWith(`${armor("BEGIN", kind)}\n`), `${kind}: ${cut.slice(0, 40)}`);
        assert.ok(cut.endsWith("[secret DEPLOY_KEY]"), `${kind}: ${cut.slice(-40)}`);
        assert.equal(leaked(cut, last.slice(-25, -1), 0, 12), undefined, kind);
    }
});

test("an owner's saved service account: Secrets.redact and bash's stream leave ordinary text and hide the key (PP-590)", async () => {
    const secrets = new Secrets(mkdtempSync(join(root, "fragments-sa-")));
    const title = `"service_account", "project_id": and "${armor("BEGIN", "PRIVATE KEY").slice(0, 12)}"`;

    // A saved secret is one line: the JSON as one line, its key's line breaks written `\n`.
    const oneLine = JSON.stringify(fields);

    secrets.set("SA_KEY", { value: oneLine });
    assert.equal(secrets.redact(title), title);
    assert.equal(secrets.redact(`cat key.json\n${oneLine}\n`), "cat key.json\n[secret SA_KEY]\n");
    // head -c that stops in the key's id: what comes before it shows.
    const id = oneLine.indexOf(fields.private_key_id!);

    assert.equal(secrets.redact(`head\n${oneLine.slice(0, id + 20)}`), `head\n${oneLine.slice(0, id)}[secret SA_KEY]`);

    // Its base64 and URL-encoded forms are hidden as its value is: another account's JSON in them stays, a cut-off part
    // of the key is hidden.
    const otherAccount = JSON.stringify({ type: "service_account", project_id: "zh-gchat-demo", private_key_id: "0".repeat(40) });
    const base64 = Buffer.from(oneLine).toString("base64");

    for (const text of [Buffer.from(otherAccount).toString("base64"), encodeURIComponent(otherAccount)]) {
        assert.equal(secrets.redact(text), text);
    }

    // The key's id, then its body: what is between shows.
    assert.match(secrets.redact(`data: ${base64.slice(0, 1200)}`), /^data: eyJ0eXBlIjoi[A-Za-z0-9+/]+\[secret SA_KEY\][A-Za-z0-9+/]{40,}\[secret SA_KEY\]$/);
    assert.match(secrets.redact(`q=${encodeURIComponent(oneLine).slice(0, 900)}`), /^q=%7B%22type%22%3A%22service_account%22.*\[secret SA_KEY\]$/);

    const lines = bodyLines(pkcs8);
    const { seen } = await streamed(secrets, [`${title}\n${armor("BEGIN", "PRIVATE KEY")}\n${lines[0]}\n${lines[1]!.slice(0, 30)}`, `${lines[1]!.slice(30)}\n`]);

    assert.equal(seen, `${title}\n${armor("BEGIN", "PRIVATE KEY")}\n[secret SA_KEY]\n[secret SA_KEY]\n`);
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
