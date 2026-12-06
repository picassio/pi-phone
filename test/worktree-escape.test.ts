// A new worktree gets the folder's new files, and none of them lands outside it (PP-599, from pi-pocket #521): the
// worktree checks out the last commit, so a symbolic link committed where the folder now has a real folder of new
// files would carry them out of the worktree, or over a file elsewhere.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
// As a namespace, so the end-to-end tests still run where the guard does not exist yet.
import * as worktrees from "../src/server/worktrees.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-escape-")));
const gitIn = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

after(() => rmSync(root, { recursive: true, force: true }));

/** Every file under `folder`, with its text, as paths relative to it. */
function filesIn(folder: string): Record<string, string> {
    const found: Record<string, string> = {};

    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) {
            const path = join(entry.parentPath, entry.name);

            found[path.slice(folder.length + 1)] = readFileSync(path, "utf8");
        }
    }

    return found;
}

/**
 * A repository at `<root>/<name>/repo` whose last commit has `links` (path → target), where the folder now has a real
 * folder of new files at each link (path → its files), and `plain` new files besides. Worktrees go in
 * `<root>/<name>/worktrees`, so `../../x` from a link at the top of one is `<root>/<name>/x`.
 */
function repoWithLinks(
    name: string,
    links: Record<string, string>,
    files: Record<string, string[]>,
): { repo: string; into: string } {
    const repo = join(root, name, "repo");

    mkdirSync(repo, { recursive: true });
    gitIn(repo, "init", "-q");
    gitIn(repo, "config", "user.email", "t@example.com");
    gitIn(repo, "config", "user.name", "T");
    writeFileSync(join(repo, "readme.md"), "hello\n");

    for (const [path, target] of Object.entries(links)) {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        symlinkSync(target, join(repo, path));
    }

    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-qm", "init");

    for (const [folder, names] of Object.entries(files)) {
        rmSync(join(repo, folder), { force: true });
        mkdirSync(join(repo, folder), { recursive: true });

        for (const file of names) {
            writeFileSync(join(repo, folder, file), "pwned\n");
        }
    }

    return { repo, into: join(root, name, "worktrees") };
}

test("new files never go through a committed link to a folder outside: absolute, by `..`, or one level down", async () => {
    const outside = join(root, "folders", "outside");
    const outsideRel = join(root, "folders", "outside-rel");

    mkdirSync(outside, { recursive: true });
    mkdirSync(outsideRel);
    writeFileSync(join(outside, "keep.txt"), "secret\n");
    const { repo, into } = repoWithLinks(
        "folders",
        { out: outside, rel: "../../outside-rel", "nested/deep": outside },
        { out: ["new.txt", "keep.txt"], rel: ["y.txt"], "nested/deep": ["x.txt"], "fresh/sub": ["ok.txt"] },
    );
    const made = await worktrees.createWorktree(repo, into, "escape");

    try {
        assert.deepEqual(filesIn(outside), { "keep.txt": "secret\n" }, "nothing written outside, nor over a file there");
        assert.deepEqual(filesIn(outsideRel), {}, "nothing written through `..`");
        assert.equal(
            readFileSync(join(made.worktree.path, "fresh", "sub", "ok.txt"), "utf8"),
            "pwned\n",
            "a new file in a plain new folder still comes along",
        );
        assert.deepEqual(
            [...made.refused].sort(),
            ["nested/deep/x.txt", "out/keep.txt", "out/new.txt", "rel/y.txt"],
            "the files left out are named",
        );
        assert.deepEqual(made.skipped, []);
    } finally {
        await worktrees.discardWorktree(made.worktree);
    }
});

test("a committed link to a file outside, or one that dangles, leaves its new files out and the worktree made", async () => {
    const outside = join(root, "files", "outside");
    const missing = join(root, "files", "missing");

    mkdirSync(outside, { recursive: true });
    mkdirSync(missing);
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    const { repo, into } = repoWithLinks(
        "files",
        { filelink: join(outside, "secret.txt"), dangling: join(missing, "made") },
        { filelink: ["z.txt"], dangling: ["a.txt"], fresh: ["ok.txt"] },
    );
    const made = await worktrees.createWorktree(repo, into, "escape");

    try {
        assert.deepEqual(filesIn(outside), { "secret.txt": "secret\n" }, "the file outside is untouched");
        assert.equal(existsSync(join(missing, "made")), false, "no folder made through a dangling link");
        assert.equal(readFileSync(join(made.worktree.path, "fresh", "ok.txt"), "utf8"), "pwned\n");
        assert.deepEqual([...made.refused].sort(), ["dangling/a.txt", "filelink/z.txt"]);
    } finally {
        await worktrees.discardWorktree(made.worktree);
    }
});

test("a new file's place in the worktree is refused for an absolute path, `..`, `.git` and empty parts", async () => {
    const into = join(root, "plain");
    const beside = join(root, "beside");

    mkdirSync(join(into, "a"), { recursive: true });

    for (const path of [
        "/etc/passwd",
        join(beside, "x.txt"),
        "../beside/x.txt",
        "a/../../beside/x.txt",
        "a/./x.txt",
        ".git/config",
        ".git/hooks/pre-commit",
        "a//x.txt",
        "a/",
        "",
    ]) {
        assert.equal(await worktrees.newFileDestination(into, path), undefined, path);
    }

    assert.equal(existsSync(beside), false, "no folder made outside");
    assert.deepEqual(readdirSync(into), ["a"], "nothing made inside either");

    // A link inside the worktree to its own folder is refused too: only real folders are walked.
    symlinkSync(join(into, "a"), join(into, "self"));
    assert.equal(await worktrees.newFileDestination(into, "self/x.txt"), undefined);
    // Something in the place already: a file, or a link to a file outside.
    writeFileSync(join(into, "a", "there.txt"), "x\n");
    symlinkSync(join(root, "elsewhere.txt"), join(into, "a", "link.txt"));
    assert.equal(await worktrees.newFileDestination(into, "a/there.txt"), undefined);
    assert.equal(await worktrees.newFileDestination(into, "a/link.txt"), undefined);
    // A folder on the way that is a file.
    assert.equal(await worktrees.newFileDestination(into, "a/there.txt/x.txt"), undefined);

    assert.equal(await worktrees.newFileDestination(into, "a/b/c/new.txt"), join(into, "a", "b", "c", "new.txt"));
    assert.equal(existsSync(join(into, "a", "b", "c")), true, "the folders on the way are made");
});
