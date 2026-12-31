// Running now: everything Pi is doing, across sessions, and a timeline of every scheduled message (PP-355, after
// pi-pocket 0.28's Running now board, #232). Elapsed times and countdowns tick each second between the server's answers,
// each on its own (`Elapsed`, the timeline): a session's row draws again only as what it shows changes, not at each
// second nor at each answer, which keeps what did not change (PP-727, `test/work-ui.test.ts` counts it).
import { useEffect, useMemo, useState } from "preact/hooks";
import { folderColor } from "../avatar.js";
import { api, attempt, canSteer, closeSheet, keptEach, navigate, onJob, serverClockOffset, store } from "../store.js";
import { formatWhen, html, Icon, Loader, memo, Sheet, Spinner, StateTag } from "../ui.js";
import { t, tn } from "../i18n.js";
import { everySecond } from "../tick.js";
import { extensionRunningActions } from "../extension-ui.js";
import { countWork } from "../work.js";

/** How often the Running now sheet asks again while it is open. */
const RUNNING_EVERY_MS = 2000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The timeline's spans: the next day, by the hour, or the next 8 days, by the day (the server sends 8 days of times). */
const SPANS = { day: DAY, week: 8 * DAY };

/** The server's clock now: what its times are on. */
const serverNow = () => Date.now() + serverClockOffset();

/** A span of time in a few characters: "45s", "3m 40s", "2h 14m", "3d 4h". */
export function span(ms) {
    const seconds = Math.max(0, Math.round(ms / 1000));

    if (seconds < 60) {
        return `${seconds}s`;
    }

    if (seconds < 3600) {
        return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
    }

    if (seconds < 86_400) {
        return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
    }

    return `${Math.floor(seconds / 86_400)}d ${Math.floor((seconds % 86_400) / 3600)}h`;
}

/** Money as the board shows it: "$0.42". */
const dollars = (amount) => `$${amount.toFixed(amount >= 100 ? 0 : 2)}`;

/** Each second while the sheet is open: what elapsed times and countdowns read, so they move between answers. */
function useNow() {
    const [now, setNow] = useState(serverNow);

    useEffect(() => everySecond(() => setNow(serverNow())), []);

    return now;
}

/** How long something has been at work, ticking each second by itself, so the row around it does not draw again. */
function Elapsed({ since, className, title }) {
    const now = useNow();

    return html`<span class=${className} data-part="running-elapsed" title=${title}>${span(now - since)}</span>`;
}

/**
 * The server's next board, keeping what did not change of the one shown: a session the same as before keeps its object,
 * so its row does not draw again (`keptEach`), and a board where nothing changed is the one shown.
 */
function keptBoard(had, next) {
    const sessions = keptEach(had?.sessions, next.sessions);
    const schedules = keptEach(had?.schedules, next.schedules);
    const jobs = keptEach(had?.jobs, next.jobs ?? []);

    return had !== null && sessions === had.sessions && schedules === had.schedules && jobs === had.jobs ? had : { ...next, sessions, schedules, jobs };
}

/** The phases Running now shows a job in: at work, or cut off by a restart (PP-733). */
const SHOWN_PHASES = new Set(["running", "interrupted"]);

/**
 * The jobs to show: the board's, each replaced by the view its `job` events brought when that one is newer (a later
 * `at`), and those events' jobs the board has not had yet; one that ended goes. Each job keeps its object until it
 * changes, so its row alone draws again. Newest first.
 */
function jobsShown(board, live) {
    const byId = new Map();

    for (const job of board) {
        byId.set(job.id, job);
    }

    for (const job of live.values()) {
        const had = byId.get(job.id);

        if (had === undefined || job.at >= had.at) {
            byId.set(job.id, job);
        }
    }

    return [...byId.values()].filter((job) => SHOWN_PHASES.has(job.phase)).sort((a, b) => b.startedAt - a.startedAt || (b.id < a.id ? -1 : 1));
}

