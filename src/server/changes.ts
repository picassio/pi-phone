/**
 * What changed in a session's folder, to review on a phone: the files Pi wrote or edited in the session (read from
 * its tool calls, so nothing new is stored), and, when the folder is in a git repository, every uncommitted change
 * there, with each file's diff on request.
 */
import { realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { type FolderAccess, localAccess } from "./folder-access.ts";
import type { GitOptions } from "./git.ts";
import type { ClientEntry } from "./projection.ts";

/** How a file changed, as git sees it: `new` is a file git does not track yet. */
export type ChangeKind = "modified" | "added" | "deleted" | "renamed" | "new";

export type ChangedFile = {
    /** Relative to the repository's top folder. */
    path: string;
    kind: ChangeKind;
    /** Lines added and removed; absent for binary files or when a count could not be read. */
    added?: number;
    removed?: number;
    /** Pi wrote or edited it in this session. */
    byPi: boolean;
    /**
     * Changes whenever the file does (its size and modification time), so a browser knows its diff is new even when
     * the counts stay the same; absent for a file that is gone.
     */
    version?: string;
};

export type Changes = {
    /**
     * The repository the folder is in, absent when it is in none: its top folder, its branch, and `head`, the last
     * commit's id, which the diffs are against. Both are absent before the first commit.
     */
    repo?: { root: string; branch?: string; head?: string };
    files: ChangedFile[];
    /** Changed files left out of `files`, past the most it lists. */
    more: number;
    /** Files Pi wrote or edited that git shows no change for (committed since, or no repository), with Pi's last call. */
    piOnly: { path: string; entryId: number }[];
};

const MAX_FILES = 500;
const MAX_DIFF = 300_000;
/** Untracked files are counted again on every look, so a larger one keeps its count unknown. */
const MAX_COUNTED_BYTES = 2_000_000;
/** How many untracked files are counted at once. */
const COUNTS_AT_ONCE = 8;
const GIT_TIMEOUT_MS = 15_000;

type Git = (cwd: string, args: string[], options?: GitOptions) => Promise<string>;

/** Git for Changes, here or on a machine (`folder-access.ts`): quick, with room for a long diff. */
const gitOf =
    (access: FolderAccess): Git =>
    (cwd, args, options = {}) =>
        access.git(cwd, args, { timeoutMs: GIT_TIMEOUT_MS, maxBuffer: MAX_DIFF * 4, ...options });
/**
 * Diffs as the viewer reads them, whatever a person's git config says: no external diff program or text conversion, no
 * colors, and git's usual `a/` and `b/` before the paths (`diff.mnemonicPrefix` and `diff.noprefix` change them).
 * Patch requests also ask for three context lines (`web/diff.js`); counts must not request patch output.
 */
const DIFF_FLAGS = [
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/",
];

const EDITORS = new Set(["write", "edit"]);
/** The codemode tool's name (`extensions/codemode.ts`): its results list the calls a script made. */
const CODEMODE = "codemode";

/**
 * The `path` of a nested call's arguments. Pi Durable's codemode lists a call's arguments as compact JSON cut for
 * display, so a long `write` is not valid JSON; the path comes first in every editor's arguments, so it is still there.
 */
function nestedPath(args: unknown): string | undefined {
    if (typeof args !== "string") {
        return undefined;
    }

    try {
        const parsed = JSON.parse(args) as { path?: unknown };

        return typeof parsed.path === "string" ? parsed.path : undefined;
    } catch {
        const match = /^\{"path":"((?:[^"\\]|\\.)*)"/.exec(args);

        return match === null ? undefined : (JSON.parse(`"${match[1]}"`) as string);
    }
}

/** Resolve a possibly missing path through its nearest existing ancestor. */
function realpathWithMissingTail(path: string): string {
    const missing: string[] = [];
    let ancestor = path;

    while (true) {
        try {
            return resolve(realpathSync(ancestor), ...missing);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;

            if (code !== "ENOENT" && code !== "ENOTDIR") {
                return path;
            }

            const parent = dirname(ancestor);

            if (parent === ancestor) {
                return path;
            }

            missing.unshift(basename(ancestor));
            ancestor = parent;
        }
    }
}

/**
 * How long Changes works on the loop before it lets others in (PP-608): a long session's history has thousands of edits,
 * and each path resolved through its links is a few file system calls, which held the loop 275 ms for 5,000 edits of 250
 * files on the devbox, when each edit's path was resolved.
 */
const SLICE_MS = 20;

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The turn of the loop the last git count waits for (`spawnTurn`). */
let spawning = Promise.resolve();

/**
 * Wait for a turn of the loop of its own to start a process in: starting one takes about 14 ms on the owner's phone (a
 * server of 350 MB), and the counts' 8 at once, started together, held its loop 110 ms (PP-608).
 */
