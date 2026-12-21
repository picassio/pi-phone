// Site tools' cards (PP-670, PP-679, src/server/sites/tools.ts, `form: { type: "site" }`): a site's pack (the owner's
// own, with its signers' scripts whole and the tools it brings) or a tool saved whole (with its diff for an edit, what
// it asks the site, its effect, a try's sample), turned on, undone or removed; and the
// QR code a site's app scans to sign in, which the site's answer closes by itself. Approve is the owner's alone; anyone
// who can steer may deny.
import { useState } from "preact/hooks";
import { DiffBlock } from "./diff.js";
import { t } from "./i18n.js";
import { actions, attempt, canSteer, store } from "./store.js";
import { html, Icon } from "./ui.js";

/** What the card asks: whole sentences, so each language can order them. */
function asked(form) {
    switch (form.action) {
        case "pack":
            return form.diff === undefined ? t("Add the site {site}?", { site: form.siteName }) : t("Change the site {site}?", { site: form.siteName });
        case "pack-remove":
            return t("Remove the site {site} and its tools?", { site: form.siteName });
        case "pack-undo":
            return t("Make version {to} of {site}'s pack current?", { to: form.to, site: form.siteName });
        case "tool":
            return form.diff === undefined ? t("Add the site tool {tool}?", { tool: form.tool }) : t("Save a new version of {tool}?", { tool: form.tool });
        case "on":
            return t("Turn on {tool}?", { tool: form.tool });
        case "undo":
            return t("Make version {to} of {tool} current?", { to: form.to, tool: form.tool });
        default:
            return t("Remove {tool}?", { tool: form.tool });
    }
}

/** What Approve does, in a line. */
function reason(form) {
    switch (form.action) {
        case "pack":
            return t("Pi learns and calls its tools in a Chrome and profile of its own for this site. Nothing runs until then.");
        case "pack-remove":
            return t("Its tools and their versions go. Its profile stays on the machine.");
        case "pack-undo":
            return t("Only which version is current changes.");
        case "tool":
            return form.diff === undefined ? t("It replays these requests without a model. It is installed off.") : t("The old version is kept: undo goes back to it.");
        case "on":
            return t("Pi may call it in your sessions.");
        case "undo":
            return t("Only which version is current changes.");
        default:
            return t("Its versions go.");
    }
}

const ICON = { pack: "globe", "pack-undo": "undo", "pack-remove": "trash", tool: "plus", on: "play", undo: "undo", remove: "trash" };

function SiteQrCard({ approval }) {
    const form = approval.form;
    const [busy, setBusy] = useState(false);
    const cancel = () => {
        setBusy(true);
        attempt(() => actions.approve(approval.id, false)).finally(() => setBusy(false));
    };

    return html`<div class="approval library-card site-qr" data-part="approval" data-site=${form.action}>
        <div class="approval-head">
            <span class="approval-shield" aria-hidden="true"><${Icon} name="key" size=${16} /></span>
            <div class="approval-title">
                <span class="approval-ask">${t("Sign in to {site}: scan this code with its app", { site: form.siteName })}</span>
                <span class="approval-reason">${t("Confirm in the app. This card closes by itself once {site} says you are signed in (the code lasts {seconds} s).", { site: form.siteName, seconds: form.seconds })}</span>
            </div>
        </div>
        <img class="site-qr-image" src=${form.image} alt=${t("QR code to sign in to {site}", { site: form.siteName })} width="240" height="240" />
        ${form.where && html`<div class="muted small">${form.where}</div>`}
        ${canSteer() && html`<div class="approval-actions"><button class="button deny" disabled=${busy} onClick=${cancel}>${t("Cancel")}</button></div>`}
    </div>`;
}

export function SiteCard({ approval }) {
    const { me } = store.state;
    const form = approval.form;
    const [busy, setBusy] = useState(false);
    const [whole, setWhole] = useState(false);

    if (form.action === "qr") {
        return html`<${SiteQrCard} approval=${approval} />`;
    }

    const owner = me?.role === "owner";
    const answer = (allow) => {
        setBusy(true);
        attempt(() => actions.approve(approval.id, allow)).finally(() => setBusy(false));
    };
    const approve = { pack: form.diff === undefined ? t("Add") : t("Change"), "pack-undo": t("Go back"), "pack-remove": t("Remove"), tool: t("Save"), on: t("Turn on"), undo: t("Go back"), remove: t("Remove") }[form.action];
    const edit = form.diff !== undefined;

    return html`<div class="approval library-card" data-part="approval" data-site=${form.action}>
        <div class="approval-head">
            <span class="approval-shield" aria-hidden="true"><${Icon} name=${ICON[form.action] ?? "alert"} size=${16} /></span>
            <div class="approval-title">
                <span class="approval-ask">${asked(form)}</span>
                <span class="approval-reason">${reason(form)}</span>
            </div>
        </div>
        <dl class="machine-add-facts">
            <dt>${t("Runs")}</dt>
            <dd>${form.where}</dd>
            ${form.signers?.length > 0 && html`<dt>${t("Signers")}</dt><dd>${form.signers.map((line) => html`<div class="mono small">${line}</div>`)}<div class="muted small">${t("Each is a script of the pack's, shown whole below. It runs in the site's page at each call, never in the app.")}</div></dd>`}
            ${form.effect && html`<dt>${t("Effect")}</dt><dd>${form.effect === "read" ? t("Reads only") : t("Asks you at each call ({effect})", { effect: form.effect })}</dd>`}
            ${form.requests?.length > 0 && html`<dt>${t("Asks the site")}</dt><dd>${form.requests.map((line) => html`<div class="mono small">${line}</div>`)}</dd>`}
            ${form.note && html`<dt>${t("Note")}</dt><dd>${form.note}</dd>`}
        </dl>
        ${form.terms && html`<div class="muted small">${form.terms}</div>`}
        ${form.sample && html`<div class="muted small">${t("Tried once, it gave:")}</div><pre class="output">${form.sample}</pre>`}
        ${edit && html`<${DiffBlock} text=${form.diff} />`}
        ${form.text &&
        (edit
            ? html`<div class="library-whole">
                  <button type="button" class="library-whole-toggle" aria-expanded=${whole ? "true" : "false"} onClick=${() => setWhole(!whole)}>
                      <${Icon} name="down" size=${16} /><span>${t("Whole after the change")}</span>
                  </button>
                  ${whole && html`<pre class="output">${form.text}</pre>`}
              </div>`
            : html`<pre class="output">${form.text}</pre>`)}
        ${
            !canSteer()
                ? html`<div class="muted small">${t("Waiting for someone who can steer to answer.")}</div>`
                : html`${!owner && html`<div class="muted small">${t("Site tools use the owner's accounts: only they approve this. You can deny it.")}</div>`}
                      <div class="approval-actions">
                          <button class="button deny" disabled=${busy} onClick=${() => answer(false)}>${t("Deny")}</button>
                          ${owner && html`<button class="button primary" disabled=${busy} onClick=${() => answer(true)}>${approve}</button>`}
                      </div>`
        }
    </div>`;
}
