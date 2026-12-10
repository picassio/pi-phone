// Pi's browser (src/server/browser/): the run model browser_run decides each step with. The owner's default for every
// session (this session's own model, or one of the Jev models OpenRouter offers, tested with one decision), and the
// session open now can have its own. And what the phone's browser does with a window a page opens (PP-249).
import { useEffect, useState } from "preact/hooks";
import { api, attempt, closeSheet, store } from "../store.js";
import { Choice, html, Loader, Sheet } from "../ui.js";
import { t } from "../i18n.js";

/** The run model in use now, as the default's detail. */
const nowText = (model, names) => (model === "session" ? t("now the session's own model, the setting for every session") : t("now {model}, the setting for every session", { model: names.get(model) ?? model }));

/** A setting's row, as the Appearance sheet draws them: what it is on the left, its control on the right. */
function Row({ title, detail, children }) {
    return html`<div class="setting-row">
        <div class="setting-text">
            <span>${title}</span>
            ${detail && html`<span>${detail}</span>`}
        </div>
        ${children}
    </div>`;
}

/**
 * A run model's row: the app's dropdown, which saves when picked (the session's own model, a Jev model OpenRouter offers,
 * or the default for a session's own), and for a Jev model its cost and a test of one decision.
 */
function RunModelRow({ part, title, value, jev, global = null, onSave }) {
    const [test, setTest] = useState(null);
    const names = new Map((jev?.models ?? []).map((model) => [model.id, model.name]));
    const options = [
        ...(global !== null ? [{ value: "inherit", label: t("Default"), detail: nowText(global, names) }] : []),
        { value: "session", label: t("The session's own model"), detail: t("each session decides with its model") },
        ...(jev?.models ?? []).map((model) => ({ value: model.id, label: model.name, detail: model.id })),
    ];
    const chosen = value ?? "inherit";

    // A Jev model the list no longer has still shows as chosen.
    if (!options.some((option) => option.value === chosen)) {
        options.push({ value: chosen, label: chosen, detail: chosen });
    }

    const used = chosen === "inherit" ? global : chosen;
    const isJev = used !== null && used !== "session";

    return html`<div class="setting-row pb-run" data-part=${part}>
        <div class="field">
            <span>${title}</span>
            <span class="label">${t("Run model")}</span>
            <${Choice}
                label=${t("Run model")}
                value=${chosen}
                options=${options}
                onChange=${(next) => {
                    setTest(null);

                    if (next !== chosen) {
                        onSave(next);
                    }
                }}
            />
            ${jev?.error && html`<span class="small wiki-problem">${jev.error}</span>`}
            ${jev && !jev.error && !jev.signedIn && html`<span class="muted small">${t("Sign in to OpenRouter in Settings › Providers to use Jev.")}</span>`}
            ${
                isJev &&
                html`<span class="muted small">${t("About a second and $0.00003 a step. Needs your OpenRouter sign-in, with TypeSafe allowed in OpenRouter's settings (privacy, allowed providers).")}</span>
                    ${test && html`<span class=${`small ${test.error ? "wiki-problem" : "muted"}`}>${test.error ?? t("It answered {choice} in {ms} ms, for ${cost}.", { choice: test.choice, ms: test.ms, cost: test.cost.toFixed(6) })}</span>`}
                    <div class="sheet-actions">
                        <button
                            class="button small"
                            onClick=${async () => {
                                setTest(null);

                                try {
                                    setTest(await api("browser/run-model/test", { model: used }));
                                } catch (error) {
                                    setTest({ error: error.message });
                                }
                            }}
                        >
                            ${t("Test")}
                        </button>
                    </div>`
            }
        </div>
    </div>`;
}

