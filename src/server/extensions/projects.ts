/**
 * Projects: boards of tasks for people and Pi, as a backlog that keeps work from being forgotten. Pi uses a board only
 * where the person said yes (board mode, asked once on an inline card, or the session's switch), with the project tools
 * (project_list, task_create, task_update, task_comment, ...). Rules that must hold are kept by the app: who may see a
 * project, the task types' hierarchy, a person's approval before Done where a task needs it, and never approving your
 * own work. While this is off there is no board, no tools, and no board mode; projects stay saved.
 */
import { arr, bool, num, obj, opt, type Static, str, union } from "@earendil-works/pi-schema";
import { literal } from "../tool-schema.ts";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import type { ExtensionWeb, PocketHost, WebRequest } from "../host.ts";
import { localBoards } from "../boards.ts";
import { remoteBoards } from "../remote-boards.ts";
import { HttpError } from "../errors.ts";
import { LEAD_RULES, Team, taskRules } from "../project-runs.ts";
import {
    type Actor,
    BOARD_RULE_LEVELS,
    type BoardMode,
    type BoardRules,
    type BoardTask,
    CLOSERS,
    type Closer,
    LINK_KINDS,
    type LinkKind,
    type Person,
    Projects,
    STATE_NAMES,
    STATES,
    type TaskInput,
    type TaskPatch,
    type TaskState,
    TYPES,
} from "../projects.ts";
import { countWork } from "../work.ts";

/** How long a board's changes gather before the tabs that show it hear of them, once (PP-728). */
const BOARD_CHANGES_MS = 250;

const reply = (text: string, isError = false) => ({
    output: [{ type: "text" as const, text }],
    ...(isError ? { isError: true } : {}),
});

/**
 * How Pi works with a board once the person said yes (agent-board's task protocol, for these tools): `full`, or
 * `light` (track the work and keep it current, nothing more). `closer`: who moves a task Pi worked on to Done, a person
 * on the board, or Pi itself once the person approves in chat (a session's setting).
 */
export function boardRules(level: BoardRules, closer: Closer): string {
    const track =
        "- Track this work as tasks: task_create (type epic, story, task, bug or subtask: an epic holds stories, tasks and bugs; a story holds tasks, bugs and subtasks; a task or bug holds subtasks). Create tasks first, link what blocks what, and only then assign them.";
    const done =
        closer === "verified"
            ? "Verify every task yourself before it is done: in the live app or system, not only a test page; with tests or measurements (sizes, outputs), not by eye; and when two checks disagree, find out why rather than explain it away. Once verified, move it to done yourself (task_update; a bug with fix_verified) and tell the person in this chat what you verified and how. A task with operator_review still waits for a person to move it."
            : closer === "pi"
              ? "When a task is done, move it to review and tell the person in this chat what changed and how you checked it; when they say it is good, move it to done yourself (task_update). A task with operator_review still waits for a person to move it."
              : "Never move a task you worked on to done: the main session or a person approves it.";

    // The owner (2026-11-01): Pi told him VISA-1 and VISA-2 still waited for him, from an old wiki note; he had moved
    // them to Done long before. The board is where a task's state is.
    const check =
        "- The board says where each task is. Before you tell the person what is left, what waits for them, or remind them of a task, read it on the board now (task_get, task_list), not from the wiki, a summary or what you remember, which may be old. When they differ, the board is right: fix the note.";
    // pstack's interrogate (PP-316): a finding counts only when a run proves it.
    const proven =
        "- A finding (a bug, a broken rule, a regression, a fix that works) counts only when a run proves it: a failing or passing test, a repro, a model checker's trace, a measurement. Say what no run has shown yet as a suspicion, with the run that would settle it.";
    const forYou =
        "- A task that needs the person (a decision, a sign-in, a token, a tap only they can make): set it blocked, assign it to them, and put a \"## For you\" section in its description that they can follow cold weeks later: numbered steps with exact places (links, menus, buttons), values to enter, how long it takes, and what to say back to you (\"say PP-4 token ready in session #N\"); then a \"## Then Pi does\" section. Tell them in chat too.";

    if (level === "light") {
        return [track, `- Keep tasks current with task_update as you work: in_progress when you start, review when it is done. ${done}`, check, proven, forYou].join("\n");
    }

    return [
        track,
        `- Keep tasks current with task_update as you work: in_progress when you start, testing while you verify, review when it is done. ${done}`,
        "- Need an answer, an approval, or something you cannot do? Set the task blocked with blocked_reason, and say what you need. Never use review to ask a question.",
        check,
        proven,
        forYou,
        "- Destructive or risky work (migrations, infrastructure, security, secrets, production config, first deploys): set operator_review, so only a person moves it to done. A bug is done only after you verified its fix (fix_verified).",
        "- Comment (task_comment) with results, questions, blockers, and decisions only: no acknowledgements or restated plans.",
        "- Giving a task to pi does not start it: task_run does, after the person says yes (unless the project runs tasks by itself).",
    ].join("\n");
}

const PROJECT = opt(str({ description: "The project's key (PP); default: this session's project" }));
const REF = str({ description: "The task, like PP-12" });
const STATE = union(STATES.map((state) => literal(state)));
const KIND = union(TYPES.map((type) => literal(type)));
const LINK = union(LINK_KINDS.map((kind) => literal(kind)));
const CHECKLIST = arr(obj({ text: str(), done: opt(bool()) }, { open: true }));

/** One line for a task, as the tools list it. */
function line(task: BoardTask): string {
    const who = task.assignee === null ? "" : task.assignee === "pi" ? " · pi" : " · assigned";
    const waiting = task.waitingOn.length === 0 ? "" : ` · waiting on ${task.waitingOn.join(", ")}`;
    const progress = task.progress === null ? "" : ` · ${task.progress[0]}/${task.progress[1]}`;

    return `${task.ref} [${task.type}, ${STATE_NAMES[task.state]}${task.priority > 0 ? `, p${task.priority}` : ""}] ${task.title}${who}${progress}${waiting}${task.parentRef === null ? "" : ` · under ${task.parentRef}`}`;
}

