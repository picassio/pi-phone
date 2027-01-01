// The Grid's large cards (PP-712), after Kurowire's (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire:
// `cards/agent-card.tsx`, `shell.tsx`, `conversation.tsx`, `ports.tsx`, `cells/cell-card.tsx`): an agent's card is its
// session's live conversation under a head that says who it is (Kuro, its name, the mark of its model's maker, its part,
// its model, its state, its subagents with a fold, collapse, its menu), with a message box in the card; collapsed, or
// zoomed out, the compact card (PP-701's) says the job instead; far out, a glance. A session's subagents are one cell: a
// row for each. Dots on a card's edges draw lines from it. The toolbar at the foot of the grid. Each draws what it is
// given; the page (`page.js`) holds the state and does the work.
//
// Ported from Kurowire ef20b2c (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire, PP-738): the head (`glance/face.tsx`
// `Face`, `RoleTag`), the pill (`glance/pill.tsx` `pillOf`, `PillView`), what a card says far out (`glance/far.tsx`
// `Named`: its face and the sign of its pill), and that a card says whether it leads (`cards/shell.tsx` `data-operator`).
import { HUB_SCALE } from "./geometry.js";
import { kuroOf } from "./kuro.js";
import { planStep, STUBS_NAMED } from "./model.js";
import { sight } from "./sight.js";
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
    // The signs of Kurowire's pills (`glance/pill.tsx`, Pi's icons there): ready, waiting, needs you, failed, done.
    "pill-dot": { fill: "M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z" },
    "pill-more": { fill: "M6 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z" },
    "pill-clock": { stroke: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 7.5V12l3 2" },
    "pill-warning": { stroke: "M12 3.5 2.5 20h19ZM12 9.5v4.5M12 17h.01" },
    "pill-check": { stroke: "M5 12.5l4.5 4.5L19 7" },
    // Answered, with more of its plan to do (PP-742, Kurowire's ForumIcon): words said, not all done.
    "pill-said": { stroke: "M4.5 5.5h15v10h-9l-4.5 3.5v-3.5h-1.5Z" },
    // A plan's line, folded and open (PP-742, Kurowire's ExpandMore, ExpandLess).
    "plan-more": { stroke: "M7 10l5 5 5-5" },
    "plan-less": { stroke: "M7 14l5-5 5 5" },
    // An eye shut: the cards one hides on a grid (PP-718).
    hidden: { stroke: "M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c5 0 8.5 4.5 9.5 6-.5.8-1.6 2.2-3.1 3.5M6.3 7.8C4.5 9 3.2 10.8 2.5 12c1 1.5 4.5 6 9.5 6 1.6 0 3-.4 4.2-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2" },
};

/** The sides of a card a line leaves from, where its dots are (Kurowire's ports). */
export const SIDES = ["left", "right", "top", "bottom"];

const coarse = matchMedia("(pointer: coarse)");

/**
 * How each of Kuro's moods looks in a pill, as Kurowire's `pillOf` (`glance/pill.tsx`): its look (the colour) and its sign
 * (`null`: the ring of one that runs). Kurowire's tones are pi-phone's moods: working works, waiting waits, needs calls,
 * failed hurt, answered glad (Done, new), idle awake (Ready) or asleep (Done).
 */
const LOOKS = {
    awake: ["ready", "pill-dot"],
    works: ["running", null],
    waits: ["waiting", "pill-more"],
    calls: ["needs", "pill-clock"],
    hurt: ["failed", "pill-warning"],
    glad: ["done", "pill-check"],
    asleep: ["done", "pill-check"],
};
/** Answered with more of its plan to do (PP-742, Kurowire's `ANSWERED`): its own look, the quiet one, and its sign. */
const SAID = ["answered", "pill-said"];
/** The most steps a bar draws as parts of their own (Kurowire's `PARTS`, `parts/steps-bar.tsx`): more read as one. */
const PARTS = 12;
/** A far ref's length, as the sheet sizes it: a longer one a little smaller, so it stays whole. */
const refLength = (ref) => (ref.length > 8 ? "l" : ref.length > 6 ? "m" : undefined);

