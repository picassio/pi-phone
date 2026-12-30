// Acting on the Grid (PP-702), after Kurowire's (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire): the menu where a
// finger is held on the empty grid, the new session's box, a message box (one piece: PP-712's large cards put it inside
// the card), the question before a stop, an archive or a removal (what is lost, named; Cancel first), a line's sheet (what
// went along it, answers back, cut), the Activity (Tasks / Everything), a note as a card (edited where it is, with who is
// told of it), and the bar while a line is being drawn ("Connect to…"). Each draws what it is given; the page holds the
// state and does the work.

export function actPartsOf(pocket, say, sayN) {
    const { html, Icon, Switch, useEffect, useMemo, useRef, useState } = pocket;
    const t = say;
    const tn = sayN;

/** A menu at a point: where a finger was held on the empty grid, or a mouse's right button. */
function PressMenu({ at, onSession, onNote, onClose, canNote }) {
    return html`<div class="grid-menu" data-part="grid-press-menu" role="menu" aria-label=${t("Here")} style=${`left:${at.x}px;top:${at.y}px`} onKeyDown=${(event) => event.key === "Escape" && onClose()}>
        <button role="menuitem" data-part="grid-new-here" onClick=${onSession}>${t("New session here…")}</button>
        ${canNote && html`<button role="menuitem" data-part="grid-note-here" onClick=${onNote}>${t("Note here")}<small>${t("a page in Documents")}</small></button>`}
    </div>`;
}

/**
 * A message box: what to send, Enter or the button sends it (Shift+Enter a new line). One piece, so PP-712's large cards
 * hold it in the card itself; here in the dialogs that send.
 */
function Composer({ placeholder, label, sending, onSend, autofocus = true, part = "grid-composer" }) {
    const [text, setText] = useState("");
    const field = useRef(null);

    useEffect(() => {
        if (autofocus) {
            field.current?.focus({ preventScroll: true });
        }
    }, []);

    const send = () => {
        if (text.trim() !== "" && !sending) {
            onSend(text.trim(), () => setText(""));
        }
    };

    return html`<div class="grid-composer" data-part=${part}>
        <textarea
            ref=${field}
            rows="3"
            placeholder=${placeholder}
            aria-label=${label}
            value=${text}
            onInput=${(event) => setText(event.currentTarget.value)}
            onKeyDown=${(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                    event.preventDefault();
                    send();
                }
            }}
        ></textarea>
        <button class="icon-button primary" data-part="grid-composer-send" title=${t("Send")} aria-label=${t("Send")} disabled=${text.trim() === "" || sending} onClick=${send}>
            <${Icon} name="send" size=${18} />
        </button>
    </div>`;
}

/** A box over the grid: a title, what it holds, its buttons; Escape closes it. */
function Dialog({ title, part, onClose, children, foot }) {
    return html`<div class="grid-panel grid-dialog" data-part=${part} role="dialog" aria-label=${title} onKeyDown=${(event) => event.key === "Escape" && onClose()}>
        <header class="grid-panel-head">
            <strong>${title}</strong>
            <button class="icon-button" aria-label=${t("Close")} title=${t("Close")} onClick=${onClose}><${Icon} name="close" size=${18} /></button>
        </header>
        ${children}
        ${foot && html`<footer class="grid-panel-foot">${foot}</footer>`}
    </div>`;
}

/**
 * A new session where the finger was held (or the empty grid's Start): what to do first (its first message), a title
 * if one wants, and where it works (a folder; the app's default when empty).
 */
function NewSession({ folder, busy, onStart, onClose }) {
    const [message, setMessage] = useState("");
    const [title, setTitle] = useState("");
    const [cwd, setCwd] = useState(folder ?? "");
    const field = useRef(null);

    useEffect(() => field.current?.focus({ preventScroll: true }), []);

    const start = () => !busy && onStart({ message: message.trim(), title: title.trim(), cwd: cwd.trim() });

    return html`<${Dialog}
        title=${t("New session here")}
        part="grid-new-session"
        onClose=${onClose}
        foot=${html`<button class="button ghost" onClick=${onClose}>${t("Cancel")}</button>
            <button class="button primary" data-part="grid-new-start" disabled=${busy} onClick=${start}>${message.trim() === "" ? t("Start empty") : t("Start")}</button>`}
    >
        <label class="grid-field">
            <span>${t("What should it do first?")}</span>
            <textarea ref=${field} rows="3" class="grid-goal" data-part="grid-new-message" placeholder=${t("Its first message (it can wait)")} value=${message} onInput=${(event) => setMessage(event.currentTarget.value)}></textarea>
        </label>
        <label class="grid-field">
            <span>${t("Title")}</span>
            <input class="grid-panel-search" data-part="grid-new-title" placeholder=${t("From its first message")} value=${title} onInput=${(event) => setTitle(event.currentTarget.value)} />
        </label>
        <label class="grid-field">
            <span>${t("Folder")}</span>
            <input class="grid-panel-search" data-part="grid-new-folder" placeholder=${t("The app's default folder")} value=${cwd} onInput=${(event) => setCwd(event.currentTarget.value)} />
        </label>
    <//>`;
}

/** A message to a session, as the person's own words (the card's message box in PP-712). */
function SendDialog({ title, sending, onSend, onClose, placeholder, heading }) {
    return html`<${Dialog} title=${heading ?? t("Message {title}", { title })} part="grid-send" onClose=${onClose}>
        <${Composer} placeholder=${placeholder ?? t("Your message")} label=${t("Your message")} sending=${sending} onSend=${onSend} />
    <//>`;
}

/** What a stop, an archive or a removal ends, as the server named it (`loss`), in words. */
const lossLine = (item) => {
    const [kind, count] = item.split(":");
    const n = Number(count ?? 1);

    return (
        {
            run: () => t("The run at work now stops; what it did so far stays."),
            subagents: () => tn(n, "{n} subagent at work stops.", "{n} subagents at work stop."),
            answers: () => tn(n, "{n} message waits for its answer here: its sender is told it stopped.", "{n} messages wait for their answers here: their senders are told it stopped."),
            held: () => tn(n, "{n} message waiting on a line stays there until it runs again.", "{n} messages waiting on lines stay there until it runs again."),
            unanswered: () => tn(n, "{n} message to it gets no answer: its sender is told.", "{n} messages to it get no answer: their senders are told."),
            waits: () => tn(n, "It waits for {n} answer, which still comes to it.", "It waits for {n} answers, which still come to it."),
            lines: () => tn(n, "Its {n} line stays, for when it comes back.", "Its {n} lines stay, for when it comes back."),
            cards: () => tn(n, "Its {n} subagent card goes with it.", "Its {n} subagent cards go with it."),
        }[kind]?.() ?? item
    );
};

/**
 * The question before something ends (Kurowire 0.15: nothing ends or leaves without one): what goes, named; Cancel is
 * the default (it has the focus, and Enter or Escape keep everything).
 */
function Confirm({ title, items, loading, yes, danger, note, onYes, onClose }) {
    const cancel = useRef(null);

    useEffect(() => cancel.current?.focus({ preventScroll: true }), []);

    return html`<${Dialog}
        title=${title}
        part="grid-confirm"
        onClose=${onClose}
        foot=${html`<button class="button ghost" data-part="grid-confirm-cancel" ref=${cancel} onClick=${onClose}>${t("Cancel")}</button>
            <button class=${`button ${danger ? "danger" : "primary"}`} data-part="grid-confirm-yes" disabled=${loading} onClick=${onYes}>${yes}</button>`}
    >
        ${
            loading
                ? html`<p class="muted grid-panel-none">${t("Looking at what it ends…")}</p>`
                : html`<ul class="grid-loss" data-part="grid-loss">
                      ${items.length === 0 ? html`<li>${note ?? t("Nothing else ends with it.")}</li>` : items.map((item) => html`<li key=${item}>${lossLine(item)}</li>`)}
                  </ul>`
        }
    <//>`;
}

/** A message's state on a line, in words. */
const stateWords = (message) =>
    ({
        waiting: t("Waiting for its turn"),
        delivering: t("On its way"),
        delivered: t("At work on it"),
        answered: t("Answered"),
        failed: t("Failed"),
        stopped: t("Stopped"),
        withdrawn: t("Taken back"),
        sent: t("Sent"),
    })[message.state] ?? message.state;

const OUT = ["waiting", "delivering", "delivered"];

/**
 * A drawn line's sheet: the two sessions, whether answers come back (a switch), what went along it (newest first, each
 * with its answer or why none came; one still out can be taken back), and Cut (Undo on the toast; Pi does not draw it
 * again).
 */
function LineSheet({ line, titleOf, messages, held, steers, onReplies, onCut, onWithdraw, onRelease, onClose, onGo }) {
    // What went between the two, either way, also before the line was cut and drawn again.
    const along = messages.filter((message) => (message.from === line.a && message.to === line.b) || (message.from === line.b && message.to === line.a)).toReversed();
    const stuck = [line.a, line.b].filter((id) => held.includes(id));

    return html`<${Dialog}
        title=${t("{a} and {b}", { a: titleOf(line.a), b: titleOf(line.b) })}
        part="grid-line-sheet"
        onClose=${onClose}
        foot=${steers && html`<button class="button danger" data-part="grid-line-cut" onClick=${onCut}>${t("Cut the line")}</button>`}
    >
        <label class="grid-panel-row">
            <span class="grid-panel-title">${t("Answers come back along it")}</span>
            <${Switch} on=${line.replies} disabled=${!steers} label=${t("Answers come back along it")} onChange=${() => onReplies(!line.replies)} />
        </label>
        <p class="muted grid-line-help">
            ${line.replies ? t("Each message waits for a run of its own, and the answer goes back to its sender once.") : t("Messages go as any message goes; no answer comes back by itself.")}
        </p>
        ${stuck.map(
            (id) => html`<div class="grid-panel-row grid-held" key=${`held-${id}`}>
                <span class="grid-panel-title">${t("{title} was stopped: what waits for it waits", { title: titleOf(id) })}</span>
                ${steers && html`<button class="button small" data-part="grid-release" onClick=${() => onRelease(id)}>${t("Go on")}</button>`}
            </div>`,
        )}
        <div class="grid-panel-list grid-history" data-part="grid-line-history">
            ${
                along.length === 0
                    ? html`<p class="muted grid-panel-none">${t("Nothing went along it yet.")}</p>`
                    : along.map((message) => html`<${MessageRow} key=${message.id} message=${message} titleOf=${titleOf} steers=${steers} onWithdraw=${onWithdraw} onGo=${onGo} />`)
            }
        </div>
    <//>`;
}

/** One message along a line: who to whom, its words, how it ended, its answer; one still out can be taken back. */
function MessageRow({ message, titleOf, steers, onWithdraw, onGo }) {
    const tone = message.state === "answered" ? "answered" : OUT.includes(message.state) ? "out" : ["failed", "stopped"].includes(message.state) ? "ended" : "sent";

    return html`<div class="grid-message" data-part="grid-message" data-tone=${tone}>
        <div class="grid-message-head">
            <button class="link" onClick=${() => onGo(message.to)}>${titleOf(message.from)} → ${titleOf(message.to)}</button>
            <span class="grid-message-state">${stateWords(message)}</span>
            <span class="muted">${pocket.formatAgo(message.at)}</span>
        </div>
        <div class="grid-message-text">${message.text}</div>
        ${message.answer && html`<div class="grid-message-answer"><strong>${t("Answered:")}</strong> ${message.answer}</div>`}
        ${message.why && !message.answer && html`<div class="grid-message-why muted">${message.why}</div>`}
        ${steers && message.wants && OUT.includes(message.state) && html`<button class="button small ghost" data-part="grid-withdraw" onClick=${() => onWithdraw(message)}>${t("Take back")}</button>`}
    </div>`;
}

/** Pi, and the session it works in (its title): "Pi (Fix the slow start)". */
const piName = (title) => (title ? `Pi (${title})` : "Pi");

/**
 * A change Pi made on the grid (PP-705), in words: who made it (`who`, its session's title), what kind (`kind`), how many
 * cards (`count`) and which (`what`, the server's words: titles, or a line's two ends). `keep`: with `{who}` and `{what}`
 * left in, for a toast that cuts them to fit (PP-717's `titles`).
 */
const piWords = ({ kind, who: title, count = 1, what: which = "" }, keep = false) => {
    const [who, what] = keep ? ["{who}", "{what}"] : [kind === "join" ? (title ?? "") : piName(title), which];

    return ({
        // Sessions made from a card that joined its grid by themselves (PP-718): `who` is the card they came from, not Pi.
        join: count === 1 ? t("{what} joined the grid, from {who}", { who, what }) : tn(count, "{n} session joined the grid, from {who}", "{n} sessions joined the grid, from {who}", { who }),
        hide: tn(count, "{who} hid {n} card", "{who} hid {n} cards", { who }),
        show: tn(count, "{who} showed {n} hidden card", "{who} showed {n} hidden cards", { who }),
        place: tn(count, "{who} placed {n} card on the grid", "{who} placed {n} cards on the grid", { who }),
        remove: tn(count, "{who} took {n} card off the grid", "{who} took {n} cards off the grid", { who }),
        tidy: t("{who} tidied up the grid", { who }),
        "line-up": tn(count, "{who} lined up {n} card", "{who} lined up {n} cards", { who }),
        connect: t("{who} drew a line: {what}", { who, what }),
        cut: t("{who} cut a line: {what}", { who, what }),
        undo: t("Took back what {who} did: {what}", { who, what }),
    })[kind] ?? what;
};

/** A change of Pi's as its toast says it: the words, and the titles the toast cuts to fit. */
const piToast = (change) => ({ text: piWords(change, true), titles: { who: change.kind === "join" ? (change.who ?? "") : piName(change.who), what: change.what ?? "" } });

/** Kinds of the grid's own doings, in words, for Everything. */
const didWords = (entry) =>
    entry.kind.startsWith("pi-") ? piWords({ kind: entry.kind.slice(3), who: entry.who, count: entry.count, what: entry.text }) : ({
        start: t("Started {what}", { what: entry.text }),
        send: t("You wrote to {what}", { what: entry.text }),
        stop: t("Stopped {what}", { what: entry.text }),
        fork: t("Forked {what}", { what: entry.text }),
        archive: t("Archived {what}", { what: entry.text }),
        unarchive: t("Brought back {what}", { what: entry.text }),
        connect: t("Drew a line: {what}", { what: entry.text }),
        cut: t("Cut a line: {what}", { what: entry.text }),
        withdraw: t("Took back {what}", { what: entry.text }),
        note: t("Made the note {what}", { what: entry.text }),
        "note-delete": t("Deleted the note {what}", { what: entry.text }),
        "note-link": t("Joined a note: {what}", { what: entry.text }),
        "note-unlink": t("Parted a note: {what}", { what: entry.text }),
    })[entry.kind] ?? entry.text;

/**
 * The grid's Activity (Kurowire's): Tasks, each message that waited for an answer, who sent it to whom and how it ended
 * (one still out taken back here); Everything, those with every other message along lines and what was done on the grid.
 * A tap goes to the card.
 */
function Activity({ activity, messages, titleOf, steers, onWithdraw, onGo, onClose }) {
    const [tab, setTab] = useState("tasks");
    const rows = useMemo(() => {
        const tasks = messages.filter((message) => message.wants).map((message) => ({ at: message.at, message }));

        if (tab === "tasks") {
            return tasks.toSorted((a, b) => b.at - a.at);
        }

        return [...messages.filter((message) => !message.wants).map((message) => ({ at: message.at, message })), ...tasks, ...activity.map((entry) => ({ at: entry.at, entry }))].toSorted((a, b) => b.at - a.at);
    }, [tab, activity, messages]);

    return html`<${Dialog} title=${t("Activity")} part="grid-activity" onClose=${onClose}>
        <div class="grid-tabs" role="tablist">
            <button role="tab" class=${tab === "tasks" ? "on" : ""} aria-selected=${tab === "tasks"} data-part="grid-activity-tasks" onClick=${() => setTab("tasks")}>${t("Tasks")}</button>
            <button role="tab" class=${tab === "all" ? "on" : ""} aria-selected=${tab === "all"} data-part="grid-activity-all" onClick=${() => setTab("all")}>${t("Everything")}</button>
        </div>
        <div class="grid-panel-list grid-history" data-part="grid-activity-list">
            ${
                rows.length === 0
                    ? html`<p class="muted grid-panel-none">${tab === "tasks" ? t("No message has waited for an answer yet.") : t("Nothing was done on the grid yet.")}</p>`
                    : rows.slice(0, 200).map((row) =>
                          row.message !== undefined
                              ? html`<${MessageRow} key=${`m${row.message.id}`} message=${row.message} titleOf=${titleOf} steers=${steers} onWithdraw=${onWithdraw} onGo=${onGo} />`
                              : html`<button key=${`a${row.at}${row.entry.kind}`} class="grid-did" onClick=${() => row.entry.card && onGo(row.entry.card)}>
                                    <span>${didWords(row.entry)}</span><span class="muted">${pocket.formatAgo(row.entry.at)}</span>
                                </button>`,
                      )
            }
        </div>
    <//>`;
}

/** Who a note is told to, in words. */
const tellWords = (tell) => ({ linked: t("Sessions joined to it"), grid: t("Every session on this grid"), global: t("Every session on your grids") })[tell];

/**
 * A note as a card (Kurowire's amber notes): its title and words, edited where it is and saved as one pauses (a page in
 * Documents); who is told of it, a tap away; a held head moves it as any card.
 */
function NoteCard({ id, x, y, note, lifted, steers, onSave, onMore }) {
    const [title, setTitle] = useState(note.title);
    const [body, setBody] = useState(note.body);
    const timer = useRef(0);
    const typing = useRef(false);

    // What came from elsewhere (the page saved by another tab or Pi) shows, unless one is typing here.
    useEffect(() => {
        if (!typing.current) {
            setTitle(note.title);
            setBody(note.body);
        }
    }, [note.title, note.body]);

    const later = (next) => {
        typing.current = true;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
            typing.current = false;
            onSave(id, next);
        }, 800);
    };

    const area = useRef(null);

    // One control as a session's card is (Enter writes in it); its fields and menu are parts of it.
    return html`<div
        class=${`grid-card grid-note ${lifted ? "lifted" : ""}`}
        data-card=${id}
        data-part="grid-note"
        style=${`transform:translate(${x}px,${y}px)`}
        role="button"
        tabindex="0"
        aria-label=${t("Note {title}", { title })}
        onKeyDown=${(event) => {
            if (event.key === "Enter" && event.target === event.currentTarget) {
                event.preventDefault();
                area.current?.focus();
            }
        }}
    >
        <div class="grid-note-head">
            <input
                class="grid-note-title grid-note-edit"
                value=${title}
                disabled=${!steers || note.gone}
                aria-label=${t("The note's title")}
                onInput=${(event) => {
                    setTitle(event.currentTarget.value);
                    later({ title: event.currentTarget.value, body });
                }}
            />
            <button class="grid-card-more" data-part="grid-card-more" aria-label=${t("{title}: what can be done", { title })} title=${t("More")} onClick=${(event) => onMore(id, event.currentTarget)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
            </button>
        </div>
        ${
            note.gone
                ? html`<p class="muted grid-note-gone">${t("Its page is gone from Documents.")}</p>`
                : html`<textarea
                      ref=${area}
                      class="grid-note-body grid-note-edit"
                      value=${body}
                      disabled=${!steers}
                      placeholder=${t("Write here: the sessions told of it read it")}
                      aria-label=${t("The note's words")}
                      onInput=${(event) => {
                          setBody(event.currentTarget.value);
                          later({ title, body: event.currentTarget.value });
                      }}
                  ></textarea>`
        }
        <div class="grid-note-tell" data-part="grid-note-tell">${tellWords(note.tell)}</div>
    </div>`;
}