function spawnTurn(): Promise<void> {
    spawning = spawning.then(turn);

    return spawning;
}

/**
 * The files Pi wrote or edited, by absolute path (`canonicalize`: through symbolic links, for repository-backed
 * sessions on this phone), with the newest of its replies that did: its own calls that did not fail, and the ones its
 * codemode scripts made, which their results list. In the order Pi first wrote each.
 */
async function piEdits(
    entries: readonly ClientEntry[],
    cwd: string,
    canonicalize = false,
): Promise<Map<string, number>> {
    /**
     * Each path as Pi wrote it, resolved lexically: the reply of its newest write, and when Pi first and last wrote it.
     * Each is resolved through its links once, not once for each write.
     */
    const written = new Map<string, { entryId: number; first: number; last: number }>();
    /** Each path as Pi wrote it, resolved: it writes the same few again and again. */
    const absolutes = new Map<string, string>();
    let order = 0;
    const note = (path: string, entryId: number) => {
        const absolute = absolutes.get(path) ?? resolve(cwd, path);

        absolutes.set(path, absolute);
        written.set(absolute, { entryId, first: written.get(absolute)?.first ?? order, last: order });
        order++;
    };
    /** The reply that made each tool call, by call id. */
    const callers = new Map<string, number>();
    /** Calls whose results are errors: an edit that could not find its text changed nothing. */
    const failed = new Set(
        entries.flatMap((entry) =>
            entry.kind === "toolResult" && entry.isError ? [entry.callId] : [],
        ),
    );

    let since = performance.now();

    for (const entry of entries) {
        if (performance.now() - since > SLICE_MS) {
            await turn();
            since = performance.now();
        }

        if (entry.kind === "assistant") {
            for (const block of entry.blocks) {
                if (block.type !== "toolCall") {
                    continue;
                }

                callers.set(block.id, entry.id);
                const path = block.args.path;

                if (
                    EDITORS.has(block.name) &&
                    !failed.has(block.id) &&
                    typeof path === "string" &&
                    path !== ""
                ) {
                    note(path, entry.id);
                }
            }
        } else if (entry.kind === "toolResult" && entry.name === CODEMODE) {
            const calls = (entry.details as { calls?: unknown } | undefined)?.calls;

            if (!Array.isArray(calls)) {
                continue;
            }

            for (const call of calls as { name?: unknown; status?: unknown; args?: unknown }[]) {
                const path = nestedPath(call.args);

                if (
                    typeof call.name !== "string" ||
                    !EDITORS.has(call.name) ||
                    call.status !== "ok" ||
                    path === undefined ||
                    path === ""
                ) {
                    continue;
                }

                note(path, callers.get(entry.callId) ?? entry.id);
            }
        }
    }

    if (!canonicalize) {
        return new Map([...written].map(([path, { entryId }]) => [path, entryId]));
    }

    // Paths that are one file through links are one: listed where Pi first wrote any of them, at its newest write.
    const files = new Map<string, { entryId: number; first: number; last: number }>();

    for (const [path, write] of written) {
        const file = realpathWithMissingTail(path);
        const known = files.get(file);

        files.set(file, {
            entryId: known === undefined || write.last > known.last ? write.entryId : known.entryId,
            first: Math.min(known?.first ?? write.first, write.first),
            last: Math.max(known?.last ?? write.last, write.last),
        });

        if (performance.now() - since > SLICE_MS) {
            await turn();
            since = performance.now();
        }
    }

    return new Map(
        [...files].sort(([, a], [, b]) => a.first - b.first).map(([file, { entryId }]) => [file, entryId]),
    );
}

/**
 * The part of an entry that `piEdits` reads, or nothing when it reads none: what a session keeps of its history between
 * looks (`workspace.ts`), so each look reads only the entries added since.
 */
export function editFacts(entry: ClientEntry): ClientEntry | undefined {
    if (entry.kind === "assistant") {
        const blocks = entry.blocks.flatMap((block) =>
            block.type === "toolCall" && (EDITORS.has(block.name) || block.name === CODEMODE)
                ? [{ ...block, args: { path: block.args.path } }]
                : [],
        );

        return blocks.length === 0 ? undefined : { id: entry.id, kind: "assistant", blocks };
    }

    if (entry.kind === "toolResult" && (entry.isError || entry.name === CODEMODE)) {
        const { id, kind, callId, name, isError } = entry;
        const calls = (entry.details as { calls?: unknown } | undefined)?.calls;
        const details = Array.isArray(calls)
            ? {
                  calls: (calls as unknown[]).flatMap((call) => {
                      if (typeof call !== "object" || call === null) {
                          return [];
                      }

                      // pi-phone's codemode keeps each call's arguments as JSON text (`nestedPath` reads the path from it):
                      // only the path is kept, as that text, so a script's big arguments are not.
                      const { name, status, args } = call as Record<string, unknown>;
                      const path = nestedPath(args);

                      return [{ name, status, args: path === undefined ? undefined : JSON.stringify({ path }) }];
                  }),
              }
            : undefined;

        return { id, kind, callId, name, isError, text: "", details };
    }

    return undefined;
}

