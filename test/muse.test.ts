// Muse for images, videos and speech (PP-667): its page read and worked through a fake tab that plays Muse as it was
// measured on 2026-12-20 (a new side chat, a Stop button while it works, the file as an attachment whose full blob loads
// when opened), the OTP inbox, the relay by gcloud with a fake machine, one request at a time, and the providers'
// lists. No network.
import { type App, cleanUp, openApp, owner, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
    blobPart,
    CLOSE_VIEWER,
    COMPOSER_UPLOADING,
    COMPOSER_VALUE,
    extensionOf,
    FOCUS_CODE,
    FOCUS_COMPOSER,
    FOCUS_EMAIL,
    FORGET_BLOB,
    LOG_IN_BUTTON,
    type MuseMessage,
    type MuseSnapshot,
    outcome,
    SNAPSHOT,
    VIEWER_MEDIA,
} from "../src/server/muse/page.ts";
import { type HeardBlob, MuseError, museMessage, MuseSite, type MuseTab, NEW_THREAD } from "../src/server/muse/site.ts";
import { codeOf, fetchCode } from "../src/server/muse/otp.ts";
import { checkGcloud, gcloudLine, parseRelay, Relay } from "../src/server/muse/relay.ts";
import { Muse, MUSE_IMAGE_ID, MUSE_VIDEO_ID } from "../src/server/muse/muse.ts";
import { ImageGen } from "../src/server/image-gen.ts";
import { Videos } from "../src/server/video-gen.ts";
import { Audio } from "../src/server/audio.ts";
import { appSettings } from "../src/server/settings-registry.ts";

/** What Muse does once the request is sent, by the milliseconds since: it changes the fake page. */
type Script = (muse: FakeMuse, elapsed: number) => void;

/** Muse's page as the work tab sees it, played by the test: it answers the scripts `page.ts` sends. */
class FakeMuse implements MuseTab {
    now = 1_000_000;
    url = "about:blank";
    step: MuseSnapshot["step"] = "chat";
    busy = false;
    messages: MuseMessage[] = [];
    composer = "";
    focused = "";
    sentAt: number | undefined;
    sent: string[] = [];
    typedEmail = "";
    typedCode = "";
    attached = 0;
    readonly blobs = new Map<string, { type: string; data: Uint8Array }>();
    /** Each attachment's blob, by message id: what opening it loads. */
    readonly files = new Map<string, string[]>();
    #heard: HeardBlob[] = [];
    #listening = false;
    #kept: Uint8Array | undefined;
    script: Script = () => {};

    async navigate(url: string): Promise<void> {
        this.url = url;

        if (url === NEW_THREAD) {
            this.messages = [];
            this.sentAt = undefined;
        }
    }

    async evaluate<T>(expression: string): Promise<T> {
        return this.#answer(expression) as T;
    }

    #answer(expression: string): unknown {
        if (expression === SNAPSHOT) {
            if (this.sentAt !== undefined) {
                this.script(this, this.now - this.sentAt);
            }

            return structuredClone({ url: this.url, step: this.step, busy: this.busy, messages: this.messages, alert: "" });
        }

        if (expression === FOCUS_COMPOSER) {
            this.focused = "composer";
            return this.step === "chat";
        }

        if (expression === COMPOSER_VALUE) {
            return this.composer.trim();
        }

        if (expression === FOCUS_EMAIL) {
            this.focused = "email";
            return this.step === "email";
        }

        if (expression === FOCUS_CODE) {
            this.focused = "code";
            return this.step === "code";
        }

        if (expression === CLOSE_VIEWER || expression === FORGET_BLOB) {
            return true;
        }

        if (expression === LOG_IN_BUTTON) {
            return this.step === "account" ? { x: 385, y: 247 } : null;
        }

        if (expression === COMPOSER_UPLOADING) {
            return { busy: false, previews: this.attached };
        }

        if (expression === VIEWER_MEDIA) {
            return [];
        }

