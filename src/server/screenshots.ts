/**
 * Screenshots (DESIGN.md section 4): Pi sees what it made. The app's background service renders a page in an off-screen
 * WebView of the app (PiService.java's renderer), at the widths asked, signed in as the app's own WebView is, and posts
 * each picture back; the `screenshot` tool (`extensions/screenshot.ts`) gives them to Pi as images.
 *
 * The service long-polls `GET /api/phone/renders?after=<seq>` (as notifications poll `/api/phone/events`), renders each
 * request in turn, and answers `POST /api/phone/renders/<id>` with `{ shots: [{ width, height, jpeg (base64) }] }` or
 * `{ error }`. Requests are kept in memory: one that no service took, or answered, within its time fails, saying so.
 *
 * A renderer (the phone's `Renderer.java`, the server edition's `chrome-renderer.ts`) renders one request at a time, in
 * the order they came. So a request's time runs while it is first in line, not while it waits behind others (PP-429:
 * the artifact check's three widths, each given 40 s, timed out behind each other on a busy CI runner).
 */

/** What the service renders: an address on the app's server, or any http(s) page. */
import { FINISH_ANIMATIONS, layoutCheck, type LayoutReport, parseLayout, ROOT_HEIGHT } from "./layout-check.ts";
import { type RenderStep, stepsScript } from "./render-steps.ts";

export type RenderRequest = {
    seq: number;
    id: string;
    url: string;
    /** CSS pixel widths, each one picture. */
    widths: number[];
    /** Capture the whole page (up to `maxHeight`), not only the first screen. */
    fullPage: boolean;
    /** Tallest picture, in CSS pixels. */
    maxHeight: number;
    /** Wait after the page loads, for scripts, fonts, and pictures from the network. */
    settleMs: number;
    /**
     * A script the page runs just before it is drawn (`layout-check.ts`): its JSON text comes back with the shot. It
     * starts by finishing the animations still running (`FINISH_ANIMATIONS`, PP-521), so the picture, drawn after it,
     * shows where they end; this way every renderer does so, the app on the phone as it is too.
     */
    check: string;
    /**
     * Steps run before each width's check and picture (PP-423, `render-steps.ts`): the script that runs them, "" for none,
     * and how many; a renderer that ran them answers `steps` with that count in each shot.
     */
    steps: string;
    stepCount: number;
    /** A script the renderer runs once the page settled, for how tall a whole-page picture is (`PAGE_HEIGHT`, PP-440). */
    height: string;
    /**
     * The WebView profile the phone renders in (PP-500): `pi-browser`, Pi's browser's, with the sign-ins the session made
     * there; "" for the app's own. A renderer that used it answers `profile` with it in each shot.
     */
    profile: string;
};

/** The app on the phone renders without something the request needs (steps, a profile): update it. */
class OldApp extends Error {}

/** What a render takes besides its address and widths. */
export type RenderOptions = {
    widths: number[];
    fullPage?: boolean;
    maxHeight?: number;
    settleMs?: number;
    timeoutMs?: number;
    check?: string;
    steps?: readonly RenderStep[];
    /** Render in Pi's browser's WebView profile on the phone (PP-500). */
    profile?: "pi-browser";
};

/** A request to render `url`, as a renderer takes it (`seq` and `id` 0 and "" until `Screenshots` queues it). */
export function renderRequest(
    url: string,
    { widths, fullPage = true, maxHeight = 4000, settleMs = 1500, check = layoutCheck(), steps = [], profile }: RenderOptions,
): RenderRequest {
    return {
        seq: 0,
        id: "",
        url,
        widths,
        fullPage,
        maxHeight,
        settleMs,
        check: `${FINISH_ANIMATIONS}\n${check}`,
        steps: steps.length === 0 ? "" : stepsScript(steps),
        stepCount: steps.length,
        height: PAGE_HEIGHT,
        profile: profile ?? "",
    };
}

