// Model providers: signing in and out, the models subagents may use besides their session's own, and the dialog a
// sign-in uses to ask for a code or a key.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { t, tn, tServer, tx } from "../i18n.js";
import { api, attempt, canSteer, closeSheet, closeSignIn, loadUsage, openSheet, roleAllows, signInAnswered, store } from "../store.js";
import { UsageBars } from "../usage.js";
import { html, Icon, item, Loader, Sheet, StateTag, Switch } from "../ui.js";
import { RefreshModels } from "../model-refresh.js";
import { favoriteModels, setModelFavorite } from "../model-favorites.js";
import { CustomProviders } from "./custom-providers.js";

/** How long a run waits for a provider's limit to clear, at most (`limit-gate.ts`, PP-135): hours, 0 is off. */
const LIMIT_WAIT = [0, 1, 6, 12, 24];

/**
 * The owner's choice of how long a run waits for a provider's limit rather than failing: until the provider's own reset,
 * up to this long. And whether the phone hears of a wait of 10 minutes or more.
 */
function LimitWait() {
    const hours = store.state.server?.limitWaitHours;
    const notice = store.state.server?.limitNotice;

    // A server that does not wait for limits sends none.
    if (typeof hours !== "number") {
        return null;
    }

    return html`<div class="limit-wait" data-part="limit-wait">
        <div class="small">${t("Wait for a limit")}</div>
        <p class="muted small">
            ${t("When a provider's limit stops a run, it waits until the provider's reset and goes on by itself, up to this long. A reset further away, billing, or an expired sign-in fails at once, with the reset time.")}
        </p>
        <div class="segmented" role="group" aria-label=${t("How long to wait for a limit")}>
            ${LIMIT_WAIT.map(
                (value) => html`<button class=${hours === value ? "on" : ""} aria-pressed=${hours === value} onClick=${() => attempt(() => api("settings", { limitWaitHours: value }))}>
                    ${value === 0 ? t("Off") : t("{n} h", { n: value })}
                </button>`,
            )}
        </div>
        <div class="limit-wait-notice">
            <span class="small">${t("Tell me when a run waits 10 minutes or more")}</span>
            <${Switch}
                on=${notice !== false}
                disabled=${hours === 0}
                label=${t("Tell me when a run waits 10 minutes or more")}
                onChange=${() => attempt(() => api("settings", { limitNotice: notice === false }))}
            />
        </div>
    </div>`;
}

/** The models for subagents moved to Menu › Subagents (PP-281): a row here leads there. */
function SubagentModels() {
    const allowed = store.state.server?.subagentModels ?? [];

    return html`<div class="subagent-models">
        ${item("Models for subagents", () => openSheet({ type: "subagent-settings" }), allowed.length === 0 ? t("Menu › Subagents") : t("{n} allowed · Menu › Subagents", { n: allowed.length }))}
    </div>`;
}

/** Models past this many get a box to find them by. */
const FAVORITES_SEARCH_AT = 8;

/**
 * The person's favorite models (PP-350): every model they can pick, by provider, each with a star. A star puts the model
 * first in their model picker, and in its Favorites filter; it allows nothing for subagents (Menu › Subagents does).
 * Folded until opened.
 */
