// A card opened over the whole screen on a phone (PP-740), ported from Kurowire ef20b2c (MIT, (c) 2026 Aleksandr
// Pasevin; third_party/kurowire): one conversation or one note as wide as the phone, its neighbours a swipe away in the
// grid's own order, the phone's back leading to the map. From `phone/order.ts` the order (by rows of 200 grid units, each
// from the left; who works first, a cell's members in its place, the notes after), from `phone/pager.tsx` the pages in
// the browser's own scroller with a stop at each (a swipe follows the finger and comes to rest without a line of ours,
// and gets on with the app's swipe from the edge), two pages drawn at each side, those beside drawn once one has rested
// on a page for 250 ms, the names in the bar going along with the finger, and a swipe of 24 px putting the keyboard away
// while the words stay; from `phone/growing.ts` the page growing out of its card in 300 ms and going back into it in
// 280 ms, one transform the compositor does; from `phone/inside.tsx` and `phone/pages.tsx` the bar (the way back, whom
// one is with and how it does) and a page's conversation with its box. Changed: what one wrote stays by its card in the
// page's `drafts` (the map's card box shows it too), a neighbour shows its last line until one rests on it, and the bar's
// other button opens the session in the app. PP-741, from `phone/line.tsx` `NextOne`: while one goes round those who
// have something for one ("N for you"), who is next stands over the box.
import { countWork } from "./work.js";

/** What lies between two pages, in pixels. */
export const BETWEEN = 14;
/** So many pages at each side are there: the next one, and one more, for who swipes on before the first has come to rest. */
const NEAR = 2;
/** How long the scroller stands still where it does not say itself that it is through. */
const RESTS = 160;
/** How long one rests on a page before those beside it are drawn. */
export const CALM = 250;
/** How far a swipe goes, in pixels, before whoever writes stops writing (the keyboard goes, the words stay). */
const LETS_GO = 24;
/** So high is a row, in the grid's units: what begins within one stands beside each other. */
const ROW = 200;
/** Kurowire's (Elanor's) `movement.navigation`: how a page grows out of its card. */
const GROW = { duration: 300, easing: "cubic-bezier(0.25, 1, 0.5, 1)" };
/** How long going back takes, and for how long card and page show through each other, as one steps in and as one is out. */
const BACK_MS = 280;
const COMES_MS = 50;
const OVER_MS = 100;
/** With less motion it only comes. */
const FADE_MS = 120;
/** Where there is no card to come from: a little smaller than the screen. */
const AIR = 0.08;

const SHOWS = [{ opacity: 0 }, { opacity: 1 }];
const WHOLE = { transform: "none" };
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const byPlace = (one, other) => Math.floor(one.y / ROW) - Math.floor(other.y / ROW) || one.x - other.x;

/**
 * The order in which one goes from card to card (Kurowire's `orderOf`): the grid's own, by rows, each from the left.
 * First who works (`cards`: a session's or a subagent's card; `cells`: a session's subagents or a cell of sessions, each
 * with its members' card ids, as many pages in its place), then the notes. A page is `{ kind, id, card }`: `card` the card
 * on the map it is seen as (a member's, its cell). Pure.
 */
export function orderOf({ cards = [], cells = [], notes = [] }) {
    const working = [
        ...cards.map((card) => ({ x: card.x, y: card.y, pages: [{ kind: "session", id: card.id, card: card.id }] })),
        ...cells.map((cell) => ({ x: cell.x, y: cell.y, pages: cell.members.map((id) => ({ kind: "session", id, card: cell.id })) })),
    ];
    const noted = notes.map((note) => ({ x: note.x, y: note.y, pages: [{ kind: "note", id: note.id, card: note.id }] }));

    return [...working.sort(byPlace), ...noted.sort(byPlace)].flatMap((each) => each.pages);
}

/** Where in `order` the page of card `id` is: a cell's, its first member's; -1 where it has none. */
export const placeIn = (order, id) => {
    const own = order.findIndex((page) => page.id === id);

    return own !== -1 ? own : order.findIndex((page) => page.card === id);
};

/** The page as large as fits into `card` (its box on the layer), in the middle of it. */
function asIn(card, { clientWidth: w, clientHeight: h }) {
    const part = 1 - 2 * AIR;
    const { left, top, width, height } = card ?? { left: w * AIR, top: h * AIR, width: w * part, height: h * part };
    const size = Math.min(width / w, height / h);
    const [x, y] = [left + (width - w * size) / 2, top + (height - h * size) / 2];

    return { transform: `translate(${x}px, ${y}px) scale(${size})` };
}

