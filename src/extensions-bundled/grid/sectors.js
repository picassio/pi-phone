// A grid's sectors, cells, guardrails, Freeze and Kill (PP-723), after Kurowire's (MIT, (c) 2026 Aleksandr Pasevin;
// third_party/kurowire): a sector's frame around its cards, with its name and branch; the box that makes a sector (a git
// worktree of the project on sector/<name>, or the project's own folder) and the one that makes a cell (sessions given
// one goal, a lead); the grid's guardrails, with what is enforced and what is only said; and the sheet behind "N
// running": Freeze (no new run starts; what runs ends) and the kill switch, which names each thing it stops. Each draws
// what it is given; the page holds the state and does the work.

export function sectorPartsOf(pocket, say, sayN, act) {
    const { html, Icon, Switch, useEffect, useRef, useState } = pocket;
    const { Dialog } = act;
    const t = say;
    const tn = sayN;

    /** A sector's frame, behind its cards: its name, and its branch (or "project folder"); a press opens its menu. */
    function SectorFrame({ frame, onMenu }) {
        return html`<div class="grid-sector" data-sector=${frame.id} data-kind=${frame.kind} style=${`transform:translate(${frame.x}px,${frame.y}px);width:${frame.w}px;height:${frame.h}px`}>
            <button class="grid-sector-label" data-part="grid-sector-label" title=${frame.folder} onClick=${(event) => onMenu(frame.id, event.currentTarget)}>
                <strong>${frame.name}</strong>
                <span>${frame.kind === "worktree" ? frame.branch : t("project folder")}</span>
            </button>
        </div>`;
    }

    /**
     * The box that makes a sector: its name, a worktree of its own or the project's folder, and the project's folder.
     * PP-724 (Kurowire's `dialogs/sector.tsx`): a worktree gets the git-ignored files named in `copy` (the grid's list,
     * kept as changed here), and, when asked, the project's uncommitted changes.
     */
    function SectorDialog({ count, busy, copy = [], onMake, onClose }) {
        const [name, setName] = useState("");
        const [kind, setKind] = useState("worktree");
        const [folder, setFolder] = useState("");
        const [files, setFiles] = useState(copy.join(", "));
        const [carry, setCarry] = useState(false);
        const patterns = files
            .split(/[,\n]/)
            .map((each) => each.trim())
            .filter((each) => each !== "");
        const field = useRef(null);
        const clean = name.trim().toLowerCase();
        const good = /^[a-z0-9][a-z0-9-]{0,29}$/.test(clean);

        useEffect(() => field.current?.focus({ preventScroll: true }), []);

        return html`<${Dialog}
            title=${t("New sector")}
            part="grid-sector-new"
            onClose=${onClose}
            foot=${html`<button class="button ghost" data-cancel="" onClick=${onClose}>${t("Cancel")}</button>
                <button
                    class="button primary"
                    data-part="grid-sector-make"
                    disabled=${busy || !good}
                    onClick=${() => onMake({ name: clean, kind, folder: folder.trim(), ...(kind === "worktree" ? { copy: patterns, carry } : {}) })}
                >
                    ${t("Make")}
                </button>`}
        >
            <p class="muted grid-line-help">${count === 0 ? t("Sessions you start in it work in its folder.") : tn(count, "Its {n} session works in its folder from its next step.", "Its {n} sessions work in its folder from their next step.")}</p>
            <label class="grid-field">
                <span>${t("Name")}</span>
                <input ref=${field} class="grid-panel-search" data-part="grid-sector-name" placeholder=${t("login, checkout…")} value=${name} maxlength="30" onInput=${(event) => setName(event.currentTarget.value)} />
            </label>
            <div class="grid-panel-row">
                <span class="grid-panel-title">${t("Its own git worktree")}<small>${kind === "worktree" ? t("on the branch sector/{name}", { name: clean || "…" }) : t("off: it works in the project's own folder")}</small></span>
                <${Switch} on=${kind === "worktree"} label=${t("Its own git worktree")} onChange=${() => setKind(kind === "worktree" ? "core" : "worktree")} />
            </div>
            <label class="grid-field">
                <span>${t("Project folder")}</span>
                <input class="grid-panel-search" data-part="grid-sector-folder" placeholder=${t("The first card's folder")} value=${folder} onInput=${(event) => setFolder(event.currentTarget.value)} />
            </label>
            ${
                kind === "worktree" &&
                html`<label class="grid-field">
                        <span>${t("Copy what git ignores")} <small class="muted">${t("patterns, by commas")}</small></span>
                        <input class="grid-panel-search" data-part="grid-sector-copy" placeholder=".env*" value=${files} onInput=${(event) => setFiles(event.currentTarget.value)} />
                    </label>
                    <p class="muted grid-line-help">${t("So it runs at once: local settings such as .env. Its sessions can read what is in them.")}</p>
                    <div class="grid-panel-row">
                        <span class="grid-panel-title">${t("Copy uncommitted changes too")}<small>${carry ? t("What the project has changed and not committed comes along") : t("It starts from the last commit")}</small></span>
                        <${Switch} on=${carry} label=${t("Copy uncommitted changes too")} onChange=${() => setCarry(!carry)} />
                    </div>`
            }
        <//>`;
    }

    /** The box that makes a cell of the sessions picked: one goal (400 characters at most), and who leads. */
    function CellDialog({ members, busy, onMake, onClose }) {
        const [goal, setGoal] = useState("");
        const [lead, setLead] = useState(members[0]?.card ?? "");
        const field = useRef(null);

        useEffect(() => field.current?.focus({ preventScroll: true }), []);

        return html`<${Dialog}
            title=${t("New cell")}
            part="grid-cell-new"
            onClose=${onClose}
            foot=${html`<button class="button ghost" data-cancel="" onClick=${onClose}>${t("Cancel")}</button>
                <button class="button primary" data-part="grid-cell-make" disabled=${busy || goal.trim() === ""} onClick=${() => onMake({ goal: goal.trim(), lead })}>${t("Make")}</button>`}
        >
            <label class="grid-field">
                <span>${t("Goal")} <small class="muted">${`${goal.length} / 400`}</small></span>
                <textarea ref=${field} rows="3" class="grid-goal" data-part="grid-cell-goal" maxlength="400" placeholder=${t("What they work on together")} value=${goal} onInput=${(event) => setGoal(event.currentTarget.value)}></textarea>
            </label>
            <div class="grid-panel-list" role="radiogroup" aria-label=${t("Who leads")}>
                ${members.map(
                    (member) => html`<label class="grid-panel-row" key=${member.card}>
                        <span class="grid-panel-title">${member.title}</span>
                        <input type="radio" name="grid-cell-lead" checked=${lead === member.card} onChange=${() => setLead(member.card)} aria-label=${t("{title} leads", { title: member.title })} />
                    </label>`,
                )}
            </div>
            <p class="muted grid-line-help">${t("Nobody in a cell starts sessions or subagents.")}</p>
        <//>`;
    }

    /** A limit's field: a whole number, or empty for none. */
    function LimitField({ label, small, value, part, onChange }) {
        const [text, setText] = useState(value === null || value === undefined ? "" : String(value));
        const keep = () => {
            const clean = text.trim();
            const next = clean === "" ? null : Number(clean);

            if (next === null || (Number.isSafeInteger(next) && next >= 0 && next <= 10000)) {
                if (next !== (value ?? null)) {
                    onChange(next);
                }
            } else {
                setText(value === null || value === undefined ? "" : String(value));
            }
        };

        return html`<label class="grid-panel-row">
            <span class="grid-panel-title">${label}<small>${small}</small></span>
            <input class="grid-guard-limit" data-part=${part} inputmode="numeric" placeholder=${t("No limit")} value=${text} onInput=${(event) => setText(event.currentTarget.value)} onBlur=${keep} onKeyDown=${(event) => event.key === "Enter" && keep()} />
        </label>`;
    }

    /**
     * A grid's guardrails (Kurowire's): what its sessions may do without asking the person, and a table of which are
     * enforced (refused with a clear error) and which are only said in their prompt.
     */
    function GuardSheet({ guard, steers, onSet, onClose }) {
        const row = (key, label, small) => html`<div class="grid-panel-row">
            <span class="grid-panel-title">${label}<small>${small}</small></span>
            <${Switch} on=${guard[key] !== false} disabled=${!steers} label=${label} onChange=${() => onSet({ [key]: guard[key] === false })} />
        </div>`;
        const table = [
            [t("Start sessions and subagents"), t("Enforced: session_start, session_fork, task_run and a subagent's spawn are refused")],
            [t("Most sessions on the grid"), t("Enforced: a start past it is refused (subagents do not count)")],
            [t("Merge"), t("Enforced: task_merge is refused; a git merge in a command is not looked at")],
            [t("Push"), t("Said in their prompt only: advice, not enforced")],
            [t("Most messages an hour"), t("Enforced: session_send and session_start past it are refused")],
            [t("In a cell"), t("Enforced: its sessions start nothing")],
            [t("Frozen"), t("Enforced: no new run starts; messages and schedules wait")],
        ];

        return html`<${Dialog} title=${t("Guardrails")} part="grid-guard" onClose=${onClose}>
            <p class="muted grid-line-help">${t("What the sessions on this grid may do without asking you. You still can.")}</p>
            ${row("spawn", t("Sessions may start sessions and subagents"), t("Off: they ask you to."))}
            <${LimitField} label=${t("Most sessions on the grid")} small=${t("They start no more once there are so many.")} value=${guard.most} part="grid-guard-most" onChange=${(most) => onSet({ most })} />
            ${row("merge", t("Sessions may merge"), t("Off: task_merge is refused; merging is yours."))}
            ${row("push", t("Sessions may push"), t("Off: they are told to leave pushing to you (advice, not enforced)."))}
            <${LimitField} label=${t("Most messages an hour")} small=${t("Each session's messages and starts, besides the app's own limit.")} value=${guard.sends} part="grid-guard-sends" onChange=${(sends) => onSet({ sends })} />
            <table class="grid-guard-table" data-part="grid-guard-table">
                <thead><tr><th>${t("Guardrail")}</th><th>${t("How it holds")}</th></tr></thead>
                <tbody>${table.map(([what, how]) => html`<tr key=${what}><td>${what}</td><td>${how}</td></tr>`)}</tbody>
            </table>
        <//>`;
    }

    /**
     * Behind "N running" (Kurowire's): Freeze lets what runs finish and holds what would start a run until the grid is
     * unfrozen; the kill switch ends every run on the grid, and says by name what stops (`items`, as the server names
     * them; loading while it looks), with a switch for what their commands left running. Cancel has the focus.
     */
    function RunningSheet({ frozen, items, loading, busy, steers, onFreeze, onKill, onRunning, onClose }) {
        const cancel = useRef(null);
        const [processes, setProcesses] = useState(false);
        const shown = (items ?? []).filter((item) => item.kind !== "process");
        const left = (items ?? []).filter((item) => item.kind === "process");

        useEffect(() => cancel.current?.focus({ preventScroll: true }), []);

        return html`<${Dialog}
            title=${frozen ? t("The grid is frozen") : t("Freeze or stop the grid")}
            part="grid-running-sheet"
            asks=${true}
            onClose=${onClose}
            foot=${html`<button class="button ghost" data-part="grid-running-cancel" ref=${cancel} onClick=${onClose}>${t("Cancel")}</button>
                ${steers && html`<button class="button" data-part=${frozen ? "grid-unfreeze" : "grid-freeze"} disabled=${busy} onClick=${() => onFreeze(!frozen)}><${Icon} name=${frozen ? "play" : "pause"} size=${16} /><span>${frozen ? t("Unfreeze") : t("Freeze")}</span></button>`}
                ${steers && html`<button class="button danger" data-part="grid-kill" disabled=${busy || loading} onClick=${() => onKill(processes)}><${Icon} name="stop" size=${16} /><span>${t("Kill switch")}</span></button>`}`}
        >
            <p class="grid-line-help">${frozen ? t("No new run starts on it: what its sessions send each other, and their schedules, wait until you unfreeze it. You can still write to every session.") : t("Freeze lets what runs finish, and holds what the sessions send each other and their schedules until you unfreeze the grid. Nothing is lost.")}</p>
            <p class="grid-line-help"><strong>${t("The kill switch ends every run on the grid:")}</strong></p>
            ${
                loading
                    ? html`<p class="muted grid-panel-none">${t("Looking at what it ends…")}</p>`
                    : html`<ul class="grid-loss" data-part="grid-kill-items">
                          ${shown.length === 0 ? html`<li>${t("Nothing runs on it now.")}</li>` : shown.map((item, index) => html`<li key=${index} data-kind=${item.kind}>${item.text}</li>`)}
                          <li>${t("What they changed so far stays, and so do their conversations. The grid stays frozen until you unfreeze it.")}</li>
                      </ul>`
            }
            ${
                left.length > 0 &&
                html`<div class="grid-panel-row">
                    <span class="grid-panel-title">${tn(left.length, "Also stop what their commands left running ({n})", "Also stop what their commands left running ({n})")}<small>${left.map((item) => item.text).join(" ")}</small></span>
                    <${Switch} on=${processes} label=${t("Also stop what their commands left running")} onChange=${() => setProcesses(!processes)} />
                </div>`
            }
            <button class="button ghost small" data-part="grid-running-now" onClick=${onRunning}>${t("Running now")}</button>
        <//>`;
    }

    return { SectorFrame, SectorDialog, CellDialog, GuardSheet, RunningSheet };
}
