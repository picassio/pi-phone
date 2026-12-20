/**
 * Muse (muse.ai, Meta's agent) for images, videos and speech (PP-667; the setting `muse.enabled`, off by default): Pi's
 * `image_generate` (`muse/muse-image`), `video_generate` (`muse/muse-video`) and `audio_speak` (model `muse`) ask the
 * owner's own Muse account, signed in in a Chrome of its own on the machine `muse.machine` names (headless, its profile
 * in `~/.pi/mobile/webauth/muse` there, every request through `muse.proxy` when set), as a person asks it in a new side
 * chat (`site.ts`). Media only: Muse is no chat provider here.
 *
 * - One request at a time for the account: the others wait their turn (a stop while waiting leaves the queue).
 * - The relay (`relay.ts`, `muse.relay`): started before a request when its proxy does not answer, stopped after
 *   `muse.relayIdleMinutes` unused.
 * - Signing in (`muse.signIn`): with `muse.email` and the OTP inbox the secret `muse.otpSecret` names, by itself; else
 *   the sign-in page opens in a session's Browser panel, for the owner to type the code there (`muse.signInDone`).
 * - What Muse says when it makes nothing (a refusal, its rolling 24-hour video quota) comes back verbatim.
 * - A request Muse took that failed after (its file did not load in the page, PP-672) keeps its chat: the same request
 *   asked again reads the file there, nothing sent, so no second file is made of the account's quota.
 * - The work tab is kept well (PP-677): each file read lets the page drop its blobs and leaves the page; a fresh tab is
 *   taken after some requests or when its renderer is slow, and its Chrome started again when a fresh tab is slow too
 *   (the profile, and the sign-in, stay).
 *
 * Off, none of it exists: no Chrome, no relay, no model listed.
 */
import { createHash } from "node:crypto";
import type { BrowserEngine } from "../browser/pi-browser.ts";
import { type ShowSignIn, SignIns } from "../webauth/login.ts";
import { WebAuthProfiles } from "../webauth/profiles.ts";
import type { AuthState, WebSite } from "../webauth/types.ts";
import { fetchCode } from "./otp.ts";
import { extensionOf } from "./page.ts";
import type { Relay } from "./relay.ts";
import { MUSE_URL, type MuseFile, MuseError, museMessage, MuseSite, type MuseTab } from "./site.ts";

/** The provider id of Muse's models, and its site's in the web account profiles. */
export const MUSE_PROVIDER = "muse";
export const MUSE_IMAGE_MODEL = "muse-image";
export const MUSE_VIDEO_MODEL = "muse-video";
export const MUSE_IMAGE_ID = `${MUSE_PROVIDER}/${MUSE_IMAGE_MODEL}`;
export const MUSE_VIDEO_ID = `${MUSE_PROVIDER}/${MUSE_VIDEO_MODEL}`;
/** audio_speak's model for Muse's voice. */
export const MUSE_SPEAK = MUSE_PROVIDER;
/** The lengths Muse's videos take, in seconds. */
export const MUSE_VIDEO_DURATIONS: number[] = Array.from({ length: 27 }, (_, index) => index + 4);
export const MUSE_VIDEO_ASPECTS: string[] = ["16:9", "9:16", "1:1", "4:3", "3:4"];
/** Muse's video comes at 720p (1280×720, measured). */
export const MUSE_VIDEO_RESOLUTIONS: string[] = ["720p"];

/** Muse in the web account profiles: what a sign-in in the Browser panel needs of it. */
const MUSE_SITE: WebSite = {
    id: MUSE_PROVIDER,
    name: "Muse",
    loginUrl: MUSE_URL,
    models: () => [],
    check: () => Promise.reject(new Error("Muse checks in its own work tab.")),
    // Muse is no chat provider.
    chat: async function* () {
        throw new Error("Muse is no chat provider.");
    },
};

export type MuseOptions = {
    /** Muse's Chrome: a machine's, headless, in `webauthDir("muse")`, through `muse.proxy` (the app's `MachineEngine`). */
    engine: () => BrowserEngine;
    /** The machine's name its Chrome runs on, for messages; throws when `muse.machine` names none. */
    machineName: () => string;
    /** The account's email (`muse.email`). */
    email: () => string | undefined;
    /** The OTP inbox's address, the value of the secret `muse.otpSecret` names; undefined when none is set. */
    otpUrl: () => Promise<string | undefined>;
    relay?: Relay;
    show: ShowSignIn;
    placesChanged: () => void;
    log: (line: string) => void;
    /** Tests: a site of fakes, and the OTP inbox's fetch. */
    site?: MuseSite;
    fetch?: typeof fetch;
    now?: () => number;
};

/** A file made by Muse: its bytes and type, what Muse said with it, and the thread it is in. */
export type MuseResult = { data: Uint8Array; mimeType: string; text: string; thread: string; ms: number };

const reason = (signal: AbortSignal | undefined) => (signal?.reason instanceof Error ? signal.reason : new Error("Stopped."));

/** How long a failed request's chat is kept for its retry (Muse's video quota is per 24 hours), and how many at most. */
const KEEP_MS = 24 * 60 * 60_000;
const KEEP_MAX = 20;

