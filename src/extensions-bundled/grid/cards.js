// The Grid's large cards (PP-712), after Kurowire's (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire:
// `cards/agent-card.tsx`, `shell.tsx`, `conversation.tsx`, `ports.tsx`, `cells/cell-card.tsx`): an agent's card is its
// session's live conversation under a head that says who it is (Kuro, its name, the mark of its model's maker, its part,
// its model, its state, its subagents with a fold, collapse, its menu), with a message box in the card; collapsed, or
// zoomed out, the compact card (PP-701's) says the job instead; far out, a glance. A session's subagents are one cell: a
// row for each. Dots on a card's edges draw lines from it. The toolbar at the foot of the grid. Each draws what it is
// given; the page (`page.js`) holds the state and does the work.
import { HUB_SCALE } from "./geometry.js";
import { kuroOf } from "./kuro.js";
import { countWork } from "./work.js";

/** Glyphs the app's icons do not have, drawn as they are: 24 by 24, in the current colour. */
const GLYPHS = {
    select: { fill: "M6 3.5v15.2l4.2-4.1 2.6 6 2.4-1-2.6-6h5.9Z" },
    pan: { stroke: "M12 3v18M3 12h18M12 3 9.5 5.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5" },
    link: { stroke: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" },
    layout: { stroke: "M4 5h16v5H4ZM4 14h7v5H4ZM14 14h6v5h-6Z" },
    note: { stroke: "M6 3h9l4 4v14H6ZM15 3v4h4M9 12h7M9 16h5" },
    cell: { stroke: "M12 3 20 7.5v9L12 21l-8-4.5v-9ZM12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" },
    collapse: { stroke: "M10 4v6H4M14 20v-6h6M4 10l6-6M20 14l-6 6" },
    expand: { stroke: "M4 10V4h6M20 14v6h-6M4 4l6 6M20 20l-6-6" },
    more: { fill: "M5 10.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6Zm7 0a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6Zm7 0a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6Z" },
    // An eye shut: the cards one hides on a grid (PP-718).
    hidden: { stroke: "M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c5 0 8.5 4.5 9.5 6-.5.8-1.6 2.2-3.1 3.5M6.3 7.8C4.5 9 3.2 10.8 2.5 12c1 1.5 4.5 6 9.5 6 1.6 0 3-.4 4.2-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2" },
};

/** The sides of a card a line leaves from, where its dots are (Kurowire's ports). */
export const SIDES = ["left", "right", "top", "bottom"];

const coarse = matchMedia("(pointer: coarse)");

/** The moods that light a card (PP-738): its corners' brackets, and far out an outline and a tint in its state's colour. */
const LIT = new Set(["works", "waits", "calls", "hurt", "glad"]);
/** A far ref's length, as the sheet sizes it: a longer one a little smaller, so it stays whole. */
const refLength = (ref) => (ref.length > 8 ? "l" : ref.length > 6 ? "m" : undefined);

export function cardPartsOf(pocket, say, sayN, { MakerMark }) {
    const { html, Icon, Markdown, Spinner, useLayoutEffect, useRef, useState } = pocket;
    const Kuro = kuroOf(html);
    const t = say;
    const tn = sayN;

    function Glyph({ name, size = 18 }) {
        const glyph = GLYPHS[name];

        return html`<svg class="grid-glyph" width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true">
            ${glyph.fill === undefined ? html`<path d=${glyph.stroke} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />` : html`<path d=${glyph.fill} fill="currentColor" />`}
        </svg>`;
    }

    /** A time of the server's as a clock shows it here: 09:46. */
    const clockOf = (at) => (at === undefined ? "" : new Date(at - (pocket.serverNow() - Date.now())).toLocaleTimeString(pocket.language(), { hour: "2-digit", minute: "2-digit" }));

    /** What happened, in the person's words (the server names them in English). */
    const eventWords = (text) => ({ Stopped: t("Stopped"), "Context compacted": t("Context compacted"), "Context cleared": t("Context cleared") })[text] ?? text;

    /** Copy a message's words, and say so. */
    const copy = (text) =>
        navigator.clipboard?.writeText(text).then(
            () => pocket.notify("info", t("Copied")),
            () => pocket.notify("error", t("This browser did not let the words be copied")),
        );

    /**
     * A session's conversation in its card, live (`pocket.useTalk`): what a person and Pi wrote, with their times, Pi's
     * steps between them, and what Pi writes now; it keeps to its end while one reads there. Only cards in sight ask for
     * theirs (the page decides), and only the newest items come.
     */
    function Talk({ session }) {
        countWork("talk");
        const talk = pocket.useTalk(session);
        const box = useRef(null);
        const atEnd = useRef(true);
        /** Each item's element, made once (PP-715): an item that did not change is the same object, and is not drawn again. */
        const [made] = useState(() => new WeakMap());

        useLayoutEffect(() => {
            if (atEnd.current && box.current !== null) {
                box.current.scrollTop = box.current.scrollHeight;
            }
        }, [talk]);

        if (talk === null) {
            return html`<div class="grid-talk loading" data-part="grid-talk"><${Spinner} /></div>`;
        }

        const { items, start, live } = talk;

        return html`<div
            class="grid-talk"
            ref=${box}
            data-part="grid-talk"
            onScroll=${(event) => {
                const element = event.currentTarget;

                atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
            }}
        >
            <p class="grid-talk-start">${start ? t("Start of conversation") : t("Earlier messages are in the session")}</p>
            ${items.map((item) => {
                let node = made.get(item);

                if (node === undefined) {
                    node = html`<${TalkItem} key=${`${item.kind}-${item.id}`} item=${item} session=${session} />`;
                    made.set(item, node);
                }

                return node;
            })}
            ${
                live.text !== undefined
                    ? (countWork("markdown.live"), html`<div class="grid-msg grid-msg-pi" data-part="grid-msg-live"><${Markdown} text=${live.text} class="grid-msg-md" cache=${false} conversationId=${session} /></div>`)
                    : live.busy && html`<p class="grid-msg-steps working">${live.steps > 0 ? tn(live.steps, "Working… {n} step", "Working… {n} steps") : t("Working…")}</p>`
            }
        </div>`;
    }

    /** One item of a card's conversation: what a person or Pi wrote, with its time; Pi's steps; what happened. */
    function TalkItem({ item, session }) {
        countWork("talk.item");

        switch (item.kind) {
            case "user":
                return html`<div class="grid-msg grid-msg-you" data-part="grid-msg-user">
                    <div class="grid-msg-bubble">
                        <span class="grid-msg-text">${item.text}</span>
                        <time class="grid-msg-time">${clockOf(item.at)}</time>
                    </div>
                </div>`;
            case "assistant":
                countWork("markdown");

                return html`<div class="grid-msg grid-msg-pi" data-part="grid-msg-pi">
                    <${Markdown} text=${item.text} class="grid-msg-md" conversationId=${session} />
                    <div class="grid-msg-foot">
                        <button class="icon-button grid-msg-copy" data-part="grid-msg-copy" title=${t("Copy")} aria-label=${t("Copy")} onClick=${() => copy(item.text)}>
                            <${Icon} name="copy" size=${14} />
                        </button>
                        <time class="grid-msg-time">${clockOf(item.at)}</time>
                    </div>
                </div>`;
            case "steps":
                return html`<p class="grid-msg-steps">${tn(item.count, "{n} step", "{n} steps")}</p>`;
            default:
                return html`<p class=${`grid-msg-event ${item.error ? "error" : ""}`}>${eventWords(item.text)}</p>`;
        }
    }

    /**
     * The message box in a card, as the app's: what to send to its session (as the person's own words), the + for more,
     * the mic, Send. Enter sends with a keyboard; on a touch screen it is a new line. What one wrote and did not send is
     * kept while the card goes out of sight (`drafts`).
     */
    function CardComposer({ id, session, title, drafts, onSend, onAdd, onFocus }) {
        const [text, setText] = useState(() => drafts.get(id) ?? "");
        const [sending, setSending] = useState(false);
        const box = useRef(null);
        const write = (value) => {
            setText(value);
            value === "" ? drafts.delete(id) : drafts.set(id, value);
        };
        const dictation = pocket.useDictation(box, (value) => write(value));
        const send = () => {
            const words = text.trim();

            if (words === "" || sending) {
                return;
            }

            dictation.stop(true);
            setSending(true);
            onSend(session, words).then((sent) => {
                setSending(false);

                if (sent) {
                    write("");
                }
            });
        };

        return html`<div class="grid-card-composer" data-part="grid-card-composer">
            <textarea
                ref=${box}
                rows="2"
                placeholder=${t("Message Pi…")}
                aria-label=${t("Message {title}", { title })}
                value=${text}
                readOnly=${sending}
                enterkeyhint=${coarse.matches ? "enter" : "send"}
                onInput=${(event) => write(event.currentTarget.value)}
                onFocus=${() => onFocus(id)}
                onKeyDown=${(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !coarse.matches) {
                        event.preventDefault();
                        send();
                    }
                }}
            ></textarea>
            <div class="grid-card-composer-row">
                <button class="icon-button" data-part="grid-card-add" title=${t("More for {title}", { title })} aria-label=${t("More for {title}", { title })} onClick=${(event) => onAdd(id, event.currentTarget)}>
                    <${Icon} name="plus" size=${16} />
                </button>
                <span class="grow"></span>
                <${pocket.MicButton} dictation=${dictation} part="grid-card-mic" />
                <button class=${`icon-button grid-card-send ${text.trim() === "" ? "" : "ready"}`} data-part="grid-card-send" title=${t("Send")} aria-label=${t("Send")} disabled=${text.trim() === "" || sending} onClick=${send}>
                    ${sending ? html`<${Spinner} />` : html`<${Icon} name="send" size=${16} />`}
                </button>
            </div>
        </div>`;
    }

    /** The dots on a card's edges: drag from one to another card to draw a line between them; a tap starts "Connect to…". */
    function Ports({ title }) {
        return SIDES.map(
            (side) => html`<button
                key=${side}
                class="grid-port"
                data-port=${side}
                data-part="grid-port"
                tabindex="-1"
                aria-label=${t("Draw a line from {title}", { title })}
                title=${t("Drag to another card to join them")}
            ></button>`,
        );
    }

    /** A head's small button: a glyph or an icon, its words for those who point at it. */
    const HeadButton = ({ part, label, onClick, children, pressed }) =>
        html`<button class="grid-head-button" data-part=${part} title=${label} aria-label=${label} aria-pressed=${pressed} onClick=${onClick}>${children}</button>`;

    /** Its state in a word, with its model and how long it works or rests, and what its commands left running. */
    const StateRow = ({ mood, label, pill, model, time, stuck, left, leftLabel, showModel, extra }) => html`<div class="grid-card-state">
        <span class="grid-pill" data-mood=${mood} title=${label}>${pill}</span>
        ${extra}
        ${
            left !== undefined &&
            html`<button class="grid-card-left" data-part="grid-card-left" aria-label=${leftLabel} title=${leftLabel} onClick=${() => pocket.showRunning()}>
                <${Icon} name="terminal" size=${16} />${left}
            </button>`
        }
        <span class="grid-card-model">${showModel ? model : ""}</span>
        <span class=${`grid-card-time ${stuck ? "stuck" : ""}`} title=${stuck ? t("This step has gone on for over a minute") : undefined}>${time}</span>
    </div>`;

    /** Its next schedule, and Answer while Pi asks. */
    const Foot = ({ id, schedule, asks, onAnswer }) =>
        (schedule || asks) &&
        html`<div class="grid-card-foot">
            ${schedule && html`<span class="grid-card-schedule" data-part="grid-schedule" title=${schedule}><${Icon} name="clock" size=${14} /><span>${schedule}</span></span>`}
            ${asks && onAnswer !== undefined && html`<button class="button small grid-answer" data-part="grid-answer" onClick=${(event) => (event.stopPropagation(), onAnswer(id))}>${t("Answer")}</button>`}
        </div>`;

    /**
     * Its "+N linked" (PP-718): how many sessions are linked to it and not on this grid (forks, the sessions it started, its
     * board's, those it messaged lately); a press lists them, to put by it. None when there are none. A small mark in its
     * line of tags (its state's, collapsed), so its title keeps its room; a thumb's 40 to press, beyond the mark.
     */
    const LinkedChip = ({ id, title, linked, onLinked }) =>
        linked > 0 &&
        onLinked !== undefined &&
        html`<button
            class="grid-linked"
            data-part="grid-linked"
            title=${tn(linked, "{n} linked session not on this grid", "{n} linked sessions not on this grid")}
            aria-label=${tn(linked, "{title}: {n} linked session not on this grid", "{title}: {n} linked sessions not on this grid", { title })}
            onClick=${() => onLinked(id)}
        >
            <span class="grid-linked-mark"><${Glyph} name="link" size=${12} />+${linked}</span>
        </button>`;
    /** The same number, far out or in a card's glance: words would not read there, and nothing there is pressed. */
    const LinkedCount = ({ linked }) => linked > 0 && html`<span class="grid-linked-count" aria-hidden="true">+${linked}</span>`;

    /**
     * Its part as a small pill in the colour of its role (PP-738, Kurowire's role tags): a board's key and Lead (magenta,
     * as the lead's tinted body), Task, Subagent. None for a session with no part.
     */
    const Role = ({ role, badges }) =>
        badges.length > 0 &&
        html`<span class="grid-badge grid-role" data-role=${role} data-part="grid-role">${badges.join(" · ")}</span>`;

    /** Who it is, as the compact card says it: the face, the title and the maker's mark; its part and model under them. */
    const Who = ({ mood, title, maker, tags, role, badges }) => html`<div class="grid-card-head compact">
        <${Kuro} mood=${mood} />
        <div class="grid-card-who">
            <span class="grid-card-name"><strong class="grid-card-title">${title}</strong><${MakerMark} maker=${maker} /></span>
            <span class="grid-card-where"><${Role} role=${role} badges=${badges} />${tags}</span>
        </div>
    </div>`;

    /**
     * An agent's card. Open and near: its head and its conversation with the message box (`talking`: it is in sight, and
     * the page let it ask for its conversation; else what it did last). Collapsed: the compact card. Zoomed out below
     * near, an open card shows the compact card too, in letters as large as at 100 % (`.grid-card-glance`); far out, the
     * glance. `onMore` opens its menu, `onFold` folds its subagents' cell, `onCollapse` collapses or opens it.
     */
    function AgentCard(props) {
        countWork("card");
        const {
            id,
            session,
            x,
            y,
            w,
            h,
            mood,
            label,
            pill,
            title,
            where,
            model,
            maker,
            role,
            badges,
            last,
            job,
            step,
            stuck,
            time,
            left,
            leftLabel,
            lifted,
            collapsed,
            selected,
            talking,
            steers,
            fold,
            folded,
            schedule,
            asks,
            faded,
            linked,
            hub,
            finished,
            picked,
            short,
            words,
            waitsOn,
            open,
            onMore,
            onFold,
            onLinked,
            onAnswer,
            onCollapse,
            onSend,
            onAdd,
            onFocus,
            drafts,
        } = props;
        // Under its name: its model, or whom it waits on while it waits (PP-738, Kurowire's "Waiting on Iris").
        const doing = waitsOn ?? model;
        // Its part: a board's, else the grid's main card's (Kurowire's "Operator"), in the lead's colour.
        const parts = hub && badges.length === 0 ? [t("Main")] : badges;
        const part = hub ? "lead" : role;
        const chip = html`<${LinkedChip} id=${id} title=${title} linked=${linked} onLinked=${onLinked} />`;
        // Collapsed, its "+N" is in its state's line; open, in its head's tags (never in the glance, where nothing is pressed).
        const state = html`<${StateRow} mood=${mood} label=${label} pill=${pill} model=${model} time=${time} stuck=${stuck} left=${left} leftLabel=${leftLabel} showModel=${!collapsed} extra=${collapsed ? chip : null} />`;
        const compact = html`<${Who} mood=${mood} title=${title} maker=${maker} role=${part} badges=${parts} tags=${collapsed ? doing : where} />
            ${state}
            <div class="grid-card-last">${collapsed ? (step ?? job) : last}</div>
            <${Foot} id=${id} schedule=${schedule} asks=${asks} onAnswer=${onAnswer} />`;

        const lit = !finished && (LIT.has(mood) || hub || role === "lead");

        // The grid's main card (PP-719) is drawn larger, its box as much larger (the page's sizes): `w`, `h` are its own.
        return html`<div
            class=${`grid-card agent role-${role} ${collapsed ? "collapsed" : "open"} ${lifted ? "lifted" : ""} ${selected ? "selected" : ""} ${faded ? "faded" : ""} ${hub ? "hub" : ""} ${finished ? "finished" : ""} ${picked ? "picked" : ""} ${lit ? "lit" : ""}`}
            data-card=${id}
            data-mood=${mood}
            style=${`transform:translate(${x}px,${y}px)${hub ? ` scale(${HUB_SCALE})` : ""};width:${w}px;height:${h}px`}
            role="group"
            tabindex="0"
            aria-label=${hub ? t("{title}, the main card, {state}", { title, state: label }) : `${title}, ${label}`}
            onKeyDown=${(event) => {
                if (event.key === "Enter" && event.target === event.currentTarget) {
                    event.preventDefault();
                    open(id);
                }
            }}
        >
            ${
                collapsed
                    ? html`<div class="grid-card-near">
                          ${compact}
                          <div class="grid-card-head-acts">
                              ${onCollapse !== undefined && html`<${HeadButton} part="grid-card-collapse" label=${t("Open {title}'s card", { title })} onClick=${() => onCollapse(id)}><${Glyph} name="expand" size=${16} /></${HeadButton}>`}
                              ${onMore !== undefined && html`<${HeadButton} part="grid-card-more" label=${t("{title}: what can be done", { title })} onClick=${(event) => onMore(id, event.currentTarget)}><${Glyph} name="more" size=${16} /></${HeadButton}>`}
                          </div>
                      </div>`
                    : html`<div class="grid-card-near">
                          <header class="grid-card-head large" data-grip="">
                              <${Kuro} mood=${mood} />
                              <div class="grid-card-who">
                                  <span class="grid-card-name"><strong class="grid-card-title" title=${title}>${title}</strong><${MakerMark} maker=${maker} /></span>
                                  <span class="grid-card-tags">
                                      <${Role} role=${part} badges=${parts} />
                                      <span class="grid-card-model" title=${model}>${doing}</span>
                                      ${chip}
                                      <span class="grid-pill" data-mood=${mood} title=${label}>${pill}</span>
                                  </span>
                              </div>
                              ${
                                  fold !== undefined &&
                                  html`<button
                                      class=${`grid-head-fold ${folded ? "folded" : ""}`}
                                      data-part="grid-fold"
                                      aria-pressed=${folded}
                                      title=${folded ? tn(fold.count, "Show its {n} subagent", "Show its {n} subagents") : tn(fold.count, "Fold its {n} subagent behind it", "Fold its {n} subagents behind it")}
                                      aria-label=${folded ? tn(fold.count, "Show its {n} subagent", "Show its {n} subagents") : tn(fold.count, "Fold its {n} subagent behind it", "Fold its {n} subagents behind it")}
                                      onClick=${() => onFold(id)}
                                  >
                                      ${fold.count}
                                      ${folded && fold.calls > 0 && html`<span class="grid-fold-mark calls"></span>`}
                                      ${folded && fold.calls === 0 && fold.hurt > 0 && html`<span class="grid-fold-mark hurt"></span>`}
                                      ${folded && fold.calls === 0 && fold.hurt === 0 && fold.works > 0 && html`<span class="grid-fold-mark works"></span>`}
                                      <${Icon} name="chevron" size=${12} />
                                  </button>`
                              }
                              ${onCollapse !== undefined && html`<${HeadButton} part="grid-card-collapse" label=${t("Collapse {title}'s card", { title })} onClick=${() => onCollapse(id)}><${Glyph} name="collapse" size=${16} /></${HeadButton}>`}
                              ${onMore !== undefined && html`<${HeadButton} part="grid-card-more" label=${t("{title}: what can be done", { title })} onClick=${(event) => onMore(id, event.currentTarget)}><${Glyph} name="more" size=${16} /></${HeadButton}>`}
                          </header>
                          <div class="grid-card-body">
                              ${
                                  talking
                                      ? html`<${Talk} session=${session} />`
                                      : html`<div class="grid-card-summary">
                                            ${state}
                                            <div class="grid-card-last">${last}</div>
                                            <${Foot} id=${id} schedule=${schedule} asks=${asks} onAnswer=${onAnswer} />
                                        </div>`
                              }
                              ${talking && asks && onAnswer !== undefined && html`<div class="grid-card-asks"><${Foot} id=${id} asks=${asks} onAnswer=${onAnswer} /></div>`}
                              ${talking && steers && html`<${CardComposer} id=${id} session=${session} title=${title} drafts=${drafts} onSend=${onSend} onAdd=${onAdd} onFocus=${onFocus} />`}
                          </div>
                      </div>
                      <div class="grid-card-glance" aria-hidden="true">${compact}<${LinkedCount} linked=${onLinked === undefined ? 0 : linked} /></div>`
            }
            <div class="grid-card-far" aria-hidden="true" data-len=${refLength(short)}>
                <${Kuro} mood=${mood} />
                <strong class="grid-far-ref" data-part="grid-far-ref">${short}</strong>
                ${words !== "" && html`<span class="grid-far-words">${words}</span>`}
                <${LinkedCount} linked=${onLinked === undefined ? 0 : linked} />
            </div>
            ${hub && html`<span class="grid-hub-badge" data-part="grid-hub" aria-hidden="true">${t("Main")}</span>`}
            ${picked && html`<span class="grid-picked-mark" data-part="grid-picked" aria-hidden="true"><${Icon} name="check" size=${16} /></span>`}
            ${steers && !lifted && html`<${Ports} title=${title} />`}
        </div>`;
    }

    /**
     * A session's subagents as one card (PP-712, Kurowire's cells): their name and how many, who leads them, what the
     * lead was last asked (its goal), a row for each (Kuro, name, part, what it does or was asked, its state and time; a
     * press opens its menu), and what can be done: a new subagent, a message to the lead, fold them behind it.
     */
    function CellCard({ id, lead, leadTitle, x, y, w, h, mood, label, pill, rows, more, goal, selected, lifted, faded, finished, steers, talking, onRow, onMore, onNewAgent, onMessage, onFold }) {
        countWork("card");
        const said = pocket.useTalk(talking ? lead : null);
        const asked = said?.items.findLast((item) => item.kind === "user")?.text ?? goal;
        const count = rows.length + more;

        return html`<div
            class=${`grid-card grid-cell ${lifted ? "lifted" : ""} ${selected ? "selected" : ""} ${faded ? "faded" : ""} ${finished ? "finished" : ""} ${!finished && LIT.has(mood) ? "lit" : ""}`}
            data-card=${id}
            data-mood=${mood}
            style=${`transform:translate(${x}px,${y}px);width:${w}px;height:${h}px`}
            role="group"
            aria-label=${tn(count, "{title}'s {n} subagent, {state}", "{title}'s {n} subagents, {state}", { title: leadTitle, state: label })}
        >
            <div class="grid-card-near">
                <header class="grid-card-head large" data-grip="">
                    <span class="grid-cell-mark"><${Glyph} name="cell" size=${20} /></span>
                    <div class="grid-card-who">
                        <strong class="grid-card-title">${t("Subagents")}</strong>
                        <span class="grid-card-where">${tn(count, "{n} agent · led by {lead}", "{n} agents · led by {lead}", { lead: leadTitle })}</span>
                    </div>
                    <span class="grid-pill" data-mood=${mood} title=${label}>${pill}</span>
                    ${onMore !== undefined && html`<${HeadButton} part="grid-card-more" label=${t("{title}: what can be done", { title: t("Subagents") })} onClick=${(event) => onMore(id, event.currentTarget)}><${Glyph} name="more" size=${16} /></${HeadButton}>`}
                </header>
                <p class="grid-cell-goal" title=${asked ?? ""}>${asked ?? ""}</p>
                <ul class="grid-cell-rows">
                    ${rows.map(
                        (row) => html`<li key=${row.card}>
                            <button class="grid-cell-row" data-member=${row.card} data-part="grid-cell-row" aria-label=${`${row.title}, ${row.label}`} onClick=${(event) => onRow(row.card, event.currentTarget)}>
                                <${Kuro} mood=${row.mood} />
                                <span class="grid-cell-who">
                                    <span class="grid-cell-name"><strong>${row.title}</strong>${row.model && html`<span class="grid-badge">${row.model}</span>`}</span>
                                    <span class="grid-cell-task" title=${row.task || undefined}>${row.task || t("No task yet")}</span>
                                </span>
                                <span class="grid-cell-state" data-mood=${row.mood} title=${row.label}>
                                    <span class="grid-cell-dot"></span>
                                    <span class=${`grid-card-time ${row.stuck ? "stuck" : ""}`}>${row.time}</span>
                                </span>
                            </button>
                        </li>`,
                    )}
                </ul>
                ${more > 0 && html`<p class="grid-cell-more">${tn(more, "and {n} more", "and {n} more")}</p>`}
                <footer class="grid-cell-foot">
                    ${steers && html`<${HeadButton} part="grid-cell-new" label=${t("New subagent of {title}…", { title: leadTitle })} onClick=${() => onNewAgent(lead)}><${Icon} name="plus" size=${16} /></${HeadButton}>`}
                    ${steers && html`<${HeadButton} part="grid-cell-message" label=${t("Message {title}…", { title: leadTitle })} onClick=${() => onMessage(lead)}><${Icon} name="chat" size=${16} /></${HeadButton}>`}
                    <${HeadButton} part="grid-cell-fold" label=${tn(count, "Fold its {n} subagent behind it", "Fold its {n} subagents behind it")} onClick=${() => onFold(`s${lead}`)}><${Glyph} name="collapse" size=${16} /></${HeadButton}>
                </footer>
            </div>
            <div class="grid-card-glance" aria-hidden="true">
                <div class="grid-card-head compact">
                    <span class="grid-cell-mark"><${Glyph} name="cell" size=${20} /></span>
                    <div class="grid-card-who">
                        <strong class="grid-card-title">${t("Subagents")}</strong>
                        <span class="grid-card-where">${tn(count, "{n} agent · led by {lead}", "{n} agents · led by {lead}", { lead: leadTitle })}</span>
                    </div>
                </div>
                <div class="grid-card-state"><span class="grid-pill" data-mood=${mood}>${pill}</span></div>
                <div class="grid-cell-faces">${rows.map((row) => html`<${Kuro} key=${row.card} mood=${row.mood} />`)}</div>
            </div>
            <div class="grid-card-far" aria-hidden="true">
                <span class="grid-cell-mark"><${Glyph} name="cell" size=${28} /></span>
                <strong>${tn(count, "{n} subagent", "{n} subagents")}</strong>
            </div>
        </div>`;
    }

    /**
     * Sessions given one goal as one card (PP-723, Kurowire's cells): the goal, how many and who leads them, a row for each
     * (Kuro, title, model, what it does, its state and time; a press opens its menu; the lead marked), and Tell everyone.
     */
    function GroupCard({ id, goal, leadTitle, x, y, w, h, mood, label, pill, rows, more, selected, lifted, finished, steers, onRow, onMore, onTell }) {
        countWork("card");
        const count = rows.length + more;

        return html`<div
            class=${`grid-card grid-cell grid-group ${lifted ? "lifted" : ""} ${selected ? "selected" : ""} ${finished ? "finished" : ""} ${!finished && LIT.has(mood) ? "lit" : ""}`}
            data-card=${id}
            data-mood=${mood}
            style=${`transform:translate(${x}px,${y}px);width:${w}px;height:${h}px`}
            role="group"
            aria-label=${tn(count, "Cell of {n} session, {state}", "Cell of {n} sessions, {state}", { state: label })}
        >
            <div class="grid-card-near">
                <header class="grid-card-head large" data-grip="">
                    <span class="grid-cell-mark"><${Glyph} name="cell" size=${20} /></span>
                    <div class="grid-card-who">
                        <strong class="grid-card-title">${t("Cell")}</strong>
                        <span class="grid-card-where" title=${t("Led by {lead}", { lead: leadTitle })}>${tn(count, "{n} session", "{n} sessions")}</span>
                    </div>
                    <span class="grid-pill" data-mood=${mood} title=${label}>${pill}</span>
                    <${HeadButton} part="grid-card-more" label=${t("{title}: what can be done", { title: t("Cell") })} onClick=${(event) => onMore(id, event.currentTarget)}><${Glyph} name="more" size=${16} /></${HeadButton}>
                </header>
                <p class="grid-cell-goal" data-part="grid-group-goal" title=${goal}>${goal}</p>
                <ul class="grid-cell-rows">
                    ${rows.map(
                        (row) => html`<li key=${row.card}>
                            <button class="grid-cell-row" data-member=${row.card} data-part="grid-group-row" aria-label=${`${row.title}, ${row.label}`} onClick=${(event) => onRow(row.card, event.currentTarget)}>
                                <${Kuro} mood=${row.mood} />
                                <span class="grid-cell-who">
                                    <span class="grid-cell-name"><strong>${row.title}</strong>${row.lead && html`<span class="grid-badge">${t("Lead")}</span>`}${row.model && html`<span class="grid-badge">${row.model}</span>`}</span>
                                    <span class="grid-cell-task" title=${row.task || undefined}>${row.task || t("No task yet")}</span>
                                </span>
                                <span class="grid-cell-state" data-mood=${row.mood} title=${row.label}>
                                    <span class="grid-cell-dot"></span>
                                    <span class=${`grid-card-time ${row.stuck ? "stuck" : ""}`}>${row.time}</span>
                                </span>
                            </button>
                        </li>`,
                    )}
                </ul>
                ${more > 0 && html`<p class="grid-cell-more">${tn(more, "and {n} more", "and {n} more")}</p>`}
                <footer class="grid-cell-foot">
                    ${steers && html`<button class="button small" data-part="grid-group-tell" onClick=${() => onTell(id)}><${Icon} name="chat" size=${16} /><span>${t("Tell everyone")}</span></button>`}
                </footer>
            </div>
            <div class="grid-card-glance" aria-hidden="true">
                <div class="grid-card-head compact">
                    <span class="grid-cell-mark"><${Glyph} name="cell" size=${20} /></span>
                    <div class="grid-card-who">
                        <strong class="grid-card-title">${goal}</strong>
                        <span class="grid-card-where">${tn(count, "{n} session · led by {lead}", "{n} sessions · led by {lead}", { lead: leadTitle })}</span>
                    </div>
                </div>
                <div class="grid-card-state"><span class="grid-pill" data-mood=${mood}>${pill}</span></div>
                <div class="grid-cell-faces">${rows.map((row) => html`<${Kuro} key=${row.card} mood=${row.mood} />`)}</div>
            </div>
            <div class="grid-card-far" aria-hidden="true">
                <span class="grid-cell-mark"><${Glyph} name="cell" size=${28} /></span>
                <strong>${tn(count, "Cell of {n}", "Cell of {n}")}</strong>
            </div>
        </div>`;
    }

    /**
     * The toolbar at the foot of the grid (Kurowire's): select or pan, + Agent (a new session in the middle of the view)
     * with its menu, a note, a line from the selected card, tidy up, and more.
     */
    function Toolbar({ tool, steers, onTool, onAgent, onAgentMenu, onNote, onLink, onLayout, onMore, canLayout, linking }) {
        return html`<div class="grid-toolbar" data-part="grid-toolbar" role="toolbar" aria-label=${t("Grid tools")}>
            <button class=${`grid-tool ${tool === "select" ? "on" : ""}`} data-part="grid-tool-select" aria-pressed=${tool === "select"} title=${t("Select (V)")} aria-label=${t("Select")} onClick=${() => onTool("select")}>
                <${Glyph} name="select" />
            </button>
            <button class=${`grid-tool ${tool === "pan" ? "on" : ""}`} data-part="grid-tool-pan" aria-pressed=${tool === "pan"} title=${t("Move around (H): a drag on a card moves the grid")} aria-label=${t("Move around")} onClick=${() => onTool("pan")}>
                <${Glyph} name="pan" />
            </button>
            ${
                steers &&
                html`<span class="grid-toolbar-sep" aria-hidden="true"></span>
                    <span class="grid-agent">
                        <button class="grid-agent-main" data-part="grid-new-agent" title=${t("A new session in the middle of the view")} aria-label=${t("Agent")} onClick=${onAgent}>
                            <${Icon} name="plus" size=${16} /><span>${t("Agent")}</span>
                        </button>
                        <button class="grid-agent-caret" data-part="grid-agent-menu" aria-haspopup="menu" title=${t("More ways to add")} aria-label=${t("More ways to add")} onClick=${(event) => onAgentMenu(event.currentTarget)}>
                            <${Icon} name="chevron" size=${16} />
                        </button>
                    </span>
                    <button class="grid-tool" data-part="grid-tool-note" title=${t("A note in the middle of the view")} aria-label=${t("New note")} onClick=${onNote}><${Glyph} name="note" /></button>
                    <button class=${`grid-tool ${linking ? "on" : ""}`} data-part="grid-tool-link" aria-pressed=${linking} title=${t("Draw a line from the selected card")} aria-label=${t("Draw a line")} onClick=${onLink}><${Glyph} name="link" /></button>
                    <button class="grid-tool" data-part="grid-tidy" title=${t("Tidy up the grid (Shift+T)")} aria-label=${t("Tidy up the grid")} disabled=${!canLayout} onClick=${onLayout}><${Glyph} name="layout" /></button>`
            }
            <button class="grid-tool" data-part="grid-tool-more" aria-haspopup="menu" title=${t("More")} aria-label=${t("More")} onClick=${(event) => onMore(event.currentTarget)}><${Glyph} name="more" /></button>
        </div>`;
    }

    return { AgentCard, CellCard, GroupCard, Toolbar, Glyph };
}
