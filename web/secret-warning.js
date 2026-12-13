// Why a secret's value is not hidden in output, in the person's words (PP-657): Settings › Secrets' rows and form, and
// `secret_request`'s card as a value is typed. The reasons come from web/secret-strength.js, as the server's do.
import { html } from "./ui.js";
import { t } from "./i18n.js";
import { plainReason, SAFE_LENGTH } from "./secret-strength.js";

/** A reason (`short`, `address`, `words`) in words. */
export function unhiddenText(reason) {
    if (reason === "short") {
        return t("Not hidden in output: shorter than {n} characters, so ordinary text may hold it too.", { n: SAFE_LENGTH });
    }

    if (reason === "address") {
        return t("Not hidden in output: it looks like an address (a URL, host or domain), which ordinary output shows too.");
    }

    return t("Not hidden in output: it looks like words or a path, not a random token.");
}

/** The warning for a value being typed (`value`) or a saved secret's reason (`reason`); nothing when it is hidden. */
export function UnhiddenWarning({ value, reason }) {
    const why = reason ?? (value === undefined || value === "" ? undefined : plainReason(value));

    return why === undefined ? null : html`<p class="secret-unhidden small" role="note">${unhiddenText(why)}</p>`;
}
