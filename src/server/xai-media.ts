/**
 * Images, videos and speech on the owner's xAI sign-in (PP-666): the token pi-ai's xAI OAuth keeps (the Grok CLI's
 * device-code sign-in, scopes `grok-cli:access api:access`), sent as a bearer to `https://api.x.ai/v1`, where Pi's chat
 * on that sign-in goes too. The three tools reach it when the owner picks xAI's model (never by `auto`):
 *
 * - `image_generate`, model `xai/grok-imagine-image-2.0`: `POST /images/generations` with `model`, `prompt`, `n`,
 *   `aspect_ratio` and `response_format: "b64_json"`; with images to edit, `POST /images/edits` with `image: { url }`
 *   (one, a data URL) or `images: [{ url }]` (up to five). docs.x.ai › Image generation, Image editing, Multi-image.
 *   An image comes as `b64_json`, or as a temporary `url` (imgen.x.ai: an edit did, tried live 2026-12-20), downloaded.
 * - `video_generate`, model `xai/grok-imagine-video-1.5`: `POST /videos/generations` with `model`, `prompt`,
 *   `duration` (1-15), `aspect_ratio`, `resolution` (480p, 720p, 1080p), `generate_audio`, `image` (the first frame),
 *   `last_frame` and `reference_images`, each `{ url }`; it answers a `request_id`, polled with `GET /videos/{id}`
 *   until `status` is `done` (then `video.url`, downloaded) or `failed` (`error.code`, `error.message`), within
 *   `VIDEO_MS`.
 * - `audio_speak`, model `xai`: `POST /tts` with `text`, `voice_id`, `language` (Settings › Voice's, or `auto`) and
 *   `output_format: { codec: "pcm", sample_rate: 24000 }`, so its 16-bit samples join the app's own pipeline. The docs
 *   say both raw bytes and a JSON envelope (`audio` in base64, `content_type`); both are read. Audio in another codec
 *   (mp3 is xAI's default, as a request without `output_format` got live) comes back as it is, for the media engine.
 *
 * Tried live 2026-12-20 on a Plus plan with $0 credit: images ($0.04 each), a 5 s video ($0.40) and speech all answer
 * 200 on this sign-in and draw on The X Subscription's weekly pool (`creditUsagePercent` 9% → 14%), not on API credit.
 * xAI's refusal comes back as it said it, status and body. Only one is asked again, once: a 403 whose code is
 * `unauthenticated:bad-credentials` ("The OAuth2 access token could not be validated", seen live once before the same
 * call passed), with a token refreshed for it. Nothing else is retried (a 401, 402, another 403, a 429). Around each
 * call the plan's included usage (`usage-limits.ts`, PP-660) is read again, past its cache, before and after, and the
 * result says both. `usage.cost_in_usd_ticks` (1e10 a dollar) is the cost, in dollars.
 */
import { imageType } from "./image-meta.ts";

export const XAI_PROVIDER = "xai";
export const XAI_IMAGE_MODEL = "grok-imagine-image-2.0";
export const XAI_VIDEO_MODEL = "grok-imagine-video-1.5";
/** video.model's value for it: OpenRouter's ids have no `xai/` (its xAI models are `x-ai/…`). */
export const XAI_VIDEO_ID = `${XAI_PROVIDER}/${XAI_VIDEO_MODEL}`;
/** audio.speakModel's value for xAI's voice: `/v1/tts` takes no model. */
export const XAI_SPEAK = "xai";
/** xAI's built-in voices (`GET /v1/tts/voices`, docs 2026-12-20), its default first. */
export const XAI_VOICES = [
    "eve", "ara", "leo", "rex", "sal", "carina", "zagan", "helix", "orion", "luna", "iris", "altair", "zenith", "perseus",
    "helios", "lux", "kepler", "rigel", "cosmo", "celeste", "ursa", "sirius", "lumen", "castor", "naksh", "atlas",
] as const;
export const XAI_DEFAULT_VOICE = XAI_VOICES[0];
/** What grok-imagine-video-1.5 takes (docs: Video generation, the REST reference). */
export const XAI_VIDEO_DURATIONS = Array.from({ length: 15 }, (_, index) => index + 1);
export const XAI_VIDEO_ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9", "5:2"];
export const XAI_VIDEO_RESOLUTIONS = ["480p", "720p", "1080p"];
/** At most this many images to edit at once (docs: Multi-image editing). */
export const XAI_MAX_INPUTS = 5;
/** The most characters one `/v1/tts` request reads (docs: 60,000); parts are kept well under it. */
export const XAI_SPEAK_CHARS = 15_000;
/** pcm16 mono at this rate, as the app's own voice pipeline makes it. */
const PCM_RATE = 24_000;

