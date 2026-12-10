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

Your Chrome (the machine's Google Chrome on a copy of your profile, with no flag but a fixed DevTools port) and a
Chrome of yours attached: [real-chrome.md](real-chrome.md) (PP-621).

DataDome on g2.com, and Cloudflare's checkbox on nopecha, measured one variable at a time on tualh-laptop:
[datadome.md](datadome.md) (PP-630).
