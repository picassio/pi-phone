// The file viewer: a file's text, an image, or a folder's entries. `FileView` draws it in the Files tile and in the
// file sheet alike.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { mentionText } from "../files.js";
import { highlightLines, langOf } from "../highlight.js";
import { HtmlPreview } from "../rich.js";
import { RunFrame } from "../run-frame.js";
import { actions, attempt, canSteer, closeSheet, insertIntoComposer, notify, store } from "../store.js";
import { downloadFile } from "../download.js";
import {
    copyText,
    fileUrl,
    formatBytes,
    html,
    Icon,
    item,
    Loader,
    Markdown,
    openFile,
    Sheet,
} from "../ui.js";
import { t, tn } from "../i18n.js";

/** How many lines of a file show at first: a long file draws the rest on request. */
const FILE_LINES = 3000;
/** Past this many bytes, a file shows without colors: coloring it would hold up the page. */
const COLOR_BYTES = 256 * 1024;

const isMarkdown = (path) => /\.(md|markdown|mdx)$/i.test(path);
const isPage = (path) => /\.(html?|xhtml)$/i.test(path);

/** A file's lines, colored for its language when it is not too big to. */
function useLines(file, path) {
    return useMemo(() => {
        if (file?.kind !== "text") {
            return { lines: [], colored: null };
        }

        const lines = file.text.replace(/\n$/, "").split("\n");
        const lang = langOf(path);
        const colored =
            lang && file.text.length <= COLOR_BYTES ? highlightLines(lines, lang) : null;

        return { lines, colored };
    }, [file, path]);
}

/**
 * A file of the session, read-only: text with line numbers and colors (Markdown shows rendered too), an image, or a
 * folder to browse, under a bar with its path and the viewer's buttons (copy, mention, preview). `line` scrolls to and
 * marks that line. `onOpen` opens an entry of a folder. `conversationId`: another session's file (PP-742, a card's on
 * the Grid), read through it; left out, the session open here.
 */
