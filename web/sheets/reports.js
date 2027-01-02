// Menu › Reports while Pi works (PP-761, src/server/deliver.ts): how a CI watch's report and an async interview's answers
// reach Pi while it is busy. Steer (the default) puts them into the running turn at Pi's next step; queue keeps them
// until the run ends. When Pi is idle they start a turn either way. The owner's, for every session.
import { t } from "../i18n.js";
import { api, attempt, closeSheet, store } from "../store.js";
import { Choice, html, Sheet } from "../ui.js";

/** What is delivered, as the setting names it, with its title. */
const KINDS = [
    { kind: "ciWatch", title: () => t("CI watch reports") },
    { kind: "interview", title: () => t("Async interview answers") },
];

const modes = () => [
    { value: "steer", label: t("Steer"), detail: t("at Pi's next step") },
    { value: "queue", label: t("Queue"), detail: t("after the run ends") },
];

/** The menu's hint: both, in short. */
export function reportsSummary(delivery) {
    const ci = delivery?.ciWatch ?? "steer";
    const interview = delivery?.interview ?? "steer";
    const name = (mode) => (mode === "steer" ? t("Steer") : t("Queue"));

    if (ci === interview) {
        return ci === "steer" ? t("steer, into the running turn") : t("queue, after the run");
    }

    return t("CI: {ci} · interview: {interview}", { ci: name(ci), interview: name(interview) });
}

export function ReportsSheet() {
    const delivery = store.state.server?.delivery ?? {};

    return html`<${Sheet} title=${t("Reports while Pi works")} onClose=${closeSheet}>
        <p class="muted small">
            ${t("A CI watch's report and the answers of an interview Pi asked without waiting can come while Pi is still working. Steer puts them into the running turn, so Pi sees them at its next step and does not work on with old facts. Queue keeps them until the run ends. When Pi is idle, they start a turn either way. Steer is the default.")}
        </p>
        <div class="field" data-part="reports-delivery">
            ${KINDS.map(
                ({ kind, title }) => html`<div class="pp-row reports-row" data-part=${`delivery-${kind}`}>
                    <span>${title()}</span>
                    <div class="pp-choice">
                        <${Choice}
                            label=${title()}
                            value=${delivery[kind] ?? "steer"}
                            options=${modes()}
                            onChange=${(mode) => attempt(() => api("settings", { delivery: { kind, mode } }))}
                        />
                    </div>
                </div>`,
            )}
        </div>
    <//>`;
}
