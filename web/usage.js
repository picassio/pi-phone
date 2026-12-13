// Subscription accounts' plan limits (src/server/usage-limits.ts), as the Providers sheet, the model menu, and the top bar
// show them: each window's share used, a bar colored by how close it is, and when it resets.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { t, tx } from "./i18n.js";
import { actions, attempt, store } from "./store.js";
import { Choice, html } from "./ui.js";

const SHORT = { "5-hour": "5h", Weekly: "wk", "Weekly Opus": "wk Opus", "Weekly Sonnet": "wk Sonnet", Monthly: "mo", "Premium requests": "premium" };

/**
 * A plan window's name in the person's language: the server names them in English ("5-hour", "Weekly", `usage-limits.ts`
 * and `limits.ts`); one it names otherwise shows as it is.
 */
export function windowName(label) {
    const hours = /^(\d+)-hour$/.exec(label ?? "");

    if (hours !== null) {
        return t("{n}-hour", { n: Number(hours[1]) });
    }

    const names = {
        Weekly: t("Weekly"),
        "Weekly Opus": t("Weekly Opus"),
        "Weekly Sonnet": t("Weekly Sonnet"),
        Monthly: t("Monthly"),
        "Premium requests": t("Premium requests"),
        Window: t("Window"),
    };

    return names[label] ?? label;
}

/**
 * A window's name with the group of models it counts, when the provider has windows per group (Google Antigravity's
 * "Gemini Models", in Google's words): "Gemini Models · Weekly".
 */
export function windowTitle(window) {
    return window.group ? `${window.group} · ${windowName(window.label)}` : windowName(window.label);
}

/** An effort at the end of a per-model window's name: "Gemini 4 Carbon (High)" is High of Gemini 4 Carbon. */
const EFFORT = /^(.*) \(([^()]+)\)$/;

/**
 * The windows to show for an account, and for one of its models when given. A Gemini Enterprise license's windows are
 * per model (`window.model`, src/server/usage-limits.ts): for a model, only its own (a family's model has those of its
 * efforts, named by the effort alone: "High"); for the account, one per family, its fullest, named by the family
 * ("Gemini 4 Carbon"). Other providers' windows are the account's: all of them, as they are.
 */
export function windowsFor(provider, modelId) {
    const windows = store.state.usage[provider]?.windows ?? [];

    if (!windows.some((window) => window.model !== undefined)) {
        return windows;
    }

    if (modelId !== undefined) {
        return windows
            .filter((window) => window.model === undefined || window.model === modelId || window.model.startsWith(`${modelId}-`))
            .map((window) => (window.model === modelId ? window : { ...window, label: EFFORT.exec(window.label)?.[2] ?? window.label }));
    }

    const families = new Map();

    for (const window of windows) {
        const name = EFFORT.exec(window.label)?.[1] ?? window.label;
        const kept = families.get(name);

        if (kept === undefined || window.usedPercent > kept.usedPercent) {
            families.set(name, { ...window, label: name });
        }
    }

    return [...families.values()];
}

/** How close to the limit: under 70% fine, under 90% near, else at it. */
const level = (percent) => (percent >= 90 ? "high" : percent >= 70 ? "near" : "low");

/** When a window resets, in a few words: a time today, a weekday and time within the week, else a date. */
export function resetText(at) {
    if (at === undefined) {
        return "";
    }

    const when = new Date(at);
    const now = new Date();
    const time = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

    if (when.toDateString() === now.toDateString()) {
        return t("resets {time}", { time });
    }

    if (at - now.getTime() < 6 * 86_400_000) {
        return t("resets {day} {time}", { day: when.toLocaleDateString([], { weekday: "short" }), time });
    }

    return t("resets {date}", { date: when.toLocaleDateString([], { day: "numeric", month: "short" }) });
}

/**
 * An account's figures in one short line, "5h 42% · wk 61%", those of one model when given (`windowsFor`); undefined
 * without figures.
 */
export function usageLine(provider, modelId) {
    const usage = store.state.usage[provider];

    if (usage === undefined || usage.windows === undefined) {
        return undefined;
    }

    const windows = windowsFor(provider, modelId);

    if (windows.length === 0) {
        return undefined;
    }

    return windows.map((window) => `${window.group ? `${window.group} ` : ""}${SHORT[window.label] ?? window.label} ${Math.round(window.usedPercent)}%`).join(" · ");
}

/**
 * When an account near its limit can be used again: its fullest window's reset ("resets Fri 09:00"), once that window is
 * 90% used or more (PP-409: a capture failed on an account at its weekly limit); undefined otherwise.
 */
export function usageReset(provider, modelId) {
    const windows = windowsFor(provider, modelId);
    const fullest = windows.reduce((most, window) => (most === undefined || window.usedPercent > most.usedPercent ? window : most), undefined);

    return fullest !== undefined && fullest.usedPercent >= 90 && fullest.resetsAt !== undefined ? resetText(fullest.resetsAt) : undefined;
}

