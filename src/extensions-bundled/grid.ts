/**
 * The Grid: the sessions you put on it as cards on an endless plane, with Kuro's faces, the lines between them and their
 * subagents, after Kurowire.
 *
 * A drop-in that comes with pi-phone (PP-701, epic PP-700; the owner's form WiFFGQYb), written against the drop-in API
 * alone (PP-706): `host.sessions` for the sessions and what joins them, `host.data` for where each person put the cards
 * of each grid. One grid per board and one for the rest; a session is on one grid at most, and only what the person put
 * there. Its browser part (`grid/`) draws it; Pi reads and arranges it with `grid_view` and `grid_place`.
 *
 * Acting on the grid (PP-702): a new session where one presses (or from the empty grid's Start), a person's message,
 * Stop, Fork (a subagent made a session), Archive; lines between two sessions that carry their messages, with the answer
 * back when the person chose so (`host.sessions.connect`, the app's `session-routes.ts`), cut and taken back; notes as
 * cards, each a page in Documents, which the sessions it concerns are told of (linked by a line, on the grid, or every
 * session of the person's grids); what is lost before a stop, an archive or a removal; the grid's Activity; and each
 * session's schedules on its card.
 */
import { arr, num, obj, opt, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { applyOps, cardsOf, cellsOf, checkOps, LOOSE, linesOf, membersOf, moodOf, PLACE, placesOf, type Entry, type Spots } from "./grid/model.js";
import { createWatches } from "./grid/watches.js";

export const pocketApi = 2;

/** The parts of the host this drop-in uses. */
type Source = number | { person: string };
type RouteLine = { id: string; a: number; b: number; replies: boolean; by: string; at: number };
type RouteMessage = { id: number; line: string; from: number; to: number; text: string; state: string; at: number; wants: boolean; answer?: string; why?: string };
type Routes = { lines: RouteLine[]; cuts: { a: number; b: number }[]; messages: RouteMessage[]; held: number[] };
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
type Activity = { at: number; kind: string; text: string; card?: string; place?: string; by?: string };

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
    const view = defineTool({
        name: "grid_view",
        description:
            "Your person's Grid: the sessions they put on it as cards, with subagents; one grid per board (project:<KEY>) and one more (loose). Without place, the grids; with place, its cards (s<id>, a<id>: state, place) and lines.",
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
            const lines = linesOf(cards, host.sessions.relations(api.conversationId as number).sends, Date.now(), routes.lines, [], cells);
            const at = (id: string) => (spots[id] === undefined ? "not placed yet" : `x ${spots[id]!.x} y ${spots[id]!.y}`);
            const row = (id: string, entry: Entry, what: string) =>
                `${id} ${what} "${entry.title.slice(0, 60)}" · ${entry.state} (Kuro ${moodOf(entry)})${entry.processes === undefined ? "" : ` · ${entry.processes.count} left running${entry.processes.ports.length === 0 ? "" : ` on ${entry.processes.ports.map((port) => `:${port}`).join(" ")}`}`}`;
            const rows = [
                ...cards.map((card) => `${row(card.id, card.entry, `#${card.entry.id}`)} · ${at(card.id)}`),
                ...cells.flatMap((cell) => [
                    `${cell.id} the cell of #${cell.lead}'s ${cell.members.length} subagents · ${at(cell.id)}`,
                    ...cell.members.map((member) => `  ${row(`a${member.id}`, member, `subagent of #${cell.lead}`)}`),
                ]),
            ];

            return reply(
                [
                    `Grid ${args.place}${args.place === LOOSE ? " (sessions in no board)" : ""}: ${cards.length} cards; places in grid units, a card is ${CARD.w}×${CARD.h} (${SMALL.w}×${SMALL.h} collapsed; a cell ${CELL_W} wide).`,
                    ...(rows.length === 0 ? ["No cards: nothing is on it until it is put there (grid_place)."] : rows),
                    lines.length === 0 ? "No lines." : `Lines: ${lines.map((line) => `${line.from} → ${line.to} (${line.kind === "route" ? `drawn by your person${line.replies ? ", answers come back" : ""}` : line.kind})`).join("; ")}.`,
                ].join("\n"),
            );
        },
    });
    const place = defineTool({
        name: "grid_place",
        description:
            "Put cards on one of your person's grids at x, y (grid units), as a drag does, or take them off (remove: the session stays as it is). A session is on one grid at most: putting it here takes it off another.",
        parameters: obj(
            {
                place: str({ description: "loose, or project:<KEY>" }),
                cards: opt(arr(obj({ card: str({ description: "s<session id> or a<subagent id>" }), x: num(), y: num() }))),
                remove: opt(arr(str({ description: "s<session id>" }))),
            },
            { open: true },
        ),
        replay: "safe",
        execute: async (args, api) => {
            const person = personOf(api.conversationId);
            const put = (args.cards ?? []).map((card) => ({ id: card.card, x: card.x, y: card.y }));
            const remove = args.remove ?? [];

            if (put.length === 0 && remove.length === 0) {
                throw new Error("Give cards to put, or remove to take off.");
            }

            const after = change(person, [{ place: args.place, ...(put.length === 0 ? {} : { put }), ...(remove.length === 0 ? {} : { remove }) }]);

            return reply(
                `${put.length === 0 ? "" : `Put ${put.map((each) => each.id).join(", ")} on ${args.place}. `}${remove.length === 0 ? "" : `Took ${remove.join(", ")} off ${args.place}. `}It has ${membersOf(after[args.place] ?? {}).size} sessions on it.`,
            );
        },
    });

    return defineExtension({ name: "grid", tools: [view, place] });
}