/** What the phone's browser does with a window a page opens (a sign-in popup): a segmented choice that saves when tapped. */
function PopupsRow() {
    const [popups, setPopups] = useState(null);
    const choices = [
        ["allow", t("Allow")],
        ["ask", t("Ask")],
        ["off", t("Off")],
    ];
    const details = {
        allow: t("A window a page opens, such as a sign-in popup, becomes a tab in front; the page can talk to it."),
        ask: t("You answer a card before a window a page opens becomes a tab."),
        off: t("Pages get no windows: a sign-in that opens one does not work."),
    };

    useEffect(() => {
        void attempt(async () => setPopups((await api("browser/popups")).popups));
    }, []);

    if (popups === null) {
        return html`<${Loader} label=${t("Reading the setting")} />`;
    }

    return html`<div class="sheet-list">
        <${Row} title=${t("Windows pages open")} detail=${details[popups]}>
            <div class="segmented">
                ${choices.map(
                    ([key, label]) =>
                        html`<button
                            class=${popups === key ? "on" : ""}
                            aria-pressed=${popups === key}
                            onClick=${() => key !== popups && attempt(async () => setPopups((await api("browser/popups", { popups: key }, { method: "PUT" })).popups))}
                        >
                            ${label}
                        </button>`,
                )}
            </div>
        <//>
    </div>`;
}

/** What Pi's browser does when a page asks for a permission (PP-376): Deny or Ask, saved when tapped. */
function PermissionsRow() {
    const [mode, setMode] = useState(null);
    const choices = [
        ["deny", t("Deny")],
        ["ask", t("Ask")],
    ];
    const details = {
        deny: t("A page that asks for your location, camera, microphone, notifications or the clipboard is denied, and Pi is told; Pi can ask you to allow one for a site."),
        ask: t("You answer a card when a page asks for your location, camera, microphone, notifications or the clipboard, to allow it for that site."),
    };

    useEffect(() => {
        void attempt(async () => setMode((await api("browser/permissions")).permissions));
    }, []);

    if (mode === null) {
        return html`<${Loader} label=${t("Reading the setting")} />`;
    }

    return html`<div class="sheet-list">
        <${Row} title=${t("Permissions pages ask for")} detail=${details[mode]}>
            <div class="segmented">
                ${choices.map(
                    ([key, label]) =>
                        html`<button
                            class=${mode === key ? "on" : ""}
                            aria-pressed=${mode === key}
                            onClick=${() => key !== mode && attempt(async () => setMode((await api("browser/permissions", { permissions: key }, { method: "PUT" })).permissions))}
                        >
                            ${label}
                        </button>`,
                )}
            </div>
        <//>
    </div>`;
}

/** Whether browser_eval runs scripts that read the page (PP-244): On or Off, saved when tapped. */
function EvalRow() {
    const [on, setOn] = useState(null);
    const choices = [
        [true, t("On")],
        [false, t("Off")],
    ];

    useEffect(() => {
        void attempt(async () => setOn((await api("browser/eval")).eval));
    }, []);

    if (on === null) {
        return html`<${Loader} label=${t("Reading the setting")} />`;
    }

    return html`<div class="sheet-list">
        <${Row}
            title=${t("Scripts that read the page")}
            detail=${on
                ? t("Pi may run a script that reads the page (its colours, fonts and spacing, or what is on it), in a world of its own with no cookies, storage or network, that changes nothing; what you type on a card reads as empty.")
                : t("browser_eval refuses: Pi reads pages only as their controls, text and pictures.")}
        >
            <div class="segmented">
                ${choices.map(
                    ([key, label]) =>
                        html`<button
                            class=${on === key ? "on" : ""}
                            aria-pressed=${on === key}
                            onClick=${() => key !== on && attempt(async () => setOn((await api("browser/eval", { eval: key }, { method: "PUT" })).eval))}
                        >
                            ${label}
                        </button>`,
                )}
            </div>
        <//>
    </div>`;
}

