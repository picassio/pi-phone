/**
 * The rail's tools in one flow (PP-756): the app's tools, the Skills & commands button, the extensions' buttons and the
 * kept pages, in the rail's order, each an item `{ key, label, icon | path, badge, dot, open, lit, cls, rail, page,
 * pressed, aria, title, run }`. The ones that fit the rail's height show, every icon in the same 20 px box; the rest go
 * behind one More button, whose badge adds up theirs and whose menu lists them, each opening as its button would.
 * Nothing in the rail scrolls. How many fit comes from the rail's height and its other parts, never from the flow's own
 * size, so hiding one does not change the count again (no layout loop); it is measured again when the rail's size
 * changes.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "./i18n.js";
import { fixedOrigin, html, Icon, railState } from "./ui.js";
import { countWork } from "./work.js";

/**
 * More's icon: three dots as rings of the icons' stroke, so they read as solid dots at the rail's size (the `more`
 * icon's point-sized dots are faint there).
 */
const MORE_DOTS = "M4.5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M17.5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0";

/** The room the folded rail keeps for its sessions' tiles: three tiles, their gaps, padding and borders. */
const TILES_ROOM = 3 * 32 + 2 * 4 + 2 * 8 + 2;

/**
 * More's menu: a grid of the hidden tools, each its icon over its name in a cell of this size, with the grid's gap and
 * padding, and its margin from the screen's edges. As many columns as it takes for the rows to fit the screen, three at
 * least, so it does not scroll either.
 */
const CELL_WIDTH = 80;
const CELL_HEIGHT = 72;
const CELL_GAP = 4;
const MENU_PADDING = 8;
const MENU_MARGIN = 8;

/** The menu's columns for `count` tools in `room` (`{ width, height }`, in pixels). */
export function menuColumns(count, room) {
    const rows = Math.max(1, Math.floor((room.height - 2 * MENU_PADDING + CELL_GAP) / (CELL_HEIGHT + CELL_GAP)));
    const most = Math.max(1, Math.floor((room.width - 2 * MENU_PADDING + CELL_GAP) / (CELL_WIDTH + CELL_GAP)));

    return Math.min(most, Math.max(Math.min(3, count), Math.ceil(count / rows)));
}

const menuWidth = (columns) => columns * CELL_WIDTH + (columns - 1) * CELL_GAP + 2 * MENU_PADDING;
const menuHeight = (rows) => rows * CELL_HEIGHT + (rows - 1) * CELL_GAP + 2 * MENU_PADDING;

/** One tool's button on the rail. */
export function RailButton({ item }) {
    const classes = ["rail-button", item.cls, item.open && "open", item.lit && "lit"].filter(Boolean).join(" ");

    return html`<button
        class=${classes}
        data-part="rail-button"
        data-rail=${item.rail}
        data-page=${item.page}
        data-state=${railState(item.open === true, item.lit === true)}
        title=${item.title ?? item.label}
        aria-label=${item.aria ?? item.label}
        aria-pressed=${item.pressed}
        onClick=${item.run}
    >
        <${Icon} name=${item.icon} path=${item.path} size=${20} />
        ${item.badge && html`<span class="rail-count">${item.badge}</span>`}
        ${item.dot && html`<span class=${`rail-${item.dot}`} aria-hidden="true"></span>`}
    </button>`;
}

/**
 * What More's badge says for the items behind it: their numbers added up ("99+" past 99), and a dot: red when one of
 * them has a red one, the accent's when one has a dot or a badge in words and no number shows.
 */
export function hiddenBadge(items) {
    let total = 0;
    let over = false;
    let words = false;
    let trouble = false;
    let news = false;

    for (const item of items) {
        const badge = item.badge ?? "";

        if (/^\d+$/.test(badge)) {
            total += Number(badge);
        } else if (badge === "99+") {
            over = true;
        } else if (badge !== "") {
            words = true;
        }

        trouble ||= item.dot === "trouble";
        news ||= item.dot === "news";
    }

    const count = over || total > 99 ? "99+" : total > 0 ? String(total) : "";

    return { count, dot: trouble ? "trouble" : count === "" && (news || words) ? "news" : null };
}

/** How many buttons of the flow fit in `rail` (its element `flow`): the rail's height less its other parts. */
function fitting(rail, flow) {
    const button = flow.querySelector(".rail-button");

    if (button === null) {
        return Infinity;
    }

    const style = getComputedStyle(rail);
    const gap = Number.parseFloat(style.rowGap) || 0;
    let used = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    let parts = 0;

    for (const child of rail.children) {
        const each = getComputedStyle(child);

        if (each.display === "none" || each.position === "absolute" || each.position === "fixed") {
            continue;
        }

        parts += 1;

        if (child === flow || child.classList.contains("rail-fill")) {
            continue;
        }

        // The folded rail's tiles give way to the tools, down to three tiles' room.
        used += child.classList.contains("rail-items")
            ? TILES_ROOM
            : child.offsetHeight + Number.parseFloat(each.marginTop) + Number.parseFloat(each.marginBottom);
    }

    const room = rail.clientHeight - used - gap * Math.max(0, parts - 1);
    // Layout sizes, not drawn ones: a window that scales in as the app opens would count more buttons than fit.
    const size = button.offsetHeight;

    return size > 0 ? Math.floor((room + gap) / (size + gap)) : Infinity;
}

/**
 * The rail's tools: all of `items` when they fit, else the first ones and More. `folded` and the rail's other parts
 * change the room, so a change of them measures again.
 */
