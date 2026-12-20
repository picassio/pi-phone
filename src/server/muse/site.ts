/**
 * Muse's site (PP-667): one request, in a new side chat of the owner's Muse account in its work tab, as a person makes
 * it there: the words in the composer (and the files to start from in its file box), Enter, then the reply watched until
 * Muse's file is there; the file is opened as a person would (the viewer, or Play) and read out of the page. Muse's words
 * when it makes nothing (a refusal, its quota, a question) come back as they are (`MuseError` "said").
 *
 * Signing in: the email in the page's box, then the 6-digit code Muse sends, which the caller gets (an OTP inbox, or the
 * owner) and the tab types; nothing here keeps or shows it.
 */
import { type AuthState } from "../webauth/types.ts";
import {
    ATTACH_BUTTON,
    blobPart,
    COMPOSER_UPLOADING,
    COMPOSER_VALUE,
    FOCUS_CODE,
    FOCUS_COMPOSER,
    FILE_FIELD,
    FOCUS_EMAIL,
    loadBlob,
    type MuseKind,
    type MuseSnapshot,
    newMessages,
    openMedia,
    outcome,
    LOG_IN_BUTTON,
    PROBE,
    releaseMedia,
    SNAPSHOT,
    VIEWER_MEDIA,
    VIEWER_STATE,
} from "./page.ts";

export const MUSE_URL = "https://muse.ai/";
/** A new side chat: each request has a thread of its own. */
export const NEW_THREAD = "https://muse.ai/thread/new";

/** A `blob:` response the tab heard: its address, type and size (0 when it did not say). */
export type HeardBlob = { url: string; mimeType: string; size: number };

/** What Muse's site needs of its work tab (`CdpTab`; a fake in tests). */
export interface MuseTab {
    navigate(url: string): Promise<void>;
    /** In the tab's own world; a promise is awaited. */
    evaluate<T>(expression: string): Promise<T>;
    /** Type `text` where the focus is, as a keyboard's input. */
    insertText(text: string): Promise<void>;
    press(key: "Enter" | "Escape"): Promise<void>;
    /** A real mouse click at `x`, `y` (CSS pixels in view): where a script's click does nothing. */
    click(x: number, y: number): Promise<void>;
    /**
     * Give `files` to the file chooser a real click at `at` opens (none: to the page's file box itself), as a person's
     * chosen files (PP-673): put where the tab's Chrome reads them first. Answers how many were given, or -1 when nothing
     * took them (no chooser opened and no file box).
     */
    chooseFiles(at: { x: number; y: number } | null, files: readonly MuseFile[], field?: string): Promise<number>;
    /**
     * Start hearing the page's `blob:` responses: those heard since, the bytes the page received since (its sockets'
     * frames and its loads: how a file still coming shows), and how to stop.
     */
    hearBlobs(): Promise<{ heard(): HeardBlob[]; received(): number; stop(): void }>;
}

