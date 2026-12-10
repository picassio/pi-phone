// Stealth's pure parts (PP-619): the identity a browser presents (its own facts, the headless brand made its family's,
// the reduced user agent, Accept-Language as Chrome writes it), the flags (never automation's), a hand's input
// (mouse paths, clicks, scrolls, typing with real key codes and Telex composition for Vietnamese), and the machine's
// launch script with stealth.
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchScript } from "../src/server/browser/machine-engine.ts";
import { BrowserPage, closedRoots, type DomNode } from "../src/server/browser/page.ts";
import { HEADLESS_STEALTH_FLAGS, refuseAutomation, shellFlags, STEALTH_FLAGS, withStealth } from "../src/server/browser/stealth/flags.ts";
import { HUMAN, HUMAN_TYPE_MAX, holdMs, landing, mousePath, SWIPE_SLOP, scrollPlan, swipePlan, telex, typingPlan, typeText, usKey } from "../src/server/browser/stealth/human.ts";
import { acceptLanguageOf, type BrowserFacts, desktopIdentity, factsOf, familyOf, fullVersionOf, osToken, phoneIdentity } from "../src/server/browser/stealth/identity.ts";
import { preloadConfig, preloadSource, WEBGL_BY_PLATFORM } from "../src/server/browser/stealth/preload.ts";

