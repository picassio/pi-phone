/**
 * Everything at work right now, from Pi Durable's task graph: answers being written, tool calls, compactions,
 * subagents, and scheduled messages, with the calls waiting for approval, grouped by the session they belong to.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ConversationId, LiveDoc, type TaskGraphNode } from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";
import { ScheduleDoc, SubagentsDoc, subagentNameOf } from "./docs.ts";
import { PHONE } from "./background.ts";
import { HttpError } from "./errors.ts";
import type { JobsHost, LeftProcessView, ProcessesHost } from "./host.ts";
import type { SessionSource } from "./session-feed.ts";
import { COMMAND_TASK } from "./extension-commands.ts";
import { type JobRecord, type JobView, jobView, shownJobs } from "./jobs.ts";
import { projectEntry } from "./projection.ts";
import { describeMoment, describeRepeat, nextRepeat, type Repeat } from "./when.ts";
import { countWork } from "./work.ts";

const context = BACKGROUND_CONTEXT;

export type RunningTask = {
    id: number;
    /** The task kind as Pi Durable names it, such as `pi.tool`. */
    kind: string;
    /** What it does, in words. */
    label: string;
    status: string;
    /** The conversation it works in: the session, or one of its subagents. */
    conversationId: number;
    /** A subagent's name, when the task works in one. */
    subagent?: string;
    /** For a scheduled message: the schedule, to cancel it. */
    scheduleId?: string;
    /** When this server first saw the task at work: its start, or the server's, for one that ran on across a restart. */
    since?: number;
};

export type RunningSession = {
    id: number;
    title: string;
    busy: boolean;
    approvals: number;
    tasks: RunningTask[];
};

/** A session on the Running now board (PP-355): what is at work there, with what the board says about the session. */
export type BoardSession = RunningSession & {
    cwd?: string;
    model?: string;
    /** What Pi spent in it, its subagents included. */
    spent: number;
    /** The oldest call waiting for approval there, as the session list shows it. */
    approval?: { tool: string; subject: string; since: number };
    /** The last message sent to it, which its run works on: who sent it, when, and its text, cut at `PROMPT_CHARS`. */
    prompt?: BoardPrompt;
    /** What its commands (its subagents' too) left running (PP-704). */
    processes?: BoardProcess[];
};

/** A process tree a session's command left running, as Running now shows it (`background.ts`). */
export type BoardProcess = {
    key: string;
    pid: number;
    /** How many processes the tree has. */
    count: number;
    command: string;
    since: number;
    ports: number[];
    /** The machine's name, when it runs on one: Stop asks first there. */
    machine?: string;
    /** The subagent whose command left it. */
    subagent?: string;
    file?: string;
    tail?: string;
};

export type BoardPrompt = { text: string; from?: string; at?: number };

/** How much of the last message the board sends: enough to read, not a whole pasted file. */
const PROMPT_CHARS = 2000;

/** How many of a session's newest entries the board looks through for its last message: a long run's tool calls. */
const PROMPT_SCAN = 400;

/** A scheduled message on the board, with what the session's sheet shows and the times it goes out next. */
export type BoardSchedule = {
    id: string;
    /** The session it goes to. */
    session: number;
    sessionTitle: string;
    /** The session's folder, for its colour. */
    sessionCwd?: string;
    text: string;
    next: number;
    every?: Repeat;
    /** Its repeat in words: "every 2 hours", "weekdays at 08:00"; absent for one that goes out once. */
    repeat?: string;
    zone: string;
    /** Who set it; absent when Pi did. */
    by?: string;
    /** For one Pi set up: whom Pi worked for then. */
    requestedBy?: string;
    createdAt: number;
    runs: number;
    /** Times it skipped while its last message waited in the queue (PP-571). */
    skipped?: number;
    /** Times it skipped because a spend limit held it back (PP-596). */
    spendSkipped?: number;
    /** Paused (PP-574): it goes out at no time until resumed, so it has no `upcoming` times. */
    paused?: true;
    /** The next times it goes out, the first being `next`: up to `UPCOMING`, within `UPCOMING_MS`. */
    upcoming: number[];
    /** Why it would not go out now (a spend limit, or nobody left to steer): at its time it is cancelled. */
    held?: string;
    /** At its time it skips instead of being cancelled: a repeat that a spend limit holds back (PP-596). */
    heldSkips?: true;
};

