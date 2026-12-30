// Images, videos and speech on the xAI sign-in (PP-666, src/server/xai-media.ts): a stand-in for xAI's API (and a
// second host for the temporary files it links to). The requests carry the parameters the docs list; the cost comes from
// `cost_in_usd_ticks` in dollars; the plan's usage is read before and after each call; xAI's refusals come back as it
// said them, status and body, never asked again except a 403 `unauthenticated:bad-credentials`, once, with a token
// refreshed for it. Then the three tools through the app: image_generate, video_generate and audio_speak on model xai,
// a 403 in the tool's answer word for word, and auto never picking xAI.
import { type App, cleanUp, context, lastText, newSession, openApp, owner, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { appSettings } from "../src/server/settings-registry.ts";
import { badCredentials, costOf, quotaLine, XAI_VIDEO_ID, XaiMedia, type XaiQuota } from "../src/server/xai-media.ts";

const picture = (width: number, height: number, png: boolean) => {
    const photon = createRequire(import.meta.url)("@silvia-odwyer/photon-node") as {
        PhotonImage: new (raw: Uint8Array, width: number, height: number) => { get_bytes(): Uint8Array; get_bytes_jpeg(quality: number): Uint8Array; free(): void };
    };
    const image = new photon.PhotonImage(new Uint8Array(width * height * 4).fill(90), width, height);

    try {
        return Buffer.from(png ? image.get_bytes() : image.get_bytes_jpeg(80));
    } finally {
        image.free();
    }
};
const PNG = picture(12, 8, true);
const JPEG = picture(10, 10, false);
const MP4 = Buffer.from("not really an mp4, but the bytes xAI linked to");
/** 0.1 s of pcm16 at 24 kHz. */
const PCM = Buffer.alloc(4800, 7);
const BAD_CREDENTIALS = JSON.stringify({ code: "unauthenticated:bad-credentials", error: "The OAuth2 access token could not be validated." });

type Seen = { method: string; path: string; headers: IncomingMessage["headers"]; body: Record<string, unknown> | undefined };
const seen: Seen[] = [];
const files: Seen[] = [];
/** What the next requests to a path answer, in order; then the normal answer. */
const queued = new Map<string, { status: number; body: string }[]>();
let polls = 0;
let videoState: "done" | "failed" | "pending" = "done";
let ttsAs: "pcm" | "json" | "mp3" = "pcm";
let cdn = "";

const send = (response: ServerResponse, status: number, body: string | Buffer, type = "application/json") => {
    response.statusCode = status;
    response.setHeader("content-type", type);
    response.end(body);
};
const xai = createServer((request, response) => {
    let raw = "";

    request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    request.on("end", () => {
        const path = request.url ?? "";

        seen.push({ method: request.method ?? "", path, headers: request.headers, body: raw === "" ? undefined : (JSON.parse(raw) as Record<string, unknown>) });

        const next = queued.get(path)?.shift();

        if (next !== undefined) {
            send(response, next.status, next.body);

            return;
        }

        if (path === "/v1/images/generations") {
            send(response, 200, JSON.stringify({ data: [{ b64_json: PNG.toString("base64"), mime_type: "image/png" }], usage: { cost_in_usd_ticks: 400000000, input_tokens: 12, output_tokens: 900 } }));
        } else if (path === "/v1/images/edits") {
            // As an edit answered live: a temporary link, not base64.
            send(response, 200, JSON.stringify({ data: [{ url: `${cdn}/imgen/edit.jpg`, mime_type: "image/jpeg" }], usage: { cost_in_usd_ticks: 400000000 } }));
        } else if (path === "/v1/videos/generations") {
            polls = 0;
            send(response, 200, JSON.stringify({ request_id: "req-vid-1" }));
        } else if (path === "/v1/videos/req-vid-1") {
            polls++;

            if (videoState === "pending" || polls < 3) {
                send(response, 202, JSON.stringify({ request_id: "req-vid-1", status: "pending", progress: polls * 30 }));
            } else if (videoState === "failed") {
                send(response, 200, JSON.stringify({ status: "failed", error: { code: "invalid_argument", message: "The prompt was rejected by moderation." } }));
            } else {
                send(response, 200, JSON.stringify({ status: "done", progress: 100, model: "grok-imagine-video-1.5", video: { url: `${cdn}/vidgen/video.mp4`, duration: 5, respect_moderation: true }, usage: { cost_in_usd_ticks: 4000000000 } }));
            }
        } else if (path === "/v1/tts") {
            if (ttsAs === "json") {
                send(response, 200, JSON.stringify({ audio: PCM.toString("base64"), content_type: "audio/pcm", duration: 0.1 }));
            } else if (ttsAs === "mp3") {
                send(response, 200, Buffer.from("ID3 an mp3"), "audio/mpeg");
            } else {
                send(response, 200, PCM, "audio/pcm");
            }
        } else {
            send(response, 404, JSON.stringify({ error: "not here" }));
        }
    });
});
/** The temporary files' host (imgen.x.ai, vidgen.x.ai): not xAI's API, so no token goes there. */
const files_ = createServer((request, response) => {
    files.push({ method: request.method ?? "", path: request.url ?? "", headers: request.headers, body: undefined });
    send(response, 200, request.url === "/imgen/edit.jpg" ? JPEG : MP4, request.url === "/imgen/edit.jpg" ? "image/jpeg" : "video/mp4");
});

let base = "";
/** The tokens handed out: the kept one, then each refreshed one. */
const keys: boolean[] = [];
let usage: XaiQuota[] = [];
const media = (extra: Partial<ConstructorParameters<typeof XaiMedia>[0]> = {}) =>
    new XaiMedia({
        endpoint: `${base}/v1`,
        key: async (fresh) => {
            keys.push(fresh === true);

            return fresh === true ? "tok-fresh" : "tok-kept";
        },
        usage: async () => usage.shift(),
        pollMs: 5,
        ...extra,
    });

/** What the tools answered, as the model saw it. */
const results: string[] = [];
const calls: Record<string, [string, Record<string, unknown>]> = {
    "xai picture": ["image_generate", { prompt: "A red paper boat", aspect: "16:9", n: 2, model: "xai/grok-imagine-image-2.0" }],
    "auto picture": ["image_generate", { prompt: "A kite" }],
    "xai video": ["video_generate", { prompt: "A cat on a sunny windowsill", duration: 5, aspect: "16:9", resolution: "480p", model: XAI_VIDEO_ID }],
    "xai long video": ["video_generate", { prompt: "Too long", duration: 20, model: XAI_VIDEO_ID }],
    "xai speech": ["audio_speak", { text: "Xin chào, đây là giọng của xAI.", voice: "ara", model: "xai", format: "wav" }],
    "xai speech openai voice": ["audio_speak", { text: "Hello.", voice: "marin", model: "xai", format: "wav" }],
};
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        results.push(text);

        return fauxAssistantMessage([fauxText("done")]);
    }

    for (const [ask, [tool, args]] of Object.entries(calls)) {
        if (role === "user" && text.endsWith(ask)) {
            return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
        }
    }

    return fauxAssistantMessage([fauxText("ok")]);
};
let app: App;

