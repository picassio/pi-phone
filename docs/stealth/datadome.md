# DataDome on g2.com: a frame's screen gave headless Chrome away (PP-630)

The owner, 2026-12-10, build #588: his own Chrome on `tualh-laptop` opens https://www.g2.com. Pi's browser on the same
laptop and network (headless, stealth on, 412 px) got DataDome's slider "Automated activity… Use of developer or
inspection tools". Same IP, so the browser itself was detected.

## How DataDome decides here

Every fresh profile gets a 403 on its first request, with DataDome's device check in a frame of another site
(`geo.captcha-delivery.com/interstitial/`), passing or failing a window and headless alike. The check's verdict decides
what comes next:
- the page reloads with 200 about 10 s later (a window), or
- the frame becomes the slider (headless).

The request headers, TLS (JA4 `t13d1517h2_8daaf6152771_cb7bf5808d99`) and HTTP/2 fingerprint
(`52d84b11737d980aef856699f885ca86`) were the same headless and in a window (tls.peet.ws). So the deciding signal was
in the frame's JavaScript, not the request.

## One variable at a time

Laptop: Chrome 158.0.8127.108, Windows. Each run used a new temporary profile, so no DataDome cookie. Base: what build
#588 does (headless; stealth's flags; `--user-agent`; the identity, preload and `Page`/`Fetch`/auto-attach on the tab;
412×860 with a 1920×1080 screen by `setDeviceMetricsOverride`). Each row changes one thing from it.

| Run | Changed from base | g2.com |
|---|---|---|
| base | (none) | slider, 5 of 5 |
| window | a window instead of headless (all CDP and the preload kept) | page |
| window, nothing | a window, no stealth flags, no attach until after the load | page |
| headless, no attach | headless, no CDP before the load | slider |
| desktop size | 1280×800 instead of 412×860 | slider |
| no metrics | no `setDeviceMetricsOverride` | slider |
| pointer | `--blink-settings` with a fine pointer and hover, as the window has | slider |
| **screen** | **`--screen-info={1920x1080}`** | **page, 6 of 6** |
| screen + desktop | `--screen-info` and 1280×800 | page |
| screen + `Runtime.enable` | `--screen-info` and the Runtime domain on | page |
| screen + no stealth flags | `--screen-info`, no `--disable-blink-features=AutomationControlled` and the rest (identity and preload kept) | page |
| screen + stealth off | `--screen-info`, no flags, no `--user-agent`, no identity, no preload (HeadlessChrome) | slider |

What differed between headless and a window, read by a script in a page and in a frame of another site (each with
build #588's identity and preload):
- **the frame's `screen`: 800×600 headless (under a 1280×900 window), against 1920×1080 in the page**;
- `(pointer: fine)` and `(hover: hover)` false headless;
- `navigator.keyboard.getLayoutMap()` 0 keys headless;
- `screen.isExtended`;
- `mediaCapabilities` powerEfficient;
- `devicePixelRatio`.

`setDeviceMetricsOverride` reaches only the page's own process. A frame of another site runs in a process of its own
and still read headless Chrome's own 800×600 screen. Only that one change turned the slider into the page.

**Fix:** a headless Chrome with stealth starts with `--screen-info={1920x1080}` (`HEADLESS_STEALTH_FLAGS`), so every
frame has the screen the page has. A window has a real screen and does not get the flag.

## Live, through the app

Build #588's Pi's browser Chrome on the laptop was started again by hand as its launch script starts it, adding only
`--screen-info={1920x1080}`, and g2.com's cookies were removed. `browser_open machine: tualh-laptop` then gave
"Business Software and Services Reviews | G2". The same restart without the flag gave the slider.

| Before (build #588) | After (the flag) |
|---|---|
| ![slider](datadome-g2-before-headless.jpg) | ![page](datadome-g2-after-headless.jpg) |

(The IP and the request ID are hidden in the first picture.)

## nopecha's Cloudflare demo

https://nopecha.com/demo/cloudflare shows Turnstile's "Verify you are human" checkbox to everyone. A click as
`human.ts` gives it (a path of moves from a point in the view, then a press held 60 to 140 ms) went through to the demo
page and set `cf_clearance` (1,250 characters):
- with the flag: 2 of 3 clicks passed; the first, about 15 s after the load, reloaded the challenge;
- without the flag: 1 of 1 passed.

No picture puzzle came.

Pi's own tools cannot click it yet. The checkbox is in a closed shadow root in Cloudflare's frame, so
`browser_snapshot` lists no control for it. The test clicked by its point, with `human.ts`, on a DevTools connection of
its own.

![after the click](turnstile-nopecha-click-after.jpg)
