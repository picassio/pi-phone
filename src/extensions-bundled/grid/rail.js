// A grid's sectors, each as a card in a list (PP-724), ported from Kurowire ef20b2c (MIT, (c) 2026 Aleksandr Pasevin;
// third_party/kurowire): `rail/rail.tsx`, `rail/sector-row.tsx` and `rail/sector-words.tsx` (a card a sector: its icon
// with one mark for how it does, its name and a dot for each session, a line or two of what goes on, and a last one with
// how far it is and how its branch stands; `rail/rail.module.css` for their sizes and colours), `rail/git-signs.tsx` (↑
// commits to merge, red when they would conflict, ↓ behind, ✎ not committed), `controls/sector-bar.tsx` (Merge…, its
// branch, the lines added and removed) and `dialogs/merge.tsx` (what would be merged, and where to, before anything is:
// its commits, lines, files, what is in the way by name; as one commit, close the sector after, archive its sessions).
// On a desktop a column at the grid's left, folded to its icons on a press; on a phone (below 700 px) a row of chips
// under the chips on top, each a sector's icon, mark and name, whose sheet (PP-741's) says the rest. Each draws what it is
// given (the page gives it one text of it all, so a pan or a card's move draws none of it again); the page does the work.
import { sheetOf } from "./sheet.js";
import { gitFacts, mergeReady } from "./story.js";
import { countWork } from "./work.js";

/** How many files are named in a merge's preview (Kurowire's `LISTED`). */
const LISTED = 8;
/** The most sessions shown as dots on a sector's card (Kurowire's `DOTS`). */
const DOTS = 5;
/** How often a merge's git state is read again while its sheet is open (Kurowire's `FRESH`). */
export const FRESH_MS = 3000;

/** A git branch (the app's icons have none): a worktree sector's sign. */
const BRANCH = "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9";

/** A sector's mark in one of the Grid's colours: what asks first, then what works. */
const TONE = { failed: "hurt", needs: "calls", working: "works", waiting: "waits", answered: "glad", merged: "merged" };

