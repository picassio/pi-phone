// Shared bits: htm binding, markdown, formatting, icons, the bottom sheet, and small controls (switches, menu rows).

import DOMPurify from "dompurify";
import htm from "htm";
import { marked } from "marked";
import { Component, createContext, h } from "preact";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useDragToClose } from "./gestures.js";
import { t } from "./i18n.js";
import { highlight, langOf } from "./highlight.js";
import { drawMath, mathExtension } from "./math.js";
import { machineById, splitPlace } from "./place.js";
import { actions, filesShown, notify, openSheet, store } from "./store.js";

export const html = htm.bind(h);

// ─── Images ──────────────────────────────────────────────────────────────────────

const currentConversation = () => store.state.view.conversation?.id;

/** An image file on the server (absolute, `~/…`, or relative to the session's folder), shown through the app. */
export const fileUrl = (path, conversationId = currentConversation()) =>
    `api/c/${conversationId}/file?path=${encodeURIComponent(path)}`;

/** A video file on the server, played through the app (PP-298): its route answers ranges, as players ask. */
export const videoUrl = (path, conversationId = currentConversation()) =>
    `api/c/${conversationId}/video?path=${encodeURIComponent(path)}`;

/** The `index`th image stored in a message: a pasted image or one a tool returned. */
export const entryImageUrl = (entryId, index, conversationId = currentConversation()) =>
    `api/c/${conversationId}/image/${entryId}/${index}`;

/** The app's own image addresses: a session's files and stored images, and artifacts; from the root or the base. */
const APP_IMAGE = /^\/?(api\/c\/\d+\/(file\?|image\/)|a\/\d+\/)/;

/** Where the browser loads `![alt](src)` from. Web and data URLs stay; paths and file:// URLs point at the server. */
function imageSource(src, conversationId) {
    const value = String(src ?? "").trim();

    if (value === "" || conversationId === undefined || conversationId === null) {
        return value;
    }

    // The app's own images: relative to the page's base (PP-54), also when an older message wrote them from the root.
    if (APP_IMAGE.test(value)) {
        return value.replace(/^\//, "");
    }

    const file = /^file:\/\//i.test(value);
    // A Windows path (C:\shot.png) is not a URL scheme.
    const drive = /^[a-z]:[\\/]/i.test(value);

    if (!file && !drive && /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) {
        return value;
    }

    // file:///C:/shot.png names C:/shot.png.
    let path = file
        ? value.replace(/^file:\/\/(localhost)?/i, "").replace(/^\/([a-z]:)/i, "$1")
        : value;

    try {
        path = decodeURIComponent(path);
    } catch {
        // keep it as written
    }

    return fileUrl(path, conversationId);
}

/** A tappable image thumbnail that opens full screen, or a chip when the image cannot load. */
export function Thumb({ src, alt = t("image"), machine }) {
    const [broken, setBroken] = useState(false);

    // An image kept on a machine (PP-587) that did not load: that machine is not connected, or no longer has it.
    if (broken && machine) {
        const said = t("Image on {machine}, which is not connected", { machine });

        return html`<span class="chip" data-part="image-away" title=${said}><${Icon} name="image" size=${16} /> ${said}</span>`;
    }

    if (broken) {
        return html`<span class="chip" title=${t("This image could not be loaded")}><${Icon} name="image" size=${16} /> ${alt}</span>`;
    }

    return html`<button
        class="thumb"
        type="button"
        onClick=${() => openSheet({ type: "image", src, alt })}
    >
        <img
            src=${src}
            alt=${alt}
            loading="lazy"
            decoding="async"
            onError=${() => setBroken(true)}
        />
    </button>`;
}

// ─── Markdown ──────────────────────────────────────────────────────────────────

// Line breaks are each `Markdown`'s to choose (`breaks`).
marked.setOptions({ gfm: true });

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Text as HTML that shows it as written. */
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => ESCAPES[char]);

