/**
 * Inline artifacts (PP-255, learnt from T3 Code's `html_render`, MIT): a small HTML page shown in the chat above Pi's
 * reply, in the app's theme. At publish its local images (absolute paths) are embedded as data: URIs; when served it
 * gets a bootstrap first in its head: the theme's variables (a default dark and light, then the app's from the
 * `#pi-theme=` fragment and live `pi-theme` messages), a base sheet, the file pages' shim (storage in memory, its errors
 * kept for the layout check) and a script that reports its height (`pi-size`) and hands http(s) links to the app
 * (`pi-open-link`). The page stays in the artifacts' sandbox, with an opaque origin.
 */
import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { headStart, PAGE_SHIM } from "./file-pages.ts";

/** An inline page at most, not counting the images embedded in it (T3's limit). */
export const INLINE_MAX_BYTES = 512_000;
/** One embedded image at most. */
export const INLINE_IMAGE_MAX_BYTES = 5_000_000;

/**
 * The theme's variables, by shadcn/ui's names (the names models know; full colours, not HSL parts) and --success,
 * --warning, --chart-6, --font-sans, --font-mono: these are the defaults, Tokyo Night and a light one, before the app
 * sends its own (`web/inline-artifact.js`).
 */
type Vars = Record<string, string>;

const mix = (fg: string, share: number, bg: string) => `color-mix(in srgb,${fg} ${share}%,${bg})`;

function defaults(mode: "dark" | "light"): Vars {
    const [bg, fg, text, accent, ink, chart] =
        mode === "dark"
            ? ["#1a1b26", "#a9b1d6", "#c0caf5", "#7aa2f7", "#1a1b26", ["#9ece6a", "#e0af68", "#bb9af7", "#7dcfff", "#f7768e"]]
            : ["#fafafa", "#383a42", "#1f2329", "#2e6fd8", "#ffffff", ["#3f8f3a", "#9a6a00", "#8a4fc8", "#0e7f8c", "#c4384a"]];

    return {
        "--background": bg,
        "--foreground": fg,
        "--card": mix(fg, 4, bg),
        "--card-foreground": text,
        "--popover": mix(fg, 8, bg),
        "--popover-foreground": text,
        "--primary": accent,
        "--primary-foreground": ink,
        "--secondary": mix(fg, 12, bg),
        "--secondary-foreground": text,
        "--muted": mix(fg, 8, bg),
        "--muted-foreground": `color-mix(in oklab,${fg} ${mode === "dark" ? 88 : 92}%,${bg})`,
        "--accent": mix(fg, 12, bg),
        "--accent-foreground": text,
        "--destructive": chart[4]!,
        "--destructive-foreground": ink,
        "--success": chart[0]!,
        "--warning": chart[1]!,
        "--border": mix(fg, 13, bg),
        "--input": mix(fg, 26, bg),
        "--ring": accent,
        "--chart-1": accent,
        ...Object.fromEntries(chart.map((color, index) => [`--chart-${index + 2}`, color])),
        "--radius": "12px",
        "--font-sans": '"Geist",ui-sans-serif,system-ui,sans-serif',
        "--font-mono": '"JetBrains Mono",ui-monospace,"SF Mono",Menlo,Consolas,monospace',
        "--font-size": "15px",
    };
}

const rule = (vars: Vars) =>
    Object.entries(vars)
        .map(([name, value]) => `${name}:${value};`)
        .join("");

/**
 * The page's base: no ground of its own in the chat (`--page` is transparent there; in the viewer, on a kept page and in
 * its own tab the theme's background), the theme's words and face, an 8 px gutter for focus rings and shadows.
 */
const BASE_CSS =
    "html{box-sizing:border-box;padding:8px;background:var(--page,var(--background));color:var(--foreground);font-family:var(--font-sans);font-size:var(--font-size);line-height:1.5;-webkit-text-size-adjust:100%}" +
    "body{margin:0}*,*::before,*::after{box-sizing:inherit}code,kbd,pre,samp{font-family:var(--font-mono)}:where(:focus-visible){outline:2px solid var(--ring);outline-offset:-2px}";

/**
 * The script: the theme from the fragment, before the first paint (taken off the address after); in a frame, the app's
 * live theme, the page's height, its http(s) links, and an Esc it left alone (full screen closes). Messages count only
 * from the parent window. `__piInline` tells
 * the layout check to report the content's height (`contentHeight`).
 */