        if (expression.includes("new DataTransfer()")) {
            this.attached = expression.split('"base64":').length - 1;
            return this.attached;
        }

        const opened = /data-message-id"\) === "([^"]+)"\);[\s\S]*querySelectorAll\('\[data-testid\^="hatch-chat-attachment-presentation-"\]'\)\[(\d+)\]/.exec(expression);

        if (opened !== null) {
            const url = this.files.get(opened[1]!)?.[Number(opened[2])];

            if (url === undefined) {
                return "";
            }

            // The viewer loads the preview again, then the full file.
            if (this.#listening) {
                this.#heard.push({ url: "blob:https://muse.ai/preview", mimeType: "image/webp", size: Math.min(42_000, this.blobs.get(url)!.data.length) }, { url, mimeType: this.blobs.get(url)!.type, size: this.blobs.get(url)!.data.length });
            }

            return "Open";
        }

        const load = /^\(async \(\) => \{\n    const blob = await \(await fetch\("([^"]+)"\)\)\.blob\(\);/.exec(expression);

        if (load !== null) {
            const blob = this.blobs.get(load[1]!)!;

            this.#kept = blob.data;

            return { type: blob.type, size: blob.data.length };
        }

        const part = /__piMuse\.slice\((\d+), (\d+)\)/.exec(expression);

        if (part !== null) {
            return Buffer.from(this.#kept!.subarray(Number(part[1]), Number(part[2]))).toString("base64");
        }

        throw new Error(`The fake Muse does not know: ${expression.slice(0, 80)}`);
    }

    async insertText(text: string): Promise<void> {
        if (this.focused === "composer") {
            this.composer += text;
        } else if (this.focused === "email") {
            this.typedEmail = text;
        } else if (this.focused === "code") {
            this.typedCode = text;
            this.step = "chat";
        }
    }

    async press(key: "Enter" | "Escape"): Promise<void> {
        if (key !== "Enter") {
            return;
        }

        if (this.focused === "email") {
            this.step = "code";
            return;
        }

        if (this.focused === "composer" && this.composer !== "") {
            this.sent.push(this.composer);
            this.messages.push({ id: `user-${this.sent.length}`, role: "user", text: this.composer, busy: false, media: [] });
            this.composer = "";
            this.sentAt = this.now;
            this.url = `https://muse.ai/thread/t-${this.sent.length}`;
        }
    }

    clicks: string[] = [];

    async click(x: number, y: number): Promise<void> {
        this.clicks.push(`${x},${y}`);

        // Only a real click on the remembered account's Log in sends the code.
        if (this.step === "account" && x === 385 && y === 247) {
            this.step = "code";
        }
    }

    async hearBlobs(): Promise<{ heard(): HeardBlob[]; stop(): void }> {
        this.#heard = [];
        this.#listening = true;

        return { heard: () => [...this.#heard], stop: () => (this.#listening = false) };
    }

    /** Muse answers in words, then (after `ms`) sends a file of `kind`. */
    makes(kind: "image" | "video" | "audio", bytes: Uint8Array, type: string, { ms = 6000, words = "Creating it now." }: { ms?: number; words?: string } = {}): void {
        this.script = (muse, elapsed) => {
            const reply = muse.messages.find((each) => each.id === `reply-${muse.sent.length}`);

            if (reply === undefined) {
                muse.messages.push({ id: `reply-${muse.sent.length}`, role: "assistant", text: words, busy: true, media: [] });
                muse.busy = true;
                return;
            }

            if (elapsed >= ms && !muse.messages.some((each) => each.id === `file-${muse.sent.length}`)) {
                const url = `blob:https://muse.ai/file-${muse.sent.length}`;

                reply.busy = false;
                muse.busy = false;
                muse.blobs.set(url, { type, data: bytes });
                muse.files.set(`file-${muse.sent.length}`, [url]);
                muse.messages.push({ id: `file-${muse.sent.length}`, role: "assistant", text: "", busy: false, media: [{ kind, label: "Open it", index: 0 }] });
            }
        };
    }
}

const site = (fake: FakeMuse, times?: ConstructorParameters<typeof MuseSite>[0]["times"]) =>
    new MuseSite({
        tab: async () => fake,
        now: () => fake.now,
        sleep: async (ms) => {
            fake.now += ms;
        },
        ...(times === undefined ? {} : { times }),
    });

test("an image: a new side chat, the words with its aspect, Enter, then the full file read out of the page in parts", async () => {
    const fake = new FakeMuse();
    // Over two parts of 2 MB, as a big picture is.
    const picture = new Uint8Array(4_500_000).map((_, index) => index % 251);

    fake.makes("image", picture, "image/webp", { words: "Here's your lighthouse." });

    const steps: string[] = [];
    const made = await site(fake).make({ kind: "image", message: museMessage({ kind: "image", prompt: "a red lighthouse", aspect: "16:9" }), progress: (step) => steps.push(step) });

    assert.equal(fake.sent.length, 1);
    assert.match(fake.sent[0]!, /^Create an image: a red lighthouse\nAspect ratio 16:9\.\nSend me the image file only\.$/);
    assert.equal(made.mimeType, "image/webp");
    assert.equal(made.data.length, picture.length);
    assert.ok(Buffer.from(made.data).equals(Buffer.from(picture)), "the file's bytes, not the preview's");
    assert.equal(made.text, "Here's your lighthouse.");
    assert.equal(made.thread, "https://muse.ai/thread/t-1");
    assert.deepEqual(steps, ["opening a new Muse chat", "Muse is working", "reading the file out of the page"]);
});

test("Muse's refusal or quota comes back verbatim once it stays quiet without a file; a video waits longer for one", async () => {
    const fake = new FakeMuse();
    const words = "Bạn đã dùng hết lượt tạo video trong 24 giờ qua. Hãy thử lại sau 3 giờ nữa.";

    fake.script = (muse) => {
        if (!muse.messages.some((each) => each.role === "assistant")) {
            muse.messages.push({ id: "reply", role: "assistant", text: words, busy: false, media: [] });
        }
    };

    const started = fake.now;

    await assert.rejects(
        site(fake).make({ kind: "video", message: museMessage({ kind: "video", prompt: "a cat", duration: 5 }) }),
        (error: unknown) => error instanceof MuseError && error.kind === "said" && error.message === `Muse made no video. It said: "${words}"`,
    );
    // A video's quiet while is minutes (Muse may send it after it answered), an image's under one.
    assert.ok(fake.now - started >= 4 * 60_000, `waited ${fake.now - started} ms`);

    const later = new FakeMuse();

    later.makes("video", new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), "video/mp4", { ms: 150_000, words: "I'll send it when it's ready." });
    later.script = ((make) => (muse: FakeMuse, elapsed: number) => {
        make(muse, elapsed);
        // Muse answered and stopped working; the video comes later.
        if (elapsed < 150_000) {
            muse.busy = false;
            muse.messages.forEach((each) => (each.busy = false));
        }
    })(later.script);

    const video = await site(later).make({ kind: "video", message: museMessage({ kind: "video", prompt: "a cat", duration: 5, aspect: "16:9" }) });

    assert.equal(video.mimeType, "video/mp4");
    assert.match(later.sent[0]!, /^Create an AI video \(5 seconds, aspect ratio 16:9, with sound\): a cat\nSend me the video file only\.$/);
    assert.equal(video.text, "I'll send it when it's ready.");
});

test("a first frame goes in the composer's file box before the words; signed out, the request says to sign in", async () => {
    const fake = new FakeMuse();

    fake.makes("video", new Uint8Array([1, 2, 3]), "video/mp4");
    await site(fake).make({ kind: "video", message: museMessage({ kind: "video", prompt: "it moves", firstFrame: true }), files: [{ name: "first-frame.png", mimeType: "image/png", data: new Uint8Array([9, 9]) }] });
    assert.equal(fake.attached, 1);
    assert.match(fake.sent[0]!, /Start it from the attached image as its first frame\./);

    // Muse's trackers keep its page loading past the tab's 30 s: what the page shows decides, not the load.
    const slow = new FakeMuse();
    const load = slow.navigate.bind(slow);

    slow.navigate = async (url) => {
        await load(url);
        throw new Error(`${url} did not finish loading within 30 seconds.`);
    };
    slow.makes("audio", new Uint8Array([0xff, 0xf3]), "audio/mpeg");
    assert.equal((await site(slow).make({ kind: "audio", message: museMessage({ kind: "audio", text: "Xin chào", voice: "a warm voice" }) })).mimeType, "audio/mpeg");
    assert.match(slow.sent[0]!, /^Make an audio file of this text read aloud \(text to speech\), voice: a warm voice\./);

    const out = new FakeMuse();

    out.step = "email";
    await assert.rejects(site(out).make({ kind: "image", message: "x" }), (error: unknown) => error instanceof MuseError && error.kind === "signin" && /app_action muse\.signIn/.test(error.message));
    assert.equal(out.sent.length, 0);
});

test("sign-in: the email, then the code the inbox gives for a code asked after that moment, typed in the code box", async () => {
    const fake = new FakeMuse();

    fake.step = "email";

    let asked = 0;
    const said = await site(fake).signIn("me@example.com", async (at) => {
        asked = at;

        return "OTP:123456";
    });

    assert.equal(said, "signed in");
    assert.equal(fake.typedEmail, "me@example.com");
    assert.equal(fake.typedCode, "123456", "digits only, as Muse's box takes them");
    assert.equal(asked, 1_000_000);
    assert.equal(await site(fake).signIn("me@example.com", async () => assert.fail("no code when signed in")), "already");

    // A profile that signed in before shows its account: a real click on its Log in, then the code.
    const known = new FakeMuse();

    known.step = "account";
    assert.equal(await site(known).signIn("me@example.com", async () => "654321"), "signed in");
    assert.deepEqual(known.clicks, ["385,247"]);
    assert.equal(known.typedEmail, "", "no email typed: the page knows the account");
    assert.equal(known.typedCode, "654321");
});

test("the OTP inbox: only a six-digit code received after it was asked, polled until one comes; its address never in a message", async () => {
    const asked = Date.parse("2026-12-20T02:00:00Z");

    assert.equal(codeOf({ otp: "716088", receivedAt: "2026-12-20T02:00:05Z" }, asked), "716088");
    assert.equal(codeOf({ otp: "716088", receivedAt: "2026-12-20T01:50:00Z" }, asked), undefined, "an old code");
    assert.equal(codeOf({ otp: "71608", receivedAt: "2026-12-20T02:00:05Z" }, asked), undefined);
    assert.equal(codeOf(null, asked), undefined);

    let calls = 0;
    let now = asked;
    const answers = [{ otp: "111111", receivedAt: "2026-12-20T01:40:00Z" }, { otp: "222222", receivedAt: "2026-12-20T02:00:09Z" }];
    const code = await fetchCode("https://inbox.example/otp?key=s3cret", asked, {
        fetch: (async () => new Response(JSON.stringify(answers[Math.min(calls++, 1)]))) as typeof fetch,
        now: () => now,
        sleep: async (ms) => {
            now += ms;
        },
    });

    assert.equal(code, "222222");
    assert.equal(calls, 2);
    await assert.rejects(fetchCode("http://inbox.example/otp", asked), /not an https address/);
    await assert.rejects(
        fetchCode("https://inbox.example/otp?key=s3cret", asked, { fetch: (async () => new Response("{}")) as typeof fetch, now: () => now, sleep: async (ms) => void (now += ms), waitMs: 10_000 }),
        (error: unknown) => error instanceof MuseError && !error.message.includes("s3cret") && /No new code/.test(error.message),
    );
});

test("the relay: started by gcloud when its proxy does not answer, waited for, and stopped after its idle minutes; a restart still stops it", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });

    const lines: string[] = [];
    let running = false;
    let up = false;
    const file = join(mkdtempSync(join(tmpdir(), "muse-relay-")), "relay.json");
    const spec = { machine: "devbox", gcloud: "~/google-cloud-sdk/bin/gcloud --configuration=work", project: "my-proj", zone: "asia-southeast1-b", instance: "relay", idleMinutes: 15 };
    const options = {
        spec: () => spec,
        run: async (machine: string, script: string) => {
            lines.push(`${machine}: ${script}`);

            if (script.includes(" describe ")) {
                return { code: 0, out: running ? "RUNNING\n" : "TERMINATED\n" };
            }

            running = script.includes(" start ");

            return { code: 0, out: "Updated.\n" };
        },
        // The proxy answers the second time it is asked after a start.
        proxyUp: async () => {
            const answer = up;

            up = running;

            return answer;
        },
        file,
        log: () => {},
        sleep: async () => {},
    };
    const relay = new Relay(options);
    const steps: string[] = [];

    assert.equal(await relay.use(async () => "made", (step) => steps.push(step)), "made");
    assert.deepEqual(steps, ["starting the relay relay", "waiting for the relay's proxy"]);
    assert.ok(lines.some((line) => line === "devbox: $HOME/google-cloud-sdk/bin/gcloud --configuration=work compute instances start relay --project=my-proj --zone=asia-southeast1-b --quiet 2>&1"), lines.join("\n"));
    assert.equal(relay.stopsAt, 15 * 60_000);
    assert.ok(JSON.parse(readFileSync(file, "utf8")).startedAt !== undefined);

    // Used again at 10 minutes: its 15 start again from there.
    t.mock.timers.tick(10 * 60_000);
    await relay.use(async () => "again");
    assert.equal(lines.filter((line) => line.includes(" start ")).length, 1, "running: not started again");
    t.mock.timers.tick(14 * 60_000);
    assert.ok(!lines.some((line) => line.includes(" stop ")));
    t.mock.timers.tick(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(lines.some((line) => line.includes("compute instances stop relay")), "stopped when idle");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {});
    relay.close();

    // Started, then the app restarted: the new one stops it at the same time.
    writeFileSync(file, JSON.stringify({ startedAt: Date.now(), usedAt: Date.now() }));
    lines.length = 0;

    const after = new Relay(options);

    assert.equal(after.stopsAt, Date.now() + 15 * 60_000);
    t.mock.timers.tick(15 * 60_000);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(lines.some((line) => line.includes("compute instances stop relay")));
    after.close();
});

test("the relay's names and gcloud's command are checked before they go into a shell line", () => {
    assert.deepEqual(parseRelay("my-relay-12345/asia-southeast1-b/my-relay"), { project: "my-relay-12345", zone: "asia-southeast1-b", instance: "my-relay" });
    assert.throws(() => parseRelay("p/z"), /project\/zone\/instance/);
    assert.throws(() => parseRelay("p/z/i;rm -rf ~"), /Not a relay/);
    assert.throws(() => checkGcloud("gcloud; curl evil"), /Not a gcloud command/);
    assert.throws(() => checkGcloud("$(curl evil)"), /Not a gcloud command/);
    assert.match(gcloudLine({ gcloud: "gcloud", project: "p", zone: "z", instance: "i" }, "describe"), /^gcloud compute instances describe i --project=p --zone=z --format='value\(status\)' 2>&1$/);
});

/** A Muse of fakes: its site plays `fake`, its relay is none. */
const museOf = (fake: FakeMuse) =>
    new Muse({
        engine: () => assert.fail("no Chrome in these tests"),
        machineName: () => "devbox",
        email: () => undefined,
        otpUrl: async () => undefined,
        show: () => assert.fail("no panel"),
        placesChanged: () => {},
        log: () => {},
        site: site(fake),
        now: () => fake.now,
    });

test("one request at a time for the account: the next waits for the one before to end, and a stop while waiting leaves the queue", async () => {
    const fake = new FakeMuse();

    fake.makes("image", new Uint8Array([7]), "image/png");

    const muse = museOf(fake);
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => (releaseFirst = resolve));
    const original = fake.navigate.bind(fake);
    let navigations = 0;

    fake.navigate = async (url) => {
        navigations++;

        if (navigations === 1) {
            await gate;
        }

        return original(url);
    };

    const first = muse.image({ prompt: "one", inputs: [] });
    const second = muse.image({ prompt: "two", inputs: [] });
    const stop = new AbortController();
    const third = muse.image({ prompt: "three", inputs: [], signal: stop.signal });

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(navigations, 1, "only the first is in the page");
    assert.equal(muse.waiting, 2);
    stop.abort(new Error("Stopped by the person."));
    await assert.rejects(third, /Stopped by the person/);
    releaseFirst();
    assert.equal((await first).data[0], 7);
    await second;
    assert.deepEqual(fake.sent.map((each) => each.split("\n")[0]), ["Create an image: one", "Create an image: two"]);
    assert.equal(muse.waiting, 0);
});

