// What goes on in a sector, told from what its sessions do now (PP-724), ported from Kurowire ef20b2c (MIT, (c) 2026
// Aleksandr Pasevin; third_party/kurowire): `rail/story.ts` (what the person is needed for first, then who works on what,
// whom they wait on, what is ready, else what was said last) and `rail/sector-words.tsx` `useTold` (merged, once nothing
// goes on). Kurowire's agents report their own state (`report_status`); here a session's board task says it: Blocked, in
// Review ("Ready to review", which stands until somebody there is at work again), and how far it is from its checklist.
// Pure: the page gives it its sessions as they stand, and the tests theirs.

/** How a sector does, in one mark: what needs the person first, then what works (Kurowire's `Mark`); `""` it rests. */
export const MARKS = ["failed", "needs", "working", "waiting", "answered", "merged", ""];

/** A card's mood (`model.js` `moodOf`) as Kurowire's tone of a doer. */
const TONE = { calls: "needs", hurt: "failed", works: "working", waits: "waiting", glad: "answered", awake: "rests", asleep: "rests" };

/** How many lines a sector has for what goes on there (Kurowire's `LINES`). */
const LINES = 2;

/**
 * A line of what goes on: `kind` for its colour (asks the person, ready, goes on, only stands there), `sign` before it
 * (a ring while somebody works, a tick once merged), `lead` in the colour of its kind, then `text`; `title` all of it;
 * `since` when it was (0: not said).
 */
export const line = (kind, text, more = {}) => ({ kind, sign: "", lead: "", text, since: 0, title: text, ...more });

/**
 * The story of a sector (Kurowire's `storyOf` and `useTold`): `doers` its sessions as they stand, each `{ id, name, mood,
 * task?: { ref, title, state, blocked?, done, of }, plan?: { steps, done }, doing?, waitsOn?, last?, at }` (`plan` the
 * one it reported, while it is on that work, PP-742; `doing` what it is at, its step;
 * `waitsOn` whom it waits on, in words; `last` the end of its last answer; `at` when it last did something), `merged`
 * its branch's merge (`{ base, at }`) when git says its work is in the project's branch. Answers `{ mark, lines, steps }`:
 * `steps` `{ done, of, percent, title }` from its sessions' plans, else their open tasks' checklists, only what was
 * counted, else null.
 */
export function storyOf(doers, { merged = null, t = (words, vars) => fill(words, vars), tn = (n, one, other, vars) => fill(n === 1 ? one : other, { n, ...vars }) } = {}) {
    const all = (...tones) => doers.filter((doer) => tones.includes(TONE[doer.mood]));
    const [working, waiting, fresh] = [all("working"), all("waiting"), all("answered")];
    const blocked = doers.filter((doer) => doer.task?.state === "blocked");
    // What is ready stands until somebody there is at work again (Kurowire's `isTrue`): new work takes its place.
    const ready = working.length > 0 ? [] : doers.filter((doer) => doer.task?.state === "review");
    const asks = [...needLines(all("needs", "failed"), t, tn), ...blocked.map((doer) => line("asks", taskWords(doer), { lead: t("Blocked"), title: `${doer.name}: ${doer.task.blocked ?? doer.task.title}` }))];
    const readyLines = ready.length === 0 ? [] : [line("ready", ready.length === 1 ? taskWords(ready[0]) : ready.map((doer) => doer.task.ref).join(", "), { lead: t("Ready to review"), title: ready.map((doer) => `${doer.name}: ${doer.task.ref} ${doer.task.title}`).join("\n") })];
    const goes = [...workLines(working, t, tn), ...(working.length > 0 ? [] : waitLines(waiting, t, tn))];
    const marks = [
        ["failed", all("failed").length > 0],
        ["needs", asks.length > 0],
        ["working", working.length > 0],
        ["waiting", waiting.length > 0],
        ["answered", fresh.length + ready.length > 0],
    ];
    const lines = [...asks, ...readyLines, ...goes].slice(0, LINES);
    const mark = marks.find(([, is]) => is)?.[0] ?? "";
    const story = { mark, lines: lines.length > 0 ? lines : [restLine(doers, fresh, t, tn)], steps: stepsOf(doers, t) };

    // Merged, once nothing goes on and nobody is asked for: that is all there is to say (Kurowire's `isOver`).
    if (merged !== null && (mark === "" || (mark === "answered" && readyLines.length === 0))) {
        return { mark: "merged", steps: null, lines: [line("rests", t("Merged into {base}", { base: merged.base }), { sign: "merged", since: merged.at ?? 0, title: t("Everything committed here is in {base}", { base: merged.base }) })] };
    }

    return story;
}

/** `{name}` in words filled in, as the app's `t` does: the tests' words. */
const fill = (words, vars = {}) => words.replace(/\{(\w+)\}/g, (all, key) => (vars[key] === undefined ? all : String(vars[key])));

/** A task by its ref and title. */
const taskWords = (doer) => `${doer.task.ref} ${doer.task.title}`;

function needLines(needs, t, tn) {
    const [one] = needs;

    if (one === undefined) {
        return [];
    }

    const title = needs.map((doer) => `${doer.name}: ${doer.mood === "hurt" ? t("failed") : t("needs you")}`).join("\n");

    return [line("asks", needs.length > 1 ? tn(needs.length, "{n} needs you", "{n} need you") : one.mood === "hurt" ? t("{name} failed", { name: one.name }) : t("{name} needs you", { name: one.name }), { title })];
}