function FavoriteModels() {
    const { models } = store.state;
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const starred = new Set(favoriteModels());
    const needle = query.trim().toLowerCase();
    const byProvider = new Map();

    for (const model of models) {
        const spec = `${model.provider}/${model.id}`;

        if (needle === "" || `${spec} ${model.name} ${model.account ?? ""}`.toLowerCase().includes(needle)) {
            byProvider.set(model.provider, [...(byProvider.get(model.provider) ?? []), model]);
        }
    }

    return html`<div class="favorite-models" data-part="favorite-models">
        <button class="list-item" aria-expanded=${open} onClick=${() => setOpen(!open)}>
            <span><${Icon} name="star" size=${16} /> ${t("Favorite models")}</span>
            <span class="muted small">${starred.size === 0 ? t("none yet") : tn(starred.size, "{n} starred", "{n} starred")}</span>
        </button>
        ${
            open &&
            html`<p class="muted small">${t("A star puts a model first in your model picker, and in its Favorites filter. It changes no permission: the models subagents may use are in Menu › Subagents.")}</p>
                ${
                    models.length > FAVORITES_SEARCH_AT &&
                    html`<label class="search">
                        <${Icon} name="search" size=${16} />
                        <input placeholder=${t("Search models")} aria-label=${t("Search models")} value=${query} onInput=${(event) => setQuery(event.currentTarget.value)} />
                    </label>`
                }
                ${models.length === 0 && html`<p class="muted small">${t("No models are available. Add a provider first.")}</p>`}
                ${models.length > 0 && byProvider.size === 0 && html`<p class="muted small">${t("No model matches “{query}”.", { query: query.trim() })}</p>`}
                <div class="favorite-models-list">
                    ${[...byProvider].map(
                        ([provider, list]) => html`<div key=${provider}>
                            <div class="label">${provider}</div>
                            ${list.map((model) => {
                                const spec = `${model.provider}/${model.id}`;
                                const on = starred.has(spec);

                                return html`<div class="favorite-model" key=${spec} data-model=${spec}>
                                    <span class="favorite-model-text">
                                        <span>${model.name}</span>
                                        <span class="muted small mono">${spec}</span>
                                    </span>
                                    <button
                                        class=${`icon-button model-favorite ${on ? "on" : ""}`}
                                        data-part="model-favorite"
                                        aria-pressed=${on}
                                        aria-label=${on ? t("Unstar {name}", { name: model.name }) : t("Star {name}", { name: model.name })}
                                        title=${on ? t("Take it out of your favorites") : t("Add it to your favorites: first in your model picker")}
                                        onClick=${() => setModelFavorite(spec, !on)}
                                    >
                                        <${Icon} name="star" size=${20} />
                                    </button>
                                </div>`;
                            })}
                        </div>`,
                    )}
                </div>`
        }
    </div>`;
}

