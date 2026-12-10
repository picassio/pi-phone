# Stealth for the Chrome pi-phone starts (PP-619)

Pi's browser on a machine (and the server edition's) with **Settings › Pi's browser › Chrome on machines › Stealth**
(`browser.stealth`, on by default). How it works: DESIGN.md, "Pi's browser on a machine › Stealth". Code:
`src/server/browser/stealth/`.

## Measured

Devbox `tuanlh-devbox-01` (Ubuntu, x86_64, no GPU), Google Chrome 157.0.8103.78, 2026-12-10, desktop size, through the
machine engine and its real launch script (`node scripts/stealth-detectors.ts`); the window runs on Xvfb. Before is
`main` (stealth off: what pi-phone did before this change).

| Detector | Headless before | Headless after | Window before | Window after |
|---|---|---|---|---|
| bot.sannysoft.com: failed rows | 1 (WebDriver present) + SwiftShader GPU | **0** | 1 (WebDriver present) | **0** |
| creepjs: headless | 67 % | **0 %** | 33 % | **0 %** |
| creepjs: like headless | 56 % | 50 % | 50 % | 50 % |
| creepjs: stealth (lies found) | 0 % | **0 %** | 0 % | **0 %** |
| WebGL renderer (page and workers) | SwiftShader | Intel UHD 630 (ANGLE) | none (no WebGL) | Intel UHD 630 (ANGLE) |
| User agent | Windows (a desktop page) or Pixel 8 (phone size); workers HeadlessChrome | Linux, `Chrome/157.0.0.0`, the same in dedicated, shared and service workers | Windows | Linux |
| arh.antoinevastel.com/bots/areyouheadless | 502 (the site was down, curl too) | 502 | 502 | 502 |
| WebRTC (creepjs, browserleaks) | host: mDNS `.local`; srflx: the public address | the same | the same | the same |

Pictures: `sannysoft-{before,after}-{headless,window}.jpg`, `creepjs-{before,after}-{headless,window}.jpg`,
`areyouheadless-after-headless.jpg` (the 502).

`test/browser-stealth.test.ts` checks the same in a real headless Chrome on every run, against the same Chrome
without stealth: `navigator.webdriver`, `chrome.runtime` (none), the user agent, `Sec-CH-UA*` and `Accept-Language`
headers, `userAgentData` and its high-entropy values in the page and in dedicated, shared and service workers,
`toString` of every patched function from its own realm and from another frame's (equal to the unpatched browser's),
the stack of an error thrown through one (equal), WebGL in the page, an iframe and every kind of worker, the window
and screen, WebRTC's candidates, no global of Pi's; that Pi's read, type and click call none of 17 DOM functions
hooked in the page's world; a click's path (at least 14 trusted moves, up to 3 coalesced events measured), hold and
landing point; typing's keys and codes, and Vietnamese composition (`compositionupdate` "Tiê", `compositionend`
"Tiếng"); a scroll in several wheel events; no input to a hidden tab.

## Every tier and browser (PP-617), with the Chrome relay (PP-636)

Three tiers × two browsers, and the relay: the person's own Chrome with no flag. Each row's numbers are where its
link says; the relay's are new (devbox-01, Playwright's Chromium 159 as a window on Xvfb with pi-phone's extension
loaded unpacked and no other flag, no DevTools port, Pi's browser through the relay on the tab in front:
`DISPLAY=… node scripts/stealth-detectors.ts --mode relay`).

| Tier | Browser | How Pi reaches it | sannysoft | creepjs headless / like headless / stealth | Measured in |
|---|---|---|---|---|---|
| Phone | pi-phone's WebView | DevTools over the app's socket | 4 red of 11 before; after once the APK is in | 0 % / 50 % / 0 % before | [phone.md](phone.md) |
| Phone | Your Chrome | None: Chrome on Android has no extensions, and gives an app no DevTools | n/a | n/a | |
| Machine or VM | Chrome pi-phone starts, headless | the machine engine, stealth's flags | **0** failed | **0 %** / 50 % / 0 % | the table above |
| Machine or VM | Chrome pi-phone starts, a window | the same, as a window | **0** failed | **0 %** / 50 % / 0 % | the table above |
| Laptop or VM | Your Chrome (a copy of your profile) | a fixed DevTools port, nothing else | WebDriver passed, 0 FAIL/WARN (2 red: no WebGL on the VM) | 0 % / 50 % / 0 % | [real-chrome.md](real-chrome.md) |
| Laptop or VM | Your Chrome, attached (`browser_attach`) | its remote debugging, turned on by you | as your Chrome is: nothing changed | as your Chrome is | [real-chrome.md](real-chrome.md) |
| Laptop or VM | **Your Chrome through the relay** (`browser_relay`) | **pi-phone's extension (`chrome.debugger`): no flag, no DevTools port** | **WebDriver missing (passed), WebDriver Advanced passed, Chrome present, 0 FAIL/WARN** (WebGL: none, no GPU on the VM) | **0 % / 44 % / 0 %** | this table; `sannysoft-relay.jpg`, `creepjs-relay.jpg` |

