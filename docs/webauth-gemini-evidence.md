# Web account providers: Gemini, six cases (PP-632)

Measured on tuanlh-devbox-01 (Chrome 157 from `/usr/bin/google-chrome`, Node 26.12), 2026-12-10, branch
`feat/pp-632-webauth-gemini`. "Stand-in" is a local HTTP server that answers like gemini.google.com (its page's
`SNlM0e`/`cfb2h` script, the `__Secure-1PSID` cookie, `StreamGenerate` in `rt=c` frames from
`test/fixtures/webauth/gemini-stream.txt`), so the tests touch no network. The fixtures are written by hand in
Gemini's frame shape; they are to be checked against a real answer once the owner has signed in (case 2, live).

| # | Case | Without network (tests) | Live, real gemini.google.com |
| --- | --- | --- | --- |
| 1 | Sign in | `webauth-chrome`: the sign-in's `PiBrowser` on `SignInEngine` (place `webauth:gemini`) shows its own tab only; closing it leaves the work tab. `webauth`: the view lists and closes only its tabs. `webauth-app`: off by default (no provider, no place, actions refused); on, `webauth-gemini/gemini` is Pi's; no `webauth.machine`, the status names the setting. | Profile made on the machine (`~/.pi/mobile/webauth/gemini/profile`), Chrome as a window (Xvfb :99) with stealth's flags. **The sign-in itself waits for the owner** (app_action `webauth.signIn` needs this build in the app). |
| 2 | Chat | `webauth-chrome`: the page's tokens read in a world of its own, the request sent from it with the page's cookie (`__Secure-1PSID` seen by the stand-in), `at` = the page's `SNlM0e`, answer = the fixture's text. `webauth-pi`: Pi's own `openai-completions` client through the loopback server: text, then a tool call, `stopReason: toolUse`. | Waits for the sign-in (`node scripts/webauth-live.ts chat "…"`). |
| 3 | Streaming | `webauth-chrome`: the stand-in's answer, sent in 30 ms pieces, came out in several text events. `webauth`: the fixture cut at 1, 7, 64, 1000 characters gives growing text; the server sends `chat.completion.chunk` events, then `[DONE]`. | Waits for the sign-in (the script prints each part with its time). |
| 4 | Stop midway | `webauth-chrome`: after the first text, Stop: the chat ends with the abort, the stand-in saw the request's connection close before its end, nothing is left in the tab's world, and the page's own world never had it. `webauth`: the fake tab's fetch got the abort; the loopback server aborts the backend when the client goes, and at its timeout (504). | Waits for the sign-in (`node scripts/webauth-live.ts stop "…"`). |
| 5 | Cookie expired | `webauth`: fake cookies: no `__Secure-1PSID`, one expired, one on another domain, the page without `SNlM0e`: each "sign in again" with its reason; signed out, nothing is sent; the server answers 401 `webauth_signin`, apart from 502 `webauth_model`. | `node scripts/webauth-live.ts check` on the new profile: `{"signedIn":false,"why":"Google has no session in this profile (no __Secure-1PSID cookie): nobody signed in, or Google signed it out."}`. `chat "hi"`: `ended: WebAuthError: Gemini is not signed in: … Sign in again (app_action webauth.signIn, site gemini).` after 6.2 s (page load), no request sent. |
| 6 | 429 | `webauth`: HTTP 429 and Gemini's error frame with code 1037 (`test/fixtures/webauth/gemini-limit.txt`) are `limit` errors; the account then rests 60 s, 120 s next time (to 30 min), ended by an answer that works; the server answers 429 with `Retry-After`; the daily count is kept across a restart and refused past `webauth.dailyLimit`. | Not provoked on purpose (the owner's rule): fixture only. |

Runs (`nice -n 10 node --test --test-concurrency=2`, HOME in a scratch folder, `PI_CHROME_NO_SANDBOX=1`):

- `test/webauth.test.ts`, `test/webauth-pi.test.ts`, `test/webauth-app.test.ts`, `test/webauth-chrome.test.ts`: 23 pass.
- Touched code's tests: `browser-chrome-features`, `browser-machine-window`, `browser-machine`, `browser-machine-mode`,
  `browser-machine-sessions`, `stealth-facts`, `stealth-units`, `screenshot-signed-in`, `custom-providers`,
  `custom-providers-moved`, `settings-tools`: 66 pass.
- `npm run check`: exit 0.

## For the live cases (after the owner signs in)

On the machine `webauth.machine` names, as its user, in a checkout of this branch:

```
node scripts/webauth-live.ts check
node scripts/webauth-live.ts chat "Count from 1 to 30, one number per line."
node scripts/webauth-live.ts stop "Write a long story about the sea."
```

Or from the app: pick `webauth-gemini/gemini` in a session, ask something long, press Stop midway, and look at
`app_action webauth.status`.
