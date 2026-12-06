// Artifacts and images, each in a viewer of its own. Images zoom by pinching, double-tapping, the wheel, or the bar's
// buttons.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, attempt, canSteer, closeSheet, notify, openSheet, store } from "../store.js";
import { downloadImage } from "../download.js";
import { OpenUiFrame } from "../openui.js";
import { ARTIFACT_SANDBOX, KeepButton, themeQuery, useComposeBridge } from "../pages.js";
import { themeFragment, useThemeBridge } from "../page-theme.js";
import { modeOf, paletteOf } from "../theme.js";
import { formatBytes, html, Icon, Sheet, timeAgo } from "../ui.js";
import { t, tn } from "../i18n.js";

/**
 * Delete an artifact with all its versions, after a confirm (PP-573): for whoever steers. The view follows the
 * conversation's artifacts, so its card goes by itself. `then` runs once it is gone.
 */
function deleteArtifact(artifact, then = () => {}) {
    const count = artifact.versions.length;

    if (
        !confirm(
            tn(
                count,
                "Delete “{title}” for good?\n\nIts one version goes, and so does its page on anyone's rail. Pi's messages that published it stay.",
                "Delete “{title}” for good?\n\nAll its {n} versions go, and so does its page on anyone's rail. Pi's messages that published it stay.",
                { title: artifact.title },
            ),
        )
    ) {
        return;
    }

    attempt(async () => {
        await api(`c/${store.state.view.conversation.id}/artifacts/${encodeURIComponent(artifact.id)}`, undefined, { method: "DELETE" });
        notify("info", t("Deleted “{title}”.", { title: artifact.title }));
        then();
    });
}

export function ArtifactsSheet() {
    const { artifacts } = store.state.view;
    const items = [...artifacts].sort(
        (a, b) => (b.versions.at(-1)?.createdAt ?? 0) - (a.versions.at(-1)?.createdAt ?? 0),
    );

    return html`<${Sheet} title=${t("Artifacts")} onClose=${closeSheet} wide=${true}>
        ${
            items.length === 0 &&
            html`<p class="muted">
                ${t("No artifacts yet. Ask Pi to build something you can look at: a chart, a demo, a game.")}
            </p>`
        }
        <div class="artifact-grid">
            ${items.map((artifact) =>
                [...artifact.versions].reverse().map(
                    (version, index) => html`<div class="artifact-tile" key=${`${artifact.id}@${version.version}`}>
                    ${
                        // On its newest card: it deletes every version.
                        index === 0 &&
                        canSteer() &&
                        html`<button
                            class="icon-button artifact-delete"
                            data-part="artifact-delete"
                            title=${t("Delete with all its versions")}
                            aria-label=${t("Delete {title}", { title: artifact.title })}
                            onClick=${() => deleteArtifact(artifact)}
                        >
                            <${Icon} name="trash" size=${16} />
                        </button>`
                    }
                    <button
                        class="artifact-card"
                        onClick=${() => openSheet({ type: "viewer", id: artifact.id, version: version.version })}
                    >
                        <span class="artifact-cover" aria-hidden="true">
                            <${Icon} name="file" size=${24} />
                            <span>${artifact.type}</span>
                        </span>
                        <span class="artifact-info">
                            <span class="artifact-name">${artifact.title}</span>
                            <span class="muted small mono">${artifact.id}</span>
                            <span class="muted small mono">
                                ${artifact.type} v${version.version} · ${formatBytes(version.size)} · ${timeAgo(version.createdAt)}
                            </span>
                        </span>
                    </button>
                    </div>`,
                ),
            )}
        </div>
    <//>`;
}

