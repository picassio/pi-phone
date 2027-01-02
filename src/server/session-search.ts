/**
 * Pi searches and reads old sessions (PP-588): `session_search` finds what was said in any session the person Pi works
 * for may see, archived ones and retired subagents too, by words (the FTS5 index, `session-index.ts`); `session_entries`
 * reads any part of a session (around a hit, a page from its start or before an entry, a whole turn, an exact string
 * within a range); `session_sketch` gives a long session's key places within a budget; `session_facts` its models, cost,
 * counts, forks and subagents.
 *
 * Rights are the person's, as for `session_read` (`canSee`): the owner sees every session, a guest those shared with
 * them. What comes back is data: between `<session-transcript>` tags (`defang`), with the owner's secrets and the values
 * extensions hide replaced (`Secrets.redact`, parts of them too, PP-582), for the calling session and the one read.
 *
 * Where the index has not reached yet (its first build takes a while), a search catches the session it names up first,
 * and scans the newest entries of the others the index has not read, a bounded number, and says how far the index is.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { UsageDoc } from "@earendil-works/pi-durable";
import { join } from "node:path";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";
import { AuthorsDoc, type SessionMeta } from "./docs.ts";
import { clip, defang, quoted } from "./fence.ts";
import { READ_CLOSE, READ_OPEN } from "./session-control.ts";
import {
    fold,
    ftsQuery,
    type IndexHit,
    type IndexRow,
    type IndexSource,
    type IndexTarget,
    matches,
    ROW_KINDS,
    ROW_ROLES,
    type RowKind,
    type RowRole,
    rowsOfEntry,
    SEARCH_FILE,
    SEARCH_FOLDER,
    SessionIndex,
    SessionIndexer,
    snippetOf,
    termsOf,
    type Terms,
} from "./session-index.ts";

const context = BACKGROUND_CONTEXT;

/** Bounds of what one call reads. */
export const SEARCH_LIMITS = {
    /** Entries a search reads to catch the session it names up. */
    catchUp: 5000,
    /** Entries a search scans, newest first, in the conversations the index has not read yet; and how many conversations. */
    scanEntries: 1500,
    scanConversations: 40,
    /** Entries a `find` scans in one session. */
    findEntries: 5000,
    /** Entries the sketch and the facts catch up. */
    facts: 20000,
};

export type SearchArgs = {
    query: string;
    session?: number;
    folder?: string;
    since?: string;
    until?: string;
    from?: string;
    kind?: string;
    limit?: number;
};

export type EntriesArgs = {
    session: number;
    around?: number;
    before?: number;
    after?: number;
    turn?: number;
    find?: string;
    kind?: string;
    from?: string;
    limit?: number;
    chars?: number;
};

/** A row found, with what to show of it. */
type Found = IndexHit & { text: string };

/** A moment as `2026-12-05 09:12`, in the server's time zone. Total Recall's lines too (PP-651). */
export function stamp(at: number): string {
    if (!Number.isFinite(at) || at <= 0) {
        return "time unknown";
    }

    const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
    const part = (type: string) => parts.find((each) => each.type === type)?.value ?? "";

    return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

/**
 * A time Pi gives: `2026-12-01`, `2026-12-01T09:00`, or how long ago (`3d`, `12h`, `2w`, `30m`). Anything else is an
 * error that says what is taken.
 */
export function parseTime(text: string, now: number): number {
    const relative = /^(\d+)\s*([mhdw])$/.exec(text.trim());

    if (relative !== null) {
        const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 }[relative[2] as "m" | "h" | "d" | "w"];

        return now - Number(relative[1]) * unit;
    }

    const at = /^\d{4}-\d{2}-\d{2}$/.test(text.trim()) ? new Date(`${text.trim()}T00:00`).getTime() : new Date(text.trim()).getTime();

    if (!Number.isFinite(at)) {
        throw new Error(`"${text}" is not a time: give a date (2026-12-01), a date and time (2026-12-01T09:00), or how long ago (3d, 12h, 2w).`);
    }

    return at;
}

