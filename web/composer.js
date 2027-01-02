// The message box: send, steer or queue while busy, attach files, mention files with @, run commands with !, recall
// what was sent before (↑, Ctrl+R), fold long pastes, pick the model, stop.
import { t, tn, tx } from "./i18n.js";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Avatar } from "./avatar.js";
import { chatUnread, TypingLine } from "./chat.js";
import {
    loadTemplates,
    parseCommand,
    parseTemplate,
    planAvailable,
    suggestCommands,
} from "./commands.js";
import { loadFiles, mentionAt, mentionText, suggestFiles } from "./files.js";
import { withQuotes } from "./quote-text.js";
import { remember, searchHistory, sentHistory } from "./history.js";
import {
    actions,
    api,
    attempt,
    canSteer,
    collab,
    drafts,
    dropReplyQuotes,
    navigate,
    navigateUp,
    notify,
    openSheet,
    store,
    typing,
    uid,
} from "./store.js";
import { useDock } from "./dock.js";
import { FoldHead, useFold } from "./dock-fold.js";
import { ExtensionDocks } from "./extension-ui.js";
import { SubagentsBar } from "./subagents.js";
import { BetterBar, useBetterResult } from "./better.js";
import { isRemotePlace } from "./place.js";
import { TrustBar } from "./trust.js";
import { prefs } from "./theme.js";
import { says } from "./turns.js";
import { MicButton, useDictation } from "./voice.js";
import { VoiceButton } from "./voice-view.js";
import { PlacesOf } from "./sheets/menu.js";
import {
    APPLE,
    contextLevel,
    enterMakesLine,
    enterSends,
    fileUrl,
    fixedOrigin,
    formatBytes,
    formatTokens,
    html,
    Icon,
    Marked,
    modelLabel,
    shortModelName,
    Spinner,
} from "./ui.js";
import { UsageWarning } from "./usage.js";
import { everySecond } from "./tick.js";

/** The explicit route to the parent on every layout, outside the dock and the scrolling conversation. */
function ParentSessionButton() {
    const parent = store.state.view.conversation?.parent;

    if (!parent) {
        return null;
    }

    return html`<button
        class="parent-session"
        aria-label=${t("Back to main session: {title}", { title: parent.title })}
        title=${t("Return to {title}", { title: parent.title })}
        onClick=${() => navigateUp(parent.id)}
    >
        <${Icon} name="back" size=${16} />
        <span>${t("Back to main session")}</span>
        <span class="parent-session-title">${parent.title}</span>
    </button>`;
}

const coarse = matchMedia("(pointer: coarse)").matches;
/**
 * A session opened by an Alt shortcut on an Apple keyboard, whose message box leaves the focus where it is: Option types
 * characters in a box, where the app's Alt shortcuts do nothing, so the next Alt+1…9 would type ™ there instead.
 */
let openedByAlt = null;

export const openingByAlt = (id) => (openedByAlt = APPLE ? id : null);
/** The newest "Send to Pi" text already put into a message box (see `insertIntoComposer`). */
let insertedUpTo = 0;

