// A message of the session's earlier history with those around it (PP-651): where a summary's e#id leads when the
// transcript, with the history a jump joins above it, does not reach it (src/server/transcripts.ts, `around`).
import { useEffect, useState } from "preact/hooks";
import { actions, closeSheet } from "../store.js";
import { clockTime, html, Markdown, Sheet, Spinner, replyText, writtenText } from "../ui.js";
import { t } from "../i18n.js";

/** Who an entry is from, as its line starts. */
function speaker(entry) {
    switch (entry.kind) {
        case "user":
            return entry.from ?? t("You");
        case "assistant":
            return "Pi";
        case "toolResult":
            return entry.name;
        case "compaction":
            return t("Summary");
        default:
            return "";
    }
}

/** What an entry says: a message's words, Pi's answer and the tools it called, a tool's output (folded). */
function Body({ entry }) {
    if (entry.kind === "user") {
        return html`<${Markdown} text=${writtenText(entry)} />`;
    }

    if (entry.kind === "assistant") {
        const calls = entry.blocks.filter((block) => block.type === "toolCall").map((block) => block.name);

        return html`${replyText(entry) && html`<${Markdown} text=${replyText(entry)} />`}
        ${calls.length > 0 && html`<div class="muted small mono">${calls.join(" · ")}</div>`}`;
    }

    if (entry.kind === "toolResult") {
        return html`<details>
            <summary class="muted small">${entry.isError ? t("Error") : t("Output")}</summary>
            <pre class="mono small">${entry.text}</pre>
        </details>`;
    }

    if (entry.kind === "compaction") {
        return html`<details><summary class="muted small">${t("Context compacted")}</summary><${Markdown} text=${entry.summary} /></details>`;
    }

    return null;
}

export function AroundSheet({ entryId }) {
    const [entries, setEntries] = useState(null);
    const [error, setError] = useState(null);

    useEffect(() => {
        let live = true;

        actions.around(entryId).then(
            (found) => live && setEntries(found),
            (failed) => live && setError(failed.message),
        );

        return () => {
            live = false;
        };
    }, [entryId]);

    return html`<${Sheet} title=${t("Earlier history · e#{id}", { id: entryId })} onClose=${closeSheet}>
        <p class="muted small">${t("Compacting kept this message: Pi reads it with transcript_read. These are the messages around it.")}</p>
        ${error && html`<p class="error">${error}</p>`}
        ${!error && entries === null && html`<p class="muted"><${Spinner} /> ${t("Loading…")}</p>`}
        ${entries &&
        html`<div class="around" data-part="around">
            ${entries.map(
                (entry) => html`<div class="around-entry" data-entry=${entry.id} data-target=${entry.id === entryId ? "true" : undefined}>
                    <div class="muted small">
                        <span class="mono">e#${entry.id}</span> · ${speaker(entry)}${entry.at ? html` · ${clockTime(new Date(entry.at))}` : ""}
                    </div>
                    <${Body} entry=${entry} />
                </div>`,
            )}
        </div>`}
    <//>`;
}
