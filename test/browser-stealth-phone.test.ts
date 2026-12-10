// The phone's stealth (PP-620) in a real headless Chrome standing in for the phone's WebView: the preload the app puts
// in each frame at its document's start (`phonePreloadConfig`), and Pi's page with `device` stealth. Chrome starts
// without its mDNS names for host candidates, as the WebView gives them: its LAN addresses.
//
// What only the phone can show (the WebView's user agent, Client Hints and headers the app sets, its dialogs) is
// measured there after the APK is installed (docs/stealth/phone.md); ChromeIdentityTest covers the app's identity.
import { cleanUp } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import { after, before, test } from "node:test";
import type { Cdp } from "../src/server/browser/cdp.ts";
import type { BrowserPage, PictureOptions, StealthOptions } from "../src/server/browser/page.ts";
import { type BrowserEngine, ChromeEngine, PiBrowser } from "../src/server/browser/pi-browser.ts";
import { newChannel, phonePreloadConfig, preloadSource } from "../src/server/browser/stealth/preload.ts";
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

/** This computer's own addresses (not loopback): what WebRTC must not give a page. */
const ADDRESSES = Object.values(networkInterfaces())
    .flat()
    .filter((each) => each !== undefined && !each.internal)
    .map((each) => each!.address.replace(/%.*$/, ""));

/**
 * What the page's own world sees of window.chrome and WebRTC, written into #out when done: two connections in the page
 * connect through the hidden candidates, by their descriptions (all candidates in the SDP) and by trickled candidates.
 */
const PROBE = `(async () => {
  const r = {};
  const ts = Function.prototype.toString;
  const fn = (f) => f ? [f.name, f.length, ts.call(f), 'prototype' in f, Object.getOwnPropertyNames(f).join()] : null;
  const d = Object.getOwnPropertyDescriptor(window, 'chrome');
  r.chrome = window.chrome ? Object.keys(window.chrome) : null;
  r.chromeDesc = d ? [d.writable, d.enumerable, d.configurable] : null;
  r.loadTimes = fn(window.chrome && window.chrome.loadTimes);
  r.csi = fn(window.chrome && window.chrome.csi);
  if (window.chrome) {
    const lt = chrome.loadTimes(); const c = chrome.csi();
    r.lt = [Object.keys(lt), lt.requestTime, lt.navigationType, lt.connectionInfo, lt.finishDocumentLoadTime > 0];
    r.csiv = [Object.keys(c), c.startE, c.tran, typeof c.pageT];
    r.origin = performance.timeOrigin;
  }
  const P = RTCPeerConnection.prototype, g = (o, k) => Object.getOwnPropertyDescriptor(o, k).get;
  r.natives = [P.createOffer, P.createAnswer, P.setLocalDescription, P.setRemoteDescription, P.addIceCandidate, g(P, 'localDescription'),
    g(RTCPeerConnectionIceEvent.prototype, 'candidate'), RTCStatsReport.prototype.get, RTCStatsReport.prototype.forEach,
    RTCStatsReport.prototype.entries, RTCStatsReport.prototype.values, RTCIceTransport.prototype.getSelectedCandidatePair].map(fn);
  r.iteratorIsEntries = RTCStatsReport.prototype[Symbol.iterator] === RTCStatsReport.prototype.entries;
  const seen = [];
  const gathered = (pc) => new Promise((done) => { if (pc.iceGatheringState === 'complete') done(); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') done(); }); setTimeout(done, 5000); });
  const opened = (channel) => new Promise((done) => { channel.onopen = () => done('open'); setTimeout(() => done('timeout'), 8000); });
  // By descriptions: every candidate in the SDP, none trickled.
  const a1 = new RTCPeerConnection(), a2 = new RTCPeerConnection();
  const ac = a1.createDataChannel('a'); const aOpen = opened(ac);
  await a1.setLocalDescription(await a1.createOffer()); await gathered(a1);
  r.sdp = a1.localDescription.sdp;
  await a2.setRemoteDescription(a1.localDescription);
  await a2.setLocalDescription(await a2.createAnswer()); await gathered(a2);
  await a1.setRemoteDescription(a2.localDescription);
  r.byDescription = await aOpen;
  // By candidates, as they come (kept until the other side has its description).
  const b1 = new RTCPeerConnection(), b2 = new RTCPeerConnection();
  const wait1 = [], wait2 = []; let ready1 = false, ready2 = false;
  b1.onicecandidate = (e) => { if (!e.candidate) return; seen.push([e.candidate.candidate, e.candidate.address, e.candidate.relatedAddress, JSON.stringify(e.candidate)]); if (ready2) b2.addIceCandidate(e.candidate); else wait2.push(e.candidate); };
  b2.addEventListener('icecandidate', (e) => { if (!e.candidate) return; if (ready1) b1.addIceCandidate(e.candidate.toJSON()); else wait1.push(e.candidate.toJSON()); });
  const bc = b1.createDataChannel('b'); const bOpen = opened(bc);
  await b1.setLocalDescription(await b1.createOffer());
  await b2.setRemoteDescription({ type: 'offer', sdp: b1.localDescription.sdp.split('\\r\\n').filter((l) => !l.startsWith('a=candidate')).join('\\r\\n') });
  ready2 = true; for (const c of wait2.splice(0)) await b2.addIceCandidate(c);
  await b2.setLocalDescription(await b2.createAnswer());
  await b1.setRemoteDescription({ type: 'answer', sdp: b2.localDescription.sdp.split('\\r\\n').filter((l) => !l.startsWith('a=candidate')).join('\\r\\n') });
  ready1 = true; for (const c of wait1.splice(0)) await b1.addIceCandidate(c);
  r.byCandidates = await bOpen;
  r.candidates = seen;
  const stats = await b1.getStats(); const locals = [];
  stats.forEach((s) => { if (s.type === 'local-candidate') locals.push(['forEach', s.candidateType, s.address, s.relatedAddress]); });
  for (const [, s] of stats) if (s.type === 'local-candidate') locals.push(['for of', s.address]);
  for (const s of stats.values()) if (s.type === 'local-candidate') locals.push(['values', s.address]);
  for (const k of stats.keys()) { const s = stats.get(k); if (s.type === 'local-candidate') locals.push(['get', s.address]); }
  r.stats = locals;
  const pair = b1.sctp && b1.sctp.transport.iceTransport.getSelectedCandidatePair();
  r.pair = pair ? [pair.local.candidate, pair.local.address] : null;
  const f = document.createElement('iframe'); document.body.appendChild(f);
  r.iframe = [f.contentWindow.chrome ? Object.keys(f.contentWindow.chrome) : null, ts.call(f.contentWindow.RTCPeerConnection.prototype.createOffer), f.contentWindow.Function.prototype.toString.call(P.createOffer)];
  r.globals = Object.getOwnPropertyNames(window).filter((n) => /^__pi|pi.?phone/i.test(n));
  document.getElementById('out').textContent = JSON.stringify(r);
})()`;