/** Each kind of job in words, with its icon; another kind shows its name. */
const JOB_KINDS = {
    "machine-tools.install": { icon: "download", label: () => t("Machine tools") },
    "machine-tools.remove": { icon: "trash", label: () => t("Machine tools") },
    "background.stop": { icon: "stop", label: () => t("Stop") },
    "sites.learn": { icon: "globe", label: () => t("Site tool") },
    "video.make": { icon: "image", label: () => t("Video") },
    "ci.watch": { icon: "eye", label: () => t("CI watch") },
};

/** How many of a job's last lines show before it is tapped. */
const TAIL_LINES = 4;

/** A job's output, without the newline that ends its last line. */
const linesOf = (tail) => (tail === "" ? [] : tail.replace(/\n$/, "").split("\n"));

/**
 * A background job (PP-733): what it does, its kind, how long it has run (or when a restart cut it off), its status, and
 * its last lines, all of them when tapped. Memoized: it draws again only as its job changes.
 */
function RunningJob({ job }) {
    countWork("running.job");
    const [open, setOpen] = useState(false);
    const kind = JOB_KINDS[job.kind];
    const lines = linesOf(job.tail);
    const cut = job.phase === "interrupted";
    const shown = open ? lines : lines.slice(-TAIL_LINES);
    const session = job.conversation === undefined ? undefined : store.state.sessions.find((each) => each.id === job.conversation);

    return html`<div class=${`rb-job ${cut ? "cut" : ""}`} data-part="running-job" data-job=${job.id} data-phase=${job.phase}>
        <div class="running-task">
            ${cut ? html`<${Icon} name="alert" size=${16} />` : html`<${Spinner} />`}
            <span class="grow rb-job-label" title=${job.label}>${job.label}</span>
            <span class="rb-job-kind small" data-part="running-job-kind">${kind === undefined ? job.kind : html`<${Icon} name=${kind.icon} size=${14} />${kind.label()}`}</span>
            ${
                cut
                    ? html`<span class="muted small" data-part="running-job-ended" title=${t("When a restart cut it off")}>${formatWhen((job.endedAt ?? job.at) - serverClockOffset())}</span>`
                    : html`<${Elapsed} className="muted small rb-since" since=${job.startedAt} title=${t("How long it has been running")} />`
            }
        </div>
        <div class="rb-job-more">
            ${
                cut &&
                html`<div class="rb-job-cut small" data-part="running-job-cut">
                    <${StateTag} tone="warn" label=${t("Cut off by a restart")} title=${job.error} />
                    <span class="muted">${tn(Math.max(1, Math.round(((job.endedAt ?? job.at) - job.startedAt) / 60_000)), "after {n} minute", "after {n} minutes")}</span>
                </div>`
            }
            ${job.status && html`<div class="muted small rb-job-status" data-part="running-job-status">${job.status}</div>`}
            ${
                session !== undefined &&
                html`<button class="link small rb-job-session" onClick=${() => go(session.id)}>${t("For {title}", { title: session.title })}</button>`
            }
            ${
                lines.length > 0 &&
                html`<button
                    class="rb-job-tail mono small"
                    data-part="running-job-tail"
                    aria-expanded=${open}
                    aria-label=${open ? t("Show its last lines only") : t("Show all its output")}
                    onClick=${() => setOpen(!open)}
                >
                    ${(open ? job.droppedLines > 0 : lines.length > TAIL_LINES || job.droppedLines > 0) &&
                    html`<span class="muted">${tn(open ? job.droppedLines : lines.length - TAIL_LINES + job.droppedLines, "{n} line before", "{n} lines before")}</span>`}
                    <span class="rb-job-lines">${shown.join("\n")}</span>
                </button>`
            }
        </div>
    </div>`;
}

const RunningJobRow = memo(RunningJob);

const go = (id) => {
    closeSheet();
    navigate(id);
};

const stopCommand = (task) => {
    const path = task.kind === "pocket.shell" ? "shell" : "extension-commands";

    return attempt(() => api(`c/${task.conversationId}/${path}/${task.id}/stop`, {}));
};

/** No drop-in buttons on a row: the same array each time, so a memoized row does not draw again for it. */
const NO_ACTIONS = Object.freeze([]);

