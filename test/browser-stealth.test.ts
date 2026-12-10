// Stealth in a real headless Chrome (PP-619): what a page sees of Pi's browser with the setting on, against the same
// Chrome without it. navigator.webdriver, chrome.runtime, the user agent and Client Hints (the page's and a worker's),
// toString of every function the preload put in place (also from another frame's realm), an error's stack through
// one, WebGL's GPU, the window, WebRTC's addresses; nothing of pi-phone in the page's world while Pi reads, types and
// clicks (no global, no hooked function called); input as a hand gives it; no input to a hidden tab.
import { cleanUp } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { BrowserPage } from "../src/server/browser/page.ts";
import { ChromeEngine, PiBrowser } from "../src/server/browser/pi-browser.ts";
import { NO_CARD } from "./no-card.ts";

after(() => cleanUp());

const chrome = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].find((name) => {
    try {
        execFileSync("which", [name], { stdio: "ignore" });

        return true;
    } catch {
        return false;
    }
});
const real = { skip: chrome === undefined ? "no Chrome on this machine (CI runs it)" : false } as const;

/** A worker's GPU (WebGL in an OffscreenCanvas) and how its getParameter reads: in single quotes only. */
const WORKER_GPU = `(() => { try { const gl = new OffscreenCanvas(1, 1).getContext('webgl'); const i = gl.getExtension('WEBGL_debug_renderer_info'); return [gl.getParameter(i.UNMASKED_RENDERER_WEBGL), Function.prototype.toString.call(gl.getParameter)]; } catch (e) { return String(e); } })()`;

/**
 * What the page's own world sees, sent to the test's server when done (`answerOf`), under the name after the address's
 * #; and how far it got, every 200 ms, with each step's time from its start (`t`). Not read with Pi's browser while it
 * runs: browser_eval turns the page's scripts off while it reads, and a timer or an event that comes then is dropped
 * (Build #581: polled every 100 ms, the probe lost its ICE-complete event and its 3 s timeout both, and never answered).
 */