/** A request as Muse gets it: its kind, its words and its files' bytes, for a retry to find its chat. */
const requestKey = (kind: string, message: string, files: readonly MuseFile[]): string => {
    const hash = createHash("sha256").update(`${kind}\n${message}\n`);

    for (const file of files) {
        hash.update(`${file.mimeType}\n`).update(file.data);
    }

    return hash.digest("hex");
};

export class Muse {
    readonly #options: MuseOptions;
    readonly profiles: WebAuthProfiles;
    readonly signIns: SignIns;
    readonly #site: MuseSite;
    /** The request before the next one (its end): one at a time for the account. */
    #lane: Promise<void> = Promise.resolve();
    #waiting = 0;
    /** The chats of requests Muse took that failed after, by `requestKey`: a retry reads its file there. */
    readonly #kept = new Map<string, { thread: string; at: number }>();

    constructor(options: MuseOptions) {
        this.#options = options;
        this.profiles = new WebAuthProfiles(() => options.engine());
        this.signIns = new SignIns(this.profiles, options.show, options.placesChanged);
        this.#site =
            options.site ??
            new MuseSite({
                tab: async (): Promise<MuseTab> => this.profiles.workTab(MUSE_PROVIDER),
                // PP-677: a fresh tab after some requests or when its renderer is slow; still slow, its Chrome again.
                renew: async (how): Promise<MuseTab> => this.profiles.renewWorkTab(MUSE_PROVIDER, how),
                log: options.log,
                ...(options.now === undefined ? {} : { now: options.now }),
            });
    }

    get #now(): number {
        return (this.#options.now ?? Date.now)();
    }

    /** Requests waiting for their turn now. */
    get waiting(): number {
        return this.#waiting;
    }

    /** `work` in the account's turn, with the relay up: one at a time; a stop while waiting leaves the queue. */
    async #turn<T>(work: () => Promise<T>, signal?: AbortSignal, progress?: (step: string) => void): Promise<T> {
        if (signal?.aborted === true) {
            throw reason(signal);
        }

        const before = this.#lane;
        let release!: () => void;
        const mine = new Promise<void>((resolve) => (release = resolve));

        this.#lane = before.then(() => mine);
        this.#waiting++;

        try {
            await new Promise<void>((resolve, reject) => {
                const stop = () => reject(reason(signal));

                signal?.addEventListener("abort", stop, { once: true });
                before.then(() => {
                    signal?.removeEventListener("abort", stop);
                    resolve();
                });
            });
        } catch (error) {
            this.#waiting--;
            // Its turn passes on when it comes.
            void before.then(release);

            throw error;
        }

        this.#waiting--;