before(async () => {
    await new Promise<void>((resolve) => xai.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => files_.listen(0, "localhost", resolve));
    base = `http://127.0.0.1:${(xai.address() as AddressInfo).port}`;
    cdn = `http://localhost:${(files_.address() as AddressInfo).port}`;
    app = await openApp(scriptedModel(route), undefined, undefined, {
        xaiMedia: { endpoint: `${base}/v1`, key: async () => "tok-app", usage: async () => usage.shift(), pollMs: 5 },
    });
});

beforeEach(() => {
    seen.length = 0;
    files.length = 0;
    keys.length = 0;
    queued.clear();
    usage = [];
    videoState = "done";
    ttsAs = "pcm";
});

after(async () => {
    await app?.close();
    xai.close();
    files_.close();
    cleanUp();
});

async function ask(text: string): Promise<string> {
    const id = await newSession(app);
    const { submissionId } = await app.commands.submit(id as never, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    return results.at(-1)!;
}

test("cost in dollars from cost_in_usd_ticks (1e10 a dollar); the usage line before and after; xAI's bad-credentials 403 told apart", () => {
    assert.equal(costOf({ usage: { cost_in_usd_ticks: 400000000 } }), 0.04);
    assert.equal(costOf({ usage: { cost_in_usd_ticks: "4000000000" } }), 0.4);
    assert.equal(costOf({ usage: {} }), undefined);
    assert.equal(quotaLine({ label: "Weekly", percent: 9 }, { label: "Weekly", percent: 14, detail: "API 5%" }), "xAI weekly usage: 9% before, 14% after (API 5%)");
    assert.equal(quotaLine(undefined, { label: "Weekly", percent: 14 }), "xAI weekly usage: not read before, 14% after");
    assert.equal(quotaLine(undefined, undefined), undefined);
    assert.equal(badCredentials(403, BAD_CREDENTIALS), true);
    assert.equal(badCredentials(403, JSON.stringify({ code: "permission_denied", error: "No." })), false);
    assert.equal(badCredentials(401, BAD_CREDENTIALS), false);
});

test("an image: POST /v1/images/generations with the docs' parameters and the sign-in's token, base64 back, $0.04, the usage before and after", async () => {
    usage = [{ label: "Weekly", percent: 9 }, { label: "Weekly", percent: 11, detail: "API 2%" }];
    const made = await media().image({ prompt: "A red paper boat", inputs: [], aspect: "16:9", count: 2 });

    assert.equal(seen.length, 1, "all n in one request");
    assert.equal(seen[0]!.path, "/v1/images/generations");
    assert.equal(seen[0]!.headers.authorization, "Bearer tok-kept");
    assert.deepEqual(seen[0]!.body, { model: "grok-imagine-image-2.0", prompt: "A red paper boat", n: 2, response_format: "b64_json", aspect_ratio: "16:9" });
    assert.deepEqual(made.images, [{ mimeType: "image/png", data: new Uint8Array(PNG) }]);
    assert.equal(made.cost, 0.04);
    assert.deepEqual(made.tokens, { input: 12, output: 900 });
    assert.equal(made.quota, "xAI weekly usage: 9% before, 11% after (API 2%)");
});

test("an edit: POST /v1/images/edits with image { url } (one) or images [{ url }] (several); a linked image downloaded without the token", async () => {
    const photo = { mimeType: "image/png", data: new Uint8Array(PNG) };
    const one = await media().image({ prompt: "Make the sky purple", inputs: [photo], count: 1 });

    assert.equal(seen[0]!.path, "/v1/images/edits");
    assert.deepEqual(seen[0]!.body?.image, { url: `data:image/png;base64,${PNG.toString("base64")}` });
    assert.equal(seen[0]!.body?.images, undefined);
    assert.deepEqual(one.images, [{ mimeType: "image/jpeg", data: new Uint8Array(JPEG) }]);
    assert.equal(files[0]!.path, "/imgen/edit.jpg");
    assert.equal(files[0]!.headers.authorization, undefined, "no token to another host");

    await media().image({ prompt: "Both", inputs: [photo, photo], count: 1 });
    assert.equal(seen[1]!.body?.image, undefined);
    assert.equal((seen[1]!.body?.images as unknown[]).length, 2);
    await assert.rejects(media().image({ prompt: "Too many", inputs: Array(6).fill(photo), count: 1 }), /at most 5 images/);
});

test("xAI's refusal word for word, with its status and the usage line; 401, 402, 403 and 429 never asked again", async () => {
    const said = JSON.stringify({ code: "permission_denied", error: "The token may not use the images endpoint." });

    for (const status of [401, 402, 403, 429]) {
        seen.length = 0;
        usage = [{ label: "Weekly", percent: 9 }, { label: "Weekly", percent: 9 }];
        queued.set("/v1/images/generations", [{ status, body: said }]);

        await assert.rejects(media().image({ prompt: "x", inputs: [], count: 1 }), (error: Error & { status?: number }) => {
            assert.equal(error.message, `xAI answered HTTP ${status} to POST /v1/images/generations: ${said}\nxAI weekly usage: 9% before, 9% after.`);
            assert.equal(error.status, status);

            return true;
        });
        assert.equal(seen.length, 1, `HTTP ${status}: asked once`);
    }
});

test("a 403 unauthenticated:bad-credentials is asked again once, with a refreshed token; twice, it fails saying so", async () => {
    queued.set("/v1/images/generations", [{ status: 403, body: BAD_CREDENTIALS }]);
    const made = await media().image({ prompt: "x", inputs: [], count: 1 });

    assert.equal(made.images.length, 1);
    assert.deepEqual(keys, [false, true], "the kept token, then a refreshed one");
    assert.deepEqual(seen.map((each) => each.headers.authorization), ["Bearer tok-kept", "Bearer tok-fresh"]);

    seen.length = 0;
    keys.length = 0;
    queued.set("/v1/images/generations", [{ status: 403, body: BAD_CREDENTIALS }, { status: 403, body: BAD_CREDENTIALS }]);
    await assert.rejects(media().image({ prompt: "x", inputs: [], count: 1 }), new RegExp(`HTTP 403 to POST /v1/images/generations \\(again, with a refreshed token\\): ${BAD_CREDENTIALS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.equal(seen.length, 2, "asked twice at most");
});

test("a video: started with the docs' parameters, polled until done, downloaded without the token, $0.40; failed and too slow said so", async () => {
    const frame = { mimeType: "image/png", data: new Uint8Array(PNG) };
    const heard: string[] = [];
    usage = [{ label: "Weekly", percent: 11 }, { label: "Weekly", percent: 13 }];
    const made = await media().video({ prompt: "A cat", duration: 5, aspect: "16:9", resolution: "480p", audio: true, firstFrame: frame, lastFrame: frame, references: [frame] }, undefined, (status) => heard.push(status));

    assert.deepEqual(seen[0]!.body, {
        model: "grok-imagine-video-1.5",
        prompt: "A cat",
        duration: 5,
        aspect_ratio: "16:9",
        resolution: "480p",
        generate_audio: true,
        image: { url: `data:image/png;base64,${PNG.toString("base64")}` },
        last_frame: { url: `data:image/png;base64,${PNG.toString("base64")}` },
        reference_images: [{ url: `data:image/png;base64,${PNG.toString("base64")}` }],
    });
    assert.deepEqual(seen.slice(1).map((each) => [each.method, each.path, each.headers.authorization]), Array(3).fill(["GET", "/v1/videos/req-vid-1", "Bearer tok-kept"]));
    assert.deepEqual(heard, ["xAI's job req-vid-1", "pending", "done"]);
    assert.deepEqual(Buffer.from(made.data), MP4);
    assert.equal(files[0]!.headers.authorization, undefined);
    assert.equal(made.job, "req-vid-1");
    assert.equal(made.cost, 0.4);
    assert.equal(made.quota, "xAI weekly usage: 11% before, 13% after");

    videoState = "failed";
    await assert.rejects(media().video({ prompt: "x" }), /xAI could not make the video req-vid-1 \(failed invalid_argument: The prompt was rejected by moderation\.\)/);

    videoState = "pending";
    await assert.rejects(media({ videoMs: 200, pollMs: 50 }).video({ prompt: "x" }), /xAI's video req-vid-1 was not done after 0 s \(last status pending\)/);
});

test("speech: POST /v1/tts with text, voice_id, language and pcm at 24 kHz; raw pcm or the JSON envelope read; mp3 handed back encoded", async () => {
    const raw = await media().speak("Xin chào", { voice: "eve", language: "vi" });

    assert.deepEqual(seen[0]!.body, { text: "Xin chào", voice_id: "eve", language: "vi", output_format: { codec: "pcm", sample_rate: 24000 } });
    assert.deepEqual(Buffer.from(raw.pcm!), PCM);

    ttsAs = "json";
    assert.deepEqual(Buffer.from((await media().speak("x", { voice: "eve", language: "auto" })).pcm!), PCM);

    ttsAs = "mp3";
    const mp3 = await media().speak("x", { voice: "eve", language: "auto" });

    assert.equal(mp3.pcm, undefined);
    assert.equal(mp3.encoded?.mimeType, "audio/mpeg");
});

test("image_generate with xai/grok-imagine-image-2.0: listed while signed in, never auto; saved, its price and the usage in Pi's answer, not in Spend", async () => {
    const { models } = await app.images.models();

    assert.ok(models.some((each) => each.id === "xai/grok-imagine-image-2.0"));
    assert.match(await ask("auto picture"), /No image model is picked automatically: xAI's is used only when named\. Pass model: "xai\/grok-imagine-image-2\.0"/);
    assert.equal(seen.length, 0, "auto sent nothing to xAI");

    usage = [{ label: "Weekly", percent: 9 }, { label: "Weekly", percent: 10 }];
    const said = await ask("xai picture");

    assert.equal(seen[0]!.headers.authorization, "Bearer tok-app");
    assert.match(said, /^Made 1 image with xai\/grok-imagine-image-2\.0, on the xAI plan's weekly usage, xAI's price \$0\.04:\n- .*\/images\/.*a-red-paper-boat\.png \(12×8\)/);
    assert.match(said, /\nxAI weekly usage: 9% before, 10% after\.$/);

    const setting = appSettings(app).settings.find((each) => each.id === "image.model")!;

    assert.ok((await setting.choices!()).some((each) => each.startsWith("xai/grok-imagine-image-2.0")));
});

test("image_generate: xAI's 403 reaches Pi word for word", async () => {
    const said403 = JSON.stringify({ code: "permission_denied", error: "The caller does not have permission to execute the specified operation." });

    queued.set("/v1/images/generations", [{ status: 403, body: said403 }]);
    usage = [{ label: "Weekly", percent: 9 }, { label: "Weekly", percent: 9 }];

    const said = await ask("xai picture");

    assert.ok(said.includes(`xAI answered HTTP 403 to POST /v1/images/generations: ${said403}`), said);
    assert.match(said, /xAI weekly usage: 9% before, 9% after\./);
    assert.equal(seen.length, 1);
});

test("video_generate with xai/grok-imagine-video-1.5: its lengths checked, the video saved in videos/ with its price and the usage", async () => {
    assert.ok((await app.videos.makeModels()).some((each) => each.id === XAI_VIDEO_ID), "listed without OpenRouter");
    assert.match(await ask("xai long video"), /xai\/grok-imagine-video-1\.5 takes durations \(s\) 1, 2, .*, 15, not 20\./);

    usage = [{ label: "Weekly", percent: 10 }, { label: "Weekly", percent: 12 }];
    const said = await ask("xai video");
    const path = /- (\S+\.mp4) /.exec(said)?.[1];

    assert.match(said, /^Made a video with xai\/grok-imagine-video-1\.5, on the xAI plan's weekly usage, xAI's price \$0\.40:/);
    assert.match(said, /\nxAI weekly usage: 10% before, 12% after\.$/);
    assert.ok(path !== undefined && path.startsWith(`${work}/videos/`), said);
    assert.deepEqual(readFileSync(path), MP4);
    assert.deepEqual({ duration: seen[0]!.body?.duration, aspect: seen[0]!.body?.aspect_ratio, resolution: seen[0]!.body?.resolution }, { duration: 5, aspect: "16:9", resolution: "480p" });
});

test("audio_speak with model xai: listed while signed in, one of xAI's voices, Settings › Voice's language, a WAV saved; an OpenAI voice refused", async () => {
    assert.ok((await app.audio.speakModels()).includes("xai"));

    usage = [{ label: "Weekly", percent: 12 }, { label: "Weekly", percent: 12 }];
    const said = await ask("xai speech");
    const path = /: (\S+\.wav) \(/.exec(said)?.[1];

    assert.deepEqual(seen[0]!.body, { text: "Xin chào, đây là giọng của xAI.", voice_id: "ara", language: app.config.voice.language, output_format: { codec: "pcm", sample_rate: 24000 } });
    assert.match(said, /^Read aloud with xai, voice ara: .*\.wav \(0\.1 s, \d+ KB\)\. It plays in the chat\.\nOn the xAI plan's weekly usage; xAI's price not reported\. Not checked against its words/);
    assert.match(said, /\nxAI weekly usage: 12% before, 12% after\.$/);
    assert.deepEqual(readFileSync(path!).subarray(44), PCM);

    assert.match(await ask("xai speech openai voice"), /marin is not one of xAI's voices: eve, ara, leo, rex, sal/);
    assert.equal(seen.length, 1, "nothing sent for the wrong voice");
});