/** A fence's language as it may be kept: a short name of safe characters, or nothing. */
const FENCE_NAME = /^[\w+#.-]{1,24}$/;

marked.use(mathExtension);

marked.use({
    renderer: {
        // Task list boxes as characters: the sanitizer drops form controls.
        checkbox: ({ checked }) => (checked ? "☑ " : "☐ "),
        // A code block keeps its language as data (the sanitizer drops classes), for colors and a label.
        code({ text, lang, escaped }) {
            const name = (lang ?? "").trim().split(/\s+/)[0];
            const attribute = FENCE_NAME.test(name) ? ` data-lang="${name}"` : "";

            return `<pre${attribute}><code>${escaped ? text : escapeHtml(text)}</code></pre>\n`;
        },
    },
});

/**
 * Replies are untrusted: a file or page Pi read can steer what it writes. No forms or controls, no media that loads by
 * itself, and no style, class, id, or data hooks that could lay a fake screen over the app: a theme styles
 * `[data-part="approval"]`, and a reply must not wear it. A code block's language is the one data attribute kept.
 */
const PURIFY = {
    FORBID_TAGS: [
        "form",
        "input",
        "button",
        "select",
        "textarea",
        "dialog",
        "style",
        "audio",
        "video",
        "source",
        "track",
        "picture",
    ],
    ALLOW_DATA_ATTR: false,
    // A code block's language, and math's placeholder: its TeX is text KaTeX draws, nothing else.
    ADD_ATTR: ["data-lang", "data-math"],
    // `data-path` is the app's own mark for file paths (`sanitize`): a reply may not set it.
    FORBID_ATTR: [
        "style",
        "class",
        "id",
        "srcset",
        "background",
        "poster",
        "action",
        "formaction",
        "data-path",
    ],
    RETURN_DOM_FRAGMENT: true,
};

/**
 * The app's own sanitizer, with its settings read once (`setConfig`): given them on each call, it reads them again for
 * each reply. Its own instance, so what it is set to and its hooks (below) change nothing for the global one, which
 * `rich.js` and extensions' modules that import `dompurify` use.
 */
const purify = DOMPurify(window);

purify.setConfig(PURIFY);

/** Images the app serves for a conversation (files, stored images, artifacts), or inline data. Nothing else loads. */
const localImage = (src) => APP_IMAGE.test(src) || /^data:image\//i.test(src);

/** The kinds of video `![...](clip.mp4)` plays in the chat: the video route's, without its sound-only ones. */
const VIDEO_FILE = /\.(mp4|webm|mov)$/i;

/** A session file's address (`api/c/<id>/file?path=…`) that names a video: the video route's for it, else null. */
function videoOf(src) {
    const match = /^\/?api\/c\/(\d+)\/file\?path=([^&]*)$/.exec(src);

    if (match === null) {
        return null;
    }

    let path;

    try {
        path = decodeURIComponent(match[2]);
    } catch {
        return null;
    }

    return VIDEO_FILE.test(path) ? { url: videoUrl(path, match[1]), path } : null;
}

/** A player for a video embedded in Markdown, its alt text under it as its caption. */
function videoFigure(video, alt) {
    const figure = document.createElement("figure");
    const player = document.createElement("video");
    const caption = document.createElement("figcaption");

    figure.className = "made-video md-video";
    figure.dataset.part = "md-video";
    player.src = video.url;
    player.controls = true;
    player.playsInline = true;
    player.preload = "metadata";
    player.setAttribute("aria-label", alt || t("Video"));
    caption.className = "muted small";
    caption.textContent = alt || video.path.split("/").slice(-2).join("/");
    figure.append(player, caption);

    return figure;
}

/** Code blocks past this size show without colors: coloring them would hold up the conversation. */
export const COLOR_LIMIT = 200_000;
/** Code blocks longer than this many lines fold to their first lines, once they are written whole. */
const LONG_CODE = 40;

/**
 * What a code block shows besides its code, if anything: `html` (a page, previewed), `svg` (an image), `diff`, or
 * `mermaid` (a diagram), or `openui` (an interactive answer). Its
 * fence names it; a page or an image without a name is known by how it starts.
 */
function richKind(name, source) {
    const lang = name.toLowerCase();

    if (lang === "html" || lang === "htm" || lang === "xhtml") {
        return "html";
    }

    if (lang === "diff" || lang === "patch") {
        return "diff";
    }

    if (lang === "mermaid") {
        return "mermaid";
    }

    if (lang === "openui") {
        return "openui";
    }

    if (
        lang === "svg" ||
        ((lang === "xml" || lang === "") && /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(source))
    ) {
        return "svg";
    }

    if (lang === "" && /^\s*(<!doctype html|<html[\s>])/i.test(source)) {
        return "html";
    }

    return undefined;
}

/**
 * A code block as the app draws it: a bar with its language (or "text") and a copy button above it, its code colored,
 * and a long one folded. A block that shows something besides its code is marked with its kind for `markdownParts`.
 */
function codeBlock(pre, fold) {
    const source = pre.textContent ?? "";
    const name = FENCE_NAME.test(pre.dataset.lang ?? "") ? pre.dataset.lang : "";
    const lang = langOf(name);
    const code = pre.querySelector("code") ?? pre;
    const wrap = document.createElement("div");
    const copy = document.createElement("button");
    const kind = richKind(name, source);

    // The highlighter's output is the source, escaped, in spans of its own: nothing from the reply becomes markup.
    if (lang && source.length <= COLOR_LIMIT) {
        code.innerHTML = highlight(source, lang);
    }

    wrap.className = "code";
    wrap.dataset.part = "code-block";
    copy.className = "copy";
    copy.type = "button";
    copy.dataset.copy = "";
    copy.textContent = t("Copy");
    pre.replaceWith(wrap);

    if (kind) {
        wrap.dataset.kind = kind;
        wrap.dataset.lang = name;
    }

    const head = document.createElement("div");
    const label = document.createElement("span");

    head.className = "code-head";
    head.dataset.part = "code-head";
    label.className = "code-lang";
    label.textContent = name || "text";
    head.append(label, copy);
    wrap.append(head, pre);

    const lines = source.split("\n").length;

    if (fold && lines > LONG_CODE) {
        const more = document.createElement("button");

        wrap.classList.add("long");
        more.className = "code-more";
        more.type = "button";
        more.dataset.more = "";
        more.textContent = t("Show all {n} lines", { n: lines });
        wrap.append(more);
    }
}

/** `e#42`, as a summary cites a source (PP-651): not part of a word, a path or an anchor. */
const CITE = /(?<![\w#/])e#(\d+)\b/g;
const HAS_CITE = /(?<![\w#/])e#\d+\b/;

/**
 * A summary's sources, `e#42`, become links to their messages (PP-651, src/server/compaction-citations.ts): outside code
 * and links, by the DOM, so no text becomes markup. A tap jumps there (`pocket:jump-entry`, chat.js).
 */
function citeLinks(fragment) {
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => (HAS_CITE.test(node.nodeValue ?? "") && !node.parentElement?.closest("code, pre, a") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    const nodes = [];

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push(node);
    }

    for (const node of nodes) {
        const text = node.nodeValue ?? "";
        const parts = document.createDocumentFragment();
        let cursor = 0;

        for (const match of text.matchAll(CITE)) {
            const link = document.createElement("a");

            parts.append(text.slice(cursor, match.index));
            link.className = "cite";
            link.href = `#entry-${match[1]}`;
            link.dataset.entry = match[1];
            link.textContent = match[0];
            parts.append(link);
            cursor = match.index + match[0].length;
        }

        parts.append(text.slice(cursor));
        node.replaceWith(parts);
    }
}

/**
 * Sanitized HTML, changed only through the DOM afterwards: editing the sanitized string could turn text inside an
 * attribute into markup. An image from another site becomes a link, since its address could carry data out the moment
 * it loads, and code blocks are drawn by `codeBlock` (folded when long, if `fold`). Returns the element holding it.
 */
function sanitize(html, fold) {
    const fragment = purify.sanitize(html);

    // `src/app.ts` in a reply opens the file: inline code that is a path, not code blocks.
    // Math's placeholders are not code: `drawMath` draws them.
    for (const code of fragment.querySelectorAll("code:not([data-math])")) {
        // Code in a line of words, for themes; a code block is `code-block`.
        if (!code.closest("pre")) {
            code.dataset.part = "inline-code";
        }

        if (!code.closest("pre, a") && looksLikePath(code.textContent ?? "")) {
            code.dataset.path = code.textContent;
            // Keys open it too (`openFile` below).
            code.tabIndex = 0;
            code.setAttribute("role", "button");
        }
    }

    // Local Markdown links open the same viewer as inline code paths.
    for (const link of fragment.querySelectorAll("a[href]")) {
        const path = linkedPath(link.getAttribute("href") ?? "");

        if (path !== null) {
            link.dataset.path = fromBase(path);
            link.removeAttribute("target");
        }
    }

    citeLinks(fragment);

    for (const pre of fragment.querySelectorAll("pre")) {
        codeBlock(pre, fold);
    }

    for (const image of fragment.querySelectorAll("img")) {
        const src = image.getAttribute("src") ?? "";
        const video = videoOf(src);

        // A session's video embedded as an image plays in the chat (PP-551), through the route that answers ranges.
        if (video !== null) {
            image.replaceWith(videoFigure(video, image.getAttribute("alt") ?? ""));
            continue;
        }

        if (localImage(src)) {
            continue;
        }

        const label = image.getAttribute("alt") || t("image");
        let host;

        try {
            host = /^https?:\/\//i.test(src) ? new URL(src).host : undefined;
        } catch {
            host = undefined;
        }

        // Inside a link already, or not a web address: the label alone.
        if (host === undefined || image.closest("a")) {
            image.replaceWith(iconElement("image", 12), " ", label);
            continue;
        }

        const link = document.createElement("a");

        link.href = src;
        link.append(iconElement("image", 12), " ", label);
        link.title = t("Image from {host}", { host });
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        image.replaceWith(link);
    }

    const holder = document.createElement("div");

    holder.append(fragment);

    return holder;
}

/**
 * The parts of rendered markdown: runs of HTML, and between them the top-level code blocks that show more than code
 * (`{ kind, lang, source, html }`), for `Markdown` to draw with the component `setRichBlock` gave it.
 */
function partsOf(holder) {
    const parts = [];
    let run = "";

    for (const node of holder.childNodes) {
        if (node.nodeType === Node.ELEMENT_NODE && node.matches(".code[data-kind]")) {
            if (run.trim() !== "") {
                parts.push({ html: run });
            }

            run = "";
            parts.push({
                kind: node.dataset.kind,
                lang: node.dataset.lang,
                source: node.querySelector("pre")?.textContent ?? "",
                html: node.outerHTML,
            });
            continue;
        }

        run +=
            node.nodeType === Node.ELEMENT_NODE
                ? node.outerHTML
                : escapeHtml(node.textContent ?? "");
    }

    if (run.trim() !== "" || parts.length === 0) {
        parts.push({ html: run });
    }

    return parts;
}

/** A reply that is a whole HTML page, not in a code block: shown as one, so it can be previewed rather than mangled. */
function fencePage(text) {
    if (!/^\s*(<!doctype html|<html[\s>])/i.test(text)) {
        return text;
    }

    const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
    const fence = "`".repeat(longest + 1);

    return `${fence}html\n${text.trim()}\n${fence}`;
}

/** The conversation whose markdown is being sanitized, for image paths relative to its folder. */
let rendering = null;

/**
 * An element's attribute as the sanitizer reads it next. Before any of its checks (the URL check too), and before the
 * attributes are read: a hook on each attribute would make it copy its lists of allowed names on each call.
 */
function rewrite(node, name, change) {
    const value = node.getAttribute(name);

    if (value !== null) {
        const next = change(value.trim());

        if (next !== value) {
            node.setAttribute(name, next);
        }
    }
}

purify.addHook("beforeSanitizeAttributes", (node) => {
    // Before the URL check, so file:// and plain paths become app URLs instead of being dropped.
    if (node.nodeName === "IMG") {
        rewrite(node, "src", (src) => imageSource(src, rendering));
    } else if (node.nodeName === "A") {
        // `app.ts:42` looks like a URL scheme to the sanitizer; `./app.ts:42` is the same local file.
        rewrite(node, "href", (href) =>
            /^[a-z][a-z0-9+.-]*:/i.test(href) && linkedPath(href) !== null ? `./${href}` : href,
        );
    }
});

purify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
    } else if (node.tagName === "IMG") {
        node.setAttribute("loading", "lazy");
        node.setAttribute("decoding", "async");
    }
});

const markdownCache = new Map();

const MARKDOWN_CACHE = 500;

/**
 * Markdown as sanitized parts (`partsOf`). Cached, least recently used out first: a transcript renders its rows in
 * order, and evicting the oldest insert would miss on every row once a thread outgrew the cache. Text still changing
 * (`cache` false) is not kept, and its long code blocks are not folded while they grow. With `breaks`, a single line
 * break is a new line rather than a space.
 */
/**
 * `[[page]]` and `[[page|label]]`, as the wiki (pi-para) writes them, as links to `#wiki:page`: the Wiki page opens
 * them (`extensions/para-web`). Outside code, and only for names a page can have (letters, digits, dashes, a category
 * before a slash), so a shell's `[[ -f x ]]` stays as it is.
 */
function wikilinks(text) {
    if (!text.includes("[[")) {
        return text;
    }

    return text
        .split(/(```[\s\S]*?```|`[^`\n]*`)/)
        .map((part, index) =>
            index % 2 === 1
                ? part
                : part.replace(/\[\[([a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)?)(?:\|([^\]\n]+))?\]\]/gi, (_whole, target, label) =>
                      `[${(label ?? target).trim()}](#wiki:${encodeURIComponent(target)})`,
                  ),
        )
        .join("");
}

function markdownParts(
    text,
    conversationId = currentConversation(),
    cache = true,
    base = null,
    breaks = true,
) {
    const key = `${conversationId ?? ""}\u0000${base ?? ""}\u0000${breaks ? "br" : ""}\u0000${text}`;
    let out = markdownCache.get(key);

    if (out !== undefined) {
        markdownCache.delete(key);
        markdownCache.set(key, out);

        return out;
    }

    out = renderParts(wikilinks(fencePage(text)), conversationId, base, breaks, cache);

    if (cache) {
        if (markdownCache.size >= MARKDOWN_CACHE) {
            markdownCache.delete(markdownCache.keys().next().value);
        }

        markdownCache.set(key, out);
    }

    return out;
}

/** Markdown parsed, sanitized, and split into parts (`partsOf`), for the conversation and folder given. */
function renderParts(text, conversationId, base, breaks, fold) {
    rendering = conversationId ?? null;
    linkBase = base;

    try {
        return partsOf(sanitize(marked.parse(text, { async: false, breaks }), fold));
    } finally {
        rendering = null;
        linkBase = null;
    }
}

/**
 * Markdown still growing, as parts: each top-level block (a paragraph, a list, a code block) drawn on its own, and kept
 * in `kept` from one update to the next, so an update draws again only the blocks that changed, mostly the last. The
 * blocks are found again in the whole text each time (block level only, which is quick), so a block that a later line
 * turns into another (a paragraph into a heading, a list that goes on) is drawn as it is now. A reference link whose
 * definition is in another block shows as written until the text is whole. Returns `{ key, parts }` for each block.
 */
function liveBlocks(text, conversationId, base, breaks, kept) {
    const blocks = new marked.Lexer(marked.defaults)
        .blockTokens(text.replace(/\r\n|\r/g, "\n"), [])
        .filter((token) => token.type !== "space");
    const next = new Map();
    const out = blocks.map((token, index) => {
        const parts =
            next.get(token.raw) ??
            kept.get(token.raw) ??
            renderParts(wikilinks(token.raw), conversationId, base, breaks, false);

        next.set(token.raw, parts);

        return { key: index, parts };
    });

    kept.clear();

    for (const [raw, parts] of next) {
        kept.set(raw, parts);
    }

    return out;
}

/** What draws a code block that shows more than code (`rich.js`), given once at load: ui.js does not import it. */
let RichBlock = null;

export function setRichBlock(component) {
    RichBlock = component;
}

/**
 * Rendered markdown. `cache={false}` for text that is still changing, such as a streaming answer: its pages, images, and
 * diffs show as code until it is whole. A single line break is a new line, as Pi's terminal shows a reply and GitHub a
 * comment; `breaks={false}` for a Markdown file, where it is a space, as GitHub shows the file (hard-wrapped prose
 * stays one paragraph).
 */
export function Markdown({
    text,
    class: className = "",
    cache = true,
    base = null,
    breaks = true,
    conversationId = currentConversation(),
}) {
    const live = useRef(null);
    const root = useRef(null);

    // After every render: what changed may hold new math (a reply still being written, say). Before the live branch's
    // return, so both ways draw run the same hooks.
    useLayoutEffect(() => drawMath(root.current));

    // Growing text, block by block (`liveBlocks`); a whole page is fenced as one block (`fencePage`), as before.
    if (!cache && fencePage(text) === text) {
        const settings = `${conversationId ?? ""}\u0000${base ?? ""}\u0000${breaks}`;

        if (live.current?.settings !== settings) {
            live.current = { settings, kept: new Map() };
        }

        const blocks = liveBlocks(text, conversationId, base, breaks, live.current.kept);

        return html`<div ref=${root} class=${`md ${className}`} data-conversation=${conversationId ?? undefined}>
            ${blocks.flatMap(({ key, parts }) =>
                parts
                    .filter((part) => part.kind !== undefined || part.html.trim() !== "")
                    .map((part, index) => drawPart(part, `${key}.${index}`, true)),
            )}
        </div>`;
    }

    live.current = null;
    const parts = markdownParts(text, conversationId, cache, base, breaks);

    if (parts.length === 1 && parts[0].kind === undefined) {
        return html`<div
            ref=${root}
            class=${`md ${className}`}
            data-conversation=${conversationId ?? undefined}
            dangerouslySetInnerHTML=${{ __html: parts[0].html }}
        ></div>`;
    }

    return html`<div ref=${root} class=${`md ${className}`} data-conversation=${conversationId ?? undefined}>
        ${parts.map((part, index) => drawPart(part, index, !cache))}
    </div>`;
}

/** One part of rendered markdown (`partsOf`): a run of HTML, or a code block that shows more than code. */
const drawPart = (part, key, streaming) =>
    part.kind === undefined || RichBlock === null
        ? html`<div
              key=${key}
              class="md-part"
              dangerouslySetInnerHTML=${{ __html: part.html }}
          ></div>`
        : html`<${RichBlock} key=${key} ...${part} streaming=${streaming} />`;

/** File types common enough that `name.ext` alone is surely a file, not code like `store.state`. */
const FILE_TYPES = new Set(
    "ts tsx js jsx mjs cjs json jsonc md mdx txt css scss html htm py rs go java kt rb php cs c h cc cpp hpp swift sh bash zsh fish yml yaml toml ini cfg conf env lock sql xml svg png jpg jpeg gif webp pdf vue svelte astro lua zig dart ex exs erl hs ml nix gradle csv log diff patch".split(
        " ",
    ),
);

/**
 * Whether inline code names a file: `src/app.ts`, `./run.sh`, `~/notes.md`, `app.ts:42`, `package.json`. A path with
 * folders needs an extension of some kind; a bare name needs a common one.
 */
function looksLikePath(text) {
    if (text.length > 300) {
        return false;
    }

    // Anchored at home, the top, or here: `~/.bashrc`, `/etc/hosts`, `./run`.
    if (
        /^(?:~|\.{1,2}|)\/[\w@.+-]+(?:\/[\w@.+-]+)*(?::\d+(?:-\d+)?)?$/.test(text) &&
        text !== "/"
    ) {
        return true;
    }

    if (/^(?:Makefile|Dockerfile|LICENSE|\.gitignore|\.env(?:\.\w+)?)$/.test(text)) {
        return true;
    }

    const match =
        /^((?:[\w@.+-]+\/)*)([\w@+-][\w@.+-]*\.([A-Za-z0-9]{1,10}))(?::\d+(?:-\d+)?)?$/.exec(text);

    return match !== null && (match[1] !== "" || FILE_TYPES.has(match[3].toLowerCase()));
}

/** A local file link, using the same path recognition as inline code. App routes and URL schemes stay links. */
function linkedPath(href) {
    // A place in a page, such as a wiki link (`#wiki:page`): never a file.
    if (href.startsWith("#")) {
        return null;
    }

    let path;

    try {
        path = decodeURIComponent(href);
    } catch {
        return null;
    }

    const withoutLine = path.replace(/:\d+(?:-\d+)?$/, "");

    if (
        /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(withoutLine) ||
        /^\/(?:api|a|s|login|join|share)(?:\/|[?#]|$)/.test(path)
    ) {
        return null;
    }

    return looksLikePath(path) ? path : null;
}

/** The folder of the Markdown file being rendered (`Markdown`'s `base`): its relative links name its neighbors. */
let linkBase = null;

/** A linked path as the viewer opens it: relative to the Markdown file it is in, if any, else as written. */
function fromBase(path) {
    if (linkBase === null || /^[~/]/.test(path)) {
        return path;
    }

    const parts = linkBase.replace(/\/+$/, "").split("/");

    for (const part of path.split("/")) {
        if (part === "..") {
            if (parts.length > 1) {
                parts.pop();
            }
        } else if (part !== ".") {
            parts.push(part);
        }
    }

    return parts.join("/");
}

let fileRequests = 0;

/**
 * Open a file (or folder) of the session in the viewer: in the Files tile while it is open, otherwise in a sheet.
 * `path:42` opens it at line 42. `conversationId`: another session's file (PP-742: a path in a card on the Grid names a
 * file of that card's session), in the sheet, read through that session; left out, the session open here.
 */
export function openFile(path, conversationId) {
    const match = /^(.*?):(\d+)(?:-\d+)?$/.exec(path);
    const target = { path: match ? match[1] : path, line: match ? Number(match[2]) : undefined };
    const other = conversationId !== undefined && conversationId !== store.state.conversationId;

    if (other) {
        openSheet({ type: "file", id: target.path, line: target.line, n: ++fileRequests, conversationId });

        return;
    }

    if (filesShown()) {
        // From the tile's Changes tab, back from the file goes back there (files-panel.js).
        store.set((state) => ({
            sheet: null,
            filesTab: "files",
            filesTarget: { ...target, from: state.filesTab, n: (state.filesTarget?.n ?? 0) + 1 },
        }));

        return;
    }

    // `n` differs for each request, so asking again for the open file reads it again (`FileView`'s `refresh`, PP-340).
    openSheet({ type: "file", id: target.path, line: target.line, n: ++fileRequests });
}

/** The session whose words hold `target`: the one its Markdown was drawn for (`data-conversation`), else none said. */
function conversationOf(target) {
    const id = Number(target.closest(".md[data-conversation]")?.dataset.conversation);

    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** File paths in rendered markdown open in the viewer, of the session whose words they are in. */
document.addEventListener("click", (event) => {
    const target = event.target.closest?.(".md code[data-path], .md a[data-path]");

    if (!target) {
        return;
    }

    // A file link stays in the app even when selecting its text keeps it from opening: its href is a path, not a page.
    event.preventDefault();

    const selection = getSelection();

    // Selecting a link's text does not change the selection elsewhere: only one in it holds the file back.
    if (selection?.toString() && selection.containsNode(target, true)) {
        return;
    }

    event.stopPropagation();
    openFile(target.dataset.path, conversationOf(target));
});

// Enter or Space on a file path in inline code opens it, as a tap does: it is a button for keys.
document.addEventListener("keydown", (event) => {
    const target = event.target.closest?.(".md code[data-path]");

    if (target && (event.key === "Enter" || event.key === " ") && !event.repeat) {
        event.preventDefault();
        openFile(target.dataset.path, conversationOf(target));
    }
});

/** A summary's source, e#42 (PP-651): the transcript jumps to that message. */
document.addEventListener("click", (event) => {
    const link = event.target.closest?.(".md a.cite[data-entry]");

    if (!link) {
        return;
    }

    event.preventDefault();
    document.dispatchEvent(new CustomEvent("pocket:jump-entry", { detail: Number(link.dataset.entry) }));
});

/** Images in rendered markdown open full screen, unless they are links. */
document.addEventListener("click", (event) => {
    const image = event.target.closest?.(".md img");

    if (!image || image.closest("a") || image.classList.contains("broken")) {
        return;
    }

    openSheet({ type: "image", src: image.currentSrc || image.src, alt: image.alt });
});

/** A markdown image that cannot load says so instead of showing a broken icon. */
document.addEventListener(
    "error",
    (event) => {
        const image = event.target;

        if (
            image?.tagName !== "IMG" ||
            !image.closest(".md") ||
            image.classList.contains("broken")
        ) {
            return;
        }

        image.classList.add("broken");
        const note = document.createElement("span");

        note.className = "image-missing";
        note.append(iconElement("image", 12), " ", image.alt ? t("{name} could not be loaded", { name: image.alt }) : t("Image could not be loaded"));
        image.after(note);
    },
    true,
);

/** Copy buttons inside rendered markdown, handled once for the whole page. */
document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-copy]");

    if (!button) {
        return;
    }

    const pre = button.closest(".code")?.querySelector("pre");

    copyText(pre?.innerText ?? "").then(
        () => {
            button.textContent = t("Copied");
            setTimeout(() => (button.textContent = t("Copy")), 1200);
        },
        () => notify("error", t("Could not copy.")),
    );
});

/** A long code block's button shows all of it, and folds it again. */
document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-more]");
    const block = button?.closest(".code");

    if (!block) {
        return;
    }

    const open = block.classList.toggle("open");

    button.textContent = open
        ? t("Fold")
        : t("Show all {n} lines", { n: block.querySelector("pre")?.textContent.split("\n").length ?? "" });
});