export function FileView({ path, line, refresh, onOpen = (entry) => openFile(entry, conversationId), onLoad, conversationId }) {
    const session = conversationId ?? store.state.conversationId;
    const [file, setFile] = useState(null);
    const [error, setError] = useState(null);
    const markdown = isMarkdown(path);
    const page = isPage(path);
    // Word, Excel, and PowerPoint, as OfficeCLI renders them on the server (`/a/office/`), where it runs.
    const office = /\.(docx|xlsx|pptx)$/i.test(path) && store.state.server?.officecli === true;
    const [preview, setPreview] = useState(markdown && line === undefined);
    const [running, setRunning] = useState(false);
    const [all, setAll] = useState(line !== undefined && line > FILE_LINES);
    const body = useRef(null);
    const shownPath = useRef(path);
    const { lines, colored } = useLines(file, file?.path ?? path);
    // The same element while the file and the marked line stay the same: Preact then skips its rows on every update of
    // the app, instead of comparing thousands of them.
    const rows = useMemo(
        () => html`<${FileLines} lines=${lines} colored=${colored} all=${all} line=${line} />`,
        [lines, colored, all, line],
    );

    useEffect(() => {
        let live = true;

        // `refresh` changes each time the same file is asked for again (PP-340): it is read again, and its text stays on
        // screen until the new text arrives; another file shows the loader.
        if (shownPath.current !== path) {
            shownPath.current = path;
            setFile(null);
        }

        setError(null);
        actions.view(path, session).then(
            (each) => {
                if (live) {
                    setFile(each);
                    onLoad?.(each);
                }
            },
            (failure) => {
                if (live) {
                    setFile(null);
                    setError(failure.message);
                }
            },
        );

        return () => {
            live = false;
        };
    }, [path, refresh, session]);
    useEffect(() => {
        setPreview(markdown && line === undefined);
        setRunning(false);
    }, [path, line]);
    useEffect(() => {
        if (file?.kind === "text" && line !== undefined && !preview) {
            body.current
                ?.querySelector(`[data-line="${line}"]`)
                ?.scrollIntoView({ block: "center" });
        }
    }, [file, preview, line]);
    const shown = file?.display ?? path;
    const name = shown.replace(/\/$/, "").split("/").pop() || shown;

    return html`<div class="file-viewer">
        <div class="file-tools">
            <span class="muted small mono file-path" title=${file?.path ?? path}>
                ${shown}
                ${file?.size !== undefined ? ` · ${formatBytes(file.size)}` : ""}
                ${file?.kind === "text" ? ` · ${tn(lines.length, "{n} line", "{n} lines")}` : ""}
            </span>
            <${FileActions}
                file=${file}
                shown=${shown}
                previewable=${markdown || page}
                mentions=${session === store.state.conversationId}
                preview=${preview}
                onPreview=${setPreview}
                running=${page && preview ? running : null}
                onRun=${setRunning}
            />
        </div>
        ${error && html`<p class="muted">${error}</p>`}
        ${!file && !error && html`<${Loader} label=${t("Opening")} />`}
        ${
            file?.kind === "image" &&
            html`<img class="file-image" src=${conversationId === undefined ? fileUrl(file.path) : fileUrl(file.path, conversationId)} alt=${name} />`
        }
        ${
            file?.kind === "binary" &&
            office &&
            html`<iframe
                class="file-office"
                title=${name}
                src=${`a/office/${session}?path=${encodeURIComponent(file.path)}`}
                sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads"
            ></iframe>`
        }
        ${
            file?.kind === "binary" &&
            !office &&
            html`<div class="file-binary">
                <p class="muted">${t("A binary file: nothing to show as text.")}</p>
                <button class="button primary" onClick=${() => downloadSessionFile(file.path, name, session)}>
                    <${Icon} name="download" size=${16} /> ${t("Download {name}", { name })}
                </button>
            </div>`
        }
        ${
            file?.kind === "other" &&
            html`<p class="muted">${t("Not a regular file (a pipe or a device, say): nothing to show.")}</p>`
        }
        ${
            file?.kind === "folder" &&
            html`<div class="group">
                ${file.entries.length === 0 && html`<p class="muted">${t("An empty folder.")}</p>`}
                ${file.entries.map((entry) =>
                    item(
                        html`<span class="file-entry">
                            <${Icon} name=${entry.dir ? "folder" : "file"} size=${16} /> ${entry.name}
                            ${entry.dir ? "/" : ""}
                        </span>`,
                        () => onOpen(`${file.path}/${entry.name}`),
                    ),
                )}
                ${
                    file.truncated &&
                    html`<p class="muted small">
                        ${t("Only the first {n} are listed.", { n: file.entries.length })}
                    </p>`
                }
            </div>`
        }
        ${
            file?.kind === "text" &&
            preview &&
            markdown &&
            html`<${Markdown}
                text=${file.text}
                base=${file.path.replace(/[^/]*$/, "")}
                breaks=${false}
                conversationId=${conversationId}
            />`
        }
        ${
            file?.kind === "text" &&
            preview &&
            page &&
            html`${
                running
                    ? html`<${RunFrame} source=${file.text} title=${name} />`
                    : html`<${HtmlPreview} source=${file.text} title=${name} />`
            }
            <p class="muted small file-note">
                ${t("The files it links to (styles, scripts, images) do not load here.")}
            </p>`
        }
        ${
            file?.kind === "text" &&
            !preview &&
            html`<div class="file-view" ref=${body}>${rows}</div>
            ${
                !all &&
                lines.length > FILE_LINES &&
                html`<button class="link" onClick=${() => setAll(true)}>
                    ${t("Show all {n} lines", { n: lines.length })}
                </button>`
            }`
        }
        ${
            file?.kind === "text" &&
            file.truncated &&
            html`<p class="muted small">
                ${t("Only the first {size} are shown.", { size: formatBytes(file.text.length) })}
            </p>`
        }
    </div>`;
}