/** The network recorder (PP-635, the setting browser.network): Off (the default) or On, saved when tapped. */
function NetworkRow() {
    const [on, setOn] = useState(null);
    const choices = [
        [true, t("On")],
        [false, t("Off")],
    ];

    useEffect(() => {
        void attempt(async () => setOn((await api("browser/network-recorder")).on));
    }, []);

    if (on === null) {
        return html`<${Loader} label=${t("Reading the setting")} />`;
    }

    return html`<div class="sheet-list">
        <${Row}
            title=${t("Network recorder")}
            detail=${on
                ? t("Each tab keeps a log of the requests its page makes (addresses with sensitive values masked, header names only, no cookies or request bodies), for browser_network and the panel's Network view. A site's bot check may notice it; a tab unread for 10 minutes stops recording.")
                : t("Off: no tab records its requests, and browser_network refuses.")}
        >
            <div class="segmented">
                ${choices.map(
                    ([key, label]) =>
                        html`<button
                            class=${on === key ? "on" : ""}
                            aria-pressed=${on === key}
                            onClick=${() => key !== on && attempt(async () => setOn((await api("browser/network-recorder", { on: key }, { method: "PUT" })).on))}
                        >
                            ${label}
                        </button>`,
                )}
            </div>
        <//>
    </div>`;
}

/** The Chrome relay (PP-636, the setting browser.relay): Off (the default) or On, saved when tapped. */
function RelayRow() {
    const [on, setOn] = useState(null);
    const choices = [
        [true, t("On")],
        [false, t("Off")],
    ];

    useEffect(() => {
        void attempt(async () => setOn((await api("browser/relay")).on));
    }, []);

    if (on === null) {
        return html`<${Loader} label=${t("Reading the setting")} />`;
    }

    return html`<div class="sheet-list">
        <${Row}
            title=${t("Chrome relay")}
            detail=${on
                ? t("Pi's browser may use a tab of your own Chrome on a laptop or VM, without its remote debugging flag: load pi-phone's extension there once (Settings › Machines › Chrome relay). Each use asks you on a card for the tab in front; Stop in the extension takes every tab back.")
                : t("Off: no relay runs, browser_relay refuses, and its machine tool is not offered.")}
        >
            <div class="segmented">
                ${choices.map(
                    ([key, label]) =>
                        html`<button
                            class=${on === key ? "on" : ""}
                            aria-pressed=${on === key}
                            onClick=${() => key !== on && attempt(async () => setOn((await api("browser/relay", { on: key }, { method: "PUT" })).on))}
                        >
                            ${label}
                        </button>`,
                )}
            </div>
        <//>
    </div>`;
}

/** Stealth for Pi's browser, on the phone and machines (PP-619, PP-620, the setting browser.stealth): On or Off, saved when tapped. */
function StealthRow() {
    const [on, setOn] = useState(null);
    const [note, setNote] = useState("");
    const choices = [
        [true, t("On")],
        [false, t("Off")],
    ];

    useEffect(() => {
        void attempt(async () => setOn((await api("browser/stealth")).stealth));
    }, []);

    if (on === null) {
        return html`<${Loader} label=${t("Reading the setting")} />`;
    }

    const save = (key) =>
        attempt(async () => {
            const answer = await api("browser/stealth", { stealth: key }, { method: "PUT" });

            setOn(answer.stealth);
            setNote(answer.note ?? "");
        });

    return html`<div class="sheet-list" data-part="browser-stealth">
        <${Row}
            title=${t("The phone and machines")}
            detail=${on
                ? t("Pages see Pi's browser as a person's Chrome: on the phone, Chrome on Android (no WebView signs, no local address over WebRTC, a finger's taps); on a machine, the computer's own Chrome (no automation flags, its real user agent, mouse, scroll and typing as a hand gives them; a phone size is a narrow window).")
                : t("Off: the phone's browser shows itself as a WebView, and the Chrome Pi's browser starts on a machine shows its automation as it is; a phone size there presents as a phone.")}
        >
            <div class="segmented">
                ${choices.map(
                    ([key, label]) =>
                        html`<button class=${on === key ? "on" : ""} aria-pressed=${on === key} onClick=${() => key !== on && save(key)}>
                            ${label}
                        </button>`,
                )}
            </div>
        <//>
        ${note !== "" && html`<p class="muted small">${note}</p>`}
    </div>`;
}

