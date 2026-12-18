// Pi asks before it sets a session's own system prompt (PP-560, `setting_change sessions.systemPrompt`,
// `form: { type: "system-prompt" }`): the text as it will be, whole, and the change from the one it replaces. Only the
// owner gets the words (the server leaves them out for anyone else) and only the owner approves; anyone who can steer
// may deny.
//
// The same card saves one of the owner's saved prompts (PP-661, `system_prompt_save`, no `session`): its name, the version
// it replaces, the whole text and the diff, as a skill's card has them.
import { useState } from "preact/hooks";
import { DiffBlock } from "./diff.js";
import { formatNumber, t } from "./i18n.js";
import { actions, attempt, canSteer, store } from "./store.js";
import { html, Icon } from "./ui.js";

/** A prompt in a line: its mode and length, or Pi's own. */
function summary(override) {
    if (override === null) {
        return t("Pi's own prompt");
    }

    const chars = formatNumber(override.text.length);

    return override.mode === "base" ? t("Base, {chars} characters", { chars }) : t("Full, {chars} characters", { chars });
}

export function SystemPromptCard({ approval }) {
    const { me } = store.state;
    const form = approval.form;
    const [busy, setBusy] = useState(false);
    const [whole, setWhole] = useState(form.before === null);
    const owner = me?.role === "owner";
    const answer = (allow) => {
        setBusy(true);
        attempt(() => actions.approve(approval.id, allow)).finally(() => setBusy(false));
    };
    const library = form.session === undefined;
    const session = form.title ? t("Session {id}: {title}", { id: form.session, title: form.title }) : t("Session {id}", { id: form.session });
    const ask = library
        ? form.before === null
            ? t("Save the new system prompt {name}?", { name: form.saved.name })
            : t("Save the system prompt {name}?", { name: form.saved.name })
        : form.after === null
          ? t("Give this session Pi's own prompt again?")
          : t("Change this session's system prompt?");
    const reason = library
        ? form.before === null
            ? t("One of your saved prompts. No session uses it until you choose it in one.")
            : t("Sessions that use a copy of it keep their copy. The old version is kept.")
        : t("Pi reads it from its next message, its subagents too. A change drops the prompt cache.");

    return html`<div class="approval library-card" data-part="approval" data-system-prompt=${form.after === null ? "clear" : form.after.mode} data-saved-prompt=${library ? form.saved.name : undefined}>
        <div class="approval-head">
            <span class="approval-shield" aria-hidden="true"><${Icon} name=${form.after === null ? "undo" : "pencil"} size=${16} /></span>
            <div class="approval-title">
                <span class="approval-ask">${ask}</span>
                <span class="approval-reason">${reason}</span>
            </div>
        </div>
        <dl class="machine-add-facts">
            ${
                library
                    ? html`<dt>${t("Name")}</dt>
                          <dd>${form.saved.rename === undefined ? form.saved.name : t("{name}, renamed {rename}", { name: form.saved.name, rename: form.saved.rename })}</dd>
                          ${form.saved.from !== undefined && html`<dt>${t("Version")}</dt><dd>${t("{n} → a new version", { n: form.saved.from })}</dd>`}
                          ${form.saved.note !== undefined && html`<dt>${t("Note")}</dt><dd>${form.saved.note}</dd>`}`
                    : html`<dt>${t("Session")}</dt>
                          <dd>${session}</dd>
                          ${form.saved !== undefined && html`<dt>${t("Saved prompt")}</dt><dd>${t("A copy of {name}, version {n}", { name: form.saved.name, n: form.saved.version })}</dd>`}`
            }
            ${form.before !== null || !library ? html`<dt>${t("Now")}</dt><dd>${summary(form.before)}</dd>` : null}
            <dt>${t("After")}</dt>
            <dd>${summary(form.after)}</dd>
        </dl>
        ${!owner
            ? html`<div class="muted small">${t("Only the owner sees its words.")}</div>`
            : html`${form.diff !== "" && html`<${DiffBlock} text=${form.diff} />`}
              ${form.after !== null &&
              html`<div class="library-whole">
                  <button type="button" class="library-whole-toggle" aria-expanded=${whole ? "true" : "false"} onClick=${() => setWhole(!whole)}>
                      <${Icon} name="down" size=${16} /><span>${t("Whole text after the change")}</span>
                  </button>
                  ${whole && html`<pre class="output">${form.after.text}</pre>`}
              </div>`}`}
        ${
            !canSteer()
                ? html`<div class="muted small">${t("Waiting for someone who can steer to answer.")}</div>`
                : html`${!owner && html`<div class="muted small">${library ? t("Saved system prompts are the owner's: only they approve this. You can deny it.") : t("A session's system prompt is the owner's: only they approve this. You can deny it.")}</div>`}
                      <div class="approval-actions">
                          <button class="button deny" disabled=${busy} onClick=${() => answer(false)}>${t("Deny")}</button>
                          ${owner && html`<button class="button primary" disabled=${busy} onClick=${() => answer(true)}>${t("Approve")}</button>`}
                      </div>`
        }
    </div>`;
}
