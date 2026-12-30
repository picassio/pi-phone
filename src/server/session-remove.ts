/**
 * Removing archived sessions for good (PP-573, from pi-pocket #367 and #396): the owner's, from Menu › Storage, a
 * session's menu, or Pi's `session_remove` after the owner's card. One commit takes the session out of the app
 * (`pocket.sessions` to `pocket.deleted`), out of everyone's folder groups and rails, and retires its artifacts; the
 * session search's index lets it go (PP-588, `forgetSessions`); then its runs and schedules stop, its own worktree goes (its branch stays), and the files uploaded to it on the phone go.
 * Uploads on a machine stay there (the owner's decision, 2026-12-05). Its rows stay in the database until a cleanup at a
 * start purges them (`db-maintenance.ts`): never behind the open storage.
 *
 * A session stays when Pi works in it, when a session forked from it still reads its history (remove the fork first, or
 * with it: forks go first), when its worktree has uncommitted changes, an env file git ignores, another session in it,
 * or work running there, and when it is the Wiki capture session. Each says why.
 *
 * Each step after the commit can run again: a start finishes what a stop left (`resume`).
 */
import { lstat, opendir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import { retireArtifacts } from "./artifact-delete.ts";
import type { User } from "./config.ts";
import { DATABASE } from "./db-maintenance.ts";
import { DeletedDoc, KeptPagesDoc, type RemovedSession, SessionGroupsDoc, type SessionMeta, SessionsDoc } from "./docs.ts";
import { describe, HttpError } from "./errors.ts";
import { git } from "./git.ts";
import { maintenanceJob } from "./storage-cleanup.ts";
import { inWorktree, removeWorktree, type Worktree } from "./worktrees.ts";
import { UPKEEP } from "./step-check.ts";

const context = BACKGROUND_CONTEXT;
/** The most files one look into a folder reads: past it, a worktree counts as holding an env file. */
const MAX_COUNTED = 200_000;
/** At most this many in one request. */
export const MAX_REMOVED = 500;

export type WorktreeState = "clean" | "changes" | "shared" | "busy" | "env";

export type RemovalPlan = {
    id: number;
    title: string;
    updatedAt: number;
    cwd: string;
    /** Why it cannot go now: in words (Pi's), and as a reason the app says in the person's language. */
    blocked?: string;
    stays?: StayReason;
    /** The sessions forked from it that stay in the app (`fork`). */
    forkTitles?: string[];
    /** A session forked from it that is archived too: it goes first when both are chosen. */
    forks: number[];
    worktree?: { path: string; branch: string; state: WorktreeState };
    uploadBytes: number;
    /** About what its rows take in the database, its subagents' too. */
    dbBytes?: number;
    schedules: number;
};

export type RemovalOutcome = { id: number; title: string; done: boolean; why?: string; stays?: StayReason; forkTitles?: string[]; freed?: number; left?: string[] };

/** Why a session stays: the app's Storage sheet says each in the person's language (`web/sheets/storage.js`). */
export type StayReason = "archive" | "wiki-capture" | "busy" | "fork" | "worktree-busy" | "worktree-shared" | "worktree-changes" | "worktree-env";

/** The reason in words, for Pi and the log. */
export function stayText(reason: StayReason, forkTitles: readonly string[] = []): string {
    switch (reason) {
        case "archive":
            return "Archive it first.";
        case "wiki-capture":
            return "It is the Wiki capture session: the wiki's captures run there.";
        case "busy":
            return "Pi is working in it. Stop it first.";
        case "fork":
            return forkTitles.length === 1
                ? `\u201c${forkTitles[0]}\u201d was forked from it and reads its history. Remove that session first, or with it.`
                : `${forkTitles.map((title) => `\u201c${title}\u201d`).join(", ")} were forked from it and read its history. Remove those sessions first, or with it.`;
        case "worktree-busy":
            return "Pi is working in its worktree. Stop it first.";
        case "worktree-shared":
            return "Another session works in its worktree. Move that one to another folder first.";
        case "worktree-changes":
            return "Its worktree has uncommitted changes. Commit or discard them first.";
        case "worktree-env":
            return "Its worktree has an env file that git ignores. Move or delete it first.";
    }
}

/** `.env`, `.env.local`, `prod.env`: a file of variables. Templates (`.env.example`) are not. */
export function isEnvFile(name: string): boolean {
    const lower = name.toLowerCase();

    if (lower === ".env") {
        return true;
    }

    if (lower.startsWith(".env.")) {
        return !/^\.env\.(example|sample|template|dist|defaults)$/.test(lower);
    }

    return lower.length > 4 && lower.endsWith(".env");
}

/** Bytes under a folder, links not followed; 0 when it is not there. */
async function sizeOf(path: string): Promise<number> {
    let bytes = 0;
    let counted = 0;
    const walk = async (folder: string): Promise<void> => {
        const dir = await opendir(folder).catch(() => undefined);

        if (dir === undefined) {
            return;
        }

        for await (const entry of dir) {
            if (++counted > MAX_COUNTED) {
                return;
            }

            const full = join(folder, entry.name);

            if (entry.isDirectory()) {
                await walk(full);
            } else if (entry.isFile()) {
                bytes += (await lstat(full).catch(() => undefined))?.size ?? 0;
            }
        }
    };

    await walk(path);

    return bytes;
}

async function exists(path: string): Promise<boolean> {
    return (await lstat(path).catch(() => undefined)) !== undefined;
}

/**
 * Whether a worktree holds an env file git ignores, also inside an ignored folder (`node_modules` is not read):
 * `git worktree remove` would delete it with no word. More files than `MAX_COUNTED` count as holding one.
 */
async function hasIgnoredEnv(path: string): Promise<boolean> {
    const listed = await git(path, ["status", "--porcelain", "-z", "--ignored"]);
    let counted = 0;
    const walk = async (folder: string): Promise<boolean> => {
        const dir = await opendir(folder).catch(() => undefined);

        if (dir === undefined) {
            return false;
        }

        for await (const entry of dir) {
            if (++counted > MAX_COUNTED || isEnvFile(entry.name)) {
                return true;
            }

            if (entry.isDirectory() && entry.name !== "node_modules" && (await walk(join(folder, entry.name)))) {
                return true;
            }
        }

        return false;
    };

    for (const entry of listed.split("\0")) {
        if (!entry.startsWith("!! ")) {
            continue;
        }

        const name = entry.slice(3);

        if (name.endsWith("/") && basename(name) === "node_modules") {
            continue;
        }

        if (name.endsWith("/") ? await walk(join(path, name)) : isEnvFile(basename(name))) {
            return true;
        }
    }

    return false;
}

export class SessionRemoval {
    readonly #app: PocketApp;

    constructor(app: PocketApp) {
        this.#app = app;
    }

    #requireOwner(user: User): void {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can remove sessions for good.");
        }
    }

    #ids(ids: unknown): ConversationId[] {
        if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_REMOVED || !ids.every((id) => Number.isSafeInteger(id) && Number(id) > 0)) {
            throw new HttpError(400, `Give the sessions as 1 to ${MAX_REMOVED} numbers.`);
        }

        return [...new Set(ids.map((id) => Number(id) as unknown as ConversationId))];
    }

    #uploads(id: number): string {
        return join(this.#app.dataDir, "uploads", String(id));
    }

    async #worktree(id: ConversationId, worktree: Worktree): Promise<NonNullable<RemovalPlan["worktree"]>> {
        const app = this.#app;
        const inside = (cwd: string) => inWorktree(worktree, cwd);
        const mine = new Set(app.conversationsOf(id).map(Number));
        let state: WorktreeState = "clean";

        if (app.busyConversations().some((busy) => inside(app.cwdOf(busy)))) {
            state = "busy";
        } else if (Object.keys(app.sessionCatalogue()).some((other) => !mine.has(Number(other)) && inside(app.cwdOf(Number(other) as unknown as ConversationId)))) {
            state = "shared";
        } else if ((await git(worktree.path, ["status", "--porcelain"]).catch(() => "unreadable")).trim() !== "") {
            state = "changes";
        } else if (await hasIgnoredEnv(worktree.path).catch(() => true)) {
            state = "env";
        }

        return { path: worktree.path, branch: worktree.branch, state };
    }

    /** Sessions forked from `id` or one of its subagents (PP-697) that are still in the app. */
    #forks(id: ConversationId, catalogue: Readonly<Record<string, SessionMeta>>): number[] {
        const app = this.#app;

        return Object.entries(catalogue)
            .filter(([, meta]) => meta.forkedFrom !== undefined && app.rootOf(meta.forkedFrom.id as unknown as ConversationId) === id)
            .map(([key]) => Number(key));
    }

    async #plan(id: ConversationId, going: ReadonlySet<number>): Promise<RemovalPlan | undefined> {
        const app = this.#app;
        const catalogue = app.sessionCatalogue();
        const meta = catalogue[String(id)];

        if (meta === undefined || meta.pip !== undefined) {
            return undefined;
        }

        const tree = app.conversationsOf(id);
        const forks = this.#forks(id, catalogue);
        const staying = forks.filter((fork) => !going.has(fork));
        const worktree = meta.worktree === undefined || !(await exists(meta.worktree.path)) ? undefined : await this.#worktree(id, meta.worktree);
        let schedules = 0;
        let uploadBytes = 0;

        for (const each of tree) {
            schedules += (await app.schedules.list(each)).length;
            uploadBytes += await sizeOf(this.#uploads(Number(each)));
        }

        const titles = staying.map((fork) => catalogue[String(fork)]?.title ?? "New session");
        const stays: StayReason | undefined =
            meta.archived !== true
                ? "archive"
                : meta.wikiCapture === true
                  ? "wiki-capture"
                  : tree.some((each) => app.isBusy(each))
                    ? "busy"
                    : staying.length > 0
                      ? "fork"
                      : worktree?.state === "clean" || worktree === undefined
                        ? undefined
                        : `worktree-${worktree.state}`;
        const blocked = stays === undefined ? undefined : stayText(stays, titles);

        return {
            id: Number(id),
            title: meta.title ?? "New session",
            updatedAt: meta.updatedAt,
            cwd: meta.cwd,
            ...(blocked === undefined || stays === undefined ? {} : { blocked, stays, ...(stays === "fork" ? { forkTitles: titles } : {}) }),
            forks,
            ...(worktree === undefined ? {} : { worktree }),
            uploadBytes,
            schedules,
        };
    }

    /**
     * What removing these sessions does (without ids: every archived session but the Wiki capture's), oldest first:
     * each one's size on the phone and in the database (`sizes`, read in a worker), and why one cannot go now.
     */
    async plan(user: User, ids?: unknown, { sizes = true }: { sizes?: boolean } = {}): Promise<RemovalPlan[]> {
        this.#requireOwner(user);
        const catalogue = this.#app.sessionCatalogue();
        const chosen =
            ids === undefined
                ? Object.entries(catalogue)
                      .filter(([, meta]) => meta.archived === true && meta.wikiCapture !== true && meta.pip === undefined)
                      .map(([key]) => Number(key) as unknown as ConversationId)
                : this.#ids(ids);
        const going = new Set(chosen.map(Number));
        const plans: RemovalPlan[] = [];

        for (const id of chosen) {
            const plan = await this.#plan(id, going);

            if (plan !== undefined) {
                plans.push(plan);
            }
        }

        if (sizes && plans.length > 0) {
            const bytes = await maintenanceJob<Record<string, number>>({
                job: "sizes",
                file: join(this.#app.dataDir, DATABASE),
                ids: plans.map((plan) => plan.id),
            });

            for (const plan of plans) {
                plan.dbBytes = bytes[String(plan.id)] ?? 0;
            }
        }

        return plans.sort((a, b) => a.updatedAt - b.updatedAt);
    }

    /** Forks before the sessions they came from, so a parent and its fork chosen together both go. */
    #ordered(ids: readonly ConversationId[]): ConversationId[] {
        const catalogue = this.#app.sessionCatalogue();
        const set = new Set(ids.map(Number));
        const depth = (id: number): number => {
            let count = 0;

            for (let meta = catalogue[String(id)]; meta?.forkedFrom !== undefined && set.has(meta.forkedFrom.id) && count < 64; meta = catalogue[String(meta.forkedFrom.id)]) {
                count += 1;
            }

            return count;
        };

        return [...ids].sort((a, b) => depth(Number(b)) - depth(Number(a)));
    }

    /** Remove these archived sessions for good, one by one; each says whether it went, and why not. */
    async remove(user: User, ids: unknown): Promise<RemovalOutcome[]> {
        this.#requireOwner(user);
        const chosen = this.#ordered(this.#ids(ids));
        const outcomes: RemovalOutcome[] = [];
        const going = new Set(chosen.map(Number));

        for (const id of chosen) {
            outcomes.push(await this.#removeOne(user, id, going));
        }

        await this.#app.sweepBrowsers(Date.now()).catch((error: unknown) => this.#app.log(`browser: after a removal: ${describe(error)}`));

        return outcomes;
    }

    async #removeOne(user: User, id: ConversationId, going: ReadonlySet<number>): Promise<RemovalOutcome> {
        const app = this.#app;
        const plan = await this.#plan(id, going);

        if (plan === undefined) {
            return { id: Number(id), title: `#${String(id)}`, done: false, why: "There is no such session." };
        }

        if (plan.blocked !== undefined) {
            return { id: plan.id, title: plan.title, done: false, why: plan.blocked, ...(plan.stays === undefined ? {} : { stays: plan.stays }), ...(plan.forkTitles === undefined ? {} : { forkTitles: plan.forkTitles }) };
        }

        const tree = app.conversationsOf(id).map(Number);

        await app.harness.commit(async (tx) => {
            const sessions = await tx.doc(SessionsDoc);
            const meta = sessions.items[String(id)];

            // Looked at again in the commit: archived, and no fork made meanwhile.
            if (meta?.archived !== true || meta.pip !== undefined || meta.wikiCapture === true) {
                throw new HttpError(409, "It is not an archived session anymore.");
            }

            if (Object.entries(sessions.items).some(([key, other]) => other.forkedFrom?.id === Number(id) && !going.has(Number(key)))) {
                throw new HttpError(409, "A session was forked from it meanwhile.");
            }

            delete sessions.items[String(id)];
            const record: RemovedSession = {
                ...(meta.title === undefined ? {} : { title: meta.title }),
                cwd: meta.cwd,
                conversations: tree,
                by: user.id,
                at: Date.now(),
                ...(plan.worktree?.state === "clean" && meta.worktree !== undefined ? { worktree: meta.worktree } : {}),
            };

            (await tx.doc(DeletedDoc)).items[String(id)] = record;
            const groups = await tx.doc(SessionGroupsDoc);

            for (const of of Object.values(groups.users)) {
                if (Object.hasOwn(of.members, String(id))) {
                    delete of.members[String(id)];
                }
            }

            const kept = await tx.doc(KeptPagesDoc);

            for (const [person, pages] of Object.entries(kept.users)) {
                const left = pages.filter((page) => !tree.includes(page.conversation));

                if (left.length !== pages.length) {
                    kept.users[person] = left;
                }
            }

            for (const each of tree) {
                await retireArtifacts(tx, each as unknown as ConversationId, null);
            }
        }, context);

        // Out of the session search at once (PP-588), with its subagents and what is under it. An index that could not
        // open loses nothing: the build's first pass takes out every conversation the catalogue no longer has.
        try {
            app.sessionSearch.forgetSessions([Number(id)]);
        } catch (error) {
            app.log(`session search: the removed session ${String(id)} stays in the index until its next pass: ${describe(error)}`);
        }

        const record = (await app.harness.snapshot(DeletedDoc, context))?.items[String(id)];
        const finished = record === undefined ? { freed: 0, left: [] } : await this.#finish(id, record);

        app.log(`Removed the session ${String(id)} (${plan.title}) for good: ${finished.freed} bytes of files freed${finished.left.length === 0 ? "" : `; left: ${finished.left.join("; ")}`}.`);

        return { id: plan.id, title: plan.title, done: true, freed: finished.freed, ...(finished.left.length === 0 ? {} : { left: finished.left }) };
    }

    /** What follows the commit: each step on its own, so one that fails leaves the others done, and says so. */
    async #finish(id: ConversationId, record: RemovedSession): Promise<{ freed: number; left: string[] }> {
        const app = this.#app;
        const left: string[] = [];
        let freed = 0;
        const step = async (what: string, run: () => Promise<unknown>) => {
            try {
                await run();
            } catch (error) {
                left.push(`${what}: ${describe(error)}`);
            }
        };
        const tree = new Set(record.conversations);

        for (const each of record.conversations) {
            const conversation = each as unknown as ConversationId;

            await step("its schedules", async () => {
                for (const schedule of await app.schedules.list(conversation)) {
                    await app.schedules.cancel(conversation, schedule.id, UPKEEP);
                }
            });
        }

        // Whatever work is left in them (subagents' anchors, watches): a purge leaves conversations with live tasks.
        await step("its unfinished work", async () => {
            const live = (await app.harness.inspect(context)).tasks.filter((task) => tree.has(Number(task.record.conversationId)));

            for (const task of live) {
                await app.harness.abortTask(task.record.id, context).catch(() => undefined);
            }
        });

        if (record.worktree !== undefined) {
            const worktree = record.worktree;

            await step(`its worktree ${worktree.path}`, async () => {
                if (!(await exists(worktree.path))) {
                    return;
                }

                if (await hasIgnoredEnv(worktree.path).catch(() => true)) {
                    throw new Error("It has an env file that git ignores; it stays.");
                }

                const size = await sizeOf(worktree.path);

                await removeWorktree(worktree, false);
                freed += size;
            });
        }

        for (const each of record.conversations) {
            await step(`its uploads (${each})`, async () => {
                const folder = this.#uploads(each);
                const size = await sizeOf(folder);

                await rm(folder, { recursive: true, force: true });
                freed += size;
            });
        }

        await app.harness.commit(async (tx) => {
            const item = (await tx.doc(DeletedDoc)).items[String(id)];

            if (item !== undefined) {
                item.done = Date.now();

                if (left.length > 0) {
                    item.left = left;
                }
            }
        }, context);

        return { freed, left };
    }

    /** At a start: finish the removals a stop cut short. */
    async resume(): Promise<void> {
        const items = (await this.#app.harness.snapshot(DeletedDoc, context))?.items ?? {};

        for (const [key, record] of Object.entries(items)) {
            if (record.done === undefined) {
                await this.#finish(Number(key) as unknown as ConversationId, record).catch((error: unknown) =>
                    this.#app.log(`The removal of session ${key} could not go on: ${describe(error)}`),
                );
            }
        }
    }
}