Through the relay `navigator.webdriver` is false in Pi's tab while the debugger is attached (also checked on every
run of `test/chrome-relay-chrome.test.ts`, with its observer on a fixed port: port 0 alone would make it true).
areyouheadless answered 502 (the site was down, as above). What the relay leaves to see: Chrome's "started debugging
this browser" bar, shown to the person on the tab Pi uses (not to the page), and gone two idle minutes after; the
extension has no content script and no web-accessible resource, so a page cannot find it; Pi's browser sends no
`Runtime.enable` there and keeps the person's window, user agent and flags (as an attached browser: `keepsWindow`).

## What still shows

- **"Like headless" 50 %** in creepjs: Linux desktop traits a person's Chrome on Linux has too (no Web Share, no
  contacts manager, `screen.availHeight` equal to its height, notifications denied by Pi's browser's permission
  setting). The same 50 % without stealth in a window.
- **WebGL beyond its two names**: the parameters and extensions of SwiftShader (creepjs "params (78)", "exts (64)")
  are not an Intel GPU's. A machine with a GPU uses it as it is.
- **WebRTC**: Chrome 157 on Linux ignores `--force-webrtc-ip-handling-policy` (a STUN server still gets the public
  address, as the site does over HTTP). The LAN address is hidden behind an mDNS name by Chrome itself.
- **TLS and HTTP/2 fingerprints** (JA3/JA4, ALPS): Chrome's own, so they match a Chrome of that version; nothing to
  change, nothing changed.
- **Phone size** is a narrow desktop window (412 px, no touch): sites that pick their page by the user agent serve the
  desktop page there. Chosen over emulating a phone, which a computer cannot do without many lies.
- **Behaviour over time**: the pace of reading and acting is Pi's (seconds per step); input is a hand's.
- **Native `<select>`** is still chosen by setting its value (input and change events not trusted).
- **Turnstile and Cloudflare's managed challenge**: Pi's tools list its checkbox (in closed shadow roots, in its
  frame) and click it as a hand (PP-638): `cf_clearance` 16 of 16 on nopecha's demo from devbox-01, none without a
  click. A picture puzzle is not solved.
- **Not covered by this change**: the phone's WebView (PP-620: see [phone.md](phone.md)), a person's own Chrome
  attached (PP-621: there nothing is changed now, not even the size).

## X-Requested-With on the phone (PP-620)

