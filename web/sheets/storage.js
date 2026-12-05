// Menu › Storage (PP-573, src/server/storage-cleanup.ts): how much room the database takes and what a cleanup frees,
// archived sessions to remove for good (src/server/session-remove.ts), the cleanup scheduled for the next start, its
// last result, going back to the copy it kept, and removing a copy before its 14 days (PP-592). Pi does the same with
// session_remove and app_action storage.*, after the owner's card.
import { useEffect, useState } from "preact/hooks";
import { t, tn } from "../i18n.js";
import { api, attempt, closeSheet, notify, openSheet, store } from "../store.js";
import { formatBytes as smallBytes, html, Loader, Sheet, StateTag, Switch, timeAgo } from "../ui.js";
import { StorageUseList } from "./storage-use.js";

/** Sizes as the app writes them, and gigabytes past one: the database is several. */
const formatBytes = (bytes = 0) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : smallBytes(bytes));

/** Why a session stays (src/server/session-remove.ts `StayReason`), in the person's language. */
function stayWords(each) {
    const titles = (each.forkTitles ?? []).map((title) => `“${title}”`).join(", ");
    const words = {
        archive: () => t("Archive it first."),
        "wiki-capture": () => t("It is the Wiki capture session: the wiki's captures run there."),
        busy: () => t("Pi is working in it. Stop it first."),
        fork: () => tn((each.forkTitles ?? []).length, "{titles} was forked from it and reads its history. Remove that session first, or with it.", "{titles} were forked from it and read its history. Remove those sessions first, or with it.", { titles }),
        "worktree-busy": () => t("Pi is working in its worktree. Stop it first."),
        "worktree-shared": () => t("Another session works in its worktree. Move that one to another folder first."),
        "worktree-changes": () => t("Its worktree has uncommitted changes. Commit or discard them first."),
        "worktree-env": () => t("Its worktree has an env file that git ignores. Move or delete it first."),
    }[each.stays];

    return words ? words() : (each.blocked ?? each.why);
}

/** The words for a cleanup's step, as the record names it. */
const STEPS = () => ({ copy: t("the copy"), purge: t("the purge"), slim: t("slimming old images"), media: t("moving pictures to files"), compact: t("compacting"), check: t("the check") });

function LastCleanup({ last }) {
    const tone = last.state === "done" ? "ok" : last.state === "skipped" ? "warn" : last.state === "running" ? "warn" : "err";
    const words = { done: t("Done"), skipped: t("Not done"), failed: t("Failed"), stopped: t("Stopped"), running: t("Running") }[last.state];

    return html`<div class="provider" data-part="storage-last">
        <div>
            <div>${t("Last cleanup")} <${StateTag} tone=${tone} label=${words} /></div>
            <div class="muted small">${timeAgo(last.endedAt ?? last.startedAt)} · ${formatBytes(last.beforeBytes)} → ${formatBytes(last.afterBytes ?? last.beforeBytes)}</div>
            ${last.purge && html`<div class="muted small">${tn(last.purge.purgedKeys.length, "{n} removed session purged", "{n} removed sessions purged")}${last.purge.keptKeys.length > 0 ? ` · ${tn(last.purge.keptKeys.length, "{n} kept: a session that stays needs it", "{n} kept: sessions that stay need them")}` : ""}</div>`}
            ${last.slim && html`<div class="muted small">${tn(last.slim.images, "{n} old image slimmed ({size})", "{n} old images slimmed ({size})", { size: formatBytes(last.slim.bytes) })}</div>`}
            ${last.media && html`<div class="muted small">${tn(last.media.images, "{n} picture moved to files ({size} out of the database)", "{n} pictures moved to files ({size} out of the database)", { size: formatBytes(last.media.base64Bytes) })}</div>`}
            ${last.media?.stopped && html`<div class="warn small">${last.media.stopped}</div>`}
            ${last.step && last.state !== "done" && html`<div class="muted small">${t("It got as far as {step}.", { step: STEPS()[last.step] ?? last.step })}</div>`}
            ${last.error && html`<div class="warn small">${last.error}</div>`}
        </div>
    </div>`;
}