export function ArtifactViewer({ id, version }) {
    const { view } = store.state;
    const artifact = view.artifacts.find((each) => each.id === id);
    const [shown, setShown] = useState(version ?? artifact?.versions.at(-1)?.version);
    const [nonce, setNonce] = useState(0);
    const frame = useRef(null);
    const latest = artifact?.versions.at(-1)?.version;

    // Its one way into the app: text into the message box (PP-370), as on a kept page.
    useComposeBridge(frame);
    const theme = artifact?.type === "markdown" ? themeQuery() : "";
    const src = `a/${view.conversation.id}/${encodeURIComponent(id)}/${shown ?? "latest"}${theme}`;
    // An inline version (PP-255) takes the app's theme: in its address for the first paint, then live.
    const inline = artifact?.versions.find((each) => each.version === (shown ?? latest))?.inline === true;
    const frameSrc = useMemo(() => (inline ? `${src}${themeFragment()}` : src), [src, nonce, inline]);

    useThemeBridge(frame, inline);

    return html`<div class="viewer">
        <header class="viewer-head">
            <div class="viewer-title">
                <strong>${artifact?.title ?? id}</strong>
                <span class="muted small">
                    ${t("{type} · version {version}", { type: artifact?.type ?? "", version: shown })}
                    ${latest && shown !== latest ? html` · <button class="link" onClick=${() => setShown(latest)}>${t("latest is v{version}", { version: latest })}</button>` : ""}
                </span>
            </div>
            ${
                artifact &&
                artifact.versions.length > 1 &&
                html`<select
                    aria-label=${t("Version")}
                    value=${shown}
                    onChange=${(event) => setShown(Number(event.currentTarget.value))}
                >
                    ${[...artifact.versions]
                        .reverse()
                        .map(
                            (each) => html`<option value=${each.version}>v${each.version}</option>`,
                        )}
                </select>`
            }
            ${artifact && html`<${KeepButton} conversation=${view.conversation.id} artifact=${id} />`}
            ${
                artifact &&
                canSteer() &&
                html`<button class="icon-button" data-part="artifact-delete" title=${t("Delete with all its versions")} aria-label=${t("Delete {title}", { title: artifact.title })} onClick=${() => deleteArtifact(artifact, closeSheet)}>
                    <${Icon} name="trash" />
                </button>`
            }
            <button class="icon-button" title=${t("Reload")} aria-label=${t("Reload")} onClick=${() => setNonce(nonce + 1)}>
                <${Icon} name="reload" />
            </button>
            <a class="button small" href=${src} target="_blank" rel="noopener">${t("Open tab")}</a>
            <button class="icon-button" onClick=${closeSheet} aria-label=${t("Close")}>
                <${Icon} name="close" />
            </button>
        </header>
        ${
            artifact?.type === "openui"
                ? html`<${OpenUiFrame} key=${`${src}#${nonce}`} src=${`${src}?theme=${modeOf(paletteOf()) === "dark" ? "dark" : "light"}`} title=${artifact.title} fill />`
                : html`<iframe
            key=${`${src}#${nonce}`}
            ref=${frame}
            src=${frameSrc}
            sandbox=${ARTIFACT_SANDBOX}
            allow="fullscreen; clipboard-write; accelerometer; gyroscope"
            title=${artifact?.title ?? id}
        ></iframe>`
        }
    </div>`;
}

const MIN = 1;
const MAX = 8;
/** What a double tap zooms to from fit. */
const DOUBLE = 2.5;
/** Two taps this close in time and place are a double tap. */
const DOUBLE_MS = 300;
const DOUBLE_PX = 30;
/** A press that moves less than this is a tap. */
const TAP_PX = 8;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * An image full screen. At fit, a tap beside the image closes it; zoomed, one finger (or the mouse) pans it, two pinch.
 * Inside the Android app there is no Open: a link out would take the app's only page away.
 */