const XAI_BASE = "https://api.x.ai/v1";
const TICKS_PER_DOLLAR = 1e10;
/** One image or speech request; a video's whole making (the docs' SDK waits 10 minutes by default). */
const REQUEST_MS = 5 * 60 * 1000;
const VIDEO_MS = 15 * 60 * 1000;
const POLL_MS = 5_000;
/** The most of xAI's answer an error shows. */
const SAID_CHARS = 2000;

/** The plan's included usage as the sign-in reads it (PP-660): the window's name, its share used, its products' shares. */
export type XaiQuota = { label: string; percent: number; detail?: string };

export type XaiMediaOptions = {
    /** The xAI sign-in's token, or undefined when it is not signed in; `fresh`: refreshed now, not the one kept. */
    key(fresh?: boolean): Promise<string | undefined>;
    /** The plan's usage read now, fresh; undefined when it cannot be read. */
    usage?(): Promise<XaiQuota | undefined>;
    endpoint?: string;
    fetch?: typeof fetch;
    pollMs?: number;
    videoMs?: number;
};

type Picture = { mimeType: string; data: Uint8Array };

/** What one call made, with the cost xAI gave and the usage line. */
export type XaiMade<T> = T & { cost: number | undefined; quota: string | undefined };

/** xAI's code for a token it could not validate: the one refusal asked again, with a fresh token. */
export const BAD_CREDENTIALS = "unauthenticated:bad-credentials";

/** Whether a refusal is xAI's bad-credentials 403 (its `code`, as JSON or in the text). */
export function badCredentials(status: number, said: string): boolean {
    if (status !== 403) {
        return false;
    }

    try {
        const body = JSON.parse(said) as unknown;

        if (isRecord(body) && typeof body.code === "string") {
            return body.code === BAD_CREDENTIALS;
        }
    } catch {
        // Not JSON: its words.
    }

    return said.includes(BAD_CREDENTIALS);
}

/** xAI's own refusal, its status and what it said, unchanged. */
export class XaiError extends Error {
    readonly status: number | undefined;

