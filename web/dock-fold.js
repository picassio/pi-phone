// The dock's folding lists (PP-760): the queue and the watched CI runs. More than `FOLD_FROM` rows fold to one line,
// a button with the count, the newest, and a chevron; a tap opens the rows under it, in a list that scrolls inside
// (`dock.js` gives the open lists their heights). Up to `FOLD_FROM` rows show as they always did, with no line above
// them. Whether each is open is kept per session in this browser, folded until someone opens it.
import { useState } from "preact/hooks";
import { store } from "./store.js";
import { html, Icon } from "./ui.js";

/** Up to this many rows, a list shows whole, as before; more fold to one line. */
export const FOLD_FROM = 2;

const foldKey = (id) => `pocket.dockFold.${id ?? "home"}`;

/** This session's choices: `{ queue: "open" | "folded", ci: … }`. */
function loadFolds(id) {
    try {
        return JSON.parse(localStorage.getItem(foldKey(id)) ?? "{}") ?? {};
    } catch {
        return {};
    }
}

/**
 * Whether the list `kind` of `count` rows folds here: `null` when it shows whole (`FOLD_FROM` rows or fewer), else
 * `{ open, toggle }`, folded unless opened in this session before.
 */
export function useFold(kind, count) {
    const [, redraw] = useState(0);
    const id = store.state.conversationId;

    if (count <= FOLD_FROM) {
        return null;
    }

    const open = loadFolds(id)[kind] === "open";
    const toggle = () => {
        const folds = loadFolds(id);

        folds[kind] = open ? "folded" : "open";
        localStorage.setItem(foldKey(id), JSON.stringify(folds));
        redraw((n) => n + 1);
    };

    return { open, toggle };
}

/**
 * A folding list's line: `children` say what it holds (the count, then the newest, cut short), and the chevron turns
 * as it opens. `label` is the whole line for a screen reader.
 */
export function FoldHead({ fold, label, part, children }) {
    return html`<button
        class="fold-head"
        data-part=${part}
        aria-expanded=${fold.open}
        aria-label=${label}
        onClick=${fold.toggle}
    >
        ${children}
        <span class="fold-chevron" aria-hidden="true"><${Icon} name="chevron" size=${16} /></span>
    </button>`;
}