/** Whether `url` is a new side chat not sent yet (`NEW_THREAD`), its query and hash aside. */
const isNewThread = (url: string): boolean => url.split(/[?#]/)[0]!.replace(/\/$/, "") === NEW_THREAD;

/** Whether `url` is one of Muse's own threads, sent (`https://muse.ai/thread/<id>`): a request's chat to open again. */
export const isThread = (url: string): boolean => /^https:\/\/muse\.ai\/thread\/[A-Za-z0-9_-]+\/?$/.test(url.split(/[?#]/)[0]!) && !isNewThread(url);

/**
 * Why a Muse request failed: `signin` (sign in again: app_action muse.signIn), `said` (Muse answered without the file:
 * its words verbatim), `page` (the page was not as expected), `timeout`, `relay` (the relay or its proxy), `busy`.
 */
export type MuseErrorKind = "signin" | "said" | "page" | "timeout" | "relay" | "setup";

export class MuseError extends Error {
    readonly kind: MuseErrorKind;
    /** The request's chat, when Muse took it before it failed: a retry opens it again instead of asking anew (PP-672). */
    thread: string | undefined;

    constructor(kind: MuseErrorKind, message: string, thread?: string) {
        super(message);
        this.name = "MuseError";
        this.kind = kind;
        this.thread = thread;
    }
}

/** How long a new chat's page may take to show its composer, each time it is loaded (Muse's was slower than 30 s, PP-671). */
export const LOAD_MS = 60_000;
/** How many times a new chat is opened for a request whose page did not load or did not take the message. */
const SEND_TRIES = 3;
/** How long after Enter the request's message may take to show before the chat is opened again. */
const SENT_MS = 45_000;
/** How long nothing may come of an Enter before it is pressed again (the page did not take it yet). */
const NUDGE_MS = 6_000;
/** How long an emptied composer, with nothing shown of the message, waits before it is given the words again. */
const RETYPE_MS = 12_000;

/**
 * How long an opened file may take to load in the page before its progress decides (PP-672): 30 s, and for a video
 * 3 s more per second asked (a 30 s video was 89 MB: its viewer had the blob after ~40 s, measured).
 */
export const readMs = (kind: MuseKind, seconds: number | undefined): number => 30_000 + (kind === "video" ? 3_000 * (seconds ?? 10) : 0);
/** Past `readMs`, a file still coming (bytes arriving, the viewer changing) is waited for until it stalls this long. */
const STALL_MS = 20_000;
/** And at most this many times `readMs`. */
const READ_CAP = 4;

/** How long each kind may take in all, and how long a reply without its file stays quiet before it counts as final. */
export const TIMES: Record<MuseKind, { totalMs: number; quietMs: number }> = {
    image: { totalMs: 5 * 60_000, quietMs: 45_000 },
    audio: { totalMs: 5 * 60_000, quietMs: 45_000 },
    // Muse may answer first and send the video when it is made (~110 s measured).
    video: { totalMs: 12 * 60_000, quietMs: 4 * 60_000 },
};

/** Bytes read out of the page per part (base64 makes a third more). */
const PART_BYTES = 2 * 1024 * 1024;

/**
 * The work tab's upkeep (PP-677): after a dozen videos (two of 50-90 MB) in an hour, the tab's renderer stayed busy
 * (386 MB, 27-45% CPU) and every request timed out until its Chrome was killed. So a fresh tab is taken after this many
 * requests or bytes read in one, and when its probe takes longer than `PROBE_MS`; still slow, its Chrome starts again.
 * Its profile stays (the sign-in with it).
 */
export const RENEW_AFTER = { requests: 6, bytes: 200 * 1024 * 1024 };
export const PROBE_MS = 10_000;
/** How long leaving the page after a request may take before it is left to the next one's probe. */
const LEAVE_MS = 5_000;

/** How the work tab is renewed: a new tab in the same Chrome (the old one closed), or its Chrome started again. */
export type MuseRenew = "tab" | "chrome";

export type MuseFile = { name: string; mimeType: string; data: Uint8Array };

export type MuseRequest = {
    kind: MuseKind;
    /** The words sent, as Muse reads them (`museMessage`). */
    message: string;
    /** Files to start from (an image to edit, a video's first frame). */
    files?: readonly MuseFile[];
    signal?: AbortSignal;
    /** Told what happens, for a progress line. */
    progress?: (step: string) => void;
    /** A video's length asked, in seconds: how long its file may take to load. */
    seconds?: number;
    /** The chat this request was taken in before (`MuseError.thread`): opened again for its file, nothing sent. */
    resume?: string;
};

export type MuseMade = { data: Uint8Array; mimeType: string; text: string; label: string; thread: string };

export type MuseSiteOptions = {
    tab: () => Promise<MuseTab>;
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** How often the page is read while waiting (tests: less). */
    pollMs?: number;
    times?: Partial<Record<MuseKind, { totalMs: number; quietMs: number }>>;
    /**
     * A fresh work tab, the profile and its sign-in kept (PP-677): `tab`, a new tab of the same Chrome, the old one closed;
     * `chrome`, its Chrome stopped and started again. Without it, the tab is never renewed.
     */
    renew?: (how: MuseRenew) => Promise<MuseTab>;
    log?: (line: string) => void;
};

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
        if (signal?.aborted === true) {
            reject(signal.reason instanceof Error ? signal.reason : new Error("Stopped."));
            return;
        }

        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", stop);
            resolve();
        }, ms);
        const stop = () => {
            clearTimeout(timer);
            reject(signal?.reason instanceof Error ? signal.reason : new Error("Stopped."));
        };

        signal?.addEventListener("abort", stop, { once: true });
    });

/** The words Muse gets for a request: what to make, said plainly, with the person's own description. */
export function museMessage(
    request:
        | { kind: "image"; prompt: string; aspect?: string; edit?: boolean }
        | { kind: "video"; prompt: string; duration?: number; aspect?: string; audio?: boolean; firstFrame?: boolean }
        | { kind: "audio"; text: string; voice?: string },
): string {
    if (request.kind === "image") {
        return [
            request.edit === true ? `Edit the attached image: ${request.prompt.trim()}` : `Create an image: ${request.prompt.trim()}`,
            request.aspect === undefined ? "" : `Aspect ratio ${request.aspect}.`,
            "Send me the image file only.",
        ]
            .filter((each) => each !== "")
            .join("\n");
    }

    if (request.kind === "video") {
        const shape = [request.duration === undefined ? "" : `${request.duration} seconds`, request.aspect === undefined ? "" : `aspect ratio ${request.aspect}`, request.audio === false ? "no sound" : "with sound"].filter((each) => each !== "");

        return [
            `Create an AI video (${shape.join(", ")}): ${request.prompt.trim()}`,
            request.firstFrame === true ? "Start it from the attached image as its first frame." : "",
            "Send me the video file only.",
        ]
            .filter((each) => each !== "")
            .join("\n");
    }

    return [
        `Make an audio file of this text read aloud (text to speech)${request.voice === undefined || request.voice.trim() === "" ? "" : `, voice: ${request.voice.trim()}`}. Read exactly this, nothing added or left out:`,
        request.text.trim(),
        "Send me the audio file only.",
    ].join("\n");
}

/** Whether a blob's MIME type is of `kind`. */
const ofKind = (kind: MuseKind, mimeType: string) => mimeType.toLowerCase().startsWith(`${kind}/`);

export class MuseSite {
    readonly #options: MuseSiteOptions;
    readonly #now: () => number;
    readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** What the work tab did since it was fresh: requests, and bytes read out of it. */
    #used: { tab: MuseTab | undefined; requests: number; bytes: number } = { tab: undefined, requests: 0, bytes: 0 };

    constructor(options: MuseSiteOptions) {
        this.#options = options;
        this.#now = options.now ?? Date.now;
        this.#sleep = options.sleep ?? defaultSleep;
    }

    get #poll(): number {
        return this.#options.pollMs ?? 2000;
    }

    async #snapshot(tab: MuseTab): Promise<MuseSnapshot> {
        return tab.evaluate<MuseSnapshot>(SNAPSHOT);
    }

    /**
     * Why the tab is slow, or undefined when it is well: its probe failed, did not answer within `PROBE_MS`, or took
     * longer (as the clock tells).
     */
    async #slow(tab: MuseTab): Promise<string | undefined> {
        const started = this.#now();
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<string>((resolve) => {
            timer = setTimeout(() => resolve(`it did not answer within ${PROBE_MS / 1000} s`), PROBE_MS);
            timer.unref();
        });

        try {
            const answer = await Promise.race([
                tab.evaluate<string>(PROBE).then(
                    () => undefined,
                    (error: unknown) => `it failed: ${error instanceof Error ? error.message : String(error)}`,
                ),
                late,
            ]);
            const took = this.#now() - started;

            return answer ?? (took > PROBE_MS ? `it answered after ${Math.round(took / 1000)} s` : undefined);
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * The work tab, well (PP-677): fresh after `RENEW_AFTER` requests or bytes, and when its probe is slow; still slow, its
     * Chrome started again; still slow then, an error.
     */
    async #tab(progress?: (step: string) => void): Promise<MuseTab> {
        let tab = await this.#options.tab();
        const renew = this.#options.renew;

        if (tab !== this.#used.tab) {
            this.#used = { tab, requests: 0, bytes: 0 };
        }

        if (renew === undefined) {
            return tab;
        }

        const fresh = async (how: MuseRenew, why: string): Promise<MuseTab> => {
            this.#options.log?.(`muse: ${how === "tab" ? "a fresh tab" : "its Chrome started again"}: ${why}`);
            progress?.(how === "tab" ? "a fresh Muse tab" : "starting Muse's Chrome again");

            const made = await renew(how);

            this.#used = { tab: made, requests: 0, bytes: 0 };

            return made;
        };

        if (this.#used.requests >= RENEW_AFTER.requests || this.#used.bytes >= RENEW_AFTER.bytes) {
            tab = await fresh("tab", `${this.#used.requests} requests and ${Math.round(this.#used.bytes / 1_000_000)} MB read in the one before`);
        }

        for (const how of ["tab", "chrome"] as const) {
            const slow = await this.#slow(tab);

            if (slow === undefined) {
                return tab;
            }

            tab = await fresh(how, `its tab is slow: ${slow}`);
        }

        const slow = await this.#slow(tab);

        if (slow !== undefined) {
            throw new MuseError("page", `Muse's Chrome is slow even started again: ${slow}.`);
        }

        return tab;
    }

    /** Leave Muse's page once a request is done (PP-677): nothing of it runs in the tab until the next one. */
    async #leave(tab: MuseTab): Promise<void> {
        let timer: NodeJS.Timeout | undefined;

        // A renderer that does not answer is left as it is: the next request's probe renews it.
        await Promise.race([
            tab.navigate("about:blank").catch(() => undefined),
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, LEAVE_MS);
                timer.unref();
            }),
        ]);
        clearTimeout(timer);
    }

    /**
     * Load `url`. Muse's page keeps loading its trackers' frames long after its own part is there (30 s and more,
     * measured), so a load that does not finish is no failure: what the page shows decides (`#settled`).
     */
    async #open(tab: MuseTab, url: string): Promise<void> {
        await tab.navigate(url).catch(() => undefined);
    }

    /** Read the page until it shows a step other than loading (`ms` at most). */
    async #settled(tab: MuseTab, ms: number, signal?: AbortSignal): Promise<MuseSnapshot> {
        const until = this.#now() + ms;

        for (;;) {
            const snapshot = await this.#snapshot(tab).catch(() => undefined);

            if (snapshot !== undefined && snapshot.step !== "loading") {
                return snapshot;
            }

            if (this.#now() > until) {
                throw new MuseError("page", `Muse's page did not load within ${Math.round(ms / 1000)} s${snapshot?.alert ? ` (it says: ${snapshot.alert})` : ""}.`);
            }

            await this.#sleep(500, signal);
        }
    }

    /** Focus a box by `script`, as soon as the page has it (10 s at most): whether it could. */
    async #focus(tab: MuseTab, script: string, signal?: AbortSignal): Promise<boolean> {
        const until = this.#now() + 10_000;

        for (;;) {
            if (await tab.evaluate<boolean>(script).catch(() => false)) {
                return true;
            }

            if (this.#now() > until) {
                return false;
            }

            await this.#sleep(500, signal);
        }
    }

    /** Whether the profile is signed in: Muse's page shows its chat, not its sign-in. */
    async check(): Promise<AuthState> {
        const tab = await this.#tab();

        await this.#open(tab, MUSE_URL);

        const snapshot = await this.#settled(tab, 30_000);

        return snapshot.step === "chat" ? { signedIn: true } : { signedIn: false, why: "Muse's page asks to log in (its sign-in ended, or nobody signed in in this profile)." };
    }

    /**
     * Sign in with `email`: the page sends a code, `code` gets it (it is given when the code was asked, to take only a
     * newer one), and the tab types it. Already signed in, nothing is done.
     */
    async signIn(email: string, code: (asked: number) => Promise<string>, signal?: AbortSignal): Promise<"already" | "signed in"> {
        const tab = await this.#tab();

        await this.#open(tab, MUSE_URL);

        let snapshot = await this.#settled(tab, 30_000, signal);

        if (snapshot.step === "chat") {
            return "already";
        }

        const asked = this.#now();

        if (snapshot.step === "email") {
            if (!(await this.#focus(tab, FOCUS_EMAIL, signal))) {
                throw new MuseError("page", "Muse's sign-in shows no email box.");
            }

            await tab.insertText(email);
            await tab.press("Enter");

            const until = this.#now() + 30_000;

            for (;;) {
                await this.#sleep(1000, signal);
                snapshot = await this.#snapshot(tab);

                if (snapshot.step !== "email" || this.#now() > until) {
                    break;
                }
            }

            if (snapshot.step !== "code") {
                throw new MuseError("page", `Muse did not ask for the code after the email${snapshot.alert === "" ? "" : `: ${snapshot.alert}`}.`);
            }
        } else if (snapshot.step === "account") {
            // The account the page remembers: its Log in sends the code. A click before the page has its handlers
            // does nothing, so it is clicked again every few seconds until the code is asked for (45 s at most).
            const until = this.#now() + 45_000;
            let clicked = false;

            for (;;) {
                const at = await tab.evaluate<{ x: number; y: number } | null>(LOG_IN_BUTTON).catch(() => null);

                if (at !== null) {
                    await tab.click(at.x, at.y);
                    clicked = true;
                }

                await this.#sleep(4000, signal);
                snapshot = await this.#snapshot(tab);

                if (snapshot.step === "code" || this.#now() > until) {
                    break;
                }
            }

            if (!clicked) {
                throw new MuseError("page", "Muse's sign-in shows the account but no Log in button.");
            }

            if (snapshot.step !== "code") {
                throw new MuseError("page", `Muse did not ask for the code after Log in${snapshot.alert === "" ? "" : `: ${snapshot.alert}`}.`);
            }
        }

        const digits = (await code(asked)).replace(/\D/g, "");

        if (digits.length !== 6) {
            throw new MuseError("signin", "The code for Muse is not 6 digits.");
        }

        if (!(await this.#focus(tab, FOCUS_CODE, signal))) {
            throw new MuseError("page", "Muse's sign-in shows no code box.");
        }

        await tab.insertText(digits);

        const until = this.#now() + 60_000;

        for (;;) {
            await this.#sleep(1500, signal);
            snapshot = await this.#snapshot(tab).catch(() => snapshot);

            if (snapshot.step === "chat") {
                return "signed in";
            }

            if (this.#now() > until) {
                throw new MuseError("signin", `Muse did not sign in with the code${snapshot.alert === "" ? "" : `: ${snapshot.alert}`}.`);
            }
        }
    }

    /**
     * One request, in a new side chat: Muse's file, and what it said. With `resume`, the chat Muse took it in before is
     * opened again and its file read, nothing sent (no new file made). Once Muse took the request, a failure says its
     * chat (`MuseError.thread`).
     */
    async make(request: MuseRequest): Promise<MuseMade> {
        const { signal } = request;

        if (request.resume !== undefined && !isThread(request.resume)) {
            throw new MuseError("page", `Not a Muse chat: ${request.resume}.`);
        }

        const tab = await this.#tab(request.progress);
        const started = this.#now();
        let snapshot: MuseSnapshot;
        let before: string[];

        this.#used.requests++;

        try {
            if (request.resume !== undefined) {
                request.progress?.("opening the Muse chat it was made in");
                snapshot = await this.#load(tab, request.resume, request.progress, signal);
                // Every message of that chat is the request's.
                before = [];
            } else {
                ({ snapshot, before } = await this.#send(tab, request));
            }

            const made = await this.#watch(tab, request, snapshot, before, started);

            this.#used.bytes += made.data.length;

            return made;
        } finally {
            await this.#leave(tab);
        }
    }

    /**
     * Load `url` until its page shows a step other than loading: a page still loading after `LOAD_MS` is loaded again
     * (Muse's page can sit loading past 30 s, PP-671), `SEND_TRIES` times at most. Signed out is an error.
     */
    async #load(tab: MuseTab, url: string, progress: ((step: string) => void) | undefined, signal?: AbortSignal): Promise<MuseSnapshot> {
        for (let attempt = 1; ; attempt++) {
            await this.#open(tab, url);

            try {
                const snapshot = await this.#settled(tab, LOAD_MS, signal);

                if (snapshot.step !== "chat") {
                    throw new MuseError("signin", "Muse is signed out in its profile: sign in again (app_action muse.signIn).");
                }

                return snapshot;
            } catch (error) {
                if (!(error instanceof MuseError) || error.kind !== "page" || attempt >= SEND_TRIES) {
                    throw error;
                }

                progress?.("Muse's page did not load: loading it again");
            }
        }
    }

    /**
     * Send the request in a new side chat: its files, its words, Enter, until its message shows. A page that did not take
     * it (Enter before the page listens, its composer emptied as it got ready) is given it again, and the chat opened
     * anew, `SEND_TRIES` times at most; once Muse took it (its message shows, or its chat has an address of its own),
     * never again.
     */
    async #send(tab: MuseTab, request: MuseRequest): Promise<{ snapshot: MuseSnapshot; before: string[] }> {
        const { signal } = request;

        for (let attempt = 1; ; attempt++) {
            const last = attempt >= SEND_TRIES;

            request.progress?.(attempt === 1 ? "opening a new Muse chat" : "Muse did not take the message: a new Muse chat again");

            const opened = await this.#load(tab, NEW_THREAD, request.progress, signal);
            const before = opened.messages.map((each) => each.id);

            if (request.files !== undefined && request.files.length > 0) {
                await this.#attach(tab, request.files, signal);
            }

            if (!(await this.#focus(tab, FOCUS_COMPOSER, signal))) {
                if (last) {
                    throw new MuseError("page", "Muse's composer could not be focused.");
                }

                continue;
            }

            await tab.insertText(request.message);

            if ((await tab.evaluate<string>(COMPOSER_VALUE)) === "") {
                if (last) {
                    throw new MuseError("page", "Muse's composer did not take the message.");
                }

                continue;
            }

            await tab.press("Enter");

            const sent = await this.#sent(tab, request.message, before, signal);

            if (sent.taken) {
                return { snapshot: sent.snapshot, before };
            }

            if (last) {
                throw new MuseError("page", `Muse did not take the message${sent.snapshot.alert === "" ? "" : `: ${sent.snapshot.alert}`}.`);
            }
        }
    }

    /**
     * After Enter: taken once the request's message shows, or its chat has an address of its own. Until then,
     * every `NUDGE_MS` with nothing come of it, the words still in the composer get Enter again, and a composer emptied
     * (the page got ready and dropped them) gets them again. Not taken within `SENT_MS`: the caller opens a new chat.
     */
    async #sent(tab: MuseTab, message: string, before: readonly string[], signal?: AbortSignal): Promise<{ taken: boolean; snapshot: MuseSnapshot }> {
        const until = this.#now() + SENT_MS;
        let pressed = this.#now();

        for (;;) {
            await this.#sleep(1000, signal);

            const snapshot = await this.#snapshot(tab).catch(() => undefined);

            if (snapshot !== undefined && (newMessages(snapshot, before).some((each) => each.role === "user") || isThread(snapshot.url))) {
                return { taken: true, snapshot };
            }

            if (this.#now() > until) {
                return { taken: false, snapshot: snapshot ?? (await this.#snapshot(tab)) };
            }

            if (snapshot === undefined) {
                continue;
            }

            if (snapshot.step === "chat" && this.#now() - pressed >= NUDGE_MS) {
                const value = await tab.evaluate<string>(COMPOSER_VALUE).catch(() => "");

                if (value === "") {
                    // Emptied: the page may have taken it and be slow to show it, so a longer while first.
                    if (this.#now() - pressed < RETYPE_MS || !(await this.#focus(tab, FOCUS_COMPOSER, signal))) {
                        continue;
                    }

                    await tab.insertText(message);
                }

                await tab.press("Enter");
                pressed = this.#now();
            }
        }
    }

    /**
     * Watch the request's chat until Muse's file is there (read out of the page), or Muse said why not. A failure once
     * the chat has its own address says it (`MuseError.thread`), for a retry to read the file there.
     */
    async #watch(tab: MuseTab, request: MuseRequest, first: MuseSnapshot, before: readonly string[], started: number): Promise<MuseMade> {
        const { kind, signal } = request;
        const times = this.#options.times?.[kind] ?? TIMES[kind];
        let snapshot = first;
        let last = "";
        let since = this.#now();

        request.progress?.("Muse is working");

        try {
            for (;;) {
                const shape = JSON.stringify([snapshot.busy, newMessages(snapshot, before)]);

                if (shape !== last || snapshot.busy) {
                    last = shape;
                    since = this.#now();
                }

                const state = outcome(snapshot, before, kind, { since, now: this.#now(), quietMs: times.quietMs });

                if (state.state === "said") {
                    throw new MuseError("said", `Muse made no ${kind === "audio" ? "audio" : kind}. It said: "${state.text}"`);
                }

                if (state.state === "made") {
                    request.progress?.("reading the file out of the page");

                    const file = await this.#read(tab, kind, state.message, state.media.index, request.seconds, signal);

                    return { ...file, text: state.text, label: state.media.label, thread: snapshot.url };
                }

                if (this.#now() - started > times.totalMs) {
                    throw new MuseError("timeout", `Muse did not send the ${kind} within ${Math.round(times.totalMs / 60_000)} minutes. It said so far: "${newMessages(snapshot, before).filter((each) => each.role === "assistant").map((each) => each.text).join("\n") || "nothing"}"`);
                }

                await this.#sleep(this.#poll, signal);
                snapshot = await this.#snapshot(tab);
            }
        } catch (error) {
            if (error instanceof MuseError && error.kind !== "said" && error.kind !== "signin" && isThread(snapshot.url)) {
                error.thread ??= snapshot.url;
            }

            throw error;
        }
    }

    /**
     * Put `files` in the composer as a person chooses them (PP-673): a real click on its "Attach file" with the file
     * chooser caught, the files given to it (its file box itself when no button opens one); then wait until the composer
     * shows a chip for each, uploaded.
     */
    async #attach(tab: MuseTab, files: readonly MuseFile[], signal?: AbortSignal): Promise<void> {
        const button = await tab.evaluate<{ x: number; y: number } | null>(ATTACH_BUTTON).catch(() => null);
        const given = await tab.chooseFiles(button, files, FILE_FIELD);

        if (given < 0) {
            throw new MuseError("page", "Muse's composer has no Attach file button or file box.");
        }

        const until = this.#now() + 90_000;
        let shown = 0;

        for (;;) {
            await this.#sleep(1000, signal);

            const state = await tab.evaluate<{ busy: boolean; previews: number }>(COMPOSER_UPLOADING);

            shown = state.previews;

            if (!state.busy && state.previews >= files.length) {
                return;
            }

            if (this.#now() > until) {
                throw new MuseError("page", state.busy ? "Muse did not finish taking the attached files within 90 s." : `Muse's composer took ${shown} of ${files.length} files.`);
            }
        }
    }

    /**
     * Read the file of attachment `index` of message `message`: open it (the viewer, or Play) while the tab hears the
     * page's `blob:` responses, take the biggest of `kind`, and read it out in parts. The page makes the blob only once
     * the whole file came over Muse's socket (a 30 s video: 89 MB, PP-672), so it is waited for `readMs` (by the length
     * asked), and past that while it is still coming (bytes arriving, the viewer changing), until it stalls.
     */
    async #read(tab: MuseTab, kind: MuseKind, message: string, index: number, seconds: number | undefined, signal?: AbortSignal): Promise<{ data: Uint8Array; mimeType: string }> {
        const ears = await tab.hearBlobs();
        let url: string | undefined;

        try {
            if ((await tab.evaluate<string>(openMedia(message, index))) === "") {
                throw new MuseError("page", `Muse's ${kind} could not be opened in the page.`);
            }

            const opened = this.#now();
            const patience = readMs(kind, seconds);
            let moved = opened;
            let bytes = ears.received();
            let look = "";

            for (;;) {
                await this.#sleep(1000, signal);

                const heard = ears.heard().filter((each) => ofKind(kind, each.mimeType));

                if (heard.length > 0) {
                    // A moment more: the viewer may load the preview, then the file.
                    await this.#sleep(1500, signal);
                    // The biggest; of the same size (or none said), the last heard: the viewer loads the file after its preview.
                    url = ears
                        .heard()
                        .map((each, order) => ({ ...each, order }))
                        .filter((each) => ofKind(kind, each.mimeType))
                        .sort((a, b) => b.size - a.size || b.order - a.order)[0]!.url;
                    break;
                }

                const now = this.#now();
                const came = ears.received();
                const shows = await tab.evaluate<string>(VIEWER_STATE).catch(() => look);

                if (came !== bytes || shows !== look) {
                    bytes = came;
                    look = shows;
                    moved = now;
                }

                if (now - opened > READ_CAP * patience || (now - opened > patience && now - moved > STALL_MS)) {
                    break;
                }
            }

            if (url === undefined && kind !== "audio") {
                // The page had the file already (no response heard): the viewer's biggest.
                url = (await tab.evaluate<{ src: string; kind: string }[]>(VIEWER_MEDIA)).find((each) => each.kind === kind)?.src;
            }

            if (url === undefined) {
                const waited = Math.round((this.#now() - opened) / 1000);
                const came = bytes > 0 ? `; ${(bytes / 1_000_000).toFixed(1)} MB came to the page` : "";

                throw new MuseError("timeout", `Muse's ${kind} did not load in the page within ${waited} s of opening it${came}.`);
            }

            const blob = await tab.evaluate<{ type: string; size: number }>(loadBlob(url));
            const parts: Buffer[] = [];

            for (let start = 0; start < blob.size; start += PART_BYTES) {
                parts.push(Buffer.from(await tab.evaluate<string>(blobPart(start, Math.min(blob.size, start + PART_BYTES))), "base64"));
            }

            const data = new Uint8Array(Buffer.concat(parts));

            if (data.length !== blob.size || data.length === 0) {
                throw new MuseError("page", `Muse's ${kind} was read in part only (${data.length} of ${blob.size} bytes).`);
            }

            return { data, mimeType: blob.type === "" ? `${kind}/${kind === "video" ? "mp4" : kind === "audio" ? "mpeg" : "webp"}` : blob.type };
        } finally {
            const heard = [...ears.heard().map((each) => each.url), ...(url === undefined ? [] : [url])];

            ears.stop();
            // The viewer closed, its players stopped, the blobs revoked (PP-677).
            await tab.evaluate(releaseMedia(heard)).catch(() => {});
        }
    }
}
