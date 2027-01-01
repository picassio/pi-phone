/**
 * Git worktrees at a place (this phone's folder or a machine's, `places.ts`), made and closed with commands there: a task
 * run's (`project-runs.ts`, `task/<ref>`) and a Grid sector's (PP-723, `sector/<name>`, through `host.worktrees`). Each is
 * `<repository>/.worktrees/<name>`, kept out of the repository's own status by its `info/exclude`; made again from its
 * branch when the branch is there already. Closing one removes its folder and keeps its branch, with whatever was
 * committed on it; one with uncommitted changes is refused, naming them.
 *
 * PP-724, ported from Kurowire ef20b2c (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire): `git.ts` (a new
 * worktree gets the git-ignored files the owner lists, such as `.env*`, and optionally the project's uncommitted changes;
 * how its branch stands; a merge refused, changing nothing, while either side has uncommitted work or it would conflict,
 * naming the files) and `merged.ts` (whether its work is in the project's branch, however it came there: merged by us,
 * by hand, or as one commit; noted in git's own settings of the branch, `branch.<name>.pi-merged`).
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
export async function placeWorktree(
    run: PlaceRun,
    place: string,
    { branch, name, copy = [], carry = false }: { branch: string; name: string; copy?: readonly string[]; carry?: boolean },
): Promise<{ folder: string; branch: string; base: string; root: string; copied: string[]; carried: boolean; problem: string }> {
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
        `else git worktree add -q -b ${quote(branch)} ${quote(path)} HEAD; echo @@new; fi`,
    ].join("\n");
    const made = await run(place, script, 300);

    if (made.code !== 0) {
        throw new Error(`The worktree could not be made: ${(made.stderr || made.stdout).trim().slice(0, 500)}`);
    }

    const { machineId } = parsePlace(place);
    const at = (path: string) => formatPlace(machineId === undefined ? { path } : { machineId, path });
    // Only a worktree made now is brought along: one found from before has what it had.
    const fresh = /^@@new$/m.test(made.stdout);
    const rootPlace = at(root!);
    const copied = fresh && copy.length > 0 ? await ignoredOf(run, rootPlace, copy) : [];
    const lost = await bring(run, rootPlace, root!, path, copied);
    let carried = false;

    if (fresh && carry) {
        // What git knows of and is changed (Kurowire's `stashed`), then the files it does not know.
        const stash = await run(rootPlace, "git stash create");
        const sha = stash.stdout.trim();

        if (stash.code !== 0) {
            lost.push("the uncommitted changes");
        } else if (sha !== "") {
            const applied = await run(at(path), `git stash apply -q ${quote(sha)}`, 300);

            if (applied.code === 0) {
                carried = true;
            } else {
                lost.push("the uncommitted changes");
            }
        }

        const others = await listed(run, rootPlace, "git ls-files -z --others --exclude-standard");

        lost.push(...(await bring(run, rootPlace, root!, path, others)));
        carried ||= others.length > 0;
    }

    return {
        folder: at(path),
        branch,
        base,
        root: rootPlace,
        copied: copied.filter((each) => !lost.includes(each)),
        carried,
        problem: lost.length === 0 ? "" : `Could not be copied: ${lost.slice(0, LOST).join(", ")}${lost.length > LOST ? `, and ${lost.length - LOST} more` : ""}`,
    };
}

/** How many of what could not be brought along are named (Kurowire's). */
const LOST = 8;

/** What a command lists, split at its NUL bytes; none when it fails. */
async function listed(run: PlaceRun, place: string, command: string): Promise<string[]> {
    const { code, stdout } = await run(place, command, 120);

    return code === 0 ? stdout.split("\0").filter((each) => each !== "") : [];
}

/** A pattern of the owner's (`.env*`, `secrets/*.json`) as a test of a path: of one of its names, or all of it with a `/`. */
export function globTest(pattern: string): (path: string) => boolean {
    const clean = pattern.trim().replace(/^\/+|\/+$/g, "");
    const regex = new RegExp(`^${clean.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")}$`);

    return clean.includes("/") ? (path) => regex.test(path.replace(/\/$/, "")) : (path) => path.replace(/\/$/, "").split("/").some((part) => regex.test(part));
}