export function ProvidersSheet() {
    const { me, auth } = store.state;
    const [providers, setProviders] = useState(null);
    const [query, setQuery] = useState("");
    const loginButton = useRef(null);
    const load = () => attempt(async () => setProviders(await api("providers")));

    useEffect(() => {
        load();
    }, [store.state.models]);
    // The plan limits of each signed-in subscription account (src/server/usage-limits.ts), as the sheet opens.
    // The list shows once they and the OpenAI-compatible providers above it are in (PP-336): their bars and rows coming
    // in later moved the rows, so a tap landed on another one.
    const [usageIn, setUsageIn] = useState(false);
    const [customIn, setCustomIn] = useState(false);

    useEffect(() => {
        void loadUsage().then(() => setUsageIn(true));
    }, []);
    useLayoutEffect(() => {
        if (!auth) {
            loginButton.current?.focus();
            loginButton.current = null;
        }
    }, [auth]);
    const owner = me?.role === "owner";
    const settled = providers !== null && usageIn && (customIn || !(owner && roleAllows("providers.custom")));

    const login = (provider, type, button) => {
        loginButton.current = button;

        return attempt(() => api(`providers/${encodeURIComponent(provider.id)}/login`, { type }));
    };

    const logout = (provider) =>
        confirm(
            t("Log out of {name}? Pi uses the same sign-in, so it is signed out too.", { name: provider.name }),
        ) &&
        attempt(async () => {
            await api(`providers/${encodeURIComponent(provider.id)}/logout`, {});
            load();
        });
    const needle = query.trim().toLowerCase();
    const byId = new Map((providers ?? []).map((provider) => [provider.id, provider]));
    // A provider's accounts (accounts.ts) come right after it, by name: the family sorts as its original does.
    const family = (provider) => (provider.account ? (byId.get(provider.account.of) ?? provider) : provider);
    const list = (providers ?? [])
        // The OpenAI-compatible ones the owner added have a part of their own (custom-providers.js).
        .filter((provider) => !provider.custom)
        .filter(
            (provider) =>
                needle === "" ||
                `${provider.id} ${provider.name} ${provider.oauth ?? ""}`.toLowerCase().includes(needle),
        )
        .sort((a, b) => {
            const [x, y] = [family(a), family(b)];

            return (
                Number(Boolean(y.needsSignIn)) - Number(Boolean(x.needsSignIn)) ||
                Number(y.configured) - Number(x.configured) ||
                x.name.localeCompare(y.name) ||
                Number(Boolean(a.account)) - Number(Boolean(b.account)) ||
                a.name.localeCompare(b.name)
            );
        });
    const hasAccounts = (provider) => (providers ?? []).some((each) => each.account?.of === provider.id);
    const [adding, setAdding] = useState(null);
    const [renaming, setRenaming] = useState(null);
    const [name, setName] = useState("");
    const addAccount = (provider) =>
        attempt(async () => {
            await api("accounts", { provider: provider.id, name });
            setAdding(null);
            setName("");
            load();
        });
    const renameAccount = (provider) =>
        attempt(async () => {
            await api(`accounts/${encodeURIComponent(provider.id)}`, { name });
            setRenaming(null);
            setName("");
            load();
        });
    // The team's accounts (PP-69): on the team server, managed there; these call its routes through this pi-phone.
    const [addingTeam, setAddingTeam] = useState(null);
    const addTeamAccount = (provider) =>
        attempt(async () => {
            await api("team-accounts", { provider: provider.id, name });
            setAddingTeam(null);
            setName("");
            load();
        });
    const renameTeamAccount = (provider) =>
        attempt(async () => {
            await api(`team-accounts/${encodeURIComponent(provider.id)}`, { name });
            setRenaming(null);
            setName("");
            load();
        });
    const teamLogin = (provider, type, button) => {
        loginButton.current = button;

        return attempt(() => api(`team-accounts/${encodeURIComponent(provider.id)}/login`, { type, name: provider.name }));
    };
    const teamLogout = (provider) =>
        confirm(t("Sign the team account “{name}” out? Everyone using its models needs another until it is signed in again.", { name: provider.account.name })) &&
        attempt(async () => {
            await api(`team-accounts/${encodeURIComponent(provider.id)}/logout`, {});
            load();
        });
    const removeTeamAccount = (provider) =>
        confirm(t("Remove the team account “{name}”? Its sign-in is deleted, and everyone's sessions on its models need another model.", { name: provider.account.name })) &&
        attempt(async () => {
            await api(`team-accounts/${encodeURIComponent(provider.id)}/remove`, {});
            load();
        });
    const removeAccount = (provider) =>
        confirm(t("Remove the account “{name}”? It is signed out, and sessions on its models need another model.", { name: provider.account.name })) &&
        attempt(async () => {
            await api(`accounts/${encodeURIComponent(provider.id)}/remove`, {});
            load();
        });
    /** The account's name, typed in place: for a new account of `provider`, or a new name for one. */
    const nameField = (onSave, label) => html`<div class="account-name row">
        <input
            autofocus
            aria-label=${label}
            placeholder=${t("Work")}
            maxlength="40"
            value=${name}
            onInput=${(event) => setName(event.currentTarget.value)}
            onKeyDown=${(event) => (event.key === "Enter" ? onSave() : event.key === "Escape" && (setAdding(null), setAddingTeam(null), setRenaming(null)))}
        />
        <button class="button small primary" disabled=${name.trim() === ""} onClick=${onSave}>${t("Save")}</button>
        <button class="button small" onClick=${() => (setAdding(null), setAddingTeam(null), setRenaming(null), setName(""))}>${t("Cancel")}</button>
    </div>`;

    return html`<${Sheet} title=${t("Providers")} onClose=${closeSheet}>
        <p class="muted small">
            ${tx("pi-phone shares Pi's sign-ins ({file}).", { file: html`<span class="mono">~/.pi/agent/auth.json</span>` })} ${owner ? "" : t("Only the owner can change them.")}
        </p>
        <${RefreshModels} />
        ${owner && html`<${LimitWait} />`}
        ${
            owner &&
            html`<${SubagentModels} />`
        }
        ${canSteer() && html`<${FavoriteModels} />`}
        ${store.state.auth && html`<${AuthDialog} inline=${true} />`}
        ${owner && roleAllows("providers.custom") && html`<${CustomProviders} changed=${store.state.models} onLoaded=${() => setCustomIn(true)} />`}
        <label class="search">
            <${Icon} name="search" size=${16} />
            <input
                placeholder=${t("Search providers")}
                value=${query}
                onInput=${(event) => setQuery(event.currentTarget.value)}
            />
        </label>
        ${!settled && html`<${Loader} label=${t("Loading providers")} />`}
        <div class="sheet-list" style=${settled ? "" : "display: none"}>
            ${
                providers !== null &&
                list.length === 0 &&
                needle !== "" &&
                html`<div class="launcher-empty" role="status">
                    <strong>${t("No providers match “{query}”.", { query: query.trim() })}</strong>
                    <button class="button" onClick=${() => setQuery("")}>${t("Clear search")}</button>
                </div>`
            }
            ${list.map(
                (provider) => provider.team ? html`<${TeamRow}
                    provider=${provider}
                    of=${family(provider).name}
                    renaming=${renaming === provider.id}
                    nameField=${nameField}
                    onLogin=${teamLogin}
                    onLogout=${teamLogout}
                    onRename=${() => (setAdding(null), setAddingTeam(null), setName(provider.account.name), setRenaming(provider.id))}
                    onRenamed=${() => renameTeamAccount(provider)}
                    onRemove=${removeTeamAccount}
                />` : html`<div class=${`provider ${provider.account ? "account" : ""} ${provider.account || provider.accounts ? "family" : ""}`}>
                    <div>
                        <div>
                            ${provider.account ? provider.account.name : provider.name}
                            ${!provider.account && hasAccounts(provider) && html` <span class="muted small">· ${t("Default account")}</span>`}
                            ${provider.account && html` <span class="muted small">· ${t("account of {name}", { name: family(provider).name })}</span>`}
                            ${
                                provider.needsSignIn
                                    ? html`<${StateTag} tone="warn" label=${t("Needs sign-in")} />`
                                    : provider.configured && html`<${StateTag} label=${t("Ready")} />`
                            }
                        </div>
                        <div class="muted small">
                            ${
                                provider.piOnly
                                    ? provider.source === "stored"
                                        ? t("Pi's sign-in is stored · pi-phone does not use it")
                                        : t("not offered in pi-phone")
                                    : provider.needsSignIn
                                    ? t("the sign-in expired and could not be renewed: sign in again. Until then, sessions on its models fail, and PiP and subagents on other models do not use them")
                                    : provider.configured
                                      ? provider.label || provider.source
                                          ? t("signed in · {detail}", { detail: provider.label ? provider.label : provider.source })
                                          : t("signed in")
                                      : t("not configured")
                            } · ${t("{n} models", { n: provider.models })}
                        </div>
                        ${
                            provider.needsSignIn &&
                            html`<div class="muted small mono provider-why">${provider.needsSignIn}</div>`
                        }
                        ${
                            // A sign-in Pi holds for Pi alone (PP-645): Google AI Ultra is the only one.
                            provider.piOnly &&
                            html`<div class="small warn provider-pi-only">${t("pi-phone cannot use Pi's Google sign-in. Google approved it for Pi only.")}</div>`
                        }
                        ${provider.configured && html`<${UsageBars} provider=${provider.id} />`}
                        ${isAgy(provider) && html`<${AgyRisk} />`}
                        ${adding === provider.id && nameField(() => addAccount(provider), t("New account's name"))}
                        ${
                            addingTeam === provider.id &&
                            html`${nameField(() => addTeamAccount(provider), t("New team account's name"))}
                                ${
                                    provider.teamAdd === "subscription" &&
                                    html`<p class="pv-team-warn small">
                                        <b>${t("A subscription is licensed to one person.")}</b> ${t("{name}'s plans are for one person's use: sharing one with a team may break its terms, and heavy use can get the account limited. An API key is made for this.", { name: provider.name })}
                                    </p>`
                                }`
                        }
                        ${renaming === provider.id && nameField(() => renameAccount(provider), t("Account's name"))}
                    </div>
                    ${
                        owner &&
                        html`<div class="provider-actions">
                            ${
                                provider.oauth &&
                                html`<button
                                    class="button small"
                                    onClick=${(event) => login(provider, "oauth", event.currentTarget)}
                                >
                                    ${isAgy(provider) ? t("Sign in with Google") : provider.oauth}
                                </button>`
                            }
                            ${
                                provider.apiKey &&
                                html`<button
                                    class="button small"
                                    onClick=${(event) => login(provider, "api_key", event.currentTarget)}
                                >
                                    ${t("API key")}
                                </button>`
                            }
                            ${
                                provider.configured &&
                                provider.source === "stored" &&
                                html`<button
                                    class="button small ghost"
                                    onClick=${() => logout(provider)}
                                >
                                    ${t("Log out")}
                                </button>`
                            }
                            ${
                                provider.accounts &&
                                html`<button class="button small ghost" onClick=${() => (setRenaming(null), setAddingTeam(null), setName(""), setAdding(provider.id))}>
                                    ${t("Add account")}
                                </button>`
                            }
                            ${
                                provider.teamAdd &&
                                html`<button class="button small ghost" onClick=${() => (setRenaming(null), setAdding(null), setName(""), setAddingTeam(provider.id))}>
                                    ${t("Add team account")}
                                </button>`
                            }
                            ${
                                provider.account &&
                                html`<button class="button small ghost" onClick=${() => (setAdding(null), setName(provider.account.name), setRenaming(provider.id))}>${t("Rename")}</button>
                                    <button class="button small ghost" onClick=${() => removeAccount(provider)}>${t("Remove")}</button>`
                            }
                        </div>`
                    }
                </div>`,
            )}
        </div>
    <//>`;
}

