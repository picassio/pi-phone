// Extensions: the built-in modules the owner can turn on and off (artifacts, subagents, schedules, plan mode, codemode,
// CI watch, ...), each with its tools, and reload; and the owner's drop-ins from the data folder's `extensions`, with
// why the app refused one.
import { useEffect, useState } from "preact/hooks";
import { leaveSafeMode, moduleTitle, safeMode } from "../extension-ui.js";
import { MadeList } from "../made-card.js";
import { api, attempt, closeSheet, notify, store } from "../store.js";
import { html, Loader, Sheet, Switch } from "../ui.js";
import { t, tx } from "../i18n.js";

/** Safe mode: extensions' browser parts and the theme are off in this tab, after one broke it. */
function SafeMode() {
    if (!safeMode()) {
        return null;
    }

    return html`<div class="setting wrap safe-mode">
        <div class="grow small">${t("Extensions' browser parts are off in this tab, and so is the theme.")}</div>
        <button class="button" onClick=${leaveSafeMode}>${t("Turn them back on")}</button>
    </div>`;
}

/** Why the app refused a drop-in (`Refusal` in `reload.ts`), in the person's language. */
function refusalText(refused) {
    if (refused.kind === "tool-names") {
        return t("Refused: its tools {names} have built-in tools' names, and the built-in ones win. Rename them in the module.", {
            names: refused.names.join(", "),
        });
    }

    if (refused.kind === "extra-usage") {
        return t("Refused: its tools {names} are named mcp_ and one underscore, and Anthropic bills a request offering such a tool as extra usage. Rename them in the module, not starting with mcp_.", {
            names: refused.names.join(", "),
        });
    }

    if (refused.kind === "typebox") {
        return t("Refused: it builds its tool schemas with TypeBox, which pi-phone no longer has since Pi 1.5. Rewrite them with @earendil-works/pi-schema: ask Pi, the Extension builder does it.");
    }

    return refused.missing.length > 0
        ? t("Refused: it added nothing. It needs {members}, which pi-phone does not have yet.", {
              members: refused.missing.map((name) => `host.${name}`).join(", "),
          })
        : t("Refused: it added nothing (it may need host.browser, which pi-phone does not have yet).");
}

/**
 * Add a drop-in from a file (PP-173): a module (.ts) or a .zip holding one, uploaded, checked on the server, and installed
 * switched off. One that would replace a drop-in asks first.
 */
function AddDropIn({ onAdded }) {
    const [adding, setAdding] = useState(false);
    const add = (event) => {
        const file = event.currentTarget.files[0];

        event.currentTarget.value = "";

        if (!file) {
            return;
        }

        const upload = (replace) => api(`extensions/drop-ins?name=${encodeURIComponent(file.name)}${replace ? "&replace=1" : ""}`, file);

        setAdding(true);
        attempt(async () => {
            let result = await upload(false);

            if (!result.installed) {
                if (!confirm(t("{file} is installed already ({what}). Replace it? It is switched off first.", { file: result.file, what: result.replaces.join(", ") }))) {
                    return;
                }

                result = await upload(true);
            }

            onAdded(result);
            notify(
                "info",
                result.leftOut.length > 0
                    ? t("Installed {file}, switched off: turn it on below. Left out: {left}.", { file: result.file, left: result.leftOut.join(", ") })
                    : t("Installed {file}, switched off: turn it on below.", { file: result.file }),
            );
        }).finally(() => setAdding(false));
    };

    return html`<label class=${`button small ghost ${adding ? "disabled" : ""}`}>
        ${adding ? t("Adding…") : t("Add drop-in…")}
        <input type="file" accept=".ts,.zip,application/zip" hidden disabled=${adding} onChange=${add} />
    </label>`;
}

/** Where drop-ins go, and those never loaded because a built-in module has their file's name. The owner's. */
function DropIns({ folder, clashes, onAdded }) {
    return html`<div class="setting wrap drop-ins">
            <div class="grow muted small">
                ${tx("Drop-ins: your own modules, added here as a .ts file or a .zip holding one, load after these, each off until you turn it on. They can use host.ask, host.hide and host.commandEnv; not host.browser yet. Folder: {folder}", {
                    folder: html`<span class="mono">${folder}</span>`,
                })}
            </div>
            <${AddDropIn} onAdded=${onAdded} />
        </div>
        ${(clashes ?? []).map(
            (clash) => html`<div class="error-box small" key=${clash.path}>
                ${tx("{file} is not loaded: a built-in module has its name. Rename the file.", { file: html`<span class="mono">${clash.path}</span>` })}
            </div>`,
        )}`;
}