export type RunningBoard = {
    sessions: BoardSession[];
    schedules: BoardSchedule[];
    /** Background jobs (PP-733): those running, and those a restart cut off lately (`shownJobs`), newest first. */
    jobs: JobView[];
    now: number;
};

/** Whether `user` may see a job: the owner every one, anyone else one that works for a session they may see. */
function maySeeJob(app: PocketApp, user: User, record: JobRecord): boolean {
    return user.role === "owner" || (record.conversation !== undefined && app.canSee(user, record.conversation as unknown as ConversationId));
}

/** The jobs Running now shows this person. */
export function boardJobs(app: PocketApp, user: User): JobView[] {
    const shown = shownJobs(app.jobs.list(), Date.now()).filter((record) => maySeeJob(app, user, record));

    countWork("running.jobs", shown.length);

    return shown.map(jobView);
}

/** Background jobs for Pi's `jobs` tool (`host.runningJobs`, PP-733), as the person Pi works for may see them. */
export function jobsHost(app: PocketApp): JobsHost {
    const titleOf = (session: number): string => app.sessionCatalogue()[String(session)]?.title ?? "New session";
    const withTitle = (record: JobRecord) => {
        const view = jobView(record);
        const session = record.conversation === undefined ? undefined : Number(app.rootOf(record.conversation as unknown as ConversationId));

        return session === undefined ? view : { ...view, session, title: titleOf(session) };
    };

    return {
        list(source, filter) {
            const person = app.sessionFeed.person(source);

            return app.jobs
                .list(filter.phase === undefined ? {} : { phase: filter.phase })
                .filter((record) => maySeeJob(app, person, record))
                .map(withTitle);
        },
        get(source, id) {
            const person = app.sessionFeed.person(source);
            const record = app.jobs.get(id);

            if (record === undefined || !maySeeJob(app, person, record)) {
                throw new Error(`No job has the id ${id}: list them with jobs.`);
            }

            return withTitle(record);
        },
    };
}

/** How many of a repeat's next times the board gets, and how far ahead it looks for them. */
const UPCOMING = 24;
const UPCOMING_MS = 8 * 24 * 60 * 60_000;

/**
 * When this server first saw each live task: the task graph keeps no start time, so the board's elapsed times count
 * from here. Tasks that ended are dropped on the next read.
 */
const firstSeen = new Map<string, number>();

function seenSince(nodes: readonly TaskGraphNode[], now: number): Map<string, number> {
    const live = new Set(nodes.map((node) => String(node.id)));

    for (const id of firstSeen.keys()) {
        if (!live.has(id)) {
            firstSeen.delete(id);
        }
    }

    for (const id of live) {
        if (!firstSeen.has(id)) {
            firstSeen.set(id, now);
        }
    }

    return firstSeen;
}

/** The live tasks, as one read of the task graph. */
async function liveTasks(app: PocketApp): Promise<TaskGraphNode[]> {
    const graph = await app.harness.watchTaskGraph(context);

    try {
        return Object.values(graph.value.tasks);
    } finally {
        await graph.stop();
    }
}