function kindOf(code: string): ChangeKind {
    if (code === "??") {
        return "new";
    }

    if (code.includes("R")) {
        return "renamed";
    }

    if (code.includes("A")) {
        return "added";
    }

    if (code.includes("D")) {
        return "deleted";
    }

    return "modified";
}

/** `git status --porcelain=v1 -z`: each change, and the path a renamed or copied file had (`from`), in a field of its own. */
export function parseStatus(output: string): { code: string; path: string; from?: string }[] {
    const fields = output.split("\0");
    const changes: { code: string; path: string; from?: string }[] = [];

    for (let at = 0; at < fields.length; at++) {
        const field = fields[at]!;

        if (field.length < 4) {
            continue;
        }

        const code = field.slice(0, 2);
        const path = field.slice(3);

        if (code.includes("R") || code.includes("C")) {
            at++;
            changes.push({ code, path, from: fields[at] });
        } else {
            changes.push({ code, path });
        }
    }

    return changes;
}

/** `git diff --numstat -z`: lines added and removed per path; binary files have none. */
export function parseNumstat(output: string): Map<string, { added?: number; removed?: number }> {
    const fields = output.split("\0");
    const counts = new Map<string, { added?: number; removed?: number }>();

    for (let at = 0; at < fields.length; at++) {
        const [added = "", removed = "", ...parts] = fields[at]!.split("\t");
        const path = parts.join("\t");

        if (added === "") {
            continue;
        }

        // A rename leaves the path empty and gives the old and the new one as the next two fields.
        const name = path === "" ? fields[(at += 2)] : path;

        if (name === undefined) {
            break;
        }

        counts.set(name, added === "-" ? {} : { added: Number(added), removed: Number(removed) });
    }

    return counts;
}

/** A file's size and modification time, one of which changes when it does; undefined when it is not there. */
async function versionOf(access: FolderAccess, file: string): Promise<string | undefined> {
    const info = await access.info(file);

    return info === undefined ? undefined : `${info.size}:${info.mtimeMs}`;
}

/** Where a folder is in its repository, as git writes paths: `app/` for the folder app, empty at the top. */
async function prefixOf(git: Git, cwd: string): Promise<string> {
    return (await git(cwd, ["rev-parse", "--show-prefix"])).trim();
}

/**
 * The pathspec for a folder of its repository, by its prefix: none at the top, so the whole repository. Git runs with
 * literal pathspecs (`GIT_LITERAL_PATHSPECS`), so the prefix is taken as it is.
 */
function within(prefix: string): string[] {
    return prefix === "" ? [] : ["--", prefix];
}

/**
 * The changes in a folder, with the files Pi edited according to `entries`. Only the folder's own: a folder inside a
 * bigger repository (a new folder in a home that is one) shows what changed in it, not in the rest of the repository.
 */
export async function changesIn(
    cwd: string,
    entries: readonly ClientEntry[],
    access: FolderAccess = localAccess,
): Promise<Changes> {
    const git = gitOf(access);
    let root: string;

    try {
        root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
    } catch {
        const edits = await piEdits(entries, cwd);

        return {
            files: [],
            more: 0,
            piOnly: [...edits].map(([path, entryId]) => ({ path, entryId })),
        };
    }

    // Through symbolic links only on this phone; a machine's paths are taken as Pi wrote them.
    const edits = await piEdits(entries, cwd, access.local);
    const branch = await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).then(
        (name) => name.trim(),
        () => undefined,
    );
    const head = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).then(
        (id) => id.trim() || undefined,
        () => undefined,
    );
    const prefix = await prefixOf(git, cwd);
    const changed = parseStatus(
        await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", ...within(prefix)]),
    ).filter(({ path }) => path.startsWith(prefix));
    const status = changed.slice(0, MAX_FILES);
    // Without a first commit there is nothing to compare with: every file is new.
    const counts =
        head === undefined
            ? new Map()
            : parseNumstat(await git(root, ["diff", "HEAD", "--numstat", "-z", ...DIFF_FLAGS, ...within(prefix)]));

    // HEAD diffs omit untracked files. Count only the visible, permitted files; Git keeps binary, attributes,
    // symlinks and final-newline handling the same as each file's diff. No index or files are changed.
    const count = async (path: string) => {
        try {
            const info = await access.info(join(root, path));

            if (info === undefined || info.size > MAX_COUNTED_BYTES) {
                return;
            }

            await spawnTurn();
            const added = parseNumstat(
                await git(
                    root,
                    ["diff", "--no-index", "--numstat", "-z", ...DIFF_FLAGS, "--", access.devNull, path],
                    {
                        allowExit: [1],
                    },
                ),
            ).get(path);

            if (added !== undefined) {
                counts.set(path, added);
            }
        } catch {
            // A file can disappear or become unreadable after status. Keep the list, with its count unknown.
        }
    };

    const uncounted = status.filter(({ code }) => code === "??" || head === undefined);
    let next = 0;

    await Promise.all(
        Array.from({ length: COUNTS_AT_ONCE }, async () => {
            while (next < uncounted.length) {
                await count(uncounted[next++]!.path);
            }
        }),
    );

    const versions = await Promise.all(status.map(({ path }) => versionOf(access, join(root, path))));
    const files = status.map(({ code, path }, index): ChangedFile => {
        const version = versions[index];

        return {
            path,
            kind: kindOf(code),
            ...counts.get(path),
            byPi: edits.has(join(root, path)),
            ...(version === undefined ? {} : { version }),
        };
    });
    const shown = new Set(files.map((file) => join(root, file.path)));
    const piOnly = [...edits]
        .filter(([path]) => !shown.has(path))
        .map(([path, entryId]) => ({ path: relative(root, path), entryId }));

    return {
        repo: {
            root,
            ...(branch === undefined ? {} : { branch }),
            ...(head === undefined ? {} : { head }),
        },
        files,
        more: changed.length - status.length,
        piOnly,
    };
}

