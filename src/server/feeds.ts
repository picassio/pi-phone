/**
 * Feeds only while followed, as folded deltas (PP-728, epic PP-716, after Chord's design §11, "Followed members and
 * demand" and its watches that fold while the receiver is busy; the Grid proved both, PP-715). A tab follows a feed by
 * holding its reference (`feed:<name>`, `references.ts`): named as it connects (`f`), and with each list of what it shows
 * after (`POST /api/references`, `feeds`). A feed goes only to the tabs that hold it, and its work runs only while one
 * does. What goes is what changed since what each tab has (`web/feed.js`): made once for all the tabs that have the
 * same, and one update a beat however many changes came in it. A new connection reads the whole once, or nothing when it
 * names the snapshot it holds (`sl`).
 */
import { type FeedRow, type FeedSnapshot, heldOf, snapshotOf, updateOf } from "../../web/feed.js";
import type { Client } from "./room.ts";
import { countWork } from "./work.ts";

export { snapshotOf, type FeedRow, type FeedSnapshot };

/**
 * What tabs understand feeds as folded deltas (`PROTOCOL` in `web/store.js`), and name the feeds they follow. Older code
 * follows the session list always, and gets it whole.
 */
export const FEED_PROTOCOL = 6;

/** The feeds a tab may follow: the session list (while it is in sight), Running now (while its sheet is open). */
export const FEEDS = ["sessions", "running"] as const;
export type FeedName = (typeof FEEDS)[number];
export const FEED_PREFIX = "feed:";
export const feedRef = (name: FeedName): string => `${FEED_PREFIX}${name}`;

/** Whether `name` is a feed a tab may follow. */
export const isFeed = (name: string): name is FeedName => (FEEDS as readonly string[]).includes(name);

/** The feeds named in a connection's `f` (comma-separated), as references: unknown names are not followed. */
export function feedsOf(named: string | null): string[] {
    return (named ?? "")
        .split(",")
        .filter(isFeed)
        .map((name) => feedRef(name));
}

/**
 * Send each of `clients` the feed `event` as `now`: what changed since what it has, or the whole when it has none. Tabs
 * that have the same get one update made once. `held`: the tab holds `now` already, from its last connection.
 */
export function sendFeed(event: string, clients: Iterable<Client>, now: FeedSnapshot, held?: (client: Client) => boolean): void {
    const made = new Map<FeedSnapshot | undefined, ReturnType<typeof updateOf>>();

    for (const client of clients) {
        const feeds = (client.feeds ??= new Map());
        const had = feeds.get(event);
        let update: ReturnType<typeof updateOf>;

        if (had === undefined && held?.(client) === true) {
            update = heldOf(now);
        } else {
            if (!made.has(had)) {
                const next = updateOf(had, now);

                if (next !== null) {
                    countWork(`encode:${event}`);
                }

                made.set(had, next);
            }

            update = made.get(had)!;
        }

        feeds.set(event, now);

        if (update !== null) {
            countWork(`send:${event}`);
            countWork(`${update.kind}:${event}`);
            countWork(`bytes:${event}`, update.json.length);
            client.send(event, update.payload, update.json);
        }
    }
}

/** A tab stopped showing the feed and dropped what it had: its next one is the whole. */
export function forgetFeed(client: Client, event: string): void {
    client.feeds?.delete(event);
}
