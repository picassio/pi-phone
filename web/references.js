// What this tab shows, told to the server (PP-732, presence from references): the page over the conversation, as
// `page:<module>:<id>`. The server knows the session (the connection's own) and the subagents board (`peeks.js`
// `setBoard`) already. It holds the page until this tab says another or its link drops; drop-ins that follow their pages
// (`web.follow`, the Grid) run their work for the person meanwhile. Each connection starts holding nothing (a session
// switch reconnects, as does a restart or a network change): the list goes again on each, and once it is held on a
// connection after another, `pocket.onConnect` tells the pages to read again what they missed while the link was down.
import { api, store } from "./store.js";

/** As the server takes them (`REFERENCE` in `src/server/references.ts`). */
const REFERENCE = /^page:[A-Za-z0-9_./:-]{1,155}$/;
/** Waits before trying again after a failure, longer each time. */
const RETRY_MS = [1000, 3000, 10000, 30000];

/** The page references the tab holds now, from what it shows. */
export function pageReferences(state) {
    const page = state.board ? null : state.page;
    const ref = page === null || page === undefined ? undefined : `page:${page.module}:${page.id}`;

    return ref !== undefined && REFERENCE.test(ref) ? [ref] : [];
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

function send() {
    clearTimeout(retry);

    const { streamId } = store.state;

    if (!streamId) {
        return;
    }

    const refs = pageReferences(store.state);
    const key = `${streamId}:${refs.join(",")}`;

    if (key === sentKey) {
        return;
    }

    // A new connection holds nothing: none to hold needs nothing sent, but it is a connection all the same.
    const fresh = !sentKey?.startsWith(`${streamId}:`);

    sentKey = key;

    if (refs.length === 0 && fresh) {
        heldOn = streamId;

        return;
    }

    api("references", { connection: streamId, seq: ++seq, refs }).then(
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

store.subscribe((state) => {
    const key = `${state.streamId}:${pageReferences(state).join(",")}`;

    if (key !== last) {
        last = key;
        send();
    }
});
