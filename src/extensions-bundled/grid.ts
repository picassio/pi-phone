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
 * Acting on the grid (PP-702): a new session where one presses (or from the empty grid's Start), a person's message,
 * Stop, Fork (a subagent made a session), Archive; lines between two sessions that carry their messages, with the answer
 * back when the person chose so (`host.sessions.connect`, the app's `session-routes.ts`), cut and taken back; notes as
 * cards, each a page in Documents, which the sessions it concerns are told of (linked by a line, on the grid, or every
 * session of the person's grids); what is lost before a stop, an archive or a removal; the grid's Activity; and each
 * session's schedules on its card.
 */
import { arr, bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { besideOf, hasCell, layoutOf, linedUp, overlapsOf, SHAPES, spotBy, spotFree, tidiedBy, type Box } from "./grid/arrange.js";
import {
    applyOps,
    cardsOf,
    cellsOf,
    checkOps,
    gridOf,
    inverseOps,
    LOOSE,
    linesOf,
    linkedOf,
    membersOf,
    moodOf,
    PLACE,
    placesOf,
    type Entry,
    type Op,
    type Spot,
    type Spots,
} from "./grid/model.js";
import { createWatches } from "./grid/watches.js";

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
        on(source: Source, event: "changed" | "removed" | "sent" | "routes", run: (value: unknown) => void): () => void;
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
        update(source: Source, id: number, patch: { archived?: boolean }): Promise<{ repeating: number }>;
    };
    schedules: { list(conversationId: number): Promise<{ id: string; text: string; next: number; every?: unknown; paused?: unknown }[]> };
    documents: { call(person: string, scope: string, method: string, args: unknown[]): Promise<unknown> };
    annotateTurns(name: string, annotate: (turn: { conversationId: number; by: string }) => string | undefined | Promise<string | undefined>): () => void;
    data: { get(person: string, key: string): unknown; set(person: string, key: string, value: unknown): void };
    requesterOf(conversationId: unknown): string | undefined;
    cwdOf(conversationId: unknown): string;
};
type Request = { body: Record<string, unknown>; query: URLSearchParams; user: { id: string; role: string } };
type Web = {
    client(entry: string, options?: { access?: "owner" | "steer" | "view" }): void;
    route(method: "GET" | "POST", path: string, handle: (request: Request) => unknown, options?: { access?: "owner" | "steer" | "view" }): void;
    send(event: string, data?: unknown, options?: { to?: string }): void;
    error(status: number, message: string): Error;
    onDispose(dispose: () => unknown): void;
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

/** What Pi changed on a person's grids (PP-705), with what undoes it: the newest `KEEP_PI_CHANGES`, for Undo and `grid_undo`. */
const PI_CHANGES = "pi-changes";
const KEEP_PI_CHANGES = 20;
type PiKind = "place" | "remove" | "tidy" | "line-up" | "connect" | "cut";
type Undo = { ops?: Op[]; connect?: { a: number; b: number; replies: boolean }; cut?: string };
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
        const known = (id: string) => (id.startsWith("n") ? notes[id] !== undefined : ids.has(Number(id.slice(1))));
        const unknown = checked.flatMap((op) => (op.put ?? []).map((put) => put.id)).find((id) => !known(id));

        if (unknown !== undefined) {
            throw new Error(unknown.startsWith("n") ? `There is no note ${unknown}.` : `There is no session or subagent ${unknown} that you may see.`);
        }

        // What is gone (removed sessions, deleted notes) leaves as anything changes.
        const kept = Object.fromEntries(
            Object.entries(applyOps(spotsOf(person), checked)).map(([place, spots]) => [place, Object.fromEntries(Object.entries(spots).filter(([id]) => known(id)))]),
        );

        host.data.set(person, SPOTS, kept);
        web.send("spots", kept, { to: person });

        return kept;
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
        };
    }, { access: "view" });
    web.route("POST", "change", (request) => ({ spots: failing(() => change(request.user.id, request.body.ops)) }), { access: "steer" });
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
                const { id } = await host.sessions.create({ person }, {
                    ...(typeof request.body.cwd === "string" ? { cwd: request.body.cwd } : {}),
                    ...(typeof request.body.title === "string" ? { title: request.body.title } : {}),
                    message,
                    key: typeof request.body.key === "string" ? request.body.key : crypto.randomUUID(),
                });

                put(person, place, `s${id}`, request.body);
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
    // session at each beat of the list): what changed, what went, each message, and the lines that carry them (PP-702). A
    // page watches as it opens and every half minute after, and unwatches as it closes; a tab that went without a word is
    // let go (`grid/watches.js`).
    const watches = createWatches((person) => [
        host.sessions.on({ person }, "changed", (entry) => web.send("changed", entry, { to: person })),
        host.sessions.on({ person }, "removed", (gone) => web.send("removed", gone, { to: person })),
        host.sessions.on({ person }, "sent", (send) => web.send("sent", send, { to: person })),
        host.sessions.on({ person }, "routes", (routed) => web.send("routes", routed, { to: person })),
    ]);
    const tabOf = (request: Request): string => {
        const tab = request.body.tab;

        if (typeof tab !== "string" || !/^[\w-]{8,64}$/.test(tab)) {
            throw web.error(400, "Give the tab's own key (tab).");
        }

        return tab;
    };

    web.route("POST", "watch", (request) => watches.watch(request.user.id, tabOf(request)), { access: "view" });
    web.route(
        "POST",
        "unwatch",
        (request) => {
            watches.unwatch(request.user.id, tabOf(request));

            return { ok: true };
        },
        { access: "view" },
    );
    web.onDispose(() => watches.close());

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
            ...layoutOf(entries, spotsOf(person)[place], { now: Date.now(), sends: host.sessions.relations(conversation).sends, routes: routes.lines, notes: notesOf(person).items }),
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
            const known = (id: string) => (id.startsWith("n") ? notes[id] !== undefined : ids.has(Number(id.slice(1))));

            change(person, item.undo.ops.map((op) => (op.put === undefined ? op : { ...op, put: op.put.filter((put) => known(put.id)) })));
            said.push("the cards are back where they stood");
        }

        if (item.undo.connect !== undefined) {
            const { a, b, replies } = item.undo.connect;

            await host.sessions.connect(source, a, b, replies);
            said.push(`the line between #${a} and #${b} is drawn again (what waited on it when it was cut stays taken back)`);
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
            const { boxes } = layout(api.conversationId as number, person, args.place);
            const at = (id: string) => (spots[id] === undefined ? "not placed yet" : `x ${spots[id]!.x} y ${spots[id]!.y}`);
            const onIt = new Set(cards.map((card) => card.entry.id));
            const cuts = routes.cuts.filter((cut) => cut.session === undefined && (onIt.has(cut.a) || onIt.has(cut.b)));
            const mine = piChangesOf(person).items.filter((item) => item.place === args.place || item.place === undefined).toReversed().slice(0, 5);
            const row = (id: string, entry: Entry, what: string) =>
                `${id} ${what} "${entry.title.slice(0, 60)}" · ${entry.state} (Kuro ${moodOf(entry)})${entry.processes === undefined ? "" : ` · ${entry.processes.count} left running${entry.processes.ports.length === 0 ? "" : ` on ${entry.processes.ports.map((port) => `:${port}`).join(" ")}`}`}`;
            const rows = [
                ...cards.map((card) => `${row(card.id, card.entry, `#${card.entry.id}`)} · ${at(card.id)}`),
                ...cells.flatMap((cell) => [
                    `${cell.id} the cell of #${cell.lead}'s ${cell.members.length} subagents · ${at(cell.id)}`,
                    ...cell.members.map((member) => `  ${row(`a${member.id}`, member, `subagent of #${cell.lead}`)}`),
                ]),
                ...noteIds.map((id) => `${id} a note · ${at(id)}`),
            ];
            const lineWords = (line: (typeof lines)[number]) =>
                line.kind === "route" ? `line ${line.line}: carries their messages${line.replies ? ", answers come back" : ""}` : line.kind;

            return reply(
                [
                    `Grid ${args.place}${args.place === LOOSE ? " (sessions in no board)" : ""}: ${cards.length} cards; places in grid units, a card is ${CARD.w}×${CARD.h} (${SMALL.w}×${SMALL.h} collapsed; a cell ${CELL_W} wide).`,
                    ...(rows.length === 0 ? ["No cards: nothing is on it until it is put there (grid_place)."] : rows),
                    lines.length === 0 ? "No lines." : `Lines: ${lines.map((line) => `${line.from} → ${line.to} (${lineWords(line)})`).join("; ")}.`,
                    ...(cuts.length === 0 ? [] : [`Cut by your person (only they draw these again): ${cuts.map((cut) => `#${cut.a} — #${cut.b}`).join(", ")}.`]),
                    overlapWords(boxes),
                    ...(mine.length === 0 ? [] : [`Pi's changes here, newest first (grid_undo takes one back): ${mine.map((item) => `${item.id} ${item.kind} ${item.what}`).join("; ")}.`]),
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
            "Put or move cards on one of your person's grids: at x, y (grid units, top left), beside another card, or where free; linked also puts a session's linked sessions (forks, sessions it started or was started by, its board's task sessions) and its subagents' cell by it, so their lines show. remove takes cards off (the session stays). A session is on one grid at most. Your person sees the cards move, with Undo.",
        parameters: obj(
            {
                place: str({ description: "loose, or project:<KEY>" }),
                cards: opt(arr(obj({ card: str({ description: "s<session id>, c<session id> (its subagents' cell) or n<n> (a note)" }), ...spotParams, linked: opt(bool()) }))),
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

                if (card.linked !== true) {
                    continue;
                }

                if (!card.card.startsWith("s")) {
                    throw new Error("linked is for a session's card (s<id>).");
                }

                const id = Number(card.card.slice(1));
                const all = spotsOf(person);

                for (const other of linkedOf(entries, id).slice(0, 40)) {
                    const on = gridOf(all, other);
                    const otherId = `s${other}`;

                    if (placed.has(otherId) || on === where) {
                        continue;
                    }

                    if (on !== undefined) {
                        elsewhere.push(`${otherId} (on ${on})`);
                        continue;
                    }

                    add(otherId, spotBy(box, taken, sizeOf(otherId)));
                    brought.push(otherId);
                }

                if (hasCell(entries, id, Date.now()) && here[`c${id}`] === undefined && !placed.has(`c${id}`)) {
                    add(`c${id}`, spotBy(box, taken, sizeOf(`c${id}`)));
                    brought.push(`c${id}`);
                }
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
                    brought.length === 0 ? "" : `Linked, put by it: ${brought.join(", ")}.`,
                    elsewhere.length === 0 ? "" : `Linked but on another grid, left there (put them here by name to move them): ${elsewhere.join(", ")}.`,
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

            const { boxes, lines, sizeOf, here } = layout(session, person, where);
            let put: ({ id: string } & Spot)[];

            if (args.as === "tidy") {
                if (args.cards !== undefined) {
                    throw new Error("tidy lays out the whole grid: give cards with row, column or block.");
                }

                if (boxes.length < 2) {
                    throw new Error(`${where} has ${boxes.length} card: nothing to tidy.`);
                }

                put = [...tidiedBy(boxes, lines)].map(([id, spot]) => ({ id, ...spot }));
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

    return defineExtension({ name: "grid", tools: [view, place, arrange, line, undo] });
}