/** The hosts in a test sites field, as the server keeps them (lower case), to see whether it changed. */
const siteNames = (text) =>
    text
        .toLowerCase()
        .split(/[\s,]+/)
        .filter((name) => name !== "")
        .join(",");

/**
 * The owner's test sites (PP-456, the setting browser.testSites): where browser_run takes Pi's run model without a
 * card, besides the built-in ones. Hosts or *.suffix patterns in a field, saved with Save.
 */
function TestSitesRow() {
    const [saved, setSaved] = useState(null);
    const [text, setText] = useState("");
    const [done, setDone] = useState(false);

    useEffect(() => {
        void attempt(async () => {
            const { sites } = await api("browser/test-sites");

            setSaved(sites);
            setText(sites.join(", "));
        });
    }, []);

    if (saved === null) {
        return html`<${Loader} label=${t("Reading the setting")} />`;
    }

    return html`<div class="sheet-list">
        <div class="setting-row pb-features" data-part="browser-test-sites">
            <div class="field">
                <span>${t("Test sites")}</span>
                <input
                    class="mono"
                    aria-label=${t("Test sites")}
                    value=${text}
                    placeholder="*.ts.net, staging.example.com"
                    spellcheck="false"
                    autocapitalize="off"
                    onInput=${(event) => {
                        setText(event.currentTarget.value);
                        setDone(false);
                    }}
                />
                <span class="muted small">
                    ${t("When Pi picks a run model other than the setting's for one run, a real site's pages go to that model's provider, so you approve it on a card first. Not on a test site: localhost, private addresses, hosts under .test, .local, .localhost, .example, .invalid or .internal, file: pages, and the hosts here (or *.suffix for every host under one), separated by commas.")}
                </span>
                ${done && html`<span class="muted small">${t("Saved.")}</span>`}
                <div class="sheet-actions">
                    <button
                        class="button small"
                        disabled=${siteNames(text) === saved.join(",")}
                        onClick=${() =>
                            attempt(async () => {
                                const { sites } = await api("browser/test-sites", { sites: text }, { method: "PUT" });

                                setSaved(sites);
                                setText(sites.join(", "));
                                setDone(true);
                            })}
                    >
                        ${t("Save")}
                    </button>
                </div>
            </div>
        </div>
    </div>`;
}

/** The names in a features field, as the server keeps them, to see whether it changed. */
const featureNames = (text) => text.split(/[\s,]+/).filter((name) => name !== "").join(",");

/**
 * The Chrome features every Chrome Pi's browser starts on a machine gets (PP-454, the setting browser.chromeFeatures):
 * names in a field, saved with Save; the machines' Chrome starts again with them.
 */
function ChromeFeaturesRow() {
    const [saved, setSaved] = useState(null);
    const [text, setText] = useState("");
    const [done, setDone] = useState(false);

    useEffect(() => {
        void attempt(async () => {
            const { features } = await api("browser/chrome-features");

            setSaved(features);
            setText(features.join(", "));
        });
    }, []);

    if (saved === null) {
        return html`<${Loader} label=${t("Reading the setting")} />`;
    }

    return html`<div class="sheet-list">
        <div class="setting-row pb-features" data-part="browser-chrome-features">
            <div class="field">
                <span>${t("Chrome features")}</span>
                <input
                    class="mono"
                    aria-label=${t("Chrome features")}
                    value=${text}
                    placeholder="CanvasDrawElement"
                    spellcheck="false"
                    autocapitalize="off"
                    onInput=${(event) => {
                        setText(event.currentTarget.value);
                        setDone(false);
                    }}
                />
                <span class="muted small">
                    ${t("Feature names separated by commas, at most 10, given to every Chrome Pi's browser starts on a machine as --enable-features. CanvasDrawElement turns on HTML-in-Canvas. The phone's browser and screenshots use the phone's WebView, which takes none.")}
                </span>
                ${done && html`<span class="muted small">${t("Saved. Each machine's Chrome starts with them at its next use; its open tabs closed, sign-ins stay.")}</span>`}
                <div class="sheet-actions">
                    <button
                        class="button small"
                        disabled=${featureNames(text) === saved.join(",")}
                        onClick=${() =>
                            attempt(async () => {
                                const { features } = await api("browser/chrome-features", { features: text }, { method: "PUT" });

                                setSaved(features);
                                setText(features.join(", "));
                                setDone(true);
                            })}
                    >
                        ${t("Save")}
                    </button>
                </div>
            </div>
        </div>
    </div>`;
}

