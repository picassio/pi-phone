// How the transcript reads a conversation, without drawing it: Pi's answers split into runs of words and groups of
// thinking and tool calls (`itemsOf`), what a group did in a line (`summarize`), and what a call came to, read from what
// its tool printed. Pure functions, importing only the app's words (`i18n.js`, English unless a page chose another), so
// `test/turns.test.ts` runs them in Node; transcript.js draws them.
import { currentLanguage, t, tn } from "./i18n.js";

export const short = (text, max = 160) => {
    const flat = String(text ?? "")
        .replace(/\s+/g, " ")
        .trim();

    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** How many lines a tool's text has, without a last empty one. */
export const lineCount = (text) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);

/**
 * A tool's result without the notes it can end with: the harness's own (`<harness> [info] Showing lines 1-100 of 500…
 * </harness>`), and a tool's ("[1000 results limit reached…]", "[Some lines truncated…]").
 */
export const withoutNotes = (text) =>
    text
        .replace(/\n*<harness>[\s\S]*?<\/harness>\s*$/, "")
        .replace(/(?:\n\n\[[^\]\n]*\])+\s*$/, "");

/**
 * Grep's matches: its lines are `path:12: text`, and with context around them, `path-11- text` too. Every line, when
 * none looks like either.
 */
export function matchCount(text) {
    const lines = text.split("\n").filter((line) => line !== "");
    const kinds = lines.map((line) => /^(.*?)([:-])(\d+)\2 /.exec(line)?.[2]);

    return kinds.some((kind) => kind === "-")
        ? kinds.filter((kind) => kind === ":").length
        : lines.length;
}

export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Lines added and removed in an edit's diff (`+12 text`, `-12 text`), or null without one. */
export function diffCounts(diff) {
    if (typeof diff !== "string") {
        return null;
    }

    let added = 0;
    let removed = 0;

    for (const line of diff.split("\n")) {
        if (/^\+(?!\+\+)/.test(line)) {
            added++;
        } else if (/^-(?!--)/.test(line)) {
            removed++;
        }
    }

    return { added, removed };
}

/** Commands that run tests, by the words in them. */
const TESTS = /\b(?:test|tests|spec|jest|vitest|pytest|mocha|ava|tap|rspec|phpunit|ctest)\b/i;

/**
 * A test run's outcome from what it printed, as in "48 passed · 3.1s": for a command that runs tests, or output with a
 * test runner's own summary. Null for anything else.
 */
