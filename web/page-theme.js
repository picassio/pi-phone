// The app's theme for an inline artifact's page (PP-255, learnt from T3 Code's html_render, MIT): the app's own colours,
// as the page in front of the person has them now (every theme, its looks, light and dark), under shadcn/ui's names,
// which models know. The page is in the artifacts' sandbox and cannot see them: they go in its address (`#pi-theme=`),
// for its first paint, and in `pi-theme` messages each time the look changes (`src/server/inline-artifact.ts`).
import { useEffect, useState } from "preact/hooks";

/** A page's variable, and the app's it takes (style.css), checked for contrast in every palette (PP-399). */
const COLORS = {
    "--background": "--bg",
    "--foreground": "--body",
    "--card": "--card",
    "--card-foreground": "--text",
    "--popover": "--card-2",
    "--popover-foreground": "--text",
    "--primary": "--accent-fill",
    "--primary-foreground": "--accent-ink",
    "--secondary": "--raised",
    "--secondary-foreground": "--text",
    "--muted": "--card-2",
    "--muted-foreground": "--muted",
    // shadcn/ui's accent is a quiet surface (a hovered row), not the brand's colour: that is --primary.
    "--accent": "--raised",
    "--accent-foreground": "--text",
    "--destructive": "--err",
    "--destructive-foreground": "--accent-ink",
    "--success": "--ok",
    "--warning": "--warn",
    "--border": "--line",
    "--input": "--line-strong",
    "--ring": "--focus-ring",
    // Lines and marks: the accent as words, the status colours and code's, each readable on the ground.
    "--chart-1": "--accent",
    "--chart-2": "--ok",
    "--chart-3": "--warn",
    "--chart-4": "--hl-kw",
    "--chart-5": "--hl-op",
    "--chart-6": "--err",
};
/** Variables taken as they are. */
const PLAIN = {
    "--radius": "--r-card",
    "--font-sans": "--sans",
    "--font-mono": "--mono",
    "--font-size": "--text-size",
};

let probe = null;
let paint = null;

const hex2 = (value) => value.toString(16).padStart(2, "0");

/**
 * A colour as `#rrggbb` (or `rgba(…)`), which every chart library reads: the app's `color-mix()` in oklab or srgb,
 * as the browser computes it, painted on one pixel and read back in sRGB.
 */
function resolve(app) {
    if (probe === null) {
        probe = document.createElement("span");
        probe.hidden = true;
        probe.setAttribute("aria-hidden", "true");
        const canvas = document.createElement("canvas");

        canvas.width = 1;
        canvas.height = 1;
        paint = canvas.getContext("2d", { willReadFrequently: true });
    }

    if (!probe.isConnected) {
        document.body.append(probe);
    }

    probe.style.color = `var(${app})`;
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = getComputedStyle(probe).color;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;

    return a === 255 ? `#${hex2(r)}${hex2(g)}${hex2(b)}` : `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 1000) / 1000})`;
}

/** The theme now: `{ mode, vars }`. */
function compute() {
    const root = getComputedStyle(document.documentElement);
    const vars = {};

    for (const [name, app] of Object.entries(COLORS)) {
        vars[name] = resolve(app);
    }

    for (const [name, app] of Object.entries(PLAIN)) {
        const value = root.getPropertyValue(app).trim();

        if (value !== "") {
            vars[name] = value;
        }
    }

    return { mode: document.documentElement.dataset.mode === "light" ? "light" : "dark", vars };
}

let current = null;
let currentKey = "";
const listeners = new Set();
let watching = false;
let frame = 0;
let later = 0;

function refresh() {
    const next = compute();
    const key = JSON.stringify(next);

    if (key === currentKey) {
        return;
    }

    current = next;
    currentKey = key;

    for (const listener of listeners) {
        listener(next);
    }
}

/**
 * Look again after the look may have changed: at the next frame, and once a theme's stylesheets (loaded with @import)
 * had time to arrive.
 */
function schedule() {
    if (frame === 0) {
        frame = requestAnimationFrame(() => {
            frame = 0;
            refresh();
        });
    }

    clearTimeout(later);
    later = setTimeout(refresh, 700);
}

/** Watch what a change of look touches: <html>'s attributes and style, the palette and theme layers in <head>. */
function watch() {
    if (watching) {
        return;
    }

    watching = true;
    const observer = new MutationObserver(schedule);

    observer.observe(document.documentElement, { attributes: true });
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", schedule);
}

/** The theme now, watched from the first ask on. */
export function pageTheme() {
    watch();

    if (current === null) {
        refresh();
    }

    return current;
}

/** The theme with a frame's own variables over it (the chat's frame: no ground of its own, `--page`). */
const withVars = (theme, extra) => (extra === undefined ? theme : { mode: theme.mode, vars: { ...theme.vars, ...extra } });

/** The theme for a page's address: its first paint. */
export function themeFragment(extra) {
    return `#pi-theme=${encodeURIComponent(JSON.stringify(withVars(pageTheme(), extra)))}`;
}

/** The theme, rendering again when it changes. */
export function usePageTheme() {
    const [theme, setTheme] = useState(pageTheme);

    useEffect(() => {
        listeners.add(setTheme);
        setTheme(pageTheme());

        return () => listeners.delete(setTheme);
    }, []);

    return theme;
}

/**
 * Keep a frame's page in the theme: each change of look posted to it, and the look on each load (a change while it
 * loaded). Only while `on`: an inline version's page; any other page keeps its own look.
 */
export function useThemeBridge(frameRef, on, extra) {
    useEffect(() => {
        const frame = frameRef.current;

        if (!on || frame === null) {
            return undefined;
        }

        const post = (theme) => frame.contentWindow?.postMessage({ type: "pi-theme", theme: withVars(theme, extra) }, "*");
        const onLoad = () => post(pageTheme());

        listeners.add(post);
        frame.addEventListener("load", onLoad);

        return () => {
            listeners.delete(post);
            frame.removeEventListener("load", onLoad);
        };
    }, [on, frameRef.current]);
}
