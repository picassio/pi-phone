/**
 * The Grid: the sessions you put on it as cards on an endless plane, with Kuro's faces, the lines between them and their
 * subagents, after Kurowire.
 *
 * A drop-in that comes with pi-phone (PP-701, epic PP-700; the owner's form WiFFGQYb), written against the drop-in API
 * alone (PP-706): `host.sessions` for the sessions and what joins them, `host.data` for where each person put the cards
 * of each grid. One grid per board and one for the rest; a session is on one grid at most, and only what the person put
 * there. Its browser part (`grid/`) draws it; Pi reads and arranges it with `grid_view` and `grid_place`.
 */
import { arr, num, obj, opt, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { applyOps, cardsOf, checkOps, LOOSE, linesOf, membersOf, moodOf, PLACE, placesOf, type Entry, type Spots } from "./grid/model.js";
import { createWatches } from "./grid/watches.js";

export const pocketApi = 2;

/** The parts of the host this drop-in uses. */
type Source = number | { person: string };
type Host = {
    sessions: {
        list(source: Source, options: { scope?: string | readonly number[] }): Entry[];
        on(source: Source, event: "changed" | "removed" | "sent", run: (value: unknown) => void): () => void;
        relations(source: Source): { links: unknown[]; sends: { from: number; to: number; at: number }[] };
        lastLines(source: Source, ids: readonly number[]): Promise<Record<string, string>>;
    };
    data: { get(person: string, key: string): unknown; set(person: string, key: string, value: unknown): void };
    requesterOf(conversationId: unknown): string | undefined;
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
/** A card's size, in grid units (`grid/geometry.js` CARD). */
const CARD = { w: 240, h: 140 };

const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });

export default function createGrid(host: Host, web: Web) {
    // Everyone who may see sessions sees their own grids; only those who steer change them (the routes check).
    web.client("grid", { access: "view" });

    const spotsOf = (person: string): Spots => (host.data.get(person, SPOTS) as Spots | undefined) ?? {};
    /** Change a person's grids: only cards of sessions (and subagents) they may see, one grid a session at most. */
    const change = (person: string, ops: unknown): Spots => {
        const checked = checkOps(ops);
        const entries = host.sessions.list({ person }, {});
        const ids = new Set(entries.map((entry) => entry.id));
        const unknown = checked.flatMap((op) => (op.put ?? []).map((put) => put.id)).find((id) => !ids.has(Number(id.slice(1))));

        if (unknown !== undefined) {
            throw new Error(`There is no session or subagent ${unknown} that you may see.`);
        }

        // What is gone (removed sessions) leaves as anything changes.
        const kept = Object.fromEntries(
            Object.entries(applyOps(spotsOf(person), checked)).map(([place, spots]) => [place, Object.fromEntries(Object.entries(spots).filter(([id]) => ids.has(Number(id.slice(1)))))]),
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

    web.route("GET", "view", (request) => {
        const person = request.user.id;

        return { entries: host.sessions.list({ person }, {}), spots: spotsOf(person), sends: host.sessions.relations({ person }).sends };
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

    // A person hears their sessions change only while one of their tabs shows the Grid (PP-711: each listener reads every
    // session at each beat of the list): what changed, what went, and each message. A page watches as it opens and every
    // half minute after, and unwatches as it closes; a tab that went without a word is let go (`grid/watches.js`).
    const watches = createWatches((person) => [
        host.sessions.on({ person }, "changed", (entry) => web.send("changed", entry, { to: person })),
        host.sessions.on({ person }, "removed", (gone) => web.send("removed", gone, { to: person })),
        host.sessions.on({ person }, "sent", (send) => web.send("sent", send, { to: person })),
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
            const cards = cardsOf(entries, membersOf(spots), { now: Date.now() });
            const lines = linesOf(cards, host.sessions.relations(api.conversationId as number).sends);
            const rows = cards.map((card) => {
                const spot = spots[card.id];

                return `${card.id} ${card.entry.kind === "subagent" ? `subagent of #${card.entry.parent}` : `#${card.entry.id}`} "${card.entry.title.slice(0, 60)}" · ${card.entry.state} (Kuro ${moodOf(card.entry)})${card.entry.processes === undefined ? "" : ` · ${card.entry.processes.count} left running${card.entry.processes.ports.length === 0 ? "" : ` on ${card.entry.processes.ports.map((port) => `:${port}`).join(" ")}`}`} · ${spot === undefined ? "not placed yet" : `x ${spot.x} y ${spot.y}`}`;
            });

            return reply(
                [
                    `Grid ${args.place}${args.place === LOOSE ? " (sessions in no board)" : ""}: ${cards.length} cards; places in grid units, a card is ${CARD.w}×${CARD.h}.`,
                    ...(rows.length === 0 ? ["No cards: nothing is on it until it is put there (grid_place)."] : rows),
                    lines.length === 0 ? "No lines." : `Lines: ${lines.map((line) => `${line.from} → ${line.to} (${line.kind})`).join("; ")}.`,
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