/**
 * A renderer's shot, checked: `{ width, height, parts: [jpeg base64], check?, steps?, profile? }`. A request with steps
 * or a profile needs a renderer that says it used them (an app from before them draws the page without), else it fails
 * saying to update the app.
 */
export function parseShot(request: RenderRequest, shot: unknown): Shot {
    const each = (typeof shot === "object" && shot !== null ? shot : {}) as { width?: unknown; height?: unknown; parts?: unknown; check?: unknown; steps?: unknown; profile?: unknown };

    // An app from before steps (PP-423) draws the page without them: a picture of another state, never passed off.
    if (request.stepCount > 0 && each.steps !== request.stepCount) {
        throw new OldApp("This pi-phone app does not run steps before a screenshot yet: update it (Menu › Check for app updates), or take the screenshot without steps.");
    }

    // One from before PP-500 renders without Pi's browser's sign-ins: the sign-in page, never passed off as the page.
    if (request.profile !== "" && each.profile !== request.profile) {
        throw new OldApp("This pi-phone app does not render with Pi's browser's sign-ins yet: update it (Menu › Check for app updates), then take the screenshot again.");
    }

    if (typeof each.width !== "number" || typeof each.height !== "number" || !Array.isArray(each.parts) || each.parts.length === 0 || !each.parts.every((part) => typeof part === "string")) {
        throw new Error("A shot is { width, height, parts: [jpeg] }.");
    }

    const layout = parseLayout(each.check, each.width);

    return {
        width: each.width,
        height: each.height,
        parts: (each.parts as string[]).map((part) => Buffer.from(part, "base64")),
        ...(layout === undefined ? {} : { layout }),
        ...(typeof each.check === "string" ? { check: each.check } : {}),
    };
}

/**
 * Keeps a document that scrolls itself as it is in the view it was measured in (PP-552), before it is laid out as tall as
 * its picture: what the view's height sizes is turned into pixels at that height. Lengths in vh, svh, lvh, dvh, vb, vmin
 * and vmax in its style sheets (those it may read: another site's are left), shadow roots' and adopted ones, and style
 * attributes; media queries on the view's height, aspect ratio or orientation are held to what they matched; and an
 * html as tall as the view by a percentage keeps that height. Once per page; `window.__piViewKept` keeps the view's
 * height, so the layout check says when the page grew anyway (`grown`: a script that sizes it from innerHeight on
 * resize, as a --vh property does, or another site's style sheet).
 */
const FREEZE_VIEW = `(() => {
    if (window.__piViewKept) return;
    const H = innerHeight, W = innerWidth, units = { vh: H, vb: H, vmin: Math.min(W, H), vmax: Math.max(W, H) };
    const length = /(-?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)[sld]?(vh|vb|vmin|vmax)(?![\\w-])/gi;
    const px = (text) => text.replace(length, (all, n, unit) => +(Number(n) * units[unit.toLowerCase()] / 100).toFixed(3) + 'px');
    const keep = (style) => { const text = style.cssText; length.lastIndex = 0; if (length.test(text)) style.cssText = px(text); };
    const sized = /height|aspect-ratio|orientation/i;
    const rules = (list) => {
        for (const rule of Array.from(list)) {
            if (rule.media && rule.type === 4 && sized.test(rule.media.mediaText)) rule.media.mediaText = matchMedia(rule.media.mediaText).matches ? 'all' : 'not all';
            if (rule.style) keep(rule.style);
            if (rule.cssRules) rules(rule.cssRules);
        }
    };
    const sheet = (s) => { try { rules(s.cssRules); } catch {} };
    const root = (doc) => {
        for (const s of Array.from(doc.styleSheets || [])) sheet(s);
        for (const s of doc.adoptedStyleSheets || []) sheet(s);
        for (const e of doc.querySelectorAll('*')) {
            if (e.hasAttribute('style')) keep(e.style);
            if (e.shadowRoot) root(e.shadowRoot);
        }
    };
    const html = document.documentElement, was = html.getAttribute('style'), now = html.getBoundingClientRect().height;
    html.style.setProperty('height', 'auto', 'important');
    html.style.setProperty('min-height', '0', 'important');
    const auto = html.getBoundingClientRect().height;
    if (was === null) html.removeAttribute('style'); else html.setAttribute('style', was);
    root(document);
    if (Math.abs(now - H) < 1 && Math.abs(auto - now) >= 1) html.style.setProperty('height', H + 'px', 'important');
    window.__piViewKept = H;
})()`;