An Android WebView puts the app's package name in `X-Requested-With` on the requests it makes; Chrome sends no such
header, so it says "a WebView, in the app io.piphone" next to a user agent that says Chrome. The empty Requested-With
allow list (PiBrowser.java's `asChrome`) turned it off, but the owner's WebView 158 lacks that feature
(`REQUESTED_WITH_HEADER_ALLOW_LIST`). Google cancelled the header's removal from WebView: "the header will again be
sent on all requests", and the allow list is deprecated
([androidx.webkit 1.15.0-alpha03](https://developer.android.com/jetpack/androidx/releases/webkit#1.15.0-alpha03),
b/447094379); Chromium removed the trial's code
([67bb78e6](https://chromium.googlesource.com/chromium/src/+/67bb78e6f8dbccc3400ae825b4e17b20494a2ccc), "Remove
reverse origin trial for X-Requested-With"), so `AwProxyingURLLoaderFactory::SetRequestedWithHeader` adds
`apk_info::host_package_name()` to every request that does not already have the header. No app API leaves it out.

### Before (2026-12-10, the owner's phone, app #596, stealth on, WebView 158)

Measured with `browser_open` (`machine: "phone"`) on [requested-with-probe.html](requested-with-probe.html), served
as HTML by raw.githack.com from this branch (webhook.site's own pages forbid scripts and forms), with a webhook.site
token as the sink; each request's headers read from `https://webhook.site/token/<token>/requests`.

| Request | `Sec-Fetch-Dest` / mode | `X-Requested-With` |
|---|---|---|
| (a) a page Pi opens (`browser_open`: DevTools' `Page.navigate`) | document / navigate | `io.piphone` |
| (b) a link the page has, clicked (same page; another site) | document / navigate | `io.piphone` |
| (c) `<img>` | image / no-cors | `io.piphone` |
| (c) `<script src>` | script / no-cors | `io.piphone` |
| (c) `fetch()`, cross-origin | empty / cors | `io.piphone` |
| (c) `XMLHttpRequest`, cross-origin | empty / cors | `io.piphone` |
| (d) a form's POST | document / navigate | `io.piphone` |
| (e) an `<iframe>` | iframe / navigate | `io.piphone` |

Every request, with the Chrome user agent and Client Hints the tab already had.

### What changes: Chrome's name in the header (Mihon's way)

The header stays; the name in it becomes an installed app's, Chrome's. Chromium reads the package name once per
process, as WebView starts, from the application: `org.chromium.base.ApkInfo`'s constructor calls
`appContext.getPackageName()` (WebView 158 and Chromium main; `org.chromium.base.BuildInfo` before Chromium split it
in f1396351). pi-phone's application (`PiApplication.java`, the manifest's `<application android:name>`) answers
that call, and only that one, with `com.android.chrome`, or `com.android.settings` where Chrome is not installed, or
`io.piphone` where neither is: `RequestedWith.java` tells it by the call's stack (an `ApkInfo` or `BuildInfo` frame
in `<init>`, `getAll` or `getPackageName`). In the owner's WebView 158 (dexdump of its `classes.dex`) the class keeps
its name, as its native side calls it by name, and its `<init>` calls `Context.getPackageName()`; most of its other
methods are renamed by the shrinker. Only an installed app's name: ApkInfo reads that package's
PackageInfo and installer next, and a name no app has makes WebView throw as it starts.

The idea is [Mihon](https://github.com/mihonapp/mihon)'s (Apache-2.0: `App.getPackageName`,
`WebViewUtil.spoofedPackageName`); the code is pi-phone's. Mihon kept it over proxying WebView's requests
([mihon#2020](https://github.com/mihonapp/mihon/pull/2020): "spoofed package name should be enough"), and saw it
break once already when Chromium split BuildInfo ([mihon#2426](https://github.com/mihonapp/mihon/issues/2426)).

What it is and is not:

- **Not gone, not Chrome.** Every request still carries `X-Requested-With`, now `com.android.chrome`. Chrome on
  Android sends no such header, so a site that checks for its presence still tells a WebView; one that reads the
  name no longer sees pi-phone.
- **Every request, every WebView of the app.** The name is read once per process, so it holds for navigations,
  links, forms, frames, subresources, `fetch`, XHR and workers alike, for Pi's browser with stealth on or off, the
  app's own screen and the screenshot tool's WebView. Nothing of pi-phone's reads the header (DESIGN.md › The
  phone's WebView).
- **Fragile.** When Chromium renames `ApkInfo`, folds it away, or reads the name somewhere else, the header carries
  `io.piphone` again (nothing breaks otherwise). Measure it after a WebView update: [phone.md](phone.md), step 2.

### After (expected; to measure once the APK is in)

| Request | `X-Requested-With` |
|---|---|
| (a) a page Pi opens, its redirects, reload, back | `com.android.chrome` |
| (b) a link clicked | `com.android.chrome` |
| (c) `<img>`, `<script src>`, `fetch()`, XHR | `com.android.chrome` |
| (d) a form's POST | `com.android.chrome` |
| (e) an `<iframe>` | `com.android.chrome` |

Ways not taken:

- **Not an empty header on Pi's own navigations** (PR #38's first version: `WebView.loadUrl(url,
  {X-Requested-With: ""})`): `HttpRequestHeaders` keeps the empty value, so the request has the header and
  `SetRequestedWithHeader` adds nothing; it goes out as `x-requested-with: ` with no value (Firefox's
  `SystemEngineSession` does the same). Still a header Chrome never sends, and only on the pages Pi opens: links,
  forms, frames and every subresource kept `io.piphone`.
- **Not way B (proxying the request in `shouldInterceptRequest`)**: the app would fetch each page with Java's HTTP
  stack, so the TLS and HTTP/2 fingerprints (JA3/JA4, ALPN, header order) would be Conscrypt's, not the Chrome its
  user agent claims (a stronger tell than the header); a POST's body never reaches `shouldInterceptRequest`, so forms
  and `fetch` with a body break; and a redirect followed there commits under the first address, so the page's origin,
  cookies and `Referer` go wrong.
- **AndroidX `Profile#addCustomHeader` (`CUSTOM_REQUEST_HEADERS`)**: a profile header the WebView applies before
  `SetRequestedWithHeader`, on navigations, subresources, `fetch`, XHR and service workers (not WebSockets). Set empty
  for every origin, it would leave no package name anywhere, but an empty header everywhere; and it goes in the
  request's CORS-checked headers, so a cross-origin `fetch` would need a preflight its server does not expect
  (Chromium leaves it off preflights, a TODO). Whether WebView 158 supports it, and what CORS does, is unmeasured.
- **DevTools `Fetch.continueRequest` with headers**: keeps Chrome's own network stack, but pauses every request for a
  round trip to the server, and whether it can drop a header the WebView adds as CORS-exempt depends on the order of
  the two interceptors: unmeasured.

To measure after the APK: [phone.md](phone.md), step 2.

Your Chrome (the machine's Google Chrome on a copy of your profile, with no flag but a fixed DevTools port) and a
Chrome of yours attached: [real-chrome.md](real-chrome.md) (PP-621).

DataDome on g2.com, and Cloudflare's checkbox on nopecha, measured one variable at a time on tualh-laptop:
[datadome.md](datadome.md) (PP-630).
