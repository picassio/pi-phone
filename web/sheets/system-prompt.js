// A session's own system prompt (PP-560, src/server/system-prompt.ts), the owner's alone. The session runs on Pi's own
// prompt, on a copy of one of the owner's saved prompts (PP-661, Settings › System prompts), or on a text written for it,
// and switches between them any time: choosing Pi's own prompt keeps the session's copy, so choosing it again brings the
// copy back as the session had it, edits and all. The copy is edited here (Base: Pi's own part replaced, the safety
// rules, tool guides, AGENTS.md and skills kept; Full: the whole prompt), saved as a new prompt or over the saved one it
// came from. The text has no length limit; the sheet says how big it is, that a change drops the prompt cache, and when
// it takes much of the model's window. A change takes effect from the session's next message.
import { useEffect, useState } from "preact/hooks";
import { api, attempt, closeSheet, notify, store } from "../store.js";
import { html, Loader, Sheet, StateTag } from "../ui.js";
import { formatNumber, t } from "../i18n.js";

/** About how many tokens a text is: four characters a token, as Pi's own estimate counts. */
const tokensOf = (text) => Math.ceil(text.length / 4);

/** More than this share of the model's window gets a warning. */
const BIG = 0.3;

/** The choice a session's copy is under: the saved prompt it came from while that is still saved, else written here. */
const keyOf = (view) => (view.copy === null ? null : view.from !== null && view.saved.some((each) => each.id === view.from.id) ? `saved:${view.from.id}` : "custom");

/** A saved prompt in a line: its mode, size and version. */
const savedLine = (each) => {
    const values = { chars: formatNumber(each.chars), n: each.version };

    return each.mode === "base" ? t("Base, {chars} characters, version {n}", values) : t("Full, {chars} characters, version {n}", values);
};

