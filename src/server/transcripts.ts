/**
 * A conversation's stored history, as people read it: single entries (its own, or ones a fork inherited), the images
 * in them, what came before the active context, and the whole session as Markdown.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
    ConversationId,
    ConversationRecord,
    Cursor,
    EntryId,
    EntryRecord,
} from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";
import { AuthorsDoc } from "./docs.ts";
import { transcriptMarkdown } from "./export.ts";
import { isMediaPart, isPicturePart } from "./media-store.ts";
import { homePath } from "./paths.ts";
import { type ClientEntry, projectEntry } from "./projection.ts";
import { countWork } from "./work.ts";

const context = BACKGROUND_CONTEXT;

/**
 * How many entries `entriesAfter` reads at once before the loop serves others, as a room reads its transcript (`READ_PAGE`
 * in `room.ts`): a page of long entries takes about 10 ms on the devbox.
 */
const READ_PAGE = 64;

export class Transcripts {
    readonly #app: PocketApp;

    constructor(app: PocketApp) {
        this.#app = app;
    }

    /** An image part of a stored message: a pasted image, or an image a tool returned. */
    async entryImage(
        id: ConversationId,
        entryId: number,
        index: number,
    ): Promise<{ mimeType: string; data: Buffer } | undefined> {
        if (!Number.isInteger(entryId) || !Number.isInteger(index) || index < 0) {
            return undefined;
        }

        const entry = await this.visibleEntry(id, entryId);

        if (entry === undefined) {
            return undefined;
        }

        const content = (entry.model?.[0] as { content?: unknown } | undefined)?.content;

        if (!Array.isArray(content)) {
            return undefined;
        }

        const part = (content as { type?: string; data?: unknown; mimeType?: unknown }[]).filter(isPicturePart)[index];

        // A picture kept as a file (PP-587): from the phone's folders or its machine, checked by its SHA-256. Who may see
        // the session sees it; the route never takes a path, a hash or a machine from the browser: the entry names them.
        if (isMediaPart(part)) {
            const got = await this.#app.media.load(part.pocketMedia);

            return "data" in got ? { mimeType: part.pocketMedia.mimeType, data: Buffer.from(got.data, "base64") } : undefined;
        }

        if (typeof part?.data !== "string" || typeof part.mimeType !== "string") {
            return undefined;
        }

        return { mimeType: part.mimeType, data: Buffer.from(part.data, "base64") };
    }

    async fullEntry(id: ConversationId, entryId: number): Promise<ClientEntry | undefined> {
        const entry = await this.visibleEntry(id, entryId);

        return entry === undefined ? undefined : projectEntry(entry, true);
    }