/** Menu › Storage: the database, what a cleanup frees, removing archived sessions, the cleanup at the next start. */
export function StorageSheet() {
    const [status, setStatus] = useState(null);
    const [archived, setArchived] = useState(null);
    const [slim, setSlim] = useState(true);
    const [busy, setBusy] = useState(false);
    // Read the phone's room again (the list at the top) after a copy is removed.
    const [used, setUsed] = useState(0);
    const load = () => attempt(async () => setStatus(await api("storage")));

    useEffect(() => {
        load();
        attempt(async () => setArchived(await api("storage/sessions")));
    }, []);

    // While the estimate runs (a minute or more with a large database), its result is looked for every few seconds.
    useEffect(() => {
        if (status?.estimate?.running !== true) {
            return undefined;
        }

        const timer = setTimeout(load, 3000);

        return () => clearTimeout(timer);
    }, [status]);

    const run = (work) =>
        attempt(async () => {
            setBusy(true);

            try {
                setStatus(await work());
            } finally {
                setBusy(false);
            }
        });
    const schedule = () => run(() => api("storage/cleanup", { slim }));
    const cancel = () => run(() => api("storage/cleanup", undefined, { method: "DELETE" }));
    const estimate = () => run(() => api("storage/estimate", {}));
    const restart = () =>
        attempt(async () => {
            await api("restart", {});
            closeSheet();
            notify("info", t("Restarting: the cleanup runs before pi-phone opens, its steps on the starting screen."));
        });
    const restoreCopy = (on) => {
        if (on && !confirm(t("Go back to the copy from before the last cleanup?\n\nAt the next start the copy takes the database's place. Everything since that cleanup leaves the app; the database there now is set aside for 14 days."))) {
            return;
        }

        run(() => api("storage/restore-copy", { on }));
    };
    const removeCopy = (copy, question) => {
        if (!confirm(question)) {
            return;
        }

        run(async () => {
            const next = await api("storage/remove-copy", { copy });

            setUsed((n) => n + 1);
            notify("info", t("Removed the copy: {size} back on the phone.", { size: formatBytes(next.freed.bytes) }));

            return next;
        });
    };
    const removeCleanupCopy = () =>
        removeCopy(
            "pocket.sqlite.before-cleanup",
            t("Remove the copy from before the last cleanup now ({size})?\n\nYou can no longer go back to the database as it was before that cleanup. {size} comes back on the phone.", { size: formatBytes(status.copy.bytes) }),
        );
    const removeUpgradeCopy = (copy) =>
        removeCopy(
            copy.name,
            t("Remove the copy from before the Pi upgrade now ({size})?\n\nYou can no longer go back to the database as it was before that upgrade. {size} comes back on the phone.", { size: formatBytes(copy.bytes) }),
        );

    if (status === null) {
        return html`<${Sheet} title=${t("Storage")} onClose=${closeSheet}><${Loader} label=${t("Looking")} /><//>`;
    }

    const removable = (archived ?? []).filter((plan) => !plan.blocked);
    const archivedBytes = (archived ?? []).reduce((sum, plan) => sum + (plan.dbBytes ?? 0) + plan.uploadBytes, 0);
    const estimateDone = status.estimate && !status.estimate.running && !status.estimate.error;
    const cleaning = status.last?.state === "running";

    return html`<${Sheet} title=${t("Storage")} onClose=${closeSheet}>
        <${StorageUseList} refresh=${used} />
        <p class="muted small">${t("pi-phone keeps every session, with the images Pi looked at, in one database on this phone. Remove archived sessions you no longer need, then clean up: it runs at a start, before pi-phone opens.")}</p>
        <div class="label">${t("Database")}</div>
        <div class="sheet-list" data-part="storage-database">
            <div class="provider">
                <div>
                    <div>${formatBytes(status.databaseBytes)}</div>
                    <div class="muted small">${t("{free} free on the phone", { free: formatBytes(status.phoneFreeBytes) })}</div>
                    ${status.estimate?.running && html`<div class="muted small">${t("Measuring what a cleanup frees…")}</div>`}
                    ${status.estimate?.error && html`<div class="warn small">${status.estimate.error}</div>`}
                    ${
                        estimateDone &&
                        html`<div class="muted small">
                            ${tn(status.estimate.slim.images, "Old images: {n} in tools' results the model no longer reads, {size}", "Old images: {n} in tools' results the model no longer reads, {size}", { size: formatBytes(status.estimate.slim.bytes) })}
                        </div>`
                    }
                </div>
                <div class="provider-actions">
                    <button class="button small ghost" disabled=${busy || status.estimate?.running} onClick=${estimate}>${estimateDone ? t("Measure again") : t("Measure")}</button>
                </div>
            </div>
        </div>
        <div class="label">${t("Archived sessions")}</div>
        <div class="sheet-list" data-part="storage-archived">
            <div class="provider">
                <div>
                    ${archived === null ? html`<div class="muted small">${t("Looking")}</div>` : html`<div>${tn(archived.length, "{n} archived session", "{n} archived sessions")} · ${formatBytes(archivedBytes)}</div>`}
                    ${status.removed.waiting > 0 && html`<div class="muted small">${tn(status.removed.waiting, "{n} removed session waits for the next cleanup to leave the database", "{n} removed sessions wait for the next cleanup to leave the database")}</div>`}
                </div>
                <div class="provider-actions">
                    <button class="button small" disabled=${removable.length === 0} onClick=${() => openSheet({ type: "storage-remove" })}>${t("Remove for good…")}</button>
                </div>
            </div>
        </div>
        <div class="label">${t("Cleanup at the next start")}</div>
        <div class="sheet-list" data-part="storage-cleanup">
            ${
                status.scheduled
                    ? html`<div class="provider">
                          <div>
                              <div>${t("Scheduled")} <${StateTag} tone="warn" label=${t("next start")} /></div>
                              <div class="muted small">
                                  ${tn(status.scheduled.sessions, "{n} removed session purged", "{n} removed sessions purged")} · ${status.scheduled.slim ? t("old images slimmed") : t("images kept")} · ${t("compacted")}
                              </div>
                          </div>
                          <div class="provider-actions">
                              ${status.supervised && html`<button class="button small" disabled=${busy} onClick=${restart}>${t("Restart now")}</button>`}
                              <button class="button small quiet" disabled=${busy} onClick=${cancel}>${t("Cancel")}</button>
                          </div>
                      </div>`
                    : html`<div class="provider toggle">
                              <div>
                                  <div>${t("Slim old images")}</div>
                                  <div class="muted small">${t("An image in a tool's result from before the session's last compaction becomes a line naming the tool, the file and its size. The model no longer reads those; the images you sent stay, and so does every session a fork reads.")}</div>
                              </div>
                              <${Switch} on=${slim} label=${t("Slim old images")} onChange=${() => setSlim(!slim)} />
                          </div>
                          <div class="provider">
                              <div>
                                  <div class="muted small">${t("First a copy of the whole database, kept 14 days; then the removed sessions' rows, the old images, and a compaction. A few minutes with a large database: leave pi-phone open.")}</div>
                                  ${status.neededBytes !== undefined && html`<div class=${`small ${status.neededBytes > status.phoneFreeBytes ? "warn" : "muted"}`}>${t("It needs about {need} free; the phone has {free}.", { need: formatBytes(status.neededBytes), free: formatBytes(status.phoneFreeBytes) })}</div>`}
                              </div>
                              <div class="provider-actions">
                                  <button class="button small" disabled=${busy} onClick=${schedule}>${t("Schedule")}</button>
                              </div>
                          </div>`
            }
            ${status.last && html`<${LastCleanup} last=${status.last} />`}
        </div>
        ${
            status.copy &&
            html`<div class="label">${t("Copy from before the cleanup")}</div>
                <div class="sheet-list" data-part="storage-copy">
                    <div class="provider family">
                        <div>
                            <div>${formatBytes(status.copy.bytes)} ${status.copy.restoring && html`<${StateTag} tone="warn" label=${t("goes back in at the next start")} />`}</div>
                            <div class="muted small">${t("Made {when}; removed {date}.", { when: timeAgo(status.copy.at), date: new Date(status.copy.removedAt).toLocaleDateString() })}</div>
                        </div>
                        <div class="provider-actions">
                            ${
                                status.copy.restoring
                                    ? html`<button class="button small quiet" disabled=${busy} onClick=${() => restoreCopy(false)}>${t("Cancel")}</button>`
                                    : html`<button class="button small danger" disabled=${busy} onClick=${() => restoreCopy(true)}>${t("Go back to this copy…")}</button>`
                            }
                            <button class="button small danger" data-action="remove-copy" disabled=${busy || cleaning || status.copy.restoring} onClick=${removeCleanupCopy}>${t("Remove this copy now…")}</button>
                        </div>
                    </div>
                </div>`
        }
        ${
            status.upgradeCopies?.length > 0 &&
            html`<div class="label">${t("Copy from before a Pi upgrade")}</div>
                <div class="sheet-list" data-part="storage-upgrade-copy">
                    ${status.upgradeCopies.map(
                        (copy) => html`<div class="provider" key=${copy.name}>
                            <div>
                                <div>${formatBytes(copy.bytes)}</div>
                                <div class="muted small">${copy.name} · ${t("Made {when}; removed {date}.", { when: timeAgo(copy.at), date: new Date(copy.removedAt).toLocaleDateString() })}</div>
                            </div>
                            <div class="provider-actions">
                                <button class="button small danger" data-action="remove-copy" disabled=${busy || cleaning} onClick=${() => removeUpgradeCopy(copy)}>${t("Remove this copy now…")}</button>
                            </div>
                        </div>`,
                    )}
                </div>`
        }
    <//>`;
}

