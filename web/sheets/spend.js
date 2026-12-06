// Spend: what each session and person cost, and their limits.
import { useEffect, useRef, useState } from "preact/hooks";
import { api, attempt, closeSheet, openSheet, store } from "../store.js";
import { html, Icon, Loader, Sheet } from "../ui.js";
import { t, tn, tx } from "../i18n.js";

// One format for every figure on the sheet (PP-332): the device's grouping, two decimals (four under a cent), tabular
// digits in the CSS; large counts short (21.3M), dates without the year when it is this one.
const money = (amount) => {
    const digits = amount > 0 && amount < 0.01 ? 4 : 2;

    return `$${amount.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};
const count = (n) => n.toLocaleString(undefined, n >= 100_000 ? { notation: "compact", maximumFractionDigits: 1 } : {});
const day = (ms) => new Date(ms).toLocaleDateString(undefined, new Date(ms).getFullYear() === new Date().getFullYear() ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
/** A saving, which may be negative when compacting did not pay. */
const signed = (amount) => (amount < 0 ? `−${money(-amount)}` : money(amount));
const largest = (rows) => rows.reduce((max, row) => Math.max(max, row.spent), 1);

/** A spend limit, and (for the owner) a way to change it. */
function SpendLimit({ budget, editable, save }) {
    const [draft, setDraft] = useState(null);
    const field = useRef(null);
    const change = useRef(null);
    const edited = useRef(false);
    const editing = draft !== null;

    // Into the field as it opens; back to Change as it closes, so the keyboard keeps its place.
    useEffect(() => {
        if (editing) {
            field.current?.focus();
        } else if (edited.current) {
            change.current?.focus();
        }

        edited.current = editing;
    }, [editing]);

    if (draft === null) {
        return html`<span class="muted small">
            ${budget === undefined ? t("no limit") : t("limit {amount}", { amount: money(budget) })}
        </span>
        ${
            editable
                ? html`<button
                    class="link small spend-change"
                    ref=${change}
                    onClick=${() => setDraft(budget === undefined ? "" : String(budget))}
                >
                    ${t("Change")}
                </button>`
                : html`<span class="spend-change" aria-hidden="true"></span>`
        }`;
    }

    const done = (value) =>
        attempt(async () => {
            await save(value);
            setDraft(null);
        });

    return html`<span class="limit-edit">
        $<input type="number" inputmode="decimal" min="0.01" step="0.01" aria-label=${t("Limit in dollars")} ref=${field} value=${draft} onInput=${(event) => setDraft(event.currentTarget.value)} onKeyDown=${(
            event,
        ) => {
            // Esc lets go of the limit, not the whole sheet.
            if (event.key === "Escape") {
                event.stopPropagation();
                setDraft(null);
            }
        }} />
        <button
            class="button small primary"
            disabled=${!(Number(draft) > 0)}
            onClick=${() => done(Number(draft))}
        >
            ${t("Set")}
        </button>
        ${
            budget !== undefined &&
            html`<button class="button small ghost" onClick=${() => done(null)}>${t("No limit")}</button>`
        }
        <button class="icon-button" aria-label=${t("Cancel")} onClick=${() => setDraft(null)}>
            <${Icon} name="close" size=${16} />
        </button>
    </span>`;
}

/** Usage against a limit, or the largest spend in the group when there is no limit. */
function Usage({ row, max }) {
    const percent = Math.min(100, Math.max(0, (row.spent / (row.budget ?? max)) * 100));

    return html`<span
        class=${`spend-usage ${row.budget !== undefined && percent >= 80 ? "warn" : ""}`}
        style=${`--usage:${percent}%`}
        aria-hidden="true"
    ><span></span></span>`;
}

/** What Pi spent, by person and by session, with the owner's limits. */
export function SpendSheet() {
    const owner = store.state.me?.role === "owner";
    const [data, setData] = useState(null);

    useEffect(() => {
        attempt(async () => setData(await api("spend")));
    }, []);
    const save = (target) => async (budget) => setData(await api("spend", { ...target, budget }));
    const peopleMax = largest(data?.people ?? []);
    const sessionsMax = largest(data?.sessions ?? []);

    return html`<${Sheet} title=${t("Spend")} onClose=${closeSheet} wide=${true}>
        ${data === null && html`<${Loader} label=${t("Adding it up")} />`}
        ${
            data?.total !== undefined &&
            html`<p class="spend-total">
                ${tx("Pi spent {amount} on this server so far.", { amount: html`<strong>${money(data.total)}</strong>` }).map((piece) =>
                    typeof piece === "string" ? html`<span>${piece.trim()}</span>` : piece,
                )}
            </p>`
        }
        ${
            data?.wiki &&
            html`<div class="group">
                <div class="group-title">${t("Wiki and documents")}</div>
                <div class="sheet-list">
                    <div class="spend-row">
                        <span class="grow">
                            ${t("Search by meaning and images")}
                            <small class="muted spend-sub">${tn(data.wiki.requests, "{n} request · {tokens} tokens · since {date}", "{n} requests · {tokens} tokens · since {date}", { n: count(data.wiki.requests), tokens: count(data.wiki.tokens), date: day(data.wiki.since) })}</small>
                        </span>
                        <span class="mono">${money(data.wiki.cost)}</span>
                    </div>
                </div>
                <p class="muted small">${t("Indexing pages and each search by meaning (OpenRouter): counted in the total, not in anyone's limit.")}</p>
            </div>`
        }
        ${
            // Voice on the ChatGPT sign-in (PP-190): minutes, counted on the plan, not in dollars.
            data?.voice &&
            html`<div class="group" data-part="spend-voice">
                <div class="group-title">${t("Voice (ChatGPT sign-in)")}</div>
                <div class="sheet-list">
                    <div class="spend-row">
                        <span class="grow">
                            ${t("Calls")}
                            <small class="muted spend-sub">${t("today {today} min · this month {month} min", { today: Math.ceil(data.voice.today.call / 60), month: Math.ceil(data.voice.month.call / 60) })}</small>
                        </span>
                        <span class="mono">${t("{n} min", { n: Math.ceil(data.voice.today.call / 60) })}</span>
                    </div>
                    <div class="spend-row">
                        <span class="grow">
                            ${t("Dictation (Codex)")}
                            <small class="muted spend-sub">${t("today {today} min · this month {month} min", { today: Math.ceil(data.voice.today.dictation / 60), month: Math.ceil(data.voice.month.dictation / 60) })}</small>
                        </span>
                        <span class="mono">${t("{n} min", { n: Math.ceil(data.voice.today.dictation / 60) })}</span>
                    </div>
                    <div class="spend-row">
                        <span class="grow">${t("Daily limit")}</span>
                        <span class="mono">${data.voice.limit === null ? t("none") : t("{n} min", { n: data.voice.limit })}</span>
                        <button class="button small ghost" onClick=${() => openSheet({ type: "voice" })}>${t("Change")}</button>
                    </div>
                </div>
                <p class="muted small">${t("Counted on your ChatGPT plan in minutes, not in the money above. No limit unless you set one.")}</p>
            </div>`
        }
        ${
            // Images on the ChatGPT sign-in (PP-275): a count, as the plan pays; OpenRouter's are in the sessions' spend.
            data?.images &&
            data.images.month > 0 &&
            html`<div class="group" data-part="spend-images">
                <div class="group-title">${t("Images (ChatGPT sign-in)")}</div>
                <div class="sheet-list">
                    <div class="spend-row">
                        <span class="grow">
                            ${t("Images made")}
                            <small class="muted spend-sub">${t("today {today} · this month {month}", { today: count(data.images.today), month: count(data.images.month) })}</small>
                        </span>
                        <span class="mono">${count(data.images.today)}</span>
                    </div>
                </div>
                <p class="muted small">${t("Counted on your ChatGPT plan, not in the money above. Images from OpenRouter are in their session's spend.")}</p>
            </div>`
        }
        ${
            // Self-compactions (PP-473, src/server/self-compact.ts): what each cost, and what it saved against a cold wake-up.
            data?.selfCompactions &&
            html`<div class="group" data-part="spend-self-compactions">
                <div class="group-title">${t("Compacting while waiting")}</div>
                <div class="sheet-list">
                    <div class="spend-row">
                        <span class="grow">
                            ${t("Saved in all")}
                            <small class="muted spend-sub">${tn(data.selfCompactions.count, "{n} compaction · cost {cost}", "{n} compactions · cost {cost}", { n: count(data.selfCompactions.count), cost: money(data.selfCompactions.cost) })}</small>
                        </span>
                        <span class="mono">${signed(data.selfCompactions.saved)}</span>
                    </div>
                    ${data.selfCompactions.recent.map(
                        (each) => html`<div class="spend-row" key=${`${each.session}-${each.entry}`}>
                            <span class="grow">
                                ${each.title}
                                <small class="muted spend-sub">${t("{date} · {before} → {after} tokens · cost {cost}", { date: day(each.at), before: count(each.before), after: count(each.after), cost: money(each.cost) })}</small>
                            </span>
                            <span class="mono">${signed(each.saving)}</span>
                        </div>`,
                    )}
                </div>
                <p class="muted small">${t("Saved: the cache write a wake-up after the prompt cache expired would have cost, less the compaction and the smaller context's own write. Counted in the sessions' spend above.")}</p>
            </div>`
        }
        ${
            // The cache keeper (PP-209, src/server/cache-keeper.ts): warm requests while a tool ran, their cost and saving.
            data?.cacheWarms &&
            html`<div class="group" data-part="spend-cache-warms">
                <div class="group-title">${t("Keeping the cache warm")}</div>
                <div class="sheet-list">
                    <div class="spend-row">
                        <span class="grow">
                            ${t("Saved in all")}
                            <small class="muted spend-sub">${tn(data.cacheWarms.count, "{n} warm request · cost {cost}", "{n} warm requests · cost {cost}", { n: count(data.cacheWarms.count), cost: money(data.cacheWarms.cost) })}</small>
                        </span>
                        <span class="mono">${signed(data.cacheWarms.saved)}</span>
                    </div>
                </div>
                <p class="muted small">${t("Saved: the cache write the next request after a long tool call would have cost, less the warm requests; a tool call whose run went no further counts only their cost. Counted in the sessions' spend above.")}</p>
            </div>`
        }
        <p class="muted small">
            ${t("Spend goes to whoever asked for the work. Past a limit, Pi takes no new messages there, a run that crosses it stops, and subagents' reports wait until it is raised.")}
        </p>
        ${
            data &&
            html`<div class="group">
                <div class="group-title">${t("People")}</div>
                <div class="sheet-list">
                    ${data.people.map(
                        (person) => html`<div class="spend-row" key=${person.id}>
                            <span class="grow">${person.name}</span>
                            <${Usage} row=${person} max=${peopleMax} />
                            <span class="mono">${money(person.spent)}</span>
                            <${SpendLimit}
                                budget=${person.budget}
                                editable=${owner && person.id !== store.state.me?.id}
                                save=${save({ person: person.id })}
                            />
                        </div>`,
                    )}
                </div>
            </div>
            <div class="group">
                <div class="group-title">${t("Sessions")}</div>
                <div class="sheet-list">
                    ${data.sessions.map(
                        (session) => html`<div class="spend-row" key=${session.id}>
                            <span class="grow">${session.title}</span>
                            <${Usage} row=${session} max=${sessionsMax} />
                            <span class="mono">${money(session.spent)}</span>
                            <${SpendLimit}
                                budget=${session.budget}
                                editable=${owner}
                                save=${save({ session: session.id })}
                            />
                        </div>`,
                    )}
                </div>
            </div>`
        }
    <//>`;
}
