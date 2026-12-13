// Secrets hide only what can be told apart from ordinary text (PP-657). A value that is an address, words or short (a
// Google domain, the gcloud sign-in link's start) is kept and used but not hidden, and says why; a value is hidden only
// where it stands alone as a token, and a part of it only where the part looks random; and the owner can turn hiding
// off. Before, a secret holding a Google address replaced every Google URL in output, and the pieces of a URL's base64.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { Secrets } from "../src/server/secrets.ts";

// Values made of pieces, so no line here is one.
const DOMAIN = ["oauth2", "googleapis", "com"].join(".");
const SIGN_IN = ["https:", "", "accounts.google.com", "o", "oauth2", "auth"].join("/");
/** A command that holds a random code among Google addresses, as Chrome Remote Desktop's sign-in does. */
const CODE = ["4/0AVGzR1BkXq9", "Lr2mT7wPzYv3Nc8dEaFh"].join("");
const COMMAND = `DISPLAY= /opt/google/chrome-remote-desktop/start-host --code="${CODE}" --redirect-url="https://remotedesktop.google.com/_/oauthredirect" --name=$(hostname)`;
/** A token of 12 characters, part random (35 bits): as short as a hidden value may be. */
const TOKEN = ["kept4X", "q9vTzw"].join("");
/** A longer one. */
const LONG = ["Zq8Rw9Vu0Ts1Pq2O", "n3Mk4Jl5Hy6Gx7Fw"].join("");

function store(values: Record<string, string>): Secrets {
    const secrets = new Secrets(mkdtempSync(join(tmpdir(), "pp657-")));

    for (const [name, value] of Object.entries(values)) {
        secrets.set(name, { value });
    }

    return secrets;
}

/** What a command's output looks like through the guard, printed in these pieces. */
async function streamed(secrets: Secrets, pieces: string[]): Promise<string> {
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

    return seen;
}

test("a secret whose value is a Google domain or sign-in link hides no Google URL, and its card says why", () => {
    const secrets = store({ DOMAIN_KEY: DOMAIN, SIGN_IN_KEY: SIGN_IN });
    const text = [
        `POST https://${DOMAIN}/token`,
        `Open ${SIGN_IN}?client_id=32555940559.apps.googleusercontent.com&redirect_uri=http%3A%2F%2Flocalhost%3A8085%2F&scope=openid`,
        "https://places.googleapis.com/v1/places:searchText https://play.google.com/store/apps/details?id=io.piphone",
    ].join("\n");

    assert.equal(secrets.redact(text), text, "every URL shows");
    assert.equal(secrets.unhidden("DOMAIN_KEY"), "address");
    assert.equal(secrets.unhidden("SIGN_IN_KEY"), "address");
    assert.deepEqual(secrets.environment(["DOMAIN_KEY"], "/"), { DOMAIN_KEY: DOMAIN }, "it is still used");
});

test("values that look like ordinary text are kept but not hidden: short, a path or words; a random token is hidden", () => {
    const secrets = store({ SHORT: "Xk3J9x2M8q", PATH: "/opt/google/chrome-remote-desktop/start-host", WORDS: "my-google-project-name", REAL: TOKEN });

    assert.equal(secrets.unhidden("SHORT"), "short");
    assert.equal(secrets.unhidden("PATH"), "words");
    assert.equal(secrets.unhidden("WORDS"), "words");
    assert.equal(secrets.unhidden("REAL"), undefined);
    assert.equal(secrets.redact("run /opt/google/chrome-remote-desktop/start-host for my-google-project-name"), "run /opt/google/chrome-remote-desktop/start-host for my-google-project-name");
    assert.equal(secrets.redact(`key ${TOKEN}`), "key [secret REAL]");
});

test("a value with a random code among addresses: its code is hidden, its addresses' pieces nowhere else", () => {
    const secrets = store({ COMMAND_KEY: COMMAND });
    const text = "see https://www.google.com/maps and /opt/google/chrome-remote-desktop/ docs, https://remotedesktop.google.com/_/oauthredirect";

    assert.equal(secrets.unhidden("COMMAND_KEY"), undefined, "the code makes it a secret");
    assert.equal(secrets.redact(text), text, "addresses show");
    assert.equal(secrets.redact(`code: ${CODE.slice(0, 22)}`), "code: [secret COMMAND_KEY]", "a part of the code is hidden");
    assert.equal(secrets.redact(`run ${COMMAND}`), "run [secret COMMAND_KEY]");
});

