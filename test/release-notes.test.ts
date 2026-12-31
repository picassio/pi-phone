import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { releaseNotes } from "../scripts/release-notes.ts";
import { buildNumber, releaseOrder, staleReleases } from "../scripts/releases.ts";

test("release notes group the commits as their prefixes say, with the comparison", () => {
    const notes = releaseNotes(
        [
            { sha: "c3", subject: "fix(machines): a Windows machine's terminal through Windows' own sshd" },
            { sha: "c2", subject: "feat(people): Signed in now: the owner sees every open tab" },
            { sha: "c1", subject: "docs: release notes" },
            { sha: "c0", subject: "Merge branch 'x'" },
        ],
        { repo: "picassio/pi-phone", sha: "c3", previous: "build-104" },
    );

    assert.equal(
        notes,
        [
            "## New",
            "",
            "- **people:** Signed in now: the owner sees every open tab",
            "",
            "## Fixes",
            "",
            "- **machines:** A Windows machine's terminal through Windows' own sshd",
            "",
            "## Other changes",
            "",
            "- Release notes",
            "",
            "All changes since build-104: https://github.com/picassio/pi-phone/compare/build-104...c3",
            "",
        ].join("\n"),
    );
    assert.match(releaseNotes([], { repo: "a/b", sha: "c9" }), /^No changes since the previous release\.\n\nCommit c9\.\n$/);
});

test("a commit with a Thanks: trailer credits them on its line, from git's own log", () => {
    const notes = releaseNotes(
        [{ sha: "c4", subject: "feat(assistant): pi-phone is the phone's assistant", thanks: "@yichan002, #3" }],
        { repo: "picassio/pi-phone", sha: "c4" },
    );

    assert.match(notes, /^## New\n\n- \*\*assistant:\*\* Pi-phone is the phone's assistant \(thanks @yichan002, #3\)\n/);

    // The trailer as the release job reads it: a commit in a scratch repository, through the script.
    const repo = mkdtempSync(join(tmpdir(), "notes-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });

    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "feat(assistant): the side key's sheet\n\nThe sheet.\n\nThanks: @yichan002, #3");
    git("commit", "-q", "--allow-empty", "-m", "fix(web): a plain one");

    const out = execFileSync("node", [join(import.meta.dirname, "../scripts/release-notes.ts"), "a/b", "HEAD"], { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: process.env.PATH ?? "", GH_TOKEN: "" } });

    assert.match(out, /- \*\*assistant:\*\* The side key's sheet \(thanks @yichan002, #3\)/);
    assert.match(out, /- \*\*web:\*\* A plain one\n/);
});

// PP-734: build-666, build-667 and build-668 ran together; 667 was released, then 666 became Latest, and 668's notes
// failed on build-666, which its checkout lacked.
test("releases go by build number: the previous one below, a build already passed is not released", () => {
    assert.equal(buildNumber("build-668"), 668);
    assert.equal(buildNumber("v1.0"), undefined);
    assert.equal(buildNumber("build-66a"), undefined);

    // Ten builds sort as numbers, not as text (build-1000 after build-999).
    assert.deepEqual(releaseOrder(["build-999", "build-665", "v2", "build-1000"], 1001), { previous: "build-1000" });
    // 667 released first: 666, coming after, is passed; 668 starts its notes at 667.
    assert.deepEqual(releaseOrder(["build-667", "build-665"], 666), { previous: "build-665", ahead: "build-667" });
    assert.deepEqual(releaseOrder(["build-667", "build-665"], 668), { previous: "build-667" });
    // A run again of a released build is not released twice.
    assert.deepEqual(releaseOrder(["build-668", "build-667"], 668), { previous: "build-667", ahead: "build-668" });
    assert.deepEqual(releaseOrder([], 1), {});

    assert.deepEqual(staleReleases(["build-9", "build-11", "build-10", "v1", "build-8"], 2), ["build-9", "build-8"]);
    assert.deepEqual(staleReleases(["build-9"], 10), []);
});

test("the notes fetch a previous release's tag the clone lacks, from origin", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-"));
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
    const origin = join(dir, "origin");
    const clone = join(dir, "clone");

    execFileSync("git", ["init", "-q", origin]);
    git(origin, "commit", "-q", "--allow-empty", "-m", "fix(web): released in build-7");
    execFileSync("git", ["clone", "-q", origin, clone]);
    // build-8 is published after the clone was made: its commit and tag reach origin only.
    git(origin, "commit", "-q", "--allow-empty", "-m", "fix(web): released in build-8");
    git(origin, "tag", "build-8");
    git(origin, "commit", "-q", "--allow-empty", "-m", "feat(web): new in build-9");
    git(clone, "fetch", "-q", "--no-tags", "origin");

    const script = join(import.meta.dirname, "../scripts/release-notes.ts");
    const env = { ...process.env, PATH: process.env.PATH ?? "", GH_TOKEN: "" };
    const out = execFileSync("node", [script, "a/b", "origin/HEAD", "build-8"], { cwd: clone, encoding: "utf8", env });

    assert.match(out, /^## New\n\n- \*\*web:\*\* New in build-9\n\nAll changes since build-8: /);
    assert.doesNotMatch(out, /released in/);

    // A tag origin lacks too stops the notes with git's error.
    assert.throws(() => execFileSync("node", [script, "a/b", "origin/HEAD", "build-99"], { cwd: clone, encoding: "utf8", env, stdio: "pipe" }), /build-99/);
});
