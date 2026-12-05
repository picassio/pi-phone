// The app's own secrets (PP-563; pi-pocket #308 by @0xSamman, e79a61f4, and Tanner Middleton's follow-ups): what
// CoreSecrets finds and hides. The app's sessions and the key-store guard: test/core-secrets-app.test.ts.
import { cleanUp, root } from "./helpers.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { authSecrets, CoreSecrets, MAX_RETIRED } from "../src/server/core-secrets.ts";
import { HiddenValues } from "../src/server/hidden.ts";

after(() => cleanUp());

test("CoreSecrets hides the owner token, the push private key and the sign-ins' keys, and a refreshed one's old value too", () => {
    const dataDir = mkdtempSync(join(root, "core-data-"));
    const agentDir = mkdtempSync(join(root, "core-agent-"));
    const hidden = new HiddenValues();
    const lines: string[] = [];
    let token = "owner-token-0123456789abcdef";
    const core = new CoreSecrets({ hidden, ownerToken: () => token, dataDir, agentDir, log: (line) => lines.push(line) });

    writeFileSync(join(dataDir, "web-push.json"), JSON.stringify({ publicKey: "BPublic-key-is-not-secret", privateKey: "push-private-key-abcdefgh", subscriptions: [] }));
    writeFileSync(
        join(agentDir, "auth.json"),
        JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat01-access-1111", refresh: "sk-ant-ort01-refresh-2222", expires: 1 }, openrouter: { type: "api_key", key: "sk-or-v1-key-3333" } }),
    );
    core.sync();

    const text = "token=owner-token-0123456789abcdef push=push-private-key-abcdefgh a=sk-ant-oat01-access-1111 r=sk-ant-ort01-refresh-2222 k=sk-or-v1-key-3333";

    // In every session: no session given when hidden.
    assert.equal(hidden.replace(text, 7), "token=[owner token] push=[push private key] a=[auth anthropic] r=[auth anthropic] k=[auth openrouter]");
    assert.equal(hidden.replace("BPublic-key-is-not-secret oauth api_key", 7), "BPublic-key-is-not-secret oauth api_key", "public parts and types stay");
    assert.deepEqual(core.labels(), ["auth anthropic", "auth openrouter", "owner token", "push private key"]);

    // A sign-in refreshed and the owner token rotated: the new values are hidden, and the old ones stay hidden.
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat01-access-NEW1", refresh: "sk-ant-ort01-refresh-2222" } }));
    token = "owner-token-rotated-9876543210";
    core.sync();
    assert.equal(
        hidden.replace("sk-ant-oat01-access-NEW1 sk-ant-oat01-access-1111 owner-token-rotated-9876543210 owner-token-0123456789abcdef", 3),
        "[auth anthropic] [auth anthropic] [owner token] [owner token]",
    );

    // A broken file: the log names it, never what it holds.
    writeFileSync(join(agentDir, "auth.json"), '{"x": {"key": "leaky-key-value-1234" oops');
    core.sync();
    assert.ok(lines.some((line) => line.includes("auth.json")));
    assert.ok(!lines.join("\n").includes("leaky-key-value-1234"));
});

test("old values are kept hidden up to a bound: a sign-in that keeps refreshing does not fill the list", () => {
    const dataDir = mkdtempSync(join(root, "core-data-"));
    const agentDir = mkdtempSync(join(root, "core-agent-"));
    const hidden = new HiddenValues();
    const core = new CoreSecrets({ hidden, ownerToken: () => "owner-token-0123456789abcdef", dataDir, agentDir, log: () => {} });

    // Tokens as random as real ones: no two share 12 characters in a row, so none is a part of another (PP-582).
    const token = (round: number) => `at-${createHash("sha256").update(String(round)).digest("hex").slice(0, 24)}`;

    for (let round = 0; round < MAX_RETIRED + 20; round++) {
        writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ x: { access: token(round) } }));
        core.sync();
    }

    // The owner token, the newest access token, and at most MAX_RETIRED old ones.
    assert.equal(hidden.for(1).length, 2 + MAX_RETIRED);
    assert.equal(hidden.replace(token(0), 1), token(0), "the oldest went");
    assert.equal(hidden.replace(token(MAX_RETIRED + 19), 1), "[auth x]");
});

test("authSecrets takes the strings under fields that name keys and tokens, and nothing else", () => {
    assert.deepEqual(
        authSecrets({ a: { type: "oauth", access: "A-1234567", refresh: "R-1234567", expires: 3, accountId: "acct" }, b: { type: "api_key", key: "K-1234567" }, c: { tokens: ["T1-123456", "T2-123456"] } }).map((each) => `${each.label}=${each.value}`),
        ["auth a=A-1234567", "auth a=R-1234567", "auth b=K-1234567", "auth c=T1-123456", "auth c=T2-123456"],
    );
    assert.deepEqual(authSecrets(null), []);
});