export function BrowserSheet() {
    const conversation = store.state.view.conversation;
    const id = store.state.conversationId;
    const [global, setGlobal] = useState(null);
    const [own, setOwn] = useState(undefined);
    const [jev, setJev] = useState(null);

    useEffect(() => {
        void attempt(async () => setGlobal((await api("browser/run-model")).model));
        api("browser/jev-models").then(setJev, (error) => setJev({ error: error.message }));

        if (id !== null && conversation?.kind === "session") {
            void attempt(async () => setOwn((await api(`c/${id}/browser-run-model`)).own));
        }
    }, [id]);

    return html`<${Sheet} title=${t("Pi's browser")} onClose=${closeSheet}>
        <p class="muted small">
            ${t("browser_run carries out a goal in Pi's browser on its own, deciding each step with the run model: the session's own model, or Jev, a small, fast decision model. Pi may choose either for one run: Jev is cheaper and faster.")}
        </p>
        <p class="muted small">
            ${t("Each step sends the run model the goal, the values Pi gave (a secret by its name only), the page's address, title and visible text, and its controls with their values: with Jev, to OpenRouter (openrouter.ai) with your OpenRouter key; with the session's model, to its provider. A run clicks and types without asking, on pages you may be signed in to.")}
        </p>
        <p class="muted small">
            ${t("computer_run decides each step of a goal in an app on your computer with the same run model, and sends it the window's title and text (its elements and their values) instead of a page's.")}
        </p>
        <div class="label">${t("Run model")}</div>
        ${
            global === null
                ? html`<${Loader} label=${t("Reading the setting")} />`
                : html`<div class="sheet-list">
                      <${RunModelRow}
                          part="browser-run-every"
                          title=${t("Every session")}
                          value=${global}
                          jev=${jev}
                          onSave=${(model) => attempt(async () => setGlobal((await api("browser/run-model", { model }, { method: "PUT" })).model))}
                      />
                      ${
                          own !== undefined &&
                          html`<${RunModelRow}
                              part="browser-run-session"
                              title=${t("This session")}
                              value=${own}
                              jev=${jev}
                              global=${global}
                              onSave=${(model) => attempt(async () => setOwn((await api(`c/${id}/browser-run-model`, { model })).own))}
                          />`
                      }
                  </div>`
        }
        <div class="label">${t("Test sites")}</div>
        <${TestSitesRow} />
        <div class="label">${t("Windows on the phone")}</div>
        <${PopupsRow} />
        <div class="label">${t("Permissions")}</div>
        <${PermissionsRow} />
        <div class="label">${t("Scripts")}</div>
        <${EvalRow} />
        <div class="label">${t("Network")}</div>
        <${NetworkRow} />
        <div class="label">${t("Chrome relay")}</div>
        <${RelayRow} />
        <div class="label">${t("Stealth")}</div>
        <${StealthRow} />
        <div class="label">${t("Chrome on machines")}</div>
        <${ChromeFeaturesRow} />
    <//>`;
}