export function RailFlow({ items, folded = false }) {
    const flow = useRef(null);
    const more = useRef(null);
    const menu = useRef(null);
    const [fits, setFits] = useState(Infinity);
    const [open, setOpen] = useState(null);
    const shown = items.length <= fits ? items : items.slice(0, Math.max(0, fits - 1));
    const hidden = items.slice(shown.length);

    // Work counters (`window.piWork()`): the flow drawn, and the rail measured (each a style and layout read).
    countWork("rail.flow");

    useLayoutEffect(() => {
        const rail = flow.current?.parentElement;

        if (!rail) {
            return undefined;
        }

        const measure = () => {
            if (flow.current) {
                countWork("rail.measure");
                setFits(fitting(rail, flow.current));
            }
        };
        const watch = new ResizeObserver(measure);

        measure();
        watch.observe(rail);

        return () => watch.disconnect();
    }, [items.length, folded]);

    const close = () => setOpen(null);

    // Where More is: the rail's right edge and More's foot, in the screen's coordinates and its fixed elements'.
    const place = () => {
        const button = more.current;

        if (!button) {
            return null;
        }

        const rect = button.getBoundingClientRect();
        const rail = button.closest(".rail")?.getBoundingClientRect() ?? rect;

        return { right: rail.right, bottom: rect.bottom, origin: fixedOrigin(button) };
    };
    // Its columns and place for the tools behind More now: beside the rail, its foot level with More's, moved left and
    // down as far as it must to stay on the screen.
    const style = (where) => {
        const columns = menuColumns(hidden.length, { width: innerWidth - 2 * MENU_MARGIN, height: innerHeight - 2 * MENU_MARGIN });
        const width = menuWidth(columns);
        const height = menuHeight(Math.ceil(hidden.length / columns));
        const left = Math.max(MENU_MARGIN, Math.min(where.right + 4, innerWidth - width - MENU_MARGIN));
        const bottom = Math.min(innerHeight - where.bottom, Math.max(MENU_MARGIN, innerHeight - MENU_MARGIN - height));

        return `--rail-more-cols:${columns};left:${left - where.origin.left}px;bottom:${bottom - (innerHeight - where.origin.bottom)}px;width:${width}px;max-height:${innerHeight - 2 * MENU_MARGIN}px`;
    };

    useEffect(() => {
        if (!open) {
            return undefined;
        }

        const away = (event) => {
            if (!menu.current?.contains(event.target) && !more.current?.contains(event.target)) {
                close();
            }
        };
        const key = (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close();
                more.current?.focus();
            }
        };

        document.addEventListener("pointerdown", away, true);
        document.addEventListener("keydown", key, true);
        addEventListener("resize", close);
        menu.current?.querySelector(".rail-more-cell")?.focus();

        return () => {
            document.removeEventListener("pointerdown", away, true);
            document.removeEventListener("keydown", key, true);
            removeEventListener("resize", close);
        };
    }, [Boolean(open)]);

    // Nothing behind More any longer (a bigger screen): its menu goes.
    useEffect(() => {
        if (hidden.length === 0 && open) {
            close();
        }
    }, [hidden.length]);

    const badge = hiddenBadge(hidden);
    const lit = hidden.some((item) => item.open);
    const pick = (item) => {
        close();
        item.run();
    };

    return html`<div class="rail-flow" data-part="rail-flow" ref=${flow}>
        ${shown.map((item) => html`<${RailButton} key=${item.key} item=${item} />`)}
        ${
            hidden.length > 0 &&
            html`<button
                type="button"
                ref=${more}
                class=${`rail-button rail-more ${lit || open ? "open" : ""}`}
                data-part="rail-more"
                data-hidden=${hidden.length}
                data-state=${railState(lit || Boolean(open))}
                title=${t("More")}
                aria-label=${badge.count === "" ? t("More") : t("More, {n}", { n: badge.count })}
                aria-haspopup="menu"
                aria-expanded=${open ? "true" : "false"}
                onClick=${() => (open ? close() : setOpen(place()))}
            >
                <${Icon} path=${MORE_DOTS} size=${20} />
                ${badge.count !== "" && html`<span class="rail-count">${badge.count}</span>`}
                ${badge.dot && html`<span class=${`rail-${badge.dot}`} aria-hidden="true"></span>`}
            </button>`
        }
        ${
            open &&
            hidden.length > 0 &&
            html`<div
                ref=${menu}
                class="pop-menu rail-more-menu"
                data-part="rail-more-menu"
                style=${style(open)}
                role="menu"
                aria-label=${t("More")}
            >
                ${hidden.map(
                    (item) => html`<button
                        type="button"
                        key=${item.key}
                        class=${`rail-more-cell ${item.open ? "open" : ""}`}
                        role="menuitem"
                        data-part="rail-more-item"
                        data-rail=${item.rail}
                        data-page=${item.page}
                        title=${item.title ?? item.label}
                        aria-label=${item.aria ?? item.label}
                        onClick=${() => pick(item)}
                    >
                        <${Icon} name=${item.icon} path=${item.path} size=${20} />
                        <span class="rail-more-name">${item.label}</span>
                        ${item.badge && html`<span class="rail-count">${item.badge}</span>`}
                        ${item.dot && html`<span class=${`rail-${item.dot}`} aria-hidden="true"></span>`}
                    </button>`,
                )}
            </div>`
        }
    </div>`;
}
