// The feeds this tab follows (PP-728, `src/server/feeds.ts`): the server sends a feed only to the tabs that follow it,
// and works it out only while one does. The session list while the tab is in sight (everything in the app reads it); a
// hidden tab gets nothing of it, and as it comes back, what changed meanwhile, folded into one. Running now while its
// sheet is open, and in sight. Named as the tab connects (`store.js`), and told after as they change (`references.js`).

/** The feeds a tab with this state follows now. */
export function followedFeeds(state) {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return [];
    }

    return state.sheet?.type === "running" ? ["sessions", "running"] : ["sessions"];
}