/** Who works, and on what: its task, else the step it said, else that it is at work. */
function workLines(working, t, tn) {
    const [one] = working;

    if (one === undefined) {
        return [];
    }

    const on = (doer) => (doer.task !== undefined && doer.task.state !== "done" ? `${doer.task.ref} ${doer.task.title}` : (doer.doing ?? ""));

    if (working.length === 1) {
        return [line("goes", on(one) === "" ? t("{name} at work", { name: one.name }) : `${one.name} \u00b7 ${on(one)}`, { sign: "working" })];
    }

    const what = working.map((doer) => (doer.task !== undefined && doer.task.state !== "done" ? doer.task.ref : doer.name)).join(", ");

    return [line("goes", `${tn(working.length, "{n} at work", "{n} at work")} \u00b7 ${what}`, { sign: "working", title: working.map((doer) => (on(doer) === "" ? doer.name : `${doer.name}: ${on(doer)}`)).join("\n") })];
}

/** Whom one waits on, as its card says it. */
function waitLines(waiting, t, tn) {
    const [one] = waiting;

    if (one === undefined) {
        return [];
    }

    const words = (doer) => doer.waitsOn ?? t("Waiting for another agent");

    return [line("rests", waiting.length > 1 ? tn(waiting.length, "{n} waiting for others", "{n} waiting for others") : `${one.name}: ${words(one)}`, { title: waiting.map((doer) => `${doer.name}: ${words(doer)}`).join("\n") })];
}

/** What stands there while nothing goes on: a new answer, what was said last, or that nobody is at work. */
function restLine(doers, fresh, t, tn) {
    const [one] = fresh;

    if (one !== undefined) {
        return line("ready", "", { lead: fresh.length > 1 ? tn(fresh.length, "{n} new answer", "{n} new answers") : t("New answer from {name}", { name: one.name }), title: fresh.map((doer) => doer.name).join(", ") });
    }

    const last = doers.filter((doer) => (doer.last ?? "") !== "").toSorted((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];

    if (last !== undefined) {
        return line("rests", t("Last: {text}", { text: last.last }), { title: `${last.name}: ${last.last}` });
    }

    return line("rests", doers.length === 0 ? t("No sessions") : t("Nobody at work"));
}

/**
 * How far it is, from what was counted (the owner's rule, Kurowire's `stepsOf`): first the plans its sessions reported
 * (PP-742: `doer.plan`, for as long as one is on that work), then the checklists of the tasks still open of those with
 * none; none with neither, and once their tasks are done.
 */
function stepsOf(doers, t) {
    const planned = doers.filter((doer) => doer.plan !== undefined && doer.plan.steps.length > 0);
    const counted = new Set(planned.map((doer) => doer.task?.ref).filter((ref) => ref !== undefined));
    const tasks = [...new Map(doers.flatMap((doer) => (doer.plan === undefined && doer.task !== undefined && doer.task.state !== "done" && doer.task.of > 0 && !counted.has(doer.task.ref) ? [[doer.task.ref, doer.task]] : []))).values()];
    const parts = [
        ...planned.map((doer) => ({ done: Math.min(doer.plan.done, doer.plan.steps.length), of: doer.plan.steps.length, title: `${doer.name}: ${t("{done} of {of} done", { done: Math.min(doer.plan.done, doer.plan.steps.length), of: doer.plan.steps.length })}` })),
        ...tasks.map((task) => ({ done: Math.min(task.done, task.of), of: task.of, title: `${task.ref}: ${t("{done} of {of} ticked", { done: task.done, of: task.of })}` })),
    ];
    const [done, of] = parts.reduce(([d, o], part) => [d + part.done, o + part.of], [0, 0]);

    return of === 0 ? null : { done, of, percent: Math.round((done / of) * 100), title: parts.map((part) => part.title).join("\n") };
}

/**
 * How its branch stands, in signs (Kurowire's `rail/git-signs.tsx` `factsOf`): `ahead` commits to merge (bad when they
 * would conflict), `behind` the project's it has not, `dirty` files not committed; none once merged or with nothing to
 * merge. Each `{ of, shows, says, bad? }`.
 */
export function gitFacts(state, { t = (words, vars) => fill(words, vars), tn = (n, one, other, vars) => fill(n === 1 ? one : other, { n, ...vars }) } = {}) {
    if (state === undefined || state === null || state.error !== undefined || state.merged !== null || state.ahead + state.dirty === 0) {
        return [];
    }

    const clash = state.conflicts.length === 0 ? "" : t(". That would conflict in {files}", { files: state.conflicts.join(", ") });

    return [
        ...(state.ahead === 0 ? [] : [{ of: "ahead", shows: String(state.ahead), says: `${tn(state.ahead, "{n} commit to merge into {base}", "{n} commits to merge into {base}", { base: state.base })}${clash}`, bad: state.conflicts.length > 0 }]),
        ...(state.behind === 0 ? [] : [{ of: "behind", shows: String(state.behind), says: tn(state.behind, "{base} has {n} commit that isn't here", "{base} has {n} commits that aren't here", { base: state.base }) }]),
        ...(state.dirty === 0 ? [] : [{ of: "dirty", shows: String(state.dirty), says: tn(state.dirty, "{n} changed file not committed yet", "{n} changed files not committed yet") }]),
    ];
}

/** Whether a merge may go as the state stands (Kurowire's `isReady`): commits to merge, nothing uncommitted, no conflict. */
export const mergeReady = (state) => state !== undefined && state !== null && state.error === undefined && state.ahead > 0 && state.dirty === 0 && state.project.length === 0 && state.conflicts.length === 0;