/** The ticks of the timeline: every 6 hours over a day, every day over 8, at this device's clock. */
function ticksOf(now, range) {
    const step = range === SPANS.day ? 6 * HOUR : DAY;
    const first = new Date(now - serverClockOffset());

    if (range === SPANS.day) {
        first.setMinutes(0, 0, 0);
        first.setHours(Math.ceil((first.getHours() + 1) / 6) * 6);
    } else {
        first.setHours(24, 0, 0, 0);
    }

    const ticks = [];

    for (let at = first.getTime() + serverClockOffset(); at < now + range; at += step) {
        const local = new Date(at - serverClockOffset());

        // Not on top of "now", nor past the end.
        if ((at - now) / range < 0.12 || (at - now) / range > 0.94) {
            continue;
        }

        ticks.push({
            at,
            label: range === SPANS.day ? local.toLocaleTimeString([], { hour: "numeric" }) : local.toLocaleDateString([], { weekday: "short" }),
        });
    }

    return ticks;
}

/**
 * The scheduled messages on a timeline from now on: a lane for each session, a mark at each time one goes out (a held
 * one in the warning colour), and the list under it with what each sends, when, and Cancel.
 */
function Scheduled({ schedules, steer }) {
    const now = useNow();
    const [range, setRange] = useState(SPANS.day);
    const lanes = new Map();

    for (const schedule of schedules) {
        const lane = lanes.get(schedule.session) ?? { session: schedule.session, title: schedule.sessionTitle, cwd: schedule.sessionCwd, marks: [] };

        for (const at of schedule.upcoming) {
            if (at - now <= range) {
                lane.marks.push({ at, schedule });
            }
        }

        lanes.set(schedule.session, lane);
    }

    const place = (at) => `${Math.min(100, Math.max(0, ((at - now) / range) * 100))}%`;
    const usersById = new Map(store.state.users.map((user) => [user.id, user.name]));
    const setBy = (schedule) => (schedule.by === undefined ? t("set by Pi") : schedule.by === store.state.me?.id ? t("set by you") : t("set by {name}", { name: usersById.get(schedule.by) ?? t("someone") }));

    return html`<section class="rb-scheduled" data-part="running-scheduled">
        <div class="rb-section-head">
            <span class="label">${t("Scheduled")}</span>
            <div class="segmented" role="group" aria-label=${t("Timeline span")}>
                ${[
                    [SPANS.day, t("24 hours")],
                    [SPANS.week, t("8 days")],
                ].map(([value, label]) => html`<button class=${range === value ? "on" : ""} aria-pressed=${range === value} onClick=${() => setRange(value)}>${label}</button>`)}
            </div>
        </div>
        <div class="rb-timeline" data-part="running-timeline">
            <div class="rb-axis" aria-hidden="true">
                <span class="rb-tick rb-now" style="left: 0%">${t("now")}</span>
                ${ticksOf(now, range).map((tick) => html`<span class="rb-tick" key=${tick.at} style=${`left: ${place(tick.at)}`}>${tick.label}</span>`)}
            </div>
            ${[...lanes.values()].map(
                (lane) => html`<div class="rb-lane" key=${lane.session} data-session=${lane.session}>
                    <button class="rb-lane-name" onClick=${() => go(lane.session)} title=${lane.title}>
                        <span class="folder-mark" style=${`--folder:${folderColor(lane.cwd)}`} aria-hidden="true"></span>
                        <span>${lane.title}</span>
                    </button>
                    <div class="rb-track">
                        ${lane.marks.map(
                            (mark) => html`<span
                                class=${`rb-mark ${mark.schedule.held ? "held" : ""}`}
                                key=${`${mark.schedule.id}:${mark.at}`}
                                data-part="running-mark"
                                style=${`left: ${place(mark.at)}`}
                                title=${`${formatWhen(mark.at - serverClockOffset())} · ${mark.schedule.text}`}
                            ></span>`,
                        )}
                    </div>
                </div>`,
            )}
        </div>
        <div class="sheet-list rb-schedules">
            ${schedules.map(
                (schedule) => html`<div class="schedule rb-schedule" key=${schedule.id} data-part="running-schedule" data-schedule=${schedule.id}>
                    <${Icon} name=${schedule.paused ? "pause" : "clock"} size=${16} />
                    <div class="grow">
                        <button class="link rb-schedule-text" onClick=${() => go(schedule.session)}>${schedule.text}</button>
                        <div class="muted small">
                            ${
                                // Paused (PP-574): no time until someone resumes it.
                                schedule.paused
                                    ? html`<span data-part="running-paused">${t("Paused")}</span>`
                                    : html`<span class="mono" data-part="running-countdown">${t("in {time}", { time: span(schedule.next - now) })}</span>
                                          · ${formatWhen(schedule.next - serverClockOffset())}`
                            }${schedule.repeat ? ` · ${schedule.repeat}` : ""} · ${schedule.sessionTitle} · ${setBy(schedule)}
                        </div>
                        ${
                            // Times skipped while its last message waited in the queue (PP-571).
                            schedule.skipped > 0 &&
                            html`<div class="muted small" data-part="running-skipped">
                                ${tn(schedule.skipped, "Skipped {n} time: its last message still waited.", "Skipped {n} times: its last message still waited.")}
                            </div>`
                        }
                        ${
                            // Times a spend limit held it back (PP-596).
                            schedule.spendSkipped > 0 &&
                            html`<div class="muted small" data-part="running-spend-skipped">
                                ${tn(schedule.spendSkipped, "Skipped {n} time for a spend limit.", "Skipped {n} times for a spend limit.")}
                            </div>`
                        }
                        ${
                            schedule.held &&
                            html`<div class="rb-held small">
                                <${StateTag} tone="warn" label=${t("Held")} />
                                ${
                                    schedule.heldSkips
                                        ? t("{why}. At its time it is skipped, unless that changes first.", { why: schedule.held })
                                        : t("{why}. At its time it is cancelled, unless that changes first.", { why: schedule.held })
                                }
                            </div>`
                        }
                    </div>
                    ${steer && html`<button class="button small ghost" onClick=${() => attempt(() => api(`c/${schedule.session}/schedules/${encodeURIComponent(schedule.id)}/cancel`, {}))}>${t("Cancel")}</button>`}
                </div>`,
            )}
        </div>
    </section>`;
}