/**
 * How tall the whole page is, in CSS pixels, for a full-page picture (PP-440): the document's height; or for a page that
 * does not scroll itself but inside a box of half the view or more (an app shell's main area), the view's height plus
 * what that box hides below. Laid out that tall, a box sized by the view (100vh, a flex column) shows all of it; the
 * layout check says what one of a fixed height still hides.
 *
 * A document that scrolls itself keeps the view it was measured in (PP-552, `FREEZE_VIEW`): laid out as tall as the
 * picture, its 100svh first screen grew by as much and pushed the rest out of the picture (a 1018 px picture of the
 * first screen only).
 *
 * A body that scrolls itself (PP-147: html and body 100% tall, html's overflow hidden, body's auto) is such a box, not the
 * document: its scrollHeight is what it hides, not the document's height. Taken as the document's, the view was frozen at
 * one screen and the picture was that screen with white below it.
 */
export const PAGE_HEIGHT =
    `(() => { ${ROOT_HEIGHT} const root = rootHeight(); let hidden = 0; ` +
    `if (root > innerHeight + 1) { ${FREEZE_VIEW}; return Math.ceil(rootHeight()); } ` +
    "for (const e of document.body ? [...(bodyBoxed() ? [document.body] : []), ...document.body.querySelectorAll('*')] : []) { " +
    "if (e.clientHeight < innerHeight / 2 || e.clientWidth < innerWidth / 2 || e.scrollHeight <= e.clientHeight || !/^(auto|scroll|overlay)$/.test(getComputedStyle(e).overflowY)) continue; " +
    "hidden = Math.max(hidden, e.scrollHeight - e.clientHeight); } " +
    "return Math.ceil(Math.max(root, innerHeight + hidden)); })()";

/** A picture of the page at one width: `width` × `height` CSS pixels, as JPEGs from the top, each at most 2000 tall. */
export type Shot = {
    width: number;
    height: number;
    parts: Buffer[];
    layout?: LayoutReport;
    /** What the request's script answered, as it came (another script than the layout check: the redlines' measure, PP-398). */
    check?: string;
};

/**
 * What the screenshot tool and the artifact check render by default: a phone's width, a desktop's and a large screen's
 * (PP-420: the owner found 1280 not enough), in CSS pixels. A 1920 px picture is sent as it is, not scaled: under the
 * 2000 px a side models take, and its text as sharp as the 1280 one's.
 */
export const DEFAULT_WIDTHS = [390, 1280, 1920];

/** How long a poll waits for a request before it answers with none. */
export const RENDER_POLL_MS = 50_000;
/** A service that polled within this is there to render. */
const PRESENT_MS = RENDER_POLL_MS + 20_000;
const KEPT = 20;

type Pending = {
    request: RenderRequest;
    resolve: (shots: Shot[]) => void;
    reject: (error: Error) => void;
    timeoutMs: number;
    /** Running once the request is first in line. */
    timer: NodeJS.Timeout | undefined;
    /** A renderer's poll has taken it. */
    taken: boolean;
};

export class Screenshots {
    #seq = 0;
    readonly #requests: RenderRequest[] = [];
    readonly #pending = new Map<string, Pending>();
    readonly #waiting = new Set<() => void>();
    #lastPoll = 0;

    /** Whether the app's service polls now: it renders only on the phone, with the app installed. */
    present(): boolean {
        return Date.now() - this.#lastPoll < PRESENT_MS;
    }