/**
 * Whether Enter sends (issue #2): Enter without Shift, not mid-composition, on a computer, or from a physical keyboard on a
 * phone or tablet (a Bluetooth one). On a touch screen the on-screen keyboard's Enter makes a new line; its key events
 * have no `code` (no scan code), while a physical keyboard's say "Enter".
 */
export function enterSends(event) {
    if (event.key !== "Enter" || event.isComposing) {
        return false;
    }

    if (!matchMedia("(pointer: coarse)").matches) {
        return !event.shiftKey;
    }

    // The app knows a physical keyboard is connected (issue #2): its Enter sends, however the input method passes it on
    // (Sogou gives it no `code`); with Shift, Ctrl or Alt it makes a new line (Sogou keeps Shift for itself).
    if (window.PiPhoneApp?.hardKeyboard?.() === true) {
        return !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
    }

    return !event.shiftKey && (event.code ?? "") !== "";
}

/**
 * Ctrl+Enter or Alt+Enter from a physical keyboard on a phone (issue #2): a new line, which a text box does not make by
 * itself, typed at the caret as a key would (undo and the box's input events follow). Whether it did.
 */
export function enterMakesLine(event) {
    if (event.key !== "Enter" || event.isComposing || !(event.ctrlKey || event.altKey) || window.PiPhoneApp?.hardKeyboard?.() !== true) {
        return false;
    }

    event.preventDefault();
    document.execCommand("insertText", false, "\n");

    return true;
}