test("muse/muse-image, muse/muse-video and audio_speak's muse are listed only while Muse is on, never as the default", async () => {
    const fake = new FakeMuse();

    fake.makes("image", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), "image/png", { words: "Done." });

    const muse = museOf(fake);
    let on = false;
    const option = { on: () => on, muse: () => muse };
    const images = new ImageGen({ codexAuth: async () => undefined, openRouterKey: async () => undefined, custom: () => [], customKey: async () => undefined, setting: () => null, codexMade: () => {}, muse: option });

    assert.ok(!(await images.models()).models.some((each) => each.id === MUSE_IMAGE_ID));
    on = true;

    const listed = (await images.models()).models;

    assert.ok(listed.some((each) => each.id === MUSE_IMAGE_ID));
    assert.equal(ImageGen.defaultOf(listed), undefined, "auto never picks Muse");

    const made = await images.generate(await images.resolve(MUSE_IMAGE_ID), { prompt: "a cat", inputs: [], aspect: "1:1", count: 1 });

    assert.equal(made.images[0]!.mimeType, "image/png");
    assert.equal(made.text, "Done.");
    assert.equal(made.cost, undefined);

    const videos = new Videos({ openRouterKey: async () => undefined, askSetting: () => null, muse: option });

    assert.deepEqual((await videos.makeModels()).map((each) => each.id), [MUSE_VIDEO_ID]);
    assert.equal((await videos.resolveMake(MUSE_VIDEO_ID)).durations.at(-1), 30);
    await assert.rejects(videos.make(await videos.resolveMake(MUSE_VIDEO_ID), { prompt: "x", lastFrame: { data: new Uint8Array(), mimeType: "image/png" } }), /first frame only/);
    on = false;
    await assert.rejects(videos.resolveMake(MUSE_VIDEO_ID), /needs Muse on \(muse\.enabled\)/);

    const audio = new Audio({ auth: async () => undefined, voice: () => ({ language: "vi", words: "" }), transcribeSetting: () => null, speakSetting: () => "muse", muse: option });

    assert.ok(!(await audio.speakModels()).includes("muse"));
    assert.throws(() => audio.speakChoice({}), /Muse is off/);
    on = true;
    assert.ok((await audio.speakModels()).includes("muse"));
    assert.deepEqual(audio.speakChoice({}), { model: "muse", voice: "muse", account: "muse" });
    assert.throws(() => audio.speakChoice({ voice: "marin" }), /describe it in style/);
});

