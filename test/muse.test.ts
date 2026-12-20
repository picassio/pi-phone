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
// Scripts PP-672 and PP-673 added, read by name: the tests load (and fail one by one) on the code before them too.
import * as scripts from "../src/server/muse/page.ts";

const { ATTACH_BUTTON, VIEWER_STATE, PROBE } = scripts as Partial<typeof scripts>;
import { type HeardBlob, MuseError, museMessage, MuseSite, type MuseTab, NEW_THREAD } from "../src/server/muse/site.ts";
import { WebAuthProfiles } from "../src/server/webauth/profiles.ts";
import type { BrowserEngine } from "../src/server/browser/pi-browser.ts";
import type { Cdp } from "../src/server/browser/cdp.ts";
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
    navigations: string[] = [];
    /**
     * The next new chat's page is slow, as Muse's was for the first request of a batch (PP-671): no composer for
     * `loadMs`; then for `deafMs` its Enter sends nothing (the page does not listen yet), and when it gets ready it
     * empties its composer.
     */
    cold: { loadMs: number; deafMs: number } | undefined;
    #loadingUntil = 0;
    #deafUntil = 0;
    #ready = true;
    /**
     * The file opened comes over Muse's socket for `ms` before its blob is made (PP-672: a 30 s video, 89 MB, ~40 s);
     * with `progress`, its bytes reach the page all along.
     */
    slowFile: { ms: number; progress: boolean } | undefined;
    #due: { at: number; from: number; size: number; progress: boolean; blobs: HeardBlob[] } | undefined;
    /**
     * The tab's renderer, played (PP-677). The blobs its page made for files opened stay held, with what they weigh
     * (`weighs`, else their size), until revoked or the tab goes: as live, where loading a new chat for each request
     * did not bring it back, only killing Chrome did. Past `heavyBytes` held, or once `slowAfter` files were opened in
     * the tab (its next load on: Muse's page, or a person's by-hand use, keeping it busy), it is busy: every script and
     * load takes 31 s and fails as DevTools' did ("Runtime.evaluate took longer than 30 seconds"). `chromeSlow`: the
     * whole Chrome is, a fresh tab too, until it starts again.
     */
    renderer = { held: new Map<string, number>(), opened: 0, busy: false };
    weighs: number | undefined;
    heavyBytes = Number.POSITIVE_INFINITY;
    slowAfter = Number.POSITIVE_INFINITY;
    chromeSlow = false;
    /** The tab renewed (`tab`) or its Chrome started again (`chrome`), in order. */
    renewals: string[] = [];

    get heavy(): boolean {
        return this.chromeSlow || this.renderer.busy || [...this.renderer.held.values()].reduce((sum, each) => sum + each, 0) > this.heavyBytes;
    }

    /** A fresh tab (or Chrome): its renderer new, the profile's sign-in kept (`step` stays). */
    renew(how: "tab" | "chrome"): void {
        this.renewals.push(how);
        this.renderer = { held: new Map(), opened: 0, busy: false };
        this.chromeSlow &&= how !== "chrome";
        this.url = "about:blank";
        this.messages = [];
        this.composer = "";
        this.sentAt = undefined;
    }

    async navigate(url: string): Promise<void> {
        if (this.renderer.opened >= this.slowAfter) {
            this.renderer.busy = true;
        }

        if (this.heavy) {
            this.now += 31_000;
            throw new Error("Page.navigate took longer than 30 seconds.");
        }

        this.url = url;
        this.navigations.push(url);
        // A new document: nothing typed.
        this.composer = "";

        if (url === NEW_THREAD) {
            this.messages = [];
            this.sentAt = undefined;

            if (this.cold !== undefined) {
                this.#loadingUntil = this.now + this.cold.loadMs;
                this.#deafUntil = this.#loadingUntil + this.cold.deafMs;
                this.#ready = false;
                this.cold = undefined;
            }
        }
    }

    /** The slow page gets ready: what was typed before goes. */
    #tick(): void {
        if (!this.#ready && this.now >= this.#deafUntil) {
            this.#ready = true;
            this.composer = "";
        }
    }

    get #loading(): boolean {
        return this.now < this.#loadingUntil;
    }

    #flush(): void {
        if (this.#due !== undefined && this.now >= this.#due.at) {
            this.#heard.push(...this.#due.blobs);
            this.#due = undefined;
        }
    }

    async evaluate<T>(expression: string): Promise<T> {
        if (this.heavy) {
            this.now += 31_000;
            throw new Error("Runtime.evaluate took longer than 30 seconds.");
        }

        return this.#answer(expression) as T;
    }

    #answer(expression: string): unknown {
        this.#tick();

        if (expression === SNAPSHOT) {
            if (this.sentAt !== undefined) {
                this.script(this, this.now - this.sentAt);
            }

            return structuredClone({ url: this.url, step: this.#loading ? "loading" : this.step, busy: this.busy, messages: this.#loading ? [] : this.messages, alert: "" });
        }

        if (expression === FOCUS_COMPOSER) {
            this.focused = "composer";
            return this.step === "chat" && !this.#loading;
        }

        if (expression === COMPOSER_VALUE) {
            return this.composer.trim();
        }

        if (VIEWER_STATE !== undefined && expression === VIEWER_STATE) {
            return "[]";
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

        if (PROBE !== undefined && expression === PROBE) {
            return "complete";
        }

        // The blobs read let go of (PP-677): the renderer holds them no more.
        const revoked = /const urls = new Set\((\[.*?\])\);[\s\S]*URL\.revokeObjectURL/.exec(expression);

        if (revoked !== null) {
            const urls = JSON.parse(revoked[1]!) as string[];

            for (const url of urls) {
                this.renderer.held.delete(url);
            }

            return urls.length;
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

        if (ATTACH_BUTTON !== undefined && expression === ATTACH_BUTTON) {
            return this.step === "chat" ? { x: 612, y: 700 } : null;
        }

        // Files a script puts in the composer's file box: Muse takes none ("took 0 of 1", live 2026-12-20, PP-673).
        if (expression.includes("new DataTransfer()")) {
            return 0;
        }

        const opened = /data-message-id"\) === "([^"]+)"\);[\s\S]*querySelectorAll\('\[data-testid\^="hatch-chat-attachment-presentation-"\]'\)\[(\d+)\]/.exec(expression);

        if (opened !== null) {
            const url = this.files.get(opened[1]!)?.[Number(opened[2])];

            if (url === undefined) {
                return "";
            }

            this.renderer.held.set(url, this.weighs ?? this.blobs.get(url)!.data.length);
            this.renderer.opened++;

            // The viewer loads the preview again, then the full file (after `slowFile.ms`, when set).
            if (this.#listening) {
                const size = this.blobs.get(url)!.data.length;
                const blobs = [{ url: "blob:https://muse.ai/preview", mimeType: "image/webp", size: Math.min(42_000, size) }, { url, mimeType: this.blobs.get(url)!.type, size }];

                if (this.slowFile === undefined) {
                    this.#heard.push(...blobs);
                } else {
                    this.#heard.push(blobs[0]!);
                    this.#due = { at: this.now + this.slowFile.ms, from: this.now, size, progress: this.slowFile.progress, blobs: [blobs[1]!] };
                }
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
        this.#tick();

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
        this.#tick();

        // Not listening yet: Enter sends nothing.
        if (key !== "Enter" || this.now < this.#deafUntil) {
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

    /** The files the composer took, by name, as its chips show them. */
    chosen: string[] = [];

    /** Only a real click on "Attach file" opens the file chooser; the files given to it show as chips. */
    async chooseFiles(at: { x: number; y: number } | null, files: readonly { name: string; data: Uint8Array }[]): Promise<number> {
        if (at?.x !== 612 || at.y !== 700) {
            return -1;
        }

        this.chosen.push(...files.map((each) => `${each.name} (${each.data.length} bytes)`));
        this.attached = this.chosen.length;

        return files.length;
    }

    clicks: string[] = [];

    async click(x: number, y: number): Promise<void> {
        this.clicks.push(`${x},${y}`);

        // Only a real click on the remembered account's Log in sends the code.
        if (this.step === "account" && x === 385 && y === 247) {
            this.step = "code";
        }
    }

    async hearBlobs(): Promise<{ heard(): HeardBlob[]; received(): number; stop(): void }> {
        this.#heard = [];
        this.#due = undefined;
        this.#listening = true;

        return {
            heard: () => {
                this.#flush();
                return [...this.#heard];
            },
            // The file's bytes as they come, when the socket shows them.
            received: () => (this.#due?.progress === true ? Math.floor(this.#due.size * Math.min(1, (this.now - this.#due.from) / (this.#due.at - this.#due.from))) : 0),
            stop: () => (this.#listening = false),
        };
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

const site = (fake: FakeMuse, times?: ConstructorParameters<typeof MuseSite>[0]["times"], more: Partial<ConstructorParameters<typeof MuseSite>[0]> = {}) =>
    new MuseSite({
        tab: async () => fake,
        now: () => fake.now,
        sleep: async (ms) => {
            fake.now += ms;
        },
        ...(times === undefined ? {} : { times }),
        ...more,
    });

/** A site whose tab can be renewed (PP-677): the fake's renderer starts anew, its sign-in kept. */
const renewing = (fake: FakeMuse) =>
    site(fake, undefined, {
        renew: async (how) => {
            fake.renew(how);
            return fake;
        },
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
const museOf = (fake: FakeMuse, of: MuseSite = site(fake)) =>
    new Muse({
        engine: () => assert.fail("no Chrome in these tests"),
        machineName: () => "devbox",
        email: () => undefined,
        otpUrl: async () => undefined,
        show: () => assert.fail("no panel"),
        placesChanged: () => {},
        log: () => {},
        site: of,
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

/** A video's bytes, `size` long, each its own. */
const videoBytes = (size: number) => new Uint8Array(size).map((_, index) => (index * 7) % 251);

test("PP-671: three requests at once, the first meeting Muse's slow page (no composer for 35 s; or Enter not taken for 25 s): all three made, each sent once", async () => {
    const fake = new FakeMuse();
    const bytes = videoBytes(3000);

    fake.makes("video", bytes, "video/mp4", { ms: 60_000 });

    const muse = museOf(fake);
    const batch = (names: string[]) => Promise.allSettled(names.map((prompt) => muse.video({ prompt, duration: 6 })));
    const firstLines = () => fake.sent.map((each) => each.split("\n")[0]!.replace(/^Create an AI video \([^)]*\): /, ""));

    // Batch one (live 11:37): the first's page shows no composer for longer than the 30 s it was given.
    fake.cold = { loadMs: 35_000, deafMs: 0 };

    const one = await batch(["octopus", "hanoi", "earbuds"]);
    const sentOne = firstLines();

    // Batch two (live 11:41): the composer shows, but Enter sends nothing for 25 s and the page empties it when ready.
    fake.sent.length = 0;
    fake.cold = { loadMs: 0, deafMs: 25_000 };

    const two = await batch(["street", "diver", "market"]);
    const ended = (results: PromiseSettledResult<unknown>[]) => results.map((each) => (each.status === "fulfilled" ? "made" : String(each.reason)));

    assert.deepEqual({ one: ended(one), two: ended(two) }, { one: ["made", "made", "made"], two: ["made", "made", "made"] });
    assert.deepEqual(sentOne, ["octopus", "hanoi", "earbuds"], "each sent once, in order");
    assert.deepEqual(firstLines(), ["street", "diver", "market"], "each sent once: Enter again only while the words were not taken");
    assert.ok(two.every((each) => each.status === "fulfilled" && Buffer.from(each.value.data).equals(Buffer.from(bytes))));
});

test("PP-671: a request that comes while gcloud is stopping the idle relay waits for the stop, then starts it again, never through the proxy about to go", async () => {
    const lines: string[] = [];
    let running = true;
    let stopped!: () => void;
    const gcloudStops = new Promise<void>((resolve) => (stopped = resolve));
    const spec = { machine: "devbox", gcloud: "gcloud", project: "p", zone: "z", instance: "relay", idleMinutes: 15 };
    const relay = new Relay({
        spec: () => spec,
        run: async (_machine, script) => {
            lines.push(script.split(" ").slice(1, 4).join(" "));

            if (script.includes(" describe ")) {
                return { code: 0, out: running ? "RUNNING\n" : "TERMINATED\n" };
            }

            if (script.includes(" stop ")) {
                // The VM shuts down while gcloud waits for it: its proxy answers until the end.
                await gcloudStops;
                running = false;
            } else {
                running = true;
            }

            return { code: 0, out: "Updated.\n" };
        },
        proxyUp: async () => running,
        log: () => {},
        sleep: async () => {},
    });
    // Its idle time is up: the stop begins.
    const stopping = relay.stop("idle");
    const steps: string[] = [];
    // Muse's page loads through the proxy for a while: the VM must still be up when it is done.
    const made = relay.use(
        async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));

            if (!running) {
                throw new Error("Muse's page did not load within 30 s.");
            }

            return "made";
        },
        (step) => steps.push(step),
    );

    await new Promise((resolve) => setImmediate(resolve));
    stopped();
    assert.equal(await made, "made");
    assert.match(await stopping, /is stopped/);
    assert.deepEqual(lines, ["compute instances stop", "compute instances describe", "compute instances start"], "stopped, then started again for the request");
    assert.deepEqual(steps, ["the relay is stopping: waiting to start it again", "starting the relay relay", "waiting for the relay's proxy"]);
    assert.notEqual(relay.stopsAt, undefined, "started by pi-phone again: it stops when idle again");
    relay.close();
});

test("PP-672: a big video's blob made slowly in the page is waited for by the length asked, and past it while its bytes keep coming", async () => {
    const bytes = videoBytes(6_000_000);
    const thirty = new FakeMuse();

    thirty.makes("video", bytes, "video/mp4", { ms: 120_000 });
    // A 30 s video (89 MB live): its blob 45 s after the viewer opened, and nothing the socket shows meanwhile.
    thirty.slowFile = { ms: 45_000, progress: false };

    const made = await site(thirty).make({ kind: "video", message: museMessage({ kind: "video", prompt: "motorbikes", duration: 30 }), seconds: 30 });

    assert.equal(made.mimeType, "video/mp4");
    assert.ok(Buffer.from(made.data).equals(Buffer.from(bytes)), "the whole file, in parts");

    // A 5 s video waits 45 s; its blob comes at 70 s, but the file's bytes reach the page all along: waited for.
    const coming = new FakeMuse();

    coming.makes("video", bytes, "video/mp4");
    coming.slowFile = { ms: 70_000, progress: true };
    assert.equal((await site(coming).make({ kind: "video", message: "x", seconds: 5 })).data.length, bytes.length);

    // The same, with nothing coming: it stalls, and says how long it waited.
    const stalled = new FakeMuse();

    stalled.makes("video", bytes, "video/mp4");
    stalled.slowFile = { ms: 70_000, progress: false };
    await assert.rejects(
        site(stalled).make({ kind: "video", message: "x", seconds: 5 }),
        (error: unknown) => error instanceof MuseError && error.kind === "timeout" && /did not load in the page within 4\d s of opening it/.test(error.message) && error.thread === "https://muse.ai/thread/t-1",
    );
});

test("PP-672: a video Muse made that did not load keeps its chat: the same request again reads it there, nothing sent, no second video", async () => {
    const fake = new FakeMuse();
    const bytes = videoBytes(5_000_000);

    fake.makes("video", bytes, "video/mp4", { ms: 90_000 });
    fake.slowFile = { ms: Number.POSITIVE_INFINITY, progress: false };

    const muse = museOf(fake);
    const asked = { prompt: "a Hanoi street on motorbikes", duration: 30, aspect: "16:9" };

    await assert.rejects(
        muse.video(asked),
        (error: unknown) =>
            error instanceof MuseError &&
            error.kind === "timeout" &&
            error.thread === "https://muse.ai/thread/t-1" &&
            /ask again the same way \(the same words and settings\) to read its video there, with nothing new made/.test(error.message),
    );
    assert.equal(fake.sent.length, 1);

    // Another request is made anew, in a chat of its own.
    fake.slowFile = undefined;
    await muse.video({ prompt: "something else", duration: 5 });
    assert.equal(fake.sent.length, 2);

    // The same request again: its chat opened, its video read, nothing sent.
    const original = fake.navigate.bind(fake);

    fake.navigate = async (url) => {
        // The kept chat, as Muse shows it again: the request's video in it.
        if (url === "https://muse.ai/thread/t-1") {
            fake.url = url;
            fake.navigations.push(url);
            fake.messages = [
                { id: "user-1", role: "user", text: "a Hanoi street", busy: false, media: [] },
                { id: "reply-1", role: "assistant", text: "Creating it now.", busy: false, media: [] },
                { id: "file-1", role: "assistant", text: "", busy: false, media: [{ kind: "video", label: "Open it", index: 0 }] },
            ];
            fake.sentAt = undefined;
            return;
        }

        return original(url);
    };

    const again = await muse.video(asked);

    assert.equal(fake.sent.length, 2, "nothing sent again");
    // The last page it worked in (leaving it for a blank page after, PP-677).
    assert.equal(fake.navigations.filter((url) => url !== "about:blank").at(-1), "https://muse.ai/thread/t-1");
    assert.equal(again.thread, "https://muse.ai/thread/t-1");
    assert.ok(Buffer.from(again.data).equals(Buffer.from(bytes)), "the video made the first time");

    // Read: a third time makes a new one.
    await muse.video(asked);
    assert.equal(fake.sent.length, 3);
});

test("PP-673: image_generate's images and video_generate's first frame reach Muse as a person attaches them: a real click on Attach file, the files given to its chooser, a chip each", async () => {
    const fake = new FakeMuse();
    const muse = museOf(fake);
    const option = { on: () => true, muse: () => muse };
    const images = new ImageGen({ codexAuth: async () => undefined, openRouterKey: async () => undefined, custom: () => [], customKey: async () => undefined, setting: () => null, codexMade: () => {}, muse: option });
    // As live: a 2.5 MB PNG character sheet, and a 197 KB JPG.
    const png = new Uint8Array(2_500_000).fill(0x50);
    const jpg = new Uint8Array(197_000).fill(0xd8);

    fake.makes("image", new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png", { words: "Here she is, riding." });

    const made = await images.generate(await images.resolve(MUSE_IMAGE_ID), { prompt: "the same girl riding a bike", inputs: [{ mimeType: "image/png", data: png }], count: 1 });

    assert.equal(made.text, "Here she is, riding.");
    assert.deepEqual(fake.chosen, ["image-1.png (2500000 bytes)"]);
    assert.match(fake.sent[0]!, /^Edit the attached image: the same girl riding a bike/);

    await images.generate(await images.resolve(MUSE_IMAGE_ID), { prompt: "again", inputs: [{ mimeType: "image/jpeg", data: jpg }], count: 1 });
    assert.deepEqual(fake.chosen.at(-1), "image-1.jpg (197000 bytes)");

    const videos = new Videos({ openRouterKey: async () => undefined, askSetting: () => null, muse: option });

    fake.makes("video", videoBytes(4000), "video/mp4");

    const video = await videos.make(await videos.resolveMake(MUSE_VIDEO_ID), { prompt: "she rides off", duration: 5, firstFrame: { mimeType: "image/png", data: png } });

    assert.equal(video.data.length, 4000);
    assert.deepEqual(fake.chosen.at(-1), "first-frame.png (2500000 bytes)");
    assert.match(fake.sent.at(-1)!, /Start it from the attached image as its first frame\./);
    assert.equal(fake.sent.length, 3);
});

const MB = 1024 * 1024;
const endings = (results: PromiseSettledResult<unknown>[]) => results.map((each) => (each.status === "fulfilled" ? "made" : String(each.reason)));

test("PP-677: a dozen videos whose 60 MB blobs the tab's renderer keeps: each read lets them go and leaves the page, a fresh tab after six; all made, signed in still", async () => {
    const fake = new FakeMuse();

    fake.makes("video", videoBytes(3000), "video/mp4");
    // As live: a dozen videos, two of them 50-90 MB; here each weighs 60 MB, and past 150 MB held the renderer is busy.
    fake.weighs = 60 * MB;
    fake.heavyBytes = 150 * MB;

    const muse = museOf(fake, renewing(fake));
    const results: PromiseSettledResult<unknown>[] = [];
    const left: string[] = [];

    for (let each = 1; each <= 12; each++) {
        results.push(...(await Promise.allSettled([muse.video({ prompt: `video ${each}`, duration: 5 })])));
        left.push(fake.url);
    }

    assert.deepEqual(endings(results), Array<string>(12).fill("made"), "every request made: none times out");
    assert.equal(fake.renderer.held.size, 0, "no blob held after its read");
    assert.deepEqual(left, Array<string>(12).fill("about:blank"), "the page left after each");
    assert.equal(fake.sent.length, 12, "each sent once");
    assert.deepEqual(fake.renewals, ["tab"], "a fresh tab after six requests");
    assert.equal(fake.step, "chat");
    assert.equal(fake.typedCode, "", "never signed in again");
});

test("PP-677: a renderer slow by itself (its probe over 10 s) gets a fresh tab, and a Chrome slow in every tab starts again; one request in the page at a time, signed in still", async () => {
    const fake = new FakeMuse();

    fake.makes("video", videoBytes(3000), "video/mp4");
    // Busy for good once two files were opened in a tab (live: Muse's page and a by-hand session in it, 70 min).
    fake.slowAfter = 2;

    const of = renewing(fake);
    const make = of.make.bind(of);
    let inPage = 0;
    let most = 0;

    of.make = async (request) => {
        inPage++;
        most = Math.max(most, inPage);

        try {
            return await make(request);
        } finally {
            inPage--;
        }
    };

    const renew = fake.renew.bind(fake);
    const renewedWith: number[] = [];

    fake.renew = (how) => {
        renewedWith.push(inPage);
        renew(how);
    };

    const muse = museOf(fake, of);
    const five = await Promise.allSettled([1, 2, 3, 4, 5].map((each) => muse.video({ prompt: `clip ${each}`, duration: 5 })));

    assert.deepEqual(endings(five), Array<string>(5).fill("made"), "every request made: none times out");
    assert.deepEqual(
        fake.sent.map((each) => each.split("\n")[0]!.replace(/^Create an AI video \([^)]*\): /, "")),
        ["clip 1", "clip 2", "clip 3", "clip 4", "clip 5"],
        "each sent once, in order",
    );
    assert.equal(most, 1, "one request in the page at a time");
    assert.deepEqual(fake.renewals, ["tab", "tab"], "a fresh tab when its probe was slow");
    assert.deepEqual(renewedWith, [1, 1], "renewed in a request's own turn");

    // The whole Chrome slow: a fresh tab is too, so its Chrome starts again.
    fake.chromeSlow = true;
    assert.equal((await muse.video({ prompt: "after", duration: 5 })).data.length, 3000);
    assert.deepEqual(fake.renewals.slice(2), ["tab", "chrome"]);
    assert.equal(fake.step, "chat");
    assert.equal(fake.typedCode, "", "never signed in again");
});

test("PP-677: a fresh work tab is a new tab of the same Chrome, the old work tab closed (never a sign-in's); or its Chrome stopped and started again with its profile", async () => {
    const log: string[] = [];
    let chromes = 0;
    const engine = (): BrowserEngine => {
        const chrome = ++chromes;
        let made = 1;
        let tabs = [`c${chrome}-t1`];

        return {
            tabs: async () => [...tabs],
            newTab: async () => {
                const id = `c${chrome}-t${++made}`;

                tabs.push(id);
                log.push(`new ${id}`);

                return id;
            },
            closeTab: async (id: string) => {
                tabs = tabs.filter((each) => each !== id);
                log.push(`close ${id}`);
            },
            connect: async (id: string) => {
                log.push(`connect ${id}`);

                const cdp = { closed: false, close: () => (cdp.closed = true) };

                return cdp as unknown as Cdp;
            },
            close: async () => {
                tabs = [];
                log.push(`stop chrome ${chrome}`);
            },
            stage: async (name: string) => name,
        } as unknown as BrowserEngine;
    };
    const profiles = new WebAuthProfiles(engine);

    // A sign-in uses the tab Chrome started with: the work tab is a new one.
    profiles.signInTab("muse", "c1-t1", true);

    const first = await profiles.workTab("muse");
    const fresh = await profiles.renewWorkTab("muse", "tab");

    assert.notEqual(fresh, first);
    assert.equal(first.closed, true, "the old work tab let go");
    assert.equal(await profiles.workTab("muse"), fresh, "kept for the next request");
    profiles.signInTab("muse", "c1-t1", false);

    const again = await profiles.renewWorkTab("muse", "chrome");

    assert.equal(await profiles.workTab("muse"), again);
    assert.deepEqual(log, ["new c1-t2", "connect c1-t2", "new c1-t3", "close c1-t2", "connect c1-t3", "stop chrome 1", "connect c2-t1"]);
    assert.equal(chromes, 2, "Chrome started again, in the same profile folder (the engine's)");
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