/** Copy text, with a fallback for plain-http addresses, where the clipboard API does not exist. */
export async function copyText(text) {
    if (navigator.clipboard?.writeText) {
        return navigator.clipboard.writeText(text);
    }

    const area = document.createElement("textarea");

    area.value = text;
    area.style.cssText = "position:fixed;opacity:0;top:0;left:0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");

    area.remove();

    if (!ok) {
        throw new Error(t("Could not copy."));
    }
}

/** How full a context is, as Pi's own TUI colors its footer: `warn` above 70%, `err` above 90%. */
export function contextLevel(percent) {
    if (percent > 90) {
        return "err";
    }

    if (percent > 70) {
        return "warn";
    }

    return "";
}

export function formatTokens(count) {
    if (count === undefined || count === null) {
        return "?";
    }

    if (count >= 1_000_000) {
        return `${(count / 1_000_000).toFixed(count % 1_000_000 === 0 ? 0 : 1)}M`;
    }

    if (count >= 1000) {
        return `${Math.round(count / 1000)}k`;
    }

    return String(count);
}

export function formatBytes(bytes) {
    if (bytes < 1024) {
        return `${bytes} B`;
    }

    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }

    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Times as this device writes them, each format made once: making one costs more than using it, and a transcript
// writes a time for each message.
const TIME = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat([], { month: "short", day: "numeric" });
const WEEKDAY = new Intl.DateTimeFormat([], { weekday: "short" });

/** Whether a date is today, on this device's clock. */
function isToday(date) {
    const now = new Date();

    return (
        date.getDate() === now.getDate() &&
        date.getMonth() === now.getMonth() &&
        date.getFullYear() === now.getFullYear()
    );
}

/** When something happened, on this device's clock: "10:42" today, "Oct 3 10:42" before. */
export function clockTime(date) {
    const time = TIME.format(date);

    return isToday(date) ? time : `${DAY.format(date)} ${time}`;
}

/** A time ahead, on this device's clock: "14:30" today, "Mon 09:00" this week, "Oct 20 09:00" later. */
export function formatWhen(ms) {
    const at = new Date(ms);
    const time = TIME.format(at);

    if (isToday(at)) {
        return time;
    }

    const day = ms - Date.now() < 6 * 86_400_000 ? WEEKDAY.format(at) : DAY.format(at);

    return `${day} ${time}`;
}

/** The minute now, for what shows a time ago: a memo that keys on it draws again as the minute turns (`useMinute`). */
const minuteNow = () => Math.floor(Date.now() / 60_000);

/** Listeners to the minute's turn, and its timer while any listen. */
const minuteListeners = new Set();
let minuteTimer = 0;

function tickMinute() {
    minuteTimer = setTimeout(tickMinute, 60_000 - (Date.now() % 60_000));

    for (const listener of minuteListeners) {
        listener(minuteNow());
    }
}

/**
 * The minute now, which draws the component again as it turns: memoized rows that show "5m" would otherwise keep it.
 * One timer for every component that uses it.
 */
export function useMinute() {
    const [minute, setMinute] = useState(minuteNow);

    useEffect(() => {
        minuteListeners.add(setMinute);

        if (minuteListeners.size === 1) {
            minuteTimer = setTimeout(tickMinute, 60_000 - (Date.now() % 60_000));
        }

        // A minute that turned before this effect ran.
        setMinute(minuteNow());

        return () => {
            minuteListeners.delete(setMinute);

            if (minuteListeners.size === 0) {
                clearTimeout(minuteTimer);
            }
        };
    }, []);

    return minute;
}

/** How long ago, short, in the person's language (`i18n.js`): "now", "5m", "2h", "3d", then the date. */
export { timeAgo } from "./i18n.js";

/** Markdown as plain text, for one-line previews such as a quote: no emphasis, code ticks, or markers. */
export function plainText(markdown) {
    return String(markdown ?? "")
        .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/(\*\*|__)(.+?)\1/g, "$2")
        .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/gm, "$1$2")
        .replace(/^[ \t]{0,3}(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+\.[ \t]+)/gm, "");
}

/** What separates a message to Pi from the list of files attached to it, which the server adds. */
export const ATTACHMENTS_HEADING = "\n\nAttached files (saved on the server):\n";

/**
 * A message to Pi in two: what the person wrote, and the list of attached files if any. One with files alone, sent
 * before 0.14.0, has the heading without the blank line before it.
 */
export function splitAttachments(text) {
    return (text.startsWith(ATTACHMENTS_HEADING.trimStart()) ? `\n\n${text}` : text).split(
        ATTACHMENTS_HEADING,
    );
}

/** What a person wrote in a message to Pi, without the list of attached files. */
export function writtenText(entry) {
    return splitAttachments(entry.text)[0];
}

