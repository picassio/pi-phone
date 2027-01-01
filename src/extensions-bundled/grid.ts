/**
 * The Grid: the sessions you put on it as cards on an endless plane, with Kuro's faces, the lines between them and their
 * subagents, after Kurowire.
 *
 * A drop-in that comes with pi-phone (PP-701, epic PP-700; the owner's form WiFFGQYb), written against the drop-in API
 * alone (PP-706): `host.sessions` for the sessions and what joins them, `host.data` for where each person put the cards
 * of each grid. One grid per board and one for the rest; a session is on one grid at most, and only what the person put
 * there. Its browser part (`grid/`) draws it; Pi reads and arranges it with `grid_view` and `grid_place`, and (PP-705)
 * lines cards up or tidies a grid (`grid_arrange`), draws and cuts lines (`grid_line`, never one the person cut) and takes
 * its changes back (`grid_undo`): each change of Pi's moves the cards on the page, with an Undo the person may press.
 *
 * Sessions join by themselves (PP-718, as Kurowire's spawned agents): one made from a card on a grid (a fork, one a session
 * started, a task session of a board whose main session is there) is put on that grid by the card it hangs from, with an
 * Undo, unless the person turned that off for the grid. A person hides cards they keep on a grid (`grid_hide` for Pi):
 * they keep their places, and their lines go with them.
 *
 * A grid's main card stands out (PP-719): the one the person made main, else its board's main session, else the card most
 * others hang from (`hubOf`); it is larger, and a tidy puts it in the middle of what hangs from it. Finished cards step
 * back on the page unless the person turned that off for the grid; `grid_hide` with `finished` hides them.
 *
 * Acting on the grid (PP-702): a new session where one presses (or from the empty grid's Start), a person's message,
 * Stop, Fork (a subagent made a session), Archive; lines between two sessions that carry their messages, with the answer
 * back when the person chose so (`host.sessions.connect`, the app's `session-routes.ts`), cut and taken back; notes as
 * cards, each a page in Documents, which the sessions it concerns are told of (linked by a line, on the grid, or every
 * session of the person's grids); what is lost before a stop, an archive or a removal; the grid's Activity; and each
 * session's schedules on its card.
 */
import { arr, bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, hook, ToolTask } from "@earendil-works/pi-durable";
import { besideOf, familyToBring, joinOps, layoutOf, linedUp, overlapsOf, rootsOf, sectorOfCards, SHAPES, spotFree, spotsBy, tidiedBy, type Box } from "./grid/arrange.js";
import {
    applyOps,
    cardsOf,
    cellsOf,
    checkOps,
    finishedOf,
    gridOf,
    hiddenOn,
    hubOf,
    inverseOps,
    LOOSE,
    linkedAtWork,
    linesOf,
    membersOf,
    moodOf,
    PLACE,
    placesOf,
    type Entry,
    type Op,
    type Spot,
    type Spots,
} from "./grid/model.js";

export const pocketApi = 2;

/** The parts of the host this drop-in uses. */
type Source = number | { person: string };
type RouteLine = { id: string; a: number; b: number; replies: boolean; by: string; at: number };
type RouteMessage = { id: number; line: string; from: number; to: number; text: string; state: string; at: number; wants: boolean; answer?: string; why?: string };
/** A cut with `session` is Pi's (that session cut it), which holds nobody back; one without, a person's (PP-705). */
type Routes = { lines: RouteLine[]; cuts: { a: number; b: number; session?: number }[]; messages: RouteMessage[]; held: number[] };
type Host = {
    sessions: {
        list(source: Source, options: { scope?: string | readonly number[] }): Entry[];
        on(source: Source, event: "changed" | "removed" | "sent" | "routes" | "created", run: (value: unknown) => void): () => void;
        relations(source: Source): { links: unknown[]; sends: { from: number; to: number; at: number }[] };
        lastLines(source: Source, ids: readonly number[]): Promise<Record<string, string>>;
        routes(source: Source, limit?: number): Routes;
        connect(source: Source, a: number, b: number, replies: boolean): Promise<RouteLine>;
        cut(source: Source, line: string): Promise<{ line: RouteLine; withdrawn: number }>;
        release(source: Source, to: number): Promise<void>;
        withdraw(source: Source, message: number): Promise<RouteMessage>;
        create(source: Source, request: { cwd?: string; title?: string; message?: string; key: string }): Promise<{ id: number }>;
        send(source: Source, id: number, message: string, now: boolean, key: string): Promise<number>;
        stop(source: Source, id: number): Promise<void>;
        fork(source: Source, id: number, message: number | undefined, title?: string): Promise<{ id: number }>;
        update(source: Source, id: number, patch: { archived?: boolean; folder?: string }): Promise<{ repeating: number }>;
        freeze(source: Source, ids: readonly number[], frozen: boolean): Promise<{ changed: number[]; released: number }>;
        frozen(source: Source): { ids: number[]; held: { id: number; from?: number; to: number; text: string; at: number }[] };
        queued(source: Source, ids: readonly number[]): Promise<Record<string, { count: number; texts: string[] }>>;
        used(root: number): number;
    };
    worktrees: {
        make(
            source: Source,
            place: string,
            request: { branch: string; name: string; copy?: readonly string[]; carry?: boolean },
        ): Promise<{ folder: string; branch: string; base: string; root: string; copied: string[]; carried: boolean; problem: string }>;
        close(source: Source, folder: string): Promise<{ branch: string; root: string }>;
        state(source: Source, folder: string, options?: { full?: boolean }): Promise<GitState>;
        merge(source: Source, folder: string, request: { squash: boolean; message?: string }): Promise<{ commit: string; into: string; branch: string; files: number; added: number; removed: number }>;
    };
    processes: {
        list(source: Source, all: boolean): Promise<{ processes: { key: string; session: number; title: string; command: string; ports: number[]; machine?: string }[]; problems: string[] }>;
        stop(source: Source, key: string): Promise<{ stopped: boolean; left: number }>;
    };
    stepCheck(source: Source, access: "owner" | "steer" | "view"): void;
    approvals: {
        request(
            request: { id: string; conversationId: unknown; taskId: unknown; callId: string; tool: string; subject: string; reason: string; createdAt: number },
            context: unknown,
        ): Promise<{ allow: boolean; by: string }>;
    };
    rootOf(conversationId: number): number;
    schedules: { list(conversationId: number): Promise<{ id: string; text: string; next: number; every?: unknown; paused?: unknown }[]> };
    documents: { call(person: string, scope: string, method: string, args: unknown[]): Promise<unknown> };
    annotateTurns(name: string, annotate: (turn: { conversationId: number; by: string }) => string | undefined | Promise<string | undefined>): () => void;
    data: { get(person: string, key: string): unknown; set(person: string, key: string, value: unknown): void };
    requesterOf(conversationId: unknown): string | undefined;
    cwdOf(conversationId: unknown): string;
    notice(level: "info" | "warning" | "error", message: string): void;
    people(): { id: string }[];
    ready(): Promise<void>;
};
/** A session just made from another, as `created` tells it (the app's `session-feed.ts` `MadeSession`). */
type Made = { id: number; forkOf?: number; startedFrom?: number; ranBy?: number; board?: { key: string; role: string }; lead?: number };
type Request = { body: Record<string, unknown>; query: URLSearchParams; user: { id: string; role: string } };
type Web = {
    client(entry: string, options?: { access?: "owner" | "steer" | "view" }): void;
    route(method: "GET" | "POST", path: string, handle: (request: Request) => unknown, options?: { access?: "owner" | "steer" | "view" }): void;
    send(event: string, data?: unknown, options?: { to?: string }): void;
    error(status: number, message: string): Error;
    onDispose(dispose: () => unknown): void;
    follow(listen: (person: string) => readonly (() => void)[]): void;
};

/** Where a person's cards stand, by grid and card: one value of their data. */
const SPOTS = "spots";
/** A person's notes, by card (`n<n>`): the page in Documents, who is told of it, and the sessions joined to it. */
const NOTES = "notes";
/** What was done on a person's grids (the Activity's Everything), newest last. */
const ACTIVITY = "activity";
const KEEP_ACTIVITY = 300;
/** A card's size, in grid units (`grid/geometry.js` CARD, SMALL, `cellSize`). */
const CARD = { w: 400, h: 500 };
const SMALL = { w: 300, h: 140 };
const CELL_W = 360;
/** Who a note is told to: the sessions joined to it by a line, every session on its grid, every session on any grid. */
const TELLS = ["linked", "grid", "global"] as const;
type Tell = (typeof TELLS)[number];
type Note = { scope: string; page: string; tell: Tell; place: string; links: number[]; at: number };
type Notes = { seq: number; items: Record<string, Note> };
/** `who`, `count`: for a change of Pi's (`pi-<kind>`), the session that made it, by its title, and how many cards it moved. */
type Activity = { at: number; kind: string; text: string; card?: string; place?: string; by?: string; who?: string; count?: number };

/** The cards a person hides on each grid (PP-718), by grid: kept there, with their places, not shown. */
const HIDDEN = "hidden";
type Hidden = Record<string, string[]>;
/**
 * How each of a person's grids is set (PP-718): whether sessions made from its cards join it by themselves (on unless
 * `join` is false); PP-719: the card they made its main one (`main`, else `hubOf` chooses), and whether finished cards
 * step back (on unless `dim` is false).
 */
const SETTINGS = "settings";
/**
 * A grid's guardrails (PP-723, Kurowire's): whether its sessions start sessions or subagents (`spawn`), at most how many
 * sessions it has before they start no more (`most`), whether they merge (`merge`, task_merge), whether they push (`push`:
 * said in their prompt only), and at most how many messages and starts each sends an hour (`sends`, counted as
 * `sessionSendLimit` counts them). Unset: allowed, no limit.
 */
type Guard = { spawn?: boolean; most?: number | null; merge?: boolean; push?: boolean; sends?: number | null };
/**
 * PP-723: `guard`, its guardrails; `frozen`, when the person froze it and which sessions (no new run starts in them).
 * PP-724: `copy`, the git-ignored files a new sector's worktree gets (patterns; unset: `COPY`).
 */
type GridSettings = Record<string, { join?: boolean; dim?: boolean; main?: string; guard?: Guard; frozen?: { at: number; by: string; ids: number[] }; copy?: string[] }>;
/** What a new sector's worktree gets of what git ignores, unless the person said otherwise (PP-724): local settings. */
const COPY = [".env*"];
/** A file changed and not committed, as git says it (`M`, `A`, `??`, `R`…). */
type Changed = { path: string; status: string };
/**
 * How a sector's branch stands (PP-724, the app's `place-worktrees.ts` `WorktreeState`, Kurowire's `GitState`): commits
 * to merge and behind, files not committed, the project's own, lines, conflicts, merged; with `full` what a merge brings.
 */
type GitState = {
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

/**
 * A person's sectors (PP-723, Kurowire's): parts of a grid whose sessions work in one folder, a git worktree of the
 * project on `sector/<name>` (`worktree`), or the project's own folder (`core`). By id (`k<n>`); a session is in one at most.
 */
const SECTORS = "sectors";
type Sector = { place: string; name: string; kind: "worktree" | "core"; folder: string; root: string; branch?: string; base?: string; members: number[]; at: number };
type Sectors = { seq: number; items: Record<string, Sector> };
/**
 * A person's cells (PP-723, Kurowire's): sessions given one goal, as one card (`g<n>`), a row each, led by one; nobody in a
 * cell starts sessions or subagents. A session is in one at most.
 */
const CELLS = "cells";
type Group = { place: string; goal: string; lead: number; members: number[]; at: number };
type Groups = { seq: number; items: Record<string, Group> };
/** A sector's name: it names its branch (`sector/<name>`) and its folder (`.worktrees/sector-<name>`). */
const SECTOR_NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;
/** The longest goal a cell has (Kurowire's). */
const GOAL_MOST = 400;
/** The tools that start a session or a subagent, which guardrails, a cell and a freeze refuse. */
const STARTS = new Set(["session_start", "session_fork", "task_run"]);

/** What Pi changed on a person's grids (PP-705), with what undoes it: the newest `KEEP_PI_CHANGES`, for Undo and `grid_undo`. */
const PI_CHANGES = "pi-changes";
const KEEP_PI_CHANGES = 20;
/** `join`: sessions made from a card that joined its grid by themselves (PP-718), kept as a change of the session they came from. */
type PiKind = "place" | "remove" | "tidy" | "line-up" | "connect" | "cut" | "join" | "hide" | "show";
type Undo = { ops?: Op[]; connect?: { a: number; b: number; replies: boolean }; cut?: string; hide?: { place: string; cards: string[]; hidden: boolean } };
type PiChange = { id: string; at: number; session: number; kind: PiKind; count: number; what: string; place?: string; card?: string; undo: Undo };
type PiChanges = { seq: number; items: PiChange[] };

const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });
const clip = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