const PROBE = `(async () => {
  const name = location.hash.slice(1);
  const send = (what) => fetch('/' + what + '?' + name, { method: 'POST', body: JSON.stringify(r) }).catch(() => {});
  const r = { t: {} }; const t0 = performance.now(); const mark = (step) => { r.t[step] = Math.round(performance.now() - t0); };
  const progress = setInterval(() => send('progress'), 200);
  try {
  r.webdriver = navigator.webdriver; r.hasWebdriver = 'webdriver' in navigator;
  r.chrome = typeof window.chrome === 'object' && window.chrome ? Object.keys(window.chrome) : null;
  r.runtime = typeof (window.chrome && window.chrome.runtime);
  r.ua = navigator.userAgent; r.platform = navigator.platform; r.languages = [...navigator.languages];
  const uad = navigator.userAgentData;
  r.brands = uad ? uad.brands.map(b => b.brand) : null;
  const high = uad ? await uad.getHighEntropyValues(['platformVersion', 'fullVersionList']) : null;
  r.platformVersion = high && high.platformVersion; r.fullBrands = high && high.fullVersionList.map(b => b.brand);
  const ts = Function.prototype.toString;
  const getter = Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver').get;
  const gp = WebGLRenderingContext.prototype.getParameter;
  const oh = Object.getOwnPropertyDescriptor(window, 'outerHeight').get;
  r.natives = [ts.call(getter), ts.call(gp), ts.call(oh), ts.call(ts), String(ts), ts.toString(), getter.name, gp.name, gp.length, ts.name, ts.length,
    'prototype' in gp, 'prototype' in ts, Object.getOwnPropertyNames(gp).sort().join(), Object.getOwnPropertyNames(ts).sort().join(), Object.getOwnPropertySymbols(ts).length];
  try { new gp(); r.construct = 'constructed'; } catch (e) { r.construct = e.constructor.name + ': ' + e.message; }
  try { ts.call({}); } catch (e) { r.stack = e.stack; }
  try { getter.call({}); } catch (e) { r.getterStack = e.stack; }
  const f = document.createElement('iframe'); document.body.appendChild(f);
  const fts = f.contentWindow.Function.prototype.toString;
  const fgl = f.contentWindow.document.createElement('canvas').getContext('webgl'); const finfo = fgl && fgl.getExtension('WEBGL_debug_renderer_info');
  r.iframe = [fts.call(getter), fts.call(gp), f.contentWindow.navigator.webdriver, fts.call(fts), fts.call(f.contentWindow.Object.getOwnPropertyDescriptor(f.contentWindow.Navigator.prototype, 'webdriver').get), fts.call(f.contentWindow.WebGLRenderingContext.prototype.getParameter), Function.prototype.toString.call(f.contentWindow.WebGLRenderingContext.prototype.getParameter)];
  r.iframeGpu = finfo ? fgl.getParameter(finfo.UNMASKED_RENDERER_WEBGL) : null;
  const gl = document.createElement('canvas').getContext('webgl'); const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
  r.webgl = info ? [gl.getParameter(info.UNMASKED_VENDOR_WEBGL), gl.getParameter(info.UNMASKED_RENDERER_WEBGL)] : null;
  r.window = [outerWidth - innerWidth, outerHeight - innerHeight, screen.width, screen.height, screen.width >= outerWidth];
  mark('page');
  r.worker = await new Promise((done) => {
    const w = new Worker(URL.createObjectURL(new Blob(["(async () => { const u = navigator.userAgentData; const h = u ? await u.getHighEntropyValues(['platformVersion']) : null; postMessage({ ua: navigator.userAgent, brands: u && u.brands.map(b => b.brand), platformVersion: h && h.platformVersion, webdriver: navigator.webdriver, platform: navigator.platform, gpu: ${WORKER_GPU} }); })()"], { type: 'text/javascript' })));
    w.onmessage = (e) => done(e.data); w.onerror = (e) => done('error ' + e.message); setTimeout(() => done('timeout'), 5000);
  });
  mark('worker');
  r.sharedWorker = await new Promise((done) => {
    const s = new SharedWorker(URL.createObjectURL(new Blob(["onconnect = async (e) => { const p = e.ports[0]; const u = navigator.userAgentData; const h = u ? await u.getHighEntropyValues(['platformVersion']) : null; p.postMessage({ ua: navigator.userAgent, platformVersion: h && h.platformVersion, gpu: ${WORKER_GPU} }); }"], { type: 'text/javascript' })));
    s.port.onmessage = (e) => done(e.data); s.port.start(); setTimeout(() => done('timeout'), 5000);
  });
  mark('sharedWorker');
  r.serviceWorker = await (async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      return await new Promise((done) => {
        navigator.serviceWorker.addEventListener('message', (e) => done(e.data), { once: true });
        reg.active.postMessage('hi'); setTimeout(() => done('timeout'), 5000);
      });
    } catch (e) { return 'error ' + e.message; }
  })();
  mark('serviceWorker');
  r.candidates = await new Promise((done) => {
    const found = []; const pc = new RTCPeerConnection({ iceServers: [] }); pc.createDataChannel('x'); mark('rtcMade');
    pc.onicecandidate = (e) => { if (e.candidate) { found.push(e.candidate.candidate); mark('rtcFirst'); } else { mark('rtcComplete'); done(found); } };
    pc.createOffer().then((o) => { mark('rtcOffer'); return pc.setLocalDescription(o); }).then(() => mark('rtcLocal')); setTimeout(() => { mark('rtcTimeout'); r.rtcState = [pc.iceGatheringState, pc.signalingState]; done(found); }, 3000);
  });
  mark('candidates');
  r.globals = Object.getOwnPropertyNames(window).filter((n) => /^__pi|pi.?phone|playwright|puppeteer|cdc_|webdriver/i.test(n));
  } catch (e) { r.error = String(e && e.stack || e); }
  clearInterval(progress);
  send('answer');
})()`;

/**
 * Functions Pi's reads and acts would call, hooked in the page's world: while #on is set, each call is noted with its
 * stack. Pi's own world calls none of them.
 */