/** What Pi wrote in a reply: its text blocks, without thinking or tool calls. */
export function replyText(entry) {
    return entry.blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** `~/x` for paths under home. */
export function shortPath(path, home) {
    if (!path) {
        return "";
    }

    // A place on a machine (place.js): its name, then the path as the machine's home shortens it.
    const place = splitPlace(path);

    if (place.machineId !== undefined) {
        const machine = machineById(place.machineId);

        return `${machine?.name ?? `machine ${place.machineId.slice(0, 8)}`}: ${shortPath(place.path, machine?.home)}`;
    }

    if (home && (path === home || path.startsWith(`${home}/`))) {
        return `~${path.slice(home.length)}`;
    }

    return path;
}

const ICONS = {
    menu: "M3 6h18M3 12h18M3 18h18",
    // PiP: a small orb with a glint.
    pip: "M12 20a8 8 0 100-16 8 8 0 000 16zM8.5 11a3.5 3.5 0 013.5-3.5",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    close: "M6 6l12 12M18 6L6 18",
    reply: "M9 14L4 9l5-5M4 9h10a6 6 0 016 6v4",
    send: "M12 19V5M5 12l7-7 7 7",
    stop: "M7 7h10v10H7z",
    play: "M8 5l11 7-11 7z",
    pause: "M8 5v14M16 5v14",
    mic: "M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM19 11a7 7 0 01-14 0M12 18v3",
    // Voice (PP-185): a call (the waveform), the voice speaking, and the mic muted.
    voice: "M4 10v4M8 6v12M12 3v18M16 6v12M20 10v4",
    speaker: "M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 010 6M19 6a8 8 0 010 12",
    micoff: "M3 3l18 18M9 9v3a3 3 0 005 2.2M15 10V6a3 3 0 00-5.6-1.5M19 11a7 7 0 01-11.6 5.2M12 18v3",
    // The message box's / button (PP-383): a slash, as typed before a command.
    slash: "M15 4L9 20",
    clip: "M21 11.5l-8.6 8.6a5 5 0 01-7.1-7.1l8.6-8.6a3.3 3.3 0 014.7 4.7l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9",
    plus: "M12 5v14M5 12h14",
    artifact: "M4 5h16v14H4zM4 9h16M8 5v4",
    folder: "M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z",
    file: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8zM14 3v5h5",
    diff: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8zM14 3v5h5M9 11.5h6M12 8.5v6M9 17.5h6",
    back: "M15 18l-6-6 6-6",
    clock: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2",
    chevron: "M9 6l6 6-6 6",
    minus: "M6 12h12",
    down: "M6 9l6 6 6-6",
    up: "M12 19V5M5 12l7-7 7 7",
    // The arrow that goes with `up`, to move a row down a list (`down` is a fold's chevron).
    "arrow-down": "M12 5v14M19 12l-7 7-7-7",
    eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z",
    search: "M11 18a7 7 0 100-14 7 7 0 000 14zM21 21l-4.3-4.3",
    shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
    board: "M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z",
    external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5",
    key: "M15 7a4 4 0 11-3.9 4.9L3 20v-3h3v-3h3l1.1-1.1A4 4 0 0115 7z",
    users: "M16 20v-1a4 4 0 00-4-4H6a4 4 0 00-4 4v1M9 11a4 4 0 100-8 4 4 0 000 8zM22 20v-1a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8",
    sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z",
    chat: "M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z",
    fork: "M6 3v12M18 9a3 3 0 100-6 3 3 0 000 6zM6 21a3 3 0 100-6 3 3 0 000 6zM18 9a9 9 0 01-9 9",
    command: "M9 6a3 3 0 10-3 3h12a3 3 0 10-3-3v12a3 3 0 103-3H6a3 3 0 103 3z",
    sidebar: "M4 4h16v16H4zM9 4v16",
    tiles: "M3 5h12v14H3zM17 5h4v6h-4zM17 13h4v6h-4z",
    grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
    pin: "M9 4h6M10 4v6l-3 4h10l-3-4V4M12 14v6",
    star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z",
    palette:
        "M12 3a9 9 0 100 18c1 0 1.5-.8 1.5-1.5 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.8.7-1.5 1.5-1.5H16a5 5 0 005-5c0-4.4-4-7.8-9-7.8zM7.5 12.5h.01M9.5 8h.01M14.5 8h.01M17 11.5h.01",
    pulse: "M3 12h4l2-6 4 12 2-6h6",
    keyboard: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
    swatch: "M4 4h7v16H4zM11 9l6-4 3 5-9 6M11 16h9v4h-9",
    home: "M3 11l9-7 9 7M5 10v10h14V10",
    archive: "M3 4h18v4H3zM5 8v12h14V8M10 12h4",
    unarchive: "M3 4h18v4H3zM5 8v12h14V8M12 18v-6M9 15l3-3 3 3",
    // Deleting for good (PP-573): an artifact.
    trash: "M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3",
    unread: "M3 6h18v12H3zM3 7l9 5 9-5M20.5 3.5h.01",
    check: "M5 12l5 5L20 7",
    logout: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10",
    globe: "M12 21a9 9 0 100-18 9 9 0 000 18zM3.5 9h17M3.5 15h17M12 3a14 14 0 010 18M12 3a14 14 0 000 18",
    reload: "M20 12a8 8 0 11-2.3-5.7M20 4v5h-5",
    copy: "M9 9h10a1 1 0 011 1v10a1 1 0 01-1 1H9a1 1 0 01-1-1V10a1 1 0 011-1zM5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1",
    undo: "M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-4",
    phone: "M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2",
    tablet: "M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1zM11 17h2",
    monitor: "M3 4h18v12H3zM8 20h8M12 16v4",
    upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
    download: "M12 4v12M7 11l5 5 5-5M4 20h16",
    terminal: "M4 5h16v14H4zM8 10l2 2-2 2M12 14h4",
    fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
    // Compact: two rules, and what is between them pressed toward the middle.
    compact: "M4 3h16M4 21h16M12 6v5M9 8l3 3 3-3M12 18v-5M9 16l3-3 3 3",
    // Taking turns: a steering wheel.
    wheel: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4zM3.3 11.2l6.7.6M20.7 11.2l-6.7.6M12 14v6.9",
    // A picture that is not shown: a frame with a hill and the sun.
    image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01",
    // React to an answer (PP-402): a smile with a plus where its circle opens.
    react: "M20.8 11a9 9 0 11-7.8-7.9M8.5 14.5a4.5 4.5 0 007 0M9 9.5h.01M15 9.5h.01M16 5h6M19 2v6",
    // A tool call's line: writing or editing a file, a script, settings.
    pencil: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
    code: "M8 7l-5 5 5 5M16 7l5 5-5 5",
    sliders: "M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4",
    // A step that waits for an approval: an exclamation mark.
    alert: "M12 6v7M12 17.5h.01",
    // Something to note: a bolt (a skill a message runs).
    bolt: "M13 3L5 14h6l-1 7 8-11h-6z",
};

/** How far each key scrolls a sheet's body, by its height. */
const SCROLL_KEYS = {
    ArrowDown: 0.1,
    ArrowUp: -0.1,
    PageDown: 0.9,
    PageUp: -0.9,
    " ": 0.9,
    End: 1e6,
    Home: -1e6,
};

/**
 * The keys that scroll a page scroll a sheet focused as a whole (as it is when it opens), when its body holds nothing to
 * focus: a sheet only read, such as Keyboard shortcuts. One with controls keeps its keys (the menu's arrows).
 */
function scrollFromKeys(event) {
    const share = SCROLL_KEYS[event.key];
    const body = event.currentTarget.querySelector(":scope > .sheet-body");

    if (
        share === undefined ||
        event.defaultPrevented ||
        event.target !== event.currentTarget ||
        !body ||
        body.querySelector("a[href], button, input, select, textarea, [tabindex]") ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
    ) {
        return;
    }

    event.preventDefault();
    body.scrollTop += (event.shiftKey && event.key === " " ? -1 : 1) * share * body.clientHeight;
}

/** An icon's SVG path, for marks drawn outside Preact (gestures.js); "" for a name that is not one of the icons. */
export const iconPath = (name) =>
    typeof name === "string" && Object.hasOwn(ICONS, name) ? ICONS[name] : "";

/** One of the icons as an element, as `Icon` draws it, for text built outside Preact (Markdown's images). */
function iconElement(name, size) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const path = document.createElementNS(ns, "path");

    for (const [key, value] of Object.entries({ class: "icon", width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) {
        svg.setAttribute(key, String(value));
    }

    path.setAttribute("d", iconPath(name));
    svg.append(path);

    return svg;
}

/** A web address in plain text: http(s), up to a space or a closing bracket; trailing punctuation is the sentence's. */
const WEB_ADDRESS = /https?:\/\/[^\s<>"'`)\]]+/g;

/**
 * Plain text with its web addresses as links that open outside the app (a card's words, written by Pi): the address is
 * shown whole, as written, so a person sees where it goes before they tap it.
 */
export function Linked({ text }) {
    const value = String(text ?? "");
    const parts = [];
    let at = 0;

    for (const match of value.matchAll(WEB_ADDRESS)) {
        const address = match[0].replace(/[.,;:!?]+$/, "");

        parts.push(value.slice(at, match.index));
        // A tap on the link opens it, and does nothing else of the card or tile it is in.
        parts.push(html`<a class="linked" href=${address} target="_blank" rel="noopener noreferrer" onClick=${(event) => event.stopPropagation()}>${address}</a>`);
        at = match.index + address.length;
    }

    parts.push(value.slice(at));

    return parts;
}

/** Text with the letters at `hits` (indexes) marked, as matches of what someone searched for. */
export function Marked({ text, hits }) {
    if (!hits || hits.length === 0) {
        return text;
    }

    const set = new Set(hits);
    const parts = [];
    let run = "";
    let lit = false;

    for (let index = 0; index < text.length; index++) {
        const on = set.has(index);

        if (on !== lit && run !== "") {
            parts.push(lit ? html`<mark>${run}</mark>` : run);
            run = "";
        }

        lit = on;
        run += text[index];
    }

    if (run !== "") {
        parts.push(lit ? html`<mark>${run}</mark>` : run);
    }

    return parts;
}

/** One of the app's icons by `name`, or any 24×24 stroked path as `path` (extensions' own icons). */
export function Icon({ name, path, size = 20, class: className = "", stroke = 2, part }) {
    return html`<svg
        class=${`icon ${className}`}
        data-part=${part}
        width=${size}
        height=${size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width=${stroke}
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
    >
        <path d=${typeof path === "string" ? path : iconPath(name)} />
    </svg>`;
}

/**
 * The app's loaders, after Omarchy's: a quadrant block that steps around a square like a terminal spinner, and a flat
 * bar that eases toward 70% the way Omarchy's boot screen does while it waits.
 */
export function Spinner({ label = "Working", hidden = false }) {
    // Hidden from screen readers beside words that say the same.
    return hidden
        ? html`<span class="spinner" aria-hidden="true"></span>`
        : html`<span class="spinner" role="img" aria-label=${label}></span>`;
}

/** A spinner with a short line about what is loading, for sheets and panels. */
export function Loader({ label = "Loading" }) {
    return html`<div class="loader" role="status">
        <${Spinner} label=${label} />
        <span>${label}…</span>
    </div>`;
}

/** The full-screen loader: the app's icon over Omarchy's boot bar, and what is happening under it. */
export function Boot({ caption = t("starting"), detail = "", inline = false }) {
    return html`<div
        class=${`boot ${inline ? "inline" : ""}`}
        data-part="boot"
        role="status"
        aria-live="polite"
    >
        <div class="boot-mark" data-part="brand-mark" aria-hidden="true"><img class="brand-icon" src="icon.svg" alt="" /></div>
        <div class="boot-bar" aria-hidden="true"><span></span></div>
        <div class="boot-caption">${caption}</div>
        ${detail && html`<div class="boot-detail">${detail}</div>`}
    </div>`;
}

/** The element each edge was last published from (`useEdge`): one replacing another is not undone as the old goes. */
const edges = new Map();

/**
 * A ref that keeps `name` (a CSS variable on the page's root) at where its element reaches, `measure(rect)` px, as it
 * or the window resizes; unset while the element is hidden or gone. PiP's window keeps clear of the session's top bar
 * with it (`--topbar-h`).
 */
export function useEdge(name, measure) {
    const [ref] = useState(() => {
        let stop = null;

        const publish = (element) => {
            const root = document.documentElement;

            const update = () => {
                // Another element took the name since (a frame queued before this one went): it says, not this one.
                if (edges.get(name) !== element) {
                    return;
                }

                const rect = element.getBoundingClientRect();

                if (rect.height === 0) {
                    root.style.removeProperty(name);
                } else {
                    root.style.setProperty(name, `${Math.max(0, Math.round(measure(rect)))}px`);
                }
            };

            // Its first measure too, once the page is laid out and before it paints: measured as it mounts, it would lay
            // out the page in the middle of a draw.
            const observer = new ResizeObserver(update);
            // A pane popping in (`popin` scales it) moves the element without resizing it: measured again as an
            // animation around it ends. Not for the others (a row that rose in, a group that unrolled).
            let frame = 0;

            const settled = (event) => {
                if (!(event.target instanceof Node) || !event.target.contains(element)) {
                    return;
                }

                cancelAnimationFrame(frame);
                frame = requestAnimationFrame(update);
            };

            edges.set(name, element);
            observer.observe(element);
            addEventListener("resize", update);
            document.addEventListener("animationend", settled);

            return () => {
                observer.disconnect();
                removeEventListener("resize", update);
                document.removeEventListener("animationend", settled);
                cancelAnimationFrame(frame);

                if (edges.get(name) === element) {
                    edges.delete(name);
                    root.style.removeProperty(name);
                }
            };
        };

        return (element) => {
            stop?.();
            stop = element ? publish(element) : null;
        };
    });

    return ref;
}

/**
 * Keep showing a value for `ms` after it goes away (null or undefined), so what it shows can animate out. Returns the
 * value to show and whether it is leaving.
 */
export function usePresence(value, ms = 200) {
    const [kept, setKept] = useState(value ?? null);
    const [leaving, setLeaving] = useState(false);
    const timer = useRef(0);

    useEffect(() => {
        clearTimeout(timer.current);

        if (value !== null && value !== undefined) {
            setKept(value);
            setLeaving(false);
        } else if (kept !== null) {
            if (document.documentElement.dataset.motion === "reduced") {
                setKept(null);

                return;
            }

            setLeaving(true);
            timer.current = setTimeout(() => {
                setKept(null);
                setLeaving(false);
            }, ms);
        }
    }, [value]);
    useEffect(() => () => clearTimeout(timer.current), []);

    return value !== null && value !== undefined
        ? [value, false]
        : [kept, leaving || kept !== null];
}

/**
 * Where a sliding indicator goes: the offset and size of the element matching `selector` inside `ref`, measured after
 * every render. null when there is none, or it is in a folded group. `instant` is true the first time it shows, so it
 * appears in place instead of sliding in from the top.
 */
export function useSlide(ref, selector, axis = "y", key = undefined) {
    const [box, setBox] = useState(null);
    const hidden = useRef(true);

    const measure = () => {
        const target = ref.current?.querySelector(selector);
        const next =
            target && !target.closest(".closed")
                ? axis === "y"
                    ? { at: target.offsetTop, size: target.offsetHeight }
                    : { at: target.offsetLeft, size: target.offsetWidth }
                : null;

        setBox((box) => (next?.at === box?.at && next?.size === box?.size ? box : next));
    };

    useLayoutEffect(measure, [key]);
    // Rows move without a render while a group folds, or the window resizes: measure again when they settle.
    useEffect(() => {
        const host = ref.current;

        if (!host) {
            return;
        }

        const settle = (event) => event.target !== host && measure();
        // A theme's stylesheets can move the element without resizing the list.
        const again = () => measure();

        host.addEventListener("transitionend", settle);
        document.addEventListener("pocket:theme", again);
        const observer =
            typeof ResizeObserver === "function" ? new ResizeObserver(() => measure()) : null;

        observer?.observe(host);

        return () => {
            host.removeEventListener("transitionend", settle);
            document.removeEventListener("pocket:theme", again);
            observer?.disconnect();
        };
    }, [ref.current]);
    const instant = hidden.current;

    useEffect(() => {
        hidden.current = box === null;
    });

    return box === null ? null : { ...box, instant };
}

/** The bar a `useSlide` box draws. */
export function Slide({ box, axis = "y" }) {
    if (!box) {
        return null;
    }

    const style =
        axis === "y"
            ? `transform:translateY(${box.at}px);height:${box.size}px`
            : `transform:translateX(${box.at}px);width:${box.size}px`;

    return html`<span
        class=${`slide-${axis} ${box.instant ? "instant" : ""}`}
        data-part="segment-thumb"
        style=${style}
        aria-hidden="true"
    ></span>`;
}

/**
 * Which side of the screen an element stands on, `left` or `right`, as it is laid out now: a theme may move the sidebar
 * or the drawer to the right, and what is dragged by its edge must follow. Looked at again as the window resizes and
 * when a theme's stylesheets load (`pocket:theme`, from `theme.js`). `of` gives the element from the ref's.
 */
export function useSide(ref, of = (element) => element) {
    const [side, setSide] = useState("left");
    const look = useRef(null);

    look.current = () => {
        const element = ref.current && of(ref.current);
        const box = element?.getBoundingClientRect();

        if (box && box.width > 0) {
            setSide(box.left + box.width / 2 > innerWidth / 2 ? "right" : "left");
        }
    };

    // After each draw (the element may have only now come), and when the window or the theme changes.
    useLayoutEffect(() => look.current());
    useLayoutEffect(() => {
        const again = () => look.current();

        addEventListener("resize", again);
        document.addEventListener("pocket:theme", again);

        return () => {
            removeEventListener("resize", again);
            document.removeEventListener("pocket:theme", again);
        };
    }, []);

    return side;
}

/**
 * A rail button's state for themes (`data-state`): `open` while what it opens shows, `busy` while it counts work that
 * goes on; both, or neither (undefined).
 */
export const railState = (open, busy = false) =>
    [open && "open", busy && "busy"].filter(Boolean).join(" ") || undefined;

/** Keys as they are on this device: ⌘ on Apple keyboards, Ctrl elsewhere. */
export const APPLE = /Mac|iPhone|iPad/.test(navigator.platform ?? "");

const MOD = APPLE ? "⌘" : "Ctrl";

/** A keyboard shortcut as key caps: `Keys keys="Mod K"`. */
export function Keys({ keys }) {
    return keys.split(" ").map((key) => html`<kbd>${key === "Mod" ? MOD : key}</kbd>`);
}

/**
 * Something inside failed to render: show nothing there instead of taking the whole app down. A new `reset` value (the
 * sheet opened again) tries again.
 */
export class Boundary extends Component {
    state = { failed: false };

    componentDidCatch(error) {
        console.error(error);
        this.setState({ failed: true });
    }

    componentDidUpdate(previous) {
        if (this.state.failed && previous.reset !== this.props.reset) {
            this.setState({ failed: false });
        }
    }

    render({ children }, { failed }) {
        return failed ? null : children;
    }
}

/** The parts of the store a streaming answer changes several times a second: the open conversation's, and PiP's. */
const VIEWS = new Set(["view", "pipView"]);

/**
 * Whether the store changed between two states only in the views (`VIEWS`). Nothing changed at all is no: `store.set({})`
 * draws everything again.
 */
function onlyViews(before, after) {
    let views = false;

    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (before[key] !== after[key]) {
            if (!VIEWS.has(key)) {
                return false;
            }

            views = true;
        }
    }

    return views;
}

const sameProps = (a, b) =>
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((key) => Object.is(a[key], b[key]));

class ApartFromViews extends Component {
    shouldComponentUpdate(next) {
        return !(
            next.component === this.props.component &&
            onlyViews(this.props.state, next.state) &&
            sameProps(this.props.props, next.props)
        );
    }

    render({ component, props }) {
        return h(component, props);
    }
}

/**
 * `component`, drawn again on every change to the store but one that changes only the views (`VIEWS`), as an answer
 * streams: for big parts that read neither, such as the session list, which stays drawn off-screen on phones. Its own
 * state draws it again as usual.
 */
export function apartFromViews(component) {
    const Wrapped = (props) => h(ApartFromViews, { component, props, state: store.state });

    Wrapped.displayName = component.name;

    return Wrapped;
}

/**
 * Whether the store changed in none of `keys` between two states. A change to nothing at all is a change:
 * `store.set({})` draws everything again (a media query that changed, say).
 */
function quietFor(keys, before, after) {
    if (before === after) {
        return false;
    }

    let changed = false;

    for (const key in after) {
        if (before[key] !== after[key]) {
            if (keys.has(key)) {
                return false;
            }

            changed = true;
        }
    }

    for (const key in before) {
        if (!(key in after)) {
            return false;
        }
    }

    return changed;
}

class DrawnFor extends Component {
    shouldComponentUpdate(next) {
        return !(
            next.component === this.props.component &&
            quietFor(next.keys, this.props.state, next.state) &&
            sameProps(this.props.props, next.props)
        );
    }

    render({ component, props }) {
        return h(component, props);
    }
}

/**
 * `component`, drawn again only when the store changes in one of `keys`, its props change, or `store.set({})` asks
 * everything to draw again: for big parts that read little of the store, such as the session list. `keys` must name
 * every key of the store it reads as it draws, and every key the functions it calls read (`canSteer` reads `me`,
 * `collab` reads `server`): a key left out shows stale data. What it reads only in an event handler does not count.
 * Its own state draws it again as usual.
 */
export function drawnFor(keys, component) {
    const set = new Set(keys);
    const Wrapped = (props) => h(DrawnFor, { component, props, keys: set, state: store.state });

    Wrapped.displayName = component.name;

    return Wrapped;
}

/**
 * `component`, drawn again only when its props change (each compared with `Object.is`) or its own state does. It must
 * read nothing else as it draws, such as `store.state`: what it needs comes as props. `ignored` names props it reads
 * only as it mounts, whose change alone does not draw it again. One component around it, not two, and no arrays made
 * to compare: the session list makes one for each of its hundreds of rows (PP-491, from pi-pocket 0.28, 28aecb15).
 */
export function memo(component, ignored = []) {
    class Memo extends Component {
        shouldComponentUpdate(next) {
            let count = 0;

            for (const key in next) {
                count++;

                if (!Object.is(this.props[key], next[key]) && !ignored.includes(key)) {
                    return true;
                }
            }

            for (const key in this.props) {
                count--;
            }

            return count !== 0;
        }

        render(props) {
            return h(component, props);
        }
    }

    Memo.displayName = component.name;

    return Memo;
}

/** Phones: sheets from the bottom edge, which drag back down to close, and menus that a swipe closes. */
export const BOTTOM_SHEETS = matchMedia("(max-width: 699px)");

/**
 * Wide screens, where the sidebar and the home screen's splash show (style.css's 960px). Narrower, the app does not
 * draw them at all: hidden, they cost a phone the list's whole draw again.
 */
export const WIDE = matchMedia("(min-width: 960px)");

/** No pointer that hovers (a touch screen): what only hovering shows, such as a row's buttons, is not drawn. */
export const NO_HOVER = matchMedia("(hover: none)");

// Either changing (a window resized, a mouse plugged in) draws the app again, with or without them.
for (const query of [WIDE, NO_HOVER]) {
    query.addEventListener("change", () => store.set({}));
}

/** The sheet host supplies a back action only when another sheet is under this one. */
export const SheetBack = createContext(null);

/**
 * The open sheet's type and whether it is closing (`sheets.js`), which `Sheet` puts on itself for themes: `data-sheet`,
 * and `data-state="closing"`.
 */
export const SheetInfo = createContext(null);

/**
 * A scrim's press: it closes its layer only when it starts on the scrim itself, not on what the scrim holds, and only
 * with the main button (a right click opens the browser's menu, and must not close anything; on a Mac, Ctrl+click is
 * one).
 */
export const scrimPress = (close) => (event) =>
    event.button === 0 &&
    !(APPLE && event.ctrlKey) &&
    event.target === event.currentTarget &&
    close();

/** A bottom sheet on phones, a centered dialog on wide screens. */
/** A sheet. `bare`: no title bar, only the grip; what is in it draws its own header (an extension's task sheet). */
export function Sheet({ title, onClose, children, wide = false, actions = null, className = "", bare = false }) {
    const ref = useRef(null);
    const onBack = useContext(SheetBack);
    const info = useContext(SheetInfo);

    useDragToClose(ref, { dir: "down", onClose, enabled: BOTTOM_SHEETS.matches });

    // Not the Esc that ends an input method's composing, which belongs to the field.
    useEffect(() => {
        const onKey = (event) =>
            event.key === "Escape" && !event.isComposing && event.keyCode !== 229 && onClose();

        addEventListener("keydown", onKey);

        return () => removeEventListener("keydown", onKey);
    }, [onClose]);
    // Keys go to the sheet, not the message box behind it, unless something inside already took focus. Its field marked
    // autofocus takes them where a keyboard is at hand (the browser skips the attribute, the page already having focus);
    // on touch screens the sheet does, so no keyboard pops up over it.
    useEffect(() => {
        const sheet = ref.current;

        if (sheet && !sheet.contains(document.activeElement)) {
            const field = matchMedia("(pointer: coarse)").matches
                ? null
                : sheet.querySelector("[autofocus]");

            (field ?? sheet).focus({ preventScroll: true });
        }
    }, []);

    return html`<div
        class="overlay"
        data-part="scrim"
        data-for="sheet"
        onMouseDown=${scrimPress(onClose)}
    >
        <section
            class=${`sheet ${wide ? "wide" : ""} ${bare ? "bare" : ""} ${className}`}
            data-part="sheet"
            data-sheet=${info?.type ?? undefined}
            data-size=${wide ? "wide" : undefined}
            data-state=${info?.closing ? "closing" : undefined}
            ref=${ref}
            role="dialog"
            aria-modal="true"
            aria-label=${title}
            tabindex="-1"
            onKeyDown=${scrollFromKeys}
        >
            ${
                bare
                    ? html`<header class="sheet-head bare" data-part="sheet-head"><div class="grip" aria-hidden="true"></div></header>
                          <div class="sheet-body" data-part="sheet-body">${children}</div>`
                    : html`<header class="sheet-head" data-part="sheet-head">
                <div class="grip" aria-hidden="true"></div>
                ${
                    onBack &&
                    html`<button class="icon-button sheet-back" onClick=${onBack} aria-label=${t("Back")}>
                        <${Icon} name="back" size=${16} />
                    </button>`
                }
                <h2>${title}</h2>
                ${actions}
                <button class="icon-button" onClick=${onClose} aria-label=${t("Close")}>
                    <${Icon} name="close" />
                </button>
            </header>
            <div class="sheet-body" data-part="sheet-body">${children}</div>`
            }
        </section>
    </div>`;
}

/** What Tab reaches in `box`, in order. */
function tabStops(box) {
    const all = box.querySelectorAll(
        'a[href], button, input, select, textarea, iframe, summary, [tabindex], [contenteditable="true"]',
    );

    return [...all].filter(
        (each) =>
            each.tabIndex >= 0 &&
            !each.disabled &&
            !each.closest("[inert]") &&
            (each.checkVisibility?.({ visibilityProperty: true, checkVisibilityCSS: true }) ??
                each.getClientRects().length > 0),
    );
}

// Tab stays in the dialog on top (a sheet, a menu, the Files tile or Browser panel over the app), as in a browser's own
// modal dialog: past its last control it goes round to the first, and from outside it goes in.
addEventListener("keydown", (event) => {
    if (
        event.key !== "Tab" ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
    ) {
        return;
    }

    const box = [...document.querySelectorAll('[aria-modal="true"]')]
        .filter((each) => !each.closest("[inert]"))
        .at(-1);

    if (!box) {
        return;
    }

    const active = document.activeElement;

    // Focus in a layer that comes after the dialog and is not one itself (PiP's window, or the drawer, over a covering
    // Files tile or Browser panel) is above it: Tab moves there, as before.
    if (
        active !== null &&
        !box.contains(active) &&
        box.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING
    ) {
        return;
    }

    const stops = tabStops(box);
    const toward = event.shiftKey
        ? Node.DOCUMENT_POSITION_PRECEDING
        : Node.DOCUMENT_POSITION_FOLLOWING;
    const more =
        box.contains(active) &&
        stops.some((each) => each !== active && active.compareDocumentPosition(each) & toward);

    if (!more) {
        event.preventDefault();
        (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
    }
});

/**
 * Where a menu opens from the control `selector` names: above it and aligned with it, or below it for a control near the
 * top of the screen, within what shows of the page (a phone's keyboard can cover it), and as tall as its rows need up to
 * a menu's height. Null, for the middle of the screen, when the control is gone or scrolled away, or has too little
 * room on either side.
 */
export function popAnchor(selector) {
    const rect = document.querySelector(selector)?.getBoundingClientRect();

    if (!rect || rect.width === 0) {
        return null;
    }

    const top = visualViewport?.offsetTop ?? 0;
    const bottom = top + (visualViewport?.height ?? innerHeight);

    // Scrolled away above. One under a phone's keyboard opens from the keyboard's top edge.
    if (rect.bottom < top) {
        return null;
    }

    const width = Math.min(420, innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, innerWidth - width - 8));
    const at = Math.min(rect.top, bottom - 8);
    const above = at - top - 14;

    if (above >= 220) {
        return { left, bottom: innerHeight - at + 6, width, height: Math.min(540, above) };
    }

    const below = bottom - rect.bottom - 14;

    return below >= 220 && rect.bottom <= bottom
        ? { left, top: rect.bottom + 6, width, height: Math.min(540, below), down: true }
        : null;
}

/** A `popAnchor` as a menu's style: nothing for the middle of the screen. */
export const anchorStyle = (anchor) =>
    anchor
        ? `left:${anchor.left}px;${anchor.down ? `top:${anchor.top}px` : `bottom:${anchor.bottom}px`};width:${anchor.width}px;max-height:${anchor.height}px`
        : "";

/**
 * Where a fixed element's coordinates start, for one placed beside `node`: the screen, or the nearest ancestor that
 * holds fixed elements itself (a transform, filter, backdrop filter, perspective, contain or will-change: a sheet
 * sliding in, a card rising in). There a list placed in the screen's coordinates draws off by the ancestor's offset
 * (PP-374).
 */
export function fixedOrigin(node) {
    for (let at = node?.parentElement; at && at !== document.documentElement; at = at.parentElement) {
        const style = getComputedStyle(at);

        if (
            style.transform !== "none" ||
            style.filter !== "none" ||
            (style.backdropFilter ?? "none") !== "none" ||
            style.perspective !== "none" ||
            /paint|layout|strict|content/.test(style.contain) ||
            /transform|filter|perspective/.test(style.willChange)
        ) {
            const rect = at.getBoundingClientRect();

            return { left: rect.left, top: rect.top, bottom: rect.bottom };
        }
    }

    return { left: 0, top: 0, bottom: innerHeight };
}

/** A dropdown's place in the screen's coordinates, as the element beside `node` places it (`fixedOrigin`). */
const placedFrom = (node, place) => {
    const origin = fixedOrigin(node);

    return {
        ...place,
        left: place.left - origin.left,
        ...(place.down ? { top: place.top - origin.top } : { bottom: place.bottom - (innerHeight - origin.bottom) }),
    };
};

/** Whether `node` or one of its ancestors is animating (moving it). */
const moving = (node) => {
    for (let at = node; at; at = at.parentElement) {
        if (at.getAnimations?.().some((each) => each.playState === "running")) {
            return true;
        }
    }

    return false;
};

/**
 * While a dropdown is open, follow its button each frame as long as something around it animates (a sheet sliding in),
 * and once more when that ends: `measure()` gives its new place. Only while it is still open: a frame already queued
 * when a pick closes it runs before this effect's cleanup cancels it, and must not open it again (PP-497).
 */
function useFollow(open, button, measure, setOpen) {
    useEffect(() => {
        if (!open) {
            return undefined;
        }

        let frame = 0;
        const step = () => {
            const still = !moving(button.current);

            setOpen((was) => (was === null ? null : (measure() ?? was)));
            frame = still ? 0 : requestAnimationFrame(step);
        };

        if (moving(button.current)) {
            frame = requestAnimationFrame(step);
        }

        return () => cancelAnimationFrame(frame);
    }, [Boolean(open)]);
}

/** A model's name as the message box's chip says it: "opus 5.5" for "Anthropic: Claude Opus 5.5". */
export const shortModelName = (name) =>
    name
        // A provider's own prefix ("Anthropic: Claude Opus 4.5"), then the family's name.
        .replace(/^[^:]{1,24}:\s*/, "")
        .replace(/^(?:anthropic\s+)?claude\s+/i, "")
        .toLowerCase();

/** The short name of a model for chips: "Claude Opus 5.5" stays, long ids lose their date suffix. */
export function modelLabel(agent) {
    if (!agent?.model) {
        return t("No model");
    }

    return agent.modelName ?? agent.model.modelId.replace(/-\d{8}$/, "");
}

/** An on and off switch, named for screen readers by `label`. */
/**
 * A dropdown in the app's own style, as the model and branch menus are (`.pop-menu`), for the sheets' choices instead of
 * the system's: a field-like button with the chosen option, and a list that opens under it, or over it with too little
 * room below. `options`: `{ value, label, detail? }`. Arrow keys move, Enter picks, Escape closes; a tap elsewhere,
 * a scroll, or a new size closes it too. Fixed to the screen, so a sheet's scrolling body does not clip it. With no
 * option chosen, `placeholder` shows.
 */
export function Choice({ value, options, onChange, label, disabled, placeholder = t("Choose…") }) {
    const [open, setOpen] = useState(null);
    const [active, setActive] = useState(0);
    const button = useRef(null);
    const menu = useRef(null);
    const chosen = options.find((option) => option.value === value);
    // Under its button, or over it with too little room below; placed as its sheet places fixed elements (PP-374).
    const measure = () => {
        if (!button.current) {
            return undefined;
        }

        const rect = button.current.getBoundingClientRect();
        const top = visualViewport?.offsetTop ?? 0;
        const bottom = top + (visualViewport?.height ?? innerHeight);
        const below = bottom - rect.bottom - 8;
        const above = rect.top - top - 8;
        const down = below >= 200 || below >= above;

        return placedFrom(button.current, {
            left: rect.left,
            width: rect.width,
            height: Math.min(320, down ? below : above),
            ...(down ? { top: rect.bottom + 4, down: true } : { bottom: innerHeight - rect.top + 4 }),
        });
    };
    const show = () => {
        const where = measure();

        if (!where) {
            return;
        }

        setOpen(where);
        setActive(Math.max(0, options.findIndex((option) => option.value === value)));
    };
    const close = () => setOpen(null);
    // The active row into view, scrolling the list only: `scrollIntoView` would scroll the sheet too, which closes it.
    const reveal = () => {
        const list = menu.current?.querySelector(".pop-menu-list");
        const row = list?.querySelector(".pop-menu-row.on");

        if (!row) {
            return;
        }

        if (row.offsetTop < list.scrollTop) {
            list.scrollTop = row.offsetTop;
        } else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
        }
    };
    const pick = (option) => {
        close();
        button.current?.focus();

        if (option.value !== value) {
            onChange(option.value);
        }
    };

    useEffect(() => {
        if (!open) {
            return;
        }

        const away = (event) => {
            if (!menu.current?.contains(event.target) && !button.current?.contains(event.target)) {
                close();
            }
        };
        const scrolled = (event) => {
            if (!menu.current?.contains(event.target)) {
                close();
            }
        };

        document.addEventListener("pointerdown", away, true);
        document.addEventListener("scroll", scrolled, true);
        addEventListener("resize", close);
        reveal();

        return () => {
            document.removeEventListener("pointerdown", away, true);
            document.removeEventListener("scroll", scrolled, true);
            removeEventListener("resize", close);
        };
    }, [Boolean(open)]);

    useEffect(reveal, [active]);
    useFollow(open, button, measure, setOpen);

    const onKeyDown = (event) => {
        if (!open) {
            if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
                event.preventDefault();
                show();
            }

            return;
        }

        if (event.key === "Escape") {
            // Only the menu: the sheet stays.
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(options.length - 1, index + 1));
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
        } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();

            if (options[active]) {
                pick(options[active]);
            }
        } else if (event.key === "Tab") {
            close();
        }
    };

    return html`<button
            type="button"
            ref=${button}
            class=${`choice ${open ? "open" : ""}`}
            aria-haspopup="listbox"
            aria-expanded=${open ? "true" : "false"}
            aria-label=${label}
            disabled=${disabled}
            onClick=${() => (open ? close() : show())}
            onKeyDown=${onKeyDown}
        >
            <span class=${`choice-text ${chosen ? "" : "muted"}`}>
                <span>${chosen?.label ?? placeholder}</span>
                ${chosen?.detail && html`<span class="choice-detail">${chosen.detail}</span>`}
            </span>
            <${Icon} name="down" size=${16} />
        </button>
        ${
            open &&
            html`<div
                ref=${menu}
                class=${`pop-menu choice-menu ${open.down ? "down" : ""}`}
                style=${anchorStyle(open)}
                role="listbox"
                aria-label=${label}
            >
                <div class="pop-menu-list">
                    ${options.map(
                        (option, index) => html`<button
                            type="button"
                            key=${String(option.value)}
                            class=${`pop-menu-row ${index === active ? "on" : ""}`}
                            role="option"
                            aria-selected=${option.value === value}
                            onMouseMove=${() => index !== active && setActive(index)}
                            onClick=${() => pick(option)}
                        >
                            <span class="pop-menu-row-text">
                                <span class="pop-menu-row-name">${option.label}</span>
                                ${option.detail && html`<span class="pop-menu-row-sub">${option.detail}</span>`}
                            </span>
                            ${option.value === value && html`<${Icon} name="check" size=${16} />`}
                        </button>`,
                    )}
                </div>
            </div>`
        }`;
}

