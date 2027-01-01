// A sector's worktree on git (PP-724, `place-worktrees.ts`, after Kurowire's `git.ts` and `merged.ts`): a new one gets
// the git-ignored files the owner lists (.env*) and, asked to, the project's uncommitted changes; how its branch stands
// (ahead, behind, not committed, conflicts, lines); a merge refused while either side has uncommitted work or it would
// conflict, naming the files, and changing nothing; a merge as one commit; and its work seen as merged however it came
// there (by us, by hand, squashed by hand), but never for a branch nobody committed on.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { globTest, mergePlaceWorktree, placeWorktree, type PlaceRun, worktreeState } from "../src/server/place-worktrees.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "pp724-")));
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_NOSYSTEM: "1", HOME: base };

after(() => rmSync(base, { recursive: true, force: true }));

/** A command at a folder of this machine, as the app runs one at a place. */
const run: PlaceRun = (cwd, command) =>
    new Promise((resolve) => {
        const child = spawn("sh", ["-c", command], { cwd, env });
        let [stdout, stderr] = ["", ""];

        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
        child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
    });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
const write = (path: string, text: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
};

/** A project: a repository on main with a commit, a .gitignore for .env* and node_modules, and files of both. */
function project(name: string): string {
    const root = join(base, name);

    mkdirSync(root);
    git(root, "init", "-q", "-b", "main");
    write(join(root, "README.md"), "# shop\n");
    write(join(root, "app.txt"), "one\ntwo\nthree\n");
    write(join(root, ".gitignore"), ".env*\nnode_modules/\nsecrets/\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "first");
    write(join(root, ".env"), "TOKEN=abc\n");
    write(join(root, "web", ".env.local"), "PORT=1\n");
    write(join(root, "node_modules", "left", "index.js"), "x\n");
    write(join(root, "secrets", "key.json"), "{}\n");

    return root;
}

test("a pattern of the owner's names a file at any depth, or with a / all of its path", () => {
    assert.ok(globTest(".env*")(".env"));
    assert.ok(globTest(".env*")("web/.env.local"));
    assert.ok(!globTest(".env*")("environment.txt"));
    assert.ok(globTest("secrets/*.json")("secrets/key.json"));
    assert.ok(!globTest("secrets/*.json")("web/secrets/key.json"));
    assert.ok(globTest("node_modules")("node_modules/"));
});

test("a new worktree gets the .env* files git ignores, not what else it ignores; with carry, the uncommitted changes too", async () => {
    const root = project("envs");

    // Changes not committed: one to a file git knows, one it does not.
    writeFileSync(join(root, "app.txt"), "one\ntwo\nthree\nfour\n");
    write(join(root, "notes.md"), "new\n");

    const plain = await placeWorktree(run, root, { branch: "sector/plain", name: "sector-plain", copy: [".env*"] });
    const folder = join(root, ".worktrees", "sector-plain");

    assert.equal(plain.folder, folder);
    assert.deepEqual(plain.copied.toSorted(), [".env", "web/.env.local"]);
    assert.equal(plain.carried, false);
    assert.equal(plain.problem, "");
    assert.equal(readFileSync(join(folder, ".env"), "utf8"), "TOKEN=abc\n");
    assert.equal(readFileSync(join(folder, "web", ".env.local"), "utf8"), "PORT=1\n");
    assert.equal(existsSync(join(folder, "node_modules")), false, "what the owner did not list stays behind");
    assert.equal(existsSync(join(folder, "secrets")), false);
    assert.equal(readFileSync(join(folder, "app.txt"), "utf8"), "one\ntwo\nthree\n", "it starts from the last commit");
    assert.equal(existsSync(join(folder, "notes.md")), false);

    const carried = await placeWorktree(run, root, { branch: "sector/carry", name: "sector-carry", copy: [".env*", "secrets"], carry: true });
    const there = join(root, ".worktrees", "sector-carry");

    assert.equal(carried.carried, true);
    assert.deepEqual(carried.copied.toSorted(), [".env", "secrets/", "web/.env.local"]);
    assert.equal(readFileSync(join(there, "app.txt"), "utf8"), "one\ntwo\nthree\nfour\n", "the change to a file git knows came along");
    assert.equal(readFileSync(join(there, "notes.md"), "utf8"), "new\n", "and the new file");
    assert.equal(readFileSync(join(there, "secrets", "key.json"), "utf8"), "{}\n", "a folder listed comes whole");
    assert.equal(readFileSync(join(root, "app.txt"), "utf8"), "one\ntwo\nthree\nfour\n", "the project keeps its changes");

    // Found again from before, it is left as it is: nothing is copied over what it has.
    writeFileSync(join(there, ".env"), "TOKEN=changed\n");
    const again = await placeWorktree(run, root, { branch: "sector/carry", name: "sector-carry", copy: [".env*"], carry: true });

    assert.deepEqual(again.copied, []);
    assert.equal(again.carried, false);
    assert.equal(readFileSync(join(there, ".env"), "utf8"), "TOKEN=changed\n");
});

test("how a sector's branch stands, a merge refused naming the files, a merge, and merged read from git", async () => {
    const root = project("merge");
    const made = await placeWorktree(run, root, { branch: "sector/login", name: "sector-login" });
    const folder = made.folder;
    let state = await worktreeState(run, folder);

    // Nobody committed on it: nothing to merge, and not merged either.
    assert.deepEqual({ branch: state.branch, base: state.base, ahead: state.ahead, behind: state.behind, dirty: state.dirty, merged: state.merged }, { branch: "sector/login", base: "main", ahead: 0, behind: 0, dirty: 0, merged: null });
    await assert.rejects(mergePlaceWorktree(run, folder, { squash: false }), /sector\/login has no commits that main has not: there is nothing to merge\./);

    // Its work: a commit, and a file not committed yet.
    write(join(folder, "login.txt"), "a\nb\n");
    git(folder, "add", "login.txt");
    git(folder, "commit", "-q", "-m", "login");
    write(join(folder, "draft.txt"), "wip\n");
    state = await worktreeState(run, folder, { full: true });
    assert.equal(state.ahead, 1);
    assert.equal(state.dirty, 1);
    assert.deepEqual(state.files, [{ status: "??", path: "draft.txt" }]);
    assert.equal(state.added, 2, "the lines it added since it parted");
    assert.deepEqual(state.changed, [{ status: "A", path: "login.txt" }]);
    assert.deepEqual(
        state.commits?.map((commit) => commit.subject),
        ["login"],
    );
    await assert.rejects(mergePlaceWorktree(run, folder, { squash: false }), /The sector has uncommitted changes \(draft\.txt\): commit them first\./);
    rmSync(join(folder, "draft.txt"));

    // The project's own change to a file git knows is in the way, named.
    writeFileSync(join(root, "README.md"), "# shop!\n");
    await assert.rejects(mergePlaceWorktree(run, folder, { squash: false }), /The project has uncommitted changes on main \(README\.md\): commit or stash them first\./);
    git(root, "checkout", "--", "README.md");

    // Both change the same line: a conflict, named, and nothing changes.
    writeFileSync(join(folder, "app.txt"), "one\nTWO\nthree\n");
    git(folder, "commit", "-q", "-am", "two in the sector");
    writeFileSync(join(root, "app.txt"), "one\n2\nthree\n");
    git(root, "commit", "-q", "-am", "two on main");
    state = await worktreeState(run, folder);
    assert.deepEqual({ ahead: state.ahead, behind: state.behind, conflicts: state.conflicts }, { ahead: 2, behind: 1, conflicts: ["app.txt"] });

    const head = git(root, "rev-parse", "HEAD");

    await assert.rejects(mergePlaceWorktree(run, folder, { squash: false }), /Merging would conflict with main in app\.txt\. Merge main into sector\/login in the sector, resolve it there, commit, then merge again\./);
    assert.equal(git(root, "rev-parse", "HEAD"), head, "a refusal changes nothing");
    assert.equal(git(root, "status", "--porcelain"), "");

    // Resolved in the sector: it merges, and is seen as merged.
    git(folder, "merge", "-q", "main", "-X", "ours", "-m", "main into login");
    state = await worktreeState(run, folder);
    assert.deepEqual(state.conflicts, []);

    const merged = await mergePlaceWorktree(run, folder, { squash: false, message: "Merge login" });

    assert.equal(merged.into, "main");
    assert.equal(merged.branch, "sector/login");
    assert.equal(git(root, "log", "-1", "--format=%s"), "Merge login");
    assert.equal(git(root, "show", "HEAD:login.txt"), "a\nb");
    state = await worktreeState(run, folder);
    assert.equal(state.ahead, 0);
    assert.equal(state.merged?.commit, git(root, "rev-parse", "HEAD"));
    assert.ok((state.merged?.at ?? 0) > Date.now() - 60_000, "when it was merged");
    await assert.rejects(mergePlaceWorktree(run, folder, { squash: false }), /main has everything on sector\/login already: there is nothing to merge\./);
});

test("as one commit it merges too, and work merged by hand or squashed by hand is seen as merged", async () => {
    const root = project("squash");
    const one = await placeWorktree(run, root, { branch: "sector/one", name: "sector-one" });

    write(join(one.folder, "a.txt"), "a\n");
    git(one.folder, "add", "a.txt");
    git(one.folder, "commit", "-q", "-m", "a");
    write(join(one.folder, "b.txt"), "b\n");
    git(one.folder, "add", "b.txt");
    git(one.folder, "commit", "-q", "-m", "b");

    const squashed = await mergePlaceWorktree(run, one.folder, { squash: true, message: "One: a and b" });

    assert.equal(squashed.files, 2);
    assert.equal(git(root, "log", "-1", "--format=%s"), "One: a and b");
    assert.equal(git(root, "rev-list", "--count", "HEAD"), "2", "one commit more on main");
    assert.notEqual((await worktreeState(run, one.folder)).merged, null, "merged as one commit, though its own commits are not on main");

    // By hand, a merge of ours that nobody noted: read from its history.
    const hand = await placeWorktree(run, root, { branch: "sector/hand", name: "sector-hand" });

    write(join(hand.folder, "c.txt"), "c\n");
    git(hand.folder, "add", "c.txt");
    git(hand.folder, "commit", "-q", "-m", "c");
    git(root, "merge", "-q", "--no-ff", "-m", "by hand", "sector/hand");
    assert.equal((await worktreeState(run, hand.folder)).merged?.commit, git(hand.folder, "rev-parse", "HEAD"));

    // Squashed by hand: read from what it holds.
    const flat = await placeWorktree(run, root, { branch: "sector/flat", name: "sector-flat" });

    write(join(flat.folder, "d.txt"), "d\n");
    git(flat.folder, "add", "d.txt");
    git(flat.folder, "commit", "-q", "-m", "d");
    assert.equal((await worktreeState(run, flat.folder)).ahead, 1);
    git(root, "merge", "-q", "--squash", "sector/flat");
    git(root, "commit", "-q", "-m", "d, squashed by hand");

    const state = await worktreeState(run, flat.folder);

    assert.equal(state.ahead, 0, "nothing left to merge");
    assert.equal(state.merged?.commit, git(root, "rev-parse", "HEAD"));

    // A branch nobody committed on is not merged, though all of it is there.
    const idle = await placeWorktree(run, root, { branch: "sector/idle", name: "sector-idle" });

    assert.equal((await worktreeState(run, idle.folder)).merged, null);
});