    /** Render `url` at each width; resolves with one picture per width, or fails saying why. */
    render(url: string, options: RenderOptions): Promise<Shot[]> {
        if (!this.present()) {
            return Promise.reject(new Error("No phone is rendering: screenshots need the pi-phone app's service, which polls the server on the phone itself."));
        }

        const timeoutMs = options.timeoutMs ?? 90_000;
        const request: RenderRequest = { ...renderRequest(url, options), seq: ++this.#seq, id: crypto.randomUUID() };

        this.#requests.push(request);

        if (this.#requests.length > KEPT) {
            this.#requests.shift();
        }

        return new Promise<Shot[]>((resolve, reject) => {
            this.#pending.set(request.id, { request, resolve, reject, timeoutMs, timer: undefined, taken: false });
            this.#clock();

            for (const wake of [...this.#waiting]) {
                wake();
            }
        });
    }

    /**
     * Start the time of the request first in line (the oldest that waits: the one being rendered). When it runs out on a
     * request no renderer took, nobody renders now: the ones behind it fail with it, rather than each waiting its time.
     */
    #clock(): void {
        const first = this.#pending.values().next().value;

        if (first === undefined || first.timer !== undefined) {
            return;
        }

        first.timer = setTimeout(() => {
            const failed = first.taken ? [first] : [...this.#pending.values()];

            for (const each of failed) {
                clearTimeout(each.timer);
                this.#pending.delete(each.request.id);
                each.reject(new Error(`The phone did not render ${each.request.url} within ${Math.round(each.timeoutMs / 1000)} seconds.`));
            }

            this.#clock();
        }, first.timeoutMs);
    }

    /** For the service: requests after `after` still waiting for an answer, waiting up to `RENDER_POLL_MS` for one. */
    async after(after: number, signal: AbortSignal): Promise<{ seq: number; requests: RenderRequest[] }> {
        this.#lastPoll = Date.now();
        const open = () => this.#requests.filter((request) => request.seq > after && this.#pending.has(request.id));

        if (after < 0) {
            // A service that (re)started takes what still waits.
            return { seq: this.#seq, requests: this.#take(this.#requests.filter((request) => this.#pending.has(request.id))) };
        }

        if (open().length === 0) {
            await new Promise<void>((resolve) => {
                const wake = () => {
                    clearTimeout(timer);
                    this.#waiting.delete(wake);
                    resolve();
                };
                const timer = setTimeout(wake, RENDER_POLL_MS);

                this.#waiting.add(wake);
                signal.addEventListener("abort", wake, { once: true });
            });
        }

        this.#lastPoll = Date.now();

        return { seq: this.#seq, requests: this.#take(open()) };
    }

    #take(requests: RenderRequest[]): RenderRequest[] {
        for (const request of requests) {
            this.#pending.get(request.id)!.taken = true;
        }

        return requests;
    }

    /** The service's answer: pictures (base64 JPEG), or why it could not render. */
    answer(id: string, body: { shots?: unknown; error?: unknown }): void {
        const pending = this.#pending.get(id);

        if (pending === undefined) {
            throw new Error("No such render waits (it timed out, or was answered).");
        }

        this.#pending.delete(id);
        clearTimeout(pending.timer);
        this.#clock();

        if (typeof body.error === "string") {
            pending.reject(new Error(`The phone could not render ${pending.request.url}: ${body.error}`));

            return;
        }

        const shots = Array.isArray(body.shots) ? body.shots : [];
        let parsed: Shot[];

        try {
            parsed = shots.map((shot: unknown) => parseShot(pending.request, shot));
        } catch (error) {
            pending.reject(error instanceof Error ? error : new Error(String(error)));

            // An app too old for the request is the caller's answer alone; a malformed shot is the service's too.
            if (error instanceof OldApp) {
                return;
            }

            throw error;
        }

        if (parsed.length === 0) {
            pending.reject(new Error(`The phone answered no pictures for ${pending.request.url}.`));

            return;
        }

        pending.resolve(parsed);
    }
}