/**
 * Choose several in the app's own dropdown, as `Choice` chooses one (PP-281): a field-like button, and a list under it
 * (or over it, with too little room below) with a search, a box on each option, a title for each `group`, and a foot
 * whose Add hands `onAdd` the values ticked. `options`: `{ value, label, detail?, group?, disabled?, chosen? }`: one
 * chosen already shows ticked and stays; one disabled cannot be ticked (its detail says why). A tap elsewhere, a scroll
 * outside it, a new size, or Escape closes it, ticking nothing.
 */
export function MultiChoice({ options, onAdd, label, placeholder = t("Add…"), disabled }) {
    const [open, setOpen] = useState(null);
    const [ticked, setTicked] = useState([]);
    const [query, setQuery] = useState("");
    const button = useRef(null);
    const menu = useRef(null);
    const close = () => {
        setOpen(null);
        setTicked([]);
        setQuery("");
    };
    const measure = () => {
        if (!button.current) {
            return undefined;
        }

        const rect = button.current.getBoundingClientRect();
        const top = visualViewport?.offsetTop ?? 0;
        const bottom = top + (visualViewport?.height ?? innerHeight);
        const below = bottom - rect.bottom - 8;
        const above = rect.top - top - 8;
        const down = below >= 280 || below >= above;

        return placedFrom(button.current, {
            left: rect.left,
            width: rect.width,
            height: Math.min(420, down ? below : above),
            ...(down ? { top: rect.bottom + 4, down: true } : { bottom: innerHeight - rect.top + 4 }),
        });
    };
    const show = () => {
        const where = measure();

        if (where) {
            setOpen(where);
        }
    };
    const toggle = (value) => setTicked((was) => (was.includes(value) ? was.filter((each) => each !== value) : [...was, value]));
    const add = () => {
        const chosen = ticked;

        close();
        button.current?.focus();
        onAdd(chosen);
    };

    useEffect(() => {
        if (!open) {
            return undefined;
        }

        const away = (event) => {
            if (!menu.current?.contains(event.target) && !button.current?.contains(event.target)) {
                close();
            }
        };
        const scrolled = (event) => {
            if (!menu.current?.contains(event.target)) {
                close();
            }
        };
        const escape = (event) => {
            if (event.key === "Escape") {
                // Only the menu: the sheet stays.
                event.preventDefault();
                event.stopPropagation();
                close();
            }
        };

        document.addEventListener("pointerdown", away, true);
        document.addEventListener("scroll", scrolled, true);
        window.addEventListener("keydown", escape, true);
        addEventListener("resize", close);

        return () => {
            document.removeEventListener("pointerdown", away, true);
            document.removeEventListener("scroll", scrolled, true);
            window.removeEventListener("keydown", escape, true);
            removeEventListener("resize", close);
        };
    }, [Boolean(open)]);

    useFollow(open, button, measure, setOpen);

    const needle = query.trim().toLowerCase();
    const shown = options.filter((option) => needle === "" || `${option.label} ${option.value} ${option.group ?? ""}`.toLowerCase().includes(needle));
    const groups = [...new Set(shown.map((option) => option.group ?? ""))];

    return html`<button
            type="button"
            ref=${button}
            class=${`choice ${open ? "open" : ""}`}
            aria-haspopup="listbox"
            aria-expanded=${String(Boolean(open))}
            aria-label=${label}
            disabled=${disabled}
            onClick=${() => (open ? close() : show())}
        >
            <span class="choice-text"><span>${placeholder}</span></span>
            <${Icon} name="down" size=${16} />
        </button>
        ${
            open &&
            html`<div ref=${menu} class=${`pop-menu choice-menu multi-choice ${open.down ? "down" : ""}`} style=${anchorStyle(open)} role="listbox" aria-multiselectable="true" aria-label=${label}>
                <label class="search pop-menu-search">
                    <${Icon} name="search" size=${16} />
                    <input placeholder=${t("Find")} aria-label=${t("Find")} value=${query} onInput=${(event) => setQuery(event.currentTarget.value)} />
                </label>
                <div class="pop-menu-list">
                    ${shown.length === 0 && html`<p class="muted small pop-menu-note">${t("Nothing matches.")}</p>`}
                    ${groups.map(
                        (group) => html`${group !== "" && html`<div class="mc-group">${group}</div>`}
                            ${shown
                                .filter((option) => (option.group ?? "") === group)
                                .map((option) => {
                                    const on = option.chosen === true || ticked.includes(option.value);

                                    return html`<button
                                        type="button"
                                        key=${String(option.value)}
                                        class=${`pop-menu-row mc-row ${option.chosen ? "fixed" : ""}`}
                                        role="option"
                                        aria-selected=${String(on)}
                                        disabled=${option.disabled === true || option.chosen === true}
                                        data-value=${option.value}
                                        onClick=${() => toggle(option.value)}
                                    >
                                        <span class=${`mc-box ${on ? "on" : ""}`} aria-hidden="true">${on && html`<${Icon} name="check" size=${16} />`}</span>
                                        <span class="pop-menu-row-text">
                                            <span class="pop-menu-row-name">${option.label}</span>
                                            ${option.detail && html`<span class="pop-menu-row-sub">${option.detail}</span>`}
                                        </span>
                                    </button>`;
                                })}`,
                    )}
                </div>
                <div class="mc-foot">
                    <span class="muted small">${ticked.length === 0 ? t("Tick one or more") : t("{n} ticked", { n: ticked.length })}</span>
                    <button type="button" class="button" onClick=${close}>${t("Cancel")}</button>
                    <button type="button" class="button primary" data-part="multi-add" disabled=${ticked.length === 0} onClick=${add}>
                        ${ticked.length === 0 ? t("Add") : t("Add {n}", { n: ticked.length })}
                    </button>
                </div>
            </div>`
        }`;
}