/** A finger as the page hears it: pointer, touch and mouse events, wheels and scrolls, written to #out after each. */
const INPUT = `(() => {
  const r = { pointers: [], touches: 0, moves: 0, wheels: 0, clicks: 0 };
  const write = () => { r.scrollY = scrollY; r.h = innerHeight; document.getElementById('out').textContent = JSON.stringify(r); };
  addEventListener('pointerdown', (e) => { r.pointers.push([e.pointerType, e.isTrusted, e.timeStamp]); write(); }, true);
  addEventListener('pointerup', (e) => { r.pointers.push(['up', e.pointerType, e.timeStamp]); write(); }, true);
  addEventListener('touchstart', () => { r.touches++; write(); }, { capture: true, passive: true });
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') r.moves++; }, true);
  addEventListener('wheel', () => { r.wheels++; write(); }, { capture: true, passive: true });
  document.getElementById('go').addEventListener('click', () => { r.clicks++; write(); });
  document.getElementById('where').addEventListener('click', () => navigator.geolocation.getCurrentPosition(() => {}, () => {}));
  addEventListener('scroll', write);
})()`;

const PAGES: Record<string, string> = {
    "/probe": `<!doctype html><title>Probe</title><pre id="out">waiting</pre><script>${PROBE}</script>`,
    "/input": `<!doctype html><title>Input</title><meta name="viewport" content="width=device-width">
        <div style="height:200px"></div><button id="go" style="width:200px;height:60px">Go</button>
        <button id="where" style="width:200px;height:60px">Where</button><pre id="out">waiting</pre><div style="height:4000px"></div><script>${INPUT}</script>`,
};

let server: Server;
let port = 0;

