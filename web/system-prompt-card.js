// Pi asks before it sets a session's own system prompt (PP-560, `setting_change sessions.systemPrompt`,
// `form: { type: "system-prompt" }`): the text as it will be, whole, and the change from the one it replaces. Only the
// owner gets the words (the server leaves them out for anyone else) and only the owner approves; anyone who can steer
// may deny.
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
    const session = form.title ? t("Session {id}: {title}", { id: form.session, title: form.title }) : t("Session {id}", { id: form.session });

    return html`<div class="approval library-card" data-part="approval" data-system-prompt=${form.after === null ? "clear" : form.after.mode}>
        <div class="approval-head">
            <span class="approval-shield" aria-hidden="true"><${Icon} name=${form.after === null ? "undo" : "pencil"} size=${16} /></span>
            <div class="approval-title">
                <span class="approval-ask">${form.after === null ? t("Give this session Pi's own prompt again?") : t("Change this session's system prompt?")}</span>
                <span class="approval-reason">${t("Pi reads it from its next message, its subagents too. A change drops the prompt cache.")}</span>
            </div>
        </div>
        <dl class="machine-add-facts">
            <dt>${t("Session")}</dt>
            <dd>${session}</dd>
            <dt>${t("Now")}</dt>
            <dd>${summary(form.before)}</dd>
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
                : html`${!owner && html`<div class="muted small">${t("A session's system prompt is the owner's: only they approve this. You can deny it.")}</div>`}
                      <div class="approval-actions">
                          <button class="button deny" disabled=${busy} onClick=${() => answer(false)}>${t("Deny")}</button>
                          ${owner && html`<button class="button primary" disabled=${busy} onClick=${() => answer(true)}>${t("Approve")}</button>`}
                      </div>`
        }
    </div>`;
}
