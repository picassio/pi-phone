/**
 * Git worktrees at a place (this phone's folder or a machine's, `places.ts`), made and closed with commands there: a task
 * run's (`project-runs.ts`, `task/<ref>`) and a Grid sector's (PP-723, `sector/<name>`, through `host.worktrees`). Each is
 * `<repository>/.worktrees/<name>`, kept out of the repository's own status by its `info/exclude`; made again from its
 * branch when the branch is there already. Closing one removes its folder and keeps its branch, with whatever was
 * committed on it; one with uncommitted changes is refused, naming them.
 */
import { formatPlace, parsePlace } from "./places.ts";

/** How a command runs at a place (`PocketHost.run`). */
export type PlaceRun = (cwd: string, command: string, timeoutSeconds?: number) => Promise<{ code: number; stdout: string; stderr: string }>;

/** A worktree's name and branch: letters, digits, `.`, `_`, `-`; a branch may have one `/`. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,30}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,62})?$/;

/** A string as one argument to a POSIX shell (Git Bash on Windows too). */
const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/**
 * A worktree of the repository at `place`, on `branch` (made, or found from before), in `.worktrees/<name>`: its folder
 * as a place, its branch, the branch (or commit) it started from, and the repository's top folder as a place.
 */
export async function placeWorktree(run: PlaceRun, place: string, { branch, name }: { branch: string; name: string }): Promise<{ folder: string; branch: string; base: string; root: string }> {
    if (!BRANCH.test(branch) || !NAME.test(name)) {
        throw new Error(`A worktree's branch and name are letters, digits, ".", "_" and "-" (${branch}, ${name}).`);
    }

    const top = await run(place, "git rev-parse --show-toplevel && git rev-parse --abbrev-ref HEAD && git rev-parse HEAD");

    if (top.code !== 0) {
        throw new Error(`${place} is not in a git repository with a commit: a worktree is made from one.`);
    }

    const [root, head, commit] = top.stdout.trim().split(/\r?\n/);
    const path = `${root}/.worktrees/${name}`;
    const base = head === "HEAD" ? commit! : head!;
    const script = [
        "set -e",
        `cd ${quote(root!)}`,
        // Kept out of the repository's own status, without changing a tracked file.
        `exclude="$(git rev-parse --git-common-dir)/info/exclude"`,
        `mkdir -p "$(dirname "$exclude")"`,
        `grep -qxF '.worktrees/' "$exclude" 2>/dev/null || echo '.worktrees/' >> "$exclude"`,
        `if [ -d ${quote(path)} ]; then true`,
        `elif git show-ref --verify --quiet ${quote(`refs/heads/${branch}`)}; then git worktree add -q ${quote(path)} ${quote(branch)}`,
        `else git worktree add -q -b ${quote(branch)} ${quote(path)} HEAD; fi`,
    ].join("\n");
    const made = await run(place, script, 300);

    if (made.code !== 0) {
        throw new Error(`The worktree could not be made: ${(made.stderr || made.stdout).trim().slice(0, 500)}`);
    }

    const { machineId } = parsePlace(place);
    const at = (path: string) => formatPlace(machineId === undefined ? { path } : { machineId, path });

    return { folder: at(path), branch, base, root: at(root!) };
}

/**
 * Close the worktree at `folder` (a place): its folder goes, its branch stays (the ref, with what was committed on it, as
 * a task run's does). Refused while it has uncommitted changes, naming the first of them. Answers its branch, and the
 * repository's top folder as a place.
 */
export async function closePlaceWorktree(run: PlaceRun, folder: string): Promise<{ branch: string; root: string }> {
    const { machineId, path } = parsePlace(folder);
    const read = await run(folder, "git rev-parse --abbrev-ref HEAD && git rev-parse --path-format=absolute --git-common-dir && git status --porcelain");

    if (read.code !== 0) {
        throw new Error(`${folder} is not a git worktree: ${(read.stderr || read.stdout).trim().slice(0, 300)}`);
    }

    const [branch, common, ...status] = read.stdout.replace(/\r/g, "").split("\n");
    const dirty = status.filter((line) => line.trim() !== "");

    if (dirty.length > 0) {
        throw new Error(
            `${folder} has uncommitted changes (${dirty.slice(0, 8).map((line) => line.slice(3)).join(", ")}${dirty.length > 8 ? `, and ${dirty.length - 8} more` : ""}): commit or discard them there first.`,
        );
    }

    const root = common!.trim().replace(/\/\.git\/?$/, "");
    const removed = await run(formatPlace(machineId === undefined ? { path: root } : { machineId, path: root }), `git worktree remove ${quote(path)}`, 120);

    if (removed.code !== 0) {
        throw new Error(`The worktree could not be closed: ${(removed.stderr || removed.stdout).trim().slice(0, 500)}`);
    }

    return { branch: branch!.trim(), root: formatPlace(machineId === undefined ? { path: root } : { machineId, path: root }) };
}
