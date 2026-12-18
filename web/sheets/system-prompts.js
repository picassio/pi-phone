// Settings › System prompts (PP-661, src/server/saved-prompts.ts): the owner's saved system prompts. Each has a name, a
// mode (Base: Pi's own part replaced; Full: the whole prompt) and a text, with its versions. Add, edit, duplicate,
// delete, and bring back an older version. A session gets a copy of one in its Menu › System prompt: an edit here
// changes no session that has one.
import { useEffect, useRef, useState } from "preact/hooks";
import { api, attempt, closeSheet, notify } from "../store.js";
import { html, Icon, Loader, Sheet, StateTag, timeAgo } from "../ui.js";
import { formatNumber, t, tn } from "../i18n.js";

const tokensOf = (text) => Math.ceil(text.length / 4);

/** A saved prompt in a line: its mode, size and version. */
const line = (each) => {
    const values = { chars: formatNumber(each.chars), n: each.version };

    return each.mode === "base" ? t("Base, {chars} characters, version {n}", values) : t("Full, {chars} characters, version {n}", values);
};

/** The kept versions, newest first; Restore brings one back as a new version. */
function Versions({ prompt, onRestored }) {
    const [versions, setVersions] = useState(null);

    useEffect(() => {
        attempt(async () => setVersions((await api(`system-prompts/${prompt.id}/versions`)).versions));
    }, [prompt.id, prompt.version]);

    if (versions === null) {
        return html`<${Loader} label=${t("Loading versions")} />`;
    }

    return html`<section class="sp-versions" data-part="saved-prompt-versions">
        <h4 class="lib-heading">${t("Versions")}</h4>
        <div class="sheet-list">
            ${versions.map(
                (version) => html`<div class="provider sp-version" data-part="saved-prompt-version" data-n=${version.n}>
                    <div>
                        <div>${t("Version {n}", { n: version.n })} ${version.n === prompt.version && html`<${StateTag} tone="ok" label=${t("Current")} />`}</div>
                        <div class="muted small">${[timeAgo(version.at), version.mode === "base" ? t("Base") : t("Full"), t("{chars} characters", { chars: formatNumber(version.chars) }), version.note].filter(Boolean).join(" · ")}</div>
                    </div>
                    ${
                        version.n !== prompt.version &&
                        html`<button class="button small ghost" onClick=${() => attempt(async () => onRestored((await api(`system-prompts/${prompt.id}/restore`, { n: version.n })).prompt))}>
                            ${t("Restore")}
                        </button>`
                    }
                </div>`,
            )}
        </div>
    </section>`;
}

/**
 * One prompt, new or saved: its name, mode and text, then Save; a saved one also Duplicate, Delete and its versions.
 * Made again for each version (its key), so its fields start from the version shown.
 */
function Editor({ prompt, onSaved, onDeleted, onBack }) {
    const [name, setName] = useState(prompt?.name ?? "");
    const [mode, setMode] = useState(prompt?.mode ?? "base");
    const [text, setText] = useState(prompt?.text ?? "");
    const [note, setNote] = useState("");
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);
    // Said with this editor's prompt: the sheet opens what came back only while this editor is still the one open.
    const done = (next) => onSaved(next, prompt?.id ?? "new");

    const changed = prompt === null ? name.trim() !== "" && text.trim() !== "" : name.trim() !== prompt.name || mode !== prompt.mode || text !== prompt.text;
    const act = (work) =>
        attempt(async () => {
            setBusy(true);

            try {
                await work();
            } finally {
                setBusy(false);
            }
        });
    const save = (event) => {
        event.preventDefault();
        act(async () => {
            const answer =
                prompt === null
                    ? await api("system-prompts", { name, mode, text, note })
                    : await api(`system-prompts/${prompt.id}`, { name, mode, text, note, expect: prompt.version }, { method: "PUT" });

            notify("info", t("Saved {name}, version {n}.", { name: answer.prompt.name, n: answer.prompt.version }));
            done(answer.prompt);
        });
    };
    const duplicate = () =>
        act(async () => {
            const { prompt: copy } = await api(`system-prompts/${prompt.id}/duplicate`, {});

            notify("info", t("Saved a copy as {name}.", { name: copy.name }));
            done(copy);
        });
    const remove = () =>
        act(async () => {
            await api(`system-prompts/${prompt.id}`, undefined, { method: "DELETE" });
            notify("info", t("Deleted {name}.", { name: prompt.name }));
            onDeleted();
        });

    return html`<form class="sp-editor" data-part="saved-prompt-editor" onSubmit=${save}>
        <div class="sp-editor-head">
            <button type="button" class="icon-button" title=${t("Back to the list")} aria-label=${t("Back to the list")} onClick=${onBack}>
                <${Icon} name="back" size=${20} />
            </button>
            <h3>${prompt === null ? t("New prompt") : prompt.name}</h3>
        </div>
        <label class="field">
            <span class="label">${t("Name")}</span>
            <input value=${name} required maxlength="80" data-part="saved-prompt-name" onInput=${(event) => setName(event.currentTarget.value)} />
        </label>
        <div class="segmented system-prompt-modes" role="group" aria-label=${t("What it replaces")}>
            ${[
                ["base", t("Base")],
                ["full", t("Full")],
            ].map(([value, label]) => html`<button type="button" class=${mode === value ? "on" : ""} aria-pressed=${mode === value} data-mode=${value} onClick=${() => setMode(value)}>${label}</button>`)}
        </div>
        <p class="muted small">
            ${mode === "base" ? t("Replaces Pi's own part: the safety rules, tool guides, AGENTS.md and skills stay.") : t("Replaces the whole prompt. Pi keeps only its tools and Instructions for Pi.")}
        </p>
        <div class="field">
            <textarea
                class="mono system-prompt-text"
                rows="14"
                spellcheck="false"
                required
                aria-label=${t("The prompt's text")}
                data-part="saved-prompt-text"
                value=${text}
                onInput=${(event) => setText(event.currentTarget.value)}
            ></textarea>
            <div class="muted small system-prompt-size">${t("{chars} characters · about {tokens} tokens", { chars: formatNumber(text.length), tokens: formatNumber(tokensOf(text)) })}</div>
        </div>
        <input value=${note} maxlength="200" placeholder=${t("What changed (optional)")} aria-label=${t("What changed")} onInput=${(event) => setNote(event.currentTarget.value)} />
        ${
            asking &&
            html`<div class="lib-confirm" role="alertdialog" aria-label=${t("Delete {name}?", { name: prompt.name })} data-part="saved-prompt-delete-card">
                <div>${t("Delete {name}?", { name: prompt.name })}</div>
                <div class="muted small">${t("Its versions go too. Sessions that use a copy of it keep their copy.")}</div>
                <div class="sheet-actions">
                    <button type="button" class="button small ghost" onClick=${() => setAsking(false)}>${t("Keep it")}</button>
                    <button type="button" class="button small danger" data-part="saved-prompt-delete-confirm" disabled=${busy} onClick=${remove}>${t("Delete for good")}</button>
                </div>
            </div>`
        }
        <div class="sheet-actions sp-actions">
            ${
                prompt !== null &&
                html`<button type="button" class="button ghost" data-part="saved-prompt-delete" disabled=${busy} onClick=${() => setAsking(true)}>${t("Delete")}</button>
                    <button type="button" class="button ghost" data-part="saved-prompt-duplicate" disabled=${busy} onClick=${duplicate}>${t("Duplicate")}</button>`
            }
            <button class="button primary" data-part="saved-prompt-save" disabled=${busy || !changed || text.trim() === "" || name.trim() === ""}>${t("Save")}</button>
        </div>
        ${prompt !== null && html`<${Versions} prompt=${prompt} onRestored=${done} />`}
    </form>`;
}