const HOOKS = `(() => {
  const seen = []; let on = false;
  const hook = (owner, name) => { const d = Object.getOwnPropertyDescriptor(owner, name); const own = d.value;
    Object.defineProperty(owner, name, { ...d, value: function (...a) { if (on) seen.push(name + ' ' + new Error().stack); return own.apply(this, a); } }); };
  for (const n of ['getBoundingClientRect', 'checkVisibility', 'getAttribute', 'closest', 'matches', 'querySelectorAll', 'scrollIntoView', 'getClientRects']) hook(Element.prototype, n);
  for (const n of ['querySelectorAll', 'elementFromPoint', 'createTreeWalker', 'createRange']) hook(Document.prototype, n);
  hook(window, 'getComputedStyle'); hook(window, 'requestAnimationFrame'); hook(EventTarget.prototype, 'addEventListener'); hook(EventTarget.prototype, 'dispatchEvent'); hook(Node.prototype, 'contains');
  document.getElementById('start').onclick = () => { on = true; };
  document.getElementById('done').onclick = () => { on = false; document.getElementById('out').textContent = JSON.stringify({ seen, globals: Object.getOwnPropertyNames(window).filter((n) => /^__pi|pi.?phone/i.test(n)) }); };
})()`;

/** Input as the page hears it: events with their times and points, written to #out after each. */
const INPUT = `(() => {
  const r = { moves: 0, trusted: true, coalesced: 0, downs: [], ups: [], keys: [], comps: [], wheels: 0, box: null };
  const write = () => { r.value = document.getElementById('field').value; r.scrollY = scrollY; r.h = innerHeight; document.getElementById('out').textContent = JSON.stringify(r); };
  addEventListener('pointermove', (e) => { r.moves++; r.trusted = r.trusted && e.isTrusted; r.coalesced = Math.max(r.coalesced, e.getCoalescedEvents ? e.getCoalescedEvents().length : 0); }, true);
  addEventListener('mousedown', (e) => { r.downs.push([e.timeStamp, e.clientX, e.clientY, e.target.id]); const b = e.target.getBoundingClientRect(); r.box = [b.x, b.y, b.width, b.height]; write(); }, true);
  addEventListener('mouseup', (e) => { r.ups.push([e.timeStamp, e.clientX, e.clientY]); write(); }, true);
  addEventListener('keydown', (e) => { r.keys.push([e.timeStamp, e.key, e.code, e.keyCode, e.shiftKey, e.isTrusted]); write(); }, true);
  for (const t of ['compositionstart', 'compositionupdate', 'compositionend']) addEventListener(t, (e) => { r.comps.push([t, e.data]); write(); }, true);
  addEventListener('wheel', () => { r.wheels++; write(); }, { capture: true, passive: true });
  addEventListener('scroll', write);
  addEventListener('input', write, true);
})()`;

/** A page's (or frame's) screen and window, posted under `name`. */
const screenOf = (name: string) =>
    `<script>fetch('/answer?${name}', { method: 'POST', body: JSON.stringify({ screen: [screen.width, screen.height, screen.availWidth, screen.availHeight], outer: [outerWidth, outerHeight] }) });</script>`;

/**
 * Cloudflare Turnstile's shape (PP-638): a frame of another site in a closed shadow root of the page, its checkbox in a
 * closed shadow root of the frame's. The frame hooks what Pi's reads would call in its world once it is set up, and
 * posts what a click on the checkbox was, with the globals new since its start, under `name` (the page's #part).
 */
const CLOSED_FRAME = `(() => {
  const before = Object.getOwnPropertyNames(window);
  const root = document.getElementById('w').attachShadow({ mode: 'closed' });
  // As Turnstile draws it: a see-through checkbox over the whole label, a box of the page's own drawn under it.
  root.innerHTML = '<label style="position:relative;display:inline-block;margin:12px;padding:4px 8px 4px 36px">' +
    '<input type="checkbox" id="cb" aria-label="Verify you are human" style="position:absolute;inset:0;margin:0;width:100%;height:100%;opacity:0;z-index:9;cursor:pointer">' +
    '<span aria-hidden="true" style="position:absolute;left:6px;top:4px;width:18px;height:18px;border:2px solid #555"></span><span aria-hidden="true">Verify you are human</span></label>';
  const cb = root.getElementById('cb');
  const seen = []; let downs = 0;
  cb.addEventListener('mousedown', (e) => { if (e.isTrusted) downs++; });
  cb.addEventListener('click', (e) => {
    const globals = Object.getOwnPropertyNames(window).filter((n) => !before.includes(n));
    fetch('/answer?' + location.hash.slice(1), { method: 'POST', body: JSON.stringify({ trusted: e.isTrusted, checked: cb.checked, downs, seen, globals }) });
  });
  const hook = (owner, name) => { const d = Object.getOwnPropertyDescriptor(owner, name); const own = d.value;
    Object.defineProperty(owner, name, { ...d, value: function (...a) { seen.push(name); return own.apply(this, a); } }); };
  for (const n of ['getBoundingClientRect', 'checkVisibility', 'getAttribute', 'closest', 'matches', 'querySelectorAll', 'getRootNode', 'contains']) hook(Element.prototype, n);
  for (const n of ['querySelectorAll', 'elementFromPoint', 'getElementById']) hook(ShadowRoot.prototype, n);
  for (const n of ['querySelectorAll', 'elementFromPoint', 'createTreeWalker']) hook(Document.prototype, n);
  hook(window, 'getComputedStyle'); hook(window, 'requestAnimationFrame'); hook(EventTarget.prototype, 'addEventListener');
})()`;

