# Stealth on the phone (PP-620)

Pi's browser on the phone is the app's Android System WebView. With **Settings › Pi's browser › Stealth** on
(`browser.stealth`, the default) each tab the app makes is Chrome on Android instead of a WebView. How it works:
DESIGN.md, "Pi's browser on a machine › Stealth › The phone's WebView". Code: `android/.../PiBrowser.java`,
`ChromeIdentity.java`, `src/server/browser/stealth/preload-page.js` (`phonePreloadConfig`), `page.ts`
(`StealthOptions.device`), `pi-browser.ts` (`PhoneEngine`).

## Before (PP-618, and the headers read again on 2026-12-10)

Phone SM-F971B, Android 17, WebView 158.0.8127.92 (`docs/stealth/baseline.md` on `docs/pp-618-stealth-baseline`).

| What | Before |
|---|---|
| User agent | `Mozilla/5.0 (Linux; Android 17; SM-F971B Build/CP2A.260605.016; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/158.0.8127.92 Mobile Safari/537.36` |
| `Sec-CH-UA` | `"Chromium";v="158", "Not.A/Brand";v="24", "Android WebView";v="158"` |
| `X-Requested-With` | `io.piphone` (every request) |
| `Sec-Fetch-Dest` (navigation) | `document` (already as Chrome) |
| `Accept-Language` | `en-US,en;q=0.9,vi-VN;q=0.8,vi;q=0.7` (the phone's locales, already) |
| `window.chrome` | missing |
| plugins / mimeTypes | 0 / 0 (as Chrome on Android) |
| cores / memory / touch points | 8 / 8 / 5 (the phone's own) |
| WebRTC | host candidate with the LAN address (192.168.100.x), no mDNS |
| Pi in the page's world | `__piBrowser`, `__piDialogs`, `__piPermissions`, alert/confirm/prompt replaced (Pi read in the page's world) |
| sannysoft | 4 red of 11 (Chrome missing, Permissions, Plugins length, PluginArray); FP-Scanner table empty |
| creepjs | headless 0 %, like headless 50 %, stealth 0 %, 0 lies |

## What changes with stealth

| What | After (by design; measured on the phone once the APK is in) |
|---|---|
| User agent | `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36` (Chrome on Android's reduced one, the WebView's major version) |
| Client Hints | the WebView's brands in their order with "Google Chrome" for "Android WebView"; platform Android, `platformVersion` from `Build.VERSION.RELEASE` (17.0.0), model `Build.MODEL` (SM-F971B), mobile |
| `X-Requested-With` | none where the WebView has the Requested-With allow list (`setRequestedWithHeaderOriginAllowList`, empty). WebView 158 lacks it and sends it on every request: **`com.android.chrome`** in place of `io.piphone` (PiApplication gives Chromium Chrome's package name, Mihon's way), for the whole app; still a header Chrome never sends, and gone back to `io.piphone` if Chromium renames `ApkInfo` ([README](README.md#x-requested-with-on-the-phone-pp-620)) |
| `window.chrome` | `{loadTimes, csi}` as Chrome 157 has them, no `app`, no `runtime` |
| WebRTC | host candidates as `<uuid>.local`, related addresses 0.0.0.0 port 0; no LAN address in candidates, SDP, getStats or the selected pair |
| Pi in the page's world | nothing: reads in an isolated world, dialogs answered by the app |
| Input | a finger's taps (held 45–130 ms) and swipes, not mouse events |
| Layout | Chrome's viewport (a page's meta viewport, 980 px for a page without one) |

## Measured off the phone (devbox-01, Chrome 157 standing in for the WebView)

`test/browser-stealth-phone.test.ts`: a headless Chrome started with `--disable-features=WebRtcHideLocalIpsWithMdns`
(its host candidates then carry the computer's LAN address, as the WebView's do), `window.chrome` removed, the
phone's preload put in at each document's start, Pi's page with `device` stealth.

- Without the preload: the LAN address in the candidates (the test sees it). With it: none of the computer's addresses
  anywhere in what the page read (candidates, their JSON, the SDP, getStats read with forEach, for…of, values() and
  get(), the selected pair); each host candidate an mDNS name; the page's own two connections still open, by SDP and
  by trickled candidates.
- `window.chrome`: keys `loadTimes, csi`, writable/enumerable/configurable as Chrome's; both `function () { [native
  code] }`, name "", length 0, with a prototype; `loadTimes()`'s 13 keys in Chrome's order, `requestTime` =
  `timeOrigin`/1000; `csi()` `startE` = `timeOrigin`, `tran` 15. In a frame made by script too.
- Every WebRTC function put in place reads as native, from its realm and another frame's (equal to the Chrome without
  the preload).
- Pi's tap: `pointerdown` pointerType `touch`, trusted, held 40–300 ms, no mouse pointer moving before it; the scroll:
  swipes (touch events, no wheel), about the 85 % of the view asked; a permission asked comes on the preload's channel;
  dialogs come from the app (told whether to accept only when it changes).
- `ChromeIdentityTest` (JUnit, `gradlew testDebugUnitTest`): the user agent, the brands, Android's version and model.

## After: measure on the phone

Only the phone can show what the WebView and the app do (its user agent, Client Hints, headers, `addDocumentStartJavaScript`
in every frame, dialogs). Once the APK with PP-620 is installed (the release after the PR's merge, or a build of the
branch), in any session:

1. Settings › Pi's browser › Stealth: **On** (the default). Close Pi's browser's tabs if any were open from before the
   update (the setting's change closes them; so does a new APK).
2. Headers: `browser_open` `https://httpbin.org/headers` (`machine: "phone"`). Expect the user agent above, `Sec-Ch-Ua`
   with `"Google Chrome";v="158"` and no "Android WebView", `Sec-Fetch-Dest: document`, and `X-Requested-With:
   com.android.chrome` on WebView 158 (none on a WebView with the allow list; `io.piphone` was before, and is again if
   Chromium moved where it reads the name: then read RequestedWith.java's classes against Chromium's). Then each kind of request
   (PP-620's table in [README](README.md#x-requested-with-on-the-phone-pp-620)):
   1. Make a sink: `curl -s -X POST https://webhook.site/token -H 'Content-Type: application/json' -H 'Accept: application/json' -d '{"default_content":"ok","cors":true}'` (its `uuid`).
   2. `browser_open` `https://raw.githack.com/picassio/pi-phone/<commit>/docs/stealth/requested-with-probe.html?sink=<uuid>&kind=nav`
      (the first time, githack's notice: click "Open the page", then `browser_open` it again); it requests the sink as
      an image, a script, `fetch`, XHR and an iframe. Click "form POST", open the probe again, click "link to the
      sink"; `browser_open` `https://webhook.site/<uuid>?kind=pi-nav`; `browser_open`
      `https://httpbin.org/redirect-to?url=https%3A%2F%2Fwebhook.site%2F<uuid>%3Fkind%3Dredirect` (another site's
      redirect); reload it.
   3. Read `https://webhook.site/token/<uuid>/requests?sorting=oldest` (`Accept: application/json`): each request's
      `kind`, `from` and `headers["x-requested-with"]` (absent is none). Expected: every request
      `com.android.chrome`, the redirect's hop and the reload too.
   4. The app's own screen still works (it sends the same header to its server, which reads none): open a session,
      send a message.
3. Each detector page as PP-618 measured it (`browser_open`, wait 10–20 s, `browser_screenshot` with `full_page`, save
   under `docs/stealth/after/phone-<page>.jpg`, public IPs hidden by control index):
   - `https://bot.sannysoft.com/`: count the red rows (before 4 of 11). Expected: "Chrome" green (window.chrome);
     "Plugins Length" and "PluginArray" stay red, as they are for a real Chrome on Android (0 plugins); "Permissions"
     may stay red (it compares `Notification.permission`, which a WebView lacks: not faked). Note whether the
     FP-Scanner table fills now (empty before: its script failed).
   - `https://abrahamjuliot.github.io/creepjs/`: `.headless-rating`, `.like-headless-rating`, `.stealth-rating`
     textContent and the `.lies` count (before 0 % / 50 % / 0 % / 0). Navigator section: user agent and
     userAgentData without "Android WebView"; the Worker section's user agent (dedicated, shared and service workers:
     see "Still to see" below).
   - `https://browserleaks.com/webrtc`: no 192.168.x or other LAN address; the local address an mDNS `.local` name.
   - `https://arh.antoinevastel.com/bots/areyouheadless`: the verdict (502 on 2026-12-10).
   - Turnstile: `https://peet.ws/turnstile-test/non-interactive.html` and `managed.html`, and
     `https://nopecha.com/demo/cloudflare`; only watched, never clicked; `[name=cf-turnstile-response]` value length
     after 20–30 s.
4. Before, with the same APK: Settings › Pi's browser › Stealth **Off**, the same pages again (`docs/stealth/after/
   phone-off-<page>.jpg`); then **On** again.
5. Pi's ways: on a page with a button, `browser_click` (a tap), `browser_scroll` (swipes), and a `confirm()` with
   `accept_dialog` true and false: Pi is told "The page showed a dialog (confirm: …); it was accepted / declined".

Record the numbers in the table above and in PP-620.

## Still to see on the phone

- **Workers' user agent**: the WebView's `setUserAgentString` covers the page and, as Chrome does, dedicated workers;
  whether its service workers use it too is to be read in creepjs's Worker section. AndroidX has no Requested-With
  setting for a profile's service workers (only the default profile's `ServiceWorkerControllerCompat`), so a service
  worker's own fetches may still send `X-Requested-With` (on WebView 158 every request does, naming Chrome: README).
- **A frame whose document-start script the WebView does not run** (an `about:blank` frame a page writes into at once)
  would have the WebView's own WebRTC and no `window.chrome`: creepjs's iframe checks will show it.
- **What a WebView lacks against Chrome** and is not faked: `Notification` (undefined in a WebView, a constructor in
  Chrome), `PaymentRequest`, `PublicKeyCredential` (WebAuthn), the Web Share target, Chrome's own fonts list. Each
  would be a new lie; none is patched.
- **`chrome.loadTimes()` on Chrome 158 for Android**: its shape is Chrome 157's on Linux (the code is shared); not
  measured on a real Chrome for Android, which Pi cannot drive.
- **Desktop size**: the phone stays Chrome on Android, 1280 px wide; sites that pick by user agent serve their phone
  page there.
- **TLS and HTTP/2**: the WebView's network stack is Chrome's of the same version: nothing to change.