/** What a task does, in words, from what its conversation's documents say about it. */
async function describeTask(
    app: PocketApp,
    node: TaskGraphNode,
    user: User,
): Promise<Pick<RunningTask, "label" | "scheduleId"> | undefined> {
    const id = node.conversationId;

    switch (node.kind) {
        case "pi.generation":
            return { label: "writing an answer" };

        case "pi.tool": {
            const slot = (await app.harness.snapshot(LiveDoc, id, context))?.tools?.find(
                (each) => each.taskId === node.id,
            );

            return { label: slot === undefined ? "running a tool" : `running ${slot.name}` };
        }

        case "pi.compaction":
            return { label: "compacting the context" };
        case "pocket.subagent-reporter":
            return { label: "waiting for a subagent's answer" };
        // PP-506: the helper's own run shows on its own, as a subagent's does.
        case "pocket.better":
            return { label: "deepening a prompt (/better)" };
        case "pocket.follow-failure":
            return { label: "waiting for a failed subagent to answer a message" };

        case "pocket.subagent-courier": {
            const held = (await app.harness.snapshot(SubagentsDoc, id, context))?.held;

            return {
                label:
                    held === undefined
                        ? "taking subagents' reports to Pi at its next pause"
                        : `holding subagents' reports: ${held}`,
            };
        }

        case "pocket.schedule": {
            const schedule = Object.values(
                (await app.harness.snapshot(ScheduleDoc, id, context))?.items ?? {},
            ).find((each) => each.taskId === node.id);

            if (schedule === undefined) {
                return { label: "a scheduled message" };
            }

            return {
                label: `scheduled for ${describeMoment(schedule.next, schedule.zone)}: ${schedule.text}`,
                scheduleId: schedule.id,
            };
        }

        case COMMAND_TASK: {
            const command = await app.extensionCommands.named(node.id);

            if (command?.scope !== "conversation" && user.role !== "owner") {
                return undefined;
            }

            return {
                label:
                    command === undefined
                        ? "running an extension command"
                        : `running /${command.name}`,
            };
        }

        case "pocket.shell": {
            const command = await app.shell.describe(node.id);

            return { label: command === undefined ? "running a command" : `running ${command}` };
        }

        default:
            return { label: node.kind };
    }
}

/** The sessions this person can see that have something at work, busiest first. */
export async function runningNow(app: PocketApp, user: User): Promise<RunningSession[]> {
    const sessions = new Map<ConversationId, RunningSession>();

    const session = async (conversationId: ConversationId): Promise<RunningSession> => {
        const root = app.rootOf(conversationId);
        let entry = sessions.get(root);

        if (entry === undefined) {
            entry = {
                id: Number(root),
                title: await app.conversationTitle(root),
                busy: false,
                approvals: 0,
                tasks: [],
            };
            sessions.set(root, entry);
        }

        if (app.isBusy(conversationId)) {
            entry.busy = true;
        }

        return entry;
    };

    const nodes = await liveTasks(app);
    const since = seenSince(nodes, Date.now());

    countWork("running.tasks", nodes.length);

    for (const node of nodes) {
        // A subagent's anchor stays for as long as the subagent does, doing nothing: its work shows on its own.
        if (node.kind === "pocket.subagent-anchor" || !app.canSee(user, node.conversationId)) {
            continue;
        }

        const description = await describeTask(app, node, user);

        if (description === undefined) {
            continue;
        }

        const parent = app.parentOf(node.conversationId);
        // A retired one (PP-515) a person talks to keeps its name.
        const subagent =
            parent === undefined
                ? undefined
                : subagentNameOf(await app.harness.snapshot(SubagentsDoc, parent, context), node.conversationId);

        (await session(node.conversationId)).tasks.push({
            id: Number(node.id),
            kind: node.kind,
            status: node.state.status,
            conversationId: Number(node.conversationId),
            since: since.get(String(node.id)) ?? Date.now(),
            ...(subagent === undefined ? {} : { subagent }),
            ...description,
        });
    }

    for (const approval of app.approvals.all()) {
        if (app.canSee(user, approval.conversationId)) {
            (await session(approval.conversationId)).approvals++;
        }
    }

    return [...sessions.values()].sort(
        (a, b) => Number(b.busy) - Number(a.busy) || b.tasks.length - a.tasks.length,
    );
}

/**
 * A schedule's next times, kept until it goes out (its `next` moves), changes, or ends: the board asks every 2 seconds,
 * and a clock repeat's times cost a time zone lookup each.
 */
const upcomingKept = new Map<string, { key: string; times: number[] }>();

/** Each session's last message, kept while its newest entry stays the same: a run adds entries, and the board asks often. */
const promptKept = new Map<number, { newest: number; prompt: BoardPrompt | undefined }>();