    /**
     * An entry of a conversation's history: its own, or one it inherited as a fork (the fork's parent's entries up to
     * the fork point, and so on up the line). Undefined for an entry of any other conversation.
     */
    async visibleEntry(id: ConversationId, entryId: number): Promise<EntryRecord | undefined> {
        if (!Number.isInteger(entryId)) {
            return undefined;
        }

        return this.#app.harness.commit(async (tx) => {
            const entry = await tx.entry(entryId as unknown as EntryId);

            if (entry === undefined) {
                return undefined;
            }

            // Walk up the forks: each one inherits its parent's entries through `parent.at`, and no later ones.
            let conversation = id;
            let through = Number.POSITIVE_INFINITY;

            for (;;) {
                if (entry.conversationId === conversation) {
                    return entryId <= through ? entry : undefined;
                }

                const parent: ConversationRecord["parent"] = (await tx.conversation(conversation))
                    ?.parent;

                if (parent === undefined) {
                    return undefined;
                }

                through = Math.min(through, parent.at as unknown as number);
                conversation = parent.conversationId;
            }
        }, context);
    }

    /** Entries before the active context: what compaction or a reset hid from the model. Oldest first. */
    async history(id: ConversationId, before: number, limit = 400): Promise<ClientEntry[]> {
        const conversation = await this.#app.conversation(id);
        const out: ClientEntry[] = [];
        let cursor: Cursor | undefined;

        do {
            const page = await conversation.entries(
                { maxEntryId: (before - 1) as unknown as EntryId },
                256,
                cursor,
                context,
            );

            for (const entry of page.items) {
                const projected = projectEntry(entry);

                if (projected !== undefined) {
                    out.push(projected);
                }
            }

            cursor = page.next;
        } while (cursor !== undefined && out.length < limit);

        return out.slice(0, limit).reverse();
    }

    /**
     * The entries around one of a conversation's history, oldest first, as browsers get them: where a summary's `e#id`
     * (Total Recall, PP-651) or a jump to a message leads when it is not in the transcript the tab shows. Undefined for
     * an entry the conversation does not see.
     */
    async around(id: ConversationId, entryId: number, before = 6, after = 12): Promise<ClientEntry[] | undefined> {
        if ((await this.visibleEntry(id, entryId)) === undefined) {
            return undefined;
        }

        const conversation = await this.#app.conversation(id);
        const read = async (query: { minEntryId?: EntryId; maxEntryId?: EntryId; order: "ascending" | "descending" }, want: number) => {
            const out: ClientEntry[] = [];
            let cursor: Cursor | undefined;

            do {
                const page = await conversation.entries(query, READ_PAGE, cursor, context);

                for (const entry of page.items) {
                    const projected = projectEntry(entry);

                    if (projected !== undefined && out.length < want) {
                        out.push(projected);
                    }
                }

                cursor = out.length < want ? page.next : undefined;
            } while (cursor !== undefined);

            return out;
        };
        const older = await read({ maxEntryId: entryId as unknown as EntryId, order: "descending" }, before + 1);
        const newer = await read({ minEntryId: (entryId + 1) as unknown as EntryId, order: "ascending" }, after);

        return [...older.reverse(), ...newer];
    }

    /** A conversation's whole history, oldest first, as browsers get it (`full`: nothing clipped). */
    async allEntries(id: ConversationId, full: boolean): Promise<ClientEntry[]> {
        return (await this.entriesAfter(id, 0, full)).entries;
    }

    /**
     * The entries of a conversation's history newer than `after`, oldest first, as browsers get them (or what `keep` keeps
     * of each, so a long history is not held whole), and the newest id read (`after` when there is none). Entries never
     * change, and a later one has a larger id, inherited ones too: read newest first, a page at a time, entries written
     * meanwhile are past the first page, so not read, nor counted in `last`.
     *
     * The loop is free for others between pages: Pi Durable reads its SQLite at once, and the whole history of a session
     * of months (40,000 entries, 190 MB) held the server's loop 0.7 s on the devbox and 7.5 s on the owner's phone, as
     * Changes read it (PP-608).
     */
    async entriesAfter(
        id: ConversationId,
        after: number,
        full: boolean,
        keep: (entry: ClientEntry) => ClientEntry | undefined = (entry) => entry,
    ): Promise<{ entries: ClientEntry[]; last: number }> {
        const conversation = await this.#app.conversation(id);
        const query = after > 0 ? { minEntryId: (after + 1) as unknown as EntryId } : {};
        const entries: ClientEntry[] = [];
        let last = after;
        let cursor: Cursor | undefined;

        do {
            const page = await conversation.entries(query, READ_PAGE, cursor, context);

            countWork("history.page");
            countWork("history.entries", page.items.length);

            for (const entry of page.items) {
                last = Math.max(last, entry.id as unknown as number);
                const projected = projectEntry(entry, full);
                const kept = projected === undefined ? undefined : keep(projected);

                if (kept !== undefined) {
                    entries.push(kept);
                }
            }

            cursor = page.next;

            if (cursor !== undefined) {
                await new Promise((resolve) => setImmediate(resolve));
            }
        } while (cursor !== undefined);

        return { entries: entries.reverse(), last };
    }

    /** A session as a Markdown file: its whole history, with who wrote what. */
    async exportMarkdown(
        id: ConversationId,
        user: User,
    ): Promise<{ filename: string; markdown: string }> {
        this.#app.requireSee(user, id);
        const entries = await this.allEntries(id, true);
        const authors: Record<number, string> = {};

        for (const [entryId, userId] of Object.entries(
            (await this.#app.harness.snapshot(AuthorsDoc, id, context))?.entries ?? {},
        )) {
            authors[Number(entryId)] = this.#app.config.userById(userId)?.name ?? this.#app.config.former[userId] ?? "Someone";
        }

        const agent = await this.#app.agentState(id);
        const title = await this.#app.conversationTitle(id);
        const markdown = transcriptMarkdown({
            title,
            cwd: homePath(this.#app.cwdOf(id)),
            ...(agent?.model === undefined
                ? {}
                : { model: `${agent.model.provider}/${agent.model.modelId}` }),
            exportedAt: new Date(),
            entries,
            authors,
        });

        countWork("export.build");
        countWork("export.entries", entries.length);
        countWork("export.chars", markdown.length);
        const slug =
            title
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-+|-+$/g, "")
                .slice(0, 60) || "session";

        return { filename: `${slug}.md`, markdown };
    }
}