export function ExtensionsSheet() {
    const owner = store.state.me?.role === "owner";
    const [data, setData] = useState(null);
    const [problem, setProblem] = useState(null);
    const [busy, setBusy] = useState(null);
    // The drop-in whose Remove asks first (PP-372), and whether its data goes too.
    const [removing, setRemoving] = useState(null);
    const [withData, setWithData] = useState(false);
    const remove = (module) => {
        setBusy(module.file);
        attempt(async () => {
            const result = await api(`extensions/${encodeURIComponent(module.file)}${withData ? "?data=1" : ""}`, undefined, { method: "DELETE" });

            setData(result);
            setRemoving(null);
            notify(
                "info",
                result.data.kept
                    ? t("Removed {file}. Its data stays in {folder}.", { file: result.file, folder: result.data.folder })
                    : t("Removed {file}.", { file: result.file }),
            );
        }).finally(() => {
            setBusy(null);
            load();
        });
    };
    const load = () =>
        api("extensions").then(
            (result) => {
                setData(result);
                setProblem(null);
            },
            (error) => setProblem(error.message),
        );

    useEffect(() => {
        load();
    }, []);

    const change = (module, path, body) => {
        setBusy(module.file);
        attempt(async () =>
            setData(await api(`extensions/${encodeURIComponent(module.file)}${path}`, body)),
        ).finally(() => {
            setBusy(null);
            load();
        });
    };

    return html`<${Sheet} title=${t("Extensions")} onClose=${closeSheet} wide=${true}>
        <p class="muted small">
            ${owner
                ? t("Extensions give Pi its tools and checks. A change applies to every session right away and stays after restarts.")
                : t("Extensions give Pi its tools and checks. A change applies to every session right away and stays after restarts. Only the owner can change them.")}
        </p>
        <${SafeMode} />
        ${data?.dropIns && html`<${DropIns} folder=${data.dropIns} clashes=${data.nameClashes} onAdded=${(result) => setData({ modules: result.modules, dropIns: result.dropIns, nameClashes: result.nameClashes })} />`}
        ${problem && html`<div class="error-box">${problem}</div>`}
        ${!data && !problem && html`<${Loader} label=${t("Loading extensions")} />`}
        <${MadeList} />
        ${
            data &&
            html`<div class="sheet-list">
                ${data.modules.map((module) => {
                    const tools = module.extensions.flatMap((extension) => extension.tools);

                    return html`<div class=${`extension ${module.enabled ? "" : "off"}`}>
                        <div class="extension-main">
                            <div class="extension-title">
                                ${moduleTitle(module.title)}
                                ${module.source === "drop-in" && html` <span class="muted small">${t("· drop-in")}</span>`}
                                ${module.source === "bundled" && html` <span class="muted small" data-part="extension-bundled">${t("· comes with pi-phone")}</span>`}
                                ${module.error && html` <span class="warn small">${module.refused ? t("· refused") : t("· failed to load")}</span>`}
                            </div>
                            ${module.summary && html`<div class="muted small">${module.summary}</div>`}
                            ${module.error && html`<div class="error-box small">${module.refused ? refusalText(module.refused) : module.error}</div>`}
                            <div class="muted small mono">
                                ${module.file}
                                ${tools.length > 0 ? t(" · tools: {tools}", { tools: tools.join(", ") }) : ""}
                                ${module.required ? t(" · required") : ""}
                            </div>
                            ${
                                removing === module.file &&
                                html`<div class="extension-remove" data-part="extension-remove">
                                    <span class="small">${t("Remove {file}? It is switched off, and its files go: {files}.", { file: module.file, files: [".ts", ".js", "/"].map((end) => `${module.file.replace(/\.ts$/, "")}${end}`).join(", ") })}</span>
                                    <label class="extension-remove-data small">
                                        <${Switch} on=${withData} label=${t("Also delete its data")} onChange=${() => setWithData(!withData)} />
                                        <span>${withData ? t("Its data in extension-data goes too.") : t("Its data in extension-data stays.")}</span>
                                    </label>
                                    <div class="extension-remove-actions">
                                        <button class="button ghost small" disabled=${busy !== null} onClick=${() => setRemoving(null)}>${t("Cancel")}</button>
                                        <button class="button danger small" disabled=${busy !== null} onClick=${() => remove(module)}>${t("Remove")}</button>
                                    </div>
                                </div>`
                            }
                        </div>
                        <div class="extension-actions">
                            <${Switch}
                                on=${module.enabled}
                                disabled=${!owner || module.required || busy !== null}
                                label=${module.enabled ? t("{title}: on", { title: moduleTitle(module.title) }) : t("{title}: off", { title: moduleTitle(module.title) })}
                                onChange=${() => change(module, "", { enabled: !module.enabled })}
                            />
                            ${
                                owner &&
                                module.enabled &&
                                html`<button
                                    class="link small"
                                    disabled=${busy !== null}
                                    onClick=${() => change(module, "/reload", {})}
                                >
                                    ${t("Reload")}
                                </button>`
                            }
                            ${
                                owner &&
                                module.source === "drop-in" &&
                                removing !== module.file &&
                                html`<button
                                    class="link small danger"
                                    data-part="extension-remove-button"
                                    disabled=${busy !== null}
                                    onClick=${() => {
                                        setWithData(false);
                                        setRemoving(module.file);
                                    }}
                                >
                                    ${t("Remove")}
                                </button>`
                            }
                        </div>
                    </div>`;
                })}
            </div>`
        }
    <//>`;
}