/**
 * The diff of one changed file of the repository `cwd` is in, against the last commit; a new file's whole content.
 * Only files in `cwd` that git lists as changed: the path cannot point anywhere else.
 */
export async function diffOf(
    cwd: string,
    path: string,
    access: FolderAccess = localAccess,
): Promise<string> {
    const git = gitOf(access);
    const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
    const change = parseStatus(
        await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    ).find((each) => each.path === path);

    // A file outside the folder is as unknown as one without changes.
    if (change === undefined || !path.startsWith(await prefixOf(git, cwd))) {
        throw new Error("That file has no uncommitted changes");
    }

    const hasHead = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).then(
        () => true,
        () => false,
    );
    // `--no-index` exits with 1 when the files differ, which is the point. A renamed file is both its paths: given
    // both, git shows what changed in it, not a whole new file.
    const paths = change.from === undefined ? [path] : [change.from, path];
    const diff =
        change.code === "??" || !hasHead
            ? await git(root, ["diff", "--no-index", "-U3", ...DIFF_FLAGS, "--", access.devNull, path], {
                  allowExit: [1],
              })
            : await git(root, ["diff", "HEAD", "-M", "-U3", ...DIFF_FLAGS, "--", ...paths]);

    return diff.length > MAX_DIFF
        ? `${diff.slice(0, MAX_DIFF)}\n… the rest of the diff is left out …\n`
        : diff;
}

/**
 * Put one changed file back as the last commit has it: edits undone, a deleted file back, a new file gone. As with
 * `diffOf`, only a file in `cwd` git lists as changed, so the path cannot point anywhere else.
 * A renamed file is left alone, as undoing it changes two paths.
 */
export async function revertFile(
    cwd: string,
    path: string,
    access: FolderAccess = localAccess,
): Promise<ChangeKind> {
    const git = gitOf(access);
    const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
    const change = parseStatus(
        await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    ).find((each) => each.path === path);

    if (change === undefined || !path.startsWith(await prefixOf(git, cwd))) {
        throw new Error("That file has no uncommitted changes");
    }

    // Unmerged (a conflict): both sides matter, and git is the place to choose.
    if (change.code.includes("U") || change.code === "AA" || change.code === "DD") {
        throw new Error("This file has a merge conflict: resolve it with git.");
    }

    const kind = kindOf(change.code);

    if (kind === "renamed") {
        throw new Error("A renamed file changes two paths: undo it with git.");
    }

    if (kind === "new") {
        await access.remove(join(root, path));

        return kind;
    }

    const hasHead = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).then(
        () => true,
        () => false,
    );
    const inHead =
        hasHead &&
        (await git(root, ["cat-file", "-e", `HEAD:${path}`]).then(
            () => true,
            () => false,
        ));

    if (kind === "added" && !inHead) {
        // Added since the last commit: out of the index, then gone.
        await git(root, ["rm", "--cached", "--quiet", "--force", "--", path]);
        await access.remove(join(root, path));

        return kind;
    }

    if (!hasHead) {
        await git(root, ["rm", "--cached", "--quiet", "--force", "--", path]);
        await access.remove(join(root, path));

        return kind;
    }

    await git(root, ["restore", "--source=HEAD", "--staged", "--worktree", "--", path]);

    return kind;
}