    constructor(message: string, status?: number) {
        super(message);
        this.name = "XaiError";
        this.status = status;
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const dataUrl = (picture: Picture) => `data:${picture.mimeType};base64,${Buffer.from(picture.data).toString("base64")}`;

/** Dollars from `usage.cost_in_usd_ticks`, when xAI gave it. */
export function costOf(answer: unknown): number | undefined {
    const usage = isRecord(answer) && isRecord(answer.usage) ? answer.usage : undefined;
    const ticks = typeof usage?.cost_in_usd_ticks === "string" ? Number(usage.cost_in_usd_ticks) : usage?.cost_in_usd_ticks;

    return typeof ticks === "number" && Number.isFinite(ticks) && ticks >= 0 ? ticks / TICKS_PER_DOLLAR : undefined;
}

/** The usage line a result carries: the window's share before and after, as read. */
export function quotaLine(before: XaiQuota | undefined, after: XaiQuota | undefined): string | undefined {
    if (before === undefined && after === undefined) {
        return undefined;
    }

    const label = (after ?? before)!.label.toLowerCase();
    const share = (quota: XaiQuota | undefined) => (quota === undefined ? "not read" : `${Math.round(quota.percent * 10) / 10}%`);
    const detail = after?.detail ?? before?.detail;

    return `xAI ${label} usage: ${share(before)} before, ${share(after)} after${detail === undefined ? "" : ` (${detail})`}`;
}

export class XaiMedia {
    readonly #options: XaiMediaOptions;
    readonly #fetch: typeof fetch;

    constructor(options: XaiMediaOptions) {
        this.#options = options;
        this.#fetch = options.fetch ?? fetch;
    }

    get #base(): string {
        return (this.#options.endpoint ?? XAI_BASE).replace(/\/+$/, "");
    }

    async signedIn(): Promise<boolean> {
        return ((await this.#options.key().catch(() => undefined)) ?? "") !== "";
    }

    async #key(fresh = false): Promise<{ key: string; fresh: boolean }> {
        let key: string | undefined;

        try {
            key = await this.#options.key(fresh);
        } catch (error) {
            throw new XaiError(`The xAI sign-in's token could not be ${fresh ? "refreshed" : "read"}: ${error instanceof Error ? error.message : String(error)}. Sign in to xAI again in Settings › Providers.`);
        }

        if (key === undefined || key === "") {
            throw new XaiError("xAI is not signed in: sign in to xAI in Settings › Providers, or pick another model.");
        }

        return { key, fresh };
    }

    async #quota(): Promise<XaiQuota | undefined> {
        try {
            return await this.#options.usage?.();
        } catch {
            return undefined;
        }
    }

    /** `run` between two reads of the plan's usage; an error carries the line too. */
    async #metered<T extends object>(run: () => Promise<T & { cost: number | undefined }>): Promise<XaiMade<T>> {
        const before = await this.#quota();
        let made: T & { cost: number | undefined };

        try {
            made = await run();
        } catch (error) {
            const line = quotaLine(before, await this.#quota());
            const message = error instanceof Error ? error.message : String(error);

            throw new XaiError(line === undefined ? message : `${message}\n${line}.`, error instanceof XaiError ? error.status : undefined);
        }

        return { ...made, quota: quotaLine(before, await this.#quota()) };
    }

    /**
     * One request to xAI. A status outside 2xx fails with xAI's status and body as it sent them; only a bad-credentials
     * 403 is asked again, once, with a token refreshed for it (`auth` then holds the new one for the rest of the call).
     */
    async #call(method: "GET" | "POST", path: string, auth: { key: string; fresh: boolean }, signal: AbortSignal, body?: unknown): Promise<Response> {
        for (;;) {
            let response: Response;

            try {
                response = await this.#fetch(`${this.#base}${path}`, {
                    method,
                    headers: { authorization: `Bearer ${auth.key}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
                    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                    redirect: "error",
                    signal,
                });
            } catch (error) {
                throw new XaiError(`Could not reach xAI (${method} /v1${path}): ${error instanceof Error ? error.message : String(error)}`);
            }

            if (response.ok) {
                return response;
            }

            const said = (await response.text().catch(() => "")).trim();

            if (!auth.fresh && badCredentials(response.status, said)) {
                Object.assign(auth, await this.#key(true));
                continue;
            }

            throw new XaiError(
                `xAI answered HTTP ${response.status} to ${method} /v1${path}${auth.fresh && badCredentials(response.status, said) ? " (again, with a refreshed token)" : ""}: ${said === "" ? "(no body)" : said.slice(0, SAID_CHARS)}`,
                response.status,
            );
        }
    }

    async #json(response: Response, what: string): Promise<unknown> {
        const text = await response.text();

        try {
            return JSON.parse(text) as unknown;
        } catch {
            throw new XaiError(`xAI's ${what} answered with something that is not JSON: ${text.slice(0, 300)}`);
        }
    }

    /** Images from a prompt, or edits of `inputs`: one request with `n`. */
    async image(request: { prompt: string; inputs: Picture[]; aspect?: string; count: number; signal?: AbortSignal }): Promise<XaiMade<{ images: Picture[]; tokens: { input: number; output: number } }>> {
        if (request.inputs.length > XAI_MAX_INPUTS) {
            throw new XaiError(`xAI edits at most ${XAI_MAX_INPUTS} images at once.`);
        }

        const key = await this.#key();
        const signal = AbortSignal.any([AbortSignal.timeout(REQUEST_MS), ...(request.signal === undefined ? [] : [request.signal])]);
        const edit = request.inputs.length > 0;
        const path = edit ? "/images/edits" : "/images/generations";

        return this.#metered(async () => {
            const answer = await this.#json(
                await this.#call("POST", path, key, signal, {
                    model: XAI_IMAGE_MODEL,
                    prompt: request.prompt,
                    n: request.count,
                    response_format: "b64_json",
                    ...(request.aspect === undefined ? {} : { aspect_ratio: request.aspect }),
                    ...(request.inputs.length === 1 ? { image: { url: dataUrl(request.inputs[0]!) } } : {}),
                    ...(request.inputs.length > 1 ? { images: request.inputs.map((input) => ({ url: dataUrl(input) })) } : {}),
                }),
                path,
            );
            const data = isRecord(answer) && Array.isArray(answer.data) ? answer.data : [];
            const images: Picture[] = [];

            for (const item of data) {
                const url = isRecord(item) && typeof item.url === "string" && item.url !== "" ? item.url : undefined;
                const bytes = isRecord(item) && typeof item.b64_json === "string" && item.b64_json !== "" ? new Uint8Array(Buffer.from(item.b64_json, "base64")) : url === undefined ? undefined : await this.#download(url, key.key, signal, "image");
                const mimeType = bytes === undefined ? undefined : imageType(bytes);

                if (bytes !== undefined && mimeType !== undefined) {
                    images.push({ mimeType, data: bytes });
                }
            }

            if (images.length === 0) {
                throw new XaiError(`xAI's ${path} returned no image: ${JSON.stringify(answer).slice(0, 500)}`);
            }

            const usage = isRecord(answer) && isRecord(answer.usage) ? answer.usage : {};

            return {
                images,
                cost: costOf(answer),
                tokens: { input: typeof usage.input_tokens === "number" ? usage.input_tokens : 0, output: typeof usage.output_tokens === "number" ? usage.output_tokens : 0 },
            };
        });
    }

