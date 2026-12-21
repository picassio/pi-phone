// No site comes with the app (PP-679): site tools are general, and each site's pack (its signers' scripts and its
// tools) is the owner's own data. The app's code holds no preset, no site's signer, and no site's name.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const src = join(import.meta.dirname, "..", "src");

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);

        return statSync(path).isDirectory() ? files(path) : [path];
    });
}

test("no site comes with the app: no preset, and no site's name or signer in its code (PP-679)", () => {
    assert.equal(existsSync(join(src, "server", "sites", "presets.ts")), false, "no presets");
    assert.deepEqual(
        files(src).filter((path) => /bilibili|wbi_img|w_rid|mixin/i.test(readFileSync(path, "utf8"))),
        [],
        "no site's name or signature in the app's code",
    );
});