/** Google Antigravity, signed in as Google's agy CLI signs in (src/server/antigravity.ts, PP-555). */
const AGY = "google-antigravity";

/** Whether a row is Google Antigravity's: the original account or one more of it (`google-antigravity~<slug>`). */
const isAgy = (provider) => (provider.account?.of ?? provider.id) === AGY;

/** What signing in to Google Antigravity risks, on its row whether signed in or not. */
function AgyRisk() {
    const risk = t("Google's terms forbid third-party clients of Antigravity, and accounts are being suspended for it. A suspension closes Antigravity, Gemini CLI and Code Assist together, with one appeal. Connect only an account you accept to lose.");

    return html`<p class="pv-team-warn small"><b>${t("Google may suspend this account.")}</b> ${risk}</p>`;
}

/**
 * A team account (PP-69): under its provider, like an account of the person's own, marked TEAM. Its sign-in or key is on
 * the team server; someone who manages the team's accounts signs it in, out, renames and removes it here, and "Who can
 * use" opens the team server's Roles. Everyone else sees it without buttons.
 */
function TeamRow({ provider, of, renaming, nameField, onLogin, onLogout, onRename, onRenamed, onRemove }) {
    const { roles, manage } = provider.team;
    const who = roles.length === 0 ? t("no role uses it yet") : t("{roles} can use", { roles: roles.join(", ") });
    const models = provider.models;

    return html`<div class="provider account family pv-team">
        <div>
            <div>
                ${provider.account.name}${" "}
                <span class="pv-team-tag">${t("Team")}</span>${" "}
                <span class="muted small">· ${t("team account of {name}", { name: of })}</span>
                ${provider.configured && html`<${StateTag} label=${t("Ready")} />`}
            </div>
            <div class="muted small">
                ${
                    manage
                        ? provider.configured
                            ? t("signed in · on the team server · {n} models · {who}", { n: models, who })
                            : t("not signed in · on the team server · {n} models · {who}", { n: models, who })
                        : t("from your team · {n} models", { n: models })
                }
            </div>
            ${provider.configured && html`<${UsageBars} provider=${provider.id} />`}
            ${renaming && nameField(onRenamed, t("Team account's name"))}
        </div>
        ${
            manage &&
            html`<div class="provider-actions">
                ${provider.oauth && html`<button class="button small" onClick=${(event) => onLogin(provider, "oauth", event.currentTarget)}>${provider.oauth}</button>`}
                ${provider.apiKey && html`<button class="button small" onClick=${(event) => onLogin(provider, "api_key", event.currentTarget)}>${t("API key")}</button>`}
                ${provider.configured && html`<button class="button small ghost" onClick=${() => onLogout(provider)}>${t("Log out")}</button>`}
                <button class="button small ghost" onClick=${onRename}>${t("Rename")}</button>
                <a class="button small ghost" href="/auth/roles" target="_top">${t("Who can use")}</a>
                <button class="button small ghost" onClick=${() => onRemove(provider)}>${t("Remove")}</button>
            </div>`
        }
    </div>`;
}