/** A seeded random number generator (mulberry32): the same choices each run. */
function seeded(seed: number): () => number {
    let state = seed >>> 0;

    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;

        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** What a headless Chrome 157 on Linux showed a page (devbox-01, measured). */
const LINUX: BrowserFacts = {
    product: "HeadlessChrome/157.0.8103.78",
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/157.0.0.0 Safari/537.36",
    platform: "Linux x86_64",
    languages: ["en-US", "en"],
    brands: [
        { brand: "Not-A.Brand", version: "99" },
        { brand: "HeadlessChrome", version: "157" },
        { brand: "Chromium", version: "157" },
    ],
    fullVersionList: [
        { brand: "Not-A.Brand", version: "99.0.0.0" },
        { brand: "HeadlessChrome", version: "157.0.8103.78" },
        { brand: "Chromium", version: "157.0.8103.78" },
    ],
    platformName: "Linux",
    // Chrome on Linux says no system version (kernel 6.8.0; Chrome 157 and 158, headless and with a window, measured).
    platformVersion: "",
    architecture: "x86",
    bitness: "64",
    wow64: false,
    model: "",
    formFactors: ["Desktop"],
    webdriver: true,
    plugins: 5,
    chromeKeys: ["loadTimes", "csi", "app"],
    webgl: { vendor: "Google Inc. (Google)", renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)" },
    outer: { width: 1280, height: 900 },
    inner: { width: 1280, height: 900 },
    notification: "denied",
    notificationQuery: "denied",
};

test("the identity is the browser's own, with HeadlessChrome made its family's brand and the reduced user agent (PP-619)", () => {
    const identity = desktopIdentity(LINUX, "chrome");

    assert.equal(identity.userAgent, "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36");
    assert.equal(identity.platform, "Linux x86_64");
    assert.equal(identity.acceptLanguage, "en-US,en");
    assert.deepEqual(
        identity.userAgentMetadata.brands.map((each) => each.brand),
        ["Not-A.Brand", "Google Chrome", "Chromium"],
        "the GREASE brand and the order stay the browser's",
    );
    assert.deepEqual(identity.userAgentMetadata.fullVersionList[1], { brand: "Google Chrome", version: "157.0.8103.78" });
    assert.equal(identity.userAgentMetadata.fullVersion, "157.0.8103.78");
    assert.equal(identity.userAgentMetadata.platform, "Linux");
    assert.equal(identity.userAgentMetadata.platformVersion, "", "the computer's own (Chrome on Linux says none), not a fixed one");
    assert.equal(identity.userAgentMetadata.mobile, false);
    assert.deepEqual(identity.userAgentMetadata.formFactors, ["Desktop"]);

    // A brand list that has the family's brand already (a current headless Chrome's) keeps it once.
    const own = desktopIdentity({ ...LINUX, brands: [{ brand: "Not-A.Brand", version: "99" }, { brand: "Google Chrome", version: "157" }, { brand: "Chromium", version: "157" }] }, "chrome");

    assert.deepEqual(own.userAgentMetadata.brands.map((each) => each.brand), ["Not-A.Brand", "Google Chrome", "Chromium"]);

    const chromium = desktopIdentity(LINUX, "chromium");

    assert.deepEqual(chromium.userAgentMetadata.brands.map((each) => each.brand), ["Not-A.Brand", "Chromium"], "Chromium has no brand of its own");

    const edge = desktopIdentity({ ...LINUX, platformName: "Windows", platform: "Win32", platformVersion: "15.0.0" }, "edge");

    assert.equal(edge.userAgent, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0");
    assert.ok(edge.userAgentMetadata.brands.some((each) => each.brand === "Microsoft Edge"));
    assert.equal(edge.userAgentMetadata.platformVersion, "15.0.0");

    assert.equal(osToken("macOS"), "Macintosh; Intel Mac OS X 10_15_7");
    assert.throws(() => osToken("Plan 9"), /Plan 9/);
    assert.equal(familyOf("/usr/bin/google-chrome"), "chrome");
    assert.equal(familyOf("/snap/bin/chromium"), "chromium");
    assert.equal(familyOf("/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"), "edge");
    assert.equal(familyOf(undefined), "chrome");

    const phone = phoneIdentity(LINUX, "chrome");

    assert.equal(phone.userAgent, "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36");
    assert.equal(phone.userAgentMetadata.mobile, true);
});

test("a Chrome whose Client Hints give no full versions (started with its user agent, its facts not kept) says its version by its product, its full version list as Chrome writes it; facts kept that are not whole are none (PP-619, Build #580)", () => {
    // What the same Chrome 157 showed a page once started with --user-agent (measured): brands, no high-entropy values.
    const blank: BrowserFacts = {
        ...LINUX,
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36",
        fullVersionList: [],
        architecture: "",
        bitness: "",
        formFactors: [],
    };
    const identity = desktopIdentity(blank, "chrome");

    assert.equal(fullVersionOf(blank), "157.0.8103.78", "Browser.getVersion's product");
    assert.equal(identity.userAgent, desktopIdentity(LINUX, "chrome").userAgent);
    assert.equal(identity.userAgentMetadata.fullVersion, "157.0.8103.78");
    assert.deepEqual(identity.userAgentMetadata.fullVersionList, desktopIdentity(LINUX, "chrome").userAgentMetadata.fullVersionList, "as the browser wrote it with its hints");
    assert.equal(fullVersionOf({ ...blank, product: "" }), "157.0.0.0", "a reduced user agent's, its major right");
    assert.throws(() => fullVersionOf({ ...blank, product: "", userAgent: "Mozilla/5.0" }), /gave its version nowhere/);

    assert.deepEqual(factsOf(JSON.stringify(LINUX)), LINUX);
    assert.deepEqual(factsOf(JSON.stringify(blank)), blank);
    assert.equal(factsOf(JSON.stringify(LINUX).slice(0, 200)), undefined, "cut short");
    assert.equal(factsOf(""), undefined);
    assert.equal(factsOf("null"), undefined);
    assert.equal(factsOf(JSON.stringify({ ...LINUX, fullVersionList: "157" })), undefined, "of another shape");
    assert.equal(factsOf(JSON.stringify({ ...LINUX, languages: [] })), undefined, "no language to say");
    assert.equal(factsOf(JSON.stringify({ ...LINUX, platformName: "Plan 9" })), undefined, "no user agent for it");
    assert.equal(factsOf(JSON.stringify({ ...blank, product: "", userAgent: "Mozilla/5.0" })), undefined, "no version anywhere");
});

test("the languages are the browser's own, each base language after its regional ones, as Chrome takes them (PP-619)", () => {
    assert.equal(acceptLanguageOf(["en-US", "en"]), "en-US,en");
    assert.equal(acceptLanguageOf(["en-US"]), "en-US,en");
    assert.equal(acceptLanguageOf(["vi-VN", "en-US"]), "vi-VN,vi,en-US,en");
    assert.equal(acceptLanguageOf(["de"]), "de");
    assert.throws(() => acceptLanguageOf([]), /no language/);
});

test("stealth's flags never mark the browser as automated, and merge Blink's features into one flag (PP-619)", () => {
    const flags = withStealth(["--no-sandbox", "--disable-blink-features=Foo", "--host-resolver-rules=MAP pi.test 127.0.0.1:1"], true);

    assert.ok(flags.includes("--disable-blink-features=AutomationControlled,Foo"));
    assert.equal(flags.filter((flag) => flag.startsWith("--disable-blink-features")).length, 1);
    assert.ok(flags.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
    assert.ok(flags.includes("--window-size=1280,900"));
    assert.ok(flags.includes("--no-first-run") && flags.includes("--no-default-browser-check"));
    assert.ok(!flags.some((flag) => /enable-automation/.test(flag)));
    assert.deepEqual(withStealth(["--no-sandbox"], false), ["--no-sandbox"], "off: as given");
    assert.throws(() => withStealth(["--enable-automation"], true), /never starts Chrome with --enable-automation/);
    assert.throws(() => refuseAutomation(["--remote-debugging-pipe"]), /remote-debugging-pipe/);
    assert.equal(shellFlags(STEALTH_FLAGS), STEALTH_FLAGS.join(" "));
    assert.throws(() => shellFlags(["--x=$(rm -rf /)"]), /launch script/);
    assert.equal(shellFlags(HEADLESS_STEALTH_FLAGS), "--screen-info={1920x1080}");
    assert.throws(() => shellFlags(["--x={a,b}"]), /launch script/, "no brace expansion");
    assert.throws(() => shellFlags(["--x={$(id)}"]), /launch script/);
});

test("a page's screen with stealth: headless, a desktop's screen larger than the window; with a window, the computer's own (no screen override, which frames of other sites never see) (PP-628)", async () => {
    const metrics = async (facts: BrowserFacts) => {
        const sent: Record<string, unknown>[] = [];
        const fake = {
            closed: false,
            on: () => () => {},
            send: async (method: string, params: Record<string, unknown> = {}) => {
                if (method === "Emulation.setDeviceMetricsOverride") {
                    sent.push(params);
                }

                return method === "Page.getFrameTree" ? { frameTree: { frame: { id: "main" } } } : {};
            },
        };

        await new BrowserPage(fake as never).init({ width: 1280, height: 800, mobile: false }, { local: true, stealth: { facts, family: "chrome", wait: async () => {} } });

        return sent;
    };
    const window: BrowserFacts = { ...LINUX, product: "Chrome/157.0.8103.78", userAgent: LINUX.userAgent.replace("HeadlessChrome", "Chrome"), outer: { width: 1280, height: 987 }, inner: { width: 1280, height: 900 } };

    assert.deepEqual(await metrics(LINUX), [{ width: 1280, height: 800, deviceScaleFactor: 0, mobile: false, screenWidth: 1920, screenHeight: 1080 }]);
    assert.deepEqual(await metrics(window), [{ width: 1280, height: 800, deviceScaleFactor: 0, mobile: false }]);
});

test("the machine's launch script with stealth: its flags, no --disable-gpu, the user agent asked for, kept facts, restarted when they change (PP-619)", () => {
    const on = launchScript({ stealth: true });
    const off = launchScript({});
    const agent = launchScript({ stealth: true, agent: "Mozilla/5.0 (X11; Linux x86_64) it's Chrome" });

    assert.match(on, /^STEALTH=on2$/m, "a Chrome running from before the screen flag (PP-630) starts again");
    assert.match(on, /--disable-blink-features=AutomationControlled --force-webrtc-ip-handling-policy=disable_non_proxied_udp --window-size=1280,900/);
    // A headless one's screen, for every frame (PP-630), the headless shell's too.
    assert.match(on, /H="--headless=new [^"]*--enable-unsafe-swiftshader --screen-info=\{1920x1080\}";;/);
    assert.match(on, /\*chrome-headless-shell\*\) H="[^"]*--screen-info=\{1920x1080\}";;/);
    assert.ok(!off.includes("--screen-info"), "without stealth, as before");
    // A fresh Chrome starts without a user agent (its facts read first: the flag blanks Client Hints), then with one.
    assert.match(on, /AGENT_MODE=keep; AGENT=""/);
    assert.match(agent, /AGENT_MODE=set; AGENT='Mozilla\/5\.0 \(X11; Linux x86_64\) it'\\''s Chrome'/);
    assert.match(agent, /\$\{AGENT:\+"--user-agent=\$AGENT"\}/);
    assert.match(agent, /\[ "\$AGENT_MODE" = keep \] \|\| \[ "\$\(cat "\$P\/agent" 2>\/dev\/null\)" = "\$AGENT" \]/, "another user agent starts it again");
    assert.match(on, /echo "facts \$\(base64/, "the facts kept with it, for a server started again");
    assert.match(on, /rm -f .*"\$P\/facts\.json"/, "a fresh Chrome's facts are read again");
    assert.match(on, /echo "binary \$C"/, "the binary, for its family");
    assert.ok(!on.includes("--disable-gpu"), "WebGL is the GPU's, not software's");
    assert.match(on, /\[ "\$\(cat "\$P\/stealth" 2>\/dev\/null \|\| echo off\)" = "\$STEALTH" \]/, "a Chrome started otherwise starts again");
    assert.ok(!on.includes("enable-automation"));
    assert.match(off, /STEALTH=off/);
    assert.match(off, /--headless=new --disable-gpu/);
    assert.match(off, /AGENT_MODE=keep; AGENT=""/, "no user agent");
    assert.ok(!off.includes("AutomationControlled"));

    // A window has its own user agent: only the flags.
    const window = launchScript({ stealth: true, mode: "window" });

    assert.match(window, /AutomationControlled/);
    assert.ok(!window.includes("--screen-info"), "a window has a real screen");
});

test("the mouse goes along a curve in 14 to 60 steps of 7 to 22 ms, one to three moves each, and ends exactly on the point (PP-619)", () => {
    for (let seed = 1; seed <= 200; seed++) {
        const rng = seeded(seed);
        const from = { x: rng() * 1200, y: rng() * 800 };
        const to = { x: rng() * 1200, y: rng() * 800 };
        const path = mousePath(from, to, rng);

        assert.ok(path.length >= HUMAN.steps.min && path.length <= HUMAN.steps.max, `steps ${path.length}`);
        assert.ok(path.every((step) => step.pause >= 7 && step.pause <= 22));
        assert.ok(path.every((step) => step.points.length >= 1 && step.points.length <= 3));
        assert.deepEqual(path.at(-1)!.points.at(-1), { x: Math.round(to.x * 100) / 100, y: Math.round(to.y * 100) / 100 });
    }

    // A long way bows off the straight line, and starts and ends slowly (ease in and out).
    const path = mousePath({ x: 0, y: 0 }, { x: 600, y: 0 }, seeded(7));
    const points = path.flatMap((step) => step.points);

    assert.ok(Math.max(...points.map((point) => Math.abs(point.y))) > 20, "a curve, not a line");

    const xs = path.map((step) => step.points.at(-1)!.x);
    const first = xs[1]! - xs[0]!;
    const middle = xs[Math.floor(xs.length / 2)]! - xs[Math.floor(xs.length / 2) - 1]!;

    assert.ok(middle > first * 2, "faster in the middle");
    assert.ok(path.some((step) => step.points.length > 1), "some steps send more than one move (coalesced)");

    const rng = seeded(3);

    for (let each = 0; each < 500; each++) {
        const { fx, fy } = landing(rng);
        const hold = holdMs(rng);

        assert.ok(fx >= 0.3 && fx <= 0.7 && fy >= 0.3 && fy <= 0.7);
        assert.ok(hold >= 45 && hold <= 130);
    }
});

test("a scroll is uneven gestures at 700 to 1600 px/s that add up to it exactly, with pauses and now and then a rest (PP-619)", () => {
    let rests = 0;

    for (let seed = 1; seed <= 200; seed++) {
        const rng = seeded(seed);
        const total = Math.round((rng() - 0.3) * 3000);
        const plan = scrollPlan(total, rng);

        assert.equal(plan.reduce((sum, each) => sum + each.distance, 0), total);
        assert.ok(total === 0 || plan.length >= 2 || Math.abs(total) < 2, `gestures for ${total}: ${plan.length}`);
        assert.ok(plan.every((each) => Math.sign(each.distance) === Math.sign(total)));
        assert.ok(plan.every((each) => each.speed >= 700 && each.speed <= 1600));
        assert.ok(plan.every((each) => each.pause >= 80 && each.pause <= 260 + 900));
        rests += plan.filter((each) => each.pause > 260).length;
        assert.ok(new Set(plan.map((each) => each.distance)).size > 1 || Math.abs(total) < 50, `uneven: ${JSON.stringify(plan)}`);
    }

    assert.ok(rests > 0, "now and then a longer rest");
});

test("on the phone, a scroll is a finger's swipes against the page's way, each within the room it has, resting before it lifts (PP-620)", () => {
    for (let seed = 1; seed <= 200; seed++) {
        const rng = seeded(seed);
        const total = Math.round((rng() - 0.3) * 3000);
        const room = Math.round(120 + rng() * 800);
        const at = { x: 206, y: Math.round(room / 2) };
        const swipes = swipePlan(at, total, room, seeded(seed));
        // What each moves the page: its travel less the slop, the other way.
        const moved = swipes.reduce((sum, each) => sum - (each.moves.at(-1)!.point.y - each.from.y) - Math.sign(each.from.y - each.moves.at(-1)!.point.y) * SWIPE_SLOP, 0);

        assert.ok(Math.abs(moved - total) <= swipes.length, `${total} at room ${room}: ${moved}`);

        for (const swipe of swipes) {
            const ys = [swipe.from.y, ...swipe.moves.map((move) => move.point.y)];

            assert.ok(Math.min(...ys) >= at.y - room / 2 && Math.max(...ys) <= at.y + room / 2, `within the room: ${Math.min(...ys)}..${Math.max(...ys)} of ${room}`);
            assert.ok(Math.sign(swipe.from.y - swipe.moves.at(-1)!.point.y) === Math.sign(total), "down the page, the finger goes up");
            assert.ok(swipe.moves.every((move) => move.pause >= 12 && move.pause <= 20));
            assert.ok(swipe.moves.every((move) => Math.abs(move.point.x - swipe.from.x) <= 1.5));
            assert.equal(swipe.moves.at(-1)!.point.x, swipe.from.x);
            assert.ok(swipe.rest >= 60 && swipe.rest <= 120, "still a moment before it lifts: no fling");
        }
    }

    assert.deepEqual(swipePlan({ x: 1, y: 1 }, 0, 800, seeded(1)), []);
});

test("typing is key by key with each key's own key, code and key code, Shift for capitals and symbols, and a pause after words (PP-619)", () => {
    assert.deepEqual(usKey("a"), { key: "a", code: "KeyA", keyCode: 65, shift: false });
    assert.deepEqual(usKey("Q"), { key: "Q", code: "KeyQ", keyCode: 81, shift: true });
    assert.deepEqual(usKey("7"), { key: "7", code: "Digit7", keyCode: 55, shift: false });
    assert.deepEqual(usKey("@"), { key: "@", code: "Digit2", keyCode: 50, shift: true });
    assert.deepEqual(usKey("?"), { key: "?", code: "Slash", keyCode: 191, shift: true });
    assert.deepEqual(usKey("."), { key: ".", code: "Period", keyCode: 190, shift: false });
    assert.deepEqual(usKey(" "), { key: " ", code: "Space", keyCode: 32, shift: false });
    assert.equal(usKey("é"), undefined);

    const plan = typingPlan("Hi, me@x.io", seeded(11));

    assert.equal(plan.length, 11);
    assert.ok(plan.every((stroke) => stroke.kind === "key"));
    assert.deepEqual(
        plan.map((stroke) => (stroke.kind === "key" ? `${stroke.code}${stroke.shift ? "+S" : ""}` : "")),
        ["KeyH+S", "KeyI", "Comma", "Space", "KeyM", "KeyE", "Digit2+S", "KeyX", "Period", "KeyI", "KeyO"],
    );

    for (const stroke of plan) {
        const after = /[\s.,]/.test(stroke.kind === "key" ? stroke.text : "");

        assert.ok(after ? stroke.pause >= 45 + 60 && stroke.pause <= 165 + 220 : stroke.pause >= 45 && stroke.pause <= 165, `${JSON.stringify(stroke)}`);
    }

    // A long text: the first HUMAN_TYPE_MAX characters by key, the rest as one paste.
    const long = typingPlan("a".repeat(HUMAN_TYPE_MAX + 50), seeded(1));

    assert.equal(long.length, HUMAN_TYPE_MAX + 1);
    assert.deepEqual(long.at(-1), { kind: "insert", text: "a".repeat(50), pause: 0 });
    assert.deepEqual(typingPlan("line\nnext", seeded(2))[4], { kind: "insert", text: "\n", pause: typingPlan("line\nnext", seeded(2))[4]!.pause });
});

test("Vietnamese goes through an input method's composition, as Telex types it, a word at a time (PP-619)", async () => {
    assert.deepEqual(telex("ệ"), { keys: ["e", "e", "j"], states: ["e", "ê", "ệ"] });
    assert.deepEqual(telex("ư"), { keys: ["u", "w"], states: ["u", "ư"] });
    assert.deepEqual(telex("Ẵ"), { keys: ["A", "w", "x"], states: ["A", "Ă", "Ẵ"] });
    assert.deepEqual(telex("đ"), { keys: ["d", "d"], states: ["d", "đ"] });
    assert.deepEqual(telex("ó"), { keys: ["o", "s"], states: ["o", "ó"] });
    assert.equal(telex("ñ"), undefined, "not Vietnamese");
    assert.equal(telex("ü"), undefined);

    const plan = typingPlan("Tiếng Việt!", seeded(5));
    const word = plan[0]!;

    assert.equal(word.kind, "compose");
    assert.ok(word.kind === "compose");
    assert.equal(word.text, "Tiếng");
    assert.deepEqual(
        word.steps.map((step) => step.state),
        ["T", "Ti", "Tie", "Tiê", "Tiế", "Tiến", "Tiếng"],
    );
    assert.deepEqual(
        word.steps.map((step) => step.key.code),
        ["KeyT", "KeyI", "KeyE", "KeyE", "KeyS", "KeyN", "KeyG"],
    );
    assert.equal(plan[1]!.kind, "key", "the space is a key");
    assert.ok(plan[2]!.kind === "compose" && plan[2]!.text === "Việt");
    assert.ok(plan[3]!.kind === "key" && plan[3]!.text === "!");

    // What DevTools gets for it: Process (229) down, the composition so far, the key up; the word committed at its end.
    const sent: { method: string; params: Record<string, unknown> }[] = [];

    await typeText({ send: async (method, params = {}) => void sent.push({ method, params }) }, "Đi", seeded(9), async () => {});

    assert.deepEqual(
        sent.map((each) => `${each.method.replace("Input.", "")} ${String(each.params.type ?? each.params.text ?? "")} ${String(each.params.key ?? "")}${each.params.windowsVirtualKeyCode === undefined ? "" : `/${String(each.params.windowsVirtualKeyCode)}`}`.trim()),
        [
            "dispatchKeyEvent rawKeyDown Process/229",
            "imeSetComposition D",
            "dispatchKeyEvent keyUp D/68",
            "dispatchKeyEvent rawKeyDown Process/229",
            "imeSetComposition Đ",
            "dispatchKeyEvent keyUp d/68",
            "dispatchKeyEvent rawKeyDown Process/229",
            "imeSetComposition Đi",
            "dispatchKeyEvent keyUp i/73",
            "insertText Đi",
        ],
    );
});

test("the preload is on only where the browser needs it, and its GPU is the platform's (PP-619)", () => {
    const config = preloadConfig(LINUX, "xchannel", "xsecret");

    assert.equal(config.webdriver, true);
    assert.deepEqual(config.webgl, WEBGL_BY_PLATFORM.Linux);
    assert.deepEqual(config.outer, { height: 87 });

    const person = preloadConfig({ ...LINUX, webdriver: false, webgl: { vendor: "Google Inc. (NVIDIA)", renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060)" }, outer: { width: 1280, height: 987 } }, null, "s");

    assert.deepEqual(person, { webdriver: false, webgl: null, outer: null, channel: null, secret: "s", chrome: false, webrtc: false }, "a real GPU and window stay as they are");
    assert.throws(() => preloadConfig({ ...LINUX, platformName: "Plan 9" }, null, "s"), /Plan 9/);

    const source = preloadSource(config);

    assert.ok(!/__pi|pi-phone|piphone|sourceURL|Runtime\.evaluate|pptr:|debugger:/i.test(source), "nothing of pi-phone in the page's world");
    assert.ok(!/chrome\.runtime|runtime\s*:/.test(source), "no chrome.runtime");
});

test("a document's closed shadow roots, as DevTools describes it: by host and root, nested ones too, outermost first; open ones walked, a frame's document left to its own read (PP-638)", () => {
    const document: DomNode = {
        backendNodeId: 1,
        children: [
            {
                backendNodeId: 2,
                shadowRoots: [{ backendNodeId: 3, shadowRootType: "open", children: [{ backendNodeId: 4, shadowRoots: [{ backendNodeId: 5, shadowRootType: "closed" }] }] }],
            },
            {
                backendNodeId: 6,
                shadowRoots: [{ backendNodeId: 7, shadowRootType: "closed", children: [{ backendNodeId: 8, shadowRoots: [{ backendNodeId: 9, shadowRootType: "closed" }] }] }],
            },
            { backendNodeId: 10, contentDocument: { backendNodeId: 11, children: [{ backendNodeId: 12, shadowRoots: [{ backendNodeId: 13, shadowRootType: "closed" }] }] } },
        ],
    };

    assert.deepEqual(closedRoots(document), [
        { host: 6, root: 7 },
        { host: 4, root: 5 },
        { host: 8, root: 9 },
    ]);
    assert.deepEqual(closedRoots({ backendNodeId: 1, children: [{ backendNodeId: 2, shadowRoots: [{ backendNodeId: 3, shadowRootType: "user-agent" }] }] }), []);

    const many: DomNode = { backendNodeId: 0, children: Array.from({ length: 60 }, (_, at) => ({ backendNodeId: 2 * at + 1, shadowRoots: [{ backendNodeId: 2 * at + 2, shadowRootType: "closed" }] })) };

    assert.equal(closedRoots(many).length, 40, "40 at most");
});