        try {
            if (this.signIns.isOpen(MUSE_PROVIDER)) {
                throw new MuseError("signin", "Muse is being signed in now in a Browser panel: finish it first (app_action muse.signInDone).");
            }

            const run = () => work();

            return this.#options.relay === undefined ? await run() : await this.#options.relay.use(run, progress);
        } finally {
            release();
        }
    }

    async #make(kind: "image" | "video" | "audio", message: string, files: MuseFile[], signal?: AbortSignal, progress?: (step: string) => void, seconds?: number): Promise<MuseResult> {
        const key = requestKey(kind, message, files);

        return this.#turn(
            async () => {
                const started = this.#now;

                for (const [each, kept] of this.#kept) {
                    if (started - kept.at > KEEP_MS) {
                        this.#kept.delete(each);
                    }
                }

                const resume = this.#kept.get(key)?.thread;

                if (resume !== undefined) {
                    this.#options.log(`muse: reading the ${kind} of the same request again in its chat ${resume}`);
                }

                try {
                    const made = await this.#site.make({
                        kind,
                        message,
                        files,
                        ...(signal === undefined ? {} : { signal }),
                        ...(progress === undefined ? {} : { progress }),
                        ...(seconds === undefined ? {} : { seconds }),
                        ...(resume === undefined ? {} : { resume }),
                    });

                    this.#kept.delete(key);
                    this.#options.log(`muse: made ${kind} ${made.mimeType} ${made.data.length} bytes in ${Math.round((this.#now - started) / 1000)} s`);

                    return { data: made.data, mimeType: made.mimeType, text: made.text, thread: made.thread, ms: this.#now - started };
                } catch (error) {
                    if (error instanceof MuseError && error.thread !== undefined) {
                        this.#kept.delete(key);
                        this.#kept.set(key, { thread: error.thread, at: started });

                        while (this.#kept.size > KEEP_MAX) {
                            this.#kept.delete(this.#kept.keys().next().value!);
                        }

                        error.message += ` Muse took the request in its chat ${error.thread}: ask again the same way (the same words and settings) to read its ${kind} there, with nothing new made.`;
                    } else if (error instanceof MuseError && error.kind === "said") {
                        this.#kept.delete(key);
                    }

                    throw error;
                }
            },
            signal,
            progress,
        );
    }

    /** One image (or an edit of `inputs`), in its aspect when given. */
    async image(request: { prompt: string; inputs: { mimeType: string; data: Uint8Array }[]; aspect?: string; signal?: AbortSignal }): Promise<MuseResult> {
        const files = request.inputs.map((input, index) => ({ name: `image-${index + 1}.${extensionOf(input.mimeType)}`, mimeType: input.mimeType, data: input.data }));
        const message = museMessage({ kind: "image", prompt: request.prompt, ...(request.aspect === undefined ? {} : { aspect: request.aspect }), edit: files.length > 0 });

        return this.#make("image", message, files, request.signal);
    }

    /** One video, of `duration` seconds and its aspect when given, from a first frame when given. */
    async video(
        request: { prompt: string; duration?: number; aspect?: string; audio?: boolean; firstFrame?: { mimeType: string; data: Uint8Array } },
        signal?: AbortSignal,
        progress?: (step: string) => void,
    ): Promise<MuseResult> {
        const files = request.firstFrame === undefined ? [] : [{ name: `first-frame.${extensionOf(request.firstFrame.mimeType)}`, mimeType: request.firstFrame.mimeType, data: request.firstFrame.data }];
        const message = museMessage({
            kind: "video",
            prompt: request.prompt,
            ...(request.duration === undefined ? {} : { duration: request.duration }),
            ...(request.aspect === undefined ? {} : { aspect: request.aspect }),
            ...(request.audio === undefined ? {} : { audio: request.audio }),
            firstFrame: files.length > 0,
        });

        return this.#make("video", message, files, signal, progress, request.duration);
    }

    /** `text` read aloud, in the voice `voice` describes (Muse picks one when none). */
    async speak(text: string, voice: string | undefined, signal?: AbortSignal): Promise<MuseResult> {
        return this.#make("audio", museMessage({ kind: "audio", text, ...(voice === undefined ? {} : { voice }) }), [], signal);
    }

    /** Whether the profile is signed in (Muse's page loaded again to see), with the relay up. */
    async check(): Promise<AuthState> {
        return this.#turn(() => this.#site.check());
    }

    /**
     * Sign in: with `muse.email` and the OTP inbox, by itself (the code goes from the inbox to the page); without the
     * inbox, the sign-in page opens in session `session`'s Browser panel for the owner.
     */
    async signIn(session: number | undefined): Promise<string> {
        const email = this.#options.email();
        const url = await this.#options.otpUrl();

        if (email !== undefined && url !== undefined) {
            const done = await this.#turn(() =>
                this.#site.signIn(email, (asked) => fetchCode(url, asked, { ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }), ...(this.#options.now === undefined ? {} : { now: this.#options.now }) })),
            );

            return done === "already" ? "Muse is signed in already in its profile." : `Muse is signed in (${email}), with the code from the OTP inbox; its profile keeps it.`;
        }

        if (session === undefined) {
            throw new MuseError("setup", "Muse signs in by itself with muse.email and the OTP inbox (muse.otpSecret); without them, give the session whose Browser panel shows the sign-in.");
        }

        const machine = this.#options.machineName();
        const opened = await this.signIns.start(MUSE_SITE, session, machine);

        return `${opened} The owner signs in there: open that session's Browser panel, tap Take over, type the email and Muse's 6-digit code in the page (never in the chat). Then ask Pi: app_action muse.signInDone.`;
    }

    /** Check a sign-in made in the Browser panel; signed in, its tab closes. */
    async signInDone(): Promise<AuthState> {
        return this.signIns.finish(MUSE_PROVIDER, () => this.#site.check());
    }

    /** Where Muse stands: signed in or not, the relay, the queue. */
    async status(): Promise<string> {
        let state: string;

        try {
            const auth = await this.check();

            state = auth.signedIn ? "signed in" : `not signed in (${auth.why})`;
        } catch (error) {
            state = `not checked: ${error instanceof Error ? error.message : String(error)}`;
        }

        const relay = this.#options.relay;
        let relayLine = "no relay set";

        if (relay !== undefined) {
            const status = await relay.status().catch((error: unknown) => `unknown (${error instanceof Error ? error.message : String(error)})`);
            const at = relay.stopsAt;

            relayLine = `relay ${status}${at === undefined ? "" : `, stops by itself at ${new Date(at).toISOString()}`}`;
        }

        return `Muse (${MUSE_IMAGE_ID}, ${MUSE_VIDEO_ID}, audio_speak model ${MUSE_SPEAK}): ${state}; ${relayLine}${this.#waiting > 0 ? `; ${this.#waiting} waiting` : ""}${this.signIns.isOpen(MUSE_PROVIDER) ? "; its sign-in is open in a Browser panel" : ""}.`;
    }

    /** Stop: the sign-in closes, and Chrome stops unless `browsers` is false (the app stopping). The relay is the app's. */
    async stop({ browsers = true }: { browsers?: boolean } = {}): Promise<void> {
        await this.signIns.cancelAll();

        if (browsers) {
            await this.profiles.close([MUSE_PROVIDER]).catch((error: unknown) => this.#options.log(`muse: stopping its browser: ${error instanceof Error ? error.message : String(error)}`));
        }
    }
}