export function cardPartsOf(pocket, say, sayN, { MakerMark }) {
    const { html, Icon, Markdown, Spinner, useEffect, useLayoutEffect, useRef, useState } = pocket;

    /**
     * What card `id` has on it (PP-739, `sight.js`; Kurowire's `useLookOf`, `cards/shell.tsx`): near all of it, from afar
     * its face, state and name, as a mark or out of sight nothing but its colour. Told to this card alone.
     */
    const useSight = (id) => {
        const [, redraw] = useState(0);

        useLayoutEffect(() => sight.listen(id, () => redraw((n) => n + 1)), [id]);

        return sight.of(id);
    };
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
    const StateRow = ({ mood, label, pill, model, time, stuck, left, leftLabel, showModel, extra, partly }) => html`<div class="grid-card-state">
        <${Pill} mood=${mood} word=${pill} title=${label} partly=${partly} />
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
     * Under a card, a way to each card it is linked to out of sight (PP-745), ported from Kurowire ef20b2c
     * `cards/stubs.tsx` `Ways`, `StubView`, `useLeaving` (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire): the first
     * `STUBS_NAMED` named (the link's mark, its name, where it is), a "+N" for the rest, which shows them all over what is
     * below (nothing moves) until one presses elsewhere or Escape. A press on one flies there (`onStub`). Each draw counted
     * (`stubs`): a card draws them again only as they change.
     */
    function Stubs({ stubs, onStub }) {
        const [all, setAll] = useState(false);
        const element = useRef(null);
        const first = stubs.slice(0, STUBS_NAMED);
        const more = stubs.length - first.length;
        const open = all && more > 0;

        countWork("stubs");

        useEffect(() => {
            if (!open) {
                return;
            }

            const leave = () => setAll(false);
            const onDown = ({ target }) => !(target instanceof Node && element.current?.contains(target)) && leave();
            const onKey = (event) => {
                if (event.key !== "Escape") {
                    return;
                }

                // It does this alone: what is selected stays so, and the button keeps the keys.
                event.stopPropagation();

                if (element.current?.contains(document.activeElement)) {
                    element.current.querySelector("[data-part='grid-stubs-more']")?.focus();
                }

                leave();
            };

            // Before the press does what it is for: the grid may keep it to itself.
            document.addEventListener("pointerdown", onDown, true);
            document.addEventListener("keydown", onKey, true);

            return () => {
                document.removeEventListener("pointerdown", onDown, true);
                document.removeEventListener("keydown", onKey, true);
            };
        }, [open]);

        const view = (stub) => html`<button
            key=${stub.id}
            class="grid-stub"
            data-part="grid-stub"
            data-stub=${stub.id}
            data-why=${stub.why}
            data-open=${stub.open ? "" : undefined}
            title=${t("Go to {title}", { title: stub.name })}
            aria-label=${t("Go to {title}, {where}", { title: stub.name, where: stub.at })}
            onClick=${() => onStub(stub.id)}
        >
            <${Glyph} name="link" size=${14} /><strong>${stub.name}</strong><span>${stub.at}</span>
        </button>`;

        return html`<div class="grid-stubs" data-part="grid-stubs" data-all=${open ? "" : undefined} ref=${element}>
            ${open ? html`<div class="grid-stubs-list">${stubs.map(view)}</div>` : first.map(view)}
            ${
                more > 0 &&
                html`<button
                    class="grid-stub"
                    data-part="grid-stubs-more"
                    aria-expanded=${open}
                    title=${open ? t("Show fewer") : tn(more, "Show {n} more", "Show {n} more")}
                    aria-label=${open ? t("Show fewer ways to linked cards") : tn(more, "Show {n} more way to a linked card", "Show {n} more ways to linked cards")}
                    onClick=${() => setAll(!open)}
                >
                    ${open ? t("Show fewer") : `+${more}`}
                </button>`
            }
        </div>`;
    }

    /** A card's ways elsewhere, made again only as they change (`key`): the same element tells Preact to leave them be. */
    const useStubs = (stubs, key, onStub) => {
        const made = useRef({ key: "", onStub: undefined, node: null });

        if (made.current.key !== key || made.current.onStub !== onStub) {
            made.current = { key, onStub, node: key === "" || stubs === undefined || onStub === undefined ? null : html`<${Stubs} stubs=${stubs} onStub=${onStub} />` };
        }

        return made.current.node;
    };

    /**
     * How it does, in one word and its colour, with its sign (Kurowire's `PillView`, `glance/pill.tsx`); `brief`: its sign
     * alone. An answer not seen yet has a dot on its corner. The ring of one that runs turns on the app's clock
     * (`motion.js` turns), not a looping CSS animation.
     */
    const Pill = ({ mood, word, title, brief = false, partly = false }) => {
        // Through, and its plan says there is more to do: Answered (PP-742, Kurowire's `pillOf` `partly`), its answer seen
        // or not: a session with a plan has answered, as Kurowire's idle `answered`.
        const [look, sign] = partly && (mood === "glad" || mood === "asleep" || mood === "awake") ? SAID : (LOOKS[mood] ?? LOOKS.awake);

        return html`<span class="grid-pill" data-mood=${mood} data-look=${look} data-new=${mood === "glad" ? "" : undefined} data-brief=${brief ? "" : undefined} title=${title}
            >${sign === null ? html`<span class="grid-spinner"></span>` : html`<${Glyph} name=${sign} size=${14} />`}<span class="grid-pill-word">${word}</span></span
        >`;
    };

    /**
     * How far a plan is, in as many parts as it has steps (PP-742, Kurowire's `StepsBar`, `parts/steps-bar.tsx`): past
     * `PARTS`, one part filled as far as it is.
     */
    const StepsBar = ({ done, of }) =>
        html`<span class="grid-steps" aria-hidden="true"
            >${of > PARTS
                ? html`<span class="grid-steps-part" style=${`--grid-share:${Math.round((done / of) * 1000) / 1000}`}></span>`
                : Array.from({ length: of }, (_, at) => html`<span key=${at} class="grid-steps-part" data-done=${at < done ? "" : undefined}></span>`)}</span
        >`;

    /** A plan's steps, each ticked, the one it is at, or to come (Kurowire's `Steps`, `glance/plan.tsx`). */
    const PlanSteps = ({ plan }) =>
        html`<ol class="grid-plan-steps" data-part="grid-plan-steps">
            ${plan.steps.map(
                (step, at) => html`<li key=${at} data-step=${at < plan.done ? "done" : at === plan.done ? "next" : "later"} aria-current=${at === plan.done ? "step" : undefined}>
                    <span class="grid-plan-sign" aria-hidden="true">${at < plan.done ? html`<${Glyph} name="pill-check" size=${14} />` : html`<i></i>`}</span>
                    <span>${step}</span>
                </li>`,
            )}
        </ol>`;

    /**
     * A session's plan under its card's head (PP-742, Kurowire's `PlanLine`, `glance/plan.tsx`): the step it is at (or
     * Plan, open), how long ago it said so once it is through (`plan.ago`), the bar, "3 of 7", and a press opens all its
     * steps. Grey when it is old (`data-plan`), green all done. `open`: its steps show; `onPlan(id)` opens or folds them.
     */
    const PlanLine = ({ id, title, plan, open, onPlan }) => {
        const of = plan.steps.length;

        return html`<section class="grid-plan" data-part="grid-plan" data-plan=${plan.look} aria-label=${t("{title}'s plan", { title })}>
            <button class="grid-plan-line" data-part="grid-plan-line" aria-expanded=${open} title=${plan.steps.map((step, at) => `${at < plan.done ? "\u2713" : "\u00b7"} ${step}`).join("\n")} onClick=${() => onPlan?.(id)}>
                <span class="grid-plan-at">${open ? t("Plan") : (planStep(plan) ?? t("All done"))}</span>
                ${plan.look === "old" && plan.ago !== "" && html`<span class="grid-plan-count" data-part="grid-plan-ago">${plan.ago}</span>`}
                <span class="grid-plan-bar"><${StepsBar} done=${plan.done} of=${of} /></span>
                <span class="grid-plan-count" data-part="grid-plan-count">${t("{done} of {of}", { done: plan.done, of })}</span>
                <${Glyph} name=${open ? "plan-less" : "plan-more"} size=${16} />
            </button>
            ${open && html`<${PlanSteps} plan=${plan} />`}
        </section>`;
    };

    /**
     * Where there is room for no more (Kurowire's `PlanBar`): the bar, and with `counts` "3 of 7" too; its steps for those
     * who point at it.
     */
    const PlanBar = ({ plan, counts = false }) => {
        const said = t("{done} of {of}", { done: plan.done, of: plan.steps.length });

        return html`<span class="grid-plan-small" data-part="grid-plan-bar" data-plan=${plan.look} role="img" aria-label=${t("Plan: {said} done", { said })} title=${plan.steps.map((step, at) => `${at < plan.done ? "\u2713" : "\u00b7"} ${step}`).join("\n")}
            ><${StepsBar} done=${plan.done} of=${plan.steps.length} />${counts && html`<span class="grid-plan-count">${said}</span>`}</span
        >`;
    };

    /**
     * What it is, in a tag by its name (Kurowire's `RoleTag`, `glance/face.tsx`; "always there, so a name is never taken for
     * it"): who leads in the lead's colour (the grid's main card, Main; a board's lead), else its board's key and part, a
     * subagent, or an agent.
     */
    const Role = ({ role, badges, leads }) =>
        html`<span class="grid-badge grid-role" data-role=${role} data-operator=${leads ? "" : undefined} data-part="grid-role">${badges.join(" · ")}</span>`;

    /** Who it is, as the compact card says it: the face, the title and the maker's mark; its part and model under them. */
    const Who = ({ mood, title, maker, tags, role, badges, leads }) => html`<div class="grid-card-head compact">
        <${Kuro} mood=${mood} />
        <div class="grid-card-who">
            <span class="grid-card-name"><strong class="grid-card-title">${title}</strong><${MakerMark} maker=${maker} /></span>
            <span class="grid-card-where"><${Role} role=${role} badges=${badges} leads=${leads} />${tags}</span>
        </div>
    </div>`;

    /**
     * An agent's card. Open and near: its head and its conversation with the message box (`talking`: it is in sight, and
     * the page let it ask for its conversation; else what it did last). Collapsed: the compact card. Zoomed out below
     * near, an open card shows the compact card too, in letters as large as at 100 % (`.grid-card-glance`); far out, the
     * glance. `onMore` opens its menu, `onFold` folds its subagents' cell, `onCollapse` collapses or opens it.
     */
    function AgentCard(props) {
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
            stubs,
            stubsKey,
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
            onStub,
            onAnswer,
            onCollapse,
            onSend,
            onAdd,
            onFocus,
            drafts,
            plan,
            planOpen,
            onPlan,
        } = props;
        // Through with a part of its plan only (PP-742): Answered, not Done.
        const partly = plan !== null && plan !== undefined && plan.done < plan.steps.length;
        // Under its name: its model, or whom it waits on while it waits (Kurowire's `detailOf`, "Waiting on Iris").
        const doing = waitsOn ?? model;
        // Its part (Kurowire's `roleOf`): the grid's main card's, a board's, a subagent's, else an agent's.
        const parts = hub && badges.length === 0 ? [t("Main")] : badges.length > 0 ? badges : [role === "subagent" ? t("Subagent") : t("Agent")];
        const part = hub ? "lead" : role;
        // Who leads stands out among those it leads (Kurowire's operators, `cards/shell.tsx` `leads`).
        const leads = hub || role === "lead";
        const chip = html`<${LinkedChip} id=${id} title=${title} linked=${linked} onLinked=${onLinked} />`;
        // Collapsed, its "+N" is in its state's line; open, in its head's tags (never in the glance, where nothing is pressed).
        const state = html`<${StateRow} mood=${mood} label=${label} pill=${pill} model=${model} time=${time} stuck=${stuck} left=${left} leftLabel=${leftLabel} showModel=${!collapsed} extra=${collapsed ? chip : null} partly=${partly} />`;
        const compact = html`<${Who} mood=${mood} title=${title} maker=${maker} role=${part} badges=${parts} leads=${leads} tags=${collapsed ? doing : where} />
            ${state}
            ${plan && html`<${PlanBar} plan=${plan} counts=${true} />`}
            <div class="grid-card-last">${collapsed ? (plan ? (planStep(plan) ?? step ?? job) : (step ?? job)) : last}</div>
            <${Foot} id=${id} schedule=${schedule} asks=${asks} onAnswer=${onAnswer} />`;

        // Near all of it; from afar its face, state and name; furthest out or out of sight its colour (PP-739).
        const seen = useSight(id);
        const plain = seen === "mark" || seen === "bare";
        // Its ways to the cards it is linked to out of sight (PP-745): near, and from afar while it says who it is.
        const ways = useStubs(stubs, stubsKey, onStub);

        // A card with something on it is a draw; one with nothing, its colour alone, a cheap one (PP-739).
        countWork(plain ? "card.plain" : "card");

        // The grid's main card (PP-719) is drawn larger, its box as much larger (the page's sizes): `w`, `h` are its own.
        return html`<div
            class=${`grid-card agent role-${role} ${collapsed ? "collapsed" : "open"} ${lifted ? "lifted" : ""} ${selected ? "selected" : ""} ${faded ? "faded" : ""} ${hub ? "hub" : ""} ${finished ? "finished" : ""} ${picked ? "picked" : ""}`}
            data-card=${id}
            data-sight=${seen}
            title=${seen === "mark" ? `${title}: ${label}` : undefined}
            data-mood=${mood}
            data-operator=${leads && !finished ? "" : undefined}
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
                seen !== "near"
                    ? null
                    : collapsed
                    ? html`<div class="grid-card-near">
                          ${compact}
                          <div class="grid-card-head-acts">
                              ${onCollapse !== undefined && html`<${HeadButton} part="grid-card-collapse" label=${t("Open {title}'s card", { title })} onClick=${() => onCollapse(id)}><${Glyph} name="expand" size=${16} /></${HeadButton}>`}
                              ${onMore !== undefined && html`<${HeadButton} part="grid-card-more" label=${t("{title}: what can be done", { title })} onClick=${(event) => onMore(id, event.currentTarget)}><${Glyph} name="more" size=${16} /></${HeadButton}>`}
                          </div>
                      </div>`
                    : html`<div class="grid-card-near">
                          <header class="grid-card-head large" data-grip="">
                              <div class="grid-face">
                                  <${Kuro} mood=${mood} />
                                  <div class="grid-card-who">
                                      <span class="grid-card-name"
                                          ><strong class="grid-card-title" title=${title}>${title}</strong><span class="grid-yields"><${MakerMark} maker=${maker} /></span
                                      ></span>
                                      <span class="grid-card-tags">
                                          <${Role} role=${part} badges=${parts} leads=${leads} />
                                          <span class="grid-card-model" title=${model}>${doing}</span>
                                          ${chip}
                                      </span>
                                  </div>
                                  <${Pill} mood=${mood} word=${pill} title=${waitsOn ?? label} partly=${partly} />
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
                          ${plan && html`<${PlanLine} id=${id} title=${title} plan=${plan} open=${planOpen} onPlan=${onPlan} />`}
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
            ${
                !plain &&
                html`<div class="grid-card-far" aria-hidden="true" data-len=${refLength(short)}>
                    <span class="grid-far-sign"><${Kuro} mood=${mood} /><span class="grid-far-mark" data-look=${(LOOKS[mood] ?? LOOKS.awake)[0]}></span></span>
                    <strong class="grid-far-ref" data-part="grid-far-ref">${short}</strong>
                    ${words !== "" && html`<span class="grid-far-words">${words}</span>`}
                    ${plan && html`<${PlanBar} plan=${plan} />`}
                    <${LinkedCount} linked=${onLinked === undefined ? 0 : linked} />
                </div>`
            }
            ${!plain && ways}
            ${hub && html`<span class="grid-hub-badge" data-part="grid-hub" aria-hidden="true">${t("Main")}</span>`}
            ${picked && html`<span class="grid-picked-mark" data-part="grid-picked" aria-hidden="true"><${Icon} name="check" size=${16} /></span>`}
            ${steers && !lifted && seen === "near" && html`<${Ports} title=${title} />`}
        </div>`;
    }

    /**
     * A session's subagents as one card (PP-712, Kurowire's cells): their name and how many, who leads them, what the
     * lead was last asked (its goal), a row for each (Kuro, name, part, what it does or was asked, its state and time; a
     * press opens its menu), and what can be done: a new subagent, a message to the lead, fold them behind it.
     */
    function CellCard({ id, lead, leadTitle, x, y, w, h, mood, label, pill, rows, more, goal, selected, lifted, faded, finished, steers, talking, onRow, onMore, onNewAgent, onMessage, onFold }) {
        const said = pocket.useTalk(talking ? lead : null);
        const asked = said?.items.findLast((item) => item.kind === "user")?.text ?? goal;
        const count = rows.length + more;
        const seen = useSight(id);

        countWork(seen === "near" || seen === "name" ? "card" : "card.plain");

        return html`<div
            class=${`grid-card grid-cell ${lifted ? "lifted" : ""} ${selected ? "selected" : ""} ${faded ? "faded" : ""} ${finished ? "finished" : ""}`}
            data-card=${id}
            data-sight=${seen}
            data-mood=${mood}
            style=${`transform:translate(${x}px,${y}px);width:${w}px;height:${h}px`}
            role="group"
            aria-label=${tn(count, "{title}'s {n} subagent, {state}", "{title}'s {n} subagents, {state}", { title: leadTitle, state: label })}
        >
            ${seen === "near" && html`<div class="grid-card-near">
                <header class="grid-card-head large" data-grip="">
                    <span class="grid-cell-mark"><${Glyph} name="cell" size=${20} /></span>
                    <div class="grid-card-who">
                        <strong class="grid-card-title">${t("Subagents")}</strong>
                        <span class="grid-card-where">${tn(count, "{n} agent · led by {lead}", "{n} agents · led by {lead}", { lead: leadTitle })}</span>
                    </div>
                    <${Pill} mood=${mood} word=${pill} title=${label} />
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
                                    ${row.plan && html`<${PlanBar} plan=${row.plan} counts=${true} />`}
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
                <div class="grid-card-state"><${Pill} mood=${mood} word=${pill} title=${label} /></div>
                <div class="grid-cell-faces">${rows.map((row) => html`<${Kuro} key=${row.card} mood=${row.mood} />`)}</div>
            </div>`}
            ${
                (seen === "near" || seen === "name") &&
                html`<div class="grid-card-far" aria-hidden="true">
                    <span class="grid-cell-mark"><${Glyph} name="cell" size=${28} /></span>
                    <strong>${tn(count, "{n} subagent", "{n} subagents")}</strong>
                </div>`
            }
        </div>`;
    }

    /**
     * Sessions given one goal as one card (PP-723, Kurowire's cells): the goal, how many and who leads them, a row for each
     * (Kuro, title, model, what it does, its state and time; a press opens its menu; the lead marked), and Tell everyone.
     */
    function GroupCard({ id, goal, leadTitle, x, y, w, h, mood, label, pill, rows, more, selected, lifted, finished, steers, stubs, stubsKey, onRow, onMore, onTell, onStub }) {
        const count = rows.length + more;
        const seen = useSight(id);
        const ways = useStubs(stubs, stubsKey, onStub);

        countWork(seen === "near" || seen === "name" ? "card" : "card.plain");

        return html`<div
            class=${`grid-card grid-cell grid-group ${lifted ? "lifted" : ""} ${selected ? "selected" : ""} ${finished ? "finished" : ""}`}
            data-card=${id}
            data-sight=${seen}
            data-mood=${mood}
            style=${`transform:translate(${x}px,${y}px);width:${w}px;height:${h}px`}
            role="group"
            aria-label=${tn(count, "Cell of {n} session, {state}", "Cell of {n} sessions, {state}", { state: label })}
        >
            ${seen === "near" && html`<div class="grid-card-near">
                <header class="grid-card-head large" data-grip="">
                    <span class="grid-cell-mark"><${Glyph} name="cell" size=${20} /></span>
                    <div class="grid-card-who">
                        <strong class="grid-card-title">${t("Cell")}</strong>
                        <span class="grid-card-where" title=${t("Led by {lead}", { lead: leadTitle })}>${tn(count, "{n} session", "{n} sessions")}</span>
                    </div>
                    <${Pill} mood=${mood} word=${pill} title=${label} />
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
                                    ${row.plan && html`<${PlanBar} plan=${row.plan} counts=${true} />`}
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
                <div class="grid-card-state"><${Pill} mood=${mood} word=${pill} title=${label} /></div>
                <div class="grid-cell-faces">${rows.map((row) => html`<${Kuro} key=${row.card} mood=${row.mood} />`)}</div>
            </div>`}
            ${
                (seen === "near" || seen === "name") &&
                html`<div class="grid-card-far" aria-hidden="true">
                    <span class="grid-cell-mark"><${Glyph} name="cell" size=${28} /></span>
                    <strong>${tn(count, "Cell of {n}", "Cell of {n}")}</strong>
                </div>`
            }
            ${(seen === "near" || seen === "name") && ways}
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

    // A card opened over the whole screen on a phone (PP-740, `inside.js`) draws its conversation, box and pill as the card does.
    return { AgentCard, CellCard, GroupCard, Toolbar, Glyph, Talk, CardComposer, Pill, PlanLine };
}
