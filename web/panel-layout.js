// Which panel each session shows beside its conversation, so going back to a session shows what it showed when it was
// left: the Files tile on its tab, Pi's browser, Pi's computer, an extension's tab (`pocket.panelTab`), or the People
// panel (PP-493, from pi-pocket 0.28.0: #274 by @vitalNohj). `store.js` keeps the layouts (the tab's first, then the
// device's) and shows a session's as it opens. No imports, so Node tests it.

/** How many sessions' layouts a tab, and the device, keep: the ones shown longest ago go first. */
const LAYOUT_MAX = 200;

/** A session that shows no panel: what one never seen before shows. */
export const NO_LAYOUT = Object.freeze({ panel: null, filesTab: "files" });

const PANELS = new Set(["files", "browser", "computer", "ext", "people"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const MODULE = /^[A-Za-z0-9_-]+$/;

/**
 * A session's layout, as kept: `{ panel, filesTab }`, and `ext` (`{ module, id }`) for an extension's tab. Anything
 * else (kept by another version, or broken) is null.
 */
export function readLayout(kept) {
    if (typeof kept !== "object" || kept === null) {
        return null;
    }

    const filesTab = kept.filesTab === "changes" ? "changes" : "files";

    if (kept.panel === null) {
        return { panel: null, filesTab };
    }

    if (!PANELS.has(kept.panel)) {
        return null;
    }

    if (kept.panel !== "ext") {
        return { panel: kept.panel, filesTab };
    }

    const { ext } = kept;

    return typeof ext?.module === "string" && MODULE.test(ext.module) && typeof ext.id === "string" && ID.test(ext.id)
        ? { panel: "ext", ext: { module: ext.module, id: ext.id }, filesTab }
        : null;
}

/** The layout the store's state shows: one panel at a time, the one `App` draws, in its order. */
export function layoutOf(state) {
    const { filesTab } = state;

    if (state.filesOpen) {
        return { panel: "files", filesTab };
    }

    if (state.browserOpen) {
        return { panel: "browser", filesTab };
    }

    if (state.computerOpen) {
        return { panel: "computer", filesTab };
    }

    if (state.extensionPanel) {
        return { panel: "ext", ext: { module: state.extensionPanel.module, id: state.extensionPanel.id }, filesTab };
    }

    return { panel: state.peopleOpen ? "people" : null, filesTab };
}

/** What the store's state takes to show `layout`. */
export function layoutPatch({ panel, ext, filesTab }) {
    return {
        filesOpen: panel === "files",
        browserOpen: panel === "browser",
        computerOpen: panel === "computer",
        extensionPanel: panel === "ext" ? { module: ext.module, id: ext.id } : null,
        peopleOpen: panel === "people",
        filesTab,
    };
}

export const sameLayout = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The layouts kept, as `[id, layout]` pairs (the session shown longest ago first), with `id`'s now the newest. With
 * `keepNone` false, a session that shows no panel is not kept, as one never seen: the device's layouts keep only panels,
 * while a tab's keep "none" too, so that a panel this tab closed stays closed whatever another tab did. At most `max`.
 */
export function remember(pairs, id, layout, { keepNone = true, max = LAYOUT_MAX } = {}) {
    const others = pairs.filter(([each]) => each !== id);
    const next = !keepNone && sameLayout(layout, NO_LAYOUT) ? others : [...others, [id, layout]];

    return next.slice(-max);
}

/** The layout kept for `id` among `pairs`, or null. */
export function keptLayout(pairs, id) {
    const pair = pairs.find(([each]) => each === id);

    return pair === undefined ? null : readLayout(pair[1]);
}

/** Kept pairs as they were read (`JSON.parse` of what a storage holds): anything else counts as none. */
export const layoutPairs = (kept) =>
    Array.isArray(kept) ? kept.filter((pair) => Array.isArray(pair) && Number.isInteger(pair[0])) : [];

/**
 * The layout a tab kept before layouts were a session's (one panel for every session), read from its storage
 * (`get(key)`): the first session the tab shows after the update takes it.
 */
export function legacyLayout(get) {
    const filesTab = get("pocket.filesTab") === "changes" ? "changes" : "files";
    const ext = /^([A-Za-z0-9_-]+):([A-Za-z0-9][A-Za-z0-9_.:-]{0,63})$/.exec(get("pocket.extensionPanel") ?? "");

    if (get("pocket.files") === "1") {
        return { panel: "files", filesTab };
    }

    if (get("pocket.piBrowser") === "1") {
        return { panel: "browser", filesTab };
    }

    if (get("pocket.piComputer") === "1") {
        return { panel: "computer", filesTab };
    }

    if (ext !== null) {
        return { panel: "ext", ext: { module: ext[1], id: ext[2] }, filesTab };
    }

    return get("pocket.people") === "1" ? { panel: "people", filesTab } : null;
}

/** The keys `legacyLayout` reads, which nothing writes now. */
export const LEGACY_KEYS = ["pocket.files", "pocket.filesTab", "pocket.piBrowser", "pocket.piComputer", "pocket.extensionPanel", "pocket.people"];
