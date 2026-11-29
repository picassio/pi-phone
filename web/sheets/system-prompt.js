// A session's own system prompt (PP-560, src/server/system-prompt.ts), the owner's alone: Off (Pi's prompt), Base (Pi's
// own part replaced; the safety rules, tool guides, AGENTS.md and skills stay) or Full (the whole prompt replaced). The
// text starts from the session's prompt as its next request sends it, and has no length limit; the sheet says how big
// it is, that a change drops the prompt cache, and when it takes much of the model's window.
import { useEffect, useState } from "preact/hooks";
import { api, attempt, closeSheet, notify, store } from "../store.js";
import { html, Loader, Sheet } from "../ui.js";
import { formatNumber, t } from "../i18n.js";

/** About how many tokens a text is: four characters a token, as Pi's own estimate counts. */
const tokensOf = (text) => Math.ceil(text.length / 4);

/** More than this share of the model's window gets a warning. */
const BIG = 0.3;

export function SystemPromptSheet() {
    const id = store.state.conversationId;
    const window = store.state.view?.agent?.contextWindow;
    const [view, setView] = useState(null);
    const [mode, setMode] = useState(null);
    const [text, setText] = useState("");

    useEffect(() => {
        attempt(async () => {
            const loaded = await api(`c/${id}/system-prompt`);

            setView(loaded);
            setMode(loaded.mode);
            setText(loaded.text ?? loaded.own);
        });
    }, [id]);

    if (view === null) {
        return html`<${Sheet} title=${t("System prompt")} onClose=${closeSheet}><${Loader} label=${t("Loading")} /><//>`;
    }

    /** What the text starts from in a mode, before any edit: the saved text in its own mode, else the session's prompt. */
    const start = (to) => (view.mode === to && view.text !== null ? view.text : to === "full" ? view.whole : view.own);
    const pick = (to) => {
        // An untouched text follows the mode: Pi's own part for Base, the whole prompt for Full.
        if (to !== null && (mode === null || text === start(mode))) {
            setText(start(to));
        }

        setMode(to);
    };
    const changed = mode !== view.mode || (mode !== null && text !== view.text);
    const tokens = tokensOf(text);
    const share = window ? tokens / window : 0;
    const save = () =>
        attempt(async () => {
            await api(`c/${id}/system-prompt`, { override: mode === null ? null : { mode, text } });
            notify("info", mode === null ? t("Pi uses its own prompt here again.") : t("Saved. Pi reads it from the next message."));
            closeSheet();
        });
    const modes = [
        [null, t("Off")],
        ["base", t("Base")],
        ["full", t("Full")],
    ];

    return html`<${Sheet} title=${t("System prompt")} onClose=${closeSheet} wide=${true} className="system-prompt-sheet">
        <p class="muted small">${t("Pi reads this in place of its own prompt in this session and its subagents. Only you can see or change it.")}</p>
        <div class="segmented system-prompt-modes" role="group" aria-label=${t("What it replaces")}>
            ${modes.map(
                ([value, label]) => html`<button class=${mode === value ? "on" : ""} aria-pressed=${mode === value} data-mode=${value ?? "off"} onClick=${() => pick(value)}>${label}</button>`,
            )}
        </div>
        <p class="muted small" data-part="system-prompt-mode">
            ${mode === null
                ? t("Pi uses its own prompt.")
                : mode === "base"
                  ? t("Replaces Pi's own part. Kept as they are: {kept}, and Instructions for Pi.", { kept: view.kept.join(", ") })
                  : t("Replaces the whole prompt. Pi keeps only its tools and Instructions for Pi.")}
        </p>
        ${mode !== null &&
        html`<div class="field">
                <textarea
                    class="mono system-prompt-text"
                    rows="14"
                    spellcheck="false"
                    aria-label=${t("System prompt")}
                    value=${text}
                    onInput=${(event) => setText(event.currentTarget.value)}
                ></textarea>
                <div class="muted small system-prompt-size" data-part="system-prompt-size">
                    ${t("{chars} characters · about {tokens} tokens", { chars: formatNumber(text.length), tokens: formatNumber(tokens) })}
                    ${window ? ` · ${t("{share}% of the model's window", { share: formatNumber(Math.round(share * 100)) })}` : ""}
                </div>
            </div>
            ${share > BIG && html`<p class="warn small" data-part="system-prompt-big">${t("This takes more than 30% of the model's window: less is left for the conversation, and it compacts sooner.")}</p>`}`}
        ${changed && html`<p class="warn small" data-part="system-prompt-cache">${t("A change drops the prompt cache: Pi's next message reads the whole prompt again.")}</p>`}
        <div class="sheet-actions">
            ${mode !== null && text !== start(mode) && html`<button class="button ghost" onClick=${() => setText(mode === "full" ? view.whole : view.own)}>${t("Start from Pi's prompt")}</button>`}
            <button class="button primary" disabled=${!changed || (mode !== null && text.trim() === "")} onClick=${save}>${t("Save")}</button>
        </div>
    <//>`;
}