/** Comes in over `card`, and grows from there to all of the screen. */
export function grow(page, card) {
    if (reduced()) {
        page.animate(SHOWS, { duration: FADE_MS });

        return;
    }

    page.animate([asIn(card, page), WHOLE], GROW);
    page.animate(SHOWS, { duration: COMES_MS });
}

/** Goes back into `card`; `true` once it is there, `false`: something else was done with it meanwhile. */
export async function shrink(page, card) {
    if (reduced()) {
        return true;
    }

    const fill = "forwards";

    page.animate([WHOLE, asIn(card, page)], { ...GROW, duration: BACK_MS, fill });

    return await page.animate(SHOWS.toReversed(), { duration: OVER_MS, delay: BACK_MS - OVER_MS, fill }).finished.then(
        () => true,
        () => false,
    );
}

export function insidePartsOf(pocket, say, sayN, { Talk, CardComposer, Pill, PlanLine }) {
    const { html, Icon, useEffect, useLayoutEffect, useRef, useState } = pocket;
    const t = say;

    /** How far one page is from the next. */
    const pitchOf = (scroller) => scroller.clientWidth + BETWEEN;
    const go = (scroller, to) => scroller?.scrollTo({ left: to * pitchOf(scroller), behavior: "instant" });

    /** Moves each name in the bar by itself, so nothing else there is looked at again: `part` of a page. */
    function follow(layer, part) {
        for (const name of layer?.querySelectorAll("[data-grid-names] > [data-place]") ?? []) {
            name.style.transform = `translateX(calc(${Number(name.dataset.place) - part} * 100%))`;
        }
    }

    /** Keeps the scroller at page `index`, and tells `onIndex` where a swipe has come to rest (Kurowire's `useSwipes`). */
    function useSwipes(pager, layer, index, onIndex) {
        const at = useRef(index);
        const told = useRef(onIndex);
        const opened = useRef(false);

        told.current = onIndex;

        // Before the first picture: it opens at its page; where it went elsewhere by something else (a card that came or
        // went before it in the order), it is there at once. Where a swipe came to rest it is there already: a scroll that
        // goes on is left as it goes.
        useLayoutEffect(() => {
            const by = index - at.current;

            at.current = index;

            if (by !== 0 || !opened.current) {
                opened.current = true;
                go(pager.current, index);
            }

            follow(layer.current, 0);
        }, [index]);
        useEffect(() => {
            const scroller = pager.current;

            if (scroller === null) {
                return;
            }

            let rest = 0;
            const settle = () => {
                clearTimeout(rest);

                const now = Math.round(scroller.scrollLeft / pitchOf(scroller));

                if (now !== at.current) {
                    at.current = now;
                    countWork("inside.swipe");
                    told.current(now);
                }

                follow(layer.current, 0);
            };
            const onScroll = () => {
                const part = scroller.scrollLeft / pitchOf(scroller) - at.current;

                follow(layer.current, Math.max(-1, Math.min(1, part)));

                // One that goes on past a page has left that one behind.
                if (Math.abs(part) >= 1) {
                    settle();
                }

                clearTimeout(rest);
                rest = setTimeout(settle, RESTS);
            };
            // Who swipes leaves what they write: the keyboard goes, the words stay.
            const onMove = () => {
                if (Math.abs(scroller.scrollLeft - at.current * pitchOf(scroller)) > LETS_GO) {
                    const field = document.activeElement;

                    if (field instanceof HTMLElement && scroller.contains(field)) {
                        field.blur();
                    }
                }
            };
            // Turned, a page is as wide as the screen again. For a keyboard that comes or goes nothing is moved.
            let wide = scroller.clientWidth;
            const sized = new ResizeObserver(() => {
                if (scroller.clientWidth !== wide) {
                    wide = scroller.clientWidth;
                    go(scroller, at.current);
                }
            });

            scroller.addEventListener("scroll", onScroll, { passive: true });
            scroller.addEventListener("scrollend", settle);
            scroller.addEventListener("touchmove", onMove, { passive: true });
            sized.observe(scroller);

            return () => {
                clearTimeout(rest);
                sized.disconnect();
                scroller.removeEventListener("scroll", onScroll);
                scroller.removeEventListener("scrollend", settle);
                scroller.removeEventListener("touchmove", onMove);
            };
        }, []);
    }

    /** Whether one has rested at `index` for a while. */
    function useRested(index) {
        const [rested, setRested] = useState(undefined);

        useEffect(() => {
            const wait = setTimeout(() => setRested(index), CALM);

            return () => clearTimeout(wait);
        }, [index]);

        return rested === index;
    }

    /**
     * The card one is in, over the whole screen, and its neighbours a swipe away (Kurowire's `Inside` and `Layer`).
     * `order`: the pages (`orderOf`); `at`: the page shown; `leaving`: on its way back into its card (`onLeft` once it is
     * there); `rectOf(card)`: where a card is on the screen, from the layer's corner; `factsOf(id)`: what a page shows.
     */
    function Inside({ order, at, leaving, rectOf, factsOf, onAt, onLeave, onLeft, onOpen, next, onNext, page: pageProps }) {
        countWork("inside");
        const layer = useRef(null);
        const whole = useRef(null);
        const pager = useRef(null);
        const index = Math.max(0, placeIn(order, at));
        const here = order[index];
        const latest = useRef({});

        latest.current = { rectOf, onLeft, card: here?.card };

        // Before the first picture of it: it is drawn small at once, over its card, and grows.
        useLayoutEffect(() => {
            if (whole.current !== null) {
                grow(whole.current, latest.current.rectOf(latest.current.card));
            }
        }, []);
        useLayoutEffect(() => {
            const element = whole.current;

            if (!leaving || element === null) {
                return;
            }

            const field = document.activeElement;

            if (field instanceof HTMLElement && element.contains(field)) {
                field.blur();
            }

            let on = true;
            const now = latest.current;

            void shrink(element, now.rectOf(now.card)).then((there) => there && on && now.onLeft());

            return () => {
                // One stepped in again meanwhile: it is whole at once.
                on = false;

                for (const each of element.getAnimations()) {
                    each.cancel();
                }
            };
        }, [leaving]);

        const isRested = useRested(index);
        /** Those drawn beside the last page stay until the next ones are. */
        const [drawn, setDrawn] = useState(index);
        const [wasRested, setWasRested] = useState(false);

        useEffect(() => {
            if (isRested) {
                setDrawn(index);
                setWasRested(true);
            }
        }, [isRested, index]);

        useSwipes(pager, layer, index, (to) => order[to] !== undefined && !leaving && onAt(order[to].id));

        const first = Math.max(0, index - NEAR);
        const isDrawn = (n) => n === index || (wasRested && Math.abs(n - drawn) <= 1);
        // The one that was left stays as it is until one has come to rest on the next: nothing is taken down under a swipe.
        const standing = (n) => (n === drawn && wasRested ? "rested" : n === index ? "here" : "beside");
        const facts = here === undefined ? undefined : factsOf(here.id);

        return html`<div
            class="grid-inside"
            data-part="grid-inside"
            data-leaving=${leaving ? "" : undefined}
            ref=${layer}
            role="dialog"
            aria-label=${facts?.title ?? ""}
            onPointerDownCapture=${(event) => leaving && (event.stopPropagation(), event.preventDefault())}
            onKeyDown=${(event) => event.key === "Escape" && onLeave()}
        >
            <div class="grid-inside-whole" ref=${whole}>
                <header class="grid-inside-bar">
                    <button class="icon-button" data-part="grid-inside-back" aria-label=${t("Back to the map")} title=${t("Back to the map")} onClick=${onLeave}>
                        <${Icon} name="back" size=${20} />
                    </button>
                    <div class="grid-inside-names" data-grid-names="" data-part="grid-inside-names">
                        ${[index - 1, index, index + 1].map(
                            (n) => html`<span key=${n - index} data-place=${n - index} aria-hidden=${n === index ? undefined : "true"}
                                >${order[n] !== undefined && html`<${Name} facts=${factsOf(order[n].id)} />`}</span
                            >`,
                        )}
                    </div>
                    ${
                        facts?.session !== undefined &&
                        html`<button class="icon-button" data-part="grid-inside-open" aria-label=${t("Open the session")} title=${t("Open the session")} onClick=${() => onOpen(here.id)}>
                            <${Icon} name="external" size=${20} />
                        </button>`
                    }
                </header>
                <div class="grid-inside-pager" ref=${pager} data-part="grid-inside-pager">
                    <div class="grid-inside-pages" style=${`width:calc(${order.length} * (100cqi + ${BETWEEN}px) - ${BETWEEN}px)`}>
                        ${order.slice(first, index + NEAR + 1).map((page, near) => {
                            const n = first + near;

                            return html`<section
                                key=${page.id}
                                class="grid-inside-page"
                                data-page=${page.id}
                                data-here=${n === index ? "" : undefined}
                                aria-hidden=${n === index ? undefined : "true"}
                                inert=${n !== index}
                                style=${`left:calc(${n} * (100cqi + ${BETWEEN}px))`}
                            >
                                ${isDrawn(n) && html`<${PageOf} page=${page} stands=${standing(n)} facts=${factsOf(page.id)} next=${n === index ? next : undefined} onNext=${onNext} ...${pageProps} />`}
                            </section>`;
                        })}
                    </div>
                </div>
            </div>
        </div>`;
    }

    /**
     * PP-741, Kurowire's `NextOne` (`phone/line.tsx`): once one goes round those who have something for one ("N for you"),
     * who is next, over the box; a press goes there. `next`: `{ id, title, mood }`.
     */
    const Next = ({ next, onNext }) =>
        html`<button class="grid-inside-next" data-part="grid-inside-next" onClick=${() => onNext(next.id)}>
            <span class=${`grid-find-dot mood-${next.mood}`} aria-hidden="true"></span>
            <span>${t("Next:")} <b>${next.title}</b> ${NEXT[next.mood]()}</span>
            <${Icon} name="chevron" size=${18} />
        </button>`;
    /** Why one goes to somebody next. */
    const NEXT = { calls: () => t("asks you something"), hurt: () => t("failed"), glad: () => t("is done") };

    /** Whom one is with, and how it does; a note says it is one. */
    const Name = ({ facts }) =>
        html`<strong>${facts.title}</strong><small data-mood=${facts.mood}>${facts.session === undefined ? t("A note") : facts.label}</small>`;

    /**
     * What a page shows (Kurowire's `PageOf`): a session's conversation, live once one is on it (`stands` "here" or
     * "rested"), else its last line; Answer while Pi asks; its box, with what was written there before (`drafts`). A
     * note's title and words.
     */
    function PageOf({ page, stands, facts, steers, drafts, next, onNext, onSend, onAdd, onAnswer, onPlan }) {
        countWork("inside.page");

        if (facts.session === undefined) {
            return html`<div class="grid-inside-note" data-part="grid-inside-note">
                    <h3>${facts.title}</h3>
                    <p>${facts.body}</p>
                </div>
                ${next !== undefined && html`<${Next} next=${next} onNext=${onNext} />`}`;
        }

        const live = stands !== "beside";

        // Its plan under the bar (PP-742), as under its card's head.
        return html`<div class="grid-inside-session" data-mood=${facts.mood}>
            ${facts.plan && html`<${PlanLine} id=${page.id} title=${facts.title} plan=${facts.plan} open=${facts.planOpen} onPlan=${onPlan} />`}
            ${
                live
                    ? html`<${Talk} session=${facts.session} />`
                    : html`<div class="grid-inside-still" data-part="grid-inside-still">
                          <${Pill} mood=${facts.mood} word=${facts.pill} title=${facts.label} partly=${facts.plan !== null && facts.plan !== undefined && facts.plan.done < facts.plan.steps.length} />
                          <p>${facts.last}</p>
                      </div>`
            }
            ${
                live &&
                facts.asks &&
                html`<div class="grid-inside-asks">
                    <button class="button small grid-answer" data-part="grid-inside-answer" onClick=${() => onAnswer(page.id)}>${t("Answer")}</button>
                </div>`
            }
            ${live && next !== undefined && html`<${Next} next=${next} onNext=${onNext} />`}
            ${live && steers && facts.writes && html`<${CardComposer} id=${page.id} session=${facts.session} title=${facts.title} drafts=${drafts} onSend=${onSend} onAdd=${onAdd} onFocus=${NOTHING} />`}
        </div>`;
    }

    return { Inside };
}

const NOTHING = () => {};
