# Web account providers

PP-631 (epic), PP-632 (Gemini, this part). ChatGPT (PP-633) and Claude (PP-634) come in their own PRs.

Pi talks to a site's model through the owner's own account on that site, signed in in a browser profile of its own:
no OAuth, no API key. It is off by default (the setting `webauth.providers`), and off, none of it runs.

**Risks (the owner knows and accepts them):**

- Google's terms (and OpenAI's and Anthropic's, for the later sites) forbid automated access to their web apps.
- The account may be limited or locked for it; use an account you can afford to lose.

## Architecture

```
Pi (any session)                     pi-phone server (phone)                   machine (webauth.machine)
  model webauth-gemini/gemini   ──▶  127.0.0.1:<random port>/v1        ──CDP──▶  Chrome, a window, stealth on
  openai-completions client          Bearer <token of this start>               profile ~/.pi/mobile/webauth/gemini
                                     src/server/webauth/server.ts               work tab: gemini.google.com/app
                                       └ webauth.ts (queue, 429 rest,             └ fetch StreamGenerate in a world
                                         daily count) → providers/gemini.ts         of its own (not the page's)
```

- `src/server/webauth/profiles.ts`: each site's browser is Pi's browser's machine engine (`MachineEngine`) in a folder
  of its own, `~/.pi/mobile/webauth/<site>` on the machine (its profile in `profile/` there). Always a window (Google
  refuses to sign in a headless Chrome), with stealth's flags (no `navigator.webdriver`). One work tab per site stays
  open; requests run in it, in an isolated world (`Page.createIsolatedWorld`), so the page's scripts see none of it.
  Its tabs are in no `TabOwners`, and no `browser_*` tool reaches them.
- `login.ts`: `app_action webauth.signIn` opens the site's sign-in page in a real tab of that browser, shown in the
  asking session's Browser panel (place `webauth:<site>`). The owner taps **Take over** and signs in himself: the
  password and the second step go from his fingers to the page, never through a card, a tool or Pi. Pi's own browser
  tools keep acting on the session's own browser meanwhile. `app_action webauth.signInDone` checks the sign-in and
  closes the tab; the profile keeps it.
- `auth-check.ts`: Gemini is signed in when Google's session cookie `__Secure-1PSID` is there and not expired, and the
  Gemini page holds its `SNlM0e` token. Otherwise: "sign in again".
- `providers/gemini.ts`: reads `SNlM0e` (`at`) and `cfb2h` (`bl`) from the page's scripts' text, then posts the chat
  as one prompt to `/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=…&_hl=en&_reqid=…&rt=c`
  with `f.req=<JSON>&at=<token>`, with the page's own cookies. The answer streams as frames, each with the whole text so
  far; the new text goes out at once. A page older than 20 minutes, or one Gemini answers 400 (an old token), is loaded
  again first (once).
- `prompt.ts`: the chat becomes one prompt (system prompt, turns, tool results). Tools are described in it; the model
  calls one by writing `<tool_call>{"name": …, "arguments": {…}}</tool_call>`. Text before a call streams; the call is
  held back and read at the end. A call that cannot be read (not JSON, not ended, a tool not offered) is a clear error.
- `server.ts`: OpenAI's `GET /v1/models` and `POST /v1/chat/completions` (streaming only, `chat.completion.chunk`), on
  127.0.0.1 only, on a free port, with a random token made at each start (checked on every request, and the Host
  header too). Each request has 300 s; the client going away or the time running out aborts the request in the tab
  (its `AbortController`), not only the generator.
- `usage.ts`: one request at a time per account (the others queue), a rest after a 429 (60 s, doubling to 30 min,
  ended by an answer that works), and a count per day, kept in `<data>/webauth-usage.json`, against
  `webauth.dailyLimit` (200 by default).
- `custom-providers.ts` `registerLoopback`: each site is a custom provider `webauth-<site>` (`api: openai-completions`,
  base URL `http://127.0.0.1:<port>/v1`), registered in memory only: nothing in `models.json`. Its key is the token,
  given with `setRuntimeApiKey`, never in `process.env`, and hidden from what Pi and people read (`[webauth token]`,
  through `Secrets.hidden`).

Errors, as Pi shows them:

| What | Status before the stream | Error type |
| --- | --- | --- |
| Sign in again (no session, expired, 401/403) | 401 | `webauth_signin` |
| The model's error (5xx, an error frame, no text) | 502 | `webauth_model` |
| 429, Gemini's limit code (1037), the rest after it, the daily limit | 429 with `Retry-After` | `webauth_limit` |
| A tool call that cannot be read | 502 | `webauth_format` |
| 300 s passed | 504 | `webauth_timeout` |

After the stream started, the same error comes as an `error` event and the stream ends without `[DONE]`.

## Turning it on

Ask Pi, or use the settings tool (each change is a card the owner approves):

1. `webauth.machine`: the machine whose Chrome holds the accounts (a Linux machine with its desktop setup line in
   Menu › Computer control, or Windows signed in). It needs Google Chrome or Chromium (not only the headless tool).
2. `webauth.providers` → `on`. Pi gets `webauth-gemini/gemini` in its model pickers.
3. `app_action webauth.signIn` with `site: gemini` and this session's number. Open the session's Browser panel, tap
   **Take over**, sign in to the Google account in the page, hand it back.
4. `app_action webauth.signInDone` with `site: gemini`: "signed in", and the sign-in tab closes.
5. Pick the model `webauth-gemini/gemini` in a session.

`app_action webauth.status` says whether each account is signed in, its requests today, and any rest.

## Limits

- Text only: an image in the request is refused (the model is registered as text-only, so Pi does not send one).
- Each request sends the whole chat as one prompt and starts a new Gemini chat (each shows in the account's Gemini
  history). Long chats with Pi's large system prompt and tools may pass what Gemini's web app takes.
- One model: the account's default in gemini.google.com (no model choice yet).
- Tool calls are read from text: best effort. A model that writes one wrongly makes the turn fail with a clear error.
- The machine must be connected, with a display; the browser runs as a window there.
- 429s from Gemini are answered with a rest; nothing tries to provoke or get around them.

## Turning it off, removing it

- `webauth.providers` → `off`: the providers leave Pi, the server stops, the sign-in tab closes, the sites' Chromes
  stop. The profiles stay on the machine.
- `app_action webauth.forget` with `site: gemini`: stops its Chrome and deletes `~/.pi/mobile/webauth/gemini` on the
  machine (signed out there). Sign out of the session on Google's side too (myaccount.google.com › Security › Your
  devices) to end it everywhere.
- `webauth.machine` → `none`.

Evidence: [webauth-gemini-evidence.md](webauth-gemini-evidence.md).