export function testOutcome(text, command = "") {
    if (!TESTS.test(command) && !/^(?:# pass|ℹ pass|Tests:) /m.test(text)) {
        return null;
    }

    // A runner's own count of tests first: node's ("# pass 48", "ℹ pass 48"), then the line for tests that Jest
    // ("Tests: 1 failed, 47 passed") and Vitest ("Tests  3 passed") print after their files and suites; then any.
    const count = (node, word) =>
        new RegExp(`^(?:#|ℹ) ${node} (\\d+)`, "m").exec(text)?.[1] ??
        new RegExp(`^\\s*Tests:?\\s+(?:[^\\n]*?\\D)?(\\d+) ${word}`, "m").exec(text)?.[1] ??
        new RegExp(`\\b(\\d+) (?:${word}|${word === "passed" ? "passing" : "failing"})\\b`).exec(
            text,
        )?.[1];
    const passed = count("pass", "passed");

    if (passed === undefined) {
        return null;
    }

    const failed = count("fail", "failed");
    const ms = /duration_ms ([\d.]+)/.exec(text)?.[1];
    const seconds =
        ms !== undefined
            ? Number(ms) / 1000
            : Number(/\b(?:in|Duration|Time:)\s+([\d.]+)\s?s\b/.exec(text)?.[1] ?? NaN);

    return [
        t("{n} passed", { n: passed }),
        failed !== undefined && Number(failed) > 0 && t("{n} failed", { n: failed }),
        Number.isFinite(seconds) && `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`,
    ]
        .filter(Boolean)
        .join(" · ");
}

/** A failed call's error, short: a command's exit code, or the first line of what it said. */
export function shortError(text) {
    const exit = /(?:exited with code|exit code:?) (\d+)/i.exec(text);

    if (exit) {
        return t("exit {code}", { code: exit[1] });
    }

    if (/timed out/i.test(text)) {
        return t("timed out");
    }

    if (/\b(?:Command|Operation|was) aborted\b/.test(text)) {
        return t("stopped");
    }

    // The first line that says something: not a tag around the harness's own errors ("<harness>"), nor its "[error]".
    const line =
        text
            .split("\n")
            .map((each) => each.trim().replace(/^\[[\w -]+\]\s*/, ""))
            .find((each) => each !== "" && !/^<\/?[\w-]+>$/.test(each)) ?? "failed";

    return short(line.replace(/^error:\s*/i, ""), 48);
}

/**
 * How a call that ended before it finished says so: the harness's "Tool bash was aborted" or "… was interrupted and may
 * have partially run", a tool's own "Operation aborted", or bash's "Command aborted" under its output.
 */
export const STOPPED =
    /^<harness>\s*\[error\] Tool \S+ was (?:aborted|interrupted)\b|^(?:Operation|Command|The operation was) aborted\.?$/m;

/** What a kind of call did, for a group's summary: its verb, what it counts, and what makes two of them one. */
const DID = {
    read: { verb: "read", noun: "file", by: "path" },
    edit: { verb: "edited", noun: "file", by: "path" },
    write: { verb: "wrote", noun: "file", by: "path" },
    bash: { verb: "ran", noun: "command" },
    codemode: { verb: "ran", noun: "script" },
    subagent: { verb: "ran", noun: "subagent", by: "name" },
    grep: { verb: "searched" },
    find: { verb: "searched" },
    ls: { verb: "listed", noun: "folder", by: "path" },
    browser: { verb: "used the browser" },
    artifact: { verb: "published", noun: "artifact", by: "id" },
    // PiP's.
    sessions: { verb: "looked over sessions" },
    session_read: { verb: "read", noun: "session", by: "session" },
    session_start: { verb: "started", noun: "session" },
    session_send: { verb: "messaged", noun: "session", by: "session" },
    session_follow: { verb: "followed", noun: "session", by: "session" },
    session_stop: { verb: "stopped", noun: "session", by: "session" },
    session_archive: { verb: "archived", noun: "session", by: "session" },
    session_fork: { verb: "forked", noun: "session", by: "session" },
    session_new_context: { verb: "started a new context in", noun: "session", by: "session" },
    session_compact: { verb: "compacted", noun: "session", by: "session" },
    session_schedule: { verb: "scheduled", noun: "message" },
    schedule: { verb: "scheduled", noun: "reminder" },
    approvals: { verb: "checked approvals" },
    interview: { verb: "asked", noun: "set of questions" },
    web_search: { verb: "searched the web" },
    x_search: { verb: "searched X" },
    fetch_content: { verb: "read", noun: "page" },
    file_to_markdown: { verb: "read", noun: "document", by: "path" },
    board_mode: { verb: "asked to use the board" },
    project_list: { verb: "checked the boards" },
    project_create: { verb: "made", noun: "project" },
    task_list: { verb: "listed tasks" },
    task_get: { verb: "read", noun: "task" },
    task_create: { verb: "added", noun: "task" },
    task_update: { verb: "updated", noun: "task" },
    task_comment: { verb: "commented on", noun: "task" },
    task_run: { verb: "ran", noun: "task" },
    task_delete: { verb: "deleted", noun: "task" },
    task_cancel_run: { verb: "withdrew the run of", noun: "task" },
    task_diff: { verb: "read the diff of", noun: "task" },
    task_merge: { verb: "merged", noun: "task" },
    project_share: { verb: "shared", noun: "project" },
    project_delete: { verb: "deleted", noun: "project" },
    task_link_session: { verb: "linked a session to", noun: "task" },
    project_update: { verb: "changed", noun: "project" },
    project_team: { verb: "started the main session of", noun: "project" },
    secrets_list: { verb: "checked its secrets" },
    secret_request: { verb: "asked for", noun: "secret", by: "name" },
    secret_save: { verb: "saved", noun: "secret", by: "name" },
    memory: { verb: "saved", noun: "lesson" },
    watch_pr: { verb: "watched", noun: "pull request" },
    session_watch_pr: { verb: "watched", noun: "pull request", by: "session" },
    repo_watch: { verb: "set up", noun: "repository watch", by: "repo" },
};

/** Nouns said with "a" when there is one. */
const ONE = {
    subagent: "a subagent",
    script: "a script",
    artifact: "an artifact",
    session: "a session",
    message: "a message",
    reminder: "a reminder",
    call: "a call",
    lesson: "a lesson",
    secret: "a secret",
    "set of questions": "a set of questions",
    page: "a page",
    document: "a document",
    "pull request": "a pull request",
    "repository watch": "a repository watch",
};

/**
 * How extensions' browser modules sum up their own tools' calls (`pocket.toolCall`): `extension-ui.js` sets it, and it
 * gives a kind as `DID` has them (`{ verb, noun?, by? }`), or undefined for the default.
 */
let ownSummary = () => undefined;

export function setCallSummary(summary) {
    ownSummary = summary;
}

/** Calls whose verb depends on what they were asked to do: listing or cancelling schedules, denying a call. */
function byAction(name, args) {
    const scheduling = name === "schedule" || name === "session_schedule";

    if (scheduling && args.action === "list") {
        return { verb: "checked schedules" };
    }

    if (scheduling && args.action === "cancel") {
        return { verb: "cancelled", noun: name === "schedule" ? "reminder" : "message", by: "id" };
    }

    if (name === "approvals" && args.action === "deny") {
        return { verb: "denied", noun: "call", by: "id" };
    }

    if (name === "memory" && args.action !== "add") {
        return args.action === "list"
            ? { verb: "read its lessons" }
            : { verb: args.action === "update" ? "changed" : "forgot", noun: "lesson", by: "id" };
    }

    if ((name === "watch_pr" || name === "session_watch_pr") && args.action !== "start") {
        return {
            verb: args.action === "stop" ? "stopped watching the PR" : "checked the PR watch",
        };
    }

    if (name === "repo_watch" && args.action !== "add") {
        return args.action === "remove"
            ? { verb: "removed", noun: "repository watch", by: "id" }
            : { verb: "checked repository watches" };
    }

    return undefined;
}

/**
 * What each kind of call did, as a whole phrase with its count, for languages other than English (PP-84): the same kinds
 * as `DID` and `byAction`, by verb and noun. English builds its line from the pieces instead (`summarize`).
 */
const PHRASES = {
    thought: () => t("thought"),
    thinking: () => t("thinking"),
    "read|file": (n) => tn(n, "read {n} file", "read {n} files"),
    "edited|file": (n) => tn(n, "edited {n} file", "edited {n} files"),
    "wrote|file": (n) => tn(n, "wrote {n} file", "wrote {n} files"),
    "ran|command": (n) => tn(n, "ran {n} command", "ran {n} commands"),
    "ran|script": (n) => tn(n, "ran {n} script", "ran {n} scripts"),
    "ran|subagent": (n) => tn(n, "ran {n} subagent", "ran {n} subagents"),
    "ran|task": (n) => tn(n, "ran {n} task", "ran {n} tasks"),
    searched: () => t("searched"),
    "listed|folder": (n) => tn(n, "listed {n} folder", "listed {n} folders"),
    "used the browser": () => t("used the browser"),
    "published|artifact": (n) => tn(n, "published {n} artifact", "published {n} artifacts"),
    "looked over sessions": () => t("looked over sessions"),
    "read|session": (n) => tn(n, "read {n} session", "read {n} sessions"),
    "started|session": (n) => tn(n, "started {n} session", "started {n} sessions"),
    "messaged|session": (n) => tn(n, "messaged {n} session", "messaged {n} sessions"),
    "followed|session": (n) => tn(n, "followed {n} session", "followed {n} sessions"),
    "stopped|session": (n) => tn(n, "stopped {n} session", "stopped {n} sessions"),
    "archived|session": (n) => tn(n, "archived {n} session", "archived {n} sessions"),
    "forked|session": (n) => tn(n, "forked {n} session", "forked {n} sessions"),
    "started a new context in|session": (n) => tn(n, "started a new context in {n} session", "started a new context in {n} sessions"),
    "compacted|session": (n) => tn(n, "compacted {n} session", "compacted {n} sessions"),
    "scheduled|message": (n) => tn(n, "scheduled {n} message", "scheduled {n} messages"),
    "scheduled|reminder": (n) => tn(n, "scheduled {n} reminder", "scheduled {n} reminders"),
    "checked schedules": () => t("checked schedules"),
    "cancelled|reminder": (n) => tn(n, "cancelled {n} reminder", "cancelled {n} reminders"),
    "cancelled|message": (n) => tn(n, "cancelled {n} message", "cancelled {n} messages"),
    "checked approvals": () => t("checked approvals"),
    "denied|call": (n) => tn(n, "denied {n} call", "denied {n} calls"),
    "asked|set of questions": (n) => tn(n, "asked {n} set of questions", "asked {n} sets of questions"),
    "searched the web": () => t("searched the web"),
    "read|page": (n) => tn(n, "read {n} page", "read {n} pages"),
    "read|document": (n) => tn(n, "read {n} document", "read {n} documents"),
    "asked to use the board": () => t("asked to use the board"),
    "checked the boards": () => t("checked the boards"),
    "made|project": (n) => tn(n, "made {n} project", "made {n} projects"),
    "listed tasks": () => t("listed tasks"),
    "read|task": (n) => tn(n, "read {n} task", "read {n} tasks"),
    "added|task": (n) => tn(n, "added {n} task", "added {n} tasks"),
    "updated|task": (n) => tn(n, "updated {n} task", "updated {n} tasks"),
    "commented on|task": (n) => tn(n, "commented on {n} task", "commented on {n} tasks"),
    "deleted|task": (n) => tn(n, "deleted {n} task", "deleted {n} tasks"),
    "withdrew the run of|task": (n) => tn(n, "withdrew the run of {n} task", "withdrew the runs of {n} tasks"),
    "read the diff of|task": (n) => tn(n, "read the diff of {n} task", "read the diffs of {n} tasks"),
    "merged|task": (n) => tn(n, "merged {n} task", "merged {n} tasks"),
    "linked a session to|task": (n) => tn(n, "linked a session to {n} task", "linked sessions to {n} tasks"),
    "shared|project": (n) => tn(n, "shared {n} project", "shared {n} projects"),
    "deleted|project": (n) => tn(n, "deleted {n} project", "deleted {n} projects"),
    "changed|project": (n) => tn(n, "changed {n} project", "changed {n} projects"),
    "started the main session of|project": (n) => tn(n, "started the main session of {n} project", "started the main sessions of {n} projects"),
    "checked its secrets": () => t("checked its secrets"),
    "asked for|secret": (n) => tn(n, "asked for {n} secret", "asked for {n} secrets"),
    "saved|secret": (n) => tn(n, "saved {n} secret", "saved {n} secrets"),
    "saved|lesson": (n) => tn(n, "saved {n} lesson", "saved {n} lessons"),
    "read its lessons": () => t("read its lessons"),
    "changed|lesson": (n) => tn(n, "changed {n} lesson", "changed {n} lessons"),
    "forgot|lesson": (n) => tn(n, "forgot {n} lesson", "forgot {n} lessons"),
    "watched|pull request": (n) => tn(n, "watched {n} pull request", "watched {n} pull requests"),
    "stopped watching the PR": () => t("stopped watching the PR"),
    "checked the PR watch": () => t("checked the PR watch"),
    "set up|repository watch": (n) => tn(n, "set up {n} repository watch", "set up {n} repository watches"),
    "removed|repository watch": (n) => tn(n, "removed {n} repository watch", "removed {n} repository watches"),
    "checked repository watches": () => t("checked repository watches"),
    "checked on subagents": () => t("checked on subagents"),
};

/**
 * A group's calls in a line in the person's language (not English): one phrase per kind, joined as the language joins a
 * list. A kind no phrase names (an extension's own, a tool `DID` does not know) says its verb and noun as they are.
 */
function summarizeIn(language, did) {
    const parts = [...did].flatMap(([verb, nouns]) => {
        if (nouns.size === 0) {
            return [PHRASES[verb]?.() ?? (verb.startsWith("used ") ? t("used {tool}", { tool: verb.slice(5) }) : verb)];
        }

        return [...nouns].map(([noun, things]) => {
            const count = things.size;
            const phrase = PHRASES[`${verb}|${noun}`];

            return phrase === undefined ? tn(count, "{verb} {n} {noun}", "{verb} {n} {noun}s", { verb, noun }) : phrase(count);
        });
    });

    return new Intl.ListFormat(language, { type: "conjunction" }).format(parts);
}

/** Several things in a sentence: "a, b and c". */
const sentence = (parts) =>
    parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/**
 * A group's calls in a line, in the order Pi first did each kind: "Thought, searched, read 2 files, ran 1 command", or
 * "Edited 1 file, wrote 1, ran a subagent and 2 commands".
 */
export function summarize(steps, thinking) {
    /** verb → noun → the things counted. */
    const did = new Map();

    for (const step of steps) {
        if (step.block.type === "thinking") {
            if (!did.has("thought")) {
                did.set("thought", new Map());
            }

            continue;
        }

        const call = step.block;
        const args = call.args ?? {};
        const checking =
            call.name === "subagent" &&
            args.action !== undefined &&
            args.action !== "spawn" &&
            args.action !== "send";
        const kind = checking
            ? { verb: "checked on subagents" }
            : (byAction(call.name, args) ??
              DID[call.name] ??
              ownSummary(call.name, args) ?? { verb: `used ${call.name}` });
        const nouns = did.get(kind.verb) ?? new Map();

        did.set(kind.verb, nouns);

        if (kind.noun) {
            const things = nouns.get(kind.noun) ?? new Set();

            const by = kind.by ? args[kind.by] : undefined;

            // A path or a name, or a session's number.
            things.add(typeof by === "string" || typeof by === "number" ? String(by) : call.id);
            nouns.set(kind.noun, things);
        }
    }

    if (currentLanguage() !== "en") {
        // A thought still being written, with nothing else done yet, is "thinking" there too.
        return summarizeIn(currentLanguage(), did.size === 1 && did.has("thought") && thinking ? new Map([["thinking", new Map()]]) : did);
    }

    let before = null;
    const parts = [...did].map(([verb, nouns]) => {
        const counted = [...nouns].map(([noun, things], index) => {
            const count = things.size;
            // "Edited 1 file, wrote 1": the noun just said is not said again.
            const bare = index === 0 && noun === before && !ONE[noun];

            return count === 1 && ONE[noun]
                ? ONE[noun]
                : bare
                  ? String(count)
                  : plural(count, noun);
        });

        before = [...nouns.keys()].at(-1) ?? null;

        // A thought still being written, with nothing else done yet.
        const said = verb === "thought" && thinking && did.size === 1 ? "thinking" : verb;

        return counted.length === 0 ? said : `${said} ${sentence(counted)}`;
    });
    const line = parts.join(", ");

    return line.charAt(0).toUpperCase() + line.slice(1);
}

/** Words worth showing: a model can send an empty or blank text block between its calls. */
export const says = (block) => block.type === "text" && block.text.trim() !== "";

/**
 * The rows as the transcript shows them. A person's message, a command, a note, and a divider are each a row; Pi's
 * answers split into runs of words and runs of thinking and tool calls. A run of thinking and calls goes on across Pi's
 * answers until words, or another row, end it: the calls Pi made one after another fold into one group. `partial` is
 * the answer being written, which joins the group before it while it is still thinking and calling tools.
 *
 * Groups and runs of words are named by the row before them and how many came since: the names stay the same as the
 * answer being written is stored, and `from` (`itemsOf(earlier).state`) carries them on from rows before these, so they
 * do not change when the rows shown start elsewhere. The returned list's `state` is where it left off. `talk`: people
 * react to and discuss Pi's answers here (`hasEnd`).
 */
export function itemsOf(rows, partial, { prefix = "", from = null, talk = false } = {}) {
    const items = [];
    let anchor = from?.anchor ?? "top";
    let groups = from?.groups ?? 0;
    let replies = from?.replies ?? 0;
    // A group the rows before left open goes on here, under its name.
    let open = from?.open ?? null;
    let group = null;
    // The answer whose calls can still run while Pi works: the newest, when it asked for tools. Calls of any other
    // answer that have no result never ran (it was stopped, or failed).
    const last = rows.at(-1);
    const asking =
        !partial && last?.kind === "assistant" && last.stopReason === "toolUse" ? last : null;

    const close = () => {
        group = null;
        open = null;
    };

    const answer = (entry, streaming) => {
        let words = null;
        // Where a jump to this answer lands: its first words, or its first step when it has none.
        const speaks = entry.blocks.some(says);
        let anchored = streaming;

        entry.blocks.forEach((block, index) => {
            const growing = streaming && index === entry.blocks.length - 1;

            if (block.type === "thinking" || block.type === "toolCall") {
                words = null;

                if (group === null) {
                    group = {
                        type: "activity",
                        key: open ?? `${prefix}a${anchor}:${groups++}`,
                        steps: [],
                        anchors: [],
                        // Begun in rows not shown: its line still says all it did, and since when.
                        before: open === null ? [] : (from?.before ?? []),
                    };
                    open = null;
                    items.push(group);
                }

                if (!anchored && !speaks) {
                    group.anchors.push(entry.id);
                    anchored = true;
                }

                group.steps.push({
                    block,
                    entry: streaming ? undefined : entry,
                    streaming: growing,
                    canRun: streaming || entry === asking,
                });
            } else if (says(block)) {
                close();

                if (words === null) {
                    words = {
                        type: "reply",
                        key: `${prefix}r${anchor}:${replies++}`,
                        entry,
                        blocks: [],
                        anchor: !anchored,
                        end: false,
                    };
                    anchored = true;
                    items.push(words);
                }

                words.blocks.push({ block, growing });
            }
        });

        if (streaming) {
            return;
        }

        if (!hasEnd(entry, talk)) {
            // Nothing of it shows (only blank words): a jump to it still finds it, where Pi was.
            if (!anchored) {
                if (group !== null) {
                    group.anchors.push(entry.id);
                } else {
                    items.push({ type: "mark", key: `${prefix}m${entry.id}`, entry });
                }
            }

            return;
        }

        if (words !== null) {
            words.end = true;
        } else {
            items.push({
                type: "reply",
                key: `${prefix}z${entry.id}`,
                entry,
                blocks: [],
                anchor: !anchored,
                end: true,
            });
        }

        // How it ended (its words, a failure, a stop) ends what Pi was doing.
        close();
    };

    for (const entry of rows) {
        if (entry.kind === "assistant") {
            answer(entry, false);
            continue;
        }

        close();
        anchor = entry.id;
        groups = 0;
        replies = 0;
        items.push({ type: "row", key: entry.id, entry });
    }

    if (partial) {
        answer(partial, true);
    }

    items.state = {
        anchor,
        groups,
        replies,
        open: group?.key ?? open,
        // The steps of a group still open here, for its line where the rows shown begin in it.
        before: group?.steps ?? from?.before ?? [],
    };

    return items;
}

/** How the app's summary request starts (`SUMMARY_PREFIX`, src/server/self-compact.ts). */
export const SELF_COMPACT_REQUEST = "[via compact-self] ";
/** How a self-compaction's entry starts its own part (`SUMMARY_POINTER`, src/server/self-compact.ts). */
export const SELF_COMPACT_POINTER = "Your summary of the conversation before this point is your answer to the compact-self request";

const textOf = (entry) =>
    entry.blocks
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n")
        .trim();

/**
 * Self-compactions as the transcript shows them (PP-477): quietly. The app's summary request (a message nobody typed
 * that starts with `SELF_COMPACT_REQUEST`) and Pi's answers to it leave the transcript; the model still has them.
 * - Compacted: the compaction entry that came after the request (one whose text holds `SELF_COMPACT_POINTER`) carries
 *   Pi's summary (`selfSummary`), which its "Compacted" line opens with the app's own sections.
 * - Not compacted yet: one quiet row in the request's place (`kind: "selfCompact"`), "compacting" while the app still
 *   compacts (`compacting`: the server's `selfCompacting`) and this is the newest request, "stopped" after, with
 *   `noSummary` when the summary turn gave none.
 *
 * `rows` may hold the history before the context and the context (whose kept rows repeat some of it): read by id, as
 * the log has them. `authors`: who typed each message (`view.authors`). Returns what `quietRows` applies to any part of
 * them, and `streaming`: the summary is the answer being written now, which shows as the quiet row alone.
 */
export function selfCompactionsOf(rows, { authors = {}, compacting = false } = {}) {
    const ordered = [...new Map(rows.map((row) => [row.id, row])).values()].sort((a, b) => a.id - b.id);
    const requests = [];
    const compactions = [];
    let current = null;

    for (const row of ordered) {
        if (row.kind === "assistant") {
            current?.answers.push(row);
            continue;
        }

        current = null;

        if (row.kind === "user" && authors[row.id] === undefined && row.text.startsWith(SELF_COMPACT_REQUEST)) {
            current = { row, answers: [], compaction: null, last: false };
            requests.push(current);
        } else if (row.kind === "compaction" && row.summary.includes(SELF_COMPACT_POINTER)) {
            // The request it compacted with is the newest before it.
            const request = requests.findLast((each) => each.row.id < row.id);

            if (request !== undefined && request.compaction === null) {
                request.compaction = row;
                compactions.push(request);
            }
        }
    }

    if (current !== null) {
        current.last = true;
    }

    const hidden = new Set();
    const replaced = new Map();
    let streaming = false;

    for (const [index, request] of requests.entries()) {
        const answer = request.answers.at(-1);
        const summary = answer === undefined ? "" : textOf(answer);

        for (const each of request.answers) {
            hidden.add(each.id);
        }

        if (request.compaction !== null) {
            hidden.add(request.row.id);
            replaced.set(request.compaction.id, { ...request.compaction, selfSummary: summary });
            continue;
        }

        const state = compacting && index === requests.length - 1 ? "compacting" : "stopped";

        streaming ||= state === "compacting" && request.last;
        replaced.set(request.row.id, {
            kind: "selfCompact",
            id: request.row.id,
            at: request.row.at,
            state,
            summary,
            noSummary: state === "stopped" && (summary === "" || answer.stopReason !== "stop"),
        });
    }

    return { hidden, replaced, streaming };
}

/** `rows` as the transcript shows them, with the self-compactions `selfCompactionsOf` read folded in. */
export const quietRows = (rows, folds) =>
    folds.hidden.size === 0 && folds.replaced.size === 0
        ? rows
        : rows.flatMap((row) => (folds.hidden.has(row.id) ? [] : [folds.replaced.get(row.id) ?? row]));

/**
 * The app's own part of a self-compaction's entry (src/server/self-compact.ts, `appSections`): what it read from its
 * state, without the line that tells Pi where its summary is, and without Pi Durable's wrapping.
 */
export function selfSections(summary) {
    const own = summary.slice(summary.indexOf(SELF_COMPACT_POINTER));

    return own
        .slice(own.indexOf("\n") + 1)
        .replace(/\n<\/summary>\s*$/, "")
        .trim();
}

/**
 * Where the rows shown from `start` take their names from (`itemsOf`): the rows before them, back to the last one that
 * is not Pi's. Null when they start at the top.
 */
export function rowsBefore(rows, start, talk = false) {
    if (start === 0) {
        return null;
    }

    let begin = start;

    while (begin > 0 && rows[begin - 1].kind === "assistant") {
        begin--;
    }

    return itemsOf(rows.slice(Math.max(0, begin - 1), start), null, { talk }).state;
}

/**
 * Whether an answer has anything to show after its last words: a failure, a stop, or (`talk`, where people react to
 * and discuss Pi's answers) a final answer's actions.
 */
const hasEnd = (entry, talk) =>
    entry.stopReason === "error" ||
    entry.stopReason === "aborted" ||
    (talk && entry.stopReason !== "toolUse" && entry.blocks.some(says));