/** The files and folders git ignores in the repository at `place` that one of `patterns` names (a folder whole). */
async function ignoredOf(run: PlaceRun, place: string, patterns: readonly string[]): Promise<string[]> {
    const clean = patterns.map((each) => each.trim().replace(/^\/+|\/+$/g, "")).filter((each) => each !== "");
    const tests = clean.map(globTest);
    // What git ignores, a folder it ignores whole as one; then the files the patterns name inside such folders too.
    const whole = await listed(run, place, "git ls-files -z --others --ignored --exclude-standard --directory");
    const inside = await listed(run, place, `git ls-files -z --others --ignored --exclude-standard -- ${clean.map((each) => quote(`:(glob)${each.includes("/") ? "" : "**/"}${each}`)).join(" ")}`);
    // A worktree's own folder is never brought into another.
    const found = whole.filter((path) => !path.startsWith(".worktrees/") && tests.some((test) => test(path)));
    const folders = found.filter((path) => path.endsWith("/"));

    return [...found, ...inside.filter((path) => !path.startsWith(".worktrees/") && !found.includes(path) && !folders.some((folder) => path.startsWith(folder)) && tests.some((test) => test(path)))];
}

/** Copies `paths` of the repository at `root` to the same places in `folder` (with their times and modes): what failed. */
async function bring(run: PlaceRun, place: string, root: string, folder: string, paths: readonly string[]): Promise<string[]> {
    if (paths.length === 0) {
        return [];
    }

    const lines = paths.map((path) => {
        const clean = path.replace(/\/$/, "");
        const parent = clean.includes("/") ? `${folder}/${clean.slice(0, clean.lastIndexOf("/"))}` : folder;

        return `{ mkdir -p ${quote(parent)} && cp -Rp ${quote(`${root}/${clean}`)} ${quote(`${parent}/`)}; } || printf '@@lost\\t%s\\n' ${quote(path)}`;
    });
    const { stdout } = await run(place, lines.join("\n"), 600);

    return [...stdout.matchAll(/^@@lost\t(.*)$/gm)].map((match) => match[1]!);
}

/** A file changed and not committed: its path, and git's two letters (`M`, `A`, `??`, `R`…). */
export type Changed = { path: string; status: string };

/**
 * How a worktree's branch stands against the branch the project is on (Kurowire's `GitState`): `ahead` its commits to
 * merge, `behind` the project's it has not, `files` changed there and not committed (`dirty` of them), `project` the
 * project's own uncommitted changes to files git knows, the lines added and removed since they parted (what is not
 * committed too), the files a merge would conflict in, and whether its work is in the project's branch already. With
 * `full`: the files it changed (`changed`) and its commits, newest first, for a merge's preview.
 */
export type WorktreeState = {
    branch: string;
    base: string;
    ahead: number;
    behind: number;
    dirty: number;
    files: Changed[];
    project: Changed[];
    added: number;
    removed: number;
    conflicts: string[];
    merged: { commit: string; at: number | null } | null;
    changed?: Changed[];
    commits?: { hash: string; subject: string }[];
};

/** How many changed files are named (Kurowire's `LISTED`). */
const LISTED = 200;

/** git's short status lines (`XY path`, `XY from -> to`) as files. */
const changesOf = (lines: readonly string[]): Changed[] =>
    lines
        .filter((line) => line.length > 3)
        .map((line) => {
            const path = line.slice(3);
            const arrow = path.indexOf(" -> ");

            return { status: line.slice(0, 2).trim(), path: arrow === -1 ? path : path.slice(arrow + 4) };
        });

/** The parts of a script's output, each after its `@@name` line (or `@@name\tvalue`). */
function sectionsOf(stdout: string): Map<string, string[]> {
    const parts = new Map<string, string[]>();
    let at: string[] | undefined;

    for (const line of stdout.replace(/\r/g, "").split("\n")) {
        const marker = /^@@([a-z]+)(?:\t(.*))?$/.exec(line);

        if (marker !== null) {
            at = marker[2] === undefined ? [] : [marker[2]];
            parts.set(marker[1]!, at);
        } else if (at !== undefined && line !== "") {
            at.push(line);
        }
    }

    return parts;
}