/** The message a session works on, folded to a line until tapped. */
function Prompt({ prompt }) {
    const [open, setOpen] = useState(false);

    return html`<button class=${`rb-prompt ${open ? "open" : ""}`} aria-expanded=${open} onClick=${() => setOpen(!open)} data-part="running-prompt">
        <span class="muted small">${prompt.from ? t("{name} asked", { name: prompt.from }) : t("Working on")}</span>
        <span class="rb-prompt-text">${prompt.text}</span>
    </button>`;
}

/**
 * What a session's commands left running (PP-704): each process tree's command, how long it has run, the ports it listens
 * on and where, folded to that until tapped, when the end of its output shows; Stop, after a question for one on a machine.
 */
function LeftProcess({ process, sessionId, steer }) {
    const [open, setOpen] = useState(false);
    const [stopping, setStopping] = useState(false);
    const stop = () => {
        if (process.machine && !confirm(t("Stop {command} on {machine}?", { command: process.command, machine: process.machine }))) {
            return;
        }

        setStopping(true);
        void attempt(() => api(`c/${sessionId}/processes/stop`, { key: process.key, confirm: process.machine !== undefined })).finally(() => setStopping(false));
    };
    const where = [
        process.machine ?? t("this phone"),
        process.subagent,
        process.count > 1 ? tn(process.count, "{n} process", "{n} processes") : null,
    ].filter(Boolean);

    return html`<div class="rb-process" data-part="running-process" data-key=${process.key}>
        <div class="running-task">
            <${Icon} name="terminal" size=${16} />
            <button class="grow rb-process-command mono" aria-expanded=${open} title=${process.command} onClick=${() => setOpen(!open)}>${process.command}</button>
            ${process.ports.map((port) => html`<span class="rb-port small" key=${port} data-part="running-port">:${port}</span>`)}
            <${Elapsed} className="muted small rb-since" since=${process.since} title=${t("How long it has been running")} />
            ${steer && html`<button class="link small" disabled=${stopping} data-part="running-process-stop" onClick=${stop}>${stopping ? t("Stopping") : t("Stop")}</button>`}
        </div>
        ${
            open &&
            html`<div class="rb-process-more">
                ${process.command.length > 40 && html`<code class="rb-process-full mono small" data-part="running-command">${process.command}</code>`}
                <div class="rb-process-facts muted small">${[...where, `pid ${process.pid}`, process.file].filter(Boolean).map((fact) => html`<span key=${fact}>${fact}</span>`)}</div>
                ${process.tail ? html`<pre class="rb-process-tail mono small" data-part="running-tail">${process.tail}</pre>` : html`<div class="muted small">${t("Its output goes to no file.")}</div>`}
            </div>`
        }
    </div>`;
}