before(async () => {
    server = createServer((request, response) => {
        const page = PAGES[request.url ?? "/"];

        response.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
        response.end(page ?? "not here");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
});

after(() => server?.close());

/**
 * A Chrome standing in for the phone's WebView: host candidates with the computer's addresses (no mDNS), a touch
 * screen, and with `stealth`, what the app does for a tab (the preload in each frame at its document's start) and the
 * page as `device` stealth, its dialogs as the test says.
 */
class PhoneLike implements BrowserEngine {
    readonly label = "the phone's browser";
    readonly popups = true;
    readonly asksWindows = false;
    readonly local = false;
    readonly actAsPhone = false;
    readonly reopensToResize = false;
    readonly accepted: boolean[] = [];
    readonly #chrome: ChromeEngine;
    readonly #stealthy: boolean;
    readonly #channels = new Map<string, string>();

    constructor(stealthy: boolean) {
        this.#chrome = new ChromeEngine(chrome!, [
            `--host-resolver-rules=MAP pi.test 127.0.0.1:${port}`,
            "--unsafely-treat-insecure-origin-as-secure=http://pi.test",
            "--no-sandbox",
            "--disable-features=WebRtcHideLocalIpsWithMdns",
        ]);
        this.#stealthy = stealthy;
    }

    watchWindows(): () => void {
        return () => {};
    }

    tabs(): Promise<string[]> {
        return this.#chrome.tabs();
    }

    newTab(): Promise<string> {
        return this.#chrome.newTab();
    }

    closeTab(id: string): Promise<void> {
        return this.#chrome.closeTab(id);
    }

    close(): Promise<void> {
        return this.#chrome.close();
    }

    pdf(id: string, page: BrowserPage): Promise<Buffer> {
        return this.#chrome.pdf(id, page);
    }

    picture(id: string, page: BrowserPage, quality: number, timeoutMs?: number, options?: PictureOptions): Promise<string> {
        return this.#chrome.picture(id, page, quality, timeoutMs, options);
    }

    stage(name: string, bytes: Uint8Array): Promise<string> {
        return this.#chrome.stage(name, bytes);
    }

    async connect(id: string): Promise<Cdp> {
        const cdp = await this.#chrome.connect(id);

        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        // The WebView has no window.chrome; this Chrome has a desktop's.
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete window.chrome" });

        if (this.#stealthy) {
            const channel = newChannel();

            this.#channels.set(id, channel);
            await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: preloadSource(phonePreloadConfig(channel, newChannel())) });
        }

        return cdp;
    }

    async stealth(tab: string): Promise<StealthOptions | undefined> {
        const channel = this.#channels.get(tab);

        if (channel === undefined) {
            return undefined;
        }

        return {
            device: {
                channel,
                dialogs: {
                    accept: async (accept) => {
                        this.accepted.push(accept);
                    },
                    take: async () => [{ text: "confirm: Leave this page?", accepted: false }],
                },
            },
        };
    }
}

function newBrowser(engine: BrowserEngine): PiBrowser {
    return new PiBrowser({ engine, changed: () => {}, frame: () => {}, log: () => {} });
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

    assert.fail("the page did not write its answer");
}

const indexOf = (page: string, pattern: RegExp) => Number(pattern.exec(page)?.[1] ?? assert.fail(`no ${pattern} in:\n${page}`));
const addressesIn = (text: string) => ADDRESSES.filter((address) => text.includes(address));