/** What the log of a worktree says as a commit is made there; a branch only brought up to date has none (Kurowire's `MADE`). */
const MADE = /^(?:commit|cherry-pick|revert|am)\b|\((?:pick|reword|edit|squash|fixup|continue)\)/;

/** How a worktree at `folder` (a place) stands; see `WorktreeState`. */
export async function worktreeState(run: PlaceRun, folder: string, { full = false }: { full?: boolean } = {}): Promise<WorktreeState> {
    const script = [
        `common=$(git rev-parse --path-format=absolute --git-common-dir) || exit 3`,
        `root="\${common%/}"; root="\${root%/.git}"`,
        `b=$(git symbolic-ref --quiet --short HEAD || true)`,
        `printf '@@branch\\t%s\\n@@base\\t%s\\n@@root\\t%s\\n' "$b" "$(git -C "$root" symbolic-ref --quiet --short HEAD || true)" "$root"`,
        `echo @@dirty; git -c core.quotepath=off status --porcelain --untracked-files=normal`,
        `echo @@project; git -C "$root" -c core.quotepath=off status --porcelain --untracked-files=no`,
        `[ -n "$b" ] || exit 0`,
        `printf '@@tip\\t%s\\n' "$(git rev-parse HEAD)"`,
        `printf '@@counts\\t%s\\n' "$(git -C "$root" rev-list --left-right --count "HEAD...refs/heads/$b" 2>/dev/null)"`,
        `fork=$(git -C "$root" merge-base HEAD "refs/heads/$b" 2>/dev/null || true)`,
        `printf '@@fork\\t%s\\n@@tree\\t%s\\n' "$fork" "$(git -C "$root" rev-parse 'HEAD^{tree}')"`,
        `k=$(git -C "$root" config --get "branch.$b.pi-merged" || true)`,
        `printf '@@kept\\t%s\\n' "$k"`,
        `kc=$(printf '%s' "$k" | cut -d' ' -f2)`,
        `[ -n "$kc" ] && git -C "$root" merge-base --is-ancestor "$kc" HEAD 2>/dev/null && echo @@keptin`,
        `echo @@made; git log -g --format='%H%x09%gs' HEAD 2>/dev/null | head -n 200`,
        `[ -n "$fork" ] || exit 0`,
        `echo @@numstat; git diff --numstat "$fork"`,
        `echo @@conflicts; git -C "$root" -c core.quotepath=off merge-tree --write-tree --name-only --no-messages HEAD "refs/heads/$b"; printf '@@mt\\t%s\\n' $?`,
        ...(full
            ? [
                  `echo @@changed; git -C "$root" -c core.quotepath=off diff --name-status "$fork" "refs/heads/$b"`,
                  `echo @@commits; git -C "$root" log --format='%h%x09%s' -n 20 "HEAD..refs/heads/$b"`,
              ]
            : []),
        "exit 0",
    ].join("\n");
    const read = await run(folder, script, 120);

    if (read.code !== 0) {
        throw new Error(`${folder} is not a git worktree: ${(read.stderr || read.stdout).trim().slice(0, 300)}`);
    }

    const parts = sectionsOf(read.stdout);
    const one = (name: string) => parts.get(name)?.[0] ?? "";
    const files = changesOf(parts.get("dirty") ?? []);
    const [behind = 0, ahead = 0] = one("counts").split(/\s+/).filter((each) => each !== "").map(Number);
    let [added, removed] = [0, 0];

    for (const line of parts.get("numstat") ?? []) {
        const [plus, minus] = line.split("\t");

        added += Number(plus) || 0;
        removed += Number(minus) || 0;
    }

    // merge-tree: 1 with the files that conflict after the tree, 0 with the tree alone.
    const merging = parts.get("conflicts") ?? [];
    const clean = one("mt") === "0";
    const conflicts = one("mt") === "1" ? [...new Set(merging.slice(1))] : [];
    const state: WorktreeState = {
        branch: one("branch"),
        base: one("base"),
        ahead,
        behind,
        dirty: files.length,
        files: files.slice(0, LISTED),
        project: changesOf(parts.get("project") ?? []).slice(0, LISTED),
        added,
        removed,
        conflicts: ahead > 0 ? conflicts : [],
        merged: null,
        ...(full
            ? {
                  changed: (parts.get("changed") ?? []).map((line) => {
                      const [status = "", ...paths] = line.split("\t");

                      return { status: status.slice(0, 1), path: paths.at(-1) ?? "" };
                  }),
                  commits: (parts.get("commits") ?? []).map((line) => ({ hash: line.slice(0, line.indexOf("\t")), subject: line.slice(line.indexOf("\t") + 1) })),
              }
            : {}),
    };
    const merged =
        state.branch === "" || state.base === ""
            ? null
            : await mergedOf(run, folder, state, {
                  root: one("root"),
                  tip: one("tip"),
                  fork: one("fork"),
                  tree: one("tree"),
                  made: parts.get("made") ?? [],
                  kept: one("kept"),
                  keptIn: parts.has("keptin"),
                  mergedTree: clean ? (merging[0] ?? "") : "",
              });

    // As one commit it is there though its own commits are not: there is nothing left to merge.
    return merged === null ? state : { ...state, ahead: 0, added: 0, removed: 0, conflicts: [], merged };
}

