// Sessions' conversations in cards (PP-712: the Grid's large cards, through `pocket.useTalk`). A card that shows a
// session's conversation wants it while it is drawn; once the wanted ones settle, the tab tells the server which
// (`POST /api/talks`, as peek tiles do with theirs), and each gets `talk` events: its newest items (what a person and Pi
// wrote, with times, Pi's steps between them) and what Pi writes now, at most once a second, the items only when they
// changed. A hidden tab wants none until it shows again. What a card last got stays for when it comes back into sight.
import { useEffect, useState } from "preact/hooks";
import { api, onTalk, store } from "./store.js";

/** As many as the server keeps live for a tab (`MAX_TALKS`). */
const MAX = 12;
/** How long the wanted ones must stay before the server hears of them: a card flown past is not read. */
const SETTLE_MS = 250;
/** Waits before sending the list again after a send failed, growing with each failure. */
const RETRY_MS = [1000, 3000, 10_000];
/** Conversations kept for cards that went out of sight, newest last: they show at once when they come back. */
const KEEP = 40;

/** How many cards want each session now. */
const wanted = new Map();
/** Each session's conversation as last heard. */
const talks = new Map();
/** Who hears each session's. */
const listeners = new Map();
let settleTimer = 0;
let sentKey = null;
let lastStream;
let seq = 0;
let failures = 0;

onTalk((data) => {
    const id = Number(data.conversationId);
    const was = talks.get(id);
    // An update without items keeps the items it had: only what Pi writes now changed.
    const next = data.items === undefined ? (was === undefined ? undefined : { ...was, live: data.live }) : { items: data.items, start: data.start === true, live: data.live };

    if (next === undefined) {
        return;
    }

    talks.delete(id);
    talks.set(id, next);

    for (const [old] of talks) {
        if (talks.size <= KEEP) {
            break;
        }

        if (!wanted.has(old)) {
            talks.delete(old);
        }
    }

    for (const listener of listeners.get(id) ?? []) {
        listener(next);
    }
});

const ids = () => (document.visibilityState === "hidden" ? [] : [...wanted.keys()].slice(0, MAX));

function settle(delay = SETTLE_MS) {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(send, delay);
}

function send() {
    const { server, streamId } = store.state;

    if (server?.talks !== true || !streamId) {
        return;
    }

    const list = ids();
    const key = `${streamId}:${list.join(",")}`;

    if (key === sentKey) {
        return;
    }

    // A connection starts without a list: nothing wanted yet needs nothing sent.
    if (list.length === 0 && !sentKey?.startsWith(`${streamId}:`)) {
        sentKey = key;

        return;
    }

    sentKey = key;
    api("talks", { connection: streamId, seq: ++seq, ids: list }).then(
        () => {
            failures = 0;
        },
        () => {
            sentKey = null;
            settle(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
        },
    );
}

// Each connection starts without a list (a session switch reconnects, as does a restart): say it again.
store.subscribe((state) => {
    if (state.streamId !== lastStream) {
        lastStream = state.streamId;
        settle(0);
    }
});

document.addEventListener("visibilitychange", () => settle(document.visibilityState === "hidden" ? 0 : SETTLE_MS));

/**
 * A session's conversation, as a card shows it, while the component that asks is drawn: `{ items, start, live }`, or
 * null until it comes (or where the server sends none). `id`: a session's or a subagent's; none (null) wants nothing.
 */
export function useTalk(id) {
    const valid = Number.isSafeInteger(id) && id > 0;
    const [talk, setTalk] = useState(() => (valid ? (talks.get(id) ?? null) : null));

    useEffect(() => {
        if (!valid) {
            setTalk(null);

            return undefined;
        }

        const hear = (next) => setTalk(next);
        const mine = listeners.get(id) ?? new Set();

        mine.add(hear);
        listeners.set(id, mine);
        wanted.set(id, (wanted.get(id) ?? 0) + 1);
        setTalk(talks.get(id) ?? null);
        settle();

        return () => {
            mine.delete(hear);

            if (mine.size === 0) {
                listeners.delete(id);
            }

            const left = (wanted.get(id) ?? 1) - 1;

            left > 0 ? wanted.set(id, left) : wanted.delete(id);
            settle();
        };
    }, [id]);

    return talk;
}