/** A provider signs in in place; sign-ins requested elsewhere still get their own dialog. */
function AuthFrame({ title, onClose, inline, focusKey, children }) {
    const ref = useRef(null);
    const close = useRef(onClose);

    close.current = onClose;

    // The first question may arrive after the card mounts. Focus it then, not on every redraw while typing.
    useLayoutEffect(() => {
        if (inline) {
            const card = ref.current?.querySelector(".auth-card");
            const control =
                card?.querySelector(".field input:not(:disabled), .field button:not(:disabled)") ??
                card?.querySelector("a[href], button:not(:disabled)");

            (control ?? ref.current)?.focus({ preventScroll: true });
            ref.current?.scrollIntoView({ block: "nearest" });
        }
    }, [inline, focusKey]);
    useEffect(() => {
        if (!inline) {
            return undefined;
        }

        const escape = (event) => {
            if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
                event.stopImmediatePropagation();
                close.current();
            }
        };

        addEventListener("keydown", escape, true);

        return () => removeEventListener("keydown", escape, true);
    }, [inline]);

    const content = html`<div class="auth-card">${children}</div>`;

    return inline
        ? html`<section class="auth-inline" aria-label=${title} tabindex="-1" ref=${ref}>
            <div class="auth-inline-head">
                <strong>${title}</strong>
                <button class="icon-button" aria-label=${t("Close")} onClick=${onClose}>
                    <${Icon} name="close" size=${16} />
                </button>
            </div>
            ${content}
        </section>`
        : html`<${Sheet} title=${title} onClose=${onClose}>${content}<//>`;
}

