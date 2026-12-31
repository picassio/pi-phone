// Feeds as folded deltas (PP-728, after Chord's watches and followed members, its design §11): what the server sends a
// tab of a list it follows (the session list, the subagents board, Running now) is what changed since what that tab has,
// not the whole. A feed is a few named parts, each a list of rows with a key of their own (`id`, or as `KEYS` says). The server makes a snapshot of it once a
// beat for everyone who sees the same (`snapshotOf`: each row made JSON once, and the parts that did not change kept as
// they were) and, for each snapshot tabs have, the update to the new one once (`updateOf`): the rows that changed, and
// the order when it changed. Several changes within one beat are one update; a tab that was away gets everything it
// missed folded into one. One module for both sides, as `work.js` is: the server makes snapshots and updates
// (`src/server/feeds.ts`), the page applies them (`applyFeed`), so both read one format.
//
// On the wire: `{ rev, whole: { part: rows } }` (a tab that has nothing of it yet), `{ rev, base, parts: { part: { set,
// order? } } }` (what changed since `base`, the rev the tab has: `set` the rows new or changed, `order` every row's id in
// order when a row came, went or moved), or `{ rev, held: true }` (the tab has `rev` already, from its last connection).

/** Each snapshot's number: from the clock, so a server started again never reuses one a tab still holds. */
let lastRev = Date.now();

/** The field that tells a part's rows apart, where it is not `id`: a subagent's session is its `id`, its own conversation its key. */
const KEYS = { subagents: "conversationId" };

/** A row's key in the part `name`. */
export const keyOf = (name, row) => row[KEYS[name] ?? "id"];

/** A part of a feed: its rows' keys in order, and each row and its JSON by key. Never changed once made. */
function partOf(name, rows, before) {
    const keys = new Array(rows.length);
    const json = new Map();
    const byKey = new Map();
    let size = 0;
    let same = before !== undefined && before.keys.length === rows.length;

    for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        const key = keyOf(name, row);
        const text = JSON.stringify(row);

        if (json.has(key)) {
            throw new Error(`A feed's rows each have their own key: ${JSON.stringify(key)} came twice in ${name}.`);
        }

        keys[index] = key;
        json.set(key, text);
        byKey.set(key, row);
        size += text.length + 1;

        if (same && (before.keys[index] !== key || before.json.get(key) !== text)) {
            same = false;
        }
    }

    return same ? before : { keys, json, rows: byKey, size };
}

/**
 * The feed now, as `{ rev, parts }`, from its parts' rows (`{ sessions: [...] }`): `had` itself when nothing in it
 * changed (so tabs that have it get nothing), else a new snapshot that keeps each part of `had` that did not change.
 */
export function snapshotOf(parts, had) {
    const made = {};
    let same = had !== undefined && Object.keys(had.parts).length === Object.keys(parts).length;

    for (const [name, rows] of Object.entries(parts)) {
        const before = had?.parts[name];
        const part = partOf(name, rows, before);

        made[name] = part;
        same &&= part === before;
    }

    return same ? had : { rev: ++lastRev, parts: made };
}

/** How many rows a snapshot made JSON: the work of a beat that changed something. */
export const rowsOf = (snapshot) => Object.values(snapshot.parts).reduce((sum, part) => sum + part.keys.length, 0);

const wholeJson = (part) => `[${part.keys.map((key) => part.json.get(key)).join(",")}]`;

function whole(now) {
    const payload = { rev: now.rev, whole: {} };
    const texts = [];

    for (const [name, part] of Object.entries(now.parts)) {
        payload.whole[name] = part.keys.map((key) => part.rows.get(key));
        texts.push(`${JSON.stringify(name)}:${wholeJson(part)}`);
    }

    return { kind: "whole", payload, json: `{"rev":${now.rev},"whole":{${texts.join(",")}}}` };
}

const sameKeys = (left, right) => left.length === right.length && left.every((key, index) => key === right[index]);

/**
 * What goes to a tab that has `had` (undefined: nothing of it yet) so it has `now`: `{ kind, payload, json }`, the whole
 * (`kind` "whole") or what changed ("delta"; the whole instead when that would be as large), or null when it has it.
 */
export function updateOf(had, now) {
    if (had === now) {
        return null;
    }

    if (had === undefined) {
        return whole(now);
    }

    const payload = { rev: now.rev, base: had.rev, parts: {} };
    const texts = [];
    let size = 0;
    let wholeSize = 0;

    for (const [name, part] of Object.entries(now.parts)) {
        const before = had.parts[name];

        wholeSize += part.size;

        if (before === part) {
            continue;
        }

        const set = [];
        const setJson = [];

        for (const key of part.keys) {
            const text = part.json.get(key);

            if (before?.json.get(key) !== text) {
                set.push(part.rows.get(key));
                setJson.push(text);
                size += text.length + 1;
            }
        }

        const order = before !== undefined && sameKeys(before.keys, part.keys) ? undefined : part.keys;
        const orderJson = order === undefined ? "" : `,"order":${JSON.stringify(order)}`;

        size += orderJson.length;
        payload.parts[name] = order === undefined ? { set } : { set, order };
        texts.push(`${JSON.stringify(name)}:{"set":[${setJson.join(",")}]${orderJson}}`);
    }

    // A part it had that is gone now, or a delta as large as the whole: the whole, which is simpler to take.
    if (Object.keys(had.parts).some((name) => now.parts[name] === undefined) || size >= wholeSize) {
        return whole(now);
    }

    return { kind: "delta", payload, json: `{"rev":${now.rev},"base":${had.rev},"parts":{${texts.join(",")}}}` };
}

/** The update for a tab that holds `now` already, from its last connection: nothing to take but the number. */
export function heldOf(now) {
    const payload = { rev: now.rev, held: true };

    return { kind: "held", payload, json: JSON.stringify(payload) };
}

/** A delta that does not follow from what the tab has (`base` is not its rev): it reads the whole again. */
export class FeedGap extends Error {}

/**
 * What a tab has of a feed (`{ rev, parts: { part: rows } }`, or null for nothing yet) after `payload`. Rows that did
 * not change keep their objects, so what draws them does not draw again. Throws `FeedGap` when the delta is not from
 * what it has.
 */
export function applyFeed(kept, payload) {
    if (payload.whole !== undefined) {
        return { rev: payload.rev, parts: payload.whole };
    }

    if (payload.held === true) {
        if (kept === null) {
            throw new FeedGap(`A feed held at ${payload.rev}, but this tab has none.`);
        }

        return { rev: payload.rev, parts: kept.parts };
    }

    if (kept === null || kept.rev !== payload.base) {
        throw new FeedGap(`A feed's change from ${payload.base}, but this tab has ${kept === null ? "none" : kept.rev}.`);
    }

    const parts = { ...kept.parts };

    for (const [name, change] of Object.entries(payload.parts)) {
        const rows = kept.parts[name] ?? [];
        const byKey = new Map(rows.map((row) => [keyOf(name, row), row]));

        for (const row of change.set) {
            byKey.set(keyOf(name, row), row);
        }

        parts[name] = (change.order ?? rows.map((row) => keyOf(name, row))).map((key) => {
            const row = byKey.get(key);

            if (row === undefined) {
                throw new FeedGap(`A feed's order names ${JSON.stringify(key)}, which this tab does not have.`);
            }

            return row;
        });
    }

    return { rev: payload.rev, parts };
}