test("the base64 of a long URL is not hidden piece by piece", () => {
    const secrets = store({ SIGN_IN_KEY: SIGN_IN, COMMAND_KEY: COMMAND });
    const encoded = [
        Buffer.from(`${SIGN_IN}?client_id=32555940559.apps.googleusercontent.com&scope=openid`).toString("base64"),
        Buffer.from("https://remotedesktop.google.com/_/oauthredirect?state=abc").toString("base64"),
        Buffer.from("xx /opt/google/chrome-remote-desktop/start-host --help").toString("base64url"),
    ].join("\n");

    assert.equal(secrets.redact(encoded), encoded);
});

test("a token is hidden where it stands alone, and not inside a longer token", () => {
    const secrets = store({ TOKEN_KEY: TOKEN });
    const hidden = "[secret TOKEN_KEY]";
    const base64 = Buffer.from(TOKEN).toString("base64");

    for (const [text, shown] of [
        [`Authorization: Bearer ${TOKEN}`, `Authorization: Bearer ${hidden}`],
        [`GET /v1?key=${TOKEN}&alt=json`, `GET /v1?key=${hidden}&alt=json`],
        [`{"token":"${TOKEN}"}`, `{"token":"${hidden}"}`],
        [`${TOKEN}\nnext line`, `${hidden}\nnext line`],
        [`last ${TOKEN}`, `last ${hidden}`],
        [`/path/${TOKEN}/more`, `/path/${hidden}/more`],
        [`basic ${base64}.`, `basic ${hidden}.`],
        [`q=%22${TOKEN}%22`, `q=%22${hidden}%22`],
        [`"line\\n${TOKEN}"`, `"line\\n${hidden}"`],
    ] as [string, string][]) {
        assert.equal(secrets.redact(text), shown, text);
    }

    // A piece of a longer token, raw or base64: another token that only holds the same characters.
    for (const text of [`x${TOKEN}`, `${TOKEN}y`, `id_${TOKEN}`, `${TOKEN}-2`, `A${base64}B`, `/${base64}+`]) {
        assert.equal(secrets.redact(text), text, text);
    }
});

test("inside a longer token, a long random part is hidden (no text holds it by chance), a short one not", () => {
    const secrets = store({ LONG_KEY: LONG, TOKEN_KEY: TOKEN });

    assert.equal(secrets.redact(`prefix${TOKEN}`), `prefix${TOKEN}`);
    assert.equal(secrets.redact(`prefix${LONG}`), "prefix[secret LONG_KEY]");
    assert.doesNotMatch(secrets.redact(Buffer.from(`${LONG}\n`).toString("base64")), new RegExp(Buffer.from(LONG).toString("base64").slice(0, 16)), "echo $TOKEN | base64");
});

test("a stream hides a token cut across pieces, and waits for the next piece to tell whether one stands alone", async () => {
    const secrets = store({ TOKEN_KEY: TOKEN });

    assert.equal(await streamed(secrets, ["auth: Bearer ", TOKEN.slice(0, 5), `${TOKEN.slice(5)}\n`]), "auth: Bearer [secret TOKEN_KEY]\n");
    assert.equal(await streamed(secrets, [`id=${TOKEN}`, "\n"]), "id=[secret TOKEN_KEY]\n", "ends with a piece, then a line break");
    assert.equal(await streamed(secrets, [`id=${TOKEN}`]), "id=[secret TOKEN_KEY]", "the end of the output stands alone");
    assert.equal(await streamed(secrets, [`id=${TOKEN}`, "abc\n"]), `id=${TOKEN}abc\n`, "the next piece goes on with it");
    assert.equal(await streamed(secrets, [`data${TOKEN.slice(0, 5)}`, `${TOKEN.slice(5)} end`]), `data${TOKEN} end`, "what was sent before goes on with it");
    assert.equal(await streamed(secrets, ["see https://www.goo", "gle.com/maps\n"]), "see https://www.google.com/maps\n");
});

test("with hiding turned off, no saved value is hidden; keys found by their shape still are", async () => {
    const secrets = store({ TOKEN_KEY: TOKEN });
    const github = `ghp_${"aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5"}`;

    secrets.redacting = (id) => id !== 7;

    assert.equal(secrets.redact(`a ${TOKEN} b`, 7), `a ${TOKEN} b`, "the session turned it off");
    assert.equal(secrets.redact(`a ${TOKEN} b`, 8), "a [secret TOKEN_KEY] b", "another session did not");
    assert.match(secrets.redact(`key ${github}`, 7), /\[hidden github/, "a key by its shape");
    assert.equal(await streamed(secrets, [`${TOKEN}\n`]), "[secret TOKEN_KEY]\n");

    secrets.redacting = () => false;

    assert.equal(secrets.redact(`a ${TOKEN} b`), `a ${TOKEN} b`);
    assert.equal(await streamed(secrets, [`${TOKEN}\n`]), `${TOKEN}\n`);
});