/** The last message sent to a session: the newest person's (or a schedule's) entry, looked for from the newest back. */
async function lastPrompt(app: PocketApp, id: ConversationId): Promise<BoardPrompt | undefined> {
    const conversation = await app.harness.conversation(id, context);

    if (conversation === undefined) {
        return undefined;
    }

    let page = await conversation.entries({}, 32, undefined, context);
    const newest = Number(page.items[0]?.id ?? 0);
    const kept = promptKept.get(Number(id));

    if (kept?.newest === newest) {
        return kept.prompt;
    }

    let prompt: BoardPrompt | undefined;
    let seen = 0;

    for (;;) {
        for (const entry of page.items) {
            if (entry.kind !== "pi.user") {
                continue;
            }

            const shown = projectEntry(entry);

            if (shown?.kind === "user") {
                prompt = {
                    text: shown.text.length > PROMPT_CHARS ? `${shown.text.slice(0, PROMPT_CHARS - 1)}…` : shown.text,
                    ...(shown.from === undefined ? {} : { from: shown.from }),
                    ...(shown.at === undefined ? {} : { at: shown.at }),
                };
                break;
            }
        }

        seen += page.items.length;

        if (prompt !== undefined || page.next === undefined || seen >= PROMPT_SCAN) {
            break;
        }

        page = await conversation.entries({}, 64, page.next, context);
    }

    promptKept.set(Number(id), { newest, prompt });

    return prompt;
}

/**
 * Stop a process tree session `id`'s commands left running (PP-704), for someone who may steer it. One on a machine
 * stops only with `confirm` (the person said yes to the app's question): a dev server there may be someone else's work.
 */
export async function stopLeftProcess(app: PocketApp, user: User, id: ConversationId, body: { key?: unknown; confirm?: unknown }): Promise<{ stopped: boolean; left: number }> {
    app.requireSee(user, id);
    app.requireSteer(user);
    const found = typeof body.key === "string" ? app.background.find(body.key) : undefined;

    if (found === undefined || found.session !== Number(app.rootOf(id))) {
        throw new HttpError(404, "Nothing with that id is left running in this session: it may have ended.");
    }

    if (found.place !== PHONE && body.confirm !== true) {
        throw new HttpError(409, `It runs on ${found.machine ?? "a machine"}: say yes to stop it there (confirm).`);
    }

    return await app.background.stop(found.key);
}

/** What sessions' commands left running, for Pi's tool (`host.processes`, PP-704), as the person Pi works for may see it. */
export function processesHost(app: PocketApp): ProcessesHost {
    const titleOf = (session: number): string => app.sessionCatalogue()[String(session)]?.title ?? "New session";
    // The tree `key`, when the person Pi works for may steer its session, as they are now.
    const steerable = (source: SessionSource, key: string) => {
        const person = app.sessionFeed.person(source);
        const found = app.background.find(key);

        if (found === undefined || !app.canSee(person, found.session as unknown as ConversationId)) {
            throw new Error(`Nothing left running has the id ${key}: it may have ended. List them again.`);
        }

        app.rightNow(person, found.session as unknown as ConversationId, "steer");

        return found;
    };
    const view = (session: number, each: BoardProcess): LeftProcessView => ({ ...each, session, title: titleOf(session) });

    return {
        async list(source, all) {
            const person = app.sessionFeed.person(source);
            // A person (PP-723: the Grid's Kill, for whoever pressed) has no session of their own: `all` only.
            const root = typeof source === "object" ? undefined : Number(app.rootOf(source as ConversationId));

            await app.background.lookAll();
            const processes: LeftProcessView[] = [];

            for (const [session, list] of await leftOf(app, person)) {
                if (all || session === root) {
                    processes.push(...list.map((each) => view(session, each)));
                }
            }

            return {
                processes,
                problems: app.background.problems().map((each) => `${each.machine ?? "this phone"}: ${each.error}`),
            };
        },
        find(source, key) {
            const found = steerable(source, key);

            return {
                key: found.key,
                session: found.session,
                title: titleOf(found.session),
                ...(found.machine === undefined ? {} : { machine: found.machine }),
                pid: found.pid,
                count: found.pids.length,
                command: found.command,
                since: found.since,
                ports: found.ports,
            };
        },
        stop: (source, key) => app.background.stop(steerable(source, key).key),
    };
}