test("a blob's type names its file; outcome waits while Muse works, takes the file when it is done", () => {
    assert.equal(extensionOf("image/webp"), "webp");
    assert.equal(extensionOf("video/mp4; codecs=avc1"), "mp4");
    assert.equal(extensionOf("audio/mpeg"), "mp3");

    const busy: MuseSnapshot = { url: "", step: "chat", busy: true, alert: "", messages: [{ id: "a", role: "assistant", text: "x", busy: false, media: [{ kind: "audio", label: "", index: 0 }] }] };

    assert.equal(outcome(busy, [], "audio", { since: 0, now: 0, quietMs: 1 }).state, "wait");
    // The player's own words ("0:05") in a file's message are not Muse's.
    assert.deepEqual(outcome({ ...busy, busy: false }, [], "audio", { since: 0, now: 0, quietMs: 1 }), { state: "made", message: "a", media: { kind: "audio", label: "", index: 0 }, text: "" });
    assert.equal(outcome({ ...busy, busy: false }, ["a"], "audio", { since: 0, now: 0, quietMs: 1 }).state, "wait", "messages from before are not the reply");
    assert.ok(blobPart(0, 10).includes("__piMuse.slice(0, 10)"));
});

let app: App;

before(async () => {
    app = await openApp(scriptedModel());
});