const BOOTSTRAP_SCRIPT = `(function(){window.__piInline=true;var s=document.getElementById("pi-theme");if(!s)return;var b=${JSON.stringify(BASE_CSS)};function a(t){if(!t||typeof t!=="object"||!t.vars||typeof t.vars!=="object")return;var c=":root{color-scheme:"+(t.mode==="light"?"light":"dark")+";";for(var k in t.vars){if(/^--[a-z0-9-]+$/.test(k))c+=k+":"+String(t.vars[k]).replace(/[;{}<>]/g,"")+";";}s.textContent=c+"}"+b;}var m=/[#&]pi-theme=([^&]*)/.exec(location.hash);if(m){try{a(JSON.parse(decodeURIComponent(m[1])));}catch(e){}try{history.replaceState(history.state,"",location.pathname+location.search);}catch(e){}}if(window.parent===window)return;addEventListener("message",function(e){var d=e.data;if(e.source===window.parent&&d&&d.type==="pi-theme")a(d.theme);});document.addEventListener("click",function(e){var l=e.composedPath().find(function(t){return t&&t.matches&&t.matches("a[href]");}),u;if(!l||e.defaultPrevented)return;try{u=new URL(l.getAttribute("href"),document.baseURI);}catch(x){return;}if(!/^https?:$/.test(u.protocol)||u.href.split("#")[0]===location.href.split("#")[0])return;e.preventDefault();parent.postMessage({type:"pi-open-link",url:u.href},"*");},true);addEventListener("keydown",function(e){if(e.key==="Escape"&&!e.defaultPrevented&&!e.isComposing)parent.postMessage({type:"pi-escape"},"*");});var h,f;function z(){var r=document.documentElement,v=Math.ceil(r.scrollHeight>r.clientHeight?r.scrollHeight:r.getBoundingClientRect().height),g=r.scrollHeight<=innerHeight+1&&v>=innerHeight-1;if(v===h&&g===f)return;h=v;f=g;parent.postMessage({type:"pi-size",height:v,fills:g},"*");}if(window.ResizeObserver){var o=new ResizeObserver(z);o.observe(document.documentElement);document.addEventListener("DOMContentLoaded",function(){if(document.body)o.observe(document.body);z();});}addEventListener("load",z);})();`;

/** What goes first in an inline page's head. */
export function inlineBootstrap(html: string): string {
    const css = `:root{color-scheme:dark;${rule(defaults("dark"))}}@media (prefers-color-scheme:light){:root{color-scheme:light;${rule(defaults("light"))}}}${BASE_CSS}`;

    return [
        /<meta\s[^<>]*charset/i.test(html.slice(0, 4096)) ? "" : '<meta charset="utf-8">',
        /<meta\s[^<>]*name\s*=\s*["']?viewport/i.test(html) ? "" : '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<style id="pi-theme">${css}</style>`,
        PAGE_SHIM,
        `<script>${BOOTSTRAP_SCRIPT}</script>`,
    ].join("");
}

/** An inline page as it is served: the bootstrap first in its head (or after its doctype, or first of all). */
export function inlinePage(html: string): string {
    const at = headStart(html);

    return `${html.slice(0, at)}${inlineBootstrap(html)}${html.slice(at)}`;
}

/** Embedded images (data: URIs) left out: what the 512 KB limit counts. */
export function pageBytes(html: string): number {
    return Buffer.byteLength(html.replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, ""));
}

/** A local image named by an absolute path: in `src=` or `url()`, quoted or not; `//host/…` is a web address. */
const LOCAL_IMAGE = /(\bsrc\s*=\s*|url\(\s*)(["']?)(?:file:\/\/)?(\/(?!\/)[^"'()\s<>]+?\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg))\2(?=[\s)>/]|$)/gi;

const MIME: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
    bmp: "image/bmp",
    ico: "image/x-icon",
    svg: "image/svg+xml",
};

/**
 * Whether bytes are an image of that kind, by their first bytes (an SVG by its root element): a renamed file that is
 * not one (a key, a .env) is never embedded.
 */
export function isImageBytes(bytes: Uint8Array, mime: string): boolean {
    const head = Buffer.from(bytes.subarray(0, 16));
    const ascii = head.toString("latin1");

    switch (mime) {
        case "image/png":
            return ascii.startsWith("\x89PNG\r\n\x1a\n");
        case "image/jpeg":
            return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
        case "image/gif":
            return ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a");
        case "image/webp":
            return ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP";
        case "image/avif":
            return ascii.slice(4, 8) === "ftyp" && /^avi[fs]$/.test(ascii.slice(8, 12));
        case "image/bmp":
            return ascii.startsWith("BM");
        case "image/x-icon":
            return head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0;
        case "image/svg+xml":
            return /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype[^>]*>\s*)?<svg[\s>]/i.test(Buffer.from(bytes.subarray(0, 4096)).toString("utf8"));
        default:
            return false;
    }
}

/**
 * The page with each local image it names by an absolute path embedded as a data: URI, read where the session works
 * (here or on its machine). A file that cannot be read, is too big, or is not the image its name says fails the publish,
 * naming it.
 */
export async function embedLocalImages(html: string, env: ExecutionEnv, context: Context): Promise<{ html: string; embedded: number }> {
    const paths = [...new Set([...html.matchAll(LOCAL_IMAGE)].map((match) => match[3]!))];
    const uris = new Map<string, string>();

    for (const path of paths) {
        const mime = MIME[path.slice(path.lastIndexOf(".") + 1).toLowerCase()]!;
        const read = await env.readBinaryFile(path, context);

        if (!read.ok) {
            throw new Error(`Could not embed the image ${path}: ${read.error.message}`);
        }

        if (read.value.byteLength > INLINE_IMAGE_MAX_BYTES) {
            throw new Error(`The image ${path} is ${read.value.byteLength} bytes; each embedded image is at most ${INLINE_IMAGE_MAX_BYTES}.`);
        }

        if (!isImageBytes(read.value, mime)) {
            throw new Error(`${path} is not a ${mime.slice(6)} image: only images are embedded.`);
        }

        uris.set(path, `data:${mime};base64,${Buffer.from(read.value).toString("base64")}`);
    }

    return {
        html: html.replace(LOCAL_IMAGE, (whole, before: string, quote: string, path: string) => `${before}${quote}${uris.get(path) ?? path}${quote}`),
        embedded: uris.size,
    };
}