/**
 * Whether the work of a worktree's branch is in the project's (Kurowire's `merged.ts`): as noted at its commit `tip`, by
 * its history (none of its commits is missing there), or by what it holds (merging it would change nothing: squashed).
 * Only what was committed in the worktree counts: a branch nobody committed on is not merged, though all of it is there.
 */
async function mergedOf(
    run: PlaceRun,
    folder: string,
    state: WorktreeState,
    read: { root: string; tip: string; fork: string; tree: string; made: string[]; kept: string; keptIn: boolean; mergedTree: string },
): Promise<WorktreeState["merged"]> {
    const { root, tip, fork, made: log } = read;

    if (tip === "" || state.dirty > 0) {
        return null;
    }

    const [keptTip = "", keptCommit = "", keptAt = ""] = read.kept.split(" ");

    if (keptTip === tip && keptCommit !== "" && read.keptIn) {
        return { commit: keptCommit, at: keptAt === "" ? null : Number(keptAt) };
    }

    const made = log.map((line) => line.split("\t")).flatMap(([hash = "", ...said]) => (MADE.test(said.join("\t")) ? [hash] : []));

    if (made.length === 0) {
        return null;
    }

    const git = (args: string) => run(folder, `git -C ${quote(root)} ${args}`, 120);
    const lines = async (args: string) => {
        const { code, stdout } = await git(args);

        return code === 0 ? stdout.replace(/\r/g, "").split("\n").filter((line) => line !== "") : [];
    };
    let found: { commit: string; at: number | null } | undefined;

    if (state.ahead === 0) {
        // By its history: the newest made here that the project's branch has.
        const missing = new Set(await lines(`rev-list --no-walk ${made.map(quote).join(" ")} --not HEAD`));
        const commit = made.find((each) => !missing.has(each));

        if (commit !== undefined) {
            const [since, reflog] = await Promise.all([lines(`rev-list --ancestry-path ${quote(`${commit}..HEAD`)}`), lines(`log -g --date=unix --format='%H%x09%gd' ${quote(`refs/heads/${state.base}`)}`)]);
            const having = new Set([commit, ...since]);
            const before = reflog.findIndex((line) => !having.has(line.split("\t")[0] ?? ""));
            const seconds = before > 0 ? /@\{(\d+)\}/.exec(reflog[before - 1] ?? "")?.[1] : undefined;

            found = { commit, at: seconds === undefined ? null : Number(seconds) * 1000 };
        }
    } else if (read.mergedTree !== "" && read.mergedTree === read.tree && fork !== "") {
        // By what it holds: merging it would leave the project's tree as it is, and it changed something.
        const { stdout } = await git(`diff --name-only -z ${quote(fork)} ${quote(tip)}`);
        const paths = stdout.split("\0").filter((path) => path !== "");

        if (paths.length > 0) {
            const [last, ...earlier] = await lines(`log --format='%H%x09%ct' ${quote(`${fork}..HEAD`)} -- ${paths.map((path) => quote(`:(top,literal)${path}`)).join(" ")}`);
            const [commit = "HEAD", seconds] = last?.split("\t") ?? [];

            // Of several that changed those files, nothing says which one brought the work.
            found = { commit, at: seconds === undefined || earlier.length > 0 ? null : Number(seconds) * 1000 };
        }
    }

    if (found === undefined) {
        return null;
    }

    await git(`config ${quote(`branch.${state.branch}.pi-merged`)} ${quote(`${tip} ${found.commit} ${found.at ?? ""}`)}`);

    return found;
}