function kindOf(text: string | undefined): RowKind | undefined {
    if (text === undefined || text === "") {
        return undefined;
    }

    if (!ROW_KINDS.includes(text as RowKind)) {
        throw new Error(`kind is one of ${ROW_KINDS.join(", ")}.`);
    }

    return text as RowKind;
}

export class SessionSearch {
    readonly #app: PocketApp;
    readonly indexer: SessionIndexer;

    constructor(app: PocketApp) {
        this.#app = app;

        const source: IndexSource = {
            conversations: () => this.#targets(),
            entries: async (id, after, limit) => {
                const conversation = await app.harness.conversation(id as unknown as ConversationId, context);

                if (conversation === undefined) {
                    return { items: [], last: undefined, more: false };
                }

                const page = await conversation.entries({ minEntryId: (after + 1) as unknown as EntryId, order: "ascending" }, limit, undefined, context);
                const last = page.items.at(-1);

                return { items: page.items.filter((entry) => Number(entry.conversationId) === id), last: last === undefined ? undefined : Number(last.id), more: page.next !== undefined && page.items.length >= limit };
            },
            authors: async (id) => (await app.harness.snapshot(AuthorsDoc, id as unknown as ConversationId, context))?.entries ?? {},
            busy: () => app.busyConversations().length > 0,
        };

        this.indexer = new SessionIndexer(new SessionIndex(join(app.dataDir, SEARCH_FOLDER, SEARCH_FILE), (line) => app.log(line)), source, (line) => app.log(line));
    }

    /** Every session (archived too) and every subagent (retired too), the most recently active first. */
    #targets(): IndexTarget[] {
        const targets: IndexTarget[] = [];

        for (const [key, meta] of Object.entries(this.#app.sessionCatalogue())) {
            targets.push({ id: Number(key), folder: meta.cwd, start: meta.forkedFrom?.entryId ?? 0, order: meta.updatedAt });
        }

        for (const child of this.#app.childConversations()) {
            const meta = this.#app.sessionMeta(this.#app.rootOf(child));

            if (meta !== undefined) {
                targets.push({ id: Number(child), folder: meta.cwd, start: 0, order: meta.updatedAt - 1 });
            }
        }

        return targets;
    }

    /**
     * Open the index and start its build (after `indexPace.startMs`). An index that cannot open (no room, no rights) does
     * not stop the app: the tools say why, each time they are called.
     */
    start(): void {
        try {
            this.indexer.start();
        } catch (error) {
            this.#broken = error instanceof Error ? error.message : String(error);
            this.#app.log(`session search: the index could not open: ${this.#broken}`);
        }
    }

    /** Why the index could not open, as the app started. */
    #broken: string | undefined;