const PAGES: Record<string, string> = {
    "/closed": `<!doctype html><title>Closed</title><p>A check</p><div id="host"></div><script>
        const frame = document.createElement('iframe');
        frame.src = 'http://other.test/closed-frame' + location.hash;
        frame.style.cssText = 'width:320px;height:90px;border:0';
        document.getElementById('host').attachShadow({ mode: 'closed' }).append(frame);</script>`,
    "/closed-frame": `<!doctype html><title>Check</title><body style="margin:0"><div id="w"></div><script>${CLOSED_FRAME}</script></body>`,
    // A page with a frame of another site (other.test), which a Chrome runs in a process of its own (PP-630).
    "/screens": `<!doctype html><title>Screens</title>${screenOf("screens")}<iframe src="http://other.test/frame-screen"></iframe>`,
    "/frame-screen": `<!doctype html><title>Frame</title>${screenOf("framescreen")}`,
    "/probe": `<!doctype html><title>Probe</title><body><script>${PROBE}</script></body>`,
    "/sw.js": `self.onmessage = async (e) => { const u = navigator.userAgentData; const h = u ? await u.getHighEntropyValues(['platformVersion']) : null; e.source.postMessage({ ua: navigator.userAgent, platformVersion: h && h.platformVersion, gpu: ${WORKER_GPU} }); };`,
    "/hooks": `<!doctype html><title>Hooks</title><button id="start">Start</button><label>Name <input id="name"></label><button id="done">Done</button><pre id="out">waiting</pre><script>${HOOKS}</script>`,
    "/input": `<!doctype html><title>Input</title><meta name="viewport" content="width=device-width">
        <div style="height:260px"></div><button id="go" style="width:200px;height:60px">Go</button>
        <label>Words <input id="field" style="width:300px"></label><pre id="out">waiting</pre><div style="height:4000px"></div><script>${INPUT}</script>`,
};

let server: Server;
let port = 0;
/** The headers of the last request for each page, by its address. */
const headers = new Map<string, Record<string, string | string[] | undefined>>();
/** What each probe sent, by its name: its answer, and how far it got. */
const sent = { answer: new Map<string, string>(), progress: new Map<string, string>() };