    /** A video: started, polled until done within `VIDEO_MS`, and downloaded. `progress` hears its state as it changes. */
    async video(
        request: { prompt: string; duration?: number; aspect?: string; resolution?: string; audio?: boolean; firstFrame?: Picture; lastFrame?: Picture; references?: Picture[] },
        signal?: AbortSignal,
        progress?: (status: string) => void,
    ): Promise<XaiMade<{ data: Uint8Array; job: string }>> {
        const key = await this.#key();
        const limit = this.#options.videoMs ?? VIDEO_MS;
        const stop = AbortSignal.any([AbortSignal.timeout(limit), ...(signal === undefined ? [] : [signal])]);

        return this.#metered(async () => {
            const started = await this.#json(
                await this.#call("POST", "/videos/generations", key, stop, {
                    model: XAI_VIDEO_MODEL,
                    prompt: request.prompt,
                    ...(request.duration === undefined ? {} : { duration: request.duration }),
                    ...(request.aspect === undefined ? {} : { aspect_ratio: request.aspect }),
                    ...(request.resolution === undefined ? {} : { resolution: request.resolution }),
                    ...(request.audio === undefined ? {} : { generate_audio: request.audio }),
                    ...(request.firstFrame === undefined ? {} : { image: { url: dataUrl(request.firstFrame) } }),
                    ...(request.lastFrame === undefined ? {} : { last_frame: { url: dataUrl(request.lastFrame) } }),
                    ...(request.references === undefined || request.references.length === 0 ? {} : { reference_images: request.references.map((each) => ({ url: dataUrl(each) })) }),
                }),
                "/videos/generations",
            );
            const job = isRecord(started) && typeof started.request_id === "string" && started.request_id !== "" ? started.request_id : undefined;

            if (job === undefined) {
                throw new XaiError(`xAI started no video: no request_id in ${JSON.stringify(started).slice(0, 300)}`);
            }

            // Its job first: what a restart that cuts the wait off leaves to find it by (PP-731).
            progress?.(`xAI's job ${job}`);
            progress?.("pending");

            let last = "pending";

            for (;;) {
                try {
                    await new Promise((resolve, reject) => {
                        const timer = setTimeout(resolve, this.#options.pollMs ?? POLL_MS);

                        stop.addEventListener("abort", () => {
                            clearTimeout(timer);
                            reject(stop.reason instanceof Error ? stop.reason : new Error("stopped"));
                        }, { once: true });
                    });
                } catch (error) {
                    throw signal?.aborted === true ? error : new XaiError(`xAI's video ${job} was not done after ${Math.round(limit / 1000)} s (last status ${last}).`);
                }

                const state = await this.#json(await this.#call("GET", `/videos/${encodeURIComponent(job)}`, key, stop), `video ${job}`);
                const status = isRecord(state) && typeof state.status === "string" ? state.status : "unknown";

                if (status !== last) {
                    last = status;
                    progress?.(status);
                }

                if (status === "pending") {
                    continue;
                }

                if (status !== "done") {
                    const error = isRecord(state) && isRecord(state.error) ? state.error : {};

                    throw new XaiError(`xAI could not make the video ${job} (${status}${typeof error.code === "string" ? ` ${error.code}` : ""}${typeof error.message === "string" ? `: ${error.message.slice(0, SAID_CHARS)}` : ""}).`);
                }

                const video = isRecord(state) && isRecord(state.video) ? state.video : {};
                const url = typeof video.url === "string" && video.url !== "" ? video.url : undefined;

                if (url === undefined) {
                    throw new XaiError(`xAI made the video ${job} but gave no link${video.respect_moderation === false ? ": its moderation held it back (respect_moderation false)" : ""}.`);
                }

                return { data: await this.#download(url, key.key, stop, `video ${job}`), job, cost: costOf(state) };
            }
        });
    }

    /** A finished image's or video's file: its temporary link, with the sign-in's token only on xAI's own API host. */
    async #download(url: string, key: string, signal: AbortSignal, what: string): Promise<Uint8Array> {
        let own: boolean;

        try {
            own = new URL(url).host === new URL(this.#base).host;
        } catch {
            throw new XaiError(`xAI gave its ${what} as ${url.slice(0, 200)}, not a link.`);
        }

        let response: Response;

        try {
            response = await this.#fetch(url, { ...(own ? { headers: { authorization: `Bearer ${key}` } } : {}), signal });
        } catch (error) {
            throw new XaiError(`Could not download xAI's ${what}: ${error instanceof Error ? error.message : String(error)}`);
        }

        if (!response.ok) {
            throw new XaiError(`xAI's ${what} could not be downloaded: HTTP ${response.status} ${(await response.text().catch(() => "")).slice(0, 300)}`, response.status);
        }

        return new Uint8Array(await response.arrayBuffer());
    }

    /** A text read aloud: its pcm16 mono at 24 kHz, or the audio as xAI encoded it (mp3) when it sent no pcm. */
    async speak(text: string, settings: { voice: string; language: string }, signal?: AbortSignal): Promise<XaiMade<{ pcm?: Uint8Array; encoded?: { data: Uint8Array; mimeType: string } }>> {
        const key = await this.#key();
        const stop = AbortSignal.any([AbortSignal.timeout(REQUEST_MS), ...(signal === undefined ? [] : [signal])]);

        return this.#metered(async () => {
            const response = await this.#call("POST", "/tts", key, stop, { text, voice_id: settings.voice, language: settings.language, output_format: { codec: "pcm", sample_rate: PCM_RATE } });
            const type = response.headers.get("content-type") ?? "";
            let audio: Uint8Array;
            let said = type;

            if (/json/i.test(type)) {
                const answer = await this.#json(response, "/tts");

                if (!isRecord(answer) || typeof answer.audio !== "string") {
                    throw new XaiError(`xAI's /tts gave no audio: ${JSON.stringify(answer).slice(0, 300)}`);
                }

                audio = new Uint8Array(Buffer.from(answer.audio, "base64"));
                said = typeof answer.content_type === "string" ? answer.content_type : "";
            } else {
                audio = new Uint8Array(await response.arrayBuffer());
            }

            if (audio.length === 0) {
                throw new XaiError("xAI's /tts answered with no audio.");
            }

            const wav = audio.length >= 12 && Buffer.from(audio.subarray(0, 4)).toString("latin1") === "RIFF";

            if (!wav && !/pcm|octet-stream|l16|^$/i.test(said)) {
                // Encoded audio (mp3 and the like): the media engine turns it into samples.
                return { encoded: { data: audio, mimeType: said.split(";")[0]!.trim() }, cost: undefined };
            }

            const pcm = wav ? wavSamples(audio) : audio;

            if (pcm === undefined || pcm.length === 0) {
                throw new XaiError("xAI's /tts answered a WAV with no samples.");
            }

            return { pcm, cost: undefined };
        });
    }
}

/** A WAV's samples (its `data` chunk), or undefined. */
function wavSamples(bytes: Uint8Array): Uint8Array | undefined {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    for (let at = 12; at + 8 <= bytes.length; ) {
        const id = Buffer.from(bytes.subarray(at, at + 4)).toString("latin1");
        const size = view.getUint32(at + 4, true);

        if (id === "data") {
            return bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + size));
        }

        at += 8 + size + (size % 2);
    }

    return undefined;
}
