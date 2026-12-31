// The Grid's pieces (PP-701), after Kurowire's (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire): the mark of a
// model's maker and a card's part in words (the cards themselves are `cards.js`, PP-712), the welcome of an empty grid (`welcome.tsx`), the list to add sessions one has (0.16.1's "Add
// something already here…", with Tick all), the search that flies to a card, a card's menu, and the toast with Undo.
// Each draws what it is given; the page (`page.js`) holds the state and does the work. Made of `pocket`'s pieces (the
// app's Preact, its icons) and the Grid's own words (`say`, `sayN`).
import { kuroOf } from "./kuro.js";

export function partsOf(pocket, say, sayN) {
    const { html, Icon, useEffect, useMemo, useRef, useState } = pocket;
    const Kuro = kuroOf(html);
    const t = say;
    const tn = sayN;

/**
 * Small marks of who makes a model, drawn for the Grid (not the makers' logos): a slash for Anthropic, a ring for OpenAI,
 * a four-point star for Google, a cross for xAI, else the maker's first letter.
 */
const MAKER_MARKS = {
    anthropic: "M4 20 10.5 4h3L20 20h-3.4l-1.4-3.6H8.8L7.4 20Zm6-7h3.9L12 8.2Z",
    openai: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 3.2a5.8 5.8 0 1 1 0 11.6 5.8 5.8 0 0 1 0-11.6Z",
    google: "M12 2c.7 5.2 4.8 9.3 10 10-5.2.7-9.3 4.8-10 10-.7-5.2-4.8-9.3-10-10 5.2-.7 9.3-4.8 10-10Z",
    xai: "M4 4h3.6L12 9.6 16.4 4H20l-6.2 8L20 20h-3.6L12 14.4 7.6 20H4l6.2-8Z",
};

const MAKER_NAMES = {
    anthropic: "Anthropic",
    openai: "OpenAI",
    google: "Google",
    xai: "xAI",
    deepseek: "DeepSeek",
    qwen: "Qwen",
    moonshot: "Moonshot",
    zhipu: "Zhipu",
    mistral: "Mistral",
    meta: "Meta",
};

/** The mark of a model's maker beside a card's name, named for those who point at it. */
function MakerMark({ maker }) {
    if (maker === null || maker === undefined) {
        return null;
    }

    const path = MAKER_MARKS[maker];

    return html`<span class="grid-maker" data-maker=${maker} title=${MAKER_NAMES[maker]} aria-label=${MAKER_NAMES[maker]}>
        ${path === undefined ? MAKER_NAMES[maker].slice(0, 1) : html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d=${path} /></svg>`}
    </span>`;
}

/** A card's part in words: the tag under its name. */
const roleWords = (role) => ({ lead: t("Lead"), task: t("Task"), subagent: t("Subagent"), session: "" })[role];

/** What one might want done, for the welcome's box: a new one each time the grid is empty. */
const EXAMPLES = () => [
    t("Fix the failing tests and open a pull request"),
    t("Review yesterday's changes before they ship"),
    t("Find why the app starts slowly on the phone"),
    t("Write the release notes from the commits since the last release"),
    t("Try two ways to make the search faster, and compare them"),
];

/**
 * An empty grid, as Kurowire's: Kuro waits by a box for what you want done (its Start comes with PP-702), a line on what
 * Pi may do on its own, and the sessions you have, to add.
 */
function Welcome({ canAdd, others, sendLimit, onAdd, onStart, starting }) {
    const [example] = useState(() => {
        const all = EXAMPLES();

        return all[Math.floor(Math.random() * all.length)];
    });
    const [goal, setGoal] = useState("");

    return html`<div class="grid-welcome" data-part="grid-welcome">
        <${Kuro} mood=${goal === "" ? "awake" : "works"} />
        <h3>${t("What do you want to do?")}</h3>
        <textarea
            class="grid-goal"
            rows="3"
            placeholder=${example}
            aria-label=${t("What do you want to do?")}
            value=${goal}
            onInput=${(event) => setGoal(event.currentTarget.value)}
        ></textarea>
        ${
            canAdd &&
            html`<button class="button primary" data-part="grid-start" disabled=${goal.trim() === "" || starting} title=${t("A lead session starts on this grid with it")} onClick=${() => onStart(goal.trim())}>${t("Start")}</button>`
        }
        <p class="grid-guard muted">
            ${
                sendLimit === null || sendLimit === undefined
                    ? t("Pi asks you before it deletes, merges or pays; sessions message each other as you allow.")
                    : t("Pi asks you before it deletes, merges or pays; a session sends or starts at most {n} an hour.", { n: sendLimit })
            }
        </p>
        ${
            canAdd &&
            others > 0 &&
            html`<button class="button ghost" data-part="grid-add-existing" onClick=${onAdd}>${tn(others, "Add the session you have…", "Add sessions you have ({n})…")}</button>`
        }
    </div>`;
}

/**
 * The sessions to add (0.16.1's list): search, tick several or Tick all, each with where it works and the grid it is on
 * now (adding moves it: one grid at most). Add puts them side by side, where they stay.
 */
function AddPanel({ candidates, boardName, onAdd, onClose }) {
    const [query, setQuery] = useState("");
    const [ticked, setTicked] = useState(() => new Set());
    const field = useRef(null);

    useEffect(() => field.current?.focus({ preventScroll: true }), []);

    const shown = useMemo(() => {
        const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

        return candidates.filter(({ entry }) => words.every((word) => `${entry.title} ${entry.machine ?? ""} ${entry.folder}`.toLowerCase().includes(word)));
    }, [candidates, query]);
    const all = shown.length > 0 && shown.every(({ entry }) => ticked.has(entry.id));
    const toggle = (id) => setTicked((was) => {
        const next = new Set(was);

        next.has(id) ? next.delete(id) : next.add(id);

        return next;
    });

    return html`<div class="grid-panel" data-part="grid-add" role="dialog" aria-label=${t("Add sessions you have")} onKeyDown=${(event) => event.key === "Escape" && onClose()}>
        <header class="grid-panel-head">
            <strong>${t("Add sessions you have")}</strong>
            <button class="icon-button" aria-label=${t("Close")} title=${t("Close")} onClick=${onClose}><${Icon} name="close" size=${18} /></button>
        </header>
        <input class="grid-panel-search" ref=${field} type="search" placeholder=${t("Search by title or folder")} aria-label=${t("Search by title or folder")} value=${query} onInput=${(event) => setQuery(event.currentTarget.value)} />
        <label class="grid-panel-row all">
            <input
                type="checkbox"
                checked=${all}
                disabled=${shown.length === 0}
                onChange=${() => setTicked(all ? new Set([...ticked].filter((id) => !shown.some(({ entry }) => entry.id === id))) : new Set([...ticked, ...shown.map(({ entry }) => entry.id)]))}
            />
            <span>${t("Tick all")}</span>
            <span class="muted">${tn(shown.length, "{n} session", "{n} sessions")}</span>
        </label>
        <div class="grid-panel-list">
            ${
                shown.length === 0
                    ? html`<p class="muted grid-panel-none">${t("No session to add.")}</p>`
                    : shown.map(
                          ({ entry, on, here }) => html`<label key=${entry.id} class="grid-panel-row" data-session=${entry.id}>
                              <input type="checkbox" checked=${ticked.has(entry.id)} onChange=${() => toggle(entry.id)} />
                              <span class="grid-panel-title">${entry.title}</span>
                              <span class="muted grid-panel-on">
                                  ${on !== null ? (on === "loose" ? t("on the other grid") : t("on board {name}'s grid", { name: on.slice("project:".length) })) : here && boardName !== null ? t("board {name}", { name: boardName }) : ""}
                              </span>
                          </label>`,
                      )
            }
        </div>
        <footer class="grid-panel-foot">
            <button class="button ghost" onClick=${onClose}>${t("Cancel")}</button>
            <button class="button primary" data-part="grid-add-ticked" disabled=${ticked.size === 0} onClick=${() => onAdd([...ticked])}>
                ${ticked.size === 0 ? t("Add") : tn(ticked.size, "Add {n} session", "Add {n} sessions")}
            </button>
        </footer>
    </div>`;
}

/** Why a session is linked to the card (`model.js` `LINKS`), in words. */
const whyWords = (why) =>
    ({
        fork: t("its fork"),
        origin: t("forked from"),
        started: t("it started"),
        starter: t("started it"),
        ran: t("runs a task for it"),
        runner: t("ran its task"),
        task: t("task session"),
        lead: t("board's main session"),
        sent: t("messages lately"),
    })[why] ?? "";

/** Where a session is now, if on another grid: putting it here moves it (one grid at most). */
const onWords = (on) => (on === null ? "" : on === "loose" ? t("on the other grid") : t("on board {name}'s grid", { name: on.slice("project:".length) }));

/**
 * A card's linked sessions that are not on this grid (PP-718, its "+N linked"): each with why it is linked and where it is
 * now, and Put on the grid, by the card, where their lines show. Ticked at first: those not finished (`active`, PP-719:
 * a grid of what is done does not help); Tick all takes the rest.
 */
function LinkedPanel({ title, linked, onPut, onClose }) {
    const [ticked, setTicked] = useState(() => new Set(linked.filter((each) => each.active).map((each) => each.id)));
    const chosen = linked.filter((each) => ticked.has(each.id));
    const all = linked.length > 0 && chosen.length === linked.length;
    const toggle = (id) =>
        setTicked((was) => {
            const next = new Set(was);

            next.has(id) ? next.delete(id) : next.add(id);

            return next;
        });

    return html`<div class="grid-panel" data-part="grid-linked-panel" role="dialog" aria-label=${t("Linked to {title}", { title })} onKeyDown=${(event) => event.key === "Escape" && onClose()}>
        <header class="grid-panel-head">
            <strong class="grid-panel-heading">${t("Linked to {title}", { title })}</strong>
            <button class="icon-button" aria-label=${t("Close")} title=${t("Close")} onClick=${onClose}><${Icon} name="close" size=${18} /></button>
        </header>
        <p class="muted grid-panel-note">${t("Not on this grid: put them by it, and their lines show.")} ${linked.some((each) => !each.active) ? t("Ticked: those not finished.") : ""}</p>
        <label class="grid-panel-row all">
            <input type="checkbox" checked=${all} disabled=${linked.length === 0} onChange=${() => setTicked(all ? new Set() : new Set(linked.map((each) => each.id)))} />
            <span>${t("Tick all")}</span>
            <span class="muted">${tn(linked.length, "{n} session", "{n} sessions")}</span>
        </label>
        <div class="grid-panel-list">
            ${
                linked.length === 0
                    ? html`<p class="muted grid-panel-none">${t("Every session linked to it is on this grid.")}</p>`
                    : linked.map(
                          (each) => html`<label key=${each.id} class="grid-panel-row" data-session=${each.id}>
                              <input type="checkbox" checked=${ticked.has(each.id)} onChange=${() => toggle(each.id)} />
                              <span class="grid-panel-title">${each.title}</span>
                              <span class="muted grid-panel-on">${[whyWords(each.why), each.active ? "" : t("finished"), onWords(each.on)].filter(Boolean).join(" · ")}</span>
                          </label>`,
                      )
            }
        </div>
        <footer class="grid-panel-foot">
            <button class="button ghost" onClick=${onClose}>${t("Cancel")}</button>
            <button class="button primary" data-part="grid-linked-put" disabled=${chosen.length === 0} onClick=${() => onPut(chosen.map((each) => each.id))}>
                ${chosen.length === 0 ? t("Put on the grid") : tn(chosen.length, "Put {n} on the grid", "Put {n} on the grid")}
            </button>
        </footer>
    </div>`;
}

/**
 * The cards hidden on this grid (PP-718): each with Show (one that asks for the person, or failed, says so), and Show all.
 * They keep their places, so each shows again where it stood.
 */
function HiddenPanel({ cards, onShow, onClose }) {
    return html`<div class="grid-panel" data-part="grid-hidden-panel" role="dialog" aria-label=${t("Hidden cards")} onKeyDown=${(event) => event.key === "Escape" && onClose()}>
        <header class="grid-panel-head">
            <strong class="grid-panel-heading">${t("Hidden cards")}</strong>
            <button class="icon-button" aria-label=${t("Close")} title=${t("Close")} onClick=${onClose}><${Icon} name="close" size=${18} /></button>
        </header>
        <p class="muted grid-panel-note">${t("They stay on the grid where they stood, their lines with them.")}</p>
        <div class="grid-panel-list">
            ${
                cards.length === 0
                    ? html`<p class="muted grid-panel-none">${t("No card is hidden here.")}</p>`
                    : cards.map(
                          (card) => html`<div key=${card.id} class="grid-panel-row" data-card=${card.id}>
                              <span class=${`grid-find-dot mood-${card.mood}`}></span>
                              <span class="grid-panel-title">${card.title}</span>
                              ${card.needs && html`<span class="grid-panel-needs" data-part="grid-hidden-row-needs">${t("needs you")}</span>`}
                              <button class="button ghost grid-panel-act" data-part="grid-show-one" aria-label=${t("Show {title}", { title: card.title })} onClick=${() => onShow([card.id])}>${t("Show")}</button>
                          </div>`,
                      )
            }
        </div>
        <footer class="grid-panel-foot">
            <button class="button ghost" onClick=${onClose}>${t("Close")}</button>
            <button class="button primary" data-part="grid-show-all" disabled=${cards.length === 0} onClick=${() => onShow(cards.map((card) => card.id))}>${t("Show all")}</button>
        </footer>
    </div>`;
}

/**
 * Several cards picked at once (PP-719): how many, and what can be done with them all: hide them, take them off the grid
 * (one who steers), add the finished ones, or stop picking. A tap picks a card or lets it go; a drag on the empty grid
 * draws a box around those to pick.
 */
function PickBar({ count, steers, finishedLeft, onFinished, onHide, onTakeOff, onMore, onDone }) {
    return html`<div class="grid-connect grid-pick" data-part="grid-pick" role="toolbar" aria-label=${t("Picked cards")}>
        <span class="grid-pick-count" data-part="grid-pick-count">${count === 0 ? t("Tap cards, or drag a box around them") : tn(count, "{n} picked", "{n} picked")}</span>
        ${finishedLeft > 0 && html`<button class="button small ghost" data-part="grid-pick-finished" onClick=${onFinished}>${tn(finishedLeft, "+ {n} finished", "+ {n} finished")}</button>`}
        <button class="button small" data-part="grid-pick-hide" disabled=${count === 0} onClick=${onHide}>${count === 0 ? t("Hide") : tn(count, "Hide {n}", "Hide {n}")}</button>
        ${steers && html`<button class="button small" data-part="grid-pick-remove" disabled=${count === 0} onClick=${onTakeOff}>${count === 0 ? t("Take off") : tn(count, "Take {n} off", "Take {n} off")}</button>`}
        ${
            onMore !== undefined &&
            html`<button class="icon-button" data-part="grid-pick-more" aria-haspopup="menu" disabled=${count === 0} title=${t("A cell or a sector of them")} aria-label=${t("A cell or a sector of them")} onClick=${(event) => onMore(event.currentTarget)}>
                <${Icon} name="more" size=${18} />
            </button>`
        }
        <button class="button small ghost" data-part="grid-pick-done" onClick=${onDone}>${t("Done")}</button>
    </div>`;
}

/** The search that finds a card by its title (Kurowire's /), and flies to the one chosen. */
function Find({ cards, onGo, onClose }) {
    const [query, setQuery] = useState("");
    const field = useRef(null);

    useEffect(() => field.current?.focus({ preventScroll: true }), []);

    const words = query.trim().toLowerCase();
    const found = words === "" ? cards.slice(0, 8) : cards.filter((card) => card.title.toLowerCase().includes(words)).slice(0, 8);

    return html`<div class="grid-find" data-part="grid-find" role="dialog" aria-label=${t("Find a card")}>
        <input
            ref=${field}
            type="search"
            placeholder=${t("Find a card by its title")}
            aria-label=${t("Find a card by its title")}
            value=${query}
            onInput=${(event) => setQuery(event.currentTarget.value)}
            onKeyDown=${(event) => {
                if (event.key === "Escape") {
                    onClose();
                } else if (event.key === "Enter" && found[0] !== undefined) {
                    onGo(found[0].id);
                }
            }}
        />
        ${found.map(
            (card) => html`<button key=${card.id} class="grid-find-row" onClick=${() => onGo(card.id)}>
                <span class=${`grid-find-dot mood-${card.mood}`}></span><span class="grid-find-title">${card.title}</span><span class="muted">${card.label}</span>
            </button>`,
        )}
        ${found.length === 0 && html`<p class="muted grid-panel-none">${t("No card is called that.")}</p>`}
    </div>`;
}

/**
 * A card's menu: what can be done with it, as the page lists it (`items`: `{ label, small?, part, run, danger? }`): open,
 * answer, a message, a line, a subagent, fork, stop, archive, take off the grid (PP-702).
 */
function CardMenu({ at, title, items, onClose }) {
    // A long menu scrolls within the stage rather than running past its foot.
    const place = at.bottom === undefined ? `top:${at.y}px;max-height:calc(100% - ${at.y + 8}px);overflow-y:auto` : `bottom:${at.bottom}px;max-height:calc(100% - ${at.bottom + 8}px);overflow-y:auto`;

    return html`<div class="grid-menu" data-part="grid-menu" role="menu" aria-label=${title} style=${`left:${at.x}px;${place}`} onKeyDown=${(event) => event.key === "Escape" && onClose()}>
        ${items.map(
            (item) => html`<button
                key=${item.part}
                role=${item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked=${item.checked}
                class=${item.danger ? "danger" : ""}
                data-part=${item.part}
                onClick=${item.run}
            >${item.label}${item.small && html`<small>${item.small}</small>`}</button>`,
        )}
    </div>`;
}

/**
 * What was just done, with Undo, for a few seconds (Kurowire: moving, tidying and taking off are done at once, with an
 * Undo). With `titles`, `text` keeps their placeholders (`t("Joined {a} and {b}")`) and the sentence stays on one line,
 * each title cut with an ellipsis to fit (PP-717): a long session's title no longer wraps the toast over the cards.
 */
function Toast({ text, titles, onUndo, action, onClose }) {
    useEffect(() => {
        const timer = setTimeout(onClose, 6000);

        return () => clearTimeout(timer);
    }, [text, titles]);

    const pieces =
        titles === undefined
            ? text
            : text
                  .split(/\{(\w+)\}/)
                  .map((piece, index) =>
                      index % 2 === 1 && Object.hasOwn(titles, piece)
                          ? html`<span class="grid-toast-title" data-part="grid-toast-title" title=${titles[piece]}>${titles[piece]}</span>`
                          : piece === ""
                            ? null
                            : html`<span class="grid-toast-words">${index % 2 === 1 ? `{${piece}}` : piece}</span>`,
                  );

    return html`<div class="grid-toast" data-part="grid-toast" role="status">
        <span class=${titles === undefined ? "grid-toast-text" : "grid-toast-text titled"}>${pieces}</span>
        ${onUndo !== undefined && html`<button class="button small ghost" data-part="grid-undo" onClick=${onUndo}>${t("Undo")}</button>`}
        ${action !== undefined && html`<button class="button small ghost" data-part="grid-toast-action" onClick=${action.run}>${action.label}</button>`}
    </div>`;
}

    return { MakerMark, roleWords, Welcome, AddPanel, LinkedPanel, HiddenPanel, PickBar, Find, CardMenu, Toast, Kuro };
}
