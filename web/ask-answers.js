// Unsent answers on an ask card (`host.ask`), kept in this browser for the person who may answer it, so a switch to
// another session, a reload, or a server restart brings them back until Send or Decline (PP-487, from pi-pocket 0.28.0:
// #282 by @vitalNohj, with Tanner Middleton's follow-ups). A secret field is never kept: it is typed again. Kept by
// person and session, each under its ask: its id and its call (or the time it asked, with no call). An id is unique only
// while it waits, so a later ask with the same id is another; the same call asking again, as after a restart, is the
// same ask. What belongs to an ask the server no longer lists goes as soon as the server's view of its session shows,
// and all of it at sign-out. No imports, so Node tests it.

const PREFIX = "pocket.ask.";

/** The ask an approval is, for its kept answers. */
export const askEntry = (approval) => `${approval.id}@${approval.callId ?? approval.createdAt}`;

const keyOf = (person, conversationId) => `${PREFIX}${person}.${conversationId}`;

function read(storage, key) {
    try {
        const saved = JSON.parse(storage.getItem(key) ?? "null");

        return typeof saved === "object" && saved !== null && !Array.isArray(saved) ? saved : {};
    } catch {
        return {};
    }
}

/**
 * The answers `person` kept in the session of `approval`, by ask, with `change` made to this ask's (`undefined` leaves
 * them, `null` drops them). `waiting`: the approvals the server's view of that session lists now, whose asks alone keep
 * their answers; undefined while it is not known (another session shows), when nothing else goes.
 */
export function keptAsks(person, approval, waiting, change, storage = localStorage) {
    const key = keyOf(person, approval.conversationId);
    const all = read(storage, key);
    const live = waiting === undefined ? undefined : new Set(waiting.map(askEntry));
    const kept = Object.fromEntries(Object.entries(all).filter(([entry]) => live === undefined || live.has(entry)));

    if (change === null) {
        delete kept[askEntry(approval)];
    } else if (change !== undefined) {
        kept[askEntry(approval)] = change;
    }

    if (JSON.stringify(kept) !== JSON.stringify(all)) {
        try {
            if (Object.keys(kept).length === 0) {
                storage.removeItem(key);
            } else {
                storage.setItem(key, JSON.stringify(kept));
            }
        } catch {
            // Storage full or refused: the answers last only while the card shows.
        }
    }

    return kept;
}

/** What a card keeps of `values`: each field's text, a secret's as nothing; null when nothing is typed. */
export function toKeep(form, values) {
    const kept = Object.fromEntries(form.fields.map((field) => [field.name, field.secret ? "" : (values[field.name] ?? "")]));

    return Object.values(kept).some((value) => value !== "") ? kept : null;
}

/** The values kept for `form`, or null when what was kept does not fit it (another form, broken). A secret starts empty. */
export function keptValues(form, saved) {
    if (typeof saved !== "object" || saved === null || Array.isArray(saved)) {
        return null;
    }

    const values = {};

    for (const field of form.fields) {
        const value = saved[field.name];

        if (typeof value !== "string") {
            return null;
        }

        values[field.name] = field.secret ? "" : value;
    }

    return values;
}

/** Sign-out: every person's kept answers go from this browser. */
export function forgetAsks(storage = localStorage) {
    const keys = [];

    for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);

        if (key?.startsWith(PREFIX)) {
            keys.push(key);
        }
    }

    for (const key of keys) {
        storage.removeItem(key);
    }
}