/** What the sessions this person may see left running, by session, oldest first. */
async function leftOf(app: PocketApp, user: User): Promise<Map<number, BoardProcess[]>> {
    const left = new Map<number, BoardProcess[]>();

    const catalogue = app.sessionCatalogue();

    for (const each of app.background.all().sort((a, b) => a.since - b.since)) {
        // A session removed since keeps no row; its processes stay Pi's to stop with a command.
        if (catalogue[String(each.session)] === undefined || !app.canSee(user, each.session as unknown as ConversationId)) {
            continue;
        }

        const parent = each.conversation === each.session ? undefined : app.parentOf(each.conversation as unknown as ConversationId);
        const subagent =
            parent === undefined
                ? undefined
                : subagentNameOf(await app.harness.snapshot(SubagentsDoc, parent, context), each.conversation as unknown as ConversationId);

        left.set(each.session, [
            ...(left.get(each.session) ?? []),
            {
                key: each.key,
                pid: each.pid,
                count: each.pids.length,
                command: each.command,
                since: each.since,
                ports: each.ports,
                ...(each.machine === undefined ? {} : { machine: each.machine }),
                ...(subagent === undefined ? {} : { subagent }),
                ...(each.file === undefined ? {} : { file: each.file }),
                ...(each.tail === undefined ? {} : { tail: each.tail }),
            },
        ]);
    }

    return left;
}

/** A repeat's next times after `next`, up to `UPCOMING` of them within `UPCOMING_MS`. */
function upcomingOf(id: string, next: number, every: Repeat | undefined, zone: string): number[] {
    if (every === undefined) {
        return [next];
    }

    const key = `${next} ${zone} ${JSON.stringify(every)}`;
    const kept = upcomingKept.get(id);

    if (kept?.key === key) {
        return kept.times;
    }

    const times = [next];
    let at = next;

    while (times.length < UPCOMING) {
        at = nextRepeat(every, at, zone);

        if (at - next > UPCOMING_MS) {
            break;
        }

        times.push(at);
    }

    upcomingKept.set(id, { key, times });

    return times;
}

/**
 * The Running now board (PP-355, from pi-pocket 0.28 #232): the sessions at work, with their folder, model, spend, the
 * call they wait on and the message they work on, and every scheduled message this person may see, soonest first, with
 * its next times and whether it is held.
 */