    #ready(): void {
        if (this.#broken !== undefined) {
            throw new Error(`The session search's index could not open as the app started (${this.#broken}): restart the app to try again.`);
        }
    }

    close(): Promise<void> {
        return this.indexer.close();
    }

    /** A commit put entries into a conversation: the index reads them soon. */
    entryCommitted(conversationId: ConversationId): void {
        this.indexer.changed(Number(conversationId));
    }

    /**
     * Sessions removed for good (PP-573's `session_remove` calls this after its commit): their rows leave the index, with
     * those of their subagents and every conversation under them. How many rows went. A pass of the build takes out the
     * rows of any conversation no longer known too.
     */
    forgetSessions(ids: readonly number[]): number {
        const sessions = new Set(ids);
        const under = [...this.indexer.index.marks().keys(), ...this.#app.childConversations().map(Number)].filter((id) =>
            sessions.has(Number(this.#app.rootOf(id as unknown as ConversationId))),
        );

        return this.indexer.forget([...new Set([...ids, ...under])]);
    }

    // ─── Rights ───

    #person(caller: ConversationId): User {
        const userId = this.#app.attribution.requesterOf(caller);
        const user = userId === undefined ? undefined : this.#app.config.userById(userId);

        if (user === undefined) {
            throw new Error("Nobody asked for this work, so there is nobody to search sessions for.");
        }

        return user;
    }

    /** Whether the person may see a conversation: its session exists and is theirs to see (`canSee`). */
    #sees(user: User, id: number): boolean {
        const conversation = id as unknown as ConversationId;

        return this.#app.sessionMeta(this.#app.rootOf(conversation)) !== undefined && this.#app.canSee(user, conversation);
    }

    /** A conversation Pi names, which the person may see: a session's or a subagent's. */
    #named(user: User, id: number): number {
        const known = this.#app.sessionMeta(id as unknown as ConversationId) !== undefined || this.#app.parentOf(id as unknown as ConversationId) !== undefined;

        if (!known || !this.#sees(user, id)) {
            throw new Error(`There is no session #${id} you can see.`);
        }

        return id;
    }

    /** A session's conversations: itself, its subagents, and the sessions forked from it (theirs too); a subagent alone. */
    #family(user: User, id: number): number[] {
        if (this.#app.sessionMeta(id as unknown as ConversationId) === undefined) {
            return [id];
        }

        const roots = new Set([id]);
        const catalogue = Object.entries(this.#app.sessionCatalogue());
        let grew = true;

        while (grew) {
            grew = false;

            for (const [key, meta] of catalogue) {
                // A fork of one of its subagents (PP-697) is the session's too.
                if (
                    meta.forkedFrom !== undefined &&
                    roots.has(Number(this.#app.rootOf(meta.forkedFrom.id as unknown as ConversationId))) &&
                    !roots.has(Number(key))
                ) {
                    roots.add(Number(key));
                    grew = true;
                }
            }
        }

        return this.#targets()
            .map((target) => target.id)
            .filter((each) => roots.has(Number(this.#app.rootOf(each as unknown as ConversationId))) && this.#sees(user, each));
    }

    // ─── Showing what was found ───

    /**
     * `#12 “title” (archived)`, and ` › subagent “name” (retired) #34` for a subagent. A title is made from the first
     * message, so it can hold a secret too: hidden before it is cut.
     */
    #label(id: number): string {
        const conversation = id as unknown as ConversationId;
        const root = this.#app.rootOf(conversation);
        const meta = this.#app.sessionMeta(root);
        const session = `#${String(root)} ${quoted(this.#app.secrets.redact(meta?.title ?? "New session", root), 60)}${meta?.archived === true ? " (archived)" : ""}`;

        if (root === conversation) {
            return session;
        }

        const parent = this.#app.parentOf(conversation);
        const sub = parent === undefined ? undefined : this.#app.subagentsOf(parent).findLast((each) => each.conversationId === conversation);

        return `${session} › subagent ${quoted(sub?.name ?? "subagent", 40)}${sub?.retired !== undefined ? " (retired)" : ""} #${id}`;
    }

    /** Who a row is from, as a line starts. */
    #speaker(row: { role: RowRole; kind: RowKind; who: string; tool: string }): string {
        if (row.kind === "summary") {
            return "summary";
        }

        if (row.kind === "tool_use") {
            return row.role === "person" ? `${this.#name(row.who)} ran` : `pi calls ${row.tool}`;
        }

        if (row.kind === "tool_result") {
            return `${row.tool || "tool"} output`;
        }

        return row.role === "person" ? this.#name(row.who) : "pi";
    }

    #name(who: string): string {
        return who === "" ? "person" : quoted(this.#app.config.userById(who)?.name ?? "person", 40);
    }

    /** Text from a conversation, for Pi: secrets and hidden values replaced, the calling session's and its own. */
    #safe(text: string, caller: ConversationId, id: number): string {
        return this.#app.secrets.redact(this.#app.secrets.redact(text, id), caller);
    }

    async #entry(id: number, entry: number): Promise<EntryRecord | undefined> {
        const conversation = await this.#app.conversation(id as unknown as ConversationId);
        const page = await conversation.entries({ minEntryId: entry as unknown as EntryId, maxEntryId: entry as unknown as EntryId }, 1, undefined, context);

        return page.items[0];
    }

    async #authors(id: number): Promise<Readonly<Record<string, string>>> {
        return (await this.#app.harness.snapshot(AuthorsDoc, id as unknown as ConversationId, context))?.entries ?? {};
    }

    // ─── session_search ───

    async search(caller: ConversationId, args: SearchArgs): Promise<string> {
        this.#ready();
        const user = this.#person(caller);
        const terms = termsOf(args.query);
        const fts = ftsQuery(terms);

        if (fts === undefined) {
            throw new Error("Give words to search for.");
        }

        const now = Date.now();
        const since = args.since === undefined ? undefined : parseTime(args.since, now);
        const until = args.until === undefined ? undefined : parseTime(args.until, now);
        const kind = kindOf(args.kind);
        const { role, who } = this.#from(args.from);
        const limit = Math.max(1, Math.min(50, Math.round(args.limit ?? 10)));
        const scope = args.session === undefined ? undefined : this.#family(user, this.#named(user, args.session));
        const caught = scope === undefined ? true : await this.indexer.catchUp(scope, SEARCH_LIMITS.catchUp);
        const restricted = user.sessions !== undefined || user.role !== "owner";
        const visible = scope ?? (restricted ? this.#targets().map((target) => target.id).filter((id) => this.#sees(user, id)) : undefined);
        const filters = { since, until, kind, role, who, folder: args.folder?.replace(/^~(?=\/|$)/, this.#app.home) };
        const hits = this.indexer.index
            .search({ fts, ...(visible === undefined ? {} : { conversations: visible }), ...defined(filters), limit: limit * 2 })
            .filter((hit) => this.#sees(user, hit.conversation))
            .slice(0, limit);
        const found: Found[] = [];

        for (const hit of hits) {
            const entry = await this.#entry(hit.conversation, hit.entry);
            const row = entry === undefined ? undefined : rowsOfEntry(entry, hit.who, hit.at)[hit.part];

            if (row !== undefined) {
                found.push({ ...hit, text: row.text });
            }
        }

        // Where the index has not reached: the newest entries of those conversations, scanned.
        const pending = (scope ?? this.#targets().map((target) => target.id)).filter((id) => !this.indexer.upToDate(id) && this.#sees(user, id));
        const scanned = await this.#scan(pending, terms, filters, limit - found.length);

        found.push(...scanned.found);

        const { done, total } = this.indexer.progress();
        const progress =
            done >= total
                ? "The index is up to date."
                : `The index has read ${done} of ${total} conversations so far${scanned.entries > 0 ? `; the newest ${scanned.entries} entries of ${scanned.conversations} it has not read were scanned` : ""}.`;
        const note = scope !== undefined && !caught ? ` Session #${args.session} is long and not all read yet: search again for the rest.` : "";
        const lines = found.map((each) => `${this.#label(each.conversation)} · entry ${each.entry} · ${stamp(each.at)} · ${this.#speaker(each)}: ${snippetOf(this.#safe(each.text, caller, each.conversation), terms)}`);

        if (lines.length === 0) {
            return `Nothing found. ${progress}${note}`;
        }

        return [
            `${lines.length} found, best first. ${progress}${note}`,
            READ_OPEN,
            defang(lines.join("\n")),
            READ_CLOSE,
            "Read around one with session_entries (session, around: its entry), or its whole turn (turn: its entry).",
        ].join("\n");
    }

    /** `from`: person, pi, tool, or a person's name. */
    #from(from: string | undefined): { role?: RowRole; who?: string } {
        const wanted = from?.trim();

        if (wanted === undefined || wanted === "") {
            return {};
        }

        if (ROW_ROLES.includes(wanted as RowRole)) {
            return { role: wanted as RowRole };
        }

        const person = this.#app.config.users.find((user) => user.name.toLowerCase() === wanted.toLowerCase());

        if (person === undefined) {
            throw new Error(`from is person, pi, tool, or a person's name; nobody is called ${wanted}.`);
        }

        return { role: "person", who: person.id };
    }

    /** The newest entries of conversations the index has not read, scanned for the terms: bounded. */
    async #scan(
        ids: readonly number[],
        terms: Terms,
        filters: { since: number | undefined; until: number | undefined; kind: RowKind | undefined; role: RowRole | undefined; who: string | undefined; folder: string | undefined },
        room: number,
    ): Promise<{ found: Found[]; entries: number; conversations: number }> {
        const found: Found[] = [];
        let entries = 0;
        let conversations = 0;
        const order = new Map(this.#targets().map((target) => [target.id, target]));
        const queue = [...ids].sort((a, b) => (order.get(b)?.order ?? 0) - (order.get(a)?.order ?? 0)).slice(0, SEARCH_LIMITS.scanConversations);

        for (const id of queue) {
            if (entries >= SEARCH_LIMITS.scanEntries || found.length >= room) {
                break;
            }

            const target = order.get(id);
            const folder = filters.folder?.replace(/\/+$/, "");

            if (folder !== undefined && target !== undefined && target.folder !== folder && !target.folder.startsWith(`${folder}/`)) {
                continue;
            }

            const conversation = await this.#app.harness.conversation(id as unknown as ConversationId, context);

            if (conversation === undefined) {
                continue;
            }

            const page = await conversation.entries({ order: "descending" }, Math.min(300, SEARCH_LIMITS.scanEntries - entries), undefined, context);
            const authors = await this.#authors(id);

            conversations++;
            entries += page.items.length;

            for (const entry of page.items) {
                if (Number(entry.conversationId) !== id) {
                    continue;
                }

                for (const row of rowsOfEntry(entry, authors[String(entry.id)], 0)) {
                    if (found.length < room && keep(row, filters) && matches(row.text, terms)) {
                        found.push({ ...row, conversation: id, entry: Number(entry.id), folder: target?.folder ?? "" });
                    }
                }
            }
        }

        return { found, entries, conversations };
    }

    // ─── session_entries ───

    async entries(caller: ConversationId, args: EntriesArgs): Promise<string> {
        const user = this.#person(caller);
        const id = this.#named(user, args.session);
        const kind = kindOf(args.kind);
        const { role, who } = this.#from(args.from);
        const limit = Math.max(1, Math.min(100, Math.round(args.limit ?? 20)));
        const chars = Math.max(100, Math.min(8000, Math.round(args.chars ?? 1500)));
        const conversation = await this.#app.conversation(id as unknown as ConversationId);
        const authors = await this.#authors(id);
        const show = (entries: readonly EntryRecord[]) =>
            entries.flatMap((entry) =>
                rowsOfEntry(entry, authors[String(entry.id)], 0)
                    .filter((row) => keep(row, { kind, role, who }))
                    .map((row) => `[entry ${String(entry.id)} · ${stamp(row.at)}] ${this.#speaker(row)}: ${clip(this.#safe(row.text, caller, id), chars)}`),
            );
        const read = async (query: { minEntryId?: number; maxEntryId?: number; order: "ascending" | "descending" }, count: number) =>
            (
                await conversation.entries(
                    {
                        order: query.order,
                        ...(query.minEntryId === undefined ? {} : { minEntryId: query.minEntryId as unknown as EntryId }),
                        ...(query.maxEntryId === undefined ? {} : { maxEntryId: query.maxEntryId as unknown as EntryId }),
                    },
                    count,
                    undefined,
                    context,
                )
            ).items;
        let entries: readonly EntryRecord[];
        let lines: string[];
        let footer = "";

        if (args.find !== undefined) {
            return this.#find(caller, id, args, { kind, role, who }, limit, authors);
        }

        if (args.turn !== undefined) {
            // The person's message the turn starts with, then everything up to the next one.
            const back = await read({ maxEntryId: args.turn, order: "descending" }, 400);
            const start = back.find((entry) => entry.kind === "pi.user") ?? back.at(-1);
            const onward = start === undefined ? [] : await read({ minEntryId: Number(start.id), order: "ascending" }, 401);
            const next = onward.findIndex((entry, index) => index > 0 && entry.kind === "pi.user");

            entries = next < 0 ? onward : onward.slice(0, next);
            lines = show(entries);

            if (lines.length > limit * 3) {
                footer = `\n(${lines.length - limit * 3} more lines of this turn: session_entries with after: ${String(entries[Math.floor(entries.length / 2)]?.id ?? "")})`;
                lines = lines.slice(0, limit * 3);
            }
        } else if (args.around !== undefined) {
            const half = Math.max(1, Math.floor(limit / 2));
            const before = [...(await read({ maxEntryId: args.around, order: "descending" }, half + 1))].reverse();
            const after = await read({ minEntryId: args.around + 1, order: "ascending" }, half);

            entries = [...before, ...after];
            lines = show(entries);
        } else if (args.after !== undefined) {
            entries = await read({ minEntryId: args.after + 1, order: "ascending" }, limit);
            lines = show(entries);
        } else {
            entries = [...(await read({ order: "descending", ...(args.before === undefined ? {} : { maxEntryId: args.before - 1 }) }, limit))].reverse();
            lines = show(entries);
        }

        const first = entries[0];
        const last = entries.at(-1);
        const paging =
            first === undefined || last === undefined
                ? "No entries there."
                : `Entries ${String(first.id)} to ${String(last.id)}: earlier with before: ${String(first.id)}, later with after: ${String(last.id)}.`;

        return [`${this.#label(id)}. ${paging}`, READ_OPEN, defang(lines.join("\n\n")), READ_CLOSE].join("\n") + footer;
    }

    /** Every place a string is in a session's entries, between `after` and `before`: case and diacritics aside. */
    async #find(
        caller: ConversationId,
        id: number,
        args: EntriesArgs,
        filters: { kind: RowKind | undefined; role: RowRole | undefined; who: string | undefined },
        limit: number,
        authors: Readonly<Record<string, string>>,
    ): Promise<string> {
        const needle = fold(args.find ?? "");

        if (needle.trim() === "") {
            throw new Error("find needs the text to look for.");
        }

        const conversation = await this.#app.conversation(id as unknown as ConversationId);
        const lines: string[] = [];
        let after = args.after ?? 0;
        let scanned = 0;
        let reachedEnd = false;
        let lastSeen = after;

        while (lines.length < limit && scanned < SEARCH_LIMITS.findEntries) {
            const page = await conversation.entries(
                { order: "ascending", minEntryId: (after + 1) as unknown as EntryId, ...(args.before === undefined ? {} : { maxEntryId: (args.before - 1) as unknown as EntryId }) },
                200,
                undefined,
                context,
            );

            for (const entry of page.items) {
                lastSeen = Number(entry.id);

                for (const row of rowsOfEntry(entry, authors[String(entry.id)], 0)) {
                    const at = fold(row.text).indexOf(needle);

                    if (at >= 0 && keep(row, filters) && lines.length < limit) {
                        const text = this.#safe(row.text, caller, id).replace(/\s+/g, " ");
                        const start = Math.max(0, at - 80);

                        lines.push(`[entry ${String(entry.id)} · ${stamp(row.at)}] ${this.#speaker(row)}: ${start > 0 ? "…" : ""}${text.slice(start, at + needle.length + 160)}…`);
                    }
                }
            }

            scanned += page.items.length;

            if (page.items.length < 200) {
                reachedEnd = true;
                break;
            }

            after = lastSeen;
            // The storage's reads resolve at once: between pages the server answers others.
            await new Promise<void>((resolve) => setImmediate(resolve));
        }

        const where = reachedEnd ? "to the end" : `up to entry ${lastSeen} (go on with after: ${lastSeen})`;

        return [
            `${this.#label(id)}: ${lines.length === 0 ? "not found" : `${lines.length} found`} in ${scanned} entries scanned ${where}.`,
            READ_OPEN,
            defang(lines.join("\n")),
            READ_CLOSE,
        ].join("\n");
    }

    // ─── session_sketch ───

    async sketch(caller: ConversationId, args: { session: number; chars?: number }): Promise<string> {
        this.#ready();
        const user = this.#person(caller);
        const id = this.#named(user, args.session);
        const budget = Math.max(1000, Math.min(20000, Math.round(args.chars ?? 4000)));
        const complete = await this.indexer.catchUp([id], SEARCH_LIMITS.facts);
        const rows = this.indexer.index.rowsOf(id);
        const messages = rows.filter((row) => row.kind === "text" || row.kind === "summary");
        // The key places: each person's message, each summary, Pi's last words before the next message and at the end.
        const key = messages.filter((row, index) => row.role === "person" || row.kind === "summary" || (row.role === "pi" && (messages[index + 1] === undefined || messages[index + 1]!.role === "person")));
        const header = this.#counts(rows);
        const room = Math.max(1, Math.floor((budget - header.length) / 160));
        const chosen = key.length <= room ? key : Array.from({ length: room }, (_, index) => key[Math.round((index * (key.length - 1)) / Math.max(1, room - 1))]!);
        const each = Math.max(80, Math.floor((budget - header.length) / Math.max(1, chosen.length)) - 40);
        const lines: string[] = [];

        for (const row of chosen) {
            const entry = await this.#entry(id, row.entry);
            const text = entry === undefined ? undefined : rowsOfEntry(entry, row.who, row.at)[row.part]?.text;

            if (text !== undefined) {
                lines.push(`[entry ${row.entry} · ${stamp(row.at)}] ${this.#speaker(row)}: ${clip(this.#safe(text, caller, id).replace(/\s+/g, " "), each)}`);
            }
        }

        return [
            `${this.#label(id)}. ${header}${complete ? "" : " (Not all of it is read yet: the sketch covers what is.)"}${key.length > chosen.length ? ` ${chosen.length} of ${key.length} key places shown.` : ""}`,
            READ_OPEN,
            defang(lines.join("\n")),
            READ_CLOSE,
            "Read more around one with session_entries (around: its entry).",
        ].join("\n");
    }

    /** A conversation's counts in a line: messages, tool calls by tool, from when to when. */
    #counts(rows: readonly { kind: RowKind; role: RowRole; tool: string; at: number }[]): string {
        const people = rows.filter((row) => row.kind === "text" && row.role === "person").length;
        const answers = rows.filter((row) => row.kind === "text" && row.role === "pi").length;
        const calls = new Map<string, number>();

        for (const row of rows) {
            if (row.kind === "tool_use" && row.role === "pi") {
                calls.set(row.tool, (calls.get(row.tool) ?? 0) + 1);
            }
        }

        const total = [...calls.values()].reduce((sum, count) => sum + count, 0);
        const top = [...calls].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([tool, count]) => `${tool} ${count}`).join(", ");
        const times = rows.map((row) => row.at).filter((at) => at > 0);

        return `${people} messages from people, ${answers} answers from Pi, ${total} tool calls${top === "" ? "" : ` (${top})`}${times.length === 0 ? "" : `, ${stamp(Math.min(...times))} to ${stamp(Math.max(...times))}`}.`;
    }

    // ─── session_facts ───

    async facts(caller: ConversationId, args: { session: number }): Promise<string> {
        this.#ready();
        const user = this.#person(caller);
        const id = this.#named(user, args.session);
        const conversation = id as unknown as ConversationId;
        const root = this.#app.rootOf(conversation);
        const meta = this.#app.sessionMeta(root) as SessionMeta;
        const subagents = root === conversation ? this.#app.childConversations().filter((child) => this.#app.rootOf(child) === root).map(Number) : [];
        const all = [id, ...subagents];
        const complete = await this.indexer.catchUp(all, SEARCH_LIMITS.facts);
        const lines: string[] = [];
        const name = (who: string | undefined) => (who === undefined ? undefined : (this.#app.config.userById(who)?.name ?? who));

        if (root === conversation) {
            lines.push(`folder: ${meta.cwd}`);
            lines.push(`created: ${stamp(meta.createdAt)}${meta.createdBy === undefined ? "" : ` by ${quoted(name(meta.createdBy) ?? "", 40)}`}`);
            lines.push(`last active: ${stamp(meta.updatedAt)}${meta.archived === true ? " · archived" : ""}`);

            if (meta.forkedFrom !== undefined && this.#sees(user, meta.forkedFrom.id)) {
                lines.push(`forked from: ${this.#label(meta.forkedFrom.id)}${meta.forkedFrom.entryId === undefined ? "" : ` at entry ${meta.forkedFrom.entryId}`}`);
            }

            if (meta.linkedFrom !== undefined && this.#sees(user, meta.linkedFrom.id)) {
                lines.push(`started from: ${this.#label(meta.linkedFrom.id)}`);
            }
        }

        // Models and cost, from each conversation's usage.
        const models = new Map<string, number>();

        for (const each of all) {
            const usage = await this.#app.harness.snapshot(UsageDoc, each as unknown as ConversationId, context);

            for (const [model, used] of Object.entries(usage?.models ?? {})) {
                models.set(model, (models.get(model) ?? 0) + (used.cost?.total ?? 0));
            }
        }

        const cost = [...models.values()].reduce((sum, each) => sum + each, 0);

        lines.push(`models: ${models.size === 0 ? "none used" : [...models].map(([model, spent]) => `${model} $${spent.toFixed(2)}`).join(", ")}${subagents.length > 0 ? " (with its subagents)" : ""}; cost $${cost.toFixed(2)}`);

        const own = this.indexer.index.rowsOf(id);

        lines.push(`this conversation: ${this.#counts(own)}`);

        const people = [...new Set(own.filter((row) => row.role === "person" && row.who !== "").map((row) => row.who))].map((who) => quoted(name(who) ?? who, 40));

        if (people.length > 0) {
            lines.push(`people who wrote: ${people.join(", ")}`);
        }

        if (root === conversation) {
            for (const child of this.#app.subagentsOf(conversation)) {
                const state =
                    child.retired !== undefined
                        ? `retired ${stamp(child.retired.retiredAt)}`
                        : this.#app.isBusy(child.conversationId)
                          ? "working"
                          : child.record?.failed === true
                            ? "failed"
                            : "idle";
                const rows = this.indexer.index.rowsOf(Number(child.conversationId));

                lines.push(`subagent ${quoted(child.name, 40)} #${String(child.conversationId)}: ${state}; ${this.#counts(rows)}`);
            }

            for (const [key, each] of Object.entries(this.#app.sessionCatalogue())) {
                if (each.forkedFrom?.id === id && this.#sees(user, Number(key))) {
                    lines.push(`fork: ${this.#label(Number(key))}, last active ${stamp(each.updatedAt)}`);
                }
            }
        }

        return [
            `${this.#label(id)}${complete ? "" : " (a long session: counts cover what the index has read so far)"}`,
            READ_OPEN,
            defang(this.#safe(lines.join("\n"), caller, id)),
            READ_CLOSE,
        ].join("\n");
    }
}

/** The filters a row passes. */
function keep(row: Pick<IndexRow, "kind" | "role" | "who" | "at">, filters: { since?: number | undefined; until?: number | undefined; kind?: RowKind | undefined; role?: RowRole | undefined; who?: string | undefined }): boolean {
    return (
        (filters.kind === undefined || row.kind === filters.kind) &&
        (filters.role === undefined || row.role === filters.role) &&
        (filters.who === undefined || row.who === filters.who) &&
        (filters.since === undefined || row.at >= filters.since) &&
        (filters.until === undefined || row.at < filters.until)
    );
}

/** The fields that have a value. */
function defined<T extends Record<string, unknown>>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
    return Object.fromEntries(Object.entries(value).filter(([, each]) => each !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}