/** The highest share used of an account's windows (one model's when given), for the meter's color. */
export function usagePeak(provider, modelId) {
    const usage = store.state.usage[provider];
    const windows = windowsFor(provider, modelId);

    return usage?.windows === undefined || windows.length === 0 ? undefined : Math.max(...windows.map((window) => window.usedPercent));
}

/** An account's windows as bars (one model's when given, `windowsFor`), or why there are none. */
export function UsageBars({ provider, model }) {
    const usage = store.state.usage[provider];

    if (usage === undefined) {
        return null;
    }

    if (usage.error !== undefined) {
        return html`<div class="muted small usage-error">${usage.error}</div>`;
    }

    return html`<div class="usage-bars">
        ${windowsFor(provider, model).map(
            (window) => html`<div class="usage-window">
                <div class="usage-head small">
                    <span>${windowTitle(window)}</span>
                    <span class="muted">
                        ${t("{n}% used", { n: Math.round(window.usedPercent) })}${window.resetsAt === undefined ? "" : ` · ${resetText(window.resetsAt)}`}${window.detail ? ` · ${window.detail}` : ""}
                    </span>
                </div>
                <div class="usage-track" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(window.usedPercent)} aria-label=${windowTitle(window)}>
                    <div class=${`usage-fill ${level(window.usedPercent)}`} style=${`width:${Math.max(2, window.usedPercent)}%`}></div>
                </div>
            </div>`,
        )}
        ${usage.plan && html`<div class="muted small">${t("{plan} plan", { plan: usage.plan })}</div>`}
    </div>`;
}

/**
 * The top bar's meter for the session's model, when its account has plan limits: the first window's share, colored, and
 * a tap opens every window with its reset, over the conversation, as a pop-up: a tap on the meter, anywhere outside it,
 * or Escape closes it, and another session starts with it closed (`SessionUsage` is keyed by the session).
 */
export function UsageMeter({ provider, model }) {
    const [open, setOpen] = useState(false);
    const box = useRef(null);
    const usage = store.state.usage[provider];

    // As it is drawn, not after the next paint: a tap right after it opens closes it too.
    useLayoutEffect(() => {
        if (!open) {
            return undefined;
        }

        const outside = (event) => {
            if (box.current !== null && !box.current.contains(event.target)) {
                setOpen(false);
            }
        };
        const escape = (event) => {
            if (event.key === "Escape") {
                setOpen(false);
            }
        };

        // Both before the app's own handlers (Escape also stops a run, `ui.js`), which may stop the event.
        document.addEventListener("pointerdown", outside, true);
        window.addEventListener("keydown", escape, true);

        return () => {
            document.removeEventListener("pointerdown", outside, true);
            window.removeEventListener("keydown", escape, true);
        };
    }, [open]);

    // A per-model account's meter is the session model's fullest window (`windowsFor`), another's its first window.
    const windows = windowsFor(provider, model);

    if (usage === undefined || usage.windows === undefined || windows.length === 0) {
        return null;
    }

    const toggle = () => setOpen(!open);
    const first = windows.some((window) => window.model !== undefined) ? windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a)) : windows[0];

    return html`<div class="usage-meter-wrap" ref=${box}>
        <button
            class=${`usage-meter ${level(usagePeak(provider, model))}`}
            aria-expanded=${open ? "true" : "false"}
            title=${t("Plan usage of this session's account")}
            onClick=${toggle}
        >
            ${SHORT[first.label] ?? first.label} ${Math.round(first.usedPercent)}%
        </button>
        ${open && html`<div class="usage-meter-panel"><${UsageBars} provider=${provider} model=${model} /></div>`}
    </div>`;
}

/** The base provider of an account's id (`anthropic~work` is Anthropic's), as src/server/accounts.ts names them. */
const baseOf = (provider) => provider.split("~")[0];

/** An account's name for people: its own, "Default" for the original, or the provider's id when it has no others. */
export const accountName = (provider) =>
    store.state.models.find((model) => model.provider === provider)?.account ?? provider;

/**
 * The other accounts the session's model can move to: the same model, signed in, on another account of its provider
 * (src/server/accounts.ts), with their figures' peak. Least used first.
 */
export function otherAccounts(provider, modelId) {
    if (provider === undefined) {
        return [];
    }

    const seen = new Set();

    return store.state.models
        .filter((model) => model.id === modelId && model.provider !== provider && baseOf(model.provider) === baseOf(provider) && !model.signIn)
        .filter((model) => !seen.has(model.provider) && seen.add(model.provider))
        .map((model) => ({ provider: model.provider, name: model.account ?? model.provider, peak: usagePeak(model.provider) }))
        .sort((a, b) => (a.peak ?? 0) - (b.peak ?? 0));
}