export async function runningBoard(app: PocketApp, user: User): Promise<RunningBoard> {
    // Each answer to a tab's poll, every 2 s while its sheet is open (PP-727): what it reads is counted.
    countWork("running.read");
    // A scheduled message waits, it does not work: it is in the schedules, and a session with nothing else is not at work.
    const at = (await runningNow(app, user))
        .map((session) => ({ ...session, tasks: session.tasks.filter((task) => task.scheduleId === undefined) }))
        .filter((session) => session.busy || session.approvals > 0 || session.tasks.length > 0);
    // What sessions' commands left running (PP-704): a session with nothing else at work is on the board for it. Places
    // not looked at lately are looked at again; this board shows the last look.
    app.background.refresh();
    const left = await leftOf(app, user);
    const running: RunningSession[] = [...at];

    for (const id of left.keys()) {
        if (!running.some((session) => session.id === id)) {
            running.push({ id, title: await app.conversationTitle(id as unknown as ConversationId), busy: false, approvals: 0, tasks: [] });
        }
    }
    const listed = new Map(app.sessions(user).map((session) => [session.id, session]));
    const oldest = new Map<number, { tool: string; subject: string; since: number }>();

    for (const approval of app.approvals.all()) {
        if (!app.canSee(user, approval.conversationId)) {
            continue;
        }

        const root = Number(app.rootOf(approval.conversationId));
        const kept = oldest.get(root);

        if (kept === undefined || approval.createdAt < kept.since) {
            oldest.set(root, { tool: approval.tool, subject: approval.subject.slice(0, 200), since: approval.createdAt });
        }
    }

    // Sessions no longer at work keep no last message.
    for (const id of promptKept.keys()) {
        if (!running.some((session) => session.id === id)) {
            promptKept.delete(id);
        }
    }

    // A session on the board only for what it left running works on no message.
    const prompts = await Promise.all(running.map((session) => (at.includes(session) ? lastPrompt(app, session.id as unknown as ConversationId) : undefined)));
    const sessions: BoardSession[] = running.map((session, index) => {
        const meta = listed.get(session.id);
        const approval = oldest.get(session.id);
        const prompt = prompts[index];

        return {
            ...session,
            ...(meta?.cwd === undefined ? {} : { cwd: meta.cwd }),
            ...(meta?.model === undefined ? {} : { model: meta.model }),
            spent: app.spend.sessionSpent(session.id as unknown as ConversationId),
            ...(approval === undefined ? {} : { approval }),
            ...(prompt === undefined ? {} : { prompt }),
            ...(left.has(session.id) ? { processes: left.get(session.id)! } : {}),
        };
    });
    const schedules: BoardSchedule[] = [];

    for (const [key, meta] of Object.entries(app.sessionCatalogue())) {
        const id = Number(key) as unknown as ConversationId;

        if (meta.pip !== undefined || !app.canSee(user, id)) {
            continue;
        }

        countWork("running.schedules");

        for (const schedule of await app.schedules.list(id)) {
            const held = app.schedules.held(id, schedule);

            schedules.push({
                id: schedule.id,
                session: Number(id),
                sessionTitle: meta.title ?? "New session",
                ...(meta.cwd === undefined ? {} : { sessionCwd: meta.cwd }),
                text: schedule.text,
                next: schedule.next,
                ...(schedule.every === undefined ? {} : { every: schedule.every, repeat: describeRepeat(schedule.every) }),
                zone: schedule.zone,
                ...(schedule.by === undefined ? {} : { by: schedule.by }),
                ...(schedule.requestedBy === undefined ? {} : { requestedBy: schedule.requestedBy }),
                createdAt: schedule.createdAt,
                runs: schedule.runs,
                ...(schedule.skipped === undefined ? {} : { skipped: schedule.skipped }),
                ...(schedule.spendSkipped === undefined ? {} : { spendSkipped: schedule.spendSkipped }),
                ...(schedule.paused === undefined ? {} : { paused: true as const }),
                upcoming: schedule.paused === undefined ? upcomingOf(schedule.id, schedule.next, schedule.every, schedule.zone) : [],
                ...(held === undefined ? {} : { held: held.why, ...(held.skips ? { heldSkips: true as const } : {}) }),
            });
        }
    }

    schedules.sort((a, b) => a.next - b.next);
    countWork("running.sessions", sessions.length);

    // Schedules that ended (and those this person cannot see) keep no times: the next board makes them again.
    if (upcomingKept.size > schedules.length * 2 + 64) {
        const live = new Set(schedules.map((each) => each.id));

        for (const id of upcomingKept.keys()) {
            if (!live.has(id)) {
                upcomingKept.delete(id);
            }
        }
    }

    return { sessions, schedules, jobs: boardJobs(app, user), now: Date.now() };
}

/**
 * Whether this pi-phone is at work, for the server edition's gateway (PP-33), which stops idle ones: anything in
 * Running now (Pi writing, tools, subagents, scheduled messages, commands) keeps it up. Calls that wait for approval do
 * not: they wait for a person, who starts it again by coming back, and they survive the stop.
 */
export async function activity(app: PocketApp, owner: User): Promise<{ busy: boolean; why?: string }> {
    const working = (await runningNow(app, owner)).find((session) => session.busy || session.tasks.length > 0);

    if (working === undefined) {
        return { busy: false };
    }

    const what = working.tasks[0]?.label ?? "writing an answer";

    return { busy: true, why: `${working.title}: ${what}` };
}
