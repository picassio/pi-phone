// Unsent answers on an ask card (`host.ask`), kept in this browser for the person who may answer it, so a switch to
// another session, a reload, or a server restart brings them back until Send or Decline (PP-487, from pi-pocket 0.28.0:
// #282 by @vitalNohj, with Tanner Middleton's follow-ups). A secret field is never kept: it is typed again. Kept by
// person and session, each under its ask: its id and its call (or the time it asked, with no call). An id is unique only
// while it waits, so a later ask with the same id is another; the same call asking again, as after a restart, is the
// same ask.
//
// They go only when the ask surely ended: sent or declined on this card, its call answered or declined by someone (the
// session's decisions), its call ended (its result in the transcript: answered, stopped, interrupted), or sign-out. A
// view of the session without the card says nothing: after a restart the server's first view comes before the tool,
// run again, asks again. What no sign ever ends (an ask with no call, a session never opened again) goes once nobody
// saw it for a day. No imports, so Node tests it.

const PREFIX = "pocket.ask.";
/** How long answers nobody saw are kept: no sign that their ask ended came in that time. */
export const ORPHAN_MS = 24 * 60 * 60 * 1000;

/** The ask an approval is, for its kept answers. */
export const askEntry = (approval) => `${approval.id}@${approval.callId ?? approval.createdAt}`;

const keyOf = (person, conversationId) => `${PREFIX}${person}.${conversationId}`;

/** One ask's kept answers: the values, its call, when the server asked it, and when this browser last saw them. */
const isEntry = (saved) =>
    typeof saved === "object" &&
    saved !== null &&
    typeof saved.values === "object" &&
    saved.values !== null &&
    !Array.isArray(saved.values) &&
    typeof saved.at === "number" &&
    typeof saved.asked === "number" &&
    (saved.call === undefined || typeof saved.call === "string");

function read(storage, key) {
    try {
        const saved = JSON.parse(storage.getItem(key) ?? "null");

        return typeof saved === "object" && saved !== null && !Array.isArray(saved) ? saved : {};
    } catch {
        return {};
    }
}

function write(storage, key, before, kept) {
    if (JSON.stringify(kept) === JSON.stringify(before)) {
        return;
    }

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

/**
 * Whether kept answers belong to an ask that surely ended, or that nobody saw for a day. `decisions`: the session's, by
 * call; `ended`: whether a call has its result in the transcript.
 */
function over(saved, { decisions, ended }, now) {
    if (!isEntry(saved) || now - saved.at > ORPHAN_MS) {
        return true;
    }

    if (saved.call === undefined) {
        return false;
    }

    const decision = decisions?.[saved.call];

    // Answered or declined since the server asked it: by someone else, or here in a tab that did not keep the answers.
    return (decision?.ask === true && decision.at >= saved.asked) || ended(saved.call);
}

/**
 * The answers `person` kept in the session of `approval`, by ask, with `change` made to this ask's (`undefined` leaves
 * them, only marking them seen, `null` drops them).
 */
export function keptAsks(person, approval, change, storage = localStorage, now = Date.now()) {
    const key = keyOf(person, approval.conversationId);
    const all = read(storage, key);
    const kept = { ...all };
    const entry = askEntry(approval);

    if (change === null) {
        delete kept[entry];
    } else if (change !== undefined) {
        kept[entry] = {
            values: change,
            ...(approval.callId === undefined ? {} : { call: approval.callId }),
            asked: approval.createdAt,
            at: now,
        };
    } else if (isEntry(kept[entry])) {
        kept[entry] = { ...kept[entry], at: now };
    }

    write(storage, key, all, kept);

    return kept;
}

/**
 * The asks of `conversationId` that surely ended lose their kept answers, and so does what nobody saw for a day.
 * `decisions`: the session's view's, by call; `ended(callId)`: whether that call's result is in the transcript.
 */
export function settleAsks(person, conversationId, { decisions, ended = () => false }, storage = localStorage, now = Date.now()) {
    const key = keyOf(person, conversationId);

    if (storage.getItem(key) === null) {
        return;
    }

    const all = read(storage, key);

    write(storage, key, all, Object.fromEntries(Object.entries(all).filter(([, saved]) => !over(saved, { decisions, ended }, now))));
}

/** What nobody saw for a day goes, in every session and for everyone in this browser: no view of theirs may come again. */
export function sweepAsks(storage = localStorage, now = Date.now()) {
    for (const key of askKeys(storage)) {
        const all = read(storage, key);

        write(storage, key, all, Object.fromEntries(Object.entries(all).filter(([, saved]) => isEntry(saved) && now - saved.at <= ORPHAN_MS)));
    }
}

/** What a card keeps of `values`: each field's text, a secret's as nothing; null when nothing is typed. */
export function toKeep(form, values) {
    const kept = Object.fromEntries(form.fields.map((field) => [field.name, field.secret ? "" : (values[field.name] ?? "")]));

    return Object.values(kept).some((value) => value !== "") ? kept : null;
}

/** The values kept for `form`, or null when what was kept does not fit it (another form, broken). A secret starts empty. */
export function keptValues(form, saved) {
    if (!isEntry(saved)) {
        return null;
    }

    const values = {};

    for (const field of form.fields) {
        const value = saved.values[field.name];

        if (typeof value !== "string") {
            return null;
        }

        values[field.name] = field.secret ? "" : value;
    }

    return values;
}

function askKeys(storage) {
    const keys = [];

    for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);

        if (key?.startsWith(PREFIX)) {
            keys.push(key);
        }
    }

    return keys;
}

/** Sign-out: every person's kept answers go from this browser. */
export function forgetAsks(storage = localStorage) {
    for (const key of askKeys(storage)) {
        storage.removeItem(key);
    }
}