/** Move this session to `provider`'s account, the same model; then, when asked, carry on where it stopped. */
export async function switchAccount(provider, modelId, carryOn = false) {
    await actions.configure({ model: { provider, modelId } });

    if (carryOn) {
        await actions.submit("Continue.");
    }
}

/** Whether a failed request says it hit a plan's limit (Claude's, Codex's, Copilot's, xAI's words for it). */
export const limitError = (text) =>
    /usage limit|rate.?limit|limit reached|reached your|hit your limit|quota|too many requests|\b429\b|UsageLimitExceeded|run out of available resources/i.test(text ?? "");

/**
 * Over the composer, when a window of the session's account is at 90% or more: which, when it resets, and Switch to each
 * other account with the same model. Closed, it stays closed until that window resets.
 */
export function UsageWarning() {
    const { view } = store.state;
    const provider = view.agent?.model?.provider;
    const modelId = view.agent?.model?.modelId;
    const usage = provider === undefined ? undefined : store.state.usage[provider];
    // The session model's windows only, when the account's are per model (`windowsFor`).
    const window = usage?.windows === undefined ? undefined : windowsFor(provider, modelId).filter((each) => each.usedPercent >= 90).sort((a, b) => b.usedPercent - a.usedPercent)[0];
    const key = window === undefined ? "" : `pi-phone.usage-warned:${provider}:${window.label}:${window.resetsAt ?? ""}`;
    const [, redraw] = useState(0);
    // With two or more other accounts: the one picked in the dropdown (the emptiest until another is picked).
    const [picked, setPicked] = useState(null);

    // A limit's account card is up here (PP-135): it says it, and offers the other account.
    if (window === undefined || localStorage.getItem(key) === "1" || (view.limitOffers ?? []).length > 0) {
        return null;
    }

    const others = otherAccounts(provider, modelId);
    const close = () => {
        localStorage.setItem(key, "1");
        redraw((n) => n + 1);
    };

    return html`<div class="watch-bar usage-warning" data-part="usage-warning">
        <span class="grow">
            ${(() => {
                const limit = html`<strong>${t("{account}: {window} limit at {n}%", { account: accountName(provider), window: window.group ? `${window.group} ${windowName(window.label).toLowerCase()}` : windowName(window.label).toLowerCase(), n: Math.round(window.usedPercent) })}</strong>`;

                return window.resetsAt === undefined ? tx("{limit}.", { limit }) : tx("{limit}, {reset}.", { limit, reset: resetText(window.resetsAt) });
            })()}
        </span>
        ${
            // One other account: a link to it. More: a dropdown of them, as the limit card's (emptiest first), and Switch.
            others.length === 1
                ? html`<button class="link small" onClick=${() => attempt(() => switchAccount(others[0].provider, modelId))}>
                      ${others[0].peak === undefined ? t("Switch to {name}", { name: others[0].name }) : t("Switch to {name} ({n}%)", { name: others[0].name, n: Math.round(others[0].peak) })}
                  </button>`
                : others.length > 1 &&
                  (() => {
                      const chosen = others.find((other) => other.provider === picked) ?? others[0];

                      return html`<div class="usage-warning-switch">
                          <${Choice}
                              value=${chosen.provider}
                              label=${t("Account to switch to")}
                              options=${others.map((other) => ({
                                  value: other.provider,
                                  label: other.name,
                                  ...(other.peak === undefined ? {} : { detail: t("{n}% used", { n: Math.round(other.peak) }) }),
                              }))}
                              onChange=${setPicked}
                          />
                          <button class="button small" aria-label=${t("Switch to {name}", { name: chosen.name })} onClick=${() => attempt(() => switchAccount(chosen.provider, modelId))}>
                              ${t("Switch")}
                          </button>
                      </div>`;
                  })()
        }
        <button class="link small" aria-label=${t("Close")} onClick=${close}>${t("Close")}</button>
    </div>`;
}

/** Under a request that failed on its plan's limit: Continue on each other account with the same model. */
export function LimitSwitch({ error }) {
    const { view } = store.state;
    const provider = view.agent?.model?.provider;
    const modelId = view.agent?.model?.modelId;

    if (!limitError(error)) {
        return null;
    }

    const others = otherAccounts(provider, modelId);

    return others.length === 0
        ? null
        : html`<div class="limit-switch">
              ${others.map(
                  (other) => html`<button class="button small" onClick=${() => attempt(() => switchAccount(other.provider, modelId, true))}>
                      ${other.peak === undefined ? t("Continue on {name}", { name: other.name }) : t("Continue on {name} ({n}% used)", { name: other.name, n: Math.round(other.peak) })}
                  </button>`,
              )}
          </div>`;
}