/** Choose archived sessions to remove for good: each with its size, or why it stays; then one confirm. */
export function RemoveSessionsSheet({ ids }) {
    const [plans, setPlans] = useState(null);
    const [chosen, setChosen] = useState(() => new Set(ids ?? []));
    const [outcomes, setOutcomes] = useState(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        attempt(async () => {
            const all = await api("storage/sessions");

            setPlans(all);

            if (!ids) {
                setChosen(new Set(all.filter((plan) => !plan.blocked).map((plan) => plan.id)));
            }
        });
    }, []);

    const toggle = (id, on) => {
        const next = new Set(chosen);

        if (on) {
            next.add(id);
        } else {
            next.delete(id);
        }

        setChosen(next);
    };
    const picked = (plans ?? []).filter((plan) => chosen.has(plan.id) && !plan.blocked);
    const bytes = picked.reduce((sum, plan) => sum + (plan.dbBytes ?? 0) + plan.uploadBytes, 0);
    const remove = () => {
        if (
            !confirm(
                tn(
                    picked.length,
                    "Remove {n} session for good ({size})?\n\nIts artifacts, the files uploaded to it on this phone and its own worktree go now (its branch stays); files on a machine stay. Repeating schedules are cancelled. Its rows leave the database at the next cleanup, which keeps a copy for 14 days; after that there is no undo.",
                    "Remove {n} sessions for good ({size})?\n\nTheir artifacts, the files uploaded to them on this phone and their own worktrees go now (branches stay); files on a machine stay. Repeating schedules are cancelled. Their rows leave the database at the next cleanup, which keeps a copy for 14 days; after that there is no undo.",
                    { size: formatBytes(bytes) },
                ),
            )
        ) {
            return;
        }

        attempt(async () => {
            setBusy(true);

            try {
                const done = await api("storage/remove", { ids: picked.map((plan) => plan.id) });

                setOutcomes(done.outcomes);
                notify("info", tn(done.outcomes.filter((each) => each.done).length, "Removed {n} session. Clean up in Storage to free its room.", "Removed {n} sessions. Clean up in Storage to free their room."));
            } finally {
                setBusy(false);
            }
        });
    };

    if (outcomes !== null) {
        return html`<${Sheet} title=${t("Removed")} onClose=${closeSheet}>
            <div class="sheet-list" data-part="storage-outcomes">
                ${outcomes.map(
                    (each) => html`<div class="provider" key=${each.id}>
                        <div>
                            <div>${each.title} <${StateTag} tone=${each.done ? "ok" : "warn"} label=${each.done ? t("Removed") : t("Stays")} /></div>
                            ${each.why && html`<div class="muted small">${stayWords(each)}</div>`}
                            ${each.left && html`<div class="warn small">${each.left.join("; ")}</div>`}
                        </div>
                    </div>`,
                )}
            </div>
            <button class="button wide" onClick=${() => openSheet({ type: "storage" })}>${t("Storage")}</button>
        <//>`;
    }

    return html`<${Sheet} title=${t("Remove for good")} onClose=${closeSheet}>
        ${plans === null && html`<${Loader} label=${t("Looking")} />`}
        ${plans?.length === 0 && html`<p class="muted">${t("No archived sessions. Archive a session first; then it can be removed for good here.")}</p>`}
        ${plans?.length > 0 && html`<p class="muted small">${t("Archived sessions, oldest first. The size is its rows in the database and its files on this phone.")}</p>`}
        <div class="sheet-list" data-part="storage-remove">
            ${(plans ?? []).map(
                (plan) => html`<label class="subagent-model" key=${plan.id} data-session=${plan.id}>
                    <input type="checkbox" disabled=${Boolean(plan.blocked)} checked=${chosen.has(plan.id) && !plan.blocked} onChange=${(event) => toggle(plan.id, event.currentTarget.checked)} />
                    <span>
                        ${plan.title}
                        <span class="muted small storage-line">${formatBytes((plan.dbBytes ?? 0) + plan.uploadBytes)} · ${timeAgo(plan.updatedAt)}${plan.schedules > 0 ? ` · ${tn(plan.schedules, "{n} schedule", "{n} schedules")}` : ""}</span>
                        ${plan.blocked && html`<span class="warn small storage-line">${stayWords(plan)}</span>`}
                    </span>
                </label>`,
            )}
        </div>
        ${
            plans?.length > 0 &&
            html`<button class="button wide" disabled=${busy || picked.length === 0} onClick=${remove}>
                ${busy ? t("Removing…") : tn(picked.length, "Remove {n} session for good · {size}", "Remove {n} sessions for good · {size}", { size: formatBytes(bytes) })}
            </button>`
        }
    <//>`;
}