after(async () => {
    await app.close();
    cleanUp();
});

test("the settings muse.*: off by default, on lists Muse's models, values checked, off takes them away", async () => {
    const me = owner(app);
    const { settings, actions } = appSettings(app);
    const read = async (id: string) => settings.find((each) => each.id === id)!.read(undefined);

    assert.equal(await read("muse.enabled"), "off");
    assert.equal(app.museOn, false);
    assert.ok(["muse.signIn", "muse.signInDone", "muse.status", "muse.relayStop"].every((id) => actions.some((each) => each.id === id)));
    assert.ok(!(await app.images.models()).models.some((each) => each.id === MUSE_IMAGE_ID));

    assert.match(await app.setMuse(me, "enabled", "on"), /Muse is on: muse\/muse-image, muse\/muse-video and audio_speak's model muse are listed/);
    assert.equal(app.museOn, true);
    assert.ok((await app.images.models()).models.some((each) => each.id === MUSE_IMAGE_ID));
    assert.ok((await app.audio.speakModels()).includes("muse"));

    await assert.rejects(app.setMuse(me, "proxy", "socks5://relay; rm -rf ~"), /Not a proxy Chrome takes/);
    assert.equal(await app.setMuse(me, "proxy", "socks5://100.64.0.10:1080"), "muse.proxy is socks5://100.64.0.10:1080.");
    await assert.rejects(app.setMuse(me, "relay", "a/b"), /project\/zone\/instance/);
    assert.match(await app.setMuse(me, "relay", "my-relay-12345/asia-southeast1-b/my-relay"), /my-relay-12345\/asia-southeast1-b\/my-relay/);
    await assert.rejects(app.setMuse(me, "otpSecret", "NO_SUCH_SECRET"), /There is no secret NO_SUCH_SECRET/);
    await assert.rejects(app.setMuse(me, "relayIdleMinutes", "0"), /1 to 240 minutes/);
    assert.equal(await read("muse.relayIdleMinutes"), "15");
    await assert.rejects(app.museSignIn(me, undefined), /Muse signs in by itself with muse\.email and the OTP inbox/);
    await assert.rejects(app.setMuse({ ...me, role: "guest" }, "enabled", "off"), /Only the owner/);

    assert.match(await app.setMuse(me, "enabled", "off"), /Muse is off/);
    assert.equal(app.museOn, false);
    assert.ok(!(await app.images.models()).models.some((each) => each.id === MUSE_IMAGE_ID));
    assert.equal(app.config.muse.proxy, "socks5://100.64.0.10:1080", "its settings stay");
});