before(async () => {
    server = createServer((request, response) => {
        const posted = /^\/(answer|progress)\?(\w+)$/.exec(request.url ?? "");

        if (request.method === "POST" && posted !== null) {
            let body = "";

            request.on("data", (chunk: Buffer) => (body += chunk.toString()));
            request.on("end", () => {
                sent[posted[1] as "answer" | "progress"].set(posted[2]!, body);
                response.writeHead(204);
                response.end();
            });

            return;
        }

        const page = PAGES[request.url ?? "/"];

        headers.set(request.url ?? "/", request.headers);
        response.writeHead(page === undefined ? 404 : 200, { "content-type": request.url?.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" });
        response.end(page ?? "not here");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
});

after(() => server?.close());

/** Pi's browser on a Chrome of its own, with stealth or without; pi.test is the test server (a secure origin, for Client Hints). */
function newBrowser(stealth: boolean): PiBrowser {
    const flags = [`--host-resolver-rules=MAP pi.test 127.0.0.1:${port},MAP other.test 127.0.0.1:${port}`, "--unsafely-treat-insecure-origin-as-secure=http://pi.test", "--no-sandbox"];

    return new PiBrowser({ engine: new ChromeEngine(chrome!, flags, stealth ? { stealth: () => true } : {}), changed: () => {}, frame: () => {}, log: () => {} });
}

/** #out's text as JSON, once the page wrote it. */
async function out(browser: PiBrowser, until = (value: Record<string, unknown>) => value !== null): Promise<Record<string, unknown>> {
    for (const end = Date.now() + 45_000; Date.now() < end; ) {
        const answer = await browser.evaluate(1, "document.getElementById('out').textContent", false);

        if ("json" in answer) {
            const text = JSON.parse(answer.json) as string;

            if (text !== "waiting") {
                const value = JSON.parse(text) as Record<string, unknown>;

                if (until(value)) {
                    return value;
                }
            }
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const progress = await browser.evaluate(1, "document.getElementById('progress')?.textContent", false);

    assert.fail(`the page did not write its answer; so far: ${"json" in progress ? progress.json.slice(0, 3000) : progress.withheld}`);
}

/** What the probe named `name` sent as its answer, once it has (`PROBE`); or how far it got, if it has not in 45 s. */
async function answerOf(name: string): Promise<Record<string, unknown>> {
    for (const end = Date.now() + 45_000; Date.now() < end; ) {
        const answer = sent.answer.get(name);

        if (answer !== undefined) {
            return JSON.parse(answer) as Record<string, unknown>;
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    assert.fail(`the ${name} probe did not answer; so far: ${(sent.progress.get(name) ?? "nothing").slice(0, 3000)}`);
}

const indexOf = (page: string, pattern: RegExp) => Number(pattern.exec(page)?.[1] ?? assert.fail(`no ${pattern} in:\n${page}`));

test("with stealth, the page sees a person's Chrome on this computer, and every patched function reads as native (PP-619)", real, async () => {
    const plain = newBrowser(false);
    const stealthy = newBrowser(true);

    try {
        await plain.open(1, "http://pi.test/probe#plain");
        await stealthy.open(1, "http://pi.test/probe#stealthy");

        const before = await answerOf("plain");
        const now = await answerOf("stealthy");

        // What gave it away before: webdriver, and a phone's user agent on a computer's browser.
        assert.equal(before.webdriver, true, "a headless Chrome says webdriver");
        assert.match(String(before.ua), /Android/);
        console.log(`without stealth: service worker ${JSON.stringify(before.serviceWorker)}, shared worker ${JSON.stringify(before.sharedWorker)}`);
        console.log(`the probe's steps, ms from its start: without stealth ${JSON.stringify(before.t)}, with ${JSON.stringify(now.t)}`);
        assert.equal(before.error, undefined);
        assert.equal(now.error, undefined);

        assert.equal(now.webdriver, false);
        assert.equal(now.hasWebdriver, true, "the property is there, as in Chrome");
        assert.equal(now.runtime, "undefined", "no chrome.runtime: a Chrome with no extension has none");
        assert.deepEqual(now.chrome, ["loadTimes", "csi", "app"]);
        assert.doesNotMatch(String(now.ua), /Headless/);
        assert.match(String(now.ua), /^Mozilla\/5\.0 \(X11; Linux x86_64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
        assert.equal(now.platform, { linux: "Linux x86_64", win32: "Win32", darwin: "MacIntel" }[process.platform as string], "the computer's own platform");
        assert.ok(Array.isArray(now.brands) && (now.brands as string[]).includes("Google Chrome") && !(now.brands as string[]).includes("HeadlessChrome"));
        // The computer's own system version (Chrome on Linux says "", with a window too: measured on Chrome 157), not a
        // phone's; and the high-entropy values are there (a --user-agent flag would blank fullVersionList).
        assert.notEqual(now.platformVersion, "14.0.0");
        assert.equal(now.platformVersion, process.platform === "linux" ? "" : now.platformVersion);
        assert.ok((now.fullBrands as string[]).includes("Google Chrome"));
        assert.deepEqual(now.languages, before.languages);

        // The request headers say the same as the page (sent with the last request, the stealth browser's).
        const sent = headers.get("/probe")!;

        assert.equal(sent["accept-language"], "en-US,en;q=0.9");
        assert.doesNotMatch(String(sent["user-agent"]), /Headless|Android/);
        assert.equal(sent["user-agent"], now.ua);
        assert.equal(sent["sec-ch-ua-platform"], '"Linux"');
        assert.equal(sent["sec-ch-ua-mobile"], "?0");
        assert.match(String(sent["sec-ch-ua"]), /"Google Chrome";v="\d+"/);
        assert.doesNotMatch(String(sent["sec-ch-ua"]), /Headless/);
        assert.equal(sent["x-requested-with"], undefined, "no header of pi-phone's");

        // A worker says what the page says.
        const worker = now.worker as { ua: string; brands: string[]; platformVersion: string; webdriver: boolean; platform: string; gpu: string[] };
        const gpu = [(now.webgl as string[])[1], "function getParameter() { [native code] }"];

        assert.equal(worker.ua, now.ua);
        assert.deepEqual(worker.brands, now.brands);
        assert.equal(worker.platformVersion, now.platformVersion);
        assert.notEqual(worker.webdriver, true, "a worker's navigator has no webdriver");
        assert.deepEqual(worker.gpu, gpu, "a worker's WebGL has the page's GPU");

        // So do the browser's own workers (a shared worker, a service worker), which the page's override does not reach.
        for (const [name, other] of [
            ["shared worker", now.sharedWorker],
            ["service worker", now.serviceWorker],
        ] as const) {
            assert.deepEqual(other, { ua: now.ua, platformVersion: now.platformVersion, gpu }, `the ${name}`);
        }

        // Every function put in place reads as the browser's own, also from another frame's realm; errors through one
        // have the stack a native one has.
        assert.deepEqual(now.natives, before.natives);
        const [frameGetter, frameGp, frameWebdriver, ...frameRest] = now.iframe as unknown[];
        const [plainGetter, plainGp, , ...plainRest] = before.iframe as unknown[];

        assert.deepEqual([frameGetter, frameGp, ...frameRest], [plainGetter, plainGp, ...plainRest], "another frame's toString sees native code too");
        assert.equal(frameWebdriver, false);
        assert.match(String(now.iframeGpu), /^ANGLE \(Intel/, "a frame made by script has the preload too");
        assert.equal(now.construct, before.construct);
        assert.equal(now.stack, before.stack);
        assert.equal(now.getterStack, before.getterStack);

        // A software renderer reads as a GPU; the window has a frame around the page, on a larger screen.
        assert.match(String((before.webgl as string[])[1]), /SwiftShader|llvmpipe/);
        assert.doesNotMatch(String((now.webgl as string[])[1]), /SwiftShader|llvmpipe|Basic Render/);
        assert.match(String((now.webgl as string[])[1]), /^ANGLE \(Intel/);
        assert.deepEqual(now.window, [0, 87, 1920, 1080, true], "the page in a window, on a screen larger than it");

        // WebRTC hands out no address of the computer.
        assert.ok(
            (now.candidates as string[]).every((each) => !/\b(\d{1,3}\.){3}\d{1,3}\b/.test(each.replace(/\.local\b/, ""))),
            `no address in ${JSON.stringify(now.candidates)}`,
        );
        assert.deepEqual(now.globals, []);
    } finally {
        await plain.close();
        await stealthy.close();
    }
});

test("with stealth, a frame of another site, in a process of its own, sees the page's screen, not a headless Chrome's 800×600 (PP-630)", real, async () => {
    const browser = newBrowser(true);

    try {
        await browser.open(1, "http://pi.test/screens");

        const page = await answerOf("screens");
        const frame = await answerOf("framescreen");

        // DataDome's device check runs in such a frame (geo.captcha-delivery.com): an 800×600 screen there, under a
        // 1280×900 window, gave g2.com's slider every time on tualh-laptop.
        assert.deepEqual(page.screen, [1920, 1080, 1920, 1080], "the page's screen");
        assert.deepEqual(frame.screen, page.screen, "the frame's screen is the page's");
        assert.ok((frame.outer as number[])[0]! <= (frame.screen as number[])[0]! && (frame.outer as number[])[1]! <= (frame.screen as number[])[1]!, `the window fits its screen: ${JSON.stringify(frame)}`);
    } finally {
        await browser.close();
    }
});

test("a checkbox in a closed shadow root, in a frame of another site in a closed shadow root (Turnstile's shape), is read and clicked with a trusted click; with stealth, nothing in the frame's world is called or left (PP-638)", real, async () => {
    for (const stealth of [false, true]) {
        const name = stealth ? "closedstealth" : "closedplain";
        const browser = newBrowser(stealth);

        try {
            let page = await browser.open(1, `http://pi.test/closed#${name}`);

            // The frame loads after the page: read again until its checkbox is listed.
            for (let tries = 0; tries < 40 && !/checkbox "Verify you are human"/.test(page); tries++) {
                await new Promise((resolve) => setTimeout(resolve, 150));
                page = await browser.snapshot(1);
            }

            assert.match(page, /\[\d+\] checkbox "Verify you are human"/, `listed ${stealth ? "with" : "without"} stealth`);
            await browser.click(1, indexOf(page, /\[(\d+)\] checkbox "Verify you are human"/), NO_CARD);

            const clicked = (await answerOf(name)) as { trusted: boolean; checked: boolean; downs: number; seen: string[]; globals: string[] };

            assert.equal(clicked.trusted, true);
            assert.equal(clicked.checked, true);
            assert.equal(clicked.downs, 1, "one trusted press, which the hit guard let through");
            assert.deepEqual(clicked.globals, [], "no global in the frame's world");

            if (stealth) {
                assert.deepEqual(clicked.seen, [], "with stealth, none of the frame's functions called");
            }

            assert.match(await browser.snapshot(1), /checkbox "Verify you are human"[^\n]*checked=true/, "read again: checked");
        } finally {
            await browser.close();
        }
    }
});

test("with stealth, Pi reads, types and clicks without calling anything in the page's world or leaving a global there (PP-619)", real, async () => {
    const run = async (stealth: boolean) => {
        const browser = newBrowser(stealth);

        try {
            const page = await browser.open(1, "http://pi.test/hooks");

            await browser.click(1, indexOf(page, /\[(\d+)\] button "Start"/), NO_CARD);
            await browser.type(1, indexOf(await browser.snapshot(1), /\[(\d+)\] textbox "Name"/), "Ann", {}, NO_CARD);
            await browser.snapshot(1);
            await browser.text(1, 10_000);
            await browser.click(1, indexOf(await browser.snapshot(1), /\[(\d+)\] button "Done"/), NO_CARD);

            return (await out(browser)) as { seen: string[]; globals: string[] };
        } finally {
            await browser.close();
        }
    };
    const before = await run(false);
    const now = await run(true);

    assert.ok(before.seen.length > 0, "without stealth, Pi's reads call the page's functions (the test sees them)");
    assert.deepEqual(now.seen, [], "with stealth, none");
    assert.deepEqual(now.globals, []);

    for (const stack of before.seen) {
        assert.doesNotMatch(stack, /pptr:|debugger:\/\//);
    }
});

test("with stealth, a click comes along a path and holds, typing is key by key with Vietnamese composed, a scroll is wheel gestures (PP-619)", real, async () => {
    const browser = newBrowser(true);

    try {
        await browser.resize(1, "desktop");

        const page = await browser.open(1, "http://pi.test/input");

        await browser.click(1, indexOf(page, /\[(\d+)\] button "Go"/), NO_CARD);

        const clicked = await out(browser, (value) => (value.ups as unknown[]).length > 0);
        const [down] = clicked.downs as [number, number, number, string][];
        const [up] = clicked.ups as [number, number, number][];
        const box = clicked.box as [number, number, number, number];

        assert.ok((clicked.moves as number) >= 14, `${String(clicked.moves)} moves before the press`);
        assert.equal(clicked.trusted, true);
        assert.equal(down![3], "go");
        assert.ok(up![0] - down![0] >= 40 && up![0] - down![0] <= 300, `held ${up![0] - down![0]} ms`);

        const fx = (down![1] - box[0]) / box[2];
        const fy = (down![2] - box[1]) / box[3];

        assert.ok(fx >= 0.29 && fx <= 0.71 && fy >= 0.29 && fy <= 0.71, `landed at ${fx.toFixed(2)}, ${fy.toFixed(2)} of the button`);
        console.log(`coalesced pointer events at most: ${String(clicked.coalesced)}`);

        await browser.type(1, indexOf(await browser.snapshot(1), /\[(\d+)\] textbox "Words"/), "Hi, Tiếng Việt", {}, NO_CARD);

        const typed = await out(browser, (value) => value.value === "Hi, Tiếng Việt");
        const keys = typed.keys as [number, string, string, number, boolean, boolean][];
        const plain = keys.filter((each) => each[1] !== "Process" && each[1] !== "Control" && each[1] !== "Shift" && each[2] !== "KeyA" && each[2] !== "End");

        assert.deepEqual(
            plain.slice(0, 4).map((each) => [each[1], each[2], each[3], each[4]]),
            [
                ["H", "KeyH", 72, true],
                ["i", "KeyI", 73, false],
                [",", "Comma", 188, false],
                [" ", "Space", 32, false],
            ],
        );
        assert.ok(keys.every((each) => each[5] === true));

        const gaps = plain.slice(1, 4).map((each, at) => each[0] - plain[at]![0]);

        assert.ok(gaps.every((gap) => gap >= 40), `gaps ${gaps.join(", ")}`);
        assert.ok(keys.filter((each) => each[1] === "Process" && each[3] === 229).length >= 10, "the input method's keys");

        const comps = typed.comps as [string, string][];

        assert.deepEqual(comps[0], ["compositionstart", ""]);
        assert.ok(comps.some((each) => each[0] === "compositionupdate" && each[1] === "Tiê"));
        assert.ok(comps.some((each) => each[0] === "compositionend" && each[1] === "Tiếng"));
        assert.ok(comps.some((each) => each[0] === "compositionend" && each[1] === "Việt"));

        await browser.scroll(1, "down", 1);

        const scrolled = await out(browser, (value) => (value.scrollY as number) > 0);

        await new Promise((resolve) => setTimeout(resolve, 600));

        const done = await out(browser);

        assert.ok((scrolled.wheels as number) > 1 || (done.wheels as number) > 1, `${String(done.wheels)} wheel events`);
        assert.ok(Math.abs((done.scrollY as number) - Math.round((done.h as number) * 0.85)) <= 20, `scrolled ${String(done.scrollY)} of ${String(done.h)}`);
    } finally {
        await browser.close();
    }
});

test("with stealth, no input goes to a hidden tab: it is brought to the front, or refused with nothing sent (PP-619)", async () => {
    const sent: string[] = [];
    let visible = "hidden";
    const fake = {
        closed: false,
        on: () => () => {},
        send: async (method: string, params: Record<string, unknown> = {}) => {
            sent.push(method);

            if (method === "Page.getFrameTree") {
                return { frameTree: { frame: { id: "main" } } };
            }

            if (method === "Page.createIsolatedWorld") {
                return { executionContextId: 7 };
            }

            if (method === "Runtime.evaluate") {
                return { result: { value: String(params.expression) === "navigator.platform" ? "Linux x86_64" : visible } };
            }

            return {};
        },
    };
    const page = new BrowserPage(fake as never);

    await page.init({ width: 1280, height: 800, mobile: false }, { local: true, keep: true, stealth: { asIs: true, wait: async () => {} } });

    // Attached to a person's browser, nothing of its identity or window changes, and no script goes in its pages.
    assert.ok(!sent.some((method) => /setUserAgentOverride|setDeviceMetricsOverride|setTouchEmulation|setFocusEmulation|Runtime\.enable|addScriptToEvaluateOnNewDocument/.test(method)), sent.join(" "));
    sent.length = 0;
    await assert.rejects(page.press("Enter"), /hidden .* Pi sends no input to a hidden tab/);
    assert.ok(sent.includes("Page.bringToFront"), "brought to the front first");
    assert.ok(!sent.some((method) => method.startsWith("Input.")), "nothing sent");

    sent.length = 0;
    visible = "visible";
    await page.press("Enter");
    assert.ok(sent.filter((method) => method === "Input.dispatchKeyEvent").length === 2);
    assert.ok(!sent.includes("Page.bringToFront"));
    await assert.rejects(page.resize({ width: 412, height: 860, mobile: true }), /keeps its window's size and identity/);
});
