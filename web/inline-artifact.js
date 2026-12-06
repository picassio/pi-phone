// An inline artifact in the chat (PP-255, learnt from T3 Code's html_render, MIT): the page of an HTML version Pi
// published with `inline: true`, under the activity group that made it, so above Pi's reply whether the group is folded
// or not. It runs in the artifacts' sandbox (an opaque origin, no way into the app), in the app's theme, live
// (`page-theme.js`); the frame fits the page's height (`pi-size`), its http(s) links open outside the app
// (`pi-open-link`), and its text can go into the message box (`pi-compose`), as from the viewer. A bar above it zooms it,
// shows it full screen (the same frame, nothing reloads) and opens it in the viewer.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "./i18n.js";
import { ARTIFACT_SANDBOX, useComposeBridge } from "./pages.js";
import { themeFragment, usePageTheme, useThemeBridge } from "./page-theme.js";
import { useFitHeight } from "./run-frame.js";
import { openSheet } from "./store.js";
import { html, Icon } from "./ui.js";

/** In the chat the page has no ground of its own: the conversation's shows through. */
const IN_CHAT = { "--page": "transparent" };
/** How tall the frame grows to fit its page; past it the page scrolls inside (a long page is a card's). */
const MAX_HEIGHT = 2400;
const MIN_HEIGHT = 48;
/** Zoom steps: CSS zoom on the frame's stage, so the page lays out narrower (or wider) and fits again. */
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** The height each page last reported, so a frame drawn again (a reload of the list, a scroll back) opens at it. */
const heights = new Map();

export function InlineArtifact({ conversation, id, version, title }) {
    const key = `${conversation}/${id}@${version}`;
    const frame = useRef(null);
    const theme = usePageTheme();
    const [zoom, setZoom] = useState(1);
    const [full, setFull] = useState(false);
    const [height, fit] = useFitHeight(heights.get(key) ?? 160, MIN_HEIGHT, MAX_HEIGHT);
    // The first address stays: a new theme goes in a message, never by loading the page again.
    const [src] = useState(() => `a/${conversation}/${encodeURIComponent(id)}/${version}${themeFragment(IN_CHAT)}`);

    useComposeBridge(frame);
    useThemeBridge(frame, true, IN_CHAT);

    // Listening from the moment the frame is in the page: a quick page reports its height before effects run.
    useLayoutEffect(() => {
        const onMessage = (event) => {
            const data = event.data;

            if (frame.current === null || event.source !== frame.current.contentWindow || typeof data !== "object" || data === null) {
                return;
            }

            if (data.type === "pi-size" && Number.isFinite(data.height) && data.height > 0) {
                heights.set(key, data.height);
                fit(data.height, data.fills === true);
            } else if (data.type === "pi-escape") {
                // An Esc the page left alone, with the keys in it: full screen closes.
                setFull(false);
            } else if (data.type === "pi-open-link" && typeof data.url === "string" && /^https?:\/\//i.test(data.url)) {
                // Only right after the person's own click or tap in it: a page cannot open windows by itself.
                if (navigator.userActivation?.isActive !== false) {
                    window.open(data.url, "_blank", "noopener,noreferrer");
                }
            }
        };

        addEventListener("message", onMessage);

        return () => removeEventListener("message", onMessage);
    }, [key]);

    // Full screen: Esc goes back to the chat.
    useEffect(() => {
        if (!full) {
            return undefined;
        }

        const onKey = (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                setFull(false);
            }
        };

        addEventListener("keydown", onKey);

        return () => removeEventListener("keydown", onKey);
    }, [full]);

    const step = ZOOMS.indexOf(zoom);

    return html`<figure class=${`inline-artifact ${full ? "full" : ""}`} data-part="inline-artifact" data-artifact=${id} data-version=${version}>
        <figcaption class="inline-artifact-bar">
            <span class="inline-artifact-title" title=${title}>${title}</span>
            <button class="icon-button" data-part="inline-zoom-out" aria-label=${t("Zoom out")} title=${t("Zoom out")} disabled=${step === 0} onClick=${() => setZoom(ZOOMS[step - 1])}>
                <${Icon} name="minus" size=${16} />
            </button>
            <button class="inline-artifact-zoom" data-part="inline-zoom" title=${t("Reset zoom")} aria-label=${t("Reset zoom")} onClick=${() => setZoom(1)}>${Math.round(zoom * 100)}%</button>
            <button class="icon-button" data-part="inline-zoom-in" aria-label=${t("Zoom in")} title=${t("Zoom in")} disabled=${step === ZOOMS.length - 1} onClick=${() => setZoom(ZOOMS[step + 1])}>
                <${Icon} name="plus" size=${16} />
            </button>
            <button
                class="icon-button"
                data-part="inline-full"
                aria-pressed=${full}
                aria-label=${full ? t("Back to the conversation (Esc)") : t("Full screen")}
                title=${full ? t("Back to the conversation (Esc)") : t("Full screen")}
                onClick=${() => setFull(!full)}
            >
                <${Icon} name=${full ? "close" : "fit"} size=${16} />
            </button>
            <button class="icon-button" data-part="inline-open" aria-label=${t("Open in the viewer")} title=${t("Open in the viewer")} onClick=${() => openSheet({ type: "viewer", id, version })}>
                <${Icon} name="external" size=${16} />
            </button>
        </figcaption>
        <div class="inline-artifact-stage" style=${full ? `zoom:${zoom}` : `zoom:${zoom};height:${height}px`}>
            <iframe
                ref=${frame}
                src=${src}
                sandbox=${ARTIFACT_SANDBOX}
                allow="fullscreen; clipboard-write; accelerometer; gyroscope"
                referrerpolicy="no-referrer"
                title=${title}
                style=${`color-scheme:${theme.mode}`}
            ></iframe>
        </div>
    </figure>`;
}