export function railPartsOf(pocket, say, sayN) {
    const { html, Icon, Switch, useEffect, useRef, useState } = pocket;
    const { Sheet } = sheetOf(pocket, say);
    const t = say;
    const tn = sayN;
    const words = { t, tn };

    /** A sector's icon (a worktree's branch, or the project's folder), with how it does at its corner. */
    function SectorSign({ kind, mark }) {
        return html`<span class="grid-rail-icon" data-mark=${mark === "" ? undefined : mark} aria-hidden="true">
            ${kind === "worktree" ? html`<${Icon} path=${BRANCH} size=${18} />` : html`<${Icon} name="folder" size=${18} />`}
            ${mark !== "" && html`<span class="grid-rail-mark" data-tone=${TONE[mark]}>${mark === "merged" ? html`<${Icon} name="check" size=${12} />` : ""}</span>`}
        </span>`;
    }

    /** Before what goes on: a ring that turns while somebody works, a tick once merged. */
    const Sign = ({ of }) => (of === "working" ? html`<span class="grid-spinner grid-rail-ring" data-part="grid-rail-ring"></span>` : of === "merged" ? html`<${Icon} name="check" size=${14} />` : "");

    /** One line of what goes on; `alone`: what asks the person may take two. */
    function LineView({ line, alone = false, children }) {
        return html`<span class="grid-rail-now" data-kind=${line.kind} data-part="grid-rail-now" title=${line.title}>
            <span class="grid-rail-sign">${Sign({ of: line.sign })}</span>
            <span class=${alone && line.kind === "asks" ? "grid-rail-said" : "grid-rail-goes"}>${line.lead !== "" && html`<b>${line.lead} </b>`}${line.text}</span>
            ${line.since > 0 && html`<span class="grid-rail-since">${pocket.formatAgo?.(line.since) ?? ""}</span>`}
            ${children}
        </span>`;
    }

    /** How its branch stands, in signs: each says what it is in a sentence where it is pointed at (Kurowire's `GitSigns`). */
    function GitSigns({ facts }) {
        return facts.length === 0
            ? ""
            : html`<span class="grid-rail-git" data-part="grid-rail-git">
                  ${facts.map(
                      (fact) =>
                          html`<span key=${fact.of} class="grid-rail-fact" data-git=${fact.of} data-bad=${fact.bad ? "" : undefined} role="img" aria-label=${fact.says} title=${fact.says}
                              ><${Icon} name=${fact.of === "ahead" ? "up" : fact.of === "behind" ? "down" : "pencil"} size=${12} />${fact.shows}</span
                          >`,
                  )}
              </span>`;
    }

    /** How far it is, from its tasks' checklists: a bar with "3 of 7" (Kurowire's `StepsView`). */
    function Steps({ steps }) {
        return html`<span class="grid-rail-steps" data-part="grid-rail-steps" data-steps=${`${steps.done}/${steps.of}`} title=${steps.title}>
            <span class="grid-rail-bar" role="progressbar" aria-valuemin="0" aria-valuemax=${steps.of} aria-valuenow=${steps.done} aria-label=${t("{percent}% done", { percent: steps.percent })}>
                <span style=${`inline-size:${steps.percent}%`}></span>
            </span>
            ${t("{done} of {of}", { done: steps.done, of: steps.of })}
            <span class="grid-rail-percent">${`${steps.percent}%`}</span>
        </span>`;
    }

    /** A sector's words (Kurowire's `SectorWords`): name and dots, a line or two of what goes on, then steps and git. */
    function SectorWords({ sector }) {
        const { story, facts } = sector;
        // How far it is takes the place of a second thing that goes on: its sessions' dots tell of that too.
        const [first, second] = story.steps === null ? story.lines : story.lines.slice(0, 1);

        return html`<span class="grid-rail-words">
            <span class="grid-rail-name">
                <${SectorSign} kind=${sector.kind} mark=${story.mark} />
                <span class="grid-rail-goes">${sector.name}</span>
                ${
                    story.mark !== "merged" &&
                    html`<span class="grid-rail-dots" aria-hidden="true">
                        ${sector.dots.slice(0, DOTS).map((dot) => html`<span key=${dot.id} class=${`grid-find-dot mood-${dot.mood}`} title=${dot.name}></span>`)}
                        ${sector.dots.length > DOTS && html`<span>${`+${sector.dots.length - DOTS}`}</span>`}
                    </span>`
                }
            </span>
            ${first !== undefined && html`<${LineView} line=${first} alone=${second === undefined} />`}
            ${
                second === undefined
                    ? (facts.length > 0 || story.steps !== null) &&
                      html`<span class="grid-rail-foot">
                          ${story.steps !== null && html`<${Steps} steps=${story.steps} />`}
                          <${GitSigns} facts=${facts} />
                      </span>`
                    : html`<${LineView} line=${second}><${GitSigns} facts=${facts} /><//>`
            }
        </span>`;
    }

    /**
     * A worktree sector's bar (Kurowire's `SectorBar`): Merge… first (it stays where it is), its branch, how it stands,
     * and the lines added and removed. Only the owner's: worktrees are.
     */
    function SectorBar({ sector, onMerge, button = true }) {
        if (sector.kind !== "worktree") {
            return "";
        }

        const git = sector.git;
        // In a sector's sheet Merge… is at its foot instead.
        const canMerge = button && sector.owner && git !== null && git.error === undefined && git.ahead + git.dirty > 0;

        return html`<div class="grid-rail-sectorbar" data-part="grid-sector-bar">
            ${
                canMerge &&
                html`<button
                    class=${`button small ${git.ahead > 0 ? "primary" : ""}`}
                    data-part="grid-merge-open"
                    title=${t("Shows what would be merged, and where to. Nothing is merged until you say so there")}
                    onClick=${(event) => (event.stopPropagation(), onMerge(sector.id))}
                >
                    ${t("Merge\u2026")}
                </button>`
            }
            <code title=${t("This sector is a git worktree, on the branch {branch}, in {folder}", { branch: sector.branch, folder: sector.folder })}>${sector.branch}</code>
            ${git?.error !== undefined && html`<span class="grid-rail-problem" title=${git.error}>${git.error}</span>`}
            ${
                git !== null &&
                git.error === undefined &&
                sector.facts.length === 0 &&
                html`<span class="muted">${git.merged !== null ? t("Merged into {base}", { base: git.base }) : t("Nothing to merge yet")}</span>`
            }
            ${git !== null && git.error === undefined && git.added + git.removed > 0 && html`<span class="grid-rail-lines"><ins>${`+${git.added}`}</ins> <del>${`\u2212${git.removed}`}</del></span>`}
        </div>`;
    }

    /**
     * The sectors of a grid (`sectors`, as the page tells them): a column on a desktop (`folded` to icons), a row of chips
     * on a phone. A press shows a sector (on a phone, its sheet); its ⋯ is its menu.
     */
    function SectorRail({ sectors, phone, folded, shown, onFold, onShow, onOpen, onMerge, onMenu }) {
        countWork("rail");

        if (phone) {
            return html`<nav class="grid-rail grid-rail-chips" data-part="grid-rail" aria-label=${t("Sectors")}>
                ${sectors.map(
                    (sector) => html`<button
                        key=${sector.id}
                        class="grid-rail-chip"
                        data-part="grid-rail-chip"
                        data-rail-sector=${sector.id}
                        data-mark=${sector.story.mark === "" ? undefined : sector.story.mark}
                        aria-haspopup="dialog"
                        title=${[sector.name, ...sector.story.lines.map((line) => `${line.lead} ${line.text}`.trim())].join("\n")}
                        onClick=${() => onOpen(sector.id)}
                    >
                        <${SectorSign} kind=${sector.kind} mark=${sector.story.mark} />
                        <span class="grid-rail-goes">${sector.name}</span>
                        ${sector.story.steps !== null && html`<span class="grid-rail-percent">${`${sector.story.steps.percent}%`}</span>`}
                    </button>`,
                )}
            </nav>`;
        }

        return html`<aside class="grid-rail" data-part="grid-rail" data-folded=${folded ? "" : undefined} aria-label=${t("Sectors")}>
            <header class="grid-rail-head">
                ${!folded && html`<h3>${t("Sectors")}</h3>`}
                <button class="icon-button" data-part="grid-rail-fold" title=${folded ? t("Show the sectors' words") : t("Fold the sectors")} aria-label=${folded ? t("Show the sectors' words") : t("Fold the sectors")} aria-expanded=${!folded} onClick=${onFold}>
                    <${Icon} name="sidebar" size=${16} />
                </button>
            </header>
            <ul class="grid-rail-list">
                ${sectors.map(
                    (sector) => html`<li key=${sector.id} class="grid-rail-sector" data-part="grid-rail-sector" data-rail-sector=${sector.id} data-mark=${sector.story.mark === "" ? undefined : sector.story.mark} data-shown=${shown === sector.id ? "" : undefined}>
                        <button
                            class="grid-rail-press"
                            data-part="grid-rail-show"
                            aria-current=${shown === sector.id ? "true" : undefined}
                            title=${folded ? [sector.name, ...sector.story.lines.map((line) => `${line.lead} ${line.text}`.trim())].join("\n") : undefined}
                            onClick=${() => onShow(sector.id)}
                        >
                            ${folded ? html`<${SectorSign} kind=${sector.kind} mark=${sector.story.mark} />` : html`<${SectorWords} sector=${sector} />`}
                        </button>
                        ${!folded && html`<${SectorBar} sector=${sector} onMerge=${onMerge} />`}
                        ${
                            !folded &&
                            sector.steers &&
                            html`<button class="icon-button grid-rail-menu" data-part="grid-rail-menu" aria-label=${t("{name}'s menu", { name: sector.name })} title=${t("{name}'s menu", { name: sector.name })} onClick=${(event) => onMenu(sector.id, event.currentTarget)}>
                                <${Icon} name="more" size=${16} />
                            </button>`
                        }
                    </li>`,
                )}
            </ul>
        </aside>`;
    }

    /** On a phone, a sector's sheet: all its card says, its bar, and what one does with it. */
    function SectorSheet({ sector, onShow, onMerge, onStart, onClose, onCloseSector }) {
        return html`<${Sheet}
            title=${sector.name}
            part="grid-sector-sheet"
            kind="grid-dialog"
            onClose=${onClose}
            foot=${html`<button class="button" data-part="grid-sector-show" onClick=${() => onShow(sector.id)}>${t("Show on the grid")}</button>
                ${
                    sector.kind === "worktree" &&
                    sector.owner &&
                    sector.git !== null &&
                    sector.git.error === undefined &&
                    sector.git.ahead + sector.git.dirty > 0 &&
                    html`<button class="button primary" data-part="grid-merge-open" onClick=${() => onMerge(sector.id)}>${t("Merge\u2026")}</button>`
                }`}
        >
            <div class="grid-rail-sheet" data-rail-sector=${sector.id} data-mark=${sector.story.mark === "" ? undefined : sector.story.mark}>
                <${SectorWords} sector=${sector} />
                <${SectorBar} sector=${sector} onMerge=${onMerge} button=${false} />
            </div>
            ${
                sector.steers &&
                html`<button class="grid-panel-row" data-part="grid-sector-start" onClick=${() => onStart(sector.id)}>
                        <span class="grid-panel-title">${t("New session in it\u2026")}<small>${sector.folder}</small></span>
                    </button>
                    <button class="grid-panel-row grid-danger-row" data-part="grid-sector-close" onClick=${() => onCloseSector(sector.id)}>
                        <span class="grid-panel-title">${t("Close the sector")}<small>${sector.kind === "worktree" ? t("its branch stays") : t("Its sessions stay in the project's folder.")}</small></span>
                    </button>`
            }
        <//>`;
    }

    /** A file as git says what became of it. */
    const FileRow = ({ file }) => html`<li key=${file.path}><code>${file.status}</code> ${file.path}</li>`;
    const files = (list, total = list.length) =>
        html`<ul class="grid-merge-files">
            ${list.slice(0, LISTED).map((file) => (typeof file === "string" ? html`<li key=${file}>${file}</li>` : html`<${FileRow} key=${file.path} file=${file} />`))}
            ${total > LISTED && html`<li>${tn(total - LISTED, "and {n} more", "and {n} more")}</li>`}
        </ul>`;

    /**
     * What a merge of a sector would bring, and where to (Kurowire's `MergeDialog`, in its sheet's order: what is in the way
     * first): nothing is merged until its button, which is off until git was read since the sheet opened (`fresh`) and the
     * state lets it (`mergeReady`). `state` the sector's branch as git says it now (with its files and commits); `members`
     * its sessions, `{ id, title, working }`.
     */
    function MergeSheet({ sector, state, fresh, busy, members, onMerge, onClose }) {
        const [squash, setSquash] = useState(false);
        const [close, setClose] = useState(true);
        const [archive, setArchive] = useState(true);
        const [message, setMessage] = useState("");
        const into = state?.base || t("the project's branch");
        const ready = fresh && mergeReady(state);
        const working = members.filter((member) => member.working);
        const names = (list) => list.map((member) => member.title).join(", ");
        const looked = fresh && state !== null && state.error === undefined;

        return html`<${Sheet}
            title=${t("Merge {name}", { name: sector.name })}
            part="grid-merge"
            kind="grid-dialog"
            asks=${true}
            onClose=${onClose}
            foot=${html`<button class="button ghost" data-part="grid-merge-cancel" onClick=${onClose}>${t("Cancel")}</button>
                <button class="button primary" data-part="grid-merge-yes" disabled=${!ready || busy} onClick=${() => onMerge({ squash, close, archive: close && archive, message: message.trim() })}>
                    ${close ? t("Merge and close") : t("Merge into {base}", { base: into })}
                </button>`}
        >
            ${
                looked &&
                state.dirty > 0 &&
                html`<section class="grid-merge-block grid-merge-warns" data-part="grid-merge-dirty">
                    <b>${tn(state.dirty, "{n} file not committed yet", "{n} files not committed yet")}</b>
                    <p>${t("Only what is committed can be merged: commit them in the sector first.")}</p>
                    ${files(state.files, state.dirty)}
                </section>`
            }
            <p class="muted">${html`<code>${sector.branch}</code> ${t("goes into")} <code>${into}</code> ${t("on this machine. Nothing is pushed.")}`}</p>
            ${
                !looked
                    ? html`<p class="muted" data-part="grid-merge-looking">${state?.error ?? t("Looking\u2026")}</p>`
                    : state.merged !== null || state.ahead === 0
                      ? html`<p class="muted" data-part="grid-merge-facts">${state.merged !== null ? t("Everything in it is in {base} already", { base: into }) : t("No commits yet")}</p>`
                      : html`<div class="grid-merge-facts" data-part="grid-merge-facts">
                            <span><b>${state.ahead}</b> ${tn(state.ahead, "commit", "commits")}</span>
                            <span><b class="more">${`+${state.added}`}</b> <b class="less">${`\u2212${state.removed}`}</b></span>
                            <span>${tn((state.changed ?? []).length, "{n} file", "{n} files")}</span>
                            ${state.conflicts.length === 0 && html`<span>${t("no conflicts")}</span>`}
                            ${state.behind > 0 && html`<span>${t("{n} behind {base}", { n: state.behind, base: into })}</span>`}
                        </div>`
            }
            ${looked && (state.changed ?? []).length > 0 && html`<section class="grid-merge-block" data-part="grid-merge-changed"><b>${t("What it changes")}</b>${files(state.changed)}</section>`}
            ${
                looked &&
                state.project.length > 0 &&
                html`<section class="grid-merge-block grid-merge-warns" data-part="grid-merge-project">
                    <b>${tn(state.project.length, "The project has {n} uncommitted file on {base}", "The project has {n} uncommitted files on {base}", { base: into })}</b>
                    <p>${t("Merging is refused until they are committed or stashed.")}</p>
                    ${files(state.project)}
                </section>`
            }
            ${
                looked &&
                state.conflicts.length > 0 &&
                html`<section class="grid-merge-block grid-merge-warns" data-part="grid-merge-conflicts">
                    <b>${t("It would conflict with {base}", { base: into })}</b>
                    ${files(state.conflicts)}
                    <p class="muted">${t("Ask a session in this sector to merge {base} into it and resolve them, then merge.", { base: into })}</p>
                </section>`
            }
            <div class="grid-panel-row">
                <span class="grid-panel-title">${t("Close the sector after")}<small>${close ? (members.length === 0 ? t("Its folder goes; its branch stays") : t("Its folder goes; its sessions work in the project's folder")) : t("It stays as it is")}</small></span>
                <${Switch} on=${close} label=${t("Close the sector after")} onChange=${() => setClose(!close)} />
            </div>
            ${
                close &&
                members.length > 0 &&
                html`<div class="grid-panel-row">
                    <span class="grid-panel-title">${t("Archive its sessions")}<small>${archive ? `${names(members)}${working.length > 0 ? ` \u00b7 ${t("those at work are stopped first")}` : ""}` : t("They stay, in the project's folder")}</small></span>
                    <${Switch} on=${archive} label=${t("Archive its sessions")} onChange=${() => setArchive(!archive)} />
                </div>`
            }
            ${!(close && archive) && working.length > 0 && html`<p class="grid-merge-busy">${tn(working.length, "{names} is still working on it.", "{names} are still working on it.", { names: names(working) })}</p>`}
            <div class="grid-panel-row">
                <span class="grid-panel-title">${t("As a single commit")}<small>${squash ? t("Squashed: its commits become one") : t("Its commits stay, with a merge commit")}</small></span>
                <${Switch} on=${squash} label=${t("As a single commit")} onChange=${() => setSquash(!squash)} />
            </div>
            <label class="grid-field">
                <span>${t("Message")}</span>
                <input class="grid-panel-search" data-part="grid-merge-message" placeholder=${t("Merge {branch}", { branch: sector.branch })} value=${message} maxlength="500" onInput=${(event) => setMessage(event.currentTarget.value)} />
            </label>
            <p class="muted">${t("There is no undo here: git can take a merge back.")}</p>
        <//>`;
    }

    return { SectorRail, SectorSheet, MergeSheet, gitFactsOf: (state) => gitFacts(state, words) };
}

/** Reads a sector's git state again while a sheet about it is open (Kurowire's `useFreshGit`): whether it was read since. */
export function useFresh(pocket, look) {
    const { useEffect, useState } = pocket;
    const [fresh, setFresh] = useState(false);

    useEffect(() => {
        let over = false;
        const read = () =>
            look().then(
                () => !over && setFresh(true),
                () => undefined,
            );

        void read();

        const timer = setInterval(() => !document.hidden && void read(), FRESH_MS);

        return () => {
            over = true;
            clearInterval(timer);
        };
    }, []);

    return fresh;
}