export function SystemPromptSheet() {
    const id = store.state.conversationId;
    const window = store.state.view?.agent?.contextWindow;
    const [view, setView] = useState(null);
    const [choice, setChoice] = useState("pi");
    // Each choice's text as edited here; the session's copy under its own.
    const [drafts, setDrafts] = useState({});
    // The saved prompts' texts now, by id, as they are read.
    const [library, setLibrary] = useState({});
    const [naming, setNaming] = useState(null);
    const [busy, setBusy] = useState(false);

    const readSaved = async (savedId) => {
        const { prompt } = await api(`system-prompts/${savedId}`);

        setLibrary((now) => ({ ...now, [savedId]: prompt }));

        return prompt;
    };

    useEffect(() => {
        attempt(async () => {
            const loaded = await api(`c/${id}/system-prompt`);
            const key = keyOf(loaded);

            setView(loaded);
            setChoice(loaded.mode === null ? "pi" : key);
            setDrafts(key === null ? {} : { [key]: { ...loaded.copy, from: loaded.from } });

            if (key?.startsWith("saved:")) {
                await readSaved(loaded.from.id);
            }
        });
    }, [id]);

    if (view === null) {
        return html`<${Sheet} title=${t("System prompt")} onClose=${closeSheet}><${Loader} label=${t("Loading")} /><//>`;
    }

    const copyKey = keyOf(view);
    const draft = choice === "pi" ? null : drafts[choice];
    const savedId = choice.startsWith("saved:") ? Number(choice.slice(6)) : null;
    const saved = savedId === null ? undefined : view.saved.find((each) => each.id === savedId);
    const now = savedId === null ? undefined : library[savedId];
    const edited = draft !== undefined && draft !== null && now !== undefined && (draft.mode !== now.mode || draft.text !== now.text);
    const newer = draft?.from && now !== undefined && now.version > draft.from.version;
    const setDraft = (patch) => setDrafts((all) => ({ ...all, [choice]: { ...all[choice], ...patch } }));

    const pick = (to) =>
        attempt(async () => {
            setNaming(null);

            if (to !== "pi" && drafts[to] === undefined) {
                if (to === "custom") {
                    setDrafts((all) => ({ ...all, custom: { mode: "base", text: view.own, from: null } }));
                } else {
                    const prompt = await readSaved(Number(to.slice(6)));

                    setDrafts((all) => ({ ...all, [to]: { mode: prompt.mode, text: prompt.text, from: { id: prompt.id, version: prompt.version } } }));
                }
            }

            setChoice(to);
        });

    /** What a text written here starts from in a mode: Pi's own part for Base, the whole prompt for Full. */
    const start = (to) => (to === "full" ? view.whole : view.own);
    const mode = (to) => {
        // An untouched text written here follows the mode.
        if (choice === "custom" && draft.text === start(draft.mode)) {
            setDraft({ mode: to, text: start(to) });
        } else {
            setDraft({ mode: to });
        }
    };

    const fromNow = view.mode === null ? null : copyKey;
    const changed = choice === "pi" ? view.mode !== null : choice !== fromNow || draft.mode !== view.copy.mode || draft.text !== view.copy.text;
    // Another choice saved replaces the session's copy: said, so its edits are saved first if they matter.
    const replaces = choice !== "pi" && copyKey !== null && choice !== copyKey;
    const tokens = draft ? tokensOf(draft.text) : 0;
    const share = window ? tokens / window : 0;
    const empty = draft !== null && draft !== undefined && draft.text.trim() === "";
    /** The copy's source as the server takes it: unchanged, none, or the saved prompt and the version copied. */
    const fromOf = (each) => (each.from === view.from ? undefined : each.from === null ? null : { id: each.from.id, version: each.from.version });
    const apply = async (from) => {
        await api(`c/${id}/system-prompt`, choice === "pi" ? { override: null } : { override: { mode: draft.mode, text: draft.text }, from });
    };
    const run = (work) =>
        attempt(async () => {
            setBusy(true);

            try {
                await work();
                closeSheet();
            } finally {
                setBusy(false);
            }
        });
    const save = () =>
        run(async () => {
            await apply(draft ? fromOf(draft) : undefined);
            notify("info", choice === "pi" ? t("Pi uses its own prompt here again. This session keeps its copy.") : t("Saved. Pi reads it from the next message."));
        });
    const saveNew = (event) => {
        event.preventDefault();
        run(async () => {
            const { prompt } = await api("system-prompts", { name: naming, mode: draft.mode, text: draft.text, note: t("From session {id}", { id }) });

            await apply({ id: prompt.id, version: prompt.version });
            notify("info", t("Saved as {name}. This session uses it from the next message.", { name: prompt.name }));
        });
    };
    const update = () =>
        run(async () => {
            const { prompt } = await api(`system-prompts/${savedId}`, { mode: draft.mode, text: draft.text, expect: now.version, note: t("From session {id}", { id }) }, { method: "PUT" });

            await apply({ id: prompt.id, version: prompt.version });
            notify("info", t("{name} is at version {n}. This session uses it from the next message.", { name: prompt.name, n: prompt.version }));
        });
    const again = () => setDraft({ mode: now.mode, text: now.text, from: { id: now.id, version: now.version } });

    const choices = [
        { key: "pi", name: t("Pi's own prompt"), line: t("As Pi writes it, with your settings and this session's") },
        ...view.saved.map((each) => ({ key: `saved:${each.id}`, name: each.name, line: savedLine(each) })),
        { key: "custom", name: t("Written for this session"), line: copyKey === "custom" && view.from !== null ? t("A copy of {name}, no longer among your prompts", { name: view.from.name }) : t("Not one of your saved prompts") },
    ];
    const replaced = copyKey === "custom" ? t("written for this session") : (view.saved.find((each) => `saved:${each.id}` === copyKey)?.name ?? "");

    return html`<${Sheet} title=${t("System prompt")} onClose=${closeSheet} wide=${true} className="system-prompt-sheet">
        <p class="muted small">${t("Pi reads this in place of its own prompt in this session and its subagents. Only you can see or change it.")}</p>
        <div class="sp-choices" role="radiogroup" aria-label=${t("Prompt")} data-part="system-prompt-choices">
            ${choices.map(
                (each) => html`<button
                    role="radio"
                    class=${`sp-choice ${choice === each.key ? "on" : ""}`}
                    aria-checked=${choice === each.key ? "true" : "false"}
                    data-choice=${each.key}
                    disabled=${busy}
                    onClick=${() => pick(each.key)}
                >
                    <span class="sp-choice-name">
                        <span>${each.name}</span>
                        ${(each.key === "pi" ? view.mode === null : each.key === fromNow) && html`<${StateTag} tone="ok" label=${t("In use")} />`}
                        ${each.key !== "pi" && each.key === copyKey && view.mode === null && html`<${StateTag} tone="off" label=${t("Copy kept")} />`}
                    </span>
                    <span class="sp-choice-line muted">${each.line}</span>
                </button>`,
            )}
        </div>
        ${choice === "pi" && html`<p class="muted small" data-part="system-prompt-mode">${copyKey === null ? t("Pi uses its own prompt.") : t("Pi uses its own prompt. This session keeps its copy for when you choose it again.")}</p>`}
        ${
            draft &&
            html`<p class="muted small sp-source" data-part="system-prompt-source">
                    ${
                        saved !== undefined
                            ? html`<span>${t("A copy of {name}, version {n}: edits here change only this session.", { name: saved.name, n: draft.from.version })}</span>
                                  ${edited && html`<${StateTag} tone="warn" label=${t("Edited")} />`}
                                  ${newer && html`<${StateTag} tone="warn" label=${t("Version {n} is saved", { n: now.version })} />`}`
                            : t("Written for this session only.")
                    }
                </p>
                <div class="segmented system-prompt-modes" role="group" aria-label=${t("What it replaces")}>
                    ${[
                        ["base", t("Base")],
                        ["full", t("Full")],
                    ].map(([value, label]) => html`<button class=${draft.mode === value ? "on" : ""} aria-pressed=${draft.mode === value} data-mode=${value} onClick=${() => mode(value)}>${label}</button>`)}
                </div>
                <p class="muted small" data-part="system-prompt-mode">
                    ${
                        draft.mode === "base"
                            ? t("Replaces Pi's own part. Kept as they are: {kept}, and Instructions for Pi.", { kept: view.kept.join(", ") })
                            : t("Replaces the whole prompt. Pi keeps only its tools and Instructions for Pi.")
                    }
                </p>
                <div class="field">
                    <textarea
                        class="mono system-prompt-text"
                        rows="14"
                        spellcheck="false"
                        aria-label=${t("System prompt")}
                        value=${draft.text}
                        onInput=${(event) => setDraft({ text: event.currentTarget.value })}
                    ></textarea>
                    <div class="muted small system-prompt-size" data-part="system-prompt-size">
                        ${t("{chars} characters · about {tokens} tokens", { chars: formatNumber(draft.text.length), tokens: formatNumber(tokens) })}
                        ${window ? ` · ${t("{share}% of the model's window", { share: formatNumber(Math.round(share * 100)) })}` : ""}
                    </div>
                </div>
                ${share > BIG && html`<p class="warn small" data-part="system-prompt-big">${t("This takes more than 30% of the model's window: less is left for the conversation, and it compacts sooner.")}</p>`}`
        }
        ${replaces && html`<p class="warn small" data-part="system-prompt-replaces">${t("Saving replaces this session's copy ({name}). Save that one as a prompt first to keep its edits.", { name: replaced })}</p>`}
        ${changed && html`<p class="warn small" data-part="system-prompt-cache">${t("A change drops the prompt cache: Pi's next message reads the whole prompt again.")}</p>`}
        ${
            naming !== null &&
            html`<form class="sp-name" data-part="system-prompt-name" onSubmit=${saveNew}>
                <input value=${naming} required maxlength="80" autofocus placeholder=${t("Its name")} aria-label=${t("The new prompt's name")} onInput=${(event) => setNaming(event.currentTarget.value)} />
                <button type="button" class="button ghost" onClick=${() => setNaming(null)}>${t("Cancel")}</button>
                <button class="button primary" data-part="system-prompt-save-new" disabled=${busy || naming.trim() === "" || empty}>${t("Save and use")}</button>
            </form>`
        }
        <div class="sheet-actions sp-actions">
            ${choice === "custom" && draft.text !== start(draft.mode) && html`<button class="button ghost" onClick=${() => setDraft({ text: start(draft.mode) })}>${t("Start from Pi's prompt")}</button>`}
            ${now !== undefined && (edited || newer) && html`<button class="button ghost" data-part="system-prompt-again" onClick=${again}>${t("Copy it again")}</button>`}
            ${draft && naming === null && html`<button class="button ghost" data-part="system-prompt-new" disabled=${busy || empty} onClick=${() => setNaming("")}>${t("Save as new prompt")}</button>`}
            ${now !== undefined && edited && html`<button class="button ghost" data-part="system-prompt-update" disabled=${busy || empty} onClick=${update}>${t("Update {name}", { name: now.name })}</button>`}
            <button class="button primary" data-part="system-prompt-apply" disabled=${busy || !changed || empty} onClick=${save}>${t("Save")}</button>
        </div>
    <//>`;
}