/**
 * One session on the board: what it works on, its tasks with how long each has been at work, what its commands left
 * running. Memoized (`memo`): it draws again only as its session (kept by `keptBoard` while the same) or the buttons change.
 */
function RunningSession({ session, steer, actions }) {
    countWork("running.row");

    return html`<div class="running" data-part="running-session" data-session=${session.id}>
                <div class="running-head">
                    <span class="folder-mark" style=${`--folder:${folderColor(session.cwd)}`} aria-hidden="true"></span>
                    <button class="link grow" onClick=${() => go(session.id)}>${session.title}</button>
                    ${session.approvals > 0 && html`<span class="warn small">${tn(session.approvals, "{n} waiting for approval", "{n} waiting for approval")}</span>`}
                    ${actions.map(
                        (action) => html`<button
                            key=${action.key}
                            class="icon-button"
                            data-part="running-ext-action"
                            title=${action.label}
                            aria-label=${`${action.label}: ${session.title}`}
                            onClick=${() => action.run(session.id)}
                        >
                            <${Icon} path=${action.iconPath} size=${16} />
                        </button>`,
                    )}
                    ${steer && session.busy && html`<button class="button small" onClick=${() => attempt(() => api(`c/${session.id}/abort`, {}))}>${t("Stop")}</button>`}
                </div>
                <div class="rb-facts muted small">
                    ${[session.model, session.spent > 0 ? dollars(session.spent) : null].filter(Boolean).join(" · ")}
                    ${session.approval && html`<span class="rb-approval mono" title=${session.approval.subject}>${session.approval.tool}: ${session.approval.subject}</span>`}
                </div>
                ${session.prompt && html`<${Prompt} prompt=${session.prompt} />`}
                ${session.tasks.map(
                    (task) => html`<div class="running-task" key=${task.id}>
                        ${task.status === "running" ? html`<${Spinner} />` : html`<span class="muted">·</span>`}
                        <span class="grow">
                            ${task.subagent && html`<span class="mono">${task.subagent}</span>: `}
                            ${task.label}
                        </span>
                        ${
                            task.since === undefined
                                ? html`<span class="muted small mono" data-part="running-elapsed" title=${t("How long it has been at work")}>${task.status}</span>`
                                : html`<${Elapsed} className="muted small mono" since=${task.since} title=${t("How long it has been at work")} />`
                        }
                        ${
                            steer &&
                            task.scheduleId &&
                            html`<button class="link small" onClick=${() => attempt(() => api(`c/${task.conversationId}/schedules/${encodeURIComponent(task.scheduleId)}/cancel`, {}))}>${t("Cancel")}</button>`
                        }
                        ${
                            steer &&
                            task.subagent &&
                            task.kind === "pi.generation" &&
                            html`<button class="link small" onClick=${() => attempt(() => api(`c/${task.conversationId}/abort`, {}))}>${t("Stop")}</button>`
                        }
                        ${
                            steer &&
                            ["pocket.shell", "pocket.extension-command"].includes(task.kind) &&
                            html`<button class="link small" onClick=${() => stopCommand(task)}>${t("Stop")}</button>`
                        }
                    </div>`,
                )}
                ${
                    session.processes?.length > 0 &&
                    html`<div class="rb-left" data-part="running-left">
                        <span class="muted small">${t("Left running")}</span>
                        ${session.processes.map((process) => html`<${LeftProcess} key=${process.key} process=${process} sessionId=${session.id} steer=${steer} />`)}
                    </div>`
                }
            </div>`;
}