test("on the phone with stealth, window.chrome is Chrome on Android's and WebRTC gives no address of the device, yet connects in the page (PP-620)", real, async () => {
    assert.ok(ADDRESSES.length > 0, "this computer has an address for WebRTC to give");

    const plain = newBrowser(new PhoneLike(false));
    const stealthy = newBrowser(new PhoneLike(true));

    try {
        await plain.open(1, "http://pi.test/probe");
        await stealthy.open(1, "http://pi.test/probe");

        const before = await out(plain);
        const now = await out(stealthy);

        // Without it, the stand-in gives its addresses as the WebView does (so the test can see them).
        assert.ok(addressesIn(JSON.stringify(before.candidates)).length > 0, `the addresses show without stealth: ${JSON.stringify(before.candidates)}`);
        assert.equal(before.byDescription, "open");
        assert.equal(before.byCandidates, "open");

        // window.chrome: loadTimes and csi only, as measured on Chrome 157 (unnamed functions with a prototype).
        assert.deepEqual(now.chrome, ["loadTimes", "csi"]);
        assert.deepEqual(now.chromeDesc, [true, true, true]);
        assert.deepEqual(now.loadTimes, ["", 0, "function () { [native code] }", true, "length,name,prototype"]);
        assert.deepEqual(now.csi, ["", 0, "function () { [native code] }", true, "length,name,prototype"]);

        const [ltKeys, requestTime, navigationType, connectionInfo, documentLoaded] = now.lt as [string[], number, string, string, boolean];

        assert.deepEqual(ltKeys, [
            "requestTime",
            "startLoadTime",
            "commitLoadTime",
            "finishDocumentLoadTime",
            "finishLoadTime",
            "firstPaintTime",
            "firstPaintAfterLoadTime",
            "navigationType",
            "wasFetchedViaSpdy",
            "wasNpnNegotiated",
            "npnNegotiatedProtocol",
            "wasAlternateProtocolAvailable",
            "connectionInfo",
        ]);
        assert.equal(requestTime, (now.origin as number) / 1000, "the same navigation start as performance.timeOrigin");
        assert.equal(navigationType, "Other");
        assert.equal(connectionInfo, "http/1.1");
        assert.equal(documentLoaded, false, "read in the page's script, before its document loaded");

        const [csiKeys, startE, tran, pageT] = now.csiv as [string[], number, number, string];

        assert.deepEqual(csiKeys, ["startE", "onloadT", "pageT", "tran"]);
        assert.equal(startE, Math.round(now.origin as number));
        assert.equal(tran, 15);
        assert.equal(pageT, "number");

        // Every WebRTC function put in place reads as the browser's own, from this realm and another frame's.
        assert.deepEqual(now.natives, before.natives);
        assert.equal(now.iteratorIsEntries, true);
        assert.deepEqual(now.iframe, [["loadTimes", "csi"], ...(before.iframe as unknown[]).slice(1)], "a frame made by script has the preload too");

        // No address of the device anywhere: candidates, their JSON, the SDP, getStats, the selected pair.
        assert.deepEqual(addressesIn(JSON.stringify(now)), [], JSON.stringify(now).slice(0, 4000));

        const hosts = (now.candidates as string[][]).filter((each) => / typ host /.test(each[0]!));

        assert.ok(hosts.length > 0, "host candidates are given");
        assert.ok(
            hosts.every((each) => /^candidate:\S+ \d \S+ \d+ [0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.local \d+ typ host/.test(each[0]!) && each[1] === each[0]!.split(" ")[4]),
            `each host is an mDNS name, as Chrome gives it: ${JSON.stringify(hosts)}`,
        );
        assert.match(String(now.sdp), /a=candidate:\S+ \d \S+ \d+ [0-9a-f-]{36}\.local \d+ typ host/);
        assert.ok((now.stats as unknown[][]).length >= 4, `getStats' local candidates in each way of reading: ${JSON.stringify(now.stats)}`);
        assert.ok(
            (now.stats as unknown[][]).every((each) => /\.local$/.test(String(each[each[0] === "forEach" ? 2 : 1])) || each[1] !== "host"),
            JSON.stringify(now.stats),
        );

        // And the page's own two connections still connect, by descriptions and by trickled candidates.
        assert.equal(now.byDescription, "open");
        assert.equal(now.byCandidates, "open");
        assert.deepEqual(now.globals, []);
    } finally {
        await plain.close();
        await stealthy.close();
    }
});

test("on the phone with stealth, Pi taps and swipes as a finger, reads permissions on the preload's channel, and takes dialogs from the app (PP-620)", real, async () => {
    const engine = new PhoneLike(true);
    const browser = newBrowser(engine);

    try {
        const page = await browser.open(1, "http://pi.test/input");
        const said = await browser.click(1, indexOf(page, /\[(\d+)\] button "Go"/), NO_CARD);
        const tapped = await out(browser, (value) => (value.clicks as number) > 0);
        const pointers = tapped.pointers as [string, unknown, number][];

        assert.equal(pointers[0]![0], "touch", `a finger's tap: ${JSON.stringify(pointers)}`);
        assert.equal(pointers[0]![1], true);
        assert.ok((tapped.touches as number) >= 1);
        assert.equal(tapped.moves, 0, "no mouse came over the page before the tap");

        const held = pointers[1]![2] - pointers[0]![2];

        assert.ok(held >= 40 && held <= 300, `held ${held} ms`);

        // Dialogs: the app's, told what to answer only when that changes, and read back from it.
        assert.match(said, /The page showed a dialog \(confirm: Leave this page\?\); it was declined\./);
        assert.deepEqual(engine.accepted, [false], "told once, at the start");

        await browser.click(1, indexOf(await browser.snapshot(1), /\[(\d+)\] button "Go"/), NO_CARD, true);
        assert.deepEqual(engine.accepted, [false, true, false], "accepted for that click, then back");

        // A permission the page asks for comes on the preload's channel.
        const asked = await browser.click(1, indexOf(await browser.snapshot(1), /\[(\d+)\] button "Where"/), NO_CARD);

        assert.match(asked, /asked for (your|the) location/);

        await browser.scroll(1, "down", 1);

        const scrolled = await out(browser, (value) => (value.scrollY as number) > 0);

        await new Promise((resolve) => setTimeout(resolve, 600));

        const done = await out(browser);

        assert.equal(done.wheels, 0, "a swipe, not a wheel");
        assert.ok((done.touches as number) >= 4, `touches: ${String(done.touches)}`);
        assert.ok((scrolled.scrollY as number) > 0);
        assert.ok(Math.abs((done.scrollY as number) - Math.round((done.h as number) * 0.85)) <= 40, `scrolled ${String(done.scrollY)} of ${String(done.h)}`);
    } finally {
        await browser.close();
    }
});