export default function createProjects(host: PocketHost, web: ExtensionWeb) {
    const people = (): Person[] => host.people();
    const projects = new Projects(host.dataDir, people);
    // The shared part of the boards (`boards.ts`): the team server's board service behind its gateway (PP-40), mirrored
    // here; else the local store.
    const me = () => people().find((person) => person.role === "owner");
    const remote =
        host.teamServer === undefined
            ? undefined
            : remoteBoards({
                  url: host.teamServer.url,
                  token: host.teamServer.token,
                  projects,
                  // A board no longer shared: its runs here stopped; their sessions are told to stop too.
                  stopped: (runs, board) => {
                      for (const run of runs.filter((each) => each.conversationId !== null)) {
                          void host
                              .sendToSession({
                                  userId: me()?.id ?? "",
                                  session: Number(run.conversationId),
                                  message: `${board} is no longer shared with you, so this task's run is stopped: stop working on it. What you did stays on branch ${run.branch ?? "?"} at ${run.worktree ?? "?"}.`,
                                  via: "the board",
                              })
                              .catch((error: unknown) => host.notice("warning", `Projects: ${board}: telling session #${run.conversationId}: ${String(error)}`));
                      }
                  },
              });
    const boards = remote ?? localBoards(projects);
    const view = { access: "view" as const };
    const steer = { access: "steer" as const };

    // The agent team: runs in worktrees at the project's places, and reports to its main session (`project-runs.ts`).
    const team = new Team(projects, boards, host);

    team.start();
    web.onDispose(() => {
        team.stop();
        projects.close();
    });
    // The Projects page, the task sheet, and the session menu's board switch (`projects-web/`).
    web.client("projects-web", view);
    // Open boards follow changes as they happen (PP-728): the changes of a beat told once, as the projects they were in,
    // only to the tabs that show the Projects page or one of its sheets (each reads again what it shows as it opens).
    let changedProjects = new Set<string>();
    let changedTimer: NodeJS.Timeout | undefined;

    boards.onChange((projectId) => {
        changedProjects.add(projectId);
        changedTimer ??= setTimeout(() => {
            const projectIds = [...changedProjects];

            changedTimer = undefined;
            changedProjects = new Set();
            countWork("board.changes");
            web.send("changed", { projectIds }, { shown: true });
        }, BOARD_CHANGES_MS);
    });
    web.onDispose(() => clearTimeout(changedTimer));

    if (remote !== undefined) {
        // Each step of a run here goes to the shared board, so the others see whose Pi works on it, and where (PP-41).
        projects.onRunChanged((run) => {
            const found = projects.taskById(run.taskId);
            const person = me();

            if (found !== undefined && person !== undefined) {
                void boards
                    .recordRun({ kind: "person", person }, found.task.ref, { state: run.state, branch: run.branch, conversationId: run.conversationId })
                    .catch((error: unknown) => host.notice("warning", `Projects: ${found.task.ref}'s run could not be shared: ${String(error)}`));
            }
        });
        // Every board this person sees, mirrored here before the team works on them.
        void remote
            .sync()
            .then(() => team.pump())
            .catch((error: unknown) => host.notice("warning", `Projects: the team's boards could not be read: ${String(error)}`));
    }

    // ---- Routes: /api/x/projects/... -----------------------------------------------------------------------------

    const personOf = (request: WebRequest): Actor => ({ kind: "person", person: { ...request.user } });
    /** A route whose store errors answer with their status and words. */
    const route = (
        method: Parameters<ExtensionWeb["route"]>[0],
        path: string,
        handle: (request: WebRequest, actor: Actor) => unknown,
        access: { access: "view" | "steer" },
    ) =>
        web.route(
            method,
            path,
            async (request) => {
                const convert = (error: unknown) => {
                    throw error instanceof HttpError ? web.error(error.status, error.message) : error;
                };

                try {
                    const result = handle(request, personOf(request));

                    return result instanceof Promise ? result.catch(convert) : result;
                } catch (error) {
                    return convert(error);
                }
            },
            access,
        );
    /** The JSON a browser sent, checked field by field by the store. */
    const body = (request: WebRequest) => request.body as never;

    route("GET", "projects", async (_request, actor) => ({ projects: await boards.list(actor), states: STATES, types: TYPES }), view);
    // People to share a project with and assign tasks to: names only.
    // With who this person is on the boards, and whether they are the team server's (team boards, roles, Wiki).
    route(
        "GET",
        "people",
        async () => {
            if (remote !== undefined) {
                return { people: await remote.team("people"), me: await remote.team("me"), team: true };
            }

            const owner = me();

            return { people: people().map(({ id, name, role }) => ({ id, name, role })), me: { id: owner?.id ?? null, name: owner?.name ?? "", managesTeam: false, seesAll: false, canCreate: true, canShare: true, canDelete: true }, team: false };
        },
        view,
    );
    // Tasks given to this person or their Pi, on every board they see (PP-43).
    route(
        "GET",
        "mine",
        async (_request, actor) => {
            const who = remote !== undefined ? ((await remote.team("me")) as { id: string }).id : me()?.id;
            const mine = new Set(remote !== undefined ? [who, `pi:${who}`] : [who, "pi"]);

            return { tasks: (await boards.tasks(actor, undefined)).filter((task) => task.assignee !== null && mine.has(task.assignee) && task.state !== "done") };
        },
        view,
    );
    route("POST", "projects/:key/leave", async (request, actor) => ({ ok: (await boards.leave(actor, request.params.key!)) ?? true }), steer);
    route("POST", "projects/:key/to-team", async (request, actor) => await boards.moveToTeam(actor, request.params.key!), steer);
    route("PUT", "projects/:key/open", async (request, actor) => await boards.setOpen(actor, request.params.key!, request.body.open === true), steer);
    route("POST", "projects", async (request, actor) => await boards.create(actor, body(request)), steer);
    route(
        "GET",
        "projects/:key",
        async (request, actor) => {
            const board = await boards.board(actor, request.params.key!);
            const lead = board.project.mainSession;
            const title = lead === null ? undefined : host.sessionTitle(Number(lead));

            return { ...board, lead: title === undefined ? null : { session: Number(lead), title }, places: projects.placesOf(board.project) };
        },
        view,
    );
    route("POST", "projects/:key/team", async (request, actor) => ({ session: await team.startLead(actor.person, request.params.key!) }), steer);
    // The owner's skills and commands pinned to the board (the library, PP-467): every session on it has them.
    route("GET", "projects/:key/library", async (request, actor) => {
        await boards.board(actor, request.params.key!);

        return { items: host.libraryBoard(actor.person.id, request.params.key!) };
    }, view);
    route("PUT", "projects/:key/library", async (request, actor) => {
        const key = request.params.key!;
        const { kind, name, pinned } = request.body as { kind?: unknown; name?: unknown; pinned?: unknown };

        await boards.board(actor, key);

        if (typeof name !== "string") {
            throw new HttpError(400, "Name the skill or command.");
        }

        host.libraryPinBoard(actor.person.id, key, kind, name, pinned);

        return { items: host.libraryBoard(actor.person.id, key) };
    }, steer);
    route(
        "PATCH",
        "projects/:key",
        async (request, actor) => {
            const saved = await boards.update(actor, request.params.key!, body(request));

            // Its sessions' group is named after it.
            team.regroup(saved).catch((error: unknown) => host.notice("warning", `Projects: ${String(error)}`));

            return saved;
        },
        steer,
    );
    route(
        "DELETE",
        "projects/:key",
        async (request, actor) => {
            await boards.remove(actor, request.params.key!);

            return {};
        },
        steer,
    );
    route(
        "PUT",
        "projects/:key/members",
        async (request, actor) => {
            const members = request.body.members;

            if (!Array.isArray(members) || members.some((member) => typeof member !== "string")) {
                throw new HttpError(400, "Send members: a list of people's ids.");
            }

            // Each one's standing (lead, member, viewer), where the team server keeps it; a member by default.
            const roles = (request.body.roles ?? {}) as Record<string, unknown>;

            if (typeof roles !== "object" || Object.values(roles).some((role) => typeof role !== "string")) {
                throw new HttpError(400, "Send roles: each member's standing, lead, member or viewer.");
            }

            return await boards.setMembers(actor, request.params.key!, members as string[], roles as never);
        },
        steer,
    );
    route("POST", "projects/:key/tasks", async (request, actor) => await boards.createTask(actor, request.params.key!, body(request)), steer);
    // With every run of the task, and its sessions' titles and where their work is (the sheet's run card and rows).
    route(
        "GET",
        "tasks/:ref",
        async (request, actor) => {
            const seen = await boards.task(actor, request.params.ref!);

            // Someone else's run of it (the team server): the latest step their pi-phone shared.
            const theirs = seen.activity.filter((event) => event.kind === "run" && typeof event.data.session === "string" && !/^\d+$/.test(event.data.session)).at(-1);

            return {
                ...seen,
                runs: projects.runsOfTask(seen.task.id),
                elsewhere: theirs === undefined ? null : { by: String(theirs.data.by ?? theirs.actorName), state: String(theirs.data.state), branch: theirs.data.branch ?? null, at: theirs.createdAt },
                sessions: seen.sessions.map((session) => {
                    // Others' sessions are in their own pi-phones: named, not opened here.
                    if (!/^\d+$/.test(session.conversationId)) {
                        return { ...session, title: null, state: null };
                    }

                    const id = Number(session.conversationId);

                    return { ...session, title: host.sessionTitle(id) ?? null, state: host.sessionState(id) ?? null };
                }),
            };
        },
        view,
    );
    route(
        "GET",
        "tasks/:ref/stat",
        async (request, actor) => {
            const { task } = await boards.task(actor, request.params.ref!);

            if (task.run === null || task.run.merged !== null) {
                throw new HttpError(409, `${task.ref} has no branch to read.`);
            }

            return { stat: await team.stat(task.run) };
        },
        view,
    );
    // The gateway says a board changed, or a task was given to this person's Pi (PP-40). It alone calls this (browsers are
    // refused it there).
    route(
        "POST",
        "changed",
        async (request) => {
            if (remote === undefined || request.user.role !== "owner") {
                throw new HttpError(404, "No such route.");
            }

            await remote.received(request.body as never);

            return { ok: true };
        },
        steer,
    );
    // The project wiki for the board's Wiki tab (PP-42, the team server).
    const wikiRoute = (method: "GET" | "PUT", path: string, call: (request: WebRequest, actor: Actor) => Promise<unknown>, access: { access: "view" | "steer" }) =>
        route(
            method,
            path,
            async (request, actor) => {
                if (remote === undefined) {
                    throw new HttpError(404, "Project wikis are the team server's.");
                }

                return await call(request, actor);
            },
            access,
        );

    wikiRoute("GET", "projects/:key/wiki", async (request, actor) => ({ pages: await remote!.wiki("wikiList", [request.params.key!], actor) }), view);
    wikiRoute("GET", "projects/:key/wiki-search", async (request, actor) => ({ hits: await remote!.wiki("wikiSearch", [request.params.key!, request.query.get("q") ?? "", 20], actor) }), view);
    wikiRoute("GET", "projects/:key/wiki/:slug", async (request, actor) => remote!.wiki("wikiRead", [request.params.key!, request.params.slug!], actor), view);
    wikiRoute(
        "PUT",
        "projects/:key/wiki/:slug",
        async (request, actor) => remote!.wiki("wikiWrite", [request.params.key!, { slug: request.params.slug!, title: String(request.body.title ?? ""), body: String(request.body.body ?? "") }], actor),
        steer,
    );
    route(
        "POST",
        "tasks/:ref/run",
        async (request, actor) => {
            const run = projects.queueRun(actor, request.params.ref!);

            // On the team server, the task is given to this person's own Pi there too.
            if (remote !== undefined) {
                await boards.updateTask(actor, request.params.ref!, { assignee: "pi" });
            }

            team.pump();

            return run;
        },
        steer,
    );
    route(
        "DELETE",
        "tasks/:ref/run",
        async (request, actor) => {
            projects.cancelRun(actor, request.params.ref!);

            return {};
        },
        steer,
    );
    route(
        "GET",
        "tasks/:ref/diff",
        async (request, actor) => {
            const { task } = await boards.task(actor, request.params.ref!);

            if (task.run === null) {
                throw new HttpError(404, `${task.ref} has not run yet.`);
            }

            return { diff: await team.diff(task.run), branch: task.run.branch, base: task.run.base };
        },
        view,
    );
    route(
        "POST",
        "tasks/:ref/merge",
        async (request, actor) => {
            const { task } = await boards.task(actor, request.params.ref!);

            if (task.run === null) {
                throw new HttpError(404, `${task.ref} has not run yet.`);
            }

            if (task.run.state === "running" || task.run.state === "starting") {
                throw new HttpError(409, `${task.ref} is still running.`);
            }

            const said = await team.merge(task.run, task, actor);

            // Merged by a person: the task is done, where its rules allow (a Bug waits for its verified fix).
            try {
                await boards.updateTask(actor, task.ref, { state: "done" });
            } catch {
                // Left as it is; the sheet says why when the person moves it.
            }

            return { said };
        },
        steer,
    );
    route("PATCH", "tasks/:ref", async (request, actor) => await boards.updateTask(actor, request.params.ref!, body(request)), steer);
    route(
        "DELETE",
        "tasks/:ref",
        async (request, actor) => {
            await boards.removeTask(actor, request.params.ref!);

            return {};
        },
        steer,
    );
    route("POST", "tasks/:ref/comments", async (request, actor) => await boards.comment(actor, request.params.ref!, String(request.body.text ?? "")), steer);
    route(
        "POST",
        "tasks/:ref/links",
        async (request, actor) => {
            await boards.link(actor, request.params.ref!, String(request.body.to ?? ""), request.body.kind as LinkKind);

            return await boards.task(actor, request.params.ref!);
        },
        steer,
    );
    route(
        "DELETE",
        "tasks/:ref/links/:kind/:to",
        async (request, actor) => {
            await boards.unlink(actor, request.params.ref!, request.params.to!, request.params.kind as LinkKind);

            return await boards.task(actor, request.params.ref!);
        },
        steer,
    );
    /** A session's board mode: its switch in the session menu. Only people who can see the session. */
    const session = (request: WebRequest) => {
        const id = request.params.conversation!;

        if (!/^\d+$/.test(id) || !host.canSee(request.user.id, Number(id) as never)) {
            throw new HttpError(404, "This session is not shared with you.");
        }

        return id;
    };
    const modeOf = (id: string) => {
        const mode = projects.boardMode(id);

        return {
            on: mode?.on ?? false,
            decided: mode !== undefined,
            project: mode?.project?.key ?? null,
            closer: mode?.closer ?? "person",
            rules: mode?.rules ?? null,
            projectRules: mode?.project?.rules ?? "full",
        };
    };

    route("GET", "board-mode/:conversation", async (request) => modeOf(session(request)), view);
    route(
        "PUT",
        "board-mode/:conversation",
        async (request, actor) => {
            const id = session(request);
            const { on, project, closer, rules } = request.body;

            // Who closes tasks and the rules here, on their own; or board mode on or off, and its project.
            if (on === undefined && (closer !== undefined || rules !== undefined)) {
                projects.setBoardSettings(actor, id, {
                    ...(closer === undefined ? {} : { closer: closer as Closer }),
                    ...(rules === undefined ? {} : { rules: rules as BoardRules | null }),
                });

                return modeOf(id);
            }

            if (typeof on !== "boolean" || (project !== null && project !== undefined && typeof project !== "string")) {
                throw new HttpError(400, "Send on (true or false), and the project's key.");
            }

            projects.setBoardMode(actor, id, on, (project as string | undefined) ?? projects.boardMode(id)?.project?.key ?? null);

            return modeOf(id);
        },
        steer,
    );

    // ---- Tools ---------------------------------------------------------------------------------------------------

    /**
     * A session's board mode as Pi works with it: its own, or, where nobody decided there (a subagent's conversation),
     * its parent's, up the chain of subagents (PP-397). `from` is the session whose mode it is.
     */
    const boardModeOf = (conversationId: string): { mode: BoardMode; from: string } | undefined => {
        let current: string | undefined = conversationId;

        for (let depth = 0; depth < 32 && current !== undefined; depth++) {
            const mode = projects.boardMode(current);

            if (mode !== undefined) {
                return { mode, from: current };
            }

            const parent = host.parentOf(Number(current));

            current = parent === undefined ? undefined : String(parent);
        }

        return undefined;
    };
    /** Pi, working for the person whose message led to this work in this session. */
    const piOf = (conversationId: string): Actor => {
        // Conversation ids are numbers to the app; the board keeps them as text.
        const id = host.requesterOf(Number(conversationId) as never);
        const person = id === undefined ? undefined : people().find((each) => each.id === id);

        if (person === undefined) {
            throw new HttpError(403, "Nobody asked for this work, so there is nobody to act for on the board.");
        }

        // Who closes tasks Pi worked on, as this session's board mode says: the board's rules need it wherever it lives.
        return { kind: "pi", person, conversationId, closer: boardModeOf(conversationId)?.mode.closer ?? "person" };
    };
    /** Board tools work only where the person said yes (here, or in the session a subagent works for). */
    const onBoard = (conversationId: string): { actor: Actor; project: string | null } => {
        const mode = boardModeOf(conversationId)?.mode;

        if (mode?.on !== true) {
            throw new HttpError(
                409,
                mode === undefined
                    ? "Board mode is off in this session: ask the person first with board_mode."
                    : "The person turned board mode off in this session: work without the board.",
            );
        }

        return { actor: piOf(conversationId), project: mode.project?.key ?? null };
    };
    const projectOf = (given: string | undefined, fallback: string | null): string => {
        const key = given ?? fallback;

        if (key === null) {
            throw new HttpError(400, "Say which project (its key): this session has none of its own.");
        }

        return key;
    };
    const tool = <P extends object>(
        name: string,
        description: string,
        parameters: P,
        run: (args: Static<P>, conversationId: string, api: { taskId: unknown; callId?: string }, context: never) => string | Promise<string>,
    ) =>
        defineTool({
            name,
            description,
            parameters: parameters as never,
            execute: async (args, api, context) => {
                try {
                    return reply(await run(args as Static<P>, String(api.conversationId), api, context as never));
                } catch (error) {
                    if (error instanceof HttpError) {
                        return reply(error.message, true);
                    }

                    throw error;
                }
            },
        });
    const patchOf = (args: Record<string, unknown>): TaskPatch => {
        const patch: TaskPatch = {};
        const map: Record<string, keyof TaskPatch> = {
            title: "title",
            type: "type",
            description: "description",
            state: "state",
            priority: "priority",
            labels: "labels",
            assignee: "assignee",
            start: "start",
            due: "due",
            parent: "parent",
            checklist: "checklist",
            operator_review: "operatorReview",
            fix_verified: "fixVerified",
            blocked_reason: "blockedReason",
        };

        for (const [from, to] of Object.entries(map)) {
            if (args[from] !== undefined) {
                (patch as Record<string, unknown>)[to] = args[from];
            }
        }

        return patch;
    };

    // The project wiki (PP-42, the team server): Pi's knowledge about the project, shared by its members' Pis.
    const wikiTools =
        remote === undefined
            ? []
            : [
                  tool(
                      "project_wiki_search",
                      "Search this project's wiki (what its members' Pis learned about the project) by words: pages, best first, with where they match.",
                      obj({ query: str(), project: PROJECT }, { open: true }),
                      async (args, conversationId) => {
                          const { actor, project } = onBoard(conversationId);
                          const key = projectOf(args.project, project);
                          const hits = (await remote.wiki("wikiSearch", [key, args.query, 10], actor)) as { slug: string; title: string; snippet: string }[];

                          return hits.length === 0 ? `Nothing in ${key}'s wiki matches.` : hits.map((hit) => `${hit.slug} · ${hit.title}: ${hit.snippet}`).join("\n");
                      },
                  ),
                  tool(
                      "project_wiki_read",
                      "Read a page of this project's wiki, by its name (slug).",
                      obj({ page: str({ description: "The page's name, like deploy-notes" }), project: PROJECT }, { open: true }),
                      async (args, conversationId) => {
                          const { actor, project } = onBoard(conversationId);
                          const page = (await remote.wiki("wikiRead", [projectOf(args.project, project), args.page], actor)) as { slug: string; title: string; body: string; updatedByName: string; updatedAt: number };

                          return `# ${page.title} (${page.slug}; last written by ${page.updatedByName}, ${new Date(page.updatedAt).toISOString().slice(0, 16).replace("T", " ")})\n\n${host.text.defang(page.body)}`;
                      },
                  ),
                  tool(
                      "project_wiki_write",
                      "Write a page of this project's wiki whole (new, or replacing the page of that name): a decision, how something works, a gotcha, for every member's Pi. Personal notes go in your own wiki instead.",
                      obj({ title: str(), body: str({ description: "Markdown" }), page: opt(str({ description: "Its name (slug); default: from the title" })), project: PROJECT }, { open: true }),
                      async (args, conversationId) => {
                          const { actor, project } = onBoard(conversationId);
                          const key = projectOf(args.project, project);
                          const page = (await remote.wiki("wikiWrite", [key, { title: args.title, body: args.body, ...(args.page === undefined ? {} : { slug: args.page }) }], actor)) as { slug: string };

                          return `Wrote ${page.slug} in ${key}'s wiki.`;
                      },
                  ),
                  tool(
                      "project_wiki_edit",
                      "Change a page of this project's wiki with exact replacements: each oldText must be on the page once.",
                      obj({ page: str(), edits: arr(obj({ oldText: str(), newText: str() }, { open: true })), project: PROJECT }, { open: true }),
                      async (args, conversationId) => {
                          const { actor, project } = onBoard(conversationId);
                          const key = projectOf(args.project, project);

                          await remote.wiki("wikiEdit", [key, args.page, args.edits], actor);

                          return `Edited ${args.page} in ${key}'s wiki.`;
                      },
                  ),
              ];
    const tools = [
        ...wikiTools,
        tool(
            "board_mode",
            "Turn board mode on in this session (track its work on a project board), or off (off: true), after the person says yes on an inline card. Needed before any other board tool here. Name an existing project's key, or a new key with a name to create it. After a no, ask again only when the person asks for a board.",
            obj({
                project: str({ description: "The project's key (PP); a new one is made when the person agrees" }),
                name: opt(str({ description: "A new project's name" })),
                reason: str({ description: "What you would track, in a sentence: shown on the card" }),
                off: opt(bool({ description: "Turn board mode off here instead" })),
            }, { open: true }),
            async (args, conversationId, api, context) => {
                const mode = boardModeOf(conversationId)?.mode;

                if (args.off === true) {
                    if (mode?.on !== true) {
                        return "Board mode is already off here.";
                    }

                    const off = await host.approvals.request(
                        {
                            id: `board-mode-${conversationId}-${String(api.callId)}`,
                            conversationId: Number(conversationId) as never,
                            taskId: api.taskId as never,
                            ...(api.callId === undefined ? {} : { callId: api.callId }),
                            tool: "board_mode",
                            subject: `Stop tracking this session on ${mode.project === null ? "the board" : `${mode.project.key} · ${mode.project.name}`}`,
                            reason: args.reason,
                            createdAt: Date.now(),
                        },
                        context,
                    );

                    if (!off.allow) {
                        return `${off.by} said no: board mode stays on.`;
                    }

                    projects.setBoardMode({ kind: "person", person: piOf(conversationId).person }, conversationId, false, mode.project?.key ?? null);

                    return "Board mode is off here: work without the board.";
                }

                if (mode?.on === true) {
                    return `Board mode is already on here${mode.project === null ? "" : `, with ${mode.project.key}`}.`;
                }

                const actor = piOf(conversationId);
                const key = args.project.trim().toUpperCase();
                const existing = (await boards.list(actor)).find((project) => project.key === key);

                if (existing === undefined && (args.name ?? "").trim() === "") {
                    throw new HttpError(400, `There is no project ${key}: give a name to make it, or pick one from project_list.`);
                }

                const answer = await host.approvals.request(
                    {
                        id: `board-mode-${conversationId}-${String(api.callId)}`,
                        conversationId: Number(conversationId) as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "board_mode",
                        subject:
                            existing === undefined
                                ? `Track this on a new board: ${key} · ${args.name!.trim()}`
                                : `Track this on the board: ${key} · ${existing.name}`,
                        reason: args.reason,
                        createdAt: Date.now(),
                    },
                    context,
                );
                const person: Actor = { kind: "person", person: actor.person };

                if (!answer.allow) {
                    projects.setBoardMode(person, conversationId, false, existing === undefined ? null : key);

                    return `${answer.by === "superseded" ? "The question was replaced" : `${answer.by} said no`}: work without the board in this session; ask again only if they ask for one.`;
                }

                if (existing === undefined) {
                    await boards.create(person, { key, name: args.name!.trim() });
                }

                projects.setBoardMode(person, conversationId, true, key);

                return `Board mode is on, with ${key}. Track this work there.`;
            },
        ),
        tool(
            "board_settings",
            "How board mode works in this session, set by the person on a card: who moves tasks you worked on to Done (person: a person on the board; pi: you, once the person approves in this chat; verified: you, once you verified the work yourself), and the board rules here (full, light, or project for the project's).",
            obj({
                closer: opt(union(CLOSERS.map((closer) => literal(closer)))),
                rules: opt(union([...BOARD_RULE_LEVELS, "project" as const].map((level) => literal(level)))),
            }, { open: true }),
            async (args, conversationId, api, context) => {
                const { actor } = onBoard(conversationId);
                const { mode, from } = boardModeOf(conversationId)!;

                if (args.closer === undefined && args.rules === undefined) {
                    return `Here: ${mode.closer === "verified" ? "you move tasks to done once you verified them" : mode.closer === "pi" ? "you move tasks to done once the person approves in chat" : "a person moves tasks to done"}; ${mode.rules ?? `the project's (${mode.project?.rules ?? "full"})`} board rules${from === conversationId ? "" : ` (as session #${from}, which this subagent works for)`}.`;
                }

                if (from !== conversationId) {
                    throw new HttpError(409, `This subagent follows the board mode of session #${from}: its settings are changed there.`);
                }

                const said = [
                    args.closer === undefined
                        ? ""
                        : args.closer === "verified"
                          ? "Pi moves tasks to Done once it verified them"
                          : args.closer === "pi"
                            ? "Pi moves tasks to Done once you approve in chat"
                            : "only a person moves tasks to Done",
                    args.rules === undefined ? "" : args.rules === "project" ? "the project's board rules" : `${args.rules} board rules`,
                ].filter(Boolean);
                const answer = await host.approvals.request(
                    {
                        id: `board-settings-${conversationId}-${String(api.callId)}`,
                        conversationId: Number(conversationId) as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "board_settings",
                        subject: `In this session: ${said.join("; ")}`,
                        reason: "Board mode settings for this session; the session menu changes them too.",
                        createdAt: Date.now(),
                    },
                    context,
                );

                if (!answer.allow) {
                    return `${answer.by} said no: the settings stay.`;
                }

                projects.setBoardSettings({ kind: "person", person: actor.person }, conversationId, {
                    ...(args.closer === undefined ? {} : { closer: args.closer }),
                    ...(args.rules === undefined ? {} : { rules: args.rules === "project" ? null : args.rules }),
                });

                return `Set: ${said.join("; ")}.`;
            },
        ),
        tool(
            "project_list",
            "The project boards the person you work for can see, with how many tasks are in each state, and this session's board mode.",
            obj({}, { open: true }),
            async (_args, conversationId) => {
                const list = await boards.list(piOf(conversationId));
                const mode = boardModeOf(conversationId)?.mode;
                const said =
                    mode?.on === true
                        ? `Board mode is on here${mode.project === null ? "" : `, with ${mode.project.key}`}.`
                        : mode === undefined
                          ? "Board mode is off here: ask with board_mode before using a board."
                          : "The person said no to the board in this session.";

                if (list.length === 0) {
                    return `No projects yet. ${said}`;
                }

                return `${list
                    .map((project) => {
                        const open = STATES.filter((state) => state !== "done" && project.counts[state] > 0)
                            .map((state) => `${project.counts[state]} ${STATE_NAMES[state]}`)
                            .join(", ");

                        return `${project.key} · ${project.name}${project.folder === null ? "" : ` (${project.folder})`}: ${open === "" ? "nothing open" : open}; ${project.counts.done} done`;
                    })
                    .join("\n")}\n${said}`;
            },
        ),
        tool(
            "project_create",
            "Make a project board: a key of 2 to 6 letters or digits (PP), a name, and the folder its work happens in. From any session; asks the person on a card first. It does not turn board mode on here (board_mode does).",
            obj({
                key: str(),
                name: str(),
                folder: opt(str({ description: "Where its work happens: a folder here, or machine:<id>:<path>" })),
                reason: opt(str({ description: "What the board is for, in a sentence: shown on the card" })),
            }, { open: true }),
            async (args, conversationId, api, context) => {
                const actor = piOf(conversationId);
                const key = args.key.trim().toUpperCase();
                const name = args.name.trim();

                // What would be refused is said before anyone is asked.
                if (!/^[A-Z0-9]{2,6}$/.test(key)) {
                    throw new HttpError(400, "A project's key is 2 to 6 letters or digits.");
                }

                if (name === "" || name.length > 80) {
                    throw new HttpError(400, "Give the project a name, up to 80 characters.");
                }

                if ((await boards.list(actor)).some((project) => project.key === key)) {
                    throw new HttpError(409, `There is already a project ${key}.`);
                }

                const answer = await host.approvals.request(
                    {
                        id: `project-create-${conversationId}-${String(api.callId)}`,
                        conversationId: Number(conversationId) as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "project_create",
                        subject: `Make the board ${key} · ${name}${args.folder ? ` in ${args.folder}` : ""}`,
                        reason: args.reason ?? "A new project board, yours to see and change.",
                        createdAt: Date.now(),
                    },
                    context,
                );

                if (!answer.allow) {
                    return `${answer.by} said no: no board was made.`;
                }

                const made = await boards.create({ kind: "person", person: actor.person }, { key, name, folder: args.folder ?? null });

                return `Made ${made.key} · ${made.name}.`;
            },
        ),
        tool(
            "project_update",
            "Change a project: its name, folder, its board rules (full or light), whether tasks given to Pi run by themselves, whether a task run's branch is reviewed when it reaches Review (reviews), and where its tasks run (places: each the repository's folder there, here or machine:<id>:<path>, with how many run at once).",
            obj({
                project: PROJECT,
                name: opt(str()),
                folder: opt(str()),
                auto_runs: opt(bool({ description: "Tasks given to Pi start by themselves; off, the main session asks the person first" })),
                reviews: opt(bool({
                        description: "When a task session sets its task to Review, a reviewer reads its branch (in plan mode) and comments; P0 or P1 findings go back to the task session, at most 2 rounds. Off by default: each round costs a session's run",
                    })),
                places: opt(arr(obj({ folder: str(), cap: num({ description: "1 to 8 at once" }) }, { open: true }))),
                rules: opt(union(BOARD_RULE_LEVELS.map((level) => literal(level)), { description: "The board rules in Pi's prompt: full, or light (track work, keep it current)" })),
            }, { open: true }),
            async (args, conversationId) => {
                const { actor, project } = onBoard(conversationId);
                const key = projectOf(args.project, project);
                const saved = await boards.update(actor, key, {
                    ...(args.rules === undefined ? {} : { rules: args.rules }),
                    ...(args.name === undefined ? {} : { name: args.name }),
                    ...(args.folder === undefined ? {} : { folder: args.folder || null }),
                    ...(args.auto_runs === undefined ? {} : { autoRuns: args.auto_runs }),
                    ...(args.reviews === undefined ? {} : { reviews: args.reviews }),
                    ...(args.places === undefined ? {} : { places: args.places }),
                });

                team.regroup(saved).catch((error: unknown) => host.notice("warning", `Projects: ${String(error)}`));

                return `${saved.key} · ${saved.name}: ${saved.rules} board rules; folder ${saved.folder ?? "none"}; tasks given to Pi ${saved.autoRuns ? "run by themselves" : "run after the person says yes"}; ${saved.reviews ? "a run's branch is reviewed in Review" : "no review in Review"}; places: ${projects.placesOf(saved).map((place) => `${place.folder} (${place.cap} at once)`).join(", ") || "none"}.`;
            },
        ),
        tool(
            "project_team",
            "Start a project's main session: it leads the project's team (plans, asks before runs, gets the task sessions' reports, reviews) in the project's folder. Answers its session id.",
            obj({ project: PROJECT }, { open: true }),
            async (args, conversationId) => {
                const { actor, project } = onBoard(conversationId);
                const key = projectOf(args.project, project);
                const session = await team.startLead(actor.person, key);

                return `Started ${key}'s main session, #${session}. Reports from task sessions and tasks given to Pi go there.`;
            },
        ),
        tool(
            "task_link_session",
            "Link a session to a task, so the task lists it: this session, or another one you can see. The project's main session is linked as leading it.",
            obj({ task: REF, session: opt(num({ description: "Another session's id; default: this one" })) }, { open: true }),
            async (args, conversationId) => {
                const { actor } = onBoard(conversationId);
                const session = args.session === undefined ? conversationId : String(args.session);

                if (!host.canSee(actor.person.id, Number(session) as never) || host.sessionTitle(Number(session)) === undefined) {
                    throw new HttpError(404, `There is no session #${session} the person you work for can see.`);
                }

                const { project } = await boards.task(actor, args.task);

                await boards.linkSession(actor, args.task, session, project.mainSession === session ? "main" : "linked");

                return `Linked session #${session} to ${args.task.toUpperCase()}.`;
            },
        ),
        tool(
            "project_share",
            "Share a project with people (by name): they see its board and, unless they are viewers, change it. Replaces who it is shared with; the project's owner or the app's owner only.",
            obj({ project: PROJECT, people: arr(str({ description: "A person's name" })) }, { open: true }),
            async (args, conversationId) => {
                const { actor, project } = onBoard(conversationId);
                const key = projectOf(args.project, project);
                const everyone = people();
                const ids = args.people.map((name) => {
                    const found = everyone.find((person) => person.name.toLowerCase() === name.trim().toLowerCase());

                    if (found === undefined) {
                        throw new HttpError(400, `Nobody is called ${name}. People: ${everyone.map((person) => person.name).join(", ")}.`);
                    }

                    return found.id;
                });
                const saved = await boards.setMembers(actor, key, ids);

                return `${saved.key} is shared with ${saved.members.map((id) => everyone.find((person) => person.id === id)?.name ?? id).join(", ") || "nobody else"}.`;
            },
        ),
        tool(
            "project_delete",
            "Delete a project and all its tasks, for good. Asks the person on a card first.",
            obj({ project: str({ description: "The project's key" }) }, { open: true }),
            async (args, conversationId, api, context) => {
                const { actor } = onBoard(conversationId);
                const project = await boards.project(actor, args.project);
                const total = Object.values((await boards.list(actor)).find((each) => each.id === project.id)?.counts ?? {}).reduce((sum, n) => sum + n, 0);
                const answer = await host.approvals.request(
                    {
                        id: `project-delete-${conversationId}-${String(api.callId)}`,
                        conversationId: Number(conversationId) as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "project_delete",
                        subject: `Delete ${project.key} · ${project.name} and its ${total} task${total === 1 ? "" : "s"}`,
                        reason: "For good: its tasks, comments, and runs go. Worktrees and branches in the repository stay.",
                        createdAt: Date.now(),
                    },
                    context,
                );

                if (!answer.allow) {
                    return `${answer.by} said no: ${project.key} stays.`;
                }

                await boards.remove({ kind: "person", person: actor.person }, project.key);

                return `Deleted ${project.key}.`;
            },
        ),
        tool(
            "task_delete",
            "Delete a task with nothing under it, for good. Asks the person on a card first.",
            obj({ task: REF }, { open: true }),
            async (args, conversationId, api, context) => {
                const { actor } = onBoard(conversationId);
                const { task } = await boards.task(actor, args.task);
                const answer = await host.approvals.request(
                    {
                        id: `task-delete-${conversationId}-${String(api.callId)}`,
                        conversationId: Number(conversationId) as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "task_delete",
                        subject: `Delete ${task.ref} · ${task.title}`,
                        reason: "For good: its comments and activity go too.",
                        createdAt: Date.now(),
                    },
                    context,
                );

                if (!answer.allow) {
                    return `${answer.by} said no: ${task.ref} stays.`;
                }

                await boards.removeTask({ kind: "person", person: actor.person }, task.ref);

                return `Deleted ${task.ref}.`;
            },
        ),
        tool(
            "task_cancel_run",
            "Withdraw a task's run that waits for a place, before it starts.",
            obj({ task: REF }, { open: true }),
            async (args, conversationId) => {
                const { actor } = onBoard(conversationId);

                projects.cancelRun(actor, args.task);

                return `${args.task.toUpperCase()}'s run is withdrawn.`;
            },
        ),
        tool(
            "task_diff",
            "What a task's branch changed against the branch it started from (a 3-dot diff): the stat, then the patch, cut at 200 KB.",
            obj({ task: REF }, { open: true }),
            async (args, conversationId) => {
                const { actor } = onBoard(conversationId);
                const { task } = await boards.task(actor, args.task);

                if (task.run === null) {
                    throw new HttpError(404, `${task.ref} has not run yet.`);
                }

                const diff = await team.diff(task.run);

                return `${task.run.base}...${task.run.branch} at ${task.run.place}:\n${diff.trim() === "" ? "No changes." : diff}`;
            },
        ),
        tool(
            "task_merge",
            "Merge a task's branch into the branch it started from (the repository there must be on it, with nothing uncommitted), then remove its worktree and branch. Merging is the person's call: asks on a card first.",
            obj({ task: REF }, { open: true }),
            async (args, conversationId, api, context) => {
                const { actor } = onBoard(conversationId);
                const { task } = await boards.task(actor, args.task);

                if (task.run?.branch == null || task.run.state === "running" || task.run.state === "starting" || task.run.state === "queued") {
                    throw new HttpError(409, `${task.ref} has no finished run with a branch to merge.`);
                }

                const answer = await host.approvals.request(
                    {
                        id: `task-merge-${conversationId}-${String(api.callId)}`,
                        conversationId: Number(conversationId) as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "task_merge",
                        subject: `Merge ${task.run.branch} into ${task.run.base} (${task.ref} · ${task.title})`,
                        reason: `At ${task.run.place}. Its worktree and branch go after.`,
                        createdAt: Date.now(),
                    },
                    context,
                );

                if (!answer.allow) {
                    return `${answer.by} said not now: ${task.run.branch} is not merged.`;
                }

                const person: Actor = { kind: "person", person: actor.person };
                const said = await team.merge(task.run, task, person);

                try {
                    await boards.updateTask(person, task.ref, { state: "done" });
                } catch {
                    // Left as it is (a Bug waits for its verified fix).
                }

                return `Merged ${task.run.branch} into ${task.run.base}.${said === "" ? "" : `\n${said.slice(-1500)}`}`;
            },
        ),
        tool(
            "task_list",
            "Tasks on a board, filtered: by state, type, assignee (pi or a name), parent, or words. Newest first.",
            obj({
                project: PROJECT,
                state: opt(STATE),
                type: opt(KIND),
                assignee: opt(str()),
                parent: opt(str()),
                text: opt(str()),
                limit: opt(num()),
            }, { open: true }),
            async (args, conversationId) => {
                const { actor, project } = onBoard(conversationId);
                const { project: _project, ...filter } = args;
                const found = await boards.tasks(actor, args.project ?? project ?? undefined, filter as never);

                return found.length === 0 ? "No tasks match." : found.map(line).join("\n");
            },
        ),
        tool(
            "task_get",
            "A task in full: its fields, description, checklist, links, comments, activity, and sessions.",
            obj({ task: REF }, { open: true }),
            async (args, conversationId) => {
                const { actor } = onBoard(conversationId);
                const { task, comments, links, sessions } = await boards.task(actor, args.task);
                const parts = [
                    line(task),
                    task.description === "" ? "" : `\n${task.description}`,
                    task.checklist.length === 0 ? "" : `\nChecklist:\n${task.checklist.map((item) => `- [${item.done ? "x" : " "}] ${item.text}`).join("\n")}`,
                    task.blockedReason === null ? "" : `\nBlocked: ${task.blockedReason}`,
                    task.operatorReview ? "\nNeeds a person's approval before Done." : "",
                    task.type === "bug" ? `\nFix verified: ${task.fixVerified ? "yes" : "no"}` : "",
                    task.start === null && task.due === null ? "" : `\nDates: ${task.start ?? "?"} → ${task.due ?? "?"}`,
                    task.children.length === 0 ? "" : `\nUnder it: ${task.children.join(", ")}`,
                    links.length === 0
                        ? ""
                        : `\nLinks: ${links.map((link) => (link.kind === "blocks" ? (link.direction === "out" ? `blocks ${link.ref}` : `waits on ${link.ref}`) : `relates to ${link.ref}`)).join(", ")}`,
                    task.run === null
                        ? ""
                        : `\nRun: ${task.run.state}${task.run.place === null ? "" : ` at ${task.run.place}`}${task.run.branch === null ? "" : `, branch ${task.run.branch} from ${task.run.base}`}${task.run.conversationId === null ? "" : `, session #${task.run.conversationId}`}${task.run.note === null ? "" : ` (${task.run.note})`}`,
                    sessions.length === 0 ? "" : `\nSessions: ${sessions.map((each) => `#${each.conversationId} (${each.role})`).join(", ")}`,
                    comments.length === 0
                        ? ""
                        : `\nComments:\n${comments.map((comment) => `- ${comment.authorName}: ${host.text.defang(comment.text)}`).join("\n")}`,
                ];

                return parts.join("");
            },
        ),
        tool(
            "task_create",
            "Add a task to a board. Create tasks before assigning them, and link what blocks what.",
            obj({
                project: PROJECT,
                title: str(),
                type: opt(KIND),
                description: opt(str({ description: "What to do, with real values and an acceptance checklist" })),
                state: opt(STATE),
                priority: opt(num({ description: "0 none, 1 low, 2 medium, 3 high, 4 urgent" })),
                labels: opt(arr(str())),
                assignee: opt(str({ description: "pi, or a person's name" })),
                start: opt(str({ description: "YYYY-MM-DD" })),
                due: opt(str({ description: "YYYY-MM-DD" })),
                parent: opt(str({ description: "The task it sits under, like PP-3" })),
                checklist: opt(CHECKLIST),
                operator_review: opt(bool({ description: "Only a person may move it to Done" })),
                blocks: opt(arr(str(), { description: "Tasks that wait on this one" })),
            }, { open: true }),
            async (args, conversationId) => {
                const { actor, project } = onBoard(conversationId);
                const key = projectOf(args.project, project);
                const { project: _project, blocks, operator_review, checklist, ...rest } = args;
                const made = await boards.createTask(actor, key, {
                    ...(rest as Record<string, unknown> as TaskInput),
                    ...(operator_review === undefined ? {} : { operatorReview: operator_review }),
                    ...(checklist === undefined ? {} : { checklist: checklist.map((item) => ({ text: item.text, done: item.done === true })) }),
                });

                for (const other of blocks ?? []) {
                    await boards.link(actor, made.ref, other, "blocks");
                }

                return `Made ${made.ref}: ${made.title}.`;
            },
        ),
        tool(
            "task_update",
            "Change a task: its state, fields, checklist, links. Moving it to in_progress marks this session as working on it.",
            obj({
                task: REF,
                title: opt(str()),
                type: opt(KIND),
                description: opt(str()),
                state: opt(STATE),
                priority: opt(num()),
                labels: opt(arr(str())),
                assignee: opt(str({ description: "pi, a person's name, or empty for nobody" })),
                start: opt(str()),
                due: opt(str()),
                parent: opt(str({ description: "A task's ref, or empty to move it to the top" })),
                checklist: opt(CHECKLIST),
                operator_review: opt(bool()),
                fix_verified: opt(bool()),
                blocked_reason: opt(str({ description: "With state blocked: what it waits for" })),
                link: opt(obj({ to: str(), kind: LINK }, { open: true })),
                unlink: opt(obj({ to: str(), kind: LINK }, { open: true })),
            }, { open: true }),
            async (args, conversationId) => {
                const { actor } = onBoard(conversationId);
                const patch = patchOf(args as Record<string, unknown>);

                if (patch.parent === "") patch.parent = null;
                if (patch.assignee === "") patch.assignee = null;
                if (args.checklist !== undefined) patch.checklist = args.checklist.map((item) => ({ text: item.text, done: item.done === true }));

                const task = await boards.updateTask(actor, args.task, patch);

                if (args.link !== undefined) await boards.link(actor, task.ref, args.link.to, args.link.kind);
                if (args.unlink !== undefined) await boards.unlink(actor, task.ref, args.unlink.to, args.unlink.kind);

                return `${task.ref} is ${STATE_NAMES[task.state as TaskState]}.`;
            },
        ),
        tool(
            "task_run",
            "Run a task: Pi works on it in a task session of its own, in a git worktree on branch task/<ref>, at one of the project's places. Asks the person first unless the project runs tasks by itself. Its reports (done, stopped, failed, needs the person) come to this session, and to the project's main session.",
            obj({ task: REF }, { open: true }),
            async (args, conversationId, api, context) => {
                const { actor } = onBoard(conversationId);
                const ref = args.task.trim().toUpperCase();
                const { project, task } = await boards.task(actor, ref);

                if (!project.autoRuns) {
                    const answer = await host.approvals.request(
                        {
                            id: `task-run-${conversationId}-${String(api.callId)}`,
                            conversationId: Number(conversationId) as never,
                            taskId: api.taskId as never,
                            ...(api.callId === undefined ? {} : { callId: api.callId }),
                            tool: "task_run",
                            subject: `${task.ref} · ${task.title}`,
                            reason: `Run it now: a task session works on it in a git worktree on branch task/${task.ref}, at the place of ${project.key} with the most room.`,
                            createdAt: Date.now(),
                        },
                        context,
                    );

                    if (!answer.allow) {
                        return `${answer.by === "superseded" ? "The question was replaced" : `${answer.by} said not now`}: ${task.ref} does not run.`;
                    }
                }

                const run = projects.queueRun({ kind: "person", person: actor.person }, ref, String(conversationId));

                // On the team server, the task is given to this person's own Pi there too.
                if (remote !== undefined) {
                    await boards.updateTask({ kind: "person", person: actor.person }, ref, { assignee: "pi" });
                }

                team.pump();

                return `${task.ref} is queued (run ${run.id.slice(0, 8)}); it starts at the first place with room. Its session reports here when it ends.`;
            },
        ),
        tool(
            "task_comment",
            "Comment on a task: a result, a question, a blocker, or a decision.",
            obj({ task: REF, text: str() }, { open: true }),
            async (args, conversationId) => {
                const { actor } = onBoard(conversationId);

                await boards.comment(actor, args.task, args.text);

                return `Commented on ${args.task.toUpperCase()}.`;
            },
        ),
    ];

    /** The project wiki's pages, for Pi's prompt in board mode (the team server): what is there, and what it is for. */
    const wikiIndex = async (key: string, conversationId: string): Promise<string> => {
        if (remote === undefined) {
            return "";
        }

        try {
            const pages = (await remote.wiki("wikiList", [key], piOf(conversationId))) as { slug: string; title: string }[];
            const listed = pages.length === 0 ? "none yet" : pages.slice(0, 60).map((page) => `${page.slug} (${host.text.quoted(page.title, 80)})`).join(", ");

            return `\n- ${key}'s project wiki, shared by its members' Pis (page names, data): ${listed}. Search and read it (project_wiki_search, project_wiki_read) before planning; record decisions, how things work and gotchas about this project there (project_wiki_write, project_wiki_edit). Personal notes stay in your own wiki.`;
        } catch {
            return "";
        }
    };

    return defineExtension({
        name: "pocket-projects",
        tools,
        sections: [
            section("projects", async (input) => {
                // A `/better` helper's is its session's, so its request starts as the session's, which is cached (PP-508).
                const id = String(host.betterSessionOf(input.conversationId) ?? input.conversationId);
                const led = projects.projectLedBy(id);

                if (led !== undefined) {
                    return `You are the main session of project ${led.key} · ${led.name}${led.autoRuns ? " (it runs tasks given to Pi by itself)" : ""}${led.reviews ? " (a reviewer reads each task run's branch when it reaches Review, and its reports come after the review)" : ""}.\n${LEAD_RULES}\n${boardRules(led.rules, "person")}`;
                }

                const run = projects.runOfSession(id);
                const found = run === undefined ? undefined : await boards.taskById(run.taskId);

                if (run !== undefined && found !== undefined) {
                    return `${taskRules(found.task, run)}\n${boardRules(found.project.rules, "person")}`;
                }

                const decided = boardModeOf(id);
                const mode = decided?.mode;
                const follows = decided === undefined || decided.from === id ? "" : ` (as in session #${decided.from}, which this subagent works for)`;

                if (mode?.on === true) {
                    return `Board mode is on in this session${follows}${mode.project === null ? "" : `, with project ${mode.project.key} · ${mode.project.name}`}: track this work on the board.\n${boardRules(mode.rules ?? mode.project?.rules ?? "full", mode.closer)}${mode.project === null ? "" : await wikiIndex(mode.project.key, id)}`;
                }

                if (mode !== undefined) {
                    return `Projects: the person said no to a board in this session${follows}. Work without it; ask again with board_mode only when they ask for a board (they can also turn it on from the session menu).`;
                }

                return "Projects: the person keeps project boards (project_list). When work here has several parts worth tracking, or they ask you to track or remember something, ask once with board_mode before using any board tool. Do not ask for one-off questions or small changes.";
            }),
        ],
    });
}