/** Pasted text this long goes into the box as a placeholder; the message goes out with the text in its place. */
const PASTE_LINES = 20;
const PASTE_CHARS = 2000;
const PASTED = /\[Pasted text #(\d+)[^\]\n]*\]/g;
/** Sent messages longer than this are not kept for ↑: a long paste would crowd out the rest. */
const REMEMBER_CHARS = 20_000;
/** An @mention of a file (with a dot or a slash, unlike a person's name), for the Send files chip. */
const MENTIONS_FILE = /(?:^|[\s([{])@(?:"[^"\n]+"|[^\s"]*[./][^\s"]*)/;
const INLINE_KEY = "pocket.inlineFiles";

const pasteKey = (id) => `pocket.pastes.${id ?? "home"}`;

/** Each conversation's pastes by number, kept with its draft so a reload keeps them. */
function loadPastes(id) {
    try {
        return JSON.parse(localStorage.getItem(pasteKey(id)) ?? "{}");
    } catch {
        return {};
    }
}

function savePastes(id, pastes) {
    try {
        if (Object.keys(pastes).length === 0) {
            localStorage.removeItem(pasteKey(id));
        } else {
            localStorage.setItem(pasteKey(id), JSON.stringify(pastes));
        }
    } catch {
        notify("warning", t("This browser has no room to keep the paste after a reload."));
    }
}

/** The message with each paste's placeholder replaced by what was pasted. */
const expandPastes = (text, pastes) => text.replace(PASTED, (whole, n) => pastes[n] ?? whole);

/**
 * Each conversation's message, `!` command or command on its way, by its id: `{ text, quotes, files, requestId }`, the
 * box's words, the quotes and the paths of the files that go (PP-484, from pi-pocket 0.28, f5d693ee). It lives here, not
 * in the box: a box shown again meanwhile (another session and back, the list) holds it as on its way, and cannot send
 * it twice. Its words stay in the draft until it went.
 */
const onTheWay = new Map();
/** The boxes shown, each told when a message from its conversation went. */
const sentListeners = new Set();
/** The boxes shown, each asked to take back a queued message of its conversation (`takeBack`). */
const backListeners = new Set();
/** By conversation, what waits for its send on its way to end (`afterSend`). */
const sendWaiters = new Map();

/** Resolves once conversation `id` has no send on its way. */
const afterSend = (id) =>
    onTheWay.has(id)
        ? new Promise((resolve) => sendWaiters.set(id, [...(sendWaiters.get(id) ?? []), resolve]))
        : Promise.resolve();

const requestKey = (id) => `pocket.sendRequest.${id ?? "home"}`;

/** The request id kept for conversation `id`'s box, `{ what, requestId }`, or null. */
function keptRequest(id) {
    try {
        const kept = JSON.parse(localStorage.getItem(requestKey(id)) ?? "null");

        return typeof kept?.requestId === "string" ? kept : null;
    } catch {
        // A damaged value is no request id: a new one replaces it.
        return null;
    }
}

/**
 * The request id to send `message` (its kind, words, quotes and files) with from conversation `id` (from pi-pocket 0.28,
 * de882e72, f4bc61b7, f1782983). One per message, kept with the draft until it is known sent: a send whose answer was
 * lost (a dropped network, a reload) leaves the words in the box, and the same message sent again goes with the same
 * id, so the server gives back the first submission, `!` run or command run instead of making a second. A refusal keeps
 * it too, as a refused request stores nothing. Changed words end it (`update`).
 */
function requestFor(id, message) {
    const what = JSON.stringify(message);
    const kept = keptRequest(id);

    if (kept?.what === what) {
        return kept.requestId;
    }

    const requestId = uid();

    localStorage.setItem(requestKey(id), JSON.stringify({ what, requestId }));

    return requestId;
}

/**
 * Start a send of `record` from conversation `id`'s box, with the request id of `message` (null: a command that runs in
 * the browser, with none); null while one is on its way from there.
 */
function beginSend(id, record, message) {
    if (onTheWay.has(id)) {
        return null;
    }

    record.requestId = message === null ? undefined : requestFor(id, message);
    onTheWay.set(id, record);
    store.set({});

    return record;
}

/**
 * The send of `record` from `id` ended. Once it went, its request id is done with, and its words, pastes, quotes and
 * files leave, from the draft and from the box that shows; what was put in meanwhile stays. If it did not go, all of it
 * is still there, with its request id, to send again.
 */
function endSend(id, record, went) {
    onTheWay.delete(id);

    if (went) {
        if (keptRequest(id)?.requestId === record.requestId) {
            localStorage.removeItem(requestKey(id));
        }

        // Words put in meanwhile ("Send to Pi") follow the sent ones.
        const left = drafts.get(id).replace(record.text.trimEnd(), "").trim();

        drafts.set(id, left);

        if (left === "") {
            savePastes(id, {});
        }

        // Only the quotes that went: one quoted while it went waits for the next message.
        if (record.quotes.length > 0) {
            dropReplyQuotes(id, record.quotes);
        }

        sentListeners.forEach((listener) => listener(id, record));
    }

    for (const resolve of sendWaiters.get(id) ?? []) {
        resolve();
    }

    sendWaiters.delete(id);
    store.set({});
}

const backKey = (id) => `pocket.takenBack.${id ?? "home"}`;

/** The queued messages of conversation `id` taken back that no box took yet, oldest first. */
function keptBack(id) {
    try {
        const list = JSON.parse(localStorage.getItem(backKey(id)) ?? "[]");

        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

/**
 * Put `back`, a queued message of conversation `id` taken back (`{ text, attachments }`), into that conversation's box
 * if one shows, or else keep it until one does (from pi-pocket 0.28, a6053e8c, 48b4404d): the box that asked can go
 * while it comes back (another session, the list, a reload).
 */
function takeBack(id, back) {
    if ([...backListeners].some((listener) => listener(id, back))) {
        return;
    }

    localStorage.setItem(
        backKey(id),
        JSON.stringify([...keptBack(id), { text: back.text, attachments: back.attachments }]),
    );
}

/** The box's chip of a file uploaded before. */
const chipOf = (attachment) => ({
    key: uid(),
    name: attachment.name,
    size: attachment.size,
    state: "done",
    preview: attachment.mime?.startsWith("image/") ? fileUrl(attachment.path) : null,
    attachment,
});

/**
 * The subagents a waiting message carries reports from (`extensions/subagents.ts`), as the server reads them from its
 * whole text: the queue gets only the start. Null for any other message, such as a person's, which has who sent it.
 */
const queuedReports = (item) => item.reports ?? null;

/** How a message can go while Pi works: the value the server takes, its label, and what it does. */
const SEND_MODES = [
    ["steer", t("Steer"), t("Pi reads it now, between steps")],
    ["followUp", t("Queue"), t("Pi reads it when this run ends")],
    ["interrupt", t("Interrupt"), t("Stops the run right now (also its tool call), then sends it")],
];

/** What kind of message waits for Pi: a steer, one queued for after its answer, a note, or subagents' reports. */
function queuedMode(item) {
    const names = queuedReports(item);

    if (names) {
        return names.length === 1 ? t("Report") : t("Reports");
    }

    return item.mode === "steer" ? t("Steer") : item.mode === "followUp" ? t("Queue") : t("Note");
}

/** Who sent a message, as the server writes it at the start when several people use Pi (`FROM_PREFIX`). */
const FROM = /^\[from: [^\]\n]{1,60}\] /;

/** What a waiting message says (its row names who sent it); subagents' reports say whose, as their text is long. */
function queuedText(item) {
    const names = queuedReports(item);

    if (!names) {
        return (item.text ?? "").replace(FROM, "");
    }

    return names.length === 1 ? t("from {names}, on its way to Pi", { names: names.join(", ") }) : t("from {names}, on their way to Pi", { names: names.join(", ") });
}

/** Take turns: who drives, who asked, and the buttons to hand over, ask, or take the wheel. */
function DriverBar() {
    const { view, me, users, presence } = store.state;
    const turns = view.turns;
    const [handing, setHanding] = useState(false);

    if (!turns?.on) {
        return null;
    }

    const name = (id) => users.find((user) => user.id === id)?.name ?? t("someone");
    const driving = turns.driver === me?.id;
    const driverHere =
        turns.driver !== undefined && presence.some((person) => person.id === turns.driver);
    const run = (action, to) =>
        attempt(() => actions.turns(action, to)).then(() => setHanding(false));

    if (driving) {
        const others = presence.filter(
            (person) => person.id !== me?.id && person.role !== "viewer",
        );

        return html`<div class="driver-bar mine">
            <span class="driver-label"><${Icon} name="wheel" size=${16} /> ${t("You're driving")}</span>
            ${turns.asks.map(
                (id) => html`<span class="driver-ask">
                    ${tx("{who} asks to drive", { who: name(id) })} <button class="link small" onClick=${() => run("handover", id)}>${t("Hand over")}</button>
                </span>`,
            )}
            <span class="grow"></span>
            ${
                others.length > 0 &&
                html`<button class="link small" onClick=${() => setHanding(!handing)}>${t("Hand over…")}</button>`
            }
            <button class="link small" onClick=${() => run("release")}>${t("Let go")}</button>
            ${
                handing &&
                html`<div class="driver-pick">
                    ${others.map(
                        (person) => html`<button
                            class="chip"
                            onClick=${() => run("handover", person.id)}
                        >
                            <${Avatar} person=${person} size=${16} /> ${person.name}
                        </button>`,
                    )}
                </div>`
            }
        </div>`;
    }

    const asked = turns.asks.includes(me?.id);
    const canTake = !driverHere || me?.role === "owner";

    return html`<div class="driver-bar">
        <span class="driver-label">
            <${Icon} name="wheel" size=${16} />
            ${turns.driver === undefined ? t("No one is driving") : driverHere ? t("{who} is driving", { who: name(turns.driver) }) : t("{who} is driving (away)", { who: name(turns.driver) })}
        </span>
        <span class="grow"></span>
        ${
            turns.driver !== undefined &&
            driverHere &&
            html`<button class="button small" disabled=${asked} onClick=${() => run("ask")}>
                ${asked ? t("Asked to drive") : t("Ask to drive")}
            </button>`
        }
        ${
            canTake &&
            html`<button class="button small primary" onClick=${() => run("claim")}>${t("Take the wheel")}</button>`
        }
    </div>`;
}

/** Plan mode: Pi proposes and changes nothing until someone here approves its plan. */
/** How long a run has been watched: `0:42`, `12:05`, `1:02:05`. */
function elapsed(since) {
    const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
    const two = (value) => String(value).padStart(2, "0");
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

/**
 * The GitHub Actions runs Pi watches here (`extensions/ci-watch.ts`), in a card like the subagents bar: a row each with
 * a pulsing dot, the workflow, its run number and branch, and how long it has been watched. The row opens the run on
 * GitHub; × stops watching it. More than two fold to one line (`dock-fold.js`, PP-760): how many, the newest, and a
 * chevron that opens the rows, with Stop all under them.
 */
function CiWatchBar() {
    const watches = store.state.view.ciWatches ?? [];
    const [, tick] = useState(0);
    const fold = useFold("ci", watches.length);

    useEffect(() => {
        if (watches.length === 0) {
            return undefined;
        }

        return everySecond(() => tick((count) => count + 1));
    }, [watches.length]);

    if (watches.length === 0) {
        return null;
    }

    const rows = watches.map(
        (watch) => html`<div class="ci-row" key=${`${watch.repo}#${watch.runId}`}>
            <a
                class="ci-run"
                href=${watch.url}
                target="_blank"
                rel="noopener"
                title=${`${watch.label} · ${watch.repo} · open on GitHub`}
            >
                <span class="ci-dot" aria-hidden="true"></span>
                <span class="ci-name">${watch.workflow}</span>
                <span class="ci-meta">#${watch.number}</span>
                <span class="ci-branch"><${Icon} name="fork" size=${16} />${watch.branch}</span>
                <span class="ci-time" aria-label=${t("watched for")}>${elapsed(watch.startedAt)}</span>
            </a>
            ${
                canSteer() &&
                html`<button
                    class="icon-button ci-stop"
                    aria-label=${t("Stop watching {name}", { name: watch.label })}
                    title=${t("Stop watching")}
                    onClick=${() => attempt(() => actions.stopCiWatch(watch))}
                >
                    <${Icon} name="close" size=${16} />
                </button>`
            }
        </div>`,
    );

    if (!fold) {
        return html`<div class="ci-bar" data-part="ci-watch-bar">${rows}</div>`;
    }

    const newest = watches.reduce((last, watch) => (watch.startedAt > last.startedAt ? watch : last));
    const count = tn(watches.length, "{n} run watched", "{n} runs watched");

    return html`<div class=${`ci-bar fold-bar ${fold.open ? "open" : ""}`} data-part="ci-watch-bar">
        <${FoldHead}
            fold=${fold}
            part="ci-fold"
            label=${t("CI: {count}, newest {label}, watched for {time}", { count, label: newest.label, time: elapsed(newest.startedAt) })}
        >
            <span class="ci-dot" aria-hidden="true"></span>
            <span class="fold-count">${t("CI · {count}", { count })}</span>
            <span class="fold-lead">${t("newest #{number} {branch}", { number: newest.number, branch: newest.branch })}</span>
            <span class="ci-time">${elapsed(newest.startedAt)}</span>
        <//>
        ${fold.open && html`<div class="fold-list" data-part="ci-list">${rows}</div>`}
        ${
            // Under the list, not in it: in sight however far the list scrolls.
            fold.open &&
            canSteer() &&
            html`<div class="fold-foot">
                <button
                    class="fold-foot-button"
                    data-part="ci-stop-all"
                    onClick=${() => attempt(() => actions.stopAllCiWatches())}
                >
                    <${Icon} name="close" size=${16} />
                    <span>${t("Stop watching all")}</span>
                </button>
            </div>`
        }
    </div>`;
}

/**
 * The session's machine does not answer (`places.ts`): which, why, and Retry, which also gets it back, as its
 * connection starts again on the next request. Looked at when the session opens and when the app comes to the front.
 */
function MachineBar() {
    const { conversationId, view } = store.state;
    const cwd = view.agent?.cwd ?? view.conversation?.cwd ?? "";
    const remote = isRemotePlace(cwd);
    // Its machine as `hello` brings it: connected again (its host key replaced, PP-509), the bar looks again at once.
    const connected = remote ? (store.state.server?.machines ?? []).find((machine) => cwd.startsWith(`machine:${machine.id}:`))?.connectedAt ?? "none" : "";
    const [reach, setReach] = useState(null);
    const [trying, setTrying] = useState(false);
    const look = () =>
        api(`c/${conversationId}/machine`).then(
            (answer) => setReach(answer.machine),
            // 404: the machine was removed, or is no longer shared (PP-581): nothing to retry.
            (error) => setReach({ ok: false, name: t("The machine"), error: error.message, gone: error.status === 404 }),
        );

    useEffect(() => {
        setReach(null);

        if (!remote) {
            return undefined;
        }

        const back = () => document.visibilityState === "visible" && look();

        look();
        document.addEventListener("visibilitychange", back);

        return () => document.removeEventListener("visibilitychange", back);
    }, [conversationId, cwd, connected]);

    if (!remote || !reach || reach.ok) {
        return null;
    }

    const retry = async () => {
        setTrying(true);

        try {
            await look();
        } finally {
            setTrying(false);
        }
    };

    return html`<div class="watch-bar" data-part="machine-bar">
        <span class="grow">${!reach.gone && html`<strong>${t("{machine} does not answer:", { machine: reach.name })}</strong> `}${reach.error}</span>
        ${!reach.gone && html`<button class="link small" disabled=${trying} onClick=${retry}>${trying ? t("Trying…") : t("Retry")}</button>`}
    </div>`;
}

/**
 * Pi went on with this session on a machine (`sheets/pi-handoff.js`): how many messages it added there, and the way to
 * bring them back. Looked at when the session opens and when the app comes back to the front.
 */
function PiBar() {
    const { conversationId, sessions, me } = store.state;
    const machineId = sessions.find((each) => each.id === conversationId)?.inPi;
    const [status, setStatus] = useState(null);

    useEffect(() => {
        setStatus(null);

        if (machineId === undefined || me?.role !== "owner") {
            return undefined;
        }

        let live = true;
        const look = () =>
            document.visibilityState === "visible" &&
            api(`pi-handoff/${conversationId}`).then(
                (answer) => live && setStatus(answer.link),
                // Unreachable machine: nothing to say here; the sheet says why.
                () => live && setStatus(null),
            );

        look();
        document.addEventListener("visibilitychange", look);

        return () => {
            live = false;
            document.removeEventListener("visibilitychange", look);
        };
    }, [conversationId, machineId, store.state.view.entries.size]);

    if (!status || status.added === 0) {
        return null;
    }

    return html`<div class="watch-bar" data-part="pi-bar">
        <span class="grow">
            ${tx(status.added === 1 ? "{went} on {machine}: {n} new message." : "{went} on {machine}: {n} new messages.", { went: html`<strong>${t("Pi went on")}</strong>`, machine: status.machine, n: status.added })}
        </span>
        <button class="link small" onClick=${() => openSheet({ type: "pi-handoff" })}>${t("Bring back")}</button>
    </div>`;
}

/**
 * Messages that wait while Pi does not work (PP-567, from pi-pocket 53f1a942): a Stop held them, or a run that failed
 * left them. They go when someone sends them; each row above still edits or withdraws its own.
 */
function HeldBar({ blocked }) {
    const { view } = store.state;
    const held = (view.inbox ?? []).filter((item) => item.mode !== "write").length;

    if (held === 0 || view.live.busy || (view.live.compactions ?? []).length > 0) {
        return null;
    }

    return html`<div class="watch-bar held-bar" data-part="held-bar">
        <span class="grow">${tn(held, "{n} message waits: Pi gets it when it is sent.", "{n} messages wait: Pi gets them when they are sent.")}</span>
        ${!blocked && canSteer() && html`<button class="button small primary" data-part="send-held" onClick=${() => attempt(actions.sendHeld)}>${t("Send now")}</button>`}
    </div>`;
}

/** Done when: the check Pi works toward, how many checks it took, and a way to drop it. */
function GoalBar() {
    const { goal } = store.state.view;

    if (!goal) {
        return null;
    }

    const command = html`<span class="mono">${goal.command}</span>`;
    const text =
        goal.status === "met"
            ? html`<strong>${t("Done:")}</strong> ${tx("{command} passes (check {n} of {max}).", { command, n: goal.tries, max: goal.max })}`
            : goal.status === "gave-up"
              ? html`<strong>${t("Stopped:")}</strong> ${tx("{command} still fails after {max} checks.", { command, max: goal.max })}`
              : goal.tries > 0
                ? html`<strong>${t("Until")}</strong> ${tx("{command} passes · check {n} of {max} failed.", { command, n: goal.tries, max: goal.max })}`
                : html`<strong>${t("Until")}</strong> ${tx("{command} passes.", { command })}`;

    return html`<div class=${`goal-bar ${goal.status}`}>
        <span class="grow">${text}</span>
        ${
            canSteer() &&
            html`<button class="link small" onClick=${() => attempt(actions.clearGoal)}>
                ${goal.status === "working" ? t("Drop") : t("Dismiss")}
            </button>`
        }
    </div>`;
}

function PlanBar({ blocked }) {
    const { view } = store.state;

    if (!view.plan?.on || !planAvailable()) {
        return null;
    }

    // A subagent follows its session's plan mode; it is approved there.
    const subagent = view.conversation?.kind === "subagent";
    // There is a plan to approve once Pi has answered since plan mode went on.
    const proposed =
        view.plan.at === undefined ||
        [...view.entries.values()].some(
            (entry) =>
                entry.kind === "assistant" &&
                entry.at > view.plan.at &&
                entry.stopReason !== "toolUse" &&
                entry.blocks.some(says),
        );

    return html`<div class="plan-bar">
        <span class="grow">
            <strong>${t("Plan mode.")}</strong> ${subagent ? "This subagent follows its session: it reads, and changes nothing." : "Pi reads and proposes; nothing changes until you approve."}
        </span>
        ${
            !blocked &&
            !subagent &&
            html`<button class="link small" onClick=${() => attempt(() => actions.setPlan(false))}>${t("Turn off")}</button>
            <button
                class="button small primary"
                disabled=${view.live.busy || !proposed}
                title=${proposed ? undefined : t("Pi has not proposed a plan yet.")}
                onClick=${() => attempt(actions.approvePlan)}
            >${t("Approve plan")}</button>`
        }
    </div>`;
}

/** How a watch's last look found the PR's checks, and why a watch ended. */
const WATCH_CHECKS = {
    pending: t("checks running"),
    passed: t("checks pass"),
    failed: t("checks failed"),
};

function watchEnded(watch) {
    switch (watch.status) {
        case "merged":
            return t("was merged.");
        case "closed":
            return t("was closed.");
        case "gave-up":
            return t("had more to tell than {n} messages: watch stopped.", { n: watch.max });
        case "expired":
            return t("had nothing new for two weeks: watch stopped.");
        default:
            return t("could not be watched: {why}.", { why: watch.note ?? t("something went wrong") });
    }
}

export function Composer() {
    const { view, conversationId } = store.state;
    const historyScope = { person: store.state.me?.id, conversation: conversationId };
    const [text, setText] = useState(() => drafts.get(conversationId));
    const [files, setFiles] = useState([]);
    // How a message goes while Pi works: "steer", "followUp" (Queue), or "interrupt" (stop the run, then send).
    const [sendMode, setSendMode] = useState("steer");
    // The queued message tapped open, wrapped: one line each until then. The queue holds only a message's start.
    const [reading, setReading] = useState(null);
    // Slash command suggestions: the highlighted one, and whether Escape hid the list.
    const [pick, setPick] = useState(0);
    const [hideCommands, setHideCommands] = useState(false);
    // The list the / button opened (PP-383): a pick goes into the box, never runs, and the name typed is read up to the
    // caret, so a draft after it stays.
    const [byButton, setByButton] = useState(false);
    // File mentions: where the caret is, and the mention Escape hid (by where it starts).
    const [caret, setCaret] = useState(() => drafts.get(conversationId).length);
    const [hiddenMention, setHiddenMention] = useState(null);
    const [pastes, setPastes] = useState(() => loadPastes(conversationId));
    // ↑ through what was sent before: where in that list, and the draft ↓ comes back to. Ctrl+R searches it.
    const [browsing, setBrowsing] = useState(null);
    const [searching, setSearching] = useState(false);
    const [inlineFiles, setInlineFiles] = useState(() => localStorage.getItem(INLINE_KEY) === "1");
    const box = useRef(null);
    // The box as it comes and goes (taking the wheel shows it, with the draft in it): fitted to its text at once, and
    // again when its width changes, which can come after the window's resize (the Peek column becoming a strip).
    const [setBox] = useState(() => {
        let width = -1;
        // A new width only (fitting changes the box's height, which this hears too), fitted a frame later.
        const observer = new ResizeObserver(([entry]) => {
            if (entry.contentRect.width !== width) {
                width = entry.contentRect.width;
                requestAnimationFrame(() => fitBox(box.current));
            }
        });

        return (element) => {
            box.current = element;
            fitBox(element);
            observer.disconnect();
            width = -1;

            if (element) {
                observer.observe(element);
            }
        };
    });
    // Dictation writes into the box as typing does, so the draft keeps what was heard.
    const dictation = useDictation(
        box,
        (value, at) => {
            setBrowsing(null);
            update(value, at);
        },
        // The session it writes to: a module that opens it to dictate (`pocket.openConversation`, PP-579) starts it here.
        { conversation: conversationId },
    );
    // What is above the message box, and how it shares the room with the conversation (`dock.js`).
    const dock = useRef(null);
    const picker = useRef(null);
    const list = useRef(null);
    const busy = view.live.busy;
    const agent = view.agent;
    // The message on its way from here (`onTheWay`): the box holds it, read only, until it went.
    const sending = onTheWay.has(conversationId);

    // An Interrupt is for the run it was chosen in: when Pi stops working, an unused one goes back to Steer, so it does
    // not stop the next run. Steer and Queue stay as the person chose.
    useEffect(() => {
        if (!busy) {
            setSendMode((mode) => (mode === "interrupt" ? "steer" : mode));
        }
    }, [busy]);
    // A message from here went (sent by this box, or by one shown before it): it leaves the box, with its files.
    useEffect(() => {
        const went = (id, record) => {
            if (id !== conversationId) {
                return;
            }

            setBrowsing(null);
            update(drafts.get(id));
            setPastes(loadPastes(id));
            setFiles((current) => {
                const gone = current.filter((file) => record.files.includes(file.attachment?.path));

                forget(gone);

                return current.filter((file) => !gone.includes(file));
            });
        };

        sentListeners.add(went);

        return () => sentListeners.delete(went);
    }, [conversationId]);
    // A queued message of this conversation taken back (`takeBack`) goes before the box's words, with its files.
    const takeIn = (back) => {
        const current = drafts.get(conversationId);
        const at = back.text.length;

        setReading(null);
        update(current.trim() === "" ? back.text : `${back.text}\n${current}`, at);
        setFiles((list) => [...back.attachments.map(chipOf), ...list]);
        requestAnimationFrame(() => {
            box.current?.focus();
            box.current?.setSelectionRange(at, at);
        });
    };

    useEffect(() => {
        const taken = (id, back) => {
            if (id !== conversationId || onTheWay.has(id)) {
                return false;
            }

            takeIn(back);

            return true;
        };

        backListeners.add(taken);

        return () => backListeners.delete(taken);
    }, [conversationId]);
    // Those kept for this conversation while no box of it showed come in once no send is on its way.
    useEffect(() => {
        const list = sending ? [] : keptBack(conversationId);

        if (list.length > 0) {
            localStorage.removeItem(backKey(conversationId));
            list.forEach(takeIn);
        }
    }, [conversationId, sending]);
    useEffect(() => {
        const draft = drafts.get(conversationId);

        dictation.stop(true);
        setText(draft);
        setCaret(draft.length);
        setPastes(loadPastes(conversationId));
        setBrowsing(null);
        setSearching(false);
        setByButton(false);
    }, [conversationId]);
    // A session opens with the caret in its message box, ready to type: not on a touch screen, where the keyboard would
    // come up over the conversation, nor after an Alt shortcut on an Apple keyboard (`openingByAlt`), nor while another
    // text field has the focus (the docked chat a mention opened, the session search): words typed there stay there.
    useEffect(() => {
        const byAlt = openedByAlt === conversationId;
        const active = document.activeElement;
        const typingElsewhere =
            active instanceof HTMLElement &&
            active !== box.current &&
            (active.isContentEditable || /^(INPUT|TEXTAREA)$/.test(active.tagName));

        openedByAlt = null;

        if (!coarse && !byAlt && !typingElsewhere) {
            box.current?.focus({ preventScroll: true });
        }
    }, []);
    // Text sent here from the chat, the notes ("Send to Pi"), or another app (Share) goes after whatever is in the box,
    // once: the message box is made again for every session, and must not add the same text there. Shared files are
    // attached the same way.
    const insert = store.state.composerInsert;

    useEffect(() => {
        // While a send is on its way, the box holds only what goes: the text comes in once it ended.
        if (!insert || insert.n <= insertedUpTo || onTheWay.has(conversationId)) {
            return;
        }

        insertedUpTo = insert.n;

        if (insert.files?.length > 0) {
            addFiles(insert.files);
        }

        if (insert.text === "") {
            return;
        }

        const current = drafts.get(conversationId);

        update(
            current.trim() === ""
                ? insert.text
                : `${current.replace(/\s+$/, "")}${insert.inline ? " " : "\n\n"}${insert.text}`,
        );
        requestAnimationFrame(() => {
            const element = box.current;

            if (!element) {
                return;
            }

            element.focus();
            element.setSelectionRange(element.value.length, element.value.length);
        });
    }, [insert?.n, sending]);
    useEffect(() => {
        const fit = () => fitBox(box.current);

        fit();
        addEventListener("resize", fit);

        return () => removeEventListener("resize", fit);
    }, [text]);

    const update = (value, at = value.length) => {
        // Changed words are a new message, also when typed again the same: not one sent again after a lost answer. A
        // send on its way keeps its id until it ends.
        if (!onTheWay.has(conversationId) && value !== drafts.get(conversationId) && keptRequest(conversationId)) {
            localStorage.removeItem(requestKey(conversationId));
        }

        setText(value);
        setCaret(at);
        drafts.set(conversationId, value);
        setPick(0);

        if (!value.startsWith("/") || value === "/") {
            setHideCommands(false);
        }

        if (!value.startsWith("/")) {
            setByButton(false);
        }

        if (value.startsWith("/")) {
            loadTemplates();
        }

        // A command is not a message to Pi: no "typing to Pi" for it.
        typing(value.trim() === "" || value.startsWith("/") ? null : "pi");
    };

    // `/better`'s rewrite (PP-506): above what was typed meanwhile, with the caret after it.
    useBetterResult(
        () => drafts.get(conversationId),
        update,
        (at) =>
            requestAnimationFrame(() => {
                box.current?.focus();
                box.current?.setSelectionRange(at, at);
            }),
    );

    // Ctrl+R: what was sent before that has the words in the box.
    const recalled = searching ? searchHistory(text, historyScope) : [];
    const chosenRecall = recalled[Math.min(pick, recalled.length - 1)];
    // The command name typed: the whole box, or, in the / button's list, the box's start up to the caret.
    const commandText = byButton ? commandAt(text, caret) : text;
    const suggestions = hideCommands || searching ? [] : suggestCommands(commandText);
    const chosen = suggestions[Math.min(pick, suggestions.length - 1)];
    const parsed = parseCommand(text);
    const template = parsed ? null : parseTemplate(text);
    // `!command` runs in the session's folder and Pi sees it; `!!command`, only the people here.
    const shell = text.startsWith("!")
        ? { context: !text.startsWith("!!"), command: text.replace(/^!!?/, "").trim() }
        : null;
    const mentionsFiles = !shell && !parsed && MENTIONS_FILE.test(text);
    const pasted = PASTED.test(text);

    PASTED.lastIndex = 0;
    // The @path being typed at the caret, and the files that match it. Slash command names come first.
    const typed = suggestions.length === 0 && !searching && !shell ? mentionAt(text, caret) : null;
    const mention = typed && typed.start !== hiddenMention ? typed : null;
    const found = mention ? suggestFiles(mention.query) : null;
    const matches = found?.items ?? [];
    const chosenFile = matches[Math.min(pick, matches.length - 1)];

    // A new mention checks the folder's list again, in the background; a hidden one shows again once it is gone.
    useEffect(() => {
        if (mention) {
            loadFiles();
        }
    }, [mention?.start, conversationId]);
    useEffect(() => {
        if (!typed && hiddenMention !== null) {
            setHiddenMention(null);
        }
    }, [typed === null]);
    // Arrowing through a long list keeps the highlighted one in view.
    useEffect(
        () => list.current?.querySelector(".command.on")?.scrollIntoView({ block: "nearest" }),
        [pick],
    );

    const focusEnd = () =>
        requestAnimationFrame(() => {
            const element = box.current;

            if (!element) {
                return;
            }

            element.focus();
            element.setSelectionRange(element.value.length, element.value.length);
        });

    /** Run a slash command. The text goes away once it worked; attached files stay for the next message. */
    const runCommand = async ({ command, arg }, sent) => {
        // Only an extension's command runs on the server, which finds a first run by its request id.
        const record = beginSend(
            conversationId,
            { text, quotes: [], files: [] },
            command.extension ? ["command", command.id, sent] : null,
        );

        if (!record) {
            return;
        }

        // A command that needs more stays in the box (`/make` alone, PP-428): its `fill`, with the caret at its end.
        let fill = null;
        const ok = await attempt(async () => {
            fill = (await command.run(arg, record.requestId))?.fill ?? null;

            return true;
        });

        endSend(conversationId, record, Boolean(ok));

        if (ok && fill !== null) {
            update(fill);
            focusEnd();
        }
    };

    /**
     * A picked file goes into the box in place of what was typed, with a space after it. A folder goes in with its "/",
     * and its own files show next.
     */
    const chooseFile = (item) => {
        const written = mentionText(item.path);
        const rest = text.slice(mention.end);
        const space = item.dir || /^\s/.test(rest) ? "" : " ";
        const at = mention.start + written.length + (item.dir ? 0 : 1);

        update(`${text.slice(0, mention.start)}${written}${space}${rest}`, at);
        requestAnimationFrame(() => {
            const element = box.current;

            if (!element) {
                return;
            }

            element.focus();
            element.setSelectionRange(at, at);
        });
    };

    /**
     * A tapped suggestion: commands that take text, and prompt templates, fill the box; the others run at once. From the
     * / button's list every one fills the box, before the draft that was there, with the caret after its name.
     */
    const choose = (command) => {
        if (byButton) {
            const written = `/${command.name} `;
            const rest = text.slice(commandText.length).replace(/^\s+/, "");

            setByButton(false);
            update(`${written}${rest}`, written.length);
            requestAnimationFrame(() => {
                box.current?.focus();
                box.current?.setSelectionRange(written.length, written.length);
            });
        } else if (command.args || command.template) {
            update(`/${command.name} `);
            focusEnd();
        } else if (store.state.replyQuotes.length > 0) {
            notify("info", t("A quote cannot go with a command. Remove the quote to run it."));
        } else {
            runCommand({ command, arg: "" }, `/${command.name}`);
        }
    };

    /**
     * The menu's Commands (PP-383, GitHub #6): the command list without typing "/". An empty box gets a "/"; a draft gets
     * one in front of it; a command name already at the start keeps it, with the caret after it. Typing filters the list.
     * A list that shows already stays, its pick now going into the box.
     */
    const openCommands = () => {
        const element = box.current;

        element?.focus();

        if (suggestions.length > 0) {
            setByButton(true);

            return;
        }

        const head = /^\/[\w:-]*(?=\s|$)/.exec(text)?.[0];
        const value = head !== undefined ? text : text.trim() === "" ? "/" : `/ ${text}`;
        const at = head?.length ?? 1;

        setSearching(false);
        update(value, at);
        setByButton(true);
        setHideCommands(false);
        requestAnimationFrame(() => box.current?.setSelectionRange(at, at));
    };

    const forget = (list) => {
        for (const file of list) {
            if (file.preview) {
                URL.revokeObjectURL(file.preview);
            }
        }
    };

    // Something in the box: on a phone while Pi works, Send takes the mic's place (style.css).
    const filled = text.trim() !== "" || files.length > 0;
    const uploading = files.some((file) => file.state === "uploading");
    const canSend =
        !sending &&
        !uploading &&
        (text.trim() !== "" || store.state.replyQuotes.length > 0 || files.some((file) => file.state === "done"));

    /** What went out stays for ↑; it leaves the box as it went (`endSend`). */
    const sent = (full) => {
        if (full.length <= REMEMBER_CHARS) {
            remember(full, historyScope);
        }
    };

    /** Run `!command` in the session's folder. Its entry shows once it is done; until then, a row says it runs. */
    const runShell = async (full) => {
        const command = full.replace(/^!!?/, "").trim();

        if (command === "") {
            return notify("info", t("Say which command to run, such as !git status."));
        }

        const record = beginSend(conversationId, { text, quotes: [], files: [] }, ["shell", full]);

        if (!record) {
            return;
        }

        const started = await attempt(() =>
            actions.shell(command, !full.startsWith("!!"), record.requestId),
        );

        endSend(conversationId, record, Boolean(started));

        if (!started) {
            return;
        }

        store.set((state) => ({
            pendingShells: [
                ...state.pendingShells,
                { taskId: started.taskId, command, conversationId, at: Date.now() },
            ],
        }));
        sent(full);
    };

    const send = async () => {
        if (!canSend) {
            return;
        }

        // A command runs or expands only when it starts the message: a quote in front would stop that.
        const quotes = store.state.replyQuotes;

        if (quotes.length > 0 && (parsed || shell || template || text.trimStart().startsWith("/skill:"))) {
            return notify("info", t("A quote cannot go with a command. Remove the quote to run it."));
        }

        // What shows is what goes: words still coming would land in the emptied box.
        dictation.stop(true);
        const full = expandPastes(text, pastes);

        if (parsed) {
            if (full.length <= REMEMBER_CHARS) {
                remember(full, historyScope);
            }

            return runCommand(parseCommand(full) ?? parsed, full);
        }

        if (shell) {
            return runShell(full);
        }

        // One of the owner's library commands (PP-467): its template, filled with what follows the name, goes into the
        // box to read and change; the next send sends it.
        if (template?.library) {
            const filled = await attempt(() => api(`c/${conversationId}/library-command`, { text: full }));

            if (filled) {
                update(filled.text);
                focusEnd();
            }

            return;
        }

        const attachments = files
            .filter((file) => file.state === "done")
            .map((file) => file.attachment);
        const paths = attachments.map((attachment) => attachment.path);
        const message = withQuotes(quotes, full);
        const record = beginSend(conversationId, { text, quotes, files: paths }, ["message", message, paths]);

        if (!record) {
            return;
        }

        const ok = await attempt(() =>
            actions.submit(
                message,
                attachments,
                busy ? sendMode : "followUp",
                inlineFiles && mentionsFiles,
                record.requestId,
            ),
        );

        // Files attached while it went stay for the next message.
        endSend(conversationId, record, Boolean(ok));

        if (ok) {
            // Interrupting stops the run: do not let the next message stop one by habit.
            if (sendMode === "interrupt") {
                setSendMode("steer");
            }

            sent(full);

            if (!coarse) {
                box.current?.focus();
            }
        }
    };

    /**
     * Take one's own queued message back to change it (PP-344): its words go above what the box holds, on a line of their
     * own, and its files join the ones attached.
     */
    const editQueued = async (item) => {
        const id = conversationId;

        // While a send is on its way, the message waits in the queue, and comes back once it ended: the words that went
        // leave the box then, and must not take it with them.
        await afterSend(id);
        const back = await attempt(() => actions.editQueued(item.id, id));

        if (back) {
            takeBack(id, back);
        }
    };

    /** Put a message sent before into the box, to send again or change. */
    const recall = (value, at = value.length) => {
        update(value, at);
        requestAnimationFrame(() => box.current?.setSelectionRange(at, at));
    };

    /**
     * ↑ in an empty box, or with the caret at its very start, goes back through what was sent; once going back, ↑ on
     * the first line goes further and ↓ on the last line comes forward, then to the draft. A draft is never replaced by
     * moving the caret up through it.
     */
    const browseHistory = (event) => {
        const element = event.currentTarget;

        if (element.selectionStart !== element.selectionEnd) {
            return false;
        }

        const list = sentHistory(historyScope);

        if (event.key === "ArrowUp") {
            const starts =
                text === "" ||
                element.selectionStart === 0 ||
                (browsing !== null && !text.slice(0, element.selectionStart).includes("\n"));

            if (!starts) {
                return false;
            }

            const index = (browsing?.index ?? list.length) - 1;

            if (index < 0) {
                return false;
            }

            setBrowsing({ index, draft: browsing?.draft ?? text });
            recall(list[index]);

            return true;
        }

        if (browsing === null || text.slice(element.selectionEnd).includes("\n")) {
            return false;
        }

        const index = browsing.index + 1;

        if (index < list.length) {
            setBrowsing({ ...browsing, index });
            recall(list[index]);
        } else {
            setBrowsing(null);
            recall(browsing.draft);
        }

        return true;
    };

    const onKey = (event) => {
        // Ctrl+Enter or Alt+Enter on a phone's physical keyboard: a new line (issue #2).
        if (enterMakesLine(event)) {
            return;
        }

        if (
            event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === "r"
        ) {
            event.preventDefault();
            setSearching(!searching);
            setPick(0);

            return;
        }

        // While searching, these keys are the search's: with nothing found, Enter must not send the search words.
        if (searching && !event.isComposing) {
            const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];

            if (move !== undefined) {
                event.preventDefault();

                if (recalled.length > 0) {
                    setPick(
                        (Math.min(pick, recalled.length - 1) + move + recalled.length) %
                            recalled.length,
                    );
                }

                return;
            }

            if (event.key === "Escape") {
                event.preventDefault();
                setSearching(false);

                return;
            }

            if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
                event.preventDefault();

                if (chosenRecall === undefined) {
                    return;
                }

                setSearching(false);
                recall(chosenRecall);

                return;
            }
        }

        if (matches.length > 0 && !event.isComposing) {
            const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];

            if (move !== undefined) {
                event.preventDefault();
                setPick(
                    (Math.min(pick, matches.length - 1) + move + matches.length) % matches.length,
                );

                return;
            }

            if (event.key === "Escape") {
                event.preventDefault();
                setHiddenMention(mention.start);

                return;
            }

            // Tab completes; Enter completes too, unless the file's path is typed out already, which sends.
            const typedOut = !chosenFile.dir && mention.query === chosenFile.path;

            if (event.key === "Tab" || (enterSends(event) && !typedOut)) {
                event.preventDefault();
                chooseFile(chosenFile);

                return;
            }
        }

        if (suggestions.length > 0 && !event.isComposing) {
            const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];

            if (move !== undefined) {
                event.preventDefault();
                setPick(
                    (Math.min(pick, suggestions.length - 1) + move + suggestions.length) %
                        suggestions.length,
                );

                return;
            }

            if (event.key === "Escape") {
                event.preventDefault();
                setHideCommands(true);
                setByButton(false);

                return;
            }

            // Tab completes; Enter completes too, unless the name is typed out already, which runs it.
            const typedOut = parsed && text.trim() === `/${chosen.name}`;

            if (event.key === "Tab" || (enterSends(event) && !typedOut)) {
                event.preventDefault();
                choose(chosen);

                return;
            }
        }

        if (
            (event.key === "ArrowUp" || event.key === "ArrowDown") &&
            !event.isComposing &&
            !event.shiftKey &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey
        ) {
            if (browseHistory(event)) {
                event.preventDefault();
            }

            return;
        }

        if (enterSends(event)) {
            event.preventDefault();
            send();
        }
    };

    const addFiles = (list) => {
        for (const file of list) {
            const key = uid();
            const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;

            setFiles((current) => [
                ...current,
                { key, name: file.name, size: file.size, state: "uploading", preview },
            ]);
            actions.upload(file).then(
                (attachment) =>
                    setFiles((current) =>
                        current.map((each) =>
                            each.key === key ? { ...each, state: "done", attachment } : each,
                        ),
                    ),
                (error) => {
                    notify("error", t("Upload failed: {why}", { why: error.message }));

                    if (preview) {
                        URL.revokeObjectURL(preview);
                    }

                    setFiles((current) => current.filter((each) => each.key !== key));
                },
            );
        }
    };

    const onPaste = (event) => {
        const pastedFiles = [...(event.clipboardData?.files ?? [])];

        if (pastedFiles.length > 0) {
            event.preventDefault();
            addFiles(pastedFiles);

            return;
        }

        // A long paste goes in as a placeholder, so the box stays readable; the message goes out with the text.
        const value = event.clipboardData?.getData("text/plain") ?? "";
        const lines = value.replace(/\n$/, "").split("\n").length;

        if (lines <= PASTE_LINES && value.length <= PASTE_CHARS) {
            return;
        }

        event.preventDefault();
        const n = Math.max(0, ...Object.keys(pastes).map(Number)) + 1;
        const label = `[Pasted text #${n} · ${lines > 1 ? `${lines} lines` : `${value.length} characters`}]`;
        const next = { ...pastes, [n]: value };

        setPastes(next);
        savePastes(conversationId, next);
        const element = event.currentTarget;
        const at = element.selectionStart + label.length;

        recall(
            `${text.slice(0, element.selectionStart)}${label}${text.slice(element.selectionEnd)}`,
            at,
        );
    };

    const placeholder = dictation.listening
        ? t("Listening…")
        : busy
          ? sendMode === "steer"
              ? t("Steer the current run…")
              : sendMode === "interrupt"
                ? t("Stop the run and send this now…")
                : t("Queue a message for after this run…")
          : t("Ask Pi anything…");
    const inbox = view.inbox ?? [];
    // More than two waiting fold to one line (`dock-fold.js`, PP-760).
    const queueFold = useFold("queue", inbox.length);
    const { me, users } = store.state;
    const queuedBy = (item) =>
        item.by === undefined
            ? ""
            : item.by === me?.id
              ? t(" · you")
              : ` · ${users.find((user) => user.id === item.by)?.name ?? t("someone")}`;

    useDock(dock);
    // View only now, or someone else took the wheel: the box goes, and dictation with it.
    const writes = !collab() || (canSteer() && !(view.turns?.on && view.turns.driver !== me?.id));

    useEffect(() => {
        if (!writes) {
            dictation.stop(true);
        }
    }, [writes]);

    if (collab() && !canSteer()) {
        return html`<footer class="composer-wrap" data-part="composer">
            <div class="dock" data-part="dock" ref=${dock}>
                <${TypingLine} where="pi" />
                <${SubagentsBar} />
            </div>
            <${ParentSessionButton} />
            <div class="view-only">
                <span>
                    <strong>${t("View only.")}</strong> ${t("You can read along, react, and chat with the people here.")}</span>
                <button class="button small" onClick=${() => openSheet({ type: "chat" })}>
                    <${Icon} name="chat" size=${16} /> ${t("Chat")}</button>
            </div>
            <${StatusLine} />
        </footer>`;
    }

    const turns = view.turns;
    const blocked = collab() && turns?.on && turns.driver !== me?.id;
    const level =
        agent?.thinkingLevel && agent.thinkingLevel !== "off" && agent.reasoning
            ? agent.thinkingLevel
            : null;
    // The messages waiting for Pi: in the queue, or in its list once it folds.
    const queuedRows = inbox.map(
        (item) => html`<div class="queued" key=${item.id}>
            <span class="queued-mode">
                ${queuedMode(item)}
                <span class="muted">${queuedBy(item)}</span>
            </span>
            <button
                class=${`queued-text ${reading === item.id ? "open" : ""}`}
                aria-expanded=${reading === item.id}
                onClick=${() => setReading(reading === item.id ? null : item.id)}
            >
                ${queuedText(item)}
            </button>
            ${
                canSteer() &&
                !blocked &&
                item.by === me?.id &&
                !queuedReports(item) &&
                (item.mode === "steer" || item.mode === "followUp") &&
                html`<button
                    class="link small queued-edit"
                    data-part="queued-edit"
                    title=${t("Take it back into the message box to change it")}
                    onClick=${() => editQueued(item)}
                >
                    ${t("Edit")}
                </button>`
            }
            ${
                canSteer() &&
                (!blocked || item.by === me?.id) &&
                html`<button
                    class="icon-button small queued-remove"
                    aria-label=${queuedReports(item) ? t("Discard these reports") : t("Withdraw")}
                    title=${queuedReports(item) ? t("Discard these reports: Pi will not get them") : t("Withdraw")}
                    onClick=${() => attempt(() => actions.withdraw(item.id))}
                >
                    <${Icon} name="close" size=${16} />
                </button>`
            }
        </div>`,
    );
    const waiting = tn(inbox.length, "{n} message waiting for Pi", "{n} messages waiting for Pi");
    const newestQueued = inbox.at(-1);

    return html`<footer class="composer-wrap" data-part="composer">
        <div class="dock" data-part="dock" ref=${dock}>
            <${TypingLine} where="pi" />
            ${
                // How many wait: shown when the queue does not show them all (`dock.js`).
                inbox.length > 0 && !queueFold && html`<div class="inbox-count">${waiting}</div>`
            }
            ${inbox.length > 0 && !queueFold && html`<div class="inbox">${queuedRows}</div>`}
            ${
                queueFold &&
                html`<div class=${`queue-bar fold-bar ${queueFold.open ? "open" : ""}`} data-part="queue-bar">
                    <${FoldHead}
                        fold=${queueFold}
                        part="queue-fold"
                        label=${t("{waiting}, newest: {mode} {text}", { waiting, mode: queuedMode(newestQueued), text: queuedText(newestQueued) })}
                    >
                        <span class="fold-count">${waiting}</span>
                        <span class="fold-lead">
                            ${t("newest:")} <span class="queued-mode">${queuedMode(newestQueued)}</span> ${queuedText(newestQueued)}
                        </span>
                    <//>
                    ${queueFold.open && html`<div class="fold-list queue-list" data-part="queue-list">${queuedRows}</div>`}
                </div>`
            }
            <${HeldBar} blocked=${blocked} />
            ${collab() && html`<${DriverBar} />`}
            <${PlanBar} blocked=${blocked} />
            <${GoalBar} />
            <${MachineBar} />
            <${UsageWarning} />
            <${PiBar} />
            <${CiWatchBar} />
            <${BetterBar} />
            <${SubagentsBar} />
            <${TrustBar} />
            <${ExtensionDocks} />
        </div>
        <${ParentSessionButton} />
        ${
            blocked
                ? html`${
                      busy &&
                      html`<div class="composer-row stop-only">
                          <span class="muted small grow">${t("Pi is working…")}</span>
                          <${StopButton} />
                      </div>`
                  }`
                : html`${
                      searching &&
                      html`<div
                          class="commands history-options"
                          role="listbox"
                          aria-label=${t("Sent before")}
                          ref=${list}
                      >
                          <div class="file-note">
                              ${text.trim() ? t("Sent in this session with “{text}” · Enter puts it in the box · Esc closes", { text: text.trim() }) : t("Sent in this session · Enter puts it in the box · Esc closes")}
                          </div>
                          ${recalled.map(
                              (each) => html`<button
                                  class=${`command ${each === chosenRecall ? "on" : ""}`}
                                  role="option"
                                  aria-selected=${each === chosenRecall}
                                  onMouseDown=${(event) => event.preventDefault()}
                                  onClick=${() => {
                                      setSearching(false);
                                      recall(each);
                                  }}
                              >
                                  <span class="command-description history-text">
                                      ${each.replace(/\s+/g, " ")}
                                  </span>
                              </button>`,
                          )}
                          ${
                              recalled.length === 0 &&
                              html`<div class="file-note">${t("Nothing you sent from this browser in this session matches.")}</div>`
                          }
                      </div>`
                  }
                ${
                    shell &&
                    html`<div class="command-hint">
                        <span class="command-name">${shell.context ? "!" : "!!"}</span> <span class="muted">${shell.context ? t("· runs in this session's folder · Pi sees the output (!! to keep it from Pi)") : t("· runs in this session's folder · only the people here see the output")}</span>
                    </div>`
                }
                ${
                    pasted &&
                    !shell &&
                    html`<div class="command-hint muted">${t("Pasted text goes out in full where its placeholder is.")}</div>`
                }
                ${
                    mentionsFiles &&
                    !mention &&
                    !searching &&
                    html`<div class="command-hint wraps">
                        <span class="muted">
                            ${inlineFiles ? t("Mentioned files go with the message.") : t("Pi reads the files you mention.")}
                        </span>
                        ${" "}
                        <button
                            class="link small"
                            onMouseDown=${(event) => event.preventDefault()}
                            onClick=${() => {
                                localStorage.setItem(INLINE_KEY, inlineFiles ? "0" : "1");
                                setInlineFiles(!inlineFiles);
                            }}
                        >
                            ${inlineFiles ? t("Let Pi read them") : t("Send them along")}
                        </button>
                    </div>`
                }
                ${
                    mention &&
                    (matches.length > 0 || found.loading) &&
                    html`<div
                        class="commands file-options"
                        role="listbox"
                        aria-label=${t("Files")}
                        ref=${list}
                    >
                        ${matches.map(
                            (item) => html`<button
                                key=${item.path}
                                class=${`command file-option ${item === chosenFile ? "on" : ""}`}
                                role="option"
                                aria-selected=${item === chosenFile}
                                onMouseDown=${(event) => event.preventDefault()}
                                onClick=${() => chooseFile(item)}
                            >
                                <${Icon}
                                    name=${item.dir ? "folder" : "file"}
                                    size=${16}
                                    class="file-icon"
                                />
                                <span class="file-name">
                                    <${Marked} text=${item.name} hits=${item.nameHits} />
                                    ${item.dir ? "/" : ""}
                                </span>
                                <span class="command-description">
                                    <${Marked} text=${item.parent} hits=${item.parentHits} />
                                </span>
                            </button>`,
                        )}
                        ${matches.length === 0 && html`<div class="file-note">${t("Finding files…")}</div>`}
                        ${
                            found.truncated &&
                            html`<div class="file-note">${t("A large folder: only the files nearest its top are listed.")}</div>`
                        }
                    </div>`
                }
                ${
                    suggestions.length > 0 &&
                    html`<div class="commands" role="listbox" ref=${list}>
                        ${suggestions.map(
                            (command) => html`<button
                                class=${`command ${command === chosen ? "on" : ""}`}
                                role="option"
                                aria-selected=${command === chosen}
                                onMouseDown=${(event) => event.preventDefault()}
                                onClick=${() => choose(command)}
                            >
                                <span class="command-name">/${command.name}</span>
                                ${
                                    command.args &&
                                    html`<span class="command-args">${command.args}</span>`
                                }
                                <span class="command-description">${command.description}</span>
                            </button>`,
                        )}
                    </div>`
                }
                ${
                    suggestions.length === 0 &&
                    parsed &&
                    html`<div class="command-hint">
                        <span class="command-name">/${parsed.command.name}</span>
                        ${
                            parsed.command.args &&
                            html` <span class="command-args">${parsed.command.args}</span>`
                        } <span class="muted">${parsed.command.toPi ? t("· {description} · sent to Pi", { description: parsed.command.description }) : t("· {description} · not sent to Pi", { description: parsed.command.description })}</span>
                    </div>`
                }
                ${
                    suggestions.length === 0 &&
                    template &&
                    html`<div class="command-hint">
                        <span class="command-name">/${template.name}</span>
                        ${
                            template.args &&
                            html` <span class="command-args">${template.args}</span>`
                        } <span class="muted">${template.skill ? t("· skill · Pi gets its instructions with your request") : template.library ? t("· your command · Enter fills the message box") : t("· prompt template · Pi gets it filled in")}</span>
                    </div>`
                }
                <div
                    class=${`composer ${busy ? "busy" : ""} ${filled ? "filled" : ""}`}
                    data-part="message-box"
                    onClick=${(event) => {
                        // The box is one target: a tap on its edge, around the files sent along, between its buttons,
                        // or on Send with nothing to send (a disabled button takes no taps), goes to the text.
                        if (
                            event.target === event.currentTarget ||
                            event.target.classList.contains("composer-row") ||
                            event.target.classList.contains("files")
                        ) {
                            box.current?.focus();
                        }
                    }}
                    onDragOver=${(event) => event.preventDefault()}
                    onDrop=${(event) => {
                        event.preventDefault();
                        addFiles([...(event.dataTransfer?.files ?? [])]);
                    }}
                >
                    ${
                        files.length > 0 &&
                        html`<div class="files">
                            ${files.map(
                                (
                                    file,
                                ) => html`<span class=${`chip ${file.preview ? "with-thumb" : ""}`}>
                                    ${
                                        file.preview &&
                                        html`<img
                                            class="chip-thumb"
                                            src=${file.preview}
                                            alt=""
                                            onError=${() => {
                                                // A browser that cannot show the photo (HEIC in Chromium, PP-348): the file's chip instead.
                                                URL.revokeObjectURL(file.preview);
                                                setFiles((current) => current.map((each) => (each.key === file.key ? { ...each, preview: null } : each)));
                                            }}
                                        />`
                                    }
                                    ${file.state === "uploading" ? html`<${Spinner} />` : file.preview ? "" : html`<${Icon} name="clip" size=${16} />`}
                                    <span class="chip-name" title=${file.name}>${file.name}</span>
                                    <span class="muted">${formatBytes(file.size)}</span>
                                    <button
                                        class="icon-button small"
                                        aria-label=${t("Remove {name}", { name: file.name })}
                                        onClick=${() => {
                                            forget([file]);
                                            setFiles((current) =>
                                                current.filter((each) => each.key !== file.key),
                                            );
                                        }}
                                    >
                                        <${Icon} name="close" size=${16} />
                                    </button>
                                </span>`,
                            )}
                        </div>`
                    }
                    ${
                        store.state.replyQuotes.length > 1 &&
                        html`<div class="quote-strips-bar" data-part="quote-strips-bar">
                            <span>${tn(store.state.replyQuotes.length, "{n} quote", "{n} quotes")}</span>
                            <button
                                class="link"
                                data-part="quote-strips-clear"
                                disabled=${sending}
                                onClick=${() => dropReplyQuotes(conversationId)}
                            >
                                ${t("Clear quotes")}
                            </button>
                        </div>`
                    }
                    ${
                        store.state.replyQuotes.length > 0 &&
                        html`<div
                            class=${`quote-strips ${store.state.replyQuotes.length > 1 ? "several" : ""}`}
                            data-part="quote-strips"
                        >
                            ${store.state.replyQuotes.map(
                                (quote) =>
                                    html`<div class="quote-strip" data-part="quote-strip" key=${quote}>
                                        <${Icon} name="reply" size=${16} />
                                        <span class="quote-strip-text">${quote}</span>
                                        <button
                                            class="icon-button small"
                                            aria-label=${t("Remove the quote")}
                                            disabled=${sending}
                                            onClick=${() => dropReplyQuotes(conversationId, [quote])}
                                        >
                                            <${Icon} name="close" size=${16} />
                                        </button>
                                    </div>`,
                            )}
                        </div>`
                    }
                    <textarea
                        ref=${setBox}
                        rows="1"
                        value=${text}
                        readOnly=${sending}
                        placeholder=${placeholder}
                        onInput=${(event) => {
                            setBrowsing(null);
                            update(event.currentTarget.value, event.currentTarget.selectionStart);
                        }}
                        onKeyDown=${onKey}
                        onKeyUp=${(event) => setCaret(event.currentTarget.selectionStart)}
                        onClick=${(event) => setCaret(event.currentTarget.selectionStart)}
                        onFocus=${() => loadFiles({ ifMissing: true })}
                        onPaste=${onPaste}
                        enterkeyhint=${coarse ? "enter" : "send"}
                    ></textarea>
                    <div class="composer-row" data-part="composer-tools">
                        <${ComposerMenu} onCommands=${openCommands} />
                        <button
                            class="icon-button attach-button"
                            data-part="composer-button"
                            aria-label=${t("Attach files")}
                            title=${t("Attach files")}
                            onClick=${() => picker.current?.click()}
                        >
                            <${Icon} name="clip" size=${16} />
                        </button>
                        <input
                            ref=${picker}
                            type="file"
                            multiple
                            hidden
                            onChange=${(event) => {
                                addFiles([...event.currentTarget.files]);
                                event.currentTarget.value = "";
                            }}
                        />
                        <button
                            class=${`model-chip ${agent?.available === false ? "warn" : ""}`}
                            data-part="model-chip"
                            aria-label=${level ? t("Model: {model}, thinking {level}", { model: modelLabel(agent), level }) : t("Model: {model}", { model: modelLabel(agent) })}
                            title=${level ? t("Model and thinking: {model}, {level}", { model: modelLabel(agent), level }) : t("Model and thinking: {model}", { model: modelLabel(agent) })}
                            onClick=${() => openSheet({ type: "model" })}
                        >
                            <${Icon} name="sparkle" size=${16} class="model-spark" />
                            <span class="model-name">${shortModel(agent)}</span>
                            ${level && html`<span class="model-level">${level}</span>`}
                            <${Icon} name="chevron" size=${16} class="model-caret" />
                        </button>
                        ${
                            planAvailable() &&
                            view.conversation?.kind !== "subagent" &&
                            html`<button
                                class=${`plan-chip ${view.plan?.on ? "on" : ""}`}
                                data-part="composer-button plan-chip"
                                aria-pressed=${view.plan?.on === true}
                                title=${t("Plan mode: Pi reads and proposes, and changes nothing until you approve")}
                                onMouseDown=${(event) => event.preventDefault()}
                                onClick=${() => attempt(() => actions.setPlan(!view.plan?.on))}
                            >${t("Plan")}</button>`
                        }
                        <span class="grow"></span>
                        ${
                            busy &&
                            html`<div
                                class="mode-switch"
                                data-part="composer-button mode-switch"
                                role="radiogroup"
                                aria-label=${t("Send as")}
                                onKeyDown=${(event) => {
                                    // Arrows move between them, as in any group of radio buttons.
                                    if (/^Arrow(Left|Right|Up|Down)$/.test(event.key)) {
                                        const group = event.currentTarget;
                                        const modes = SEND_MODES.map(([value]) => value);
                                        const step = /^Arrow(Left|Up)$/.test(event.key) ? -1 : 1;

                                        event.preventDefault();
                                        setSendMode(
                                            modes[
                                                (modes.indexOf(sendMode) + step + modes.length) %
                                                    modes.length
                                            ],
                                        );
                                        requestAnimationFrame(() =>
                                            group.querySelector('[aria-checked="true"]')?.focus(),
                                        );
                                    }
                                }}
                            >
                                ${SEND_MODES.map(
                                    ([value, label, tip]) => html`<button
                                        role="radio"
                                        aria-checked=${sendMode === value ? "true" : "false"}
                                        tabindex=${sendMode === value ? "0" : "-1"}
                                        class=${`${sendMode === value ? "on" : ""} ${value === "interrupt" ? "interrupt" : ""}`}
                                        title=${tip}
                                        onMouseDown=${(event) => event.preventDefault()}
                                        onClick=${() => setSendMode(value)}
                                    >
                                        ${label}
                                    </button>`,
                                )}
                            </div>`
                        }
                        ${
                            // Hidden until turned on in Menu › Dictation (PP-384); shown while it listens (Alt+V), to stop it.
                            (me?.appearance?.micButton === true || dictation.listening) &&
                            html`<${MicButton}
                                dictation=${dictation}
                                class="composer-mic"
                                part="composer-button"
                            />`
                        }
                        <${VoiceButton} session=${store.state.conversationId} />
                        <button
                            class=${`send-button ${canSend ? "ready" : ""}`}
                            data-part="send-button"
                            data-state=${canSend ? "ready" : undefined}
                            aria-label=${t("Send")}
                            title=${coarse ? t("Send") : t("Send (Enter)")}
                            disabled=${!canSend}
                            onClick=${send}
                        >
                            ${
                                sending
                                    ? html`<${Spinner} />`
                                    : html`<${Icon} name="send" size=${16} />`
                            }
                        </button>
                        ${busy && html`<${StopButton} />`}
                    </div>
                </div>`
        }
        <${StatusLine} />
    </footer>`;
}

/**
 * The command name typed in the / button's list (PP-383): the whole box ("/co"), or its start up to the caret when a
 * draft follows ("/co| fix the bug"); "" when the caret is past the name.
 */
export function commandAt(text, caret) {
    if (/^\/[\w:-]*$/.test(text)) {
        return text;
    }

    const head = text.slice(0, caret);

    return /^\/[\w:-]*$/.test(head) && /^\s/.test(text.slice(caret)) ? head : "";
}

/**
 * The message box grows with what is written, to 40% of the screen; its least height (two lines, or one on a short
 * screen) is the stylesheet's, and changes with the screen.
 */
function fitBox(element) {
    if (!element) {
        return;
    }

    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, innerHeight * 0.4)}px`;
}

/** A model's short name for the message box: "opus 4.5" for "Claude Opus 4.5". */
export const shortModel = (agent) => shortModelName(modelLabel(agent));

/** Stop the run: a square in the failure color. */
function StopButton() {
    return html`<button
        class="stop-button"
        data-part="composer-button stop-button"
        aria-label=${t("Stop")}
        title=${t("Stop (Esc twice)")}
        onClick=${() => attempt(actions.abort)}
    >
        <span class="stop-square" aria-hidden="true"></span>
    </button>`;
}

/**
 * The menu left of Attach (PP-383): Commands (the list "/" opens), then the session's places as rows (Files, Changes,
 * Artifacts…, as the Places sheet has them) and the session menu, from beside the message box where a thumb reaches.
 * A small menu above the button, in the app's pop-menu style: arrows move, Enter picks, Escape closes and gives the
 * focus back to the button; a tap elsewhere closes it. On a touch screen the focus stays in the box, so its keyboard
 * stays up. A swipe up from the box still opens the Places sheet. A dot when the chat has news or a page is open.
 */
function ComposerMenu({ onCommands }) {
    const { browser } = store.state;
    const news =
        (collab() && chatUnread() > 0) ||
        (browser?.open && browser.url !== "" && browser.url !== "about:blank");
    const [open, setOpen] = useState(null);
    const [active, setActive] = useState(0);
    const button = useRef(null);
    const menu = useRef(null);
    // Above the button, in the coordinates its fixed elements use (`fixedOrigin`, PP-374).
    const place = () => {
        if (!button.current) {
            return;
        }

        const rect = button.current.getBoundingClientRect();
        const origin = fixedOrigin(button.current);
        const top = visualViewport?.offsetTop ?? 0;
        const width = Math.min(256, innerWidth - 16);

        setOpen({
            left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)) - origin.left,
            bottom: origin.bottom - rect.top + 8,
            width,
            height: Math.max(120, Math.min(440, rect.top - top - 16)),
        });
    };
    const close = (refocus) => {
        setOpen(null);

        if (refocus) {
            button.current?.focus();
        }
    };
    const rows = () => [...(menu.current?.querySelectorAll('[role="menuitem"]') ?? [])];
    const show = (byKeys) => {
        setActive(0);
        place();
        // A mouse or the keys: the focus goes into the menu. A finger: it stays where it is (the box and its keyboard).
        requestAnimationFrame(() => (byKeys || !coarse) && rows()[0]?.focus({ preventScroll: true }));
    };
    const pick = (run) => {
        close(false);
        run();
    };

    useEffect(() => {
        if (!open) {
            return;
        }

        const away = (event) => {
            if (!menu.current?.contains(event.target) && !button.current?.contains(event.target)) {
                close(false);
            }
        };
        // Escape wherever the focus is (in the box on a touch screen): only the menu closes.
        const escape = (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close(true);
            }
        };

        document.addEventListener("pointerdown", away, true);
        document.addEventListener("keydown", escape, true);
        addEventListener("resize", place);
        visualViewport?.addEventListener("resize", place);

        return () => {
            document.removeEventListener("pointerdown", away, true);
            document.removeEventListener("keydown", escape, true);
            removeEventListener("resize", place);
            visualViewport?.removeEventListener("resize", place);
        };
    }, [Boolean(open)]);

    const onMenuKey = (event) => {
        const list = rows();
        const at = list.indexOf(document.activeElement);
        const to = {
            ArrowDown: (at + 1) % list.length,
            ArrowUp: (at - 1 + list.length) % list.length,
            Home: 0,
            End: list.length - 1,
        }[event.key];

        if (to !== undefined) {
            event.preventDefault();
            list[to]?.focus();
        } else if (event.key === "Tab") {
            close(false);
        }
    };
    const row = (item, index) => html`<button
        type="button"
        key=${item.id}
        class=${`pop-menu-row ${index === active ? "on" : ""}`}
        role="menuitem"
        data-item=${item.id}
        aria-label=${item.count > 0 ? `${item.label}, ${item.count} ${item.counted ?? ""}`.trim() : undefined}
        onMouseMove=${() => index !== active && setActive(index)}
        onFocus=${() => setActive(index)}
        onClick=${() => pick(item.run)}
    >
        <${Icon} name=${item.icon} size=${16} />
        <span class="pop-menu-row-text">
            <span class="pop-menu-row-name">${item.label}</span>
        </span>
        ${item.hint && html`<span class="composer-menu-hint">${item.hint}</span>`}
        ${item.count > 0 && html`<span class="composer-menu-hint">${item.count}</span>`}
    </button>`;

    return html`<button
            ref=${button}
            class=${`icon-button composer-menu-button badge-host ${open ? "on" : ""}`}
            data-part="composer-button"
            aria-label=${t("Commands and places")}
            title=${t("Commands and places")}
            aria-haspopup="menu"
            aria-expanded=${open ? "true" : "false"}
            onMouseDown=${(event) => coarse && event.preventDefault()}
            onClick=${(event) => (open ? close(false) : show(event.detail === 0))}
            onKeyDown=${(event) => {
                if (!open && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                    event.preventDefault();
                    show(true);
                }
            }}
        >
            <${Icon} name="more" />
            ${news && html`<span class="browser-dot" aria-hidden="true"></span>`}
        </button>
        ${
            open &&
            html`<div
                ref=${menu}
                class="pop-menu composer-menu"
                style=${`left:${open.left}px;bottom:${open.bottom}px;width:${open.width}px;max-height:${open.height}px`}
                role="menu"
                aria-label=${t("Commands and places")}
                onKeyDown=${onMenuKey}
            >
                <div class="pop-menu-list">
                    <${PlacesOf}
                        render=${(places) =>
                            [
                                { id: "commands", icon: "slash", label: t("Commands"), hint: "/", run: onCommands },
                                ...places,
                                {
                                    id: "menu",
                                    icon: "menu",
                                    label: t("Session menu"),
                                    run: () => openSheet({ type: "menu", fromPlaces: true }),
                                },
                            ].map(row)}
                    />
                </div>
            </div>`
        }`;
}

/**
 * The status line's shorter forms, in the order a narrow line takes them until it fits on one row: shorter words and
 * gaps, no "1 here" while you are alone, the guard's and the context's labels, then the cache, then the wait for the
 * first token.
 */
const SHORTER = ["words", "here", "guard", "context", "cache", "wait"];
/** What each status line was last fitted for: its text. Its width is the observer's to watch. */
const fitted = new WeakMap();

/** Whether the items that show sit on one row: their middles line up. */
function oneRow(line) {
    const middles = [...line.children]
        .map((child) => child.getBoundingClientRect())
        .filter((box) => box.width > 0)
        .map((box) => box.top + box.height / 2);

    return middles.every((middle) => Math.abs(middle - middles[0]) < 2);
}

/**
 * The whole line where it fits on one row; otherwise each shorter form in turn, until one does. Only when its text
 * changed, or `again`: a render that changed nothing measures nothing.
 */
function fitStatus(line, again = false) {
    if (!line) {
        return;
    }

    const key = line.textContent;

    // Hidden, it has no width to fit: the observer hears it show.
    if ((!again && fitted.get(line) === key) || line.clientWidth === 0) {
        return;
    }

    fitted.set(line, key);

    for (let step = 0; step <= SHORTER.length; step++) {
        line.dataset.short = SHORTER.slice(0, step).join(" ");

        if (oneRow(line)) {
            return;
        }
    }
}

/** Keep the status line in `ref` on one row: after every render, when its width changes, and once the font loads. */
function useStatusFit(ref) {
    useLayoutEffect(() => fitStatus(ref.current));
    useEffect(() => {
        const line = ref.current;

        if (!line) {
            return;
        }

        let frame = 0;
        let gone = false;
        let width = -1;
        // A new width only (fitting changes the line's height, which this hears too), fitted a frame later.
        const observer = new ResizeObserver(([entry]) => {
            if (entry.contentRect.width === width) {
                return;
            }

            width = entry.contentRect.width;
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => fitStatus(line, true));
        });

        observer.observe(line);
        document.fonts?.ready.then(() => !gone && fitStatus(line, true));

        return () => {
            gone = true;
            cancelAnimationFrame(frame);
            observer.disconnect();
        };
    }, []);
}

/** Seconds, as the status line says them: 0.4s, 3.2s, 14s. */
const seconds = (ms) => (ms >= 10_000 ? `${Math.round(ms / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

/**
 * How fast the newest answer came, once Appearance turns it on: its tokens a second, and how long its first token
 * took. Narrow, "42 tok/s · 1.2s"; an answer that came in one flush has no speed, only its wait.
 */
function SpeedPart({ stats }) {
    const rate = stats.tokensPerSec;
    const wait = stats.ttftMs;

    if (rate === undefined && wait === undefined) {
        return null;
    }

    const title = [
        rate !== undefined && t("{n} tokens a second", { n: rate.toFixed(1) }),
        wait !== undefined && t("its first token after {s}s", { s: (wait / 1000).toFixed(2) }),
    ]
        .filter(Boolean)
        .join(", ");

    return html`<span
        class=${`speed ${rate === undefined ? "wait-only" : ""}`}
        title=${t("How fast the last answer came: {what}", { what: title })}
    >
        ${
            rate !== undefined &&
            html`<span class="rate">
                <span class="num">${rate < 9.95 ? rate.toFixed(1) : Math.round(rate)}</span>${" "}
                <span class="long">${t("tokens/s")}</span>
                <span class="short">${t("tok/s")}</span>
            </span>`
        }
        ${
            wait !== undefined &&
            html`<span class="wait">
                <span class="word">${t("first token")}${" "}</span>
                <span class="num">${seconds(wait)}</span>
            </span>`
        }
    </span>`;
}

/** Under the message box: who is here, how fast the last answer came (when turned on), how full the context is, the
 *  cache, the spend, and Lancet Guard. On one row: a narrow one takes shorter forms (`SHORTER`). */
function StatusLine() {
    const { view, connection, guard } = store.state;
    const stats = view.stats ?? {};
    const window = view.agent?.contextWindow;
    const line = useRef(null);
    const parts = [];
    // What each item says, for a tap on the line: a touch screen shows no tooltips.
    const details = [];

    useStatusFit(line);

    if (connection !== "open") {
        parts.push(
            html`<span class="warn">
                ${connection === "connecting" ? t("connecting…") : t("reconnecting…")}
            </span>`,
        );
    }

    // People, not tabs: one person with a phone and a laptop open is one here (presence has a row per person).
    const here = store.state.presence.length || view.viewers?.length || 1;

    parts.push(
        html`<span
            class=${`here ${here === 1 ? "alone" : ""}`}
            title=${view.clients > here ? t("{people} · {n} tabs", { people: (view.viewers ?? []).join(", "), n: view.clients }) : (view.viewers ?? []).join(", ")}
        >
            ${t("{n} here", { n: here })}
        </span>`,
    );

    if (prefs().speed === true) {
        parts.push(html`<${SpeedPart} stats=${stats} />`);
    }

    if (window) {
        const used = stats.contextTokens ?? 0;
        const percent = Math.min(100, Math.round((used / window) * 100));
        // Compacted since the last answer: what is left, estimated until the next answer measures it.
        const about = stats.contextEstimated ? "~" : "";
        // Where this session compacts by itself (PP-78), marked on the meter.
        const at = view.conversation?.compactAt ?? store.state.server?.compactAt;
        const inContext = t("{used} of {window} tokens in context", { used: `${about}${formatTokens(used)}`, window: formatTokens(window) });
        const title = typeof at === "number" ? t("{context} · auto-compacts at {n}%", { context: inContext, n: at }) : inContext;

        details.push(title);

        parts.push(
            html`<span class="context" title=${title}>
                <span class="word">${t("context")}</span>
                <span class=${`meter ${contextLevel(percent)}`} aria-hidden="true">
                    <span style=${`width:${percent}%`}></span>
                    ${typeof at === "number" && html`<i class="meter-mark" style=${`left:${at}%`}></i>`}
                </span>
                <span class="num">${about}${percent}%</span>
            </span>`,
        );
    }

    if (stats.cacheRate !== undefined) {
        details.push(t("{n}% of the input came from the cache", { n: Math.round(stats.cacheRate * 100) }));
        parts.push(html`<span class="cache">${t("cache")} <span class="num">${Math.round(stats.cacheRate * 100)}%</span>
            </span>`);
    }

    // The session's spend, its subagents' included, and its limit; with a limit on a session that started others, the
    // team's spend, which is what counts against it.
    const spend = view.conversation?.spend;
    const spent = spend?.spent ?? stats.cost ?? 0;

    details.push(
        spend?.budget !== undefined ? t("${spent} spent of ${budget}", { spent: spent.toFixed(2), budget: spend.budget.toFixed(2) }) : t("${spent} spent", { spent: spent.toFixed(2) }),
    );
    parts.push(
        html`<span class=${spend?.budget !== undefined && spent >= spend.budget ? "warn" : ""}>
            <span class="num">
                $${spent.toFixed(2)}
                ${spend?.budget !== undefined ? `/$${spend.budget.toFixed(2)}` : ""}
            </span>
        </span>`,
    );

    // On but not loaded: the guard blocks bash, write, and edit until it loads or is turned off.
    const failed = guard?.enabled && guard.available === false;

    if (guard?.enabled || guard?.available) {
        const state = failed ? t("failed") : guard.enabled ? t("on") : t("off");

        parts.push(
            html`<button
                class=${`guard ${guard.enabled && !failed ? "" : "off"}`}
                aria-label=${t("Lancet Guard {state}", { state })}
                title=${guard.detail}
                onClick=${() => openSheet({ type: "extensions" })}
            >
                <${Icon} name="shield" size=${16} />
                <span><span class="word">${t("guard")}${" "}</span>${state}</span>
            </button>`,
        );
    }

    // A tap on the line says what it shows (the guard's pill has its own); with a mouse, the tooltips do.
    const explain = (event) => {
        if (coarse && !event.target.closest("button")) {
            notify("info", details.join(" · "));
        }
    };

    return html`<div class="status-line" data-part="status-line" ref=${line} onClick=${explain}>
        ${parts}
    </div>`;
}