/** While a line is drawn ("Connect to…"): from which card, whether answers come back, and Cancel. */
function ConnectBar({ fromTitle, note, replies, onReplies, onCancel }) {
    return html`<div class="grid-connect" data-part="grid-connect" role="status">
        <span>${note ? t("Tap the session the note is for") : t("Tap the session to join to {title}", { title: fromTitle })}</span>
        ${
            !note &&
            html`<label class="grid-connect-replies">
                <span>${t("Answers come back")}</span>
                <${Switch} on=${replies} label=${t("Answers come back")} onChange=${() => onReplies(!replies)} />
            </label>`
        }
        <button class="button small ghost" data-part="grid-connect-cancel" onClick=${onCancel}>${t("Cancel")}</button>
    </div>`;
}

/** A drawn line's words at its middle: the newest message (blue on its way, green answered), or a dot to open it. */
function LineLabel({ label, at, onOpen }) {
    const text =
        label === null
            ? ""
            : label.tone === "answered"
              ? t("Answered: {text}", { text: label.message.answer ?? "" })
              : label.tone === "ended"
                ? (label.message.state === "stopped" ? t("Stopped: {text}", { text: label.message.text }) : t("Failed: {text}", { text: label.message.text }))
                : label.message.text;

    return html`<button
        class=${`grid-line-label ${label === null ? "empty" : label.tone}`}
        data-part="grid-line-label"
        style=${`transform:translate(${at.x}px,${at.y}px) translate(-50%,-50%) scale(var(--grid-label, 1))`}
        title=${text || t("The line: what went along it, and cut")}
        aria-label=${text || t("The line: what went along it, and cut")}
        onClick=${onOpen}
    >
        <span class="grid-line-pill"><span class="grid-line-words">${label === null ? "" : text.length > 28 ? `${text.slice(0, 27)}…` : text}</span>${label?.waiting > 0 ? html`<b>+${label.waiting}</b>` : ""}</span>
    </button>`;
}

    return { PressMenu, Composer, Dialog, NewSession, SendDialog, Confirm, LineSheet, Activity, NoteCard, ConnectBar, LineLabel, tellWords, piWords, piToast };
}
