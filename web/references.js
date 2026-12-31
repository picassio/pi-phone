// What this tab shows, told to the server (PP-732, presence from references): the page over the conversation, as
// `page:<module>:<id>`, and a module's sheet open over it, as `sheet:<module>:<id>` (PP-728: what a module's events for
// the tabs that show it reach, `web.send(…, { shown: true })`). The server knows the session (the connection's own) and
// the subagents board (`peeks.js` `setBoard`) already. It holds the page until this tab says another or its link drops;
// drop-ins that follow their pages (`web.follow`, the Grid) run their work for the person meanwhile. With them go the
// feeds the tab follows (PP-728, `follows.js`): the session list while in sight, Running now while its sheet is open.
// Each connection starts holding nothing but the feeds it named (`f`; a session switch reconnects, as does a restart or a
// network change): the list goes again on each that differs, and once it is held on a connection after another,
// `pocket.onConnect` tells the pages to read again what they missed while the link was down.
import { followedFeeds } from "./follows.js";
import { api, connectionFeeds, store } from "./store.js";

/** As the server takes them (`REFERENCE` in `src/server/references.ts`). */
const REFERENCE = /^(?:page|sheet):[A-Za-z0-9_./:-]{1,155}$/;
/** Waits before trying again after a failure, longer each time. */
const RETRY_MS = [1000, 3000, 10000, 30000];

/** The page references the tab holds now, from what it shows: its page, and a module's sheet open over it. */
export function pageReferences(state) {
    const page = state.board ? null : state.page;
    const refs = [];

    if (page !== null && page !== undefined) {
        refs.push(`page:${page.module}:${page.id}`);
    }

    if (state.sheet?.type === "ext") {
        refs.push(`sheet:${state.sheet.module}:${state.sheet.sheetId}`);
    }

    return refs.filter((ref) => REFERENCE.test(ref));
}

/** The connection and list last sent, the connection last held on, and what waits to go. */
let sentKey = null;
let heldOn;
let seq = 0;
let failures = 0;
let retry = 0;
const connectListeners = new Set();

/** Run `listener` each time the tab's pages are held again on a new connection, after one before (`pocket.onConnect`). */
export function onConnect(listener) {
    connectListeners.add(listener);

    return () => connectListeners.delete(listener);
}

const keyOf = (streamId, refs, feeds) => `${streamId}:${refs.join(",")}|${feeds.join(",")}`;

function send() {
    clearTimeout(retry);

    const { streamId } = store.state;

    if (!streamId) {
        return;
    }

    const refs = pageReferences(store.state);
    const feeds = followedFeeds(store.state);
    const key = keyOf(streamId, refs, feeds);

    if (key === sentKey) {
        return;
    }

    // A new connection holds nothing but the feeds it named: the same needs nothing sent, but it is a connection all the same.
    const fresh = !sentKey?.startsWith(`${streamId}:`);

    sentKey = key;

    if (fresh && key === keyOf(streamId, [], connectionFeeds())) {
        heldOn = streamId;

        return;
    }

    api("references", { connection: streamId, seq: ++seq, refs, feeds }).then(
        () => {
            failures = 0;

            if (heldOn !== streamId) {
                const again = heldOn !== undefined;

                heldOn = streamId;

                if (again) {
                    for (const listener of [...connectListeners]) {
                        listener();
                    }
                }
            }
        },
        () => {
            // Try again soon: a page the server does not know is open gets nothing it follows.
            sentKey = null;
            retry = setTimeout(send, RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
        },
    );
}

let last;

const changed = () => {
    const state = store.state;
    const key = keyOf(state.streamId, pageReferences(state), followedFeeds(state));

    if (key !== last) {
        last = key;
        send();
    }
};

store.subscribe(changed);
// A tab out of sight follows no feed, and one back in sight follows them again (`follows.js`).
document.addEventListener("visibilitychange", changed);