/** A file's lines, numbered, colored when there are colors, the first `FILE_LINES` of them unless `all`. */
function FileLines({ lines, colored, all, line }) {
    return (all ? lines : lines.slice(0, FILE_LINES)).map(
        (text, index) =>
            html`<div
                class=${`file-line ${index + 1 === line ? "on" : ""}`}
                data-line=${index + 1}
            >
                <span class="ln">${index + 1}</span>
                ${
                    colored
                        ? html`<span
                              class="lt"
                              dangerouslySetInnerHTML=${{ __html: colored[index] || " " }}
                          ></span>`
                        : html`<span class="lt">${text || " "}</span>`
                }
            </div>`,
    );
}

/**
 * The viewer's buttons: Preview or Source for Markdown and pages, Run for a previewed page (`running` is null where it
 * does not apply), Copy, and @ Mention (`mentions`: the file is of the session open here, whose box it goes in).
 */
function FileActions({ file, shown, previewable, preview, onPreview, running, onRun, mentions }) {
    return html`${
        file?.kind === "text" &&
        running !== null &&
        html`<button
            class=${`button small ${running ? "on" : ""}`}
            title=${running ? t("Stop its scripts") : t("Run its scripts in a sandbox, as an artifact runs: it can reach the internet, not the app")}
            onClick=${() => onRun(!running)}
        >
            ${running ? t("Stop") : t("Run")}
        </button>`
    }
    ${
        file?.kind === "text" &&
        previewable &&
        html`<button class="button small" onClick=${() => onPreview(!preview)}>
            ${preview ? t("Source") : t("Preview")}
        </button>`
    }
    ${
        file?.kind === "text" &&
        html`<button
            class="icon-button"
            title=${t("Copy")}
            aria-label=${t("Copy")}
            onClick=${() => copyText(file.text).then(() => notify("info", t("Copied.")))}
        >
            <${Icon} name="copy" size=${16} />
        </button>`
    }
    ${
        file &&
        mentions &&
        canSteer() &&
        html`<button
            class="button small"
            title=${t("Mention it in the message box")}
            onClick=${() => insertIntoComposer(`${mentionText(shown)} `, [], { inline: true })}
        >
            ${t("@ Mention")}
        </button>`
    }`;
}

/**
 * Save a file of the session's to this device: in the app, to the phone's Downloads; in a browser elsewhere (the laptop),
 * as that browser's download. Here or on the session's machine, as the Files panel's Download does.
 */
export const downloadSessionFile = (path, name, conversationId = store.state.conversationId) =>
    attempt(() => downloadFile(`api/c/${conversationId}/download?path=${encodeURIComponent(path)}`, name));

/** The viewer as a sheet: opened from a path in a reply, a tool card, a mention, or Changes. */
export function FileSheet({ path, line, refresh, conversationId }) {
    const [name, setName] = useState(path.replace(/\/$/, "").split("/").pop() || path);
    const [file, setFile] = useState(null);
    // Any file Pi made or named can be saved: in the app to Downloads, in a browser elsewhere as its download.
    const download =
        file !== null &&
        file.kind !== "folder" &&
        html`<button
            class="icon-button"
            type="button"
            aria-label=${t("Download {name}", { name })}
            title=${t("Download (to Downloads on the phone)")}
            onClick=${() => downloadSessionFile(file.path, name, conversationId)}
        >
            <${Icon} name="download" size=${16} />
        </button>`;

    return html`<${Sheet} title=${name} onClose=${closeSheet} wide=${true} actions=${download || null}>
        <${FileView}
            path=${path}
            line=${line}
            refresh=${refresh}
            conversationId=${conversationId}
            onLoad=${(loaded) => {
                setFile(loaded);
                setName((loaded.display ?? path).replace(/\/$/, "").split("/").pop() || path);
            }}
        />
    <//>`;
}
