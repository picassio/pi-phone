# The browser part (`pocket`, API version 2)

The browser part is an ES module the app loads in the tabs of the people its `access` lets in. Its default export gets
`pocket` and may return a cleanup function. No build step and no imports of the app's files: everything comes through
`pocket`. Start it with `export const pocketApi = 2;`.

```js
export const pocketApi = 2;
const WORDS = { vi: { "Focus timer": "Hẹn giờ tập trung" }, "zh-CN": { "Focus timer": "专注计时" } };

export default function create(pocket) {
    const { html, useState, Icon, StateTag, t, language } = pocket;
    const say = (english, vars) => t(WORDS[language()]?.[english] ?? english, vars);
    pocket.rail({ id: "main", title: say("Focus timer"), icon: "clock", page: "main" });
    pocket.page({ id: "main", title: say("Focus timer"), component: () => html`<p>${say("Focus timer")}</p>` });
}
```

## What it can add

Each takes an object with an `id` (letters, digits, `. _ : -`, up to 64) and answers `{ update(patch), remove() }`.
Adding the same id again replaces it. All of it goes when the module reloads or is turned off.

| Call | Fields | Where it shows |
|---|---|---|
| `pocket.rail(spec)` | `title`, `icon` or `iconPath`, `badge` (a number: 0 shows none, over 99 shows 99+; or short text), and one of `page`, `sheet`, `panelTab`, `overlay`, `run` | a button in the rail, after the app's own |
| `pocket.menu(spec)` | `label`, `hint`, and one of `page`, `sheet`, `panelTab`, `overlay`, `run` | a row in the menu |
| `pocket.launcher(spec)` | `label`, `detail`, `icon`, `keywords` (words), and one of `page`, `sheet`, `panelTab`, `overlay`, `run` | an action in the launcher (Ctrl+K) |
| `pocket.page(spec)` | `title`, `component`, `escape: false` (keeps Esc), `swipe: false` (keeps sideways swipes), `bare: true` (no title or close of the app's: it draws all of it, edge to edge, a canvas; its component gets `close`) | the conversation's place, with a title and a close button |
| `pocket.sheet(spec)` | `title`, `component`, `wide`, `bare` (draws its own header) | a sheet (a bottom sheet on a phone) |
| `pocket.dock(spec)` | `component` (gets `{ pocket, sessionId }`), `sessions(sessionId)` (true where it shows; every session without it) | a strip one line (32 px) high right above the message box; at most two modules' docks show, the newest loaded |
| `pocket.overlay(spec)` | `title`, `component`, `width` (whole px, 160 to 480; 240) | a small panel floating over the app, dragged by its title, closed with ×; where it was put is kept in that browser; on a phone it stays above the message box and the keyboard |
| `pocket.panelTab(spec)` | `title`, `icon`, `component` (gets `{ pocket, sessionId, close }`) | a tab in the side panel beside Pi's browser and computer, opened from the top bar's panel button; on a phone the panel covers the screen, as Pi's browser does |
| `pocket.sessionMenu(spec)` | `label`, `hint`, `run(sessionId)`, `row` (true: also a button on each session row), `running` (true: also a button on each session of Running now), `icon` or `iconPath` (the row button's) | a row in a session's menu (the top bar's title or ⋯); with `row: true` also an icon button at the right of each row in the session list, after the app's own, shown on hover or keyboard focus (the first 2 such buttons only; none on a touch screen, where the session's menu has it); with `running: true` an icon button on each session at work in Running now (the first 2) |

`page`, `sheet`, `panelTab` and `overlay` in a rail, menu or launcher spec are the ids of its own; `overlay` shows one
closed with × again (adding it again does too); `run` is a function. A component gets `{ pocket, close }` (and a sheet
the props it was opened with). A dock is one line: what does not fit is cut, so keep it to a few words and a button.

`pocket.theme({ "--accent": "#ff9e64", "--bg": "#101014" })` sets the app's colours while the module is on, over
Appearance's colours and the theme: only colour tokens (the palette's `--o-*` and the app's colours made from them;
`extension_inspect` lists them), each a CSS colour. Called again it replaces them; its answer's `remove()` takes them
away; they go when the module is turned off, and none apply in safe mode. When two modules set the same token, the
newest loaded wins, and `extension_inspect` says whose shows. Setting `--o-*` recolours everything made from them.

## Doing things

- `pocket.api(path, body?, { method? })`: calls its own routes (`/api/x/<name>/<path>`); no body gets, a body posts.
  Rejects with an Error holding the server's words: show it with `pocket.notify("error", error.message)`.
- `pocket.on(event, fn)`: hears `web.send(event, data)`; answers how to stop (return it from a `useEffect`).
- `pocket.notify(level, message)`: a notice, `info`, `warning` or `error` (5 in 5 s at most).
- `pocket.compose(text)`: puts text in the message box after what is there; the person sends it or not.
- `pocket.pickModel({ title?, sub?, value?, entries? })`: the app's model picker, as a session's model is picked (every
  signed-in account's models with their plan figures, search, favorites); answers `provider/id` (an account's provider
  is `provider~account`), the value of one of `entries` (`{ value, label, detail? }`, shown first), or null. It takes
  the sheet's place: open your sheet again after it answers.
- `pocket.pickFolder({ start?, title? })`: the app's folder picker; answers a path (`machine:<id>:<path>` on a
  machine) or null.
- `pocket.toolCall({ tool, label(args), subject?(args), summary?(args), icon? })`: how calls of its own tools show in
  the transcript.
- `pocket.openPage(id, props?)`, `pocket.closePage()`, `pocket.openSheet(id, props?)`, `pocket.closeSheet()`,
  `pocket.openPageOf(module, id)` (another module's page). A page's `props` (an object, JSON only: `{ focus: 12 }`)
  come to its component beside `pocket` and `close`, as a sheet's do; a link (`?page=`) opens it without.
- `pocket.showRunning()`: opens the app's Running now, as its rail button does.
- `pocket.openInterview(conversationId, callId)`: opens Pi's questions in the app's form (answers saved as one goes,
  Submit with some left out), as `host.sessions.list` gives them in an entry's `interview`.
- `pocket.useTalk(sessionId)`: a hook; a session's (or subagent's) conversation as a card shows it, while the component
  is drawn: `{ items, start, live }` or null until it comes. `items` are the newest 30 at most, oldest first: `{ id,
  kind: "user" | "assistant" | "steps" | "event", text?, count?, at?, from?, clipped? }` (Pi's words as Markdown, `at`
  the server's time, `steps` how many tool calls between); `start` says they begin the conversation; `live` is `{ busy,
  text?, steps }`, what Pi writes now. Updates come at most once a second. At most 12 at once in a tab: call it only for
  what is on screen. Each update is a new object, but the items that did not change are the same objects as before:
  keep an item's element by the item (a `WeakMap`) and it is not drawn again.
- `pocket.useDictation(boxRef, onText)` and `pocket.MicButton({ dictation })`: dictation into your own textarea, as the
  message box's mic does it; the button shows only where the browser can dictate and Menu › Dictation shows the mic.
- `pocket.useBack(open, close)`: a hook; a layer of your own over your page (a card opened over the whole screen) for
  as long as `open` is true: back (the phone's back, a swipe from its edge, the browser's) calls `close` before it
  closes the page, and `close` must make `open` false.
- `pocket.serverNow()`: the server's clock now, in milliseconds: times from `host.sessions` are the server's.
- `pocket.onConnect(listener)`: runs each time the tab's link to the server came back after it dropped, once its page
  is held again: what the server part sent meanwhile was lost (and its `web.follow` work stopped), so read again what
  the page shows. Returns `{ remove() }`.
- `pocket.unseen(sessionId)`: whether this browser has not seen how a session's last run ended, or the person marked it
  unread (the session list's bold title and dot; kept in each browser, so the server does not know it).
- `pocket.tick({ selector, variables, set(seconds, index) })`: what moves, on the app's one clock, never a looping CSS
  animation (the app refuses those: they keep the phone drawing and heat it). The elements `selector` finds get the CSS
  variables `set` answers (only those named in `variables`, `--a-z0-9-`) for the seconds since each appeared (`index`:
  its place among its siblings), 30 times a second, only while in view, on a page that shows, and never with reduced
  motion; its stylesheet draws them, with the still look as the fallback (`transform: translateY(calc(var(--hop, 0) *
  1%))`). Answers `{ remove() }`; it goes with this version. Move what has work to show; let what rests stand still, so
  the clock stops.
- `pocket.openConversation(id, { artifact?, version?, dictate? })`: opens a session as the app does (its page and
  sheets close; the server still checks access). `artifact` (with `version`, the latest without it) opens the artifact
  viewer on one of its artifacts; `dictate: true` starts dictation in its message box once that shows, never sending
  (a notice says when this browser cannot dictate). Use `dictate` only from a person's own tap, such as a row button:
  `pocket.sessionMenu({ id: "dictate", label: "Open and dictate", icon: "mic", row: true, run: (id) =>
  pocket.openConversation(id, { dictate: true }) })`.
- `pocket.formatAgo(at)` ("just now", "5m ago", "3h ago", then the date) and `pocket.formatDuration(ms)` ("18s",
  "2m 04s", "1h 02m"): times in the app's words and the person's language.
- `pocket.style("look.css")`: a stylesheet from its own folder (the folder form, `<name>/index.js`).
- `pocket.onDispose(fn)`: runs when this version goes: stop timers and listeners there.
- `pocket.me()` (`{ id, name, role }`), `pocket.conversationId()` (the open session, or null), `pocket.module`,
  `pocket.title`, `pocket.version`.

A module that calls `pocket` without end, or opens pages and sheets without end, is stopped in that tab, as one that
failed to load: what it added goes, and a notice says why.

## Drawing with the app's pieces

`h`, `html` (htm), `Fragment`, and the hooks `useState`, `useEffect`, `useLayoutEffect`, `useRef`, `useMemo`,
`useCallback`, `useReducer` are the app's own Preact. Its pieces:

- `Icon` `{ name, size }`: a line icon by name; sizes 16 in rows and buttons, 20 in heads and the rail, 24 in empty
  states, stroke 2 (the app's scale, PP-403). The names: menu, pip, more, close, send, stop, play, pause, mic, voice, speaker, micoff, clip, plus,
  artifact, folder, file, diff, back, clock, chevron, minus, down, up, eye, search, shield, board, external, key, users,
  sparkle, chat, fork, command, sidebar, tiles, grid, pin, star, palette, pulse, keyboard, swatch, home, archive,
  unarchive, unread, check, logout, globe, reload, copy, undo, phone, tablet, monitor, upload, download, terminal, fit,
  compact, wheel. An unknown name draws a square of four. `extension_inspect` lists the names this app has now.
- `Choice` `{ value, options: [{ value, label, detail? }], onChange(value), label, disabled?, placeholder? }`: the
  app's dropdown. `MultiChoice` `{ options: [{ value, label, detail?, group?, disabled?, chosen? }], onAdd(values),
  label, placeholder? }`: tick several. Never a system `<select>`.
- `StateTag` `{ tone: "ok" | "warn" | "err" | "off", label, title? }`: a state as a word and a dot.
- `Switch` `{ on, onChange, label, disabled? }`, `Loader` `{ label }`, `Spinner` `{ label }`, `Markdown` `{ text }`.
- The app's classes: `button` (with `primary`, `ghost`, `small`), `icon-button` (with `small`; give it an
  `aria-label`), `field` with a `<span class="label">` above its input, `label`, `muted`, `small`, `empty`.

## The theme's variables

Colours and corners come from the theme, so the drop-in follows every theme and light or dark: never colours of its
own. `extension_inspect` lists every one; the ones to use:

- Text: `--text`, `--body`, `--muted`, `--faint`. Grounds: `--bg`, `--panel`, `--card`, `--card-2`, `--raised`,
  `--hover`, `--pressed`. Lines: `--line`, `--line-strong`, `--hair`, `--hair-2`.
- Accent: `--accent`, `--accent-ink` (text on it), `--accent-fill`, `--accent-soft`, `--accent-line`. States: `--ok`,
  `--ok-soft`, `--warn`, `--warn-soft`, `--warn-line`, `--err`, `--err-soft`, `--err-line`.
- Corners: `--r-tag`, `--r-row`, `--r-control`, `--r-card`, `--r-window`, `--r-sheet`. Type: `--sans`, `--mono`.
  Shadows: `--shadow`, `--pop`.

Sizes in whole pixels: type 12, 13, 14, 16, 20 or 24; padding, margins and gaps on the 4 px grid. Weights 400 to 600.
Labels in sentence case, without letter spacing; a count is a plain number after its label ("Open 3").

## Words

Every word it shows goes through `t()`: `t(sentence, { name })`, `tn(n, one, other)` for a count, `tx(sentence,
{ name: element })` for a sentence with elements in it. The app's catalog has the app's own words only, so the drop-in
brings its own Vietnamese and Chinese: a `WORDS` table by language (`language()` is `"en"`, `"vi"` or `"zh-CN"`) and
`say = (english, vars) => t(WORDS[language()]?.[english] ?? english, vars)`. Placeholders stay as they are
(`{n}`); the English sentence is the key.

## Links and safe mode

- `http://127.0.0.1:8787/?page=<name>:<page id>` and `?sheet=<name>:<sheet id>` open its page or sheet once it loads
  (for `screenshot`).
- `?noext=1` opens the app with no browser parts (safe mode), for as long as the tab stays open: Menu › Extensions
  turns them back on.
- A browser part that fails to load says so in a notice and in Settings › Extensions; a component that throws shows
  "<title> failed: why" in its own place, and the rest of the app goes on. Either way the tab tells the server, and
  `extension_inspect` with the drop-in's name shows the newest such error, with what the browser part added once it
  loaded (its rail, menu, launcher, page and sheet ids).