export function AuthDialog({ inline = false }) {
    const { auth } = store.state;
    const [value, setValue] = useState("");

    // Each question starts empty, also one that came before the reply to the answer before it.
    useEffect(() => setValue(""), [auth?.flowId, auth?.prompt?.id]);

    if (!auth) {
        return null;
    }

    const answer = (payload) => {
        const { flowId, prompt: asked } = auth;

        if (asked.type === "secret" && payload.value?.trim() === "") {
            return;
        }

        return attempt(async () => {
            await api(`auth/${flowId}/${asked.id}`, payload);
            signInAnswered(flowId, asked.id);
        });
    };

    const close = () => {
        // Stop the sign-in on the server too, also while it waits without a question (an OAuth callback holds a port).
        if (!auth.done) {
            api(`auth/${encodeURIComponent(auth.flowId)}/cancel`, {}).catch(() => {});
        }

        closeSignIn(auth.flowId);
    };

    const prompt = auth.prompt;

    return html`<${AuthFrame}
        title=${t("Sign in: {name}", { name: auth.providerName })}
        onClose=${close}
        inline=${inline}
        focusKey=${`${auth.flowId}:${prompt?.id ?? auth.events.length}`}
    >
        ${(auth.done ? [] : auth.events).map((event) => {
            if (event.type === "auth_url") {
                return html`<div class="auth-event">
                    <a class="button primary wide" href=${event.url} target="_blank" rel="noopener">
                        ${t("Open the sign-in page")}
                    </a>
                    ${event.instructions && html`<p class="muted small">${event.instructions}</p>`}
                </div>`;
            }

            if (event.type === "device_code") {
                return html`<div class="auth-event">
                    <p>
                        ${tx("Enter this code at {link}", {
                            link: html`<a href=${event.verificationUri} target="_blank" rel="noopener">${event.verificationUri}</a>`,
                        })}
                    </p>
                    <div class="code-big">${event.userCode}</div>
                </div>`;
            }

            return html`<p class="muted small">
                ${event.message}
                ${event.links?.map(
                    (link) => html` <a href=${link.url} target="_blank" rel="noopener">
     ${link.label ?? link.url}
 </a>`,
                )}
            </p>`;
        })}
        ${
            prompt &&
            (prompt.type === "select"
                ? html`<div class="field">
                    <div class="label">${prompt.message}</div>
                    ${prompt.options.map(
                        (option) =>
                            html`<button
                                class="list-item auth-option"
                                onClick=${() => answer({ value: option.id })}
                            >
                                <span>${option.label}</span>
                                <span class="muted small">${option.description ?? ""}</span>
                            </button>`,
                    )}
                </div>`
                : html`<div class="field">
                    <div class="label">${prompt.message}</div>
                    <div class="row">
                        <input
                            type=${prompt.type === "secret" ? "password" : "text"}
                            aria-label=${prompt.message}
                            autocomplete="off"
                            placeholder=${prompt.placeholder ?? ""}
                            value=${value}
                            onInput=${(event) => setValue(event.currentTarget.value)}
                            onKeyDown=${(event) => event.key === "Enter" && answer({ value })}
                        />
                        <button
                            class="button primary"
                            disabled=${prompt.type === "secret" && value.trim() === ""}
                            onClick=${() => answer({ value })}
                        >
                            ${t("Continue")}
                        </button>
                    </div>
                </div>`)
        }
        ${!prompt && !auth.done && html`<${Loader} label=${t("Waiting for the provider")} />`}
        ${
            auth.done &&
            !auth.done.ok &&
            html`<div class="error-box">
                ${
                    // A provider's own words for the person, with what to do (a Google Cloud project to set up): shown
                    // whole, in their language; otherwise the step it failed at, with the details beside it.
                    auth.done.error && !auth.done.details
                        ? html`<p class="auth-error" data-part="auth-error">${tServer(auth.done.error)}</p>`
                        : html`<p>${auth.done.details ? auth.done.error : t("Sign-in did not finish. Try again.")}</p>
                              <details>
                                  <summary>${t("Details")}</summary>
                                  <p>${auth.done.details ?? auth.done.error}</p>
                              </details>`
                }
                <button
                    class="button"
                    onClick=${() =>
                        attempt(async () => {
                            await api(`providers/${encodeURIComponent(auth.providerId)}/login`, {
                                type: auth.done.loginType ?? "oauth",
                            });
                            closeSignIn(auth.flowId);
                        })}
                >
                    ${t("Start again")}
                </button>
            </div>`
        }
    <//>`;
}