const RunningRow = memo(RunningSession);

/** Everything at work in the sessions you can see: open one, stop a run, or cancel a scheduled message. */
export function RunningSheet() {
    countWork("running.draw");
    const [board, setBoard] = useState(null);
    const [failed, setFailed] = useState(null);
    // Jobs as their `job` events brought them (PP-733), by id: between the board's answers, a job's change is its row's.
    const [live, setLive] = useState(() => new Map());

    useEffect(
        () =>
            onJob((job) => {
                countWork("running.job-event");
                setLive((had) => new Map(had).set(job.id, job));
            }),
        [],
    );

    useEffect(() => {
        let open = true;
        const load = () =>
            api("running/board").then(
                (next) => {
                    if (open) {
                        countWork("running.load");
                        setBoard((had) => keptBoard(had, next));
                        setFailed(null);
                    }
                },
                (error) => open && setFailed(error.message),
            );

        load();
        const timer = setInterval(load, RUNNING_EVERY_MS);

        return () => {
            open = false;
            clearInterval(timer);
        };
    }, []);
    const steer = canSteer();
    // Drop-ins' actions on each session (`pocket.sessionMenu` with `running: true`, PP-706): the Grid's See on the grid.
    // Made again only as what drop-ins add changes; none, the same empty list.
    const extensionsRev = store.state.extensionsRev;
    const actions = useMemo(() => {
        const made = extensionRunningActions();

        return made.length === 0 ? NO_ACTIONS : made;
    }, [extensionsRev]);
    const sessions = board?.sessions ?? [];
    const schedules = board?.schedules ?? [];
    const boardJobs = board?.jobs;
    const jobs = useMemo(() => jobsShown(boardJobs ?? [], live), [boardJobs, live]);
    const cut = jobs.filter((job) => job.phase === "interrupted").length;
    const left = sessions.reduce((sum, session) => sum + (session.processes?.length ?? 0), 0);
    // A session on the board only for what its commands left running is not at work.
    const atWork = sessions.filter((session) => session.busy || session.approvals > 0 || session.tasks.length > 0).length;

    return html`<${Sheet} title=${t("Running now")} onClose=${closeSheet} wide=${true}>
        ${board === null && failed === null && html`<${Loader} label=${t("Looking")} />`}
        ${failed !== null && html`<p class="warn">${failed}</p>`}
        ${
            board !== null &&
            html`<p class="muted small rb-counts" data-part="running-counts">
                ${tn(atWork, "{n} session at work", "{n} sessions at work")} · ${tn(schedules.length, "{n} scheduled message", "{n} scheduled messages")}${
                    left > 0 ? html` · <span data-part="running-left-count">${tn(left, "{n} left running", "{n} left running")}</span>` : ""
                }${jobs.length - cut > 0 ? html` · <span data-part="running-job-count">${tn(jobs.length - cut, "{n} job", "{n} jobs")}</span>` : ""}${
                    cut > 0 ? html` · <span class="warn" data-part="running-cut-count">${tn(cut, "{n} cut off", "{n} cut off")}</span>` : ""
                }
            </p>`
        }
        ${board !== null && sessions.length === 0 && jobs.length === 0 && html`<p class="muted">${t("Nothing is running.")}</p>`}
        ${sessions.map((session) => html`<${RunningRow} key=${session.id} session=${session} steer=${steer} actions=${actions} />`)}
        ${
            jobs.length > 0 &&
            html`<section class="rb-jobs" data-part="running-jobs">
                <div class="rb-section-head"><span class="label">${t("Background jobs")}</span></div>
                <div class="running rb-job-list">${jobs.map((job) => html`<${RunningJobRow} key=${job.id} job=${job} />`)}</div>
            </section>`
        }
        ${schedules.length > 0 && html`<${Scheduled} schedules=${schedules} steer=${steer} />`}
    <//>`;
}
