// Every box of the Grid's as one frame (PP-741), ported from Kurowire ef20b2c (MIT, (c) 2026 Aleksandr Pasevin;
// third_party/kurowire): on a phone (below 700 px) a sheet that comes up from below as wide as the screen, with a handle
// (`sheets/frame.tsx`, `sheets/sheets.module.css`): what it is called at the top, what it is there for at its foot, in
// reach of the thumb and over the keyboard (the page is only as high as the keyboard leaves it, `interactive-widget=
// resizes-content`, so the foot stands on the keyboard), and what is between them scrolls, the field with the caret
// staying in sight as the keyboard takes its room (`sheets/in-sight.ts`). Its buttons lie side by side over its width,
// each as high as a thumb (`dialogs/dialogs.module.css` `.ways`), without Cancel unless it asks something
// (`dialogs/frame.tsx` `Actions`). The phone's back closes the one on top only (`sheets/way-back.ts`, here the app's
// back stack), and so do a drag down on its handle or its title, a tap beside it, and Escape. In a wider window it is
// the box near the top it was.
import { countWork } from "./work.js";

const phone = matchMedia("(max-width: 699px)");
/** How far down a drag takes a sheet before it goes, and how fast a flick down is enough (pixels, pixels a millisecond). */
const GOES_PX = 96;
const FLICK = 0.5;
const FLICK_PX = 24;
/** How long it takes to come back where it was, let go of short of that. */
const BACK_MS = 200;
const FIELD = "input, textarea, [contenteditable]";

/** How much room a field keeps above and below it as it is brought in sight (Kurowire's `scroll-padding-block`). */
const AIR_ABOVE = 40;
const AIR_BELOW = 14;

/**
 * Keeps the field with the caret in `scroller` in sight as it changes its height (the keyboard comes). Only `scroller`
 * moves: `scrollIntoView` would scroll the stage around it as well, which hides its overflow but scrolls all the same.
 */
function keepsInSight(scroller) {
    const sized = new ResizeObserver(() => {
        const field = document.activeElement;

        if (!(field?.matches?.(FIELD) && scroller.contains(field))) {
            return;
        }

        const [room, at] = [scroller.getBoundingClientRect(), field.getBoundingClientRect()];

        if (at.bottom + AIR_BELOW > room.bottom) {
            scroller.scrollTop += Math.min(at.bottom + AIR_BELOW - room.bottom, at.top - AIR_ABOVE - room.top);
        } else if (at.top - AIR_ABOVE < room.top) {
            scroller.scrollTop -= room.top - (at.top - AIR_ABOVE);
        }
    });

    sized.observe(scroller);

    return () => sized.disconnect();
}

export function sheetOf(pocket, say) {
    const { html, Icon, useEffect, useRef } = pocket;
    const t = say;

    /**
     * A sheet: `title` (read out, and its heading unless `heading` stands there), `part` (its `data-part`), `parts`
     * (what stays below the title as the rest scrolls: a search), the rest (`children`) scrolling, and `foot` (what it is
     * there for). `asks`: it asks something, so Cancel stays beside the answer on a phone. `kind`: a class of its own.
     */
    function Sheet({ title, part, kind = "", asks = false, heading, parts, foot, onClose, children }) {
        countWork("sheet");

        const panel = useRef(null);
        const body = useRef(null);

        pocket.useBack(true, onClose);
        useEffect(() => keepsInSight(body.current), []);

        /** A finger down on its handle or title: the sheet goes with it, and away once far enough or flicked. */
        const drag = (event) => {
            if (!phone.matches || event.button > 0 || event.target.closest("button, input, textarea, select, a, label")) {
                return;
            }

            const sheet = panel.current;
            const from = event.currentTarget;
            const start = event.clientY;
            let last = { y: start, at: event.timeStamp };
            let speed = 0;
            let by = 0;

            try {
                from.setPointerCapture(event.pointerId);
            } catch {
                // A pointer the browser no longer knows: its moves still come while over it.
            }

            sheet.style.transition = "none";

            const move = (each) => {
                by = Math.max(0, each.clientY - start);
                speed = (each.clientY - last.y) / Math.max(1, each.timeStamp - last.at);
                last = { y: each.clientY, at: each.timeStamp };
                sheet.style.transform = `translateY(${by}px)`;
            };
            const end = (each) => {
                from.removeEventListener("pointermove", move);
                from.removeEventListener("pointerup", end);
                from.removeEventListener("pointercancel", end);

                if (each.type === "pointerup" && (by > GOES_PX || (by > FLICK_PX && speed > FLICK))) {
                    onClose();

                    return;
                }

                sheet.style.transition = `transform ${BACK_MS}ms var(--grid-ease)`;
                sheet.style.transform = "";
            };

            from.addEventListener("pointermove", move);
            from.addEventListener("pointerup", end);
            from.addEventListener("pointercancel", end);
        };

        return html`<div class="grid-sheet" data-part="grid-sheet" onClick=${(event) => event.target === event.currentTarget && onClose()}>
            <div
                ref=${panel}
                class=${`grid-panel ${kind}`}
                data-part=${part}
                data-asks=${asks ? "" : undefined}
                role="dialog"
                aria-label=${title}
                onKeyDown=${(event) => event.key === "Escape" && onClose()}
            >
                <span class="grid-sheet-grip" data-part="grid-sheet-grip" aria-hidden="true" onPointerDown=${drag}></span>
                <header class="grid-panel-head" onPointerDown=${drag}>
                    ${heading ?? html`<strong class="grid-panel-heading">${title}</strong>`}
                    <button class="icon-button" data-part="grid-sheet-close" aria-label=${t("Close")} title=${t("Close")} onClick=${onClose}><${Icon} name="close" size=${18} /></button>
                </header>
                ${parts && html`<div class="grid-panel-parts">${parts}</div>`}
                <div class="grid-panel-body" ref=${body}>${children}</div>
                ${foot && html`<footer class="grid-panel-foot" data-part="grid-sheet-foot">${foot}</footer>`}
            </div>
        </div>`;
    }

    return { Sheet };
}