export function SystemPromptsSheet() {
    const [prompts, setPrompts] = useState(null);
    // null: the list; "new": a new one; a number: that one, read whole.
    const [open, setOpen] = useState(null);
    const [prompt, setPrompt] = useState(null);
    // What is open now, for answers that come back after the person moved on: Back pressed while Duplicate was on its
    // way stays on the list, and a prompt opened and left does not take the place of the one opened next (PP-663).
    const openNow = useRef(null);

    openNow.current = open;

    const load = () => attempt(async () => setPrompts((await api("system-prompts")).prompts));

    useEffect(() => {
        load();
    }, []);

    const show = (id) =>
        attempt(async () => {
            setPrompt(null);
            setOpen(id);
            openNow.current = id;

            if (id !== "new") {
                const { prompt: read } = await api(`system-prompts/${id}`);

                if (openNow.current === id) {
                    setPrompt(read);
                }
            }
        });
    /** A prompt saved, copied or restored from the editor of `from`: shown, unless that editor is no longer open. */
    const saved = (next, from) => {
        load();

        if (openNow.current !== from) {
            return;
        }

        setOpen(next.id);
        openNow.current = next.id;
        setPrompt(next);
    };

    return html`<${Sheet} title=${t("System prompts")} onClose=${closeSheet} wide=${true} className="system-prompts-sheet">
        ${
            prompts === null
                ? html`<${Loader} label=${t("Loading")} />`
                : open === null
                  ? html`<p class="muted small">${t("Your own system prompts. A session gets a copy of one in its Menu › System prompt: editing one here later changes no session.")}</p>
                        <div class="sp-list" data-part="saved-prompts">
                            ${prompts.map(
                                (each) => html`<button class="sp-choice" data-part="saved-prompt" data-id=${each.id} onClick=${() => show(each.id)}>
                                    <span class="sp-choice-name"><span>${each.name}</span></span>
                                    <span class="sp-choice-line muted">${line(each)}</span>
                                </button>`,
                            )}
                            ${prompts.length === 0 && html`<p class="muted small">${t("No saved prompts yet. Make one here, or save a session's from its Menu › System prompt.")}</p>`}
                        </div>
                        <div class="sheet-actions">
                            <span class="muted small sp-count">${tn(prompts.length, "{n} prompt", "{n} prompts")}</span>
                            <button class="button primary" data-part="saved-prompt-new" onClick=${() => show("new")}><${Icon} name="plus" size=${16} />${t("New prompt")}</button>
                        </div>`
                  : open !== "new" && prompt === null
                    ? html`<${Loader} label=${t("Loading")} />`
                    : html`<${Editor}
                          key=${`${open}:${prompt?.version ?? 0}`}
                          prompt=${open === "new" ? null : prompt}
                          onSaved=${saved}
                          onBack=${() => {
                              setOpen(null);
                              openNow.current = null;
                              load();
                          }}
                          onDeleted=${() => {
                              setOpen(null);
                              load();
                          }}
                      />`
        }
    <//>`;
}
