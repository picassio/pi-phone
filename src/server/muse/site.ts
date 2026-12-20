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
    attachFiles,
    blobPart,
    CLOSE_VIEWER,
    COMPOSER_UPLOADING,
    COMPOSER_VALUE,
    FOCUS_CODE,
    FOCUS_COMPOSER,
    FOCUS_EMAIL,
    FORGET_BLOB,
    loadBlob,
    type MuseKind,
    type MuseSnapshot,
    newMessages,
    openMedia,
    outcome,
    LOG_IN_BUTTON,
    SNAPSHOT,
    VIEWER_MEDIA,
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
    /** Start hearing the page's `blob:` responses: those heard since, and how to stop. */
    hearBlobs(): Promise<{ heard(): HeardBlob[]; stop(): void }>;
}

/**
 * Why a Muse request failed: `signin` (sign in again: app_action muse.signIn), `said` (Muse answered without the file:
 * its words verbatim), `page` (the page was not as expected), `timeout`, `relay` (the relay or its proxy), `busy`.
 */
export type MuseErrorKind = "signin" | "said" | "page" | "timeout" | "relay" | "setup";

export class MuseError extends Error {
    readonly kind: MuseErrorKind;

    constructor(kind: MuseErrorKind, message: string) {
        super(message);
        this.name = "MuseError";
        this.kind = kind;
    }
}

/** How long each kind may take in all, and how long a reply without its file stays quiet before it counts as final. */
export const TIMES: Record<MuseKind, { totalMs: number; quietMs: number }> = {
    image: { totalMs: 5 * 60_000, quietMs: 45_000 },
    audio: { totalMs: 5 * 60_000, quietMs: 45_000 },
    // Muse may answer first and send the video when it is made (~110 s measured).
    video: { totalMs: 12 * 60_000, quietMs: 4 * 60_000 },
};

/** Bytes read out of the page per part (base64 makes a third more). */
const PART_BYTES = 2 * 1024 * 1024;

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
};

export type MuseMade = { data: Uint8Array; mimeType: string; text: string; label: string; thread: string };

export type MuseSiteOptions = {
    tab: () => Promise<MuseTab>;
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** How often the page is read while waiting (tests: less). */
    pollMs?: number;
    times?: Partial<Record<MuseKind, { totalMs: number; quietMs: number }>>;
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
        const tab = await this.#options.tab();

        await this.#open(tab, MUSE_URL);

        const snapshot = await this.#settled(tab, 30_000);

        return snapshot.step === "chat" ? { signedIn: true } : { signedIn: false, why: "Muse's page asks to log in (its sign-in ended, or nobody signed in in this profile)." };
    }

    /**
     * Sign in with `email`: the page sends a code, `code` gets it (it is given when the code was asked, to take only a
     * newer one), and the tab types it. Already signed in, nothing is done.
     */
    async signIn(email: string, code: (asked: number) => Promise<string>, signal?: AbortSignal): Promise<"already" | "signed in"> {
        const tab = await this.#options.tab();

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

    /** One request, in a new side chat: Muse's file, and what it said. */
    async make(request: MuseRequest): Promise<MuseMade> {
        const { kind, signal } = request;
        const times = this.#options.times?.[kind] ?? TIMES[kind];
        const tab = await this.#options.tab();
        const started = this.#now();

        request.progress?.("opening a new Muse chat");
        await this.#open(tab, NEW_THREAD);

        let snapshot = await this.#settled(tab, 30_000, signal);

        if (snapshot.step !== "chat") {
            throw new MuseError("signin", "Muse is signed out in its profile: sign in again (app_action muse.signIn).");
        }

        const before = snapshot.messages.map((each) => each.id);

        if (request.files !== undefined && request.files.length > 0) {
            await this.#attach(tab, request.files, signal);
        }

        if (!(await this.#focus(tab, FOCUS_COMPOSER, signal))) {
            throw new MuseError("page", "Muse's composer could not be focused.");
        }

        await tab.insertText(request.message);

        if ((await tab.evaluate<string>(COMPOSER_VALUE)) === "") {
            throw new MuseError("page", "Muse's composer did not take the message.");
        }

        await tab.press("Enter");

        // Sent: the request's own message shows.
        const sentBy = this.#now() + 20_000;

        for (;;) {
            await this.#sleep(1000, signal);
            snapshot = await this.#snapshot(tab);

            if (newMessages(snapshot, before).some((each) => each.role === "user")) {
                break;
            }

            if (this.#now() > sentBy) {
                throw new MuseError("page", `Muse did not take the message${snapshot.alert === "" ? "" : `: ${snapshot.alert}`}.`);
            }
        }

        request.progress?.("Muse is working");

        let last = "";
        let since = this.#now();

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

                const file = await this.#read(tab, kind, state.message, state.media.index, signal);

                return { ...file, text: state.text, label: state.media.label, thread: snapshot.url };
            }

            if (this.#now() - started > times.totalMs) {
                throw new MuseError("timeout", `Muse did not send the ${kind} within ${Math.round(times.totalMs / 60_000)} minutes. It said so far: "${newMessages(snapshot, before).filter((each) => each.role === "assistant").map((each) => each.text).join("\n") || "nothing"}"`);
            }

            await this.#sleep(this.#poll, signal);
            snapshot = await this.#snapshot(tab);
        }
    }

    /** Put `files` in the composer, and wait for their upload. */
    async #attach(tab: MuseTab, files: readonly MuseFile[], signal?: AbortSignal): Promise<void> {
        const taken = await tab.evaluate<number>(attachFiles(files.map((file) => ({ name: file.name, mimeType: file.mimeType, base64: Buffer.from(file.data).toString("base64") }))));

        if (taken !== files.length) {
            throw new MuseError("page", taken < 0 ? "Muse's composer has no file box." : `Muse's composer took ${taken} of ${files.length} files.`);
        }

        const until = this.#now() + 90_000;

        for (;;) {
            await this.#sleep(1000, signal);

            const state = await tab.evaluate<{ busy: boolean; previews: number }>(COMPOSER_UPLOADING);

            if (!state.busy && state.previews >= files.length) {
                return;
            }

            if (this.#now() > until) {
                throw new MuseError("page", "Muse did not finish taking the attached files within 90 s.");
            }
        }
    }

    /**
     * Read the file of attachment `index` of message `message`: open it (the viewer, or Play) while the tab hears the
     * page's `blob:` responses, take the biggest of `kind`, and read it out in parts.
     */
    async #read(tab: MuseTab, kind: MuseKind, message: string, index: number, signal?: AbortSignal): Promise<{ data: Uint8Array; mimeType: string }> {
        const ears = await tab.hearBlobs();

        try {
            if ((await tab.evaluate<string>(openMedia(message, index))) === "") {
                throw new MuseError("page", `Muse's ${kind} could not be opened in the page.`);
            }

            let url: string | undefined;
            const until = this.#now() + 30_000;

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

                if (this.#now() > until) {
                    break;
                }
            }

            if (url === undefined && kind !== "audio") {
                // The page had the file already (no response heard): the viewer's biggest.
                url = (await tab.evaluate<{ src: string; kind: string }[]>(VIEWER_MEDIA)).find((each) => each.kind === kind)?.src;
            }

            if (url === undefined) {
                throw new MuseError("page", `Muse's ${kind} did not load in the page when opened.`);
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
            ears.stop();
            await tab.evaluate(CLOSE_VIEWER).catch(() => {});
            await tab.evaluate(FORGET_BLOB).catch(() => {});
        }
    }
}