/** How many files a refusal names (Kurowire's `NAMED`). */
const NAMED = 5;
const named = (paths: readonly string[]) => `${paths.slice(0, NAMED).join(", ")}${paths.length > NAMED ? `, and ${paths.length - NAMED} more` : ""}`;

/**
 * Merge the branch of the worktree at `folder` into the branch the project is on, there; nothing is pushed. Refused,
 * changing nothing, while either side has uncommitted work, when there is nothing to merge, or when it would conflict,
 * naming the files (Kurowire's `merge`). `squash`: as one commit. Answers the commit it made, and what it brought.
 */
export async function mergePlaceWorktree(
    run: PlaceRun,
    folder: string,
    { squash, message }: { squash: boolean; message?: string },
): Promise<{ commit: string; into: string; branch: string; files: number; added: number; removed: number }> {
    const state = await worktreeState(run, folder, { full: true });
    const { branch, base: into } = state;

    if (branch === "") {
        throw new Error(`${folder} has no branch checked out: there is nothing to merge.`);
    }

    if (into === "") {
        throw new Error("The project has no branch checked out to merge into.");
    }

    if (state.dirty > 0) {
        throw new Error(`The sector has uncommitted changes (${named(state.files.map((file) => file.path))}): commit them first.`);
    }

    if (state.project.length > 0) {
        throw new Error(`The project has uncommitted changes on ${into} (${named(state.project.map((file) => file.path))}): commit or stash them first.`);
    }

    if (state.ahead === 0) {
        throw new Error(state.merged !== null ? `${into} has everything on ${branch} already: there is nothing to merge.` : `${branch} has no commits that ${into} has not: there is nothing to merge.`);
    }

    if (state.conflicts.length > 0) {
        throw new Error(`Merging would conflict with ${into} in ${named(state.conflicts)}. Merge ${into} into ${branch} in the sector, resolve it there, commit, then merge again.`);
    }

    const words = (message ?? "").trim() === "" ? `Merge ${branch}` : message!.trim();
    const ref = quote(`refs/heads/${branch}`);
    const { machineId } = parsePlace(folder);
    const top = (await run(folder, "git rev-parse --path-format=absolute --git-common-dir")).stdout.trim().replace(/\/$/, "").replace(/\/\.git$/, "");
    const tip = (await run(folder, "git rev-parse HEAD")).stdout.trim();
    const script = [
        squash
            ? `if git merge -q --squash ${ref}; then git commit -q -m ${quote(words)} || { git reset -q --merge; exit 4; }; else git reset -q --merge; exit 4; fi`
            : `git merge -q --no-ff -m ${quote(words)} ${ref} || { git merge --abort; exit 4; }`,
        `c=$(git rev-parse --short HEAD)`,
        `git config ${quote(`branch.${branch}.pi-merged`)} "${tip} $(git rev-parse HEAD) ${Date.now()}"`,
        `printf '@@merged\\t%s\\n' "$c"`,
    ].join("\n");
    const merged = await run(formatPlace(machineId === undefined ? { path: top } : { machineId, path: top }), script, 600);
    const commit = /^@@merged\t(\S+)$/m.exec(merged.stdout)?.[1];

    if (merged.code !== 0 || commit === undefined) {
        throw new Error(`git could not merge: ${(merged.stderr || merged.stdout).trim().split("\n").slice(0, 4).join(" ").slice(0, 600)}`);
    }

    return { commit, into, branch, files: state.changed?.length ?? 0, added: state.added, removed: state.removed };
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