export function Switch({ on, disabled, label, onChange }) {
    return html`<button
        type="button"
        role="switch"
        aria-checked=${on ? "true" : "false"}
        aria-label=${label}
        class=${`switch ${on ? "on" : ""}`}
        disabled=${disabled}
        onClick=${onChange}
    >
        <span></span>
    </button>`;
}

/**
 * A thing's state as a word and a small dot in the theme's colour, at the end of its title line (PP-330): `ok` (green),
 * `warn` (yellow), `err` (red), or `off` (muted). Never a ✓ or ⚠ dingbat.
 */
export function StateTag({ tone = "ok", label, title }) {
    return html`<span class=${`state-tag ${tone}`} data-part="state-tag" title=${title}><span class="state-dot" aria-hidden="true"></span>${label}</span>`;
}

/** A row in a menu: a label, an optional hint on the right, and what a tap does. */
/** A row of a sheet's list: its label and hint are written in English and shown in the person's language (PP-81). */
export function item(label, run, hint) {
    return html`<button class="list-item" onClick=${run}>
        <span>${typeof label === "string" ? t(label) : label}</span>
        ${hint && html`<span class="muted small">${typeof hint === "string" ? t(hint) : hint}</span>`}
    </button>`;
}

/** Posted JSON laid out for people (Pi gets it compact); anything else as it came. */
export function readable(text) {
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}