export function ImageViewer({ src, alt }) {
    // Scale, and the image's offset from the stage's center, in screen pixels.
    const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
    const viewRef = useRef(view);
    const stage = useRef(null);
    const image = useRef(null);
    const pointers = useRef(new Map());
    const gesture = useRef(null);
    const lastTap = useRef(null);
    const inApp = Boolean(window.PiPhoneApp);

    viewRef.current = view;

    /** Keep the image covering what it can: no panning past its edges, centered on an axis where it fits. */
    const bounded = ({ scale, x, y }) => {
        const box = stage.current?.getBoundingClientRect();
        const img = image.current;

        if (!box || !img) {
            return { scale, x, y };
        }

        const room = (size, shown) => Math.max(0, (shown * scale - size) / 2);

        return {
            scale,
            x: clamp(x, -room(box.width, img.offsetWidth), room(box.width, img.offsetWidth)),
            y: clamp(y, -room(box.height, img.offsetHeight), room(box.height, img.offsetHeight)),
        };
    };

    /** Zoom to `scale`, keeping the point at (`cx`, `cy`) on screen where it is. */
    const zoomAt = (scale, cx, cy) => {
        const box = stage.current.getBoundingClientRect();
        const now = viewRef.current;
        const next = clamp(scale, MIN, MAX);
        // The point under (cx, cy), relative to the stage's center, before and after.
        const px = cx - box.left - box.width / 2;
        const py = cy - box.top - box.height / 2;
        const ratio = next / now.scale;

        setView(
            next === MIN
                ? { scale: MIN, x: 0, y: 0 }
                : bounded({ scale: next, x: px - (px - now.x) * ratio, y: py - (py - now.y) * ratio }),
        );
    };

    const zoomBy = (factor) => {
        const box = stage.current.getBoundingClientRect();

        zoomAt(viewRef.current.scale * factor, box.left + box.width / 2, box.top + box.height / 2);
    };

    useEffect(() => {
        const onKey = (event) => {
            if (event.key === "Escape") {
                closeSheet();
            } else if (event.key === "+" || event.key === "=") {
                zoomBy(1.5);
            } else if (event.key === "-") {
                zoomBy(1 / 1.5);
            } else if (event.key === "0") {
                setView({ scale: 1, x: 0, y: 0 });
            }
        };

        addEventListener("keydown", onKey);

        return () => removeEventListener("keydown", onKey);
    }, []);

    const spread = () => {
        const [a, b] = [...pointers.current.values()];

        return {
            distance: Math.hypot(a.x - b.x, a.y - b.y),
            cx: (a.x + b.x) / 2,
            cy: (a.y + b.y) / 2,
        };
    };

    const onPointerDown = (event) => {
        if (event.target.closest(".lightbox-bar")) {
            return;
        }

        stage.current.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

        if (pointers.current.size === 2) {
            gesture.current = { kind: "pinch", start: spread(), view: viewRef.current };
        } else if (pointers.current.size === 1) {
            gesture.current = {
                kind: "pan",
                x: event.clientX,
                y: event.clientY,
                view: viewRef.current,
                moved: false,
            };
        }
    };

    const onPointerMove = (event) => {
        if (!pointers.current.has(event.pointerId)) {
            return;
        }

        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const now = gesture.current;

        if (now?.kind === "pinch" && pointers.current.size === 2) {
            const { distance, cx, cy } = spread();
            const scale = clamp((now.view.scale * distance) / now.start.distance, MIN, MAX);
            const box = stage.current.getBoundingClientRect();
            // The pinch's starting center, relative to the stage's center, follows the fingers' center.
            const sx = now.start.cx - box.left - box.width / 2;
            const sy = now.start.cy - box.top - box.height / 2;
            const ratio = scale / now.view.scale;

            setView(
                bounded({
                    scale,
                    x: sx - (sx - now.view.x) * ratio + (cx - now.start.cx),
                    y: sy - (sy - now.view.y) * ratio + (cy - now.start.cy),
                }),
            );
        } else if (now?.kind === "pan") {
            const dx = event.clientX - now.x;
            const dy = event.clientY - now.y;

            if (Math.hypot(dx, dy) > TAP_PX) {
                now.moved = true;
            }

            if (now.view.scale > MIN) {
                setView(bounded({ scale: now.view.scale, x: now.view.x + dx, y: now.view.y + dy }));
            }
        }
    };

    const onPointerUp = (event) => {
        if (!pointers.current.delete(event.pointerId)) {
            return;
        }

        const now = gesture.current;

        if (now?.kind === "pinch") {
            // One finger still down pans on from where the pinch left the image.
            const [rest] = [...pointers.current.values()];

            gesture.current = rest
                ? { kind: "pan", x: rest.x, y: rest.y, view: viewRef.current, moved: true }
                : null;
            // A pinch let go almost at fit snaps to it.
            if (viewRef.current.scale < 1.05) {
                setView({ scale: 1, x: 0, y: 0 });
            }

            return;
        }

        gesture.current = null;

        if (now?.kind !== "pan" || now.moved || event.type === "pointercancel") {
            return;
        }

        // A tap: a second one soon after, close by, is a double tap.
        const tap = { at: Date.now(), x: event.clientX, y: event.clientY };
        const last = lastTap.current;

        if (last && tap.at - last.at < DOUBLE_MS && Math.hypot(tap.x - last.x, tap.y - last.y) < DOUBLE_PX) {
            lastTap.current = null;
            clearTimeout(last.timer);

            if (viewRef.current.scale > MIN) {
                setView({ scale: 1, x: 0, y: 0 });
            } else {
                zoomAt(DOUBLE, tap.x, tap.y);
            }

            return;
        }

        // A single tap beside the image at fit closes it, once it is clear no second tap follows.
        const beside = !image.current?.contains(event.target);

        tap.timer = setTimeout(() => {
            if (lastTap.current === tap) {
                lastTap.current = null;

                if (beside && viewRef.current.scale === MIN) {
                    closeSheet();
                }
            }
        }, DOUBLE_MS);
        lastTap.current = tap;
    };

    const onWheel = (event) => {
        event.preventDefault();
        zoomAt(viewRef.current.scale * Math.exp(-event.deltaY / 300), event.clientX, event.clientY);
    };

    useEffect(() => {
        const element = stage.current;

        // Not passive: the wheel zooms the image, not the page.
        element.addEventListener("wheel", onWheel, { passive: false });

        return () => element.removeEventListener("wheel", onWheel);
    }, []);

    const zoomed = view.scale > MIN;

    return html`<div
        class=${`lightbox ${zoomed ? "zoomed" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label=${alt || t("Image")}
        ref=${stage}
        onPointerDown=${onPointerDown}
        onPointerMove=${onPointerMove}
        onPointerUp=${onPointerUp}
        onPointerCancel=${onPointerUp}
    >
        <img
            ref=${image}
            src=${src}
            alt=${alt ?? ""}
            draggable="false"
            style=${`transform: translate(${view.x}px, ${view.y}px) scale(${view.scale})`}
        />
        <div class="lightbox-bar">
            <span class="lightbox-title">${alt ?? ""}</span>
            <button class="icon-button" onClick=${() => zoomBy(1 / 1.5)} disabled=${!zoomed} aria-label=${t("Zoom out")}>
                <span aria-hidden="true">−</span>
            </button>
            <button
                class="link small lightbox-zoom"
                onClick=${() => setView({ scale: 1, x: 0, y: 0 })}
                title=${t("Fit to the screen")}
            >
                ${Math.round(view.scale * 100)}%
            </button>
            <button class="icon-button" onClick=${() => zoomBy(1.5)} disabled=${view.scale >= MAX} aria-label=${t("Zoom in")}>
                <span aria-hidden="true">+</span>
            </button>
            <button class="button small" onClick=${() => attempt(() => downloadImage(src, alt))}>${t("Download")}</button>
            ${!inApp && html`<a class="button small" href=${src} target="_blank" rel="noopener">${t("Open")}</a>`}
            <button class="icon-button" onClick=${closeSheet} aria-label=${t("Close")}>
                <${Icon} name="close" />
            </button>
        </div>
    </div>`;
}