export default function createGrid(host: Host, web: Web) {
    // Everyone who may see sessions sees their own grids; only those who steer change them (the routes check).
    web.client("grid", { access: "view" });

    const spotsOf = (person: string): Spots => (host.data.get(person, SPOTS) as Spots | undefined) ?? {};
    const notesOf = (person: string): Notes => (host.data.get(person, NOTES) as Notes | undefined) ?? { seq: 0, items: {} };
    const activityOf = (person: string): Activity[] => (host.data.get(person, ACTIVITY) as Activity[] | undefined) ?? [];
    const hiddenOf = (person: string): Hidden => (host.data.get(person, HIDDEN) as Hidden | undefined) ?? {};
    const settingsOf = (person: string): GridSettings => (host.data.get(person, SETTINGS) as GridSettings | undefined) ?? {};
    const sectorsOf = (person: string): Sectors => (host.data.get(person, SECTORS) as Sectors | undefined) ?? { seq: 0, items: {} };
    const groupsOf = (person: string): Groups => (host.data.get(person, CELLS) as Groups | undefined) ?? { seq: 0, items: {} };
    /** Whether sessions made from a card on the grid join it by themselves (PP-718): on, unless the person turned it off. */
    const joinsOn = (person: string, place: string) => settingsOf(person)[place]?.join !== false;
    /** The card the person made the grid's main one (PP-719), if any. */
    const mainOf = (person: string, place: string): string | null => settingsOf(person)[place]?.main ?? null;
    /** Note what was done on the grid, for its Activity, and tell the person's tabs. */
    const did = (person: string, entry: Omit<Activity, "at">) => {
        const next = [...activityOf(person), { at: Date.now(), ...entry }].slice(-KEEP_ACTIVITY);

        host.data.set(person, ACTIVITY, next);
        web.send("activity", next.at(-1), { to: person });
    };
    /** Change a person's grids: only cards of sessions (and subagents) they may see, and their notes; one grid a session at most. */
    const change = (person: string, ops: unknown): Spots => {
        const checked = checkOps(ops);
        const entries = host.sessions.list({ person }, {});
        const ids = new Set(entries.map((entry) => entry.id));
        const notes = notesOf(person).items;
        const groups = groupsOf(person).items;
        const known = (id: string) => (id.startsWith("n") ? notes[id] !== undefined : id.startsWith("g") ? groups[id] !== undefined : ids.has(Number(id.slice(1))));
        const unknown = checked.flatMap((op) => (op.put ?? []).map((put) => put.id)).find((id) => !known(id));

        if (unknown !== undefined) {
            throw new Error(unknown.startsWith("n") ? `There is no note ${unknown}.` : unknown.startsWith("g") ? `There is no cell ${unknown}.` : `There is no session or subagent ${unknown} that you may see.`);
        }

        // What is gone (removed sessions, deleted notes) leaves as anything changes.
        const kept = Object.fromEntries(
            Object.entries(applyOps(spotsOf(person), checked)).map(([place, spots]) => [place, Object.fromEntries(Object.entries(spots).filter(([id]) => known(id)))]),
        );

        host.data.set(person, SPOTS, kept);
        web.send("spots", kept, { to: person });

        // A card taken off a grid is no longer hidden there: put back, it shows.
        const hidden = hiddenOf(person);
        const still = Object.fromEntries(
            Object.entries(hidden)
                .map(([place, cards]) => [place, cards.filter((card) => kept[place]?.[card] !== undefined)] as const)
                .filter(([, cards]) => cards.length > 0),
        );

        if (JSON.stringify(still) !== JSON.stringify(hidden)) {
            host.data.set(person, HIDDEN, still);
            web.send("hidden", still, { to: person });
        }

        // Someone who arranges a grid hears the sessions made from its cards from now on.
        joinFor(person);

        return kept;
    };
    /**
     * Hide cards of a grid from the person, or show them again (PP-718): only sessions' cards (their subagents' cell goes
     * with them), and to hide, only those on it. Answers the cards it changed.
     */
    const hide = (person: string, place: string, cards: readonly string[], hidden: boolean): string[] => {
        const on = spotsOf(person)[place] ?? {};

        for (const card of cards) {
            if (!/^s[1-9][0-9]{0,11}$/.test(card)) {
                throw new Error(`${card} is not a session's card (s<id>): a session is hidden with its subagents.`);
            }

            if (hidden && on[card] === undefined) {
                throw new Error(`${card} is not on ${place}: only a card on it is hidden there.`);
            }
        }

        const now = new Set(hiddenOf(person)[place] ?? []);
        const changed = [...new Set(cards)].filter((card) => now.has(card) !== hidden);

        if (changed.length === 0) {
            return [];
        }

        for (const card of changed) {
            if (hidden) {
                now.add(card);
            } else {
                now.delete(card);
            }
        }

        const { [place]: _was, ...others } = hiddenOf(person);
        const next: Hidden = now.size === 0 ? others : { ...others, [place]: [...now] };

        host.data.set(person, HIDDEN, next);
        web.send("hidden", next, { to: person });

        return changed;
    };
    const failing = <T>(work: () => T): T => {
        try {
            return work();
        } catch (error) {
            throw web.error(400, error instanceof Error ? error.message : String(error));
        }
    };
    /** A change the app makes for the person: its own refusals keep their status (403, 409), the rest are 400. */
    const acting = async <T>(work: () => Promise<T>): Promise<T> => {
        try {
            return await work();
        } catch (error) {
            const status = (error as { status?: unknown }).status;

            throw web.error(typeof status === "number" ? status : 400, error instanceof Error ? error.message : String(error));
        }
    };
    const idOf = (value: unknown, what = "id"): number => {
        const id = Number(value);

        if (!Number.isSafeInteger(id) || id <= 0) {
            throw web.error(400, `Give ${what}: a session's number.`);
        }

        return id;
    };
    const placeOf = (value: unknown): string => {
        if (typeof value !== "string" || !PLACE.test(value)) {
            throw web.error(400, "A grid is loose (the sessions in no board) or project:<KEY> (a board's).");
        }

        return value;
    };
    const textOf = (value: unknown, what: string, most = 20_000): string => {
        if (typeof value !== "string" || value.trim() === "") {
            throw web.error(400, `Give ${what}.`);
        }

        return clip(value, most);
    };
    const titleOf = (person: string, id: number) => host.sessions.list({ person }, { scope: [id] }).find((entry) => entry.id === id)?.title ?? `#${id}`;
    /** Put a card where it was asked for, on the grid the person works on: done with the card's making. */
    const put = (person: string, place: string, card: string, at: { x?: unknown; y?: unknown }) => {
        const [x, y] = [Number(at.x), Number(at.y)];

        change(person, [{ place, put: [{ id: card, x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 }] }]);
    };

    // ─── What the page reads ───
    web.route("GET", "view", async (request) => {
        const person = request.user.id;

        return {
            entries: host.sessions.list({ person }, {}),
            spots: spotsOf(person),
            sends: host.sessions.relations({ person }).sends,
            routes: host.sessions.routes({ person }),
            notes: await notesView(person),
            hidden: hiddenOf(person),
            settings: settingsOf(person),
            sectors: sectorsOf(person).items,
            cells: groupsOf(person).items,
        };
    }, { access: "view" });
    web.route("POST", "change", (request) => ({ spots: failing(() => change(request.user.id, request.body.ops)) }), { access: "steer" });
    // What a person hides is theirs to see or not: a viewer hides cards too (PP-718).
    web.route(
        "POST",
        "hide",
        (request) =>
            failing(() => {
                const cards = request.body.cards;

                if (!Array.isArray(cards) || cards.length === 0 || cards.length > 500) {
                    throw new Error("Give cards: 1 to 500 sessions' cards (s<id>).");
                }

                hide(request.user.id, placeOf(request.body.place), cards.map(String), request.body.hidden !== false);

                return { hidden: hiddenOf(request.user.id) };
            }),
        { access: "view" },
    );
    web.route(
        "POST",
        "settings",
        (request) => {
            const person = request.user.id;
            const place = placeOf(request.body.place);

            if (typeof request.body.join !== "boolean") {
                throw web.error(400, "Give join: true (sessions made from a card here join the grid by themselves) or false.");
            }

            const next = setJoin(person, place, request.body.join);

            return { settings: next };
        },
        { access: "steer" },
    );
    // How a grid looks to the person (PP-719): its main card, and whether finished cards step back. Theirs: a viewer too.
    web.route(
        "POST",
        "look",
        (request) =>
            failing(() => {
                const person = request.user.id;
                const place = placeOf(request.body.place);
                const { main, dim } = request.body as { main?: unknown; dim?: unknown };

                if (main === undefined && dim === undefined) {
                    throw new Error("Give main (a session's card on the grid, s<id>, or null to let the grid choose) or dim (true or false).");
                }

                if (dim !== undefined && typeof dim !== "boolean") {
                    throw new Error("dim is true (finished cards step back) or false.");
                }

                if (main !== undefined && main !== null && (typeof main !== "string" || !/^s[1-9][0-9]{0,11}$/.test(main) || spotsOf(person)[place]?.[main] === undefined)) {
                    throw new Error(`main is a session's card on ${place} (s<id>), or null.`);
                }

                return { settings: setLook(person, place, { ...(main === undefined ? {} : { main: main as string | null }), ...(dim === undefined ? {} : { dim: dim as boolean }) }) };
            }),
        { access: "view" },
    );
    web.route(
        "GET",
        "lines",
        async (request) => {
            const ids = (request.query.get("ids") ?? "").split(",").map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);

            return { lines: await host.sessions.lastLines({ person: request.user.id }, ids) };
        },
        { access: "view" },
    );
    // Each session's schedules on its card (PP-702): when it next goes out and how many there are, of the sessions on a grid.
    web.route(
        "GET",
        "schedules",
        async (request) => {
            const person = request.user.id;
            const members = [...new Set(Object.values(spotsOf(person)).flatMap((spots) => [...membersOf(spots)]))].slice(0, 300);
            const seen = new Set(host.sessions.list({ person }, { scope: members }).map((entry) => entry.id));
            const out: Record<string, { next: number; count: number; text: string; repeats: boolean }> = {};

            for (const id of members.filter((each) => seen.has(each))) {
                const live = (await host.schedules.list(id)).filter((each) => each.paused === undefined);

                if (live.length > 0) {
                    out[String(id)] = { next: live[0]!.next, count: live.length, text: clip(live[0]!.text, 120), repeats: live[0]!.every !== undefined };
                }
            }

            return { schedules: out };
        },
        { access: "view" },
    );
    web.route("GET", "activity", (request) => ({ activity: activityOf(request.user.id), messages: host.sessions.routes({ person: request.user.id }, 300).messages }), { access: "view" });

    /** What would be lost (`what`: stop, archive, remove from the grid), named before the person's yes. */
    web.route(
        "GET",
        "loss",
        (request) => {
            const person = request.user.id;
            const id = idOf(request.query.get("id"));
            const what = request.query.get("what");
            const entry = host.sessions.list({ person }, { scope: [id] }).find((each) => each.id === id);

            if (entry === undefined) {
                throw web.error(404, `There is no session #${id} that you may see.`);
            }

            const routes = host.sessions.routes({ person }, 500);
            const out = routes.messages.filter((message) => message.to === id && ["waiting", "delivering", "delivered"].includes(message.state));
            const mine = routes.messages.filter((message) => message.from === id && ["waiting", "delivering", "delivered"].includes(message.state));
            const lines = routes.lines.filter((line) => line.a === id || line.b === id);
            const working = entry.state === "working" || entry.state === "limited";
            const agents = (entry.subagents?.working ?? 0) + (entry.subagents?.waiting ?? 0);
            const items: string[] = [];

            if (what === "stop") {
                if (working) {
                    items.push("run");
                }

                if (agents > 0) {
                    items.push(`subagents:${agents}`);
                }

                if (out.some((message) => message.state !== "waiting")) {
                    items.push(`answers:${out.filter((message) => message.state !== "waiting").length}`);
                }

                if (out.some((message) => message.state === "waiting")) {
                    items.push(`held:${out.filter((message) => message.state === "waiting").length}`);
                }
            } else if (what === "archive") {
                if (working) {
                    items.push("run");
                }

                if (agents > 0) {
                    items.push(`subagents:${agents}`);
                }

                if (out.length > 0) {
                    items.push(`unanswered:${out.length}`);
                }

                if (mine.length > 0) {
                    items.push(`waits:${mine.length}`);
                }

                if (lines.length > 0) {
                    items.push(`lines:${lines.length}`);
                }
            } else if (what === "remove") {
                const agentsShown = host.sessions.list({ person }, {}).filter((each) => each.kind === "subagent" && each.parent === id).length;

                if (agentsShown > 0) {
                    items.push(`cards:${agentsShown}`);
                }

                if (lines.length > 0) {
                    items.push(`lines:${lines.length}`);
                }
            } else {
                throw web.error(400, "what is stop, archive or remove.");
            }

            return { title: entry.title, items };
        },
        { access: "view" },
    );

    // ─── Acting on sessions, for the person who pressed ───
    web.route(
        "POST",
        "start",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const place = placeOf(request.body.place);
                const message = typeof request.body.message === "string" ? request.body.message : "";
                // In a sector (PP-723): it works in the sector's folder, and is one of its sessions.
                const sector = request.body.sector === undefined || request.body.sector === null || request.body.sector === "" ? undefined : sectorAt(person, place, request.body.sector);
                const cwd = sector?.[1].folder ?? (typeof request.body.cwd === "string" ? request.body.cwd : undefined);
                const { id } = await host.sessions.create({ person }, {
                    ...(cwd === undefined ? {} : { cwd }),
                    ...(typeof request.body.title === "string" ? { title: request.body.title } : {}),
                    message,
                    key: typeof request.body.key === "string" ? request.body.key : crypto.randomUUID(),
                });

                put(person, place, `s${id}`, request.body);

                if (sector !== undefined) {
                    joinSector(person, sector[0], [id]);
                }

                did(person, { kind: "start", text: clip(String(request.body.title || message || `#${id}`), 120), card: `s${id}`, place, by: person });

                return { id };
            }),
        { access: "steer" },
    );
    web.route(
        "POST",
        "send",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const id = idOf(request.body.id);
                const text = textOf(request.body.text, "what to send");

                await host.sessions.send({ person }, id, text, false, typeof request.body.key === "string" ? request.body.key : crypto.randomUUID());
                did(person, { kind: "send", text: `#${id}: ${clip(text, 120)}`, card: `s${id}`, by: person });

                return { ok: true };
            }),
        { access: "steer" },
    );
    web.route(
        "POST",
        "stop",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const id = idOf(request.body.id);

                await host.sessions.stop({ person }, id);
                did(person, { kind: "stop", text: titleOf(person, id), card: `s${id}`, by: person });

                return { ok: true };
            }),
        { access: "steer" },
    );
    // A fork of a session to its end, or a subagent made a session of its own (PP-697), beside it on the same grid.
    web.route(
        "POST",
        "fork",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const id = idOf(request.body.id);
                const place = placeOf(request.body.place);
                const made = await host.sessions.fork({ person }, id, undefined);

                put(person, place, `s${made.id}`, request.body);
                did(person, { kind: "fork", text: `${titleOf(person, id)} → #${made.id}`, card: `s${made.id}`, place, by: person });

                return { id: made.id };
            }),
        { access: "steer" },
    );
    web.route(
        "POST",
        "archive",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const id = idOf(request.body.id);
                const archived = request.body.archived !== false;
                const { repeating } = await host.sessions.update({ person }, id, { archived });

                did(person, { kind: archived ? "archive" : "unarchive", text: titleOf(person, id), card: `s${id}`, by: person });

                return { repeating };
            }),
        { access: "steer" },
    );

    // ─── Lines that carry messages (the app's `session-routes.ts`) ───
    web.route(
        "POST",
        "connect",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const [a, b] = [idOf(request.body.a, "a"), idOf(request.body.b, "b")];
                const line = await host.sessions.connect({ person }, a, b, request.body.replies === true);

                did(person, { kind: "connect", text: `${titleOf(person, a)} — ${titleOf(person, b)}${line.replies ? " (answers come back)" : ""}`, card: `s${a}`, by: person });

                return { line };
            }),
        { access: "steer" },
    );
    web.route(
        "POST",
        "cut",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const { line, withdrawn } = await host.sessions.cut({ person }, textOf(request.body.line, "the line"));

                did(person, { kind: "cut", text: `${titleOf(person, line.a)} — ${titleOf(person, line.b)}`, card: `s${line.a}`, by: person });

                return { line, withdrawn };
            }),
        { access: "steer" },
    );
    web.route(
        "POST",
        "withdraw",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const message = await host.sessions.withdraw({ person }, idOf(request.body.message, "message"));

                did(person, { kind: "withdraw", text: `#${message.from} → #${message.to}: ${clip(message.text, 100)}`, card: `s${message.to}`, by: person });

                return { message };
            }),
        { access: "steer" },
    );
    web.route(
        "POST",
        "release",
        (request) =>
            acting(async () => {
                await host.sessions.release({ person: request.user.id }, idOf(request.body.id));

                return { ok: true };
            }),
        { access: "steer" },
    );

    // ─── Notes: pages in Documents, as cards ───
    /** Every note of the person's, with its page's title and words (a page gone says so). */
    async function notesView(person: string) {
        const out: Record<string, { title: string; body: string; tell: Tell; place: string; links: number[]; scope: string; gone?: true; updatedAt?: number; by?: string }> = {};

        for (const [id, note] of Object.entries(notesOf(person).items)) {
            const page = (await host.documents.call(person, note.scope, "page", [note.page]).catch(() => undefined)) as { title: string; body: string; updatedAt: number; updatedByName: string } | undefined;

            out[id] = page === undefined
                ? { title: "", body: "", tell: note.tell, place: note.place, links: note.links, scope: note.scope, gone: true }
                : { title: page.title, body: page.body, tell: note.tell, place: note.place, links: note.links, scope: note.scope, updatedAt: page.updatedAt, by: page.updatedByName };
        }

        return out;
    }
    const saveNotes = (person: string, notes: Notes) => {
        host.data.set(person, NOTES, notes);
        void notesView(person).then((view) => web.send("notes", view, { to: person }));
    };
    const noteOf = (person: string, value: unknown): [string, Note, Notes] => {
        const notes = notesOf(person);
        const id = String(value);
        const note = notes.items[id];

        if (note === undefined) {
            throw web.error(404, `There is no note ${id}.`);
        }

        return [id, note, notes];
    };
    const tellOf = (value: unknown): Tell => {
        if (!TELLS.includes(value as Tell)) {
            throw web.error(400, "tell is linked (the sessions joined to it), grid (every session on its grid) or global (every session on your grids).");
        }

        return value as Tell;
    };

    web.route(
        "POST",
        "note",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const place = placeOf(request.body.place);
                const tell = request.body.tell === undefined ? "linked" : tellOf(request.body.tell);
                // A board's grid keeps its notes in the board's documents; the other grid, in the person's own.
                const scope = place === LOOSE ? "mine" : place;
                const title = typeof request.body.title === "string" && request.body.title.trim() !== "" ? clip(request.body.title.trim(), 120) : `Note ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
                const page = (await host.documents.call(person, scope, "write", [{ title: await freeTitle(person, scope, title), body: typeof request.body.body === "string" ? request.body.body : "" }])) as { id: string; title: string };
                const notes = notesOf(person);
                const id = `n${++notes.seq}`;

                notes.items[id] = { scope, page: page.id, tell, place, links: [], at: Date.now() };
                host.data.set(person, NOTES, notes);
                put(person, place, id, request.body);
                saveNotes(person, notes);
                did(person, { kind: "note", text: page.title, card: id, place, by: person });

                return { id };
            }),
        { access: "steer" },
    );
    web.route(
        "POST",
        "note-save",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const [id, note, notes] = noteOf(person, request.body.id);
                const page = (await host.documents.call(person, note.scope, "page", [note.page])) as { title: string; body: string };

                await host.documents.call(person, note.scope, "write", [
                    {
                        id: note.page,
                        title: typeof request.body.title === "string" && request.body.title.trim() !== "" ? clip(request.body.title.trim(), 120) : page.title,
                        body: typeof request.body.body === "string" ? request.body.body : page.body,
                    },
                ]);
                saveNotes(person, notes);

                return { id };
            }),
        { access: "steer" },
    );
    web.route(
        "POST",
        "note-tell",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const [id, note, notes] = noteOf(person, request.body.id);

                note.tell = tellOf(request.body.tell);
                saveNotes(person, notes);

                return { id, tell: note.tell };
            }),
        { access: "steer" },
    );
    // A line from a note to a session: that session is told the note is for it (scope linked).
    web.route(
        "POST",
        "note-link",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const [id, note, notes] = noteOf(person, request.body.id);
                const session = idOf(request.body.session, "session");

                if (!host.sessions.list({ person }, { scope: [session] }).some((entry) => entry.id === session)) {
                    throw web.error(404, `There is no session #${session} that you may see.`);
                }

                note.links = request.body.on === false ? note.links.filter((each) => each !== session) : [...new Set([...note.links, session])];
                saveNotes(person, notes);
                did(person, { kind: request.body.on === false ? "note-unlink" : "note-link", text: `${id} — ${titleOf(person, session)}`, card: id, by: person });

                return { id, links: note.links };
            }),
        { access: "steer" },
    );
    // Deleting a note deletes its page (Documents can bring it back); taking it off the grid (`change`) keeps both.
    web.route(
        "POST",
        "note-delete",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const [id, note, notes] = noteOf(person, request.body.id);
                const page = (await host.documents.call(person, note.scope, "page", [note.page]).catch(() => undefined)) as { title: string } | undefined;

                if (page !== undefined) {
                    await host.documents.call(person, note.scope, "remove", [note.page]);
                }

                delete notes.items[id];
                host.data.set(person, NOTES, notes);
                change(person, [{ place: note.place, remove: [id] }]);
                saveNotes(person, notes);
                did(person, { kind: "note-delete", text: page?.title ?? id, card: id, place: note.place, by: person });

                return { id };
            }),
        { access: "steer" },
    );

    /** The title, or with a number after it, as no page of the scope has it yet (a page's title is unique in its scope). */
    async function freeTitle(person: string, scope: string, title: string): Promise<string> {
        for (let n = 1; n < 100; n += 1) {
            const candidate = n === 1 ? title : `${title} (${n})`;

            if ((await host.documents.call(person, scope, "byTitle", [candidate])) == null) {
                return candidate;
            }
        }

        throw new Error(`Too many pages are called ${title}: give the note another title.`);
    }

    // ─── Sessions are told of the notes for them ───
    /** What each session was told last (its notes' pages and titles): a note is told again only once it changed. */
    const told = new Map<number, string>();

    const stopNotes = host.annotateTurns("grid-notes", async (turn) => {
        const person = turn.by;
        const session = turn.conversationId;
        const notes = notesOf(person).items;

        if (Object.keys(notes).length === 0) {
            return undefined;
        }

        const all = spotsOf(person);
        const where = Object.keys(all).find((place) => all[place]?.[`s${session}`] !== undefined);
        const onGrid = (note: Note) => all[note.place] !== undefined && Object.keys(all[note.place]!).some((id) => notes[id] === note);
        const mine = Object.entries(notes).filter(
            ([, note]) => onGrid(note) && (note.tell === "global" ? where !== undefined : note.tell === "grid" ? where === note.place : note.links.includes(session)),
        );

        if (mine.length === 0) {
            told.delete(session);

            return undefined;
        }

        const lines: string[] = [];

        for (const [, note] of mine) {
            const page = (await host.documents.call(person, note.scope, "page", [note.page]).catch(() => undefined)) as { title: string; updatedAt: number } | undefined;

            if (page !== undefined) {
                lines.push(`"${page.title}" (place ${note.scope}, saved ${new Date(page.updatedAt).toISOString()})`);
            }
        }

        const key = lines.join("\n");

        if (lines.length === 0 || told.get(session) === key) {
            return undefined;
        }

        told.set(session, key);

        return `Notes your person keeps on the Grid for this session (pages in Documents; read one with doc_read when it matters to the work): ${lines.join("; ")}.`;
    });

    web.onDispose(stopNotes);

    // A person hears their sessions change only while one of their tabs shows the Grid (PP-711: each listener reads every
    // session at each beat of the list): what changed, what went, each message, and the lines that carry them (PP-702).
    // The app knows which tabs show the Grid's page (PP-732, presence from references): the work starts with the first
    // and stops as the last closes it or its link drops, with no pings; a page whose link came back reads its view again
    // (`pocket.onConnect`).
    web.follow((person) => [
        host.sessions.on({ person }, "changed", (entry) => web.send("changed", entry, { to: person })),
        host.sessions.on({ person }, "removed", (gone) => web.send("removed", gone, { to: person })),
        host.sessions.on({ person }, "sent", (send) => web.send("sent", send, { to: person })),
        host.sessions.on({ person }, "routes", (routed) => web.send("routes", routed, { to: person })),
    ]);

    // ─── Sessions made from a card join its grid by themselves (PP-718, Kurowire's spawned agents) ───
    /** Whether sessions made from a card join grid `place` by themselves: kept for the person, and told to their tabs. */
    const setJoin = (person: string, place: string, join: boolean): GridSettings => {
        const all = settingsOf(person);
        const next = { ...all, [place]: { ...all[place], join } };

        host.data.set(person, SETTINGS, next);
        web.send("settings", next, { to: person });

        return next;
    };
    /** How grid `place` looks to the person (PP-719): its main card (null: the grid chooses), and whether finished cards step back. */
    const setLook = (person: string, place: string, look: { main?: string | null; dim?: boolean }): GridSettings => {
        const all = settingsOf(person);
        const { main: _was, ...rest } = all[place] ?? {};
        const main = look.main === undefined ? all[place]?.main : (look.main ?? undefined);
        const next = { ...all, [place]: { ...rest, ...(main === undefined ? {} : { main }), ...(look.dim === undefined ? {} : { dim: look.dim }) } };

        host.data.set(person, SETTINGS, next);
        web.send("settings", next, { to: person });

        return next;
    };
    /** By person, how they stop hearing the sessions made: one listener each, from when they first arrange a grid. */
    const joining = new Map<string, () => void>();
    let closed = false;

    /** The person hears the sessions made from others from now on (each beat's look through the list reads nothing more). */
    function joinFor(person: string): void {
        if (closed || joining.has(person)) {
            return;
        }

        joining.set(
            person,
            host.sessions.on({ person }, "created", (made) => {
                try {
                    join(person, made as Made[]);
                } catch (error) {
                    host.notice("warning", `The Grid could not put a new session by the card it came from: ${error instanceof Error ? error.message : String(error)}`);
                }
            }),
        );
    }

    /**
     * Put the sessions just made on the grid of the card each hangs from (its origin, its starter, the session that ran its
     * task with task_run and hears its reports, its board's main session,
     * the first on a grid), beside it, clear of the rest: one change of each grid, kept as the change of the session they
     * came from (Undo, `grid_undo`). A session on a grid already, or whose card is on none, or a grid the person turned
     * it off for, is left: nothing is read for it.
     */
    function join(person: string, made: readonly Made[]): void {
        const all = spotsOf(person);
        const groups: { place: string; parent: number; ids: string[] }[] = [];

        for (const each of made) {
            const parent = [each.forkOf, each.startedFrom, each.ranBy, each.lead].find((id) => id !== undefined && gridOf(all, id) !== undefined);
            const place = parent === undefined ? undefined : gridOf(all, parent);

            if (gridOf(all, each.id) !== undefined || parent === undefined || place === undefined || !joinsOn(person, place)) {
                continue;
            }

            const group = groups.find((known) => known.place === place && known.parent === parent);

            if (group === undefined) {
                groups.push({ place, parent, ids: [`s${each.id}`] });
            } else {
                group.ids.push(`s${each.id}`);
            }
        }

        if (groups.length === 0) {
            return;
        }

        const entries = host.sessions.list({ person }, {});
        const known = new Set(entries.map((entry) => entry.id));
        const notes = notesOf(person).items;
        const now = Date.now();

        for (const place of new Set(groups.map((group) => group.place))) {
            const here = groups.filter((group) => group.place === place);
            const ops: Op[] = [];
            const ids: string[] = [];
            let working = spotsOf(person);

            for (const group of here) {
                const fresh = group.ids.filter((id) => known.has(Number(id.slice(1))));

                if (fresh.length > 0) {
                    const joined = joinOps(entries, working, place, `s${group.parent}`, fresh, { now, notes, main: mainOf(person, place) });

                    ops.push(...joined.ops);
                    working = applyOps(working, joined.ops);
                    ids.push(...fresh);
                }
            }

            if (ids.length > 0) {
                arrangeFor(person, here[0]!.parent, ops, { kind: "join", count: ids.length, what: listed(person, ids), place, card: ids[0]! });
            }
        }
    }

    web.onDispose(() => {
        closed = true;

        for (const stop of joining.values()) {
            stop();
        }

        joining.clear();
    });
    // Those who have cards on a grid hear the sessions made, once the app has its sessions.
    host.ready()
        .then(() => {
            for (const { id } of host.people()) {
                if (Object.values(spotsOf(id)).some((spots) => membersOf(spots).size > 0)) {
                    joinFor(id);
                }
            }
        })
        .catch((error: unknown) => host.notice("warning", `The Grid could not hear new sessions: ${String(error)}`));

    // ─── Pi's tools ───
    const personOf = (conversationId: unknown): string => {
        const person = host.requesterOf(conversationId);

        if (person === undefined) {
            throw new Error("Nobody asked for this work, so there is nobody whose grids to show.");
        }

        return person;
    };
    const gridArg = (value: string): string => {
        if (!PLACE.test(value)) {
            throw new Error("place is loose (the sessions in no board) or project:<KEY> (a board's).");
        }

        return value;
    };
    /** A grid as the server lays it out for Pi: every card's box (open sizes) and the lines between them. */
    const layout = (conversation: number, person: string, place: string) => {
        const entries = host.sessions.list(conversation, {});
        const routes = host.sessions.routes(conversation);

        return {
            entries,
            routes,
            here: spotsOf(person)[place] ?? {},
            ...layoutOf(entries, spotsOf(person)[place], { now: Date.now(), sends: host.sessions.relations(conversation).sends, routes: routes.lines, notes: notesOf(person).items, main: mainOf(person, place) }),
        };
    };
    /** A card as Pi is told it: a session's title, a session's subagents, a note. */
    const cardWords = (person: string, id: string): string =>
        id.startsWith("s") ? `"${clip(titleOf(person, Number(id.slice(1))), 40)}"` : id.startsWith("c") ? `the subagents of #${id.slice(1)}` : `note ${id}`;
    const listed = (person: string, ids: readonly string[]) => `${ids.slice(0, 3).map((id) => cardWords(person, id)).join(", ")}${ids.length > 3 ? ` and ${ids.length - 3} more` : ""}`;
    const overlapWords = (boxes: readonly Box[]) => {
        const pairs = overlapsOf(boxes);

        return pairs.length === 0 ? "Nothing lies over anything." : `Lying over each other: ${pairs.slice(0, 20).map(([a, b]) => `${a}/${b}`).join(", ")}.`;
    };

    // ─── What Pi changed, kept with what undoes it (PP-705) ───
    const piChangesOf = (person: string): PiChanges => (host.data.get(person, PI_CHANGES) as PiChanges | undefined) ?? { seq: 0, items: [] };
    /** Keep a change of Pi's with what undoes it, put it in the Activity, and tell the person's tabs (a toast with Undo). */
    const keepPiChange = (person: string, session: number, said: Omit<PiChange, "id" | "at" | "session">): PiChange => {
        const kept = piChangesOf(person);
        const item: PiChange = { id: `p${kept.seq + 1}`, at: Date.now(), session, ...said };
        const who = clip(titleOf(person, session), 40);

        host.data.set(person, PI_CHANGES, { seq: kept.seq + 1, items: [...kept.items, item].slice(-KEEP_PI_CHANGES) });
        did(person, { kind: `pi-${said.kind}`, text: said.what, ...(said.card === undefined ? {} : { card: said.card }), ...(said.place === undefined ? {} : { place: said.place }), by: `#${session}`, who, count: said.count });
        web.send("pi-change", { id: item.id, session, who, kind: said.kind, count: said.count, what: said.what, place: said.place ?? null }, { to: person });

        return item;
    };
    /** Pi's change to a grid's places: done, and kept with the changes that put every card it touched back. */
    const arrangeFor = (person: string, session: number, ops: Op[], said: Omit<PiChange, "id" | "at" | "session" | "undo">) => {
        const checked = checkOps(ops);
        const before = spotsOf(person);
        const after = change(person, checked);

        return { after, item: keepPiChange(person, session, { ...said, undo: { ops: inverseOps(before, checked) } }) };
    };
    /** Take back a change of Pi's, for `source` (the person who pressed Undo, or a session): what is gone since stays gone. */
    const undoChange = async (person: string, source: Source, item: PiChange): Promise<string> => {
        const said: string[] = [];

        if (item.undo.ops !== undefined && item.undo.ops.length > 0) {
            const ids = new Set(host.sessions.list({ person }, {}).map((entry) => entry.id));
            const notes = notesOf(person).items;
            const groups = groupsOf(person).items;
            const known = (id: string) => (id.startsWith("n") ? notes[id] !== undefined : id.startsWith("g") ? groups[id] !== undefined : ids.has(Number(id.slice(1))));

            change(person, item.undo.ops.map((op) => (op.put === undefined ? op : { ...op, put: op.put.filter((put) => known(put.id)) })));
            said.push("the cards are back where they stood");
        }

        if (item.undo.connect !== undefined) {
            const { a, b, replies } = item.undo.connect;

            await host.sessions.connect(source, a, b, replies);
            said.push(`the line between #${a} and #${b} is drawn again (what waited on it when it was cut stays taken back)`);
        }

        if (item.undo.hide !== undefined) {
            const { place, cards, hidden } = item.undo.hide;
            const on = spotsOf(person)[place] ?? {};

            hide(person, place, hidden ? cards.filter((card) => on[card] !== undefined) : cards, hidden);
            said.push(hidden ? "the cards are hidden again" : "the cards show again");
        }

        if (item.undo.cut !== undefined) {
            const line = host.sessions.routes(source).lines.find((each) => each.id === item.undo.cut);

            if (line === undefined) {
                said.push(`the line ${item.undo.cut} was cut already`);
            } else {
                await host.sessions.cut(source, line.id);
                said.push(`the line between #${line.a} and #${line.b} is cut`);
            }
        }

        const kept = piChangesOf(person);

        host.data.set(person, PI_CHANGES, { seq: kept.seq, items: kept.items.filter((each) => each.id !== item.id) });
        did(person, {
            kind: "pi-undo",
            text: item.what,
            ...(item.place === undefined ? {} : { place: item.place }),
            by: typeof source === "number" ? `#${source}` : person,
            who: clip(titleOf(person, item.session), 40),
            count: item.count,
        });
        web.send("pi-change", { undone: item.id, kind: "undo", by: typeof source === "number" ? source : null, who: clip(titleOf(person, item.session), 40), what: item.what, place: item.place ?? null }, { to: person });

        return said.join("; ");
    };

    // The person's Undo of a change of Pi's (its toast, or the Activity).
    web.route(
        "POST",
        "undo",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const item = piChangesOf(person).items.find((each) => each.id === request.body.id);

                if (item === undefined) {
                    throw web.error(404, "That change of Pi's was taken back already, or is too old to take back.");
                }

                return { done: await undoChange(person, { person }, item) };
            }),
        { access: "steer" },
    );

    // ─── Sectors, cells, guardrails, Freeze and Kill (PP-723, Kurowire's) ───
    /** A grid in words, as a refusal or a note says it. */
    const gridWords = (place: string) => (place === LOOSE ? "the grid of sessions in no board" : `the grid of board ${place.slice("project:".length)}`);
    /** The sessions on a grid, not archived: whom its Freeze, Kill and guardrails are for. */
    const onGridOf = (person: string, place: string, entries = host.sessions.list({ person }, {})): Entry[] => {
        const members = membersOf(spotsOf(person)[place] ?? {});

        return entries.filter((entry) => entry.kind === "session" && entry.state !== "archived" && members.has(entry.id));
    };
    // Kept after a worktree was made or sessions moved (PP-730's step check): only for one who may still steer here.
    const saveSectors = (person: string, sectors: Sectors) => {
        host.stepCheck({ person }, "steer");
        host.data.set(person, SECTORS, sectors);
        web.send("sectors", sectors.items, { to: person });
    };
    const saveGroups = (person: string, groups: Groups) => {
        host.data.set(person, CELLS, groups);
        web.send("cells", groups.items, { to: person });
    };
    /** A sector of grid `place`, by its id (`k<n>`) or its name. */
    const sectorAt = (person: string, place: string, value: unknown): [string, Sector] => {
        const found = Object.entries(sectorsOf(person).items).find(([id, sector]) => sector.place === place && (id === value || sector.name === value));

        if (found === undefined) {
            throw new Error(`There is no sector ${String(value)} on ${place}.`);
        }

        return found;
    };
    /** The sector a session is in, if any. */
    const sectorOfSession = (person: string, session: number): [string, Sector] | undefined =>
        Object.entries(sectorsOf(person).items).find(([, sector]) => sector.members.includes(session) && gridOf(spotsOf(person), session) === sector.place);
    /** The cell a session is in, if any. */
    const groupOfSession = (person: string, session: number): [string, Group] | undefined =>
        Object.entries(groupsOf(person).items).find(([id, group]) => group.members.includes(session) && spotsOf(person)[group.place]?.[id] !== undefined);
    /** Session cards (`s<id>`) on grid `place`, as ids; another card is refused, saying so. */
    const sessionsOn = (person: string, place: string, cards: unknown): number[] => {
        if (cards === undefined) {
            return [];
        }

        if (!Array.isArray(cards) || cards.length > 100) {
            throw new Error("Give cards: up to 100 sessions' cards (s<id>).");
        }

        const here = spotsOf(person)[place] ?? {};

        return [...new Set(cards.map(String))].map((card) => {
            if (!/^s[1-9][0-9]{0,11}$/.test(card) || here[card] === undefined) {
                throw new Error(`${card} is not a session's card on ${place}.`);
            }

            return Number(card.slice(1));
        });
    };
    /** Note sessions as a sector's (taken out of any other), with no change to their folders: a new session started there. */
    const joinSector = (person: string, id: string, sessions: readonly number[]) => {
        const sectors = sectorsOf(person);

        for (const [other, sector] of Object.entries(sectors.items)) {
            sector.members = other === id ? [...new Set([...sector.members, ...sessions])] : sector.members.filter((each) => !sessions.includes(each));
        }

        saveSectors(person, sectors);
    };
    /** A folder inside another (both places), or the same. */
    const within = (folder: string, root: string) => folder === root || folder.startsWith(`${root.replace(/\/+$/, "")}/`);
    /**
     * Move sessions into a sector (their folder becomes its folder, from their next step) or out of it (`out`: back to its
     * project's folder, when they work in the sector's). Answers what was done, in words.
     */
    const moveSector = async (person: string, id: string, sessions: readonly number[], out: boolean): Promise<string> => {
        const sector = sectorsOf(person).items[id]!;
        const moved: number[] = [];

        for (const session of sessions) {
            const folder = host.cwdOf(session);
            const to = out ? (within(folder, sector.folder) ? sector.root : undefined) : folder === sector.folder ? undefined : sector.folder;

            if (to !== undefined && to !== folder) {
                await host.sessions.update({ person }, session, { folder: to });
                moved.push(session);
            }
        }

        const sectors = sectorsOf(person);

        for (const [other, each] of Object.entries(sectors.items)) {
            each.members = out
                ? other === id
                    ? each.members.filter((member) => !sessions.includes(member))
                    : each.members
                : other === id
                  ? [...new Set([...each.members, ...sessions])]
                  : each.members.filter((member) => !sessions.includes(member));
        }

        saveSectors(person, sectors);
        did(person, { kind: out ? "sector-out" : "sector-in", text: `${sector.name}: ${sessions.map((each) => clip(titleOf(person, each), 40)).join(", ")}`, place: sector.place, by: person });

        return `${sessions.length === 1 ? "1 session" : `${sessions.length} sessions`} ${out ? "out of" : "into"} sector ${sector.name}${moved.length === 0 ? "" : `; ${moved.map((each) => `#${each}`).join(", ")} ${out ? `work in ${sector.root} again` : `work in ${sector.folder}`} from their next step`}.`;
    };
    /**
     * Make a sector of grid `place`: a worktree of the project on `sector/<name>` (the owner's), or the project's own
     * folder (`core`); `folder` the project's (else the first card's session's, or the grid's main card's). The cards
     * named move into it.
     */
    const makeSector = async (
        person: string,
        place: string,
        request: { name?: unknown; kind?: unknown; folder?: unknown; cards?: unknown; copy?: unknown; carry?: unknown },
    ): Promise<{ id: string; sector: Sector; said: string }> => {
        const name = typeof request.name === "string" ? request.name.trim().toLowerCase() : "";
        const kind = request.kind ?? "worktree";

        // PP-724: what git ignores that it gets (kept as the grid's, for the next), and the project's uncommitted changes.
        if (request.copy !== undefined && (!Array.isArray(request.copy) || request.copy.length > 20 || request.copy.some((each) => typeof each !== "string" || each.trim() === "" || each.length > 100 || each.includes("..")))) {
            throw new Error('copy is a list of up to 20 patterns of files git ignores (".env*", "config/local.json"), each without "..".');
        }

        if (request.carry !== undefined && typeof request.carry !== "boolean") {
            throw new Error("carry is true (the project's uncommitted changes come along) or false.");
        }

        const copy = request.copy === undefined ? copyOf(person, place) : (request.copy as string[]).map((each) => each.trim());

        if (!SECTOR_NAME.test(name)) {
            throw new Error("A sector's name is 1 to 30 small letters, digits and -, starting with a letter or digit: it names its branch, sector/<name>.");
        }

        if (kind !== "worktree" && kind !== "core") {
            throw new Error("kind is worktree (a git worktree of the project, on sector/<name>) or core (the project's own folder).");
        }

        if (Object.values(sectorsOf(person).items).some((sector) => sector.place === place && sector.name === name)) {
            throw new Error(`${place} has a sector ${name} already.`);
        }

        const sessions = sessionsOn(person, place, request.cards);
        const entries = onGridOf(person, place);
        const first = sessions[0] ?? entries.find((entry) => entry.board?.role === "lead")?.id ?? entries[0]?.id;
        const folder = typeof request.folder === "string" && request.folder.trim() !== "" ? request.folder.trim() : first === undefined ? undefined : host.cwdOf(first);

        if (folder === undefined) {
            throw new Error("Give folder: the project's folder (a sector works in a worktree of its repository, or in it).");
        }

        const made = kind === "worktree" ? await host.worktrees.make({ person }, folder, { branch: `sector/${name}`, name: `sector-${name}`, copy, carry: request.carry === true }) : undefined;

        if (request.copy !== undefined) {
            const all = settingsOf(person);
            const next = { ...all, [place]: { ...all[place], copy } };

            host.data.set(person, SETTINGS, next);
            web.send("settings", next, { to: person });
        }

        const sectors = sectorsOf(person);
        const id = `k${++sectors.seq}`;
        const sector: Sector =
            made === undefined
                ? { place, name, kind: "core", folder, root: folder, members: [], at: Date.now() }
                : { place, name, kind: "worktree", folder: made.folder, root: made.root, branch: made.branch, base: made.base, members: [], at: Date.now() };

        sectors.items[id] = sector;
        saveSectors(person, sectors);
        did(person, { kind: "sector", text: `${name}: ${made === undefined ? `the project's folder, ${folder}` : `${made.folder} on ${made.branch} (from ${made.base})`}`, place, by: person });

        const moved = sessions.length === 0 ? "" : ` ${await moveSector(person, id, sessions, false)}`;

        return {
            id,
            sector,
            said: `Made sector ${name} (${id}) on ${place}: ${made === undefined ? `the project's own folder, ${folder}` : `a worktree at ${made.folder} on branch ${made.branch}, from ${made.base}${broughtWords(made)}`}.${moved}`,
        };
    };
    /** What grid `place`'s new sectors get of what git ignores (PP-724). */
    const copyOf = (person: string, place: string): string[] => settingsOf(person)[place]?.copy ?? COPY;
    /** What came along into a new worktree, in words: the files copied, the changes carried, what could not be. */
    const broughtWords = (made: { copied: string[]; carried: boolean; problem: string }) =>
        `${made.copied.length === 0 ? "" : `, with ${made.copied.slice(0, 8).join(", ")}${made.copied.length > 8 ? ` and ${made.copied.length - 8} more` : ""} copied`}${made.carried ? ", and the project's uncommitted changes" : ""}${made.problem === "" ? "" : ` (${made.problem})`}`;
    /** How a worktree sector's branch stands (PP-724); `full` with what a merge would bring. Only the owner's. */
    const stateOfSector = async (person: string, id: string, full: boolean): Promise<GitState> => {
        const sector = sectorsOf(person).items[id]!;

        if (sector.kind !== "worktree") {
            throw new Error(`Sector ${sector.name} works in the project's own folder: it has no branch of its own to merge.`);
        }

        return await host.worktrees.state({ person }, sector.folder, { full });
    };
    /**
     * Merge a worktree sector's branch into the project's (PP-724, Kurowire's `mergeSector`): refused, changing nothing,
     * while either has uncommitted work or it would conflict, naming the files; `squash` as one commit. Then, unless
     * `close` is false, the sector is closed, and unless `archive` is false its sessions go to the archive (those at work
     * stopped first). Answers what was done, in words.
     */
    const mergeSector = async (person: string, id: string, request: { squash?: unknown; message?: unknown; close?: unknown; archive?: unknown }): Promise<{ said: string; closed: boolean }> => {
        const sector = sectorsOf(person).items[id]!;

        for (const key of ["squash", "close", "archive"] as const) {
            if (request[key] !== undefined && typeof request[key] !== "boolean") {
                throw new Error(`${key} is true or false.`);
            }
        }

        if (request.message !== undefined && (typeof request.message !== "string" || request.message.length > 500)) {
            throw new Error("message is the merge commit's message, up to 500 characters.");
        }

        if (sector.kind !== "worktree") {
            throw new Error(`Sector ${sector.name} works in the project's own folder: there is no branch of its own to merge.`);
        }

        const merged = await host.worktrees.merge({ person }, sector.folder, { squash: request.squash === true, ...(typeof request.message === "string" ? { message: request.message } : {}) });
        const what = `${merged.branch} into ${merged.into} as ${merged.commit}${request.squash === true ? " (one commit)" : ""}: ${merged.files === 1 ? "1 file" : `${merged.files} files`}, +${merged.added} −${merged.removed}`;

        did(person, { kind: "sector-merge", text: `${sector.name}: ${what}`, place: sector.place, by: person });

        if (request.close === false) {
            return { said: `Merged ${what}. Nothing was pushed. The sector stays.`, closed: false };
        }

        const members = [...sector.members];
        const closed = await closeSector(person, id);
        const archived: number[] = [];

        if (request.archive !== false) {
            const entries = host.sessions.list({ person }, { scope: members });

            for (const session of members) {
                const entry = entries.find((each) => each.id === session);

                if (entry === undefined || entry.state === "archived") {
                    continue;
                }

                if (entry.state === "working" || entry.state.startsWith("waiting")) {
                    await host.sessions.stop({ person }, session);
                }

                await host.sessions.update({ person }, session, { archived: true });
                archived.push(session);
            }
        }

        return { said: `Merged ${what}. Nothing was pushed. ${closed}${archived.length === 0 ? "" : ` Archived ${archived.map((each) => `#${each}`).join(", ")}.`}`, closed: true };
    };
    /** Close a sector: its worktree's folder goes (refused while it has uncommitted changes) and its branch stays; its sessions work in the project's folder again. */
    const closeSector = async (person: string, id: string): Promise<string> => {
        const sector = sectorsOf(person).items[id]!;
        const closed = sector.kind === "worktree" ? await host.worktrees.close({ person }, sector.folder) : undefined;
        const back: number[] = [];

        for (const session of sector.members) {
            if (sector.kind === "worktree" && within(host.cwdOf(session), sector.folder)) {
                await host.sessions.update({ person }, session, { folder: sector.root }).then(
                    () => back.push(session),
                    () => undefined,
                );
            }
        }

        const sectors = sectorsOf(person);

        delete sectors.items[id];
        saveSectors(person, sectors);
        did(person, { kind: "sector-close", text: `${sector.name}${closed === undefined ? "" : `: its branch ${closed.branch} stays`}`, place: sector.place, by: person });

        return `Closed sector ${sector.name}${closed === undefined ? "" : `: its worktree's folder is gone, its branch ${closed.branch} stays (with what was committed on it)`}${back.length === 0 ? "" : `; ${back.map((each) => `#${each}`).join(", ")} work in ${sector.root} again`}.`;
    };

    const goalOf = (value: unknown): string => {
        const goal = typeof value === "string" ? value.trim() : "";

        if (goal === "" || goal.length > GOAL_MOST) {
            throw new Error(`A cell's goal is 1 to ${GOAL_MOST} characters${goal.length > GOAL_MOST ? ` (this one has ${goal.length})` : ""}.`);
        }

        return goal;
    };
    /** A cell of grid `place`, by its card (`g<n>`). */
    const groupAt = (person: string, value: unknown): [string, Group] => {
        const id = String(value);
        const group = groupsOf(person).items[id];

        if (group === undefined) {
            throw new Error(`There is no cell ${id}.`);
        }

        return [id, group];
    };
    /** Make a cell of sessions on grid `place` with one goal, led by `lead` (else the first): its card stands where its lead's did. */
    const makeCell = (person: string, place: string, request: { goal?: unknown; cards?: unknown; lead?: unknown }): { id: string; said: string } => {
        const goal = goalOf(request.goal);
        const sessions = sessionsOn(person, place, request.cards);

        if (sessions.length < 2) {
            throw new Error("A cell is two sessions or more on the grid (cards s<id>).");
        }

        const lead = request.lead === undefined || request.lead === null || request.lead === "" ? sessions[0]! : Number(String(request.lead).replace(/^s/, ""));

        if (!sessions.includes(lead)) {
            throw new Error(`Its lead is one of its sessions (${sessions.map((each) => `s${each}`).join(", ")}).`);
        }

        const groups = groupsOf(person);

        for (const group of Object.values(groups.items)) {
            group.members = group.members.filter((each) => !sessions.includes(each));
        }

        const id = `g${++groups.seq}`;

        groups.items[id] = { place, goal, lead, members: sessions, at: Date.now() };
        saveGroups(person, groups);

        const at = spotsOf(person)[place]?.[`s${lead}`] ?? { x: 0, y: 0 };

        change(person, [{ place, put: [{ id, x: at.x, y: at.y }] }]);
        did(person, { kind: "cell", text: `${clip(goal, 100)} (${sessions.length} sessions, led by ${clip(titleOf(person, lead), 40)})`, card: id, place, by: person });

        return { id, said: `Made cell ${id} on ${place} for "${clip(goal, 80)}": ${sessions.map((each) => `#${each}`).join(", ")}, led by #${lead}. Its sessions start no sessions or subagents.` };
    };
    /** Change a cell's goal or lead, or who is in it; a cell left with nobody goes. */
    const editCell = (person: string, id: string, request: { goal?: unknown; lead?: unknown; add?: unknown; remove?: unknown }): string => {
        const groups = groupsOf(person);
        const group = groups.items[id]!;
        const adds = sessionsOn(person, group.place, request.add);
        const removes = request.remove === undefined ? [] : (Array.isArray(request.remove) ? request.remove : []).map((card) => Number(String(card).replace(/^s/, "")));

        if (request.goal !== undefined) {
            group.goal = goalOf(request.goal);
        }

        for (const other of Object.values(groups.items)) {
            if (other !== group) {
                other.members = other.members.filter((each) => !adds.includes(each));
            }
        }

        group.members = [...new Set([...group.members, ...adds])].filter((each) => !removes.includes(each));

        if (request.lead !== undefined) {
            const lead = Number(String(request.lead).replace(/^s/, ""));

            if (!group.members.includes(lead)) {
                throw new Error(`Its lead is one of its sessions (${group.members.map((each) => `s${each}`).join(", ")}).`);
            }

            group.lead = lead;
        }

        if (!group.members.includes(group.lead) && group.members[0] !== undefined) {
            group.lead = group.members[0];
        }

        if (group.members.length === 0) {
            delete groups.items[id];
            saveGroups(person, groups);
            change(person, [{ place: group.place, remove: [id] }]);

            return `Cell ${id} has nobody left: it is gone.`;
        }

        saveGroups(person, groups);
        did(person, { kind: "cell-edit", text: clip(group.goal, 100), card: id, place: group.place, by: person });

        return `Cell ${id}: "${clip(group.goal, 80)}", ${group.members.map((each) => `#${each}`).join(", ")}, led by #${group.lead}.`;
    };
    /** Break a cell up: its card goes, its sessions show as cards again. */
    const closeCell = (person: string, id: string): string => {
        const groups = groupsOf(person);
        const group = groups.items[id]!;

        delete groups.items[id];
        saveGroups(person, groups);
        change(person, [{ place: group.place, remove: [id] }]);
        did(person, { kind: "cell-close", text: clip(group.goal, 100), place: group.place, by: person });

        return `Broke up cell ${id}: its ${group.members.length} sessions are cards of their own again.`;
    };
    /** Tell everyone in a cell: one message to each of its sessions on the grid, once each (`key` and the session make each request's id). */
    const tellCell = async (person: string, source: Source, id: string, text: string, key: string): Promise<number[]> => {
        const group = groupsOf(person).items[id]!;
        const shown = new Set(onGridOf(person, group.place).map((entry) => entry.id));
        const told: number[] = [];

        for (const member of group.members.filter((each) => shown.has(each) && each !== (typeof source === "number" ? host.rootOf(source) : undefined))) {
            await host.sessions.send(source, member, text, false, `${key}:${member}`);
            told.push(member);
        }

        did(person, { kind: "cell-tell", text: `${id}: ${clip(text, 100)}`, card: id, place: group.place, by: typeof source === "number" ? `#${source}` : person });

        return told;
    };

    /** A grid's guardrails as asked (a person's sheet, Pi's grid_settings): checked, kept, told to the person's tabs. */
    const setGuard = (person: string, place: string, asked: Record<string, unknown>): Guard => {
        const all = settingsOf(person);
        const guard: Guard = { ...all[place]?.guard };

        for (const key of ["spawn", "merge", "push"] as const) {
            if (asked[key] !== undefined) {
                if (typeof asked[key] !== "boolean") {
                    throw new Error(`${key} is true or false.`);
                }

                guard[key] = asked[key];
            }
        }

        for (const key of ["most", "sends"] as const) {
            if (asked[key] !== undefined) {
                const value = asked[key];

                if (value !== null && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10_000)) {
                    throw new Error(`${key} is a whole number from 0 to 10000, or null for no limit.`);
                }

                guard[key] = value;
            }
        }

        const next = { ...all, [place]: { ...all[place], guard } };

        host.data.set(person, SETTINGS, next);
        web.send("settings", next, { to: person });
        did(person, { kind: "guard", text: guardWords(guard).join("; ") || "no guardrails", place, by: person });

        return guard;
    };
    /** What a grid's guardrails say, a phrase each, as a note and grid_view say them. */
    const guardWords = (guard: Guard): string[] => [
        ...(guard.spawn === false ? ["its sessions start no sessions or subagents (refused)"] : []),
        ...(guard.most === undefined || guard.most === null ? [] : [`at most ${guard.most} sessions on it: none start past that (refused)`]),
        ...(guard.merge === false ? ["its sessions do not merge (task_merge refused)"] : []),
        ...(guard.sends === undefined || guard.sends === null ? [] : [`each sends or starts at most ${guard.sends} times an hour (refused past it)`]),
        ...(guard.push === false ? ["do not push branches or open pull requests: leave that to your person (advice, not enforced)"] : []),
    ];

    /**
     * Freeze a grid (no new run starts in its sessions; what runs goes on to its end, and what would start one waits) or
     * unfreeze it (what waited goes). Answers the grid's settings and how many held messages went.
     */
    const freezeGrid = async (person: string, place: string, frozen: boolean): Promise<{ settings: GridSettings; released: number; count: number }> => {
        const all = settingsOf(person);
        const was = all[place]?.frozen;
        const ids = [...new Set([...onGridOf(person, place).map((entry) => entry.id), ...(frozen ? [] : (was?.ids ?? []))])];
        const known = new Set(host.sessions.list({ person }, { scope: ids }).map((entry) => entry.id));
        const { released } = await host.sessions.freeze({ person }, ids.filter((id) => known.has(id)), frozen);
        const { frozen: _was, ...rest } = all[place] ?? {};
        const next = { ...all, [place]: frozen ? { ...rest, frozen: { at: Date.now(), by: person, ids } } : rest };

        host.data.set(person, SETTINGS, next);
        web.send("settings", next, { to: person });
        did(person, { kind: frozen ? "freeze" : "unfreeze", text: `${ids.length} sessions${released > 0 ? `, ${released} held messages sent` : ""}`, place, by: person });

        return { settings: next, released, count: ids.length };
    };

    type KillItem = { kind: "run" | "task" | "answer" | "withdrawn" | "queued" | "held" | "process"; text: string; session?: number; key?: string; message?: number };
    /**
     * What a Kill of grid `place` stops, by name (Kurowire's kill switch): each session's run and its subagents, each task
     * run that ends without its answer (and who is told), each message on a line withdrawn or left without its answer, what
     * waits in a queue, and what its sessions' commands left running (stopped only with `processes`).
     */
    const killPlan = async (person: string, place: string, except?: number): Promise<KillItem[]> => {
        const entries = host.sessions.list({ person }, {});
        // Pi's own run, when Pi pressed it (grid_settings), goes on to say what it did.
        const grid = onGridOf(person, place, entries).filter((entry) => entry.id !== except);
        const ids = new Set(grid.map((entry) => entry.id));
        const title = (id: number) => `"${clip(entries.find((entry) => entry.id === id)?.title ?? `#${id}`, 50)}"`;
        const busy = (entry: Entry) => entry.state === "working" || entry.state === "limited" || (entry.subagents?.working ?? 0) + (entry.subagents?.waiting ?? 0) > 0;
        const runs = grid.filter(busy);
        const leads = new Map(entries.filter((entry) => entry.board?.role === "lead").map((entry) => [entry.board!.key, entry.id]));
        const items: KillItem[] = [];

        for (const entry of runs) {
            const agents = (entry.subagents?.working ?? 0) + (entry.subagents?.waiting ?? 0);

            items.push({ kind: "run", session: entry.id, text: `${title(entry.id)} stops in the middle of what it does${agents === 0 ? "" : `, with its ${agents === 1 ? "subagent" : `${agents} subagents`}`}.` });
        }

        for (const entry of runs) {
            const to = entry.ranBy ?? (entry.board?.role === "task" ? leads.get(entry.board.key) : undefined);

            if (to !== undefined && to !== entry.id) {
                items.push({ kind: "task", session: entry.id, text: `${title(entry.id)} ends without an answer, and ${title(to)} is told it stopped.` });
            }
        }

        for (const message of host.sessions.routes({ person }, 500).messages.filter((each) => ids.has(each.to) && ["waiting", "delivering", "delivered"].includes(each.state))) {
            items.push(
                message.state === "waiting"
                    ? { kind: "withdrawn", message: message.id, session: message.to, text: `"${clip(message.text, 60)}" (${title(message.from)} to ${title(message.to)}) is withdrawn, and ${title(message.from)} is told.` }
                    : { kind: "answer", message: message.id, session: message.to, text: `"${clip(message.text, 60)}" (${title(message.from)} to ${title(message.to)}) ends without an answer, and ${title(message.from)} is told.` },
            );
        }

        for (const [id, queued] of Object.entries(await host.sessions.queued({ person }, runs.map((entry) => entry.id)))) {
            items.push({ kind: "queued", session: Number(id), text: `${queued.count === 1 ? "1 message" : `${queued.count} messages`} waiting in ${title(Number(id))}'s queue ${queued.count === 1 ? "is" : "are"} withdrawn (${queued.texts.map((text) => `"${clip(text, 40)}"`).join(", ")}).` });
        }

        for (const held of host.sessions.frozen({ person }).held.filter((each) => ids.has(each.to))) {
            items.push({ kind: "held", session: held.to, text: `"${clip(held.text, 60)}" for ${title(held.to)} still waits for the grid to be unfrozen.` });
        }

        for (const process of (await host.processes.list({ person }, true)).processes.filter((each) => ids.has(each.session))) {
            items.push({
                kind: "process",
                session: process.session,
                key: process.key,
                text: `${clip(process.command, 60)}${process.ports.length === 0 ? "" : ` on ${process.ports.map((port) => `:${port}`).join(" ")}`}, left running by ${title(process.session)}${process.machine === undefined ? "" : ` on ${process.machine}`}.`,
            });
        }

        return items;
    };
    /** The Kill: the grid frozen first (nobody is told or set to work again until it is unfrozen), then every run stopped, every message on a line to it withdrawn, and with `processes` what its commands left running. */
    const kill = async (person: string, place: string, processes: boolean, except?: number): Promise<{ stopped: number; withdrawn: number; processes: number; plan: KillItem[] }> => {
        const plan = await killPlan(person, place, except);

        await freezeGrid(person, place, true);

        let stopped = 0;
        let withdrawn = 0;
        let ended = 0;

        for (const item of plan) {
            try {
                if (item.kind === "run") {
                    await host.sessions.stop({ person }, item.session!);
                    stopped += 1;
                } else if ((item.kind === "withdrawn" || item.kind === "answer") && item.message !== undefined) {
                    await host.sessions.withdraw({ person }, item.message);
                    withdrawn += 1;
                } else if (item.kind === "process" && processes && item.key !== undefined) {
                    ended += (await host.processes.stop({ person }, item.key)).stopped ? 1 : 0;
                }
            } catch (error) {
                host.notice("warning", `The Grid's Kill could not end all of it: ${error instanceof Error ? error.message : String(error)}`);
            }
        }

        did(person, { kind: "kill", text: `${stopped} runs stopped, ${withdrawn} messages withdrawn${processes ? `, ${ended} processes stopped` : ""}`, place, by: person });

        return { stopped, withdrawn, processes: ended, plan };
    };

    web.route(
        "POST",
        "sector",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const place = placeOf(request.body.place);
                const action = request.body.action ?? "make";

                if (action === "make") {
                    const made = await makeSector(person, place, request.body);

                    return { id: made.id, said: made.said };
                }

                const [id] = sectorAt(person, place, request.body.sector);

                if (action === "close") {
                    return { said: await closeSector(person, id) };
                }

                if (action === "move" || action === "out") {
                    return { said: await moveSector(person, id, sessionsOn(person, place, request.body.cards), action === "out") };
                }

                if (action === "merge") {
                    return await mergeSector(person, id, request.body);
                }

                throw new Error("action is make, move, out, merge or close.");
            }),
        { access: "steer" },
    );
    // How the worktree sectors of a grid stand (PP-724): each by its id, or one with what a merge would bring (`full`). A
    // sector whose git does not answer says why, the others stand. The owner's, as worktrees are.
    web.route(
        "GET",
        "sector-git",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const place = placeOf(request.query.get("place"));
                const one = request.query.get("sector");
                const ids = one === null ? Object.entries(sectorsOf(person).items).flatMap(([id, sector]) => (sector.place === place && sector.kind === "worktree" ? [id] : [])) : [sectorAt(person, place, one)[0]];
                const states: Record<string, GitState | { error: string }> = {};

                await Promise.all(
                    ids.map(async (id) => {
                        states[id] = await stateOfSector(person, id, one !== null && request.query.get("full") === "1").catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
                    }),
                );

                return { states };
            }),
        { access: "owner" },
    );
    web.route(
        "POST",
        "cell",
        (request) =>
            acting(async () => {
                const person = request.user.id;
                const action = request.body.action ?? "make";

                if (action === "make") {
                    return makeCell(person, placeOf(request.body.place), request.body);
                }

                const [id] = groupAt(person, request.body.id);

                if (action === "edit") {
                    return { said: editCell(person, id, request.body) };
                }

                if (action === "close") {
                    return { said: closeCell(person, id) };
                }

                if (action === "tell") {
                    const told = await tellCell(person, { person }, id, textOf(request.body.text, "what to tell everyone"), typeof request.body.key === "string" ? request.body.key : crypto.randomUUID());

                    return { told };
                }

                throw new Error("action is make, edit, tell or close.");
            }),
        { access: "steer" },
    );
    web.route("POST", "guard", (request) => failing(() => ({ guard: setGuard(request.user.id, placeOf(request.body.place), request.body) })), { access: "steer" });
    web.route(
        "POST",
        "freeze",
        (request) =>
            acting(async () => {
                if (typeof request.body.frozen !== "boolean") {
                    throw new Error("Give frozen: true (no new run starts on the grid) or false.");
                }

                return await freezeGrid(request.user.id, placeOf(request.body.place), request.body.frozen);
            }),
        { access: "steer" },
    );
    web.route("GET", "kill", (request) => acting(async () => ({ items: await killPlan(request.user.id, placeOf(request.query.get("place"))) })), { access: "steer" });
    web.route("POST", "kill", (request) => acting(async () => await kill(request.user.id, placeOf(request.body.place), request.body.processes === true)), { access: "steer" });

    /**
     * Guardrails, cells and Freeze, enforced (PP-723): before a tool of a session on one of its person's grids runs, a
     * start (a session or a subagent) is refused while the grid is frozen, inside a cell, when its guardrails say none, or
     * once it has as many sessions as they allow; task_merge when they say no merging; a message or a start past their
     * hourly count. Only these tools are looked at; for any other this returns at once.
     */
    const refusalOf = (name: string, args: Record<string, unknown>, conversationId: number): string | undefined => {
        const starts = STARTS.has(name) || (name === "subagent" && args.action === "spawn");

        if (!starts && name !== "task_merge" && name !== "session_send") {
            return undefined;
        }

        const person = host.requesterOf(conversationId);

        if (person === undefined) {
            return undefined;
        }

        const root = host.rootOf(conversationId);
        const all = spotsOf(person);
        const place = gridOf(all, root);

        if (place === undefined) {
            return undefined;
        }

        const settings = settingsOf(person)[place] ?? {};
        const guard = settings.guard ?? {};
        const words = gridWords(place);

        if (starts) {
            if (settings.frozen !== undefined) {
                return `Your person froze ${words}: no session or subagent starts on it until they unfreeze it.`;
            }

            const cell = groupOfSession(person, root);

            if (cell !== undefined) {
                return `This session is in a cell on ${words} ("${clip(cell[1].goal, 60)}", led by #${cell[1].lead}): a cell's sessions start no sessions or subagents. Ask your person instead.`;
            }

            if (guard.spawn === false) {
                return `Your person's guardrails on ${words} say its sessions start no sessions or subagents (Grid › Guardrails): ask them instead.`;
            }

            const count = name === "subagent" || guard.most === undefined || guard.most === null ? 0 : onGridOf(person, place).length;

            if (name !== "subagent" && guard.most !== undefined && guard.most !== null && count >= guard.most) {
                return `${words.charAt(0).toUpperCase()}${words.slice(1)} has ${count} sessions, the most its guardrails allow (Grid › Guardrails): ask your person before another.`;
            }
        }

        if (name === "task_merge" && guard.merge === false) {
            return `Your person's guardrails on ${words} say its sessions do not merge (Grid › Guardrails): leave the merge to them.`;
        }

        if ((name === "session_send" || name === "session_start") && guard.sends !== undefined && guard.sends !== null && host.sessions.used(root) >= guard.sends) {
            return `This session sent or started ${host.sessions.used(root)} times in the last hour, the most ${words}'s guardrails allow (Grid › Guardrails): ask your person before more.`;
        }

        return undefined;
    };
    const guards = hook(ToolTask, {
        beforeTool: (call, api) => {
            const refusal = refusalOf(call.name, call.arguments as Record<string, unknown>, Number(api.conversationId));

            return refusal === undefined ? undefined : { block: refusal };
        },
    });

    // Sessions on a grid are told, once and again as it changes, what holds for them there: its sector, its cell, its
    // guardrails (each said to be refused, or advice only), and that it is frozen.
    const toldGrid = new Map<number, string>();
    const stopGridNote = host.annotateTurns("grid-guardrails", (turn) => {
        const person = turn.by;
        const session = host.rootOf(turn.conversationId);
        const all = spotsOf(person);
        const place = gridOf(all, session);

        if (place === undefined) {
            toldGrid.delete(session);

            return undefined;
        }

        const settings = settingsOf(person)[place] ?? {};
        const sector = sectorOfSession(person, session)?.[1];
        const cell = groupOfSession(person, session)?.[1];
        const parts = [
            ...(sector === undefined
                ? []
                : [sector.kind === "worktree" ? `you work in its sector ${sector.name}, a git worktree at ${sector.folder} on branch ${sector.branch} (from ${sector.base})` : `you work in its sector ${sector.name}, the project's own folder ${sector.folder}`]),
            ...(cell === undefined ? [] : [`you are in its cell "${cell.goal}" with #${cell.members.filter((each) => each !== session).join(", #")}, led by #${cell.lead}${cell.lead === session ? " (you)" : ""}: a cell's sessions start no sessions or subagents`]),
            ...(settings.frozen === undefined ? [] : ["it is frozen: nothing you send goes until your person unfreezes it, and nothing starts"]),
            ...guardWords(settings.guard ?? {}),
        ];
        const key = parts.join("\n");

        if (parts.length === 0 || toldGrid.get(session) === key) {
            if (parts.length === 0) {
                toldGrid.delete(session);
            }

            return undefined;
        }

        toldGrid.set(session, key);

        return `This session is on your person's Grid (${gridWords(place)}): ${parts.join("; ")}.`;
    });

    web.onDispose(stopGridNote);

    /** A grid's sectors, cells, guardrails and freeze, a line each, as grid_view says them. */
    const gridState = (person: string, place: string): string[] => {
        const settings = settingsOf(person)[place] ?? {};
        const sectors = Object.entries(sectorsOf(person).items).filter(([, sector]) => sector.place === place);
        const groups = Object.entries(groupsOf(person).items).filter(([id, group]) => group.place === place && spotsOf(person)[place]?.[id] !== undefined);
        const guard = guardWords(settings.guard ?? {});

        return [
            ...(sectors.length === 0
                ? []
                : [
                      `Sectors: ${sectors
                          .map(([id, sector]) => `${id} ${sector.name} (${sector.kind === "worktree" ? `worktree ${sector.folder} on ${sector.branch}` : `core: ${sector.folder}`}; ${sector.members.length === 0 ? "no sessions" : sector.members.map((each) => `s${each}`).join(", ")})`)
                          .join("; ")}.`,
                  ]),
            ...(groups.length === 0 ? [] : [`Cells: ${groups.map(([id, group]) => `${id} "${clip(group.goal, 80)}" led by s${group.lead}: ${group.members.map((each) => `s${each}`).join(", ")}`).join("; ")}.`]),
            ...(guard.length === 0 ? [] : [`Guardrails: ${guard.join("; ")}.`]),
            ...(settings.frozen === undefined ? [] : [`Frozen since ${new Date(settings.frozen.at).toISOString()}: no new run starts in its sessions until your person unfreezes it.`]),
        ];
    };

    const view = defineTool({
        name: "grid_view",
        description:
            "Your person's Grid: the sessions they put on it as cards, with subagents; one grid per board (project:<KEY>) and one more (loose). Without place, the grids; with place, its cards (s<id>, c<id> a session's subagents, n<n> notes: state, place), lines, what lies over what, and Pi's changes there.",
        parameters: obj({ place: opt(str({ description: "loose, or project:<KEY>" })) }, { open: true }),
        replay: "safe",
        execute: async (args, api) => {
            const person = personOf(api.conversationId);
            const entries = host.sessions.list(api.conversationId as number, {});
            const all = spotsOf(person);
            const places = placesOf(entries, all);

            if (args.place === undefined) {
                return reply(`Grids: ${places.map((place) => `${place.id} (${place.title ?? "No board"}, ${place.count} on it)`).join(", ")}. Give place for one's cards.`);
            }

            if (!PLACE.test(args.place)) {
                throw new Error("place is loose (the sessions in no board) or project:<KEY> (a board's).");
            }

            const spots = all[args.place] ?? {};
            const cards = cardsOf(entries, membersOf(spots));
            // Each session's subagents are one card, its cell (PP-712); the subagents are its rows.
            const cells = cellsOf(entries, membersOf(spots), { now: Date.now() });
            const routes = host.sessions.routes(api.conversationId as number);
            const noteIds = Object.keys(spots).filter((id) => id.startsWith("n") && notesOf(person).items[id] !== undefined);
            const lines = linesOf(cards, host.sessions.relations(api.conversationId as number).sends, Date.now(), routes.lines, noteIds.map((id) => ({ id, links: notesOf(person).items[id]!.links })), cells);
            const { boxes, hub } = layout(api.conversationId as number, person, args.place);
            const why = hubOf(cards, mainOf(person, args.place))?.why;
            const at = (id: string) => (spots[id] === undefined ? "not placed yet" : `x ${spots[id]!.x} y ${spots[id]!.y}`);
            const onIt = new Set(cards.map((card) => card.entry.id));
            const cuts = routes.cuts.filter((cut) => cut.session === undefined && (onIt.has(cut.a) || onIt.has(cut.b)));
            const mine = piChangesOf(person).items.filter((item) => item.place === args.place || item.place === undefined).toReversed().slice(0, 5);
            const hidden = hiddenOn(hiddenOf(person), all, args.place);
            const row = (id: string, entry: Entry, what: string) =>
                `${id} ${what} "${entry.title.slice(0, 60)}" · ${entry.state} (Kuro ${moodOf(entry)})${entry.processes === undefined ? "" : ` · ${entry.processes.count} left running${entry.processes.ports.length === 0 ? "" : ` on ${entry.processes.ports.map((port) => `:${port}`).join(" ")}`}`}`;
            const rows = [
                ...cards.map((card) => `${row(card.id, card.entry, `#${card.entry.id}`)} · ${at(card.id)}${card.id === hub ? " · the main card" : ""}${hidden.has(card.id) ? " · hidden from your person" : ""}`),
                ...cells.flatMap((cell) => [
                    `${cell.id} the cell of #${cell.lead}'s ${cell.members.length} subagents · ${at(cell.id)}`,
                    ...cell.members.map((member) => `  ${row(`a${member.id}`, member, `subagent of #${cell.lead}`)}`),
                ]),
                ...noteIds.map((id) => `${id} a note · ${at(id)}`),
            ];
            const lineWords = (line: (typeof lines)[number]) =>
                line.kind === "route"
                    ? `line ${line.line}: carries their messages${line.replies ? ", answers come back" : ""}`
                    : line.kind === "run"
                      ? "run: its task was run from there, which hears its reports"
                      : line.kind;

            return reply(
                [
                    `Grid ${args.place}${args.place === LOOSE ? " (sessions in no board)" : ""}: ${cards.length} cards${hidden.size === 0 ? "" : `, ${hidden.size} hidden`}; places in grid units, a card is ${CARD.w}×${CARD.h} (${SMALL.w}×${SMALL.h} collapsed; a cell ${CELL_W} wide)${hub === null ? "" : `, the main card ${hub} ${CARD.w * 1.5}×${CARD.h * 1.5} (${why === "mark" ? "your person made it main" : why === "lead" ? "its board's main session" : "most cards hang from it"})`}.${joinsOn(person, args.place) ? "" : " Sessions made from its cards do not join it by themselves."}${settingsOf(person)[args.place]?.dim === false ? " Finished cards do not step back for your person." : ""}`,
                    ...(rows.length === 0 ? ["No cards: nothing is on it until it is put there (grid_place)."] : rows),
                    lines.length === 0 ? "No lines." : `Lines: ${lines.map((line) => `${line.from} → ${line.to} (${lineWords(line)})`).join("; ")}.`,
                    ...(cuts.length === 0 ? [] : [`Cut by your person (only they draw these again): ${cuts.map((cut) => `#${cut.a} — #${cut.b}`).join(", ")}.`]),
                    overlapWords(boxes),
                    ...(mine.length === 0 ? [] : [`Pi's changes here, newest first (grid_undo takes one back): ${mine.map((item) => `${item.id} ${item.kind} ${item.what}`).join("; ")}.`]),
                    ...gridState(person, args.place),
                ].join("\n"),
            );
        },
    });
    /** Where Pi says a card goes: x and y, or beside another card. */
    const spotParams = {
        x: opt(num()),
        y: opt(num()),
        beside: opt(str({ description: "a card on this grid: right of it unless side says" })),
        side: opt(str({ description: "right, left, below or above" })),
        gap: opt(num({ description: "room between them (default 100 across, 60 down)" })),
    };
    type SpotArgs = { x?: number; y?: number; beside?: string; side?: string; gap?: number };
    /** Where a card of `size` goes as Pi said it (`kept`: where it stands, else a free spot), clear of `taken`. */
    const spotFor = (place: string, at: SpotArgs, size: { w: number; h: number }, boxOf: (id: string) => Box | undefined, taken: readonly Box[], kept: Spot | undefined): Spot => {
        if ((at.x === undefined) !== (at.y === undefined)) {
            throw new Error("Give x and y both, or beside a card.");
        }

        if (at.x !== undefined && at.y !== undefined) {
            return { x: at.x, y: at.y };
        }

        if (at.beside !== undefined) {
            const target = boxOf(at.beside);

            if (target === undefined) {
                throw new Error(`${at.beside} is not on ${place}: put it there first, or give x and y.`);
            }

            return besideOf(target, size, at.side ?? "right", at.gap, taken);
        }

        return kept ?? spotFree(taken, size);
    };

    const place = defineTool({
        name: "grid_place",
        description:
            "Put or move cards on one of your person's grids: at x, y (grid units, top left), beside another card, or where free; family also puts a session's family (forks, sessions it started or was started by, its board's task sessions) and its subagents' cell by it, so their lines show. remove takes cards off (the session stays). A session is on one grid at most: putting it here takes it off another. Your person sees the cards move, with Undo.",
        parameters: obj(
            {
                place: str({ description: "loose, or project:<KEY>" }),
                cards: opt(arr(obj({ card: str({ description: "s<session id>, c<session id> (its subagents' cell) or n<n> (a note)" }), ...spotParams, family: opt(bool()) }))),
                remove: opt(arr(str({ description: "s<session id>" }))),
            },
            { open: true },
        ),
        replay: "safe",
        execute: async (args, api) => {
            const person = personOf(api.conversationId);
            const session = Number(api.conversationId);
            const where = gridArg(args.place);
            const remove = args.remove ?? [];

            if ((args.cards ?? []).length === 0 && remove.length === 0) {
                throw new Error("Give cards to put, or remove to take off.");
            }

            const { entries, boxes, sizeOf, here } = layout(session, person, where);
            const moving = new Set([...(args.cards ?? []).map((card) => card.card), ...remove]);
            const taken: Box[] = boxes.filter((box) => !moving.has(box.id));
            const placed = new Map<string, Box>();
            const boxOf = (id: string) => placed.get(id) ?? boxes.find((box) => box.id === id);
            const put: ({ id: string } & Spot)[] = [];
            const brought: string[] = [];
            const elsewhere: string[] = [];
            const add = (id: string, spot: Spot) => {
                const box = { id, x: Math.round(spot.x), y: Math.round(spot.y), ...sizeOf(id) };

                put.push({ id, x: box.x, y: box.y });
                placed.set(id, box);
                taken.push(box);

                return box;
            };

            for (const card of args.cards ?? []) {
                const standing = boxes.find((each) => each.id === card.card);
                const box = add(card.card, spotFor(where, card, sizeOf(card.card), boxOf, taken, here[card.card] ?? (standing === undefined ? undefined : { x: standing.x, y: standing.y })));

                if (card.family !== true) {
                    continue;
                }

                if (!card.card.startsWith("s")) {
                    throw new Error("family is for a session's card (s<id>).");
                }

                const family = familyToBring(entries, spotsOf(person), where, Number(card.card.slice(1)), Date.now());
                const bring = family.bring.filter((id) => !placed.has(id)).slice(0, 40);

                for (const spot of spotsBy(box, bring, sizeOf, taken)) {
                    put.push(spot);
                    placed.set(spot.id, { ...spot, ...sizeOf(spot.id) });
                    brought.push(spot.id);
                }

                elsewhere.push(...family.elsewhere.filter((each) => !placed.has(each.id)).map((each) => `${each.id} (on ${each.on})`));
            }

            const ops: Op[] = [{ place: where, ...(put.length === 0 ? {} : { put }), ...(remove.length === 0 ? {} : { remove }) }];
            const { after, item } = arrangeFor(person, session, ops, {
                kind: put.length === 0 ? "remove" : "place",
                count: put.length + remove.length,
                what: listed(person, [...put.map((each) => each.id), ...remove]),
                place: where,
                ...(put[0] === undefined ? {} : { card: put[0].id }),
            });
            const now = layout(session, person, where);

            return reply(
                [
                    put.length === 0 ? "" : `Put on ${where}: ${put.map((each) => `${each.id} at x ${each.x} y ${each.y}`).join(", ")}.`,
                    brought.length === 0 ? "" : `Its family, put by it: ${brought.join(", ")}.`,
                    elsewhere.length === 0 ? "" : `Of its family on another grid, left there (put them here by name to move them): ${elsewhere.join(", ")}.`,
                    remove.length === 0 ? "" : `Took ${remove.join(", ")} off ${where}.`,
                    `It has ${membersOf(after[where] ?? {}).size} sessions on it. ${overlapWords(now.boxes)} Your person can undo it (change ${item.id}).`,
                ]
                    .filter(Boolean)
                    .join(" "),
            );
        },
    });
    const arrange = defineTool({
        name: "grid_arrange",
        description:
            "Arrange a grid's cards: tidy lays the whole grid out anew (what lines join in columns, the rest in rows below, nothing over anything); row, column or block lines up the cards you name in that order (a group), from x, y, beside a card, or where the first stands. Your person sees them move, with Undo.",
        parameters: obj(
            {
                place: str({ description: "loose, or project:<KEY>" }),
                as: str({ description: "tidy, row, column or block" }),
                cards: opt(arr(str({ description: "s<id>, c<id> or n<n>, in order" }))),
                ...spotParams,
            },
            { open: true },
        ),
        replay: "safe",
        execute: async (args, api) => {
            const person = personOf(api.conversationId);
            const session = Number(api.conversationId);
            const where = gridArg(args.place);
            if (!["tidy", ...SHAPES].includes(args.as)) {
                throw new Error(`as is tidy, ${SHAPES.join(", ")}.`);
            }

            const { boxes, lines, sizeOf, here, hub, cards } = layout(session, person, where);
            let put: ({ id: string } & Spot)[];

            if (args.as === "tidy") {
                if (args.cards !== undefined) {
                    throw new Error("tidy lays out the whole grid: give cards with row, column or block.");
                }

                if (boxes.length < 2) {
                    throw new Error(`${where} has ${boxes.length} card: nothing to tidy.`);
                }

                // Each sector on its own (PP-737), by the lines that stay, from a board's lead.
                put = [...tidiedBy(boxes, lines, { hub, roots: rootsOf(cards), sectorOf: sectorOfCards(sectorsOf(person).items, where) })].map(([id, spot]) => ({ id, ...spot }));
            } else {
                const ids = [...new Set(args.cards ?? [])];

                if (ids.length < 2) {
                    throw new Error(`Give two cards or more to line up as a ${args.as}.`);
                }

                const sizes = ids.map((id) => ({ id, ...sizeOf(id) }));
                const relative = linedUp(sizes, args.as, args.gap);
                const extent = {
                    w: Math.max(...sizes.map((size) => relative.get(size.id)!.x + size.w)),
                    h: Math.max(...sizes.map((size) => relative.get(size.id)!.y + size.h)),
                };
                const taken = boxes.filter((box) => !ids.includes(box.id));
                const first = boxes.find((box) => box.id === ids[0]);
                const origin = spotFor(where, args, extent, (id) => boxes.find((box) => box.id === id), taken, first === undefined ? undefined : { x: first.x, y: first.y });

                put = ids.map((id) => ({ id, x: origin.x + relative.get(id)!.x, y: origin.y + relative.get(id)!.y }));
            }

            const moved = put.filter((each) => here[each.id]?.x !== each.x || here[each.id]?.y !== each.y);

            if (moved.length === 0) {
                return reply(`Every card already stands so on ${where}: nothing moved.`);
            }

            // The step check (PP-730), with nothing awaited before the cards move: the person Pi works for still steers.
            host.stepCheck(session, "steer");
            const { item } = arrangeFor(person, session, [{ place: where, put: moved }], {
                kind: args.as === "tidy" ? "tidy" : "line-up",
                count: moved.length,
                what: listed(person, moved.map((each) => each.id)),
                place: where,
                card: moved[0]!.id,
            });
            const now = layout(session, person, where);

            return reply(
                `${args.as === "tidy" ? "Tidied" : `Lined up as a ${args.as}`} on ${where}: ${moved.map((each) => `${each.id} at x ${each.x} y ${each.y}`).join(", ")}. ${overlapWords(now.boxes)} Your person can undo it (change ${item.id}).`,
            );
        },
    });
    const line = defineTool({
        name: "grid_line",
        description:
            "Draw a line between two sessions, or cut one (cut). A line carries their messages to each other (session_send goes along it; with replies, each answer comes back to the sender). It shows when both are on one grid. A line your person cut, only they draw again. Undo takes it back.",
        parameters: obj(
            {
                a: num({ description: "a session's id" }),
                b: num({ description: "the other session's id" }),
                cut: opt(bool()),
                replies: opt(bool({ description: "answers come back along it (default false)" })),
            },
            { open: true },
        ),
        replay: "unsafe",
        execute: async (args, api) => {
            const person = personOf(api.conversationId);
            const session = Number(api.conversationId);
            const [a, b] = [Math.trunc(args.a), Math.trunc(args.b)];
            const routes = host.sessions.routes(session);
            const known = routes.lines.find((each) => (each.a === a && each.b === b) || (each.a === b && each.b === a));
            const what = `${clip(titleOf(person, a), 40)} — ${clip(titleOf(person, b), 40)}`;
            const all = spotsOf(person);
            const [onA, onB] = [gridOf(all, a), gridOf(all, b)];
            const shows = onA !== undefined && onA === onB ? `Both are on ${onA}: the line shows there.` : "They are not both on one grid: it shows once they are (grid_place).";

            if (args.cut === true) {
                if (known === undefined) {
                    throw new Error(`There is no line between #${a} and #${b}.`);
                }

                const { withdrawn } = await host.sessions.cut(session, known.id);
                const item = keepPiChange(person, session, { kind: "cut", count: 1, what, card: `s${a}`, ...(onA === undefined ? {} : { place: onA }), undo: { connect: { a: known.a, b: known.b, replies: known.replies } } });

                return reply(`Cut the line ${known.id} between #${a} and #${b}${withdrawn > 0 ? `; ${withdrawn} message${withdrawn === 1 ? "" : "s"} on it taken back, their senders told` : ""}. Your person can undo it (change ${item.id}).`);
            }

            const drawn = await host.sessions.connect(session, a, b, args.replies === true);
            const item = keepPiChange(person, session, {
                kind: "connect",
                count: 1,
                what,
                card: `s${a}`,
                ...(onA === undefined ? {} : { place: onA }),
                undo: known === undefined ? { cut: drawn.id } : { connect: { a: known.a, b: known.b, replies: known.replies } },
            });

            return reply(
                `${known === undefined ? "Drew" : "Changed"} the line ${drawn.id} between #${a} and #${b}${drawn.replies ? ": answers come back along it" : ": no answers come back along it"}. ${shows} Your person can undo it (change ${item.id}).`,
            );
        },
    });
    const undo = defineTool({
        name: "grid_undo",
        description: "Take back a change Pi made on your person's grids: this session's newest, or one by its id (p<n>, from grid_view or the tool's answer).",
        parameters: obj({ change: opt(str({ description: "p<n>" })) }, { open: true }),
        replay: "unsafe",
        execute: async (args, api) => {
            const person = personOf(api.conversationId);
            const session = Number(api.conversationId);
            const items = piChangesOf(person).items;
            const item = args.change === undefined ? items.filter((each) => each.session === session).at(-1) : items.find((each) => each.id === args.change);

            if (item === undefined) {
                throw new Error(args.change === undefined ? "This session changed nothing on the grids that is left to take back." : `There is no change ${args.change} left to take back (taken back already, or one of the oldest).`);
            }

            return reply(`Took back ${item.id} (${item.kind} ${item.what}): ${await undoChange(person, session, item)}.`);
        },
    });

    const hideTool = defineTool({
        name: "grid_hide",
        description:
            "Hide session cards on one of your person's grids (they keep their places, their lines hide with them) or show them again; join turns on or off sessions made from its cards (forks, sessions they start, task sessions) joining that grid by themselves. Your person sees it, with Undo.",
        parameters: obj(
            {
                place: str({ description: "loose, or project:<KEY>" }),
                hide: opt(arr(str({ description: "s<session id>" }))),
                show: opt(arr(str({ description: "s<session id>" }))),
                join: opt(bool()),
                finished: opt(bool()),
                main: opt(str()),
                dim: opt(bool()),
            },
            { open: true },
        ),
        replay: "safe",
        execute: async (args, api) => {
            const person = personOf(api.conversationId);
            const session = Number(api.conversationId);
            const where = gridArg(args.place);
            const said: string[] = [];

            if ((args.hide ?? []).length === 0 && (args.show ?? []).length === 0 && args.join === undefined && args.finished !== true && args.main === undefined && args.dim === undefined) {
                throw new Error("Give cards to hide or show, finished: true (hide the finished sessions' cards), main (a card to make the main one), dim, or join.");
            }

            // PP-719: how the grid looks to the person, as its More menu and a card's Make main set it.
            if (args.main !== undefined && args.main !== "" && (!/^s[1-9][0-9]{0,11}$/.test(args.main) || spotsOf(person)[where]?.[args.main] === undefined)) {
                throw new Error(`main is a session's card on ${where} (s<id>), or "" to let the grid choose its main card again.`);
            }

            if (args.main !== undefined || args.dim !== undefined) {
                setLook(person, where, { ...(args.main === undefined ? {} : { main: args.main === "" ? null : args.main }), ...(args.dim === undefined ? {} : { dim: args.dim }) });

                if (args.main !== undefined) {
                    said.push(args.main === "" ? `${where} chooses its main card again.` : `${args.main} is the main card of ${where}: larger, and a tidy puts it in the middle.`);
                }

                if (args.dim !== undefined) {
                    said.push(args.dim ? `Finished cards step back on ${where}.` : `Finished cards no longer step back on ${where}.`);
                }
            }

            // PP-719: finished hides the cards of the sessions done for now (settled, asleep), but the grid's main card.
            const laid = args.finished === true ? layout(session, person, where) : undefined;
            const done = laid === undefined ? [] : finishedOf(laid.cards, linkedAtWork(laid.entries), laid.hub);
            const shown = done.filter((card) => !hiddenOn(hiddenOf(person), spotsOf(person), where).has(card));

            if (args.finished === true && shown.length === 0 && (args.hide ?? []).length === 0) {
                said.push(`No finished session's card shows on ${where}: none to hide.`);
            }

            for (const [cards, hidden] of [[[...new Set([...(args.hide ?? []), ...shown])], true], [args.show ?? [], false]] as const) {
                if (cards.length === 0) {
                    continue;
                }

                const changed = hide(person, where, cards, hidden);

                if (changed.length === 0) {
                    said.push(`${cards.join(", ")} ${hidden ? "were hidden" : "showed"} already.`);
                    continue;
                }

                const item = keepPiChange(person, session, {
                    kind: hidden ? "hide" : "show",
                    count: changed.length,
                    what: listed(person, changed),
                    place: where,
                    card: changed[0]!,
                    undo: { hide: { place: where, cards: changed, hidden: !hidden } },
                });

                said.push(`${hidden ? "Hid" : "Showed"} ${changed.join(", ")} on ${where}; your person can undo it (change ${item.id}).`);
            }

            if (args.join !== undefined) {
                setJoin(person, where, args.join);
                said.push(args.join ? `Sessions made from a card on ${where} join it by themselves.` : `Sessions made from a card on ${where} no longer join it by themselves.`);
            }

            return reply(said.join(" "));
        },
    });

    // ─── PP-723: sectors, cells, guardrails, Freeze and Kill, for Pi ───
    const sectorTool = defineTool({
        name: "grid_sector",
        description:
            "A grid's sectors: make one with its cards (a git worktree of the project on sector/<name>, or core: the project's folder), move session cards in or out (their folder follows from their next step), merge a worktree sector's branch into the project's (asks on a card; refused while either side has uncommitted work or it would conflict), or close one (its branch stays).",
        parameters: obj(
            {
                place: str({ description: "loose, or project:<KEY>" }),
                action: str({ description: "make, move, out, merge or close" }),
                sector: str({ description: "its name" }),
                kind: opt(str({ description: "worktree (default) or core" })),
                folder: opt(str({ description: "the project's folder" })),
                cards: opt(arr(str({ description: "s<session id>" }))),
                copy: opt(arr(str(), { description: "make: git-ignored files it gets (default .env*)" })),
                carry: opt(bool({ description: "make: the project's uncommitted changes come along" })),
                squash: opt(bool({ description: "merge: as one commit" })),
                message: opt(str({ description: "merge: its commit message" })),
                close: opt(bool({ description: "merge: close the sector after (default true), archiving its sessions" })),
                reason: opt(str()),
            },
            { open: true },
        ),
        replay: "unsafe",
        execute: async (args, api, context) => {
            const person = personOf(api.conversationId);
            const where = gridArg(args.place);

            // The step check (PP-730): the person Pi works for still steers here, as the call starts what it writes.
            host.stepCheck(Number(api.conversationId), "steer");

            if (args.action === "make") {
                return reply((await makeSector(person, where, { name: args.sector, kind: args.kind, folder: args.folder, cards: args.cards, copy: args.copy, carry: args.carry })).said);
            }

            const [id, sector] = sectorAt(person, where, args.sector);

            if (args.action === "close") {
                return reply(await closeSector(person, id));
            }

            if (args.action === "move" || args.action === "out") {
                return reply(await moveSector(person, id, sessionsOn(person, where, args.cards ?? []), args.action === "out"));
            }

            if (args.action === "merge") {
                // Merging is the person's (PP-724): their guardrails may refuse it, else they say yes on a card.
                if (settingsOf(person)[where]?.guard?.merge === false) {
                    throw new Error(`Your person's guardrails on ${gridWords(where)} say its sessions do not merge (Grid › Guardrails): leave the merge to them.`);
                }

                const state = await stateOfSector(person, id, true);
                const close = args.close !== false;
                const answer = await host.approvals.request(
                    {
                        id: `grid-merge-${String(api.conversationId)}-${api.callId}`,
                        conversationId: api.conversationId,
                        taskId: api.taskId,
                        callId: api.callId,
                        tool: "grid_sector",
                        subject: `Merge ${state.branch} into ${state.base}${args.squash === true ? " as one commit" : ""}: ${state.ahead === 1 ? "1 commit" : `${state.ahead} commits`}, ${(state.changed ?? []).length} files, +${state.added} −${state.removed}${close ? `; then close sector ${sector.name} and archive its ${sector.members.length === 1 ? "session" : "sessions"}` : ""}. Nothing is pushed.`,
                        reason: args.reason ?? `Asked to merge sector ${sector.name}.`,
                        createdAt: Date.now(),
                    },
                    context,
                );

                if (!answer.allow) {
                    return reply(`${answer.by} said no: nothing was merged.`);
                }

                host.stepCheck(Number(api.conversationId), "steer");

                return reply((await mergeSector(person, id, { squash: args.squash, message: args.message, close })).said);
            }

            throw new Error("action is make, move, out, merge or close.");
        },
    });
    const cellTool = defineTool({
        name: "grid_cell",
        description:
            "A grid's cells: sessions given one goal (400 characters at most) as one card, led by one; nobody in a cell starts sessions or subagents. Make one, edit it (goal, lead, add, remove), tell everyone in it one message each, or close it.",
        parameters: obj(
            {
                place: str({ description: "loose, or project:<KEY>" }),
                action: str({ description: "make, edit, tell or close" }),
                cell: opt(str({ description: "g<n>" })),
                goal: opt(str()),
                lead: opt(str({ description: "s<session id>" })),
                cards: opt(arr(str({ description: "s<session id>" }))),
                remove: opt(arr(str({ description: "s<session id>" }))),
                text: opt(str({ description: "tell: the message" })),
            },
            { open: true },
        ),
        replay: "unsafe",
        execute: async (args, api) => {
            const person = personOf(api.conversationId);
            const where = gridArg(args.place);

            // The step check (PP-730), with nothing awaited before a cell's change.
            host.stepCheck(Number(api.conversationId), "steer");

            if (args.action === "make") {
                return reply(makeCell(person, where, { goal: args.goal, cards: args.cards, lead: args.lead }).said);
            }

            const [id, group] = groupAt(person, args.cell);

            if (group.place !== where) {
                throw new Error(`${id} is on ${group.place}, not ${where}.`);
            }

            if (args.action === "edit") {
                return reply(editCell(person, id, { goal: args.goal, lead: args.lead, add: args.cards, remove: args.remove }));
            }

            if (args.action === "close") {
                return reply(closeCell(person, id));
            }

            if (args.action === "tell") {
                if (args.text === undefined || args.text.trim() === "") {
                    throw new Error("Give text: the message for everyone in the cell.");
                }

                const told = await tellCell(person, Number(api.conversationId), id, args.text, `grid-cell-${String(api.conversationId)}-${api.callId}`);

                return reply(told.length === 0 ? `Nobody else in ${id} is on the grid to tell.` : `Told ${told.map((each) => `#${each}`).join(", ")}, one message each.`);
            }

            throw new Error("action is make, edit, tell or close.");
        },
    });
    const settingsTool = defineTool({
        name: "grid_settings",
        description:
            "A grid's guardrails (spawn, most sessions, merge, sends an hour: refused past them; push: advice only), Freeze (no new run starts; what runs ends) or unfreeze, and the Kill switch (stops every run there; asks on a card naming each thing it stops).",
        parameters: obj(
            {
                place: str({ description: "loose, or project:<KEY>" }),
                spawn: opt(bool()),
                most: opt(num({ description: "sessions at most; -1: no limit" })),
                merge: opt(bool()),
                push: opt(bool()),
                sends: opt(num({ description: "an hour each; -1: no limit" })),
                frozen: opt(bool()),
                kill: opt(bool()),
                processes: opt(bool({ description: "kill: also stop what its commands left running" })),
                reason: opt(str()),
            },
            { open: true },
        ),
        replay: "unsafe",
        execute: async (args, api, context) => {
            const person = personOf(api.conversationId);
            const where = gridArg(args.place);
            const said: string[] = [];

            // The step check (PP-730), with nothing awaited before the guardrails change; Freeze and Kill check in
            // `SessionFreeze.set`, after the card.
            host.stepCheck(Number(api.conversationId), "steer");
            const asked = Object.fromEntries((["spawn", "most", "merge", "push", "sends"] as const).flatMap((key) => (args[key] === undefined ? [] : [[key, key === "most" || key === "sends" ? (args[key] as number) < 0 ? null : Math.trunc(args[key] as number) : args[key]]])));

            if (Object.keys(asked).length > 0) {
                const guard = setGuard(person, where, asked);

                said.push(`Guardrails on ${where}: ${guardWords(guard).join("; ") || "none"}.`);
            }

            if (args.kill === true) {
                const plan = await killPlan(person, where, host.rootOf(Number(api.conversationId)));
                const answer = await host.approvals.request(
                    {
                        id: `grid-kill-${String(api.conversationId)}-${api.callId}`,
                        conversationId: api.conversationId,
                        taskId: api.taskId,
                        callId: api.callId,
                        tool: "grid_settings",
                        subject: `Kill switch for ${gridWords(where)}: ${plan.length === 0 ? "nothing runs there now; it is frozen" : plan.filter((item) => args.processes === true || item.kind !== "process").map((item) => item.text).join(" ")}`,
                        reason: args.reason ?? "Asked to stop every run on the grid.",
                        createdAt: Date.now(),
                    },
                    context,
                );

                if (!answer.allow) {
                    said.push(`${answer.by} said no: nothing was stopped on ${where}.`);
                } else {
                    const done = await kill(person, where, args.processes === true, host.rootOf(Number(api.conversationId)));

                    said.push(`Killed every run on ${where}: ${done.stopped} stopped, ${done.withdrawn} messages withdrawn${args.processes === true ? `, ${done.processes} processes stopped` : ""}; it is frozen until your person unfreezes it.`);
                }
            } else if (args.frozen !== undefined) {
                const done = await freezeGrid(person, where, args.frozen);

                said.push(args.frozen ? `Froze ${where}: no new run starts in its ${done.count} sessions; what runs ends. Messages and schedules wait.` : `Unfroze ${where}: ${done.released} held messages went.`);
            }

            if (said.length === 0) {
                const guard = settingsOf(person)[where]?.guard ?? {};

                said.push(`Guardrails on ${where}: ${guardWords(guard).join("; ") || "none"}.${settingsOf(person)[where]?.frozen === undefined ? "" : " It is frozen."}`);
            }

            return reply(said.join(" "));
        },
    });

    return defineExtension({ name: "grid", tools: [view, place, arrange, line, undo, hideTool, sectorTool, cellTool, settingsTool], hooks: [guards] });
}
