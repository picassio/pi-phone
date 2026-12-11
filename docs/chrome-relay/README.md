# The Chrome relay: evidence (PP-636)

Pi's browser in the person's own Chrome on a laptop or VM, with no remote debugging flag: pi-phone's MV3 extension
(`native/chrome-relay/`), the relay host machine tool (`native/chrome-relay-host/`, `RELAY_TOOL`) and
`src/server/browser/relay-engine.ts`, behind the setting `browser.relay` (off by default). Design: DESIGN.md, "Pi's
browser on a machine › The Chrome relay". Measured 2026-12-10 on devbox-01.

## Real Chrome on Linux (devbox-01)

Playwright's Chromium 159 (Google Chrome 137 and later no longer loads an extension from the command line), a profile
of its own, the extension loaded with `--load-extension` (as Load unpacked does), the host started by its machine
tool's wrapper in the test's own home, and pi-phone's app as Pi uses it: `test/chrome-relay-chrome.test.ts`, 3 tests,
all passing. A DevTools port on a fixed port is the test's observer only (which tabs a debugger is on); the relay never
uses it.

To run it: `PI_CHROME_NO_SANDBOX=1 HOME=$(mktemp -d) node --test test/chrome-relay-chrome.test.ts` on a Linux machine
with Playwright's Chromium (`npx playwright install chromium`). It finds `chromium-*` under PLAYWRIGHT_BROWSERS_PATH,
the HOME's `~/.cache/ms-playwright`, or the user's own home's (a temporary HOME still finds it); `PI_RELAY_CHROMIUM`
names another. Without one, or with port 47913 taken, its 3 tests are skipped and say why.

| Step | Seen |
|---|---|
| Before Pi uses a tab | no debugger on any tab (tabs are announced only) |
| `browser_relay` | the card: `Let Pi's browser use your Chrome on devbox` · `Browser: Chrome/159.0.0.0 (pi-phone's relay extension)` · `Tab: Shop — http://127.0.0.1:…/shop, and those Pi opens there`; allowed; still no debugger |
| `browser_snapshot` | `Your cart`, `2 items, 39 euros`, `button "Check out"`; a debugger on that tab only |
| `browser_screenshot` | the picture below, with the layout check |
| `browser_relay status` | the host on 127.0.0.1:47913, the extension connected, the session using it, and the audit (`relay-status.txt`) |
| `browser_detach` | every tab the person's again, the host stopped; no debugger on any tab; the person's tab still open |
| A tab render (`renderInTabs`, as `screenshot` draws in a browser's tabs) over the relay | a tab of Pi's own, drawn at 390 px (a JPEG), closed; no debugger left |
| A page in Pi's tab | `navigator.webdriver` false while the relay debugs it (`relay-page-sees.json`) |
| Stop in the popup | the debugger gone from the tab, pi-phone told (`Relay.extension` stopped), Pi's next `browser_snapshot` refused with why; Resume connects again |

![What browser_screenshot got through the relay](relay-screenshot.jpg)

The popup, connected and after Stop (a tab of `chrome-extension://…/popup.html`, 344 px):

![The popup, connected, with Stop](popup-connected.png)
![The popup after Stop](popup-stopped.png)

## Tests with fakes (no network, no Chrome)

`test/chrome-relay.test.ts`, 17 tests: the extension's core with a fake `chrome.debugger` and a fake WebSocket (lazy
attach and the `Page.getFrameTree` probe, idle detach and re-attach, stable target ids across the worker's restart,
only the given tab, events and frames' sessions, the refused commands, Cancel and Stop); the host on loopback (a token
per start, its origin check, one pi-phone, pass-through, the end with pi-phone's connection, its socket's end too, the
grace); the whole chain from `Cdp` through `RelayHost`, the host and the extension (Cdp's wipe guard first, the
extension's refusals, the audit, release); the machine tool's install script on Linux and Windows; Open folder's
scripts; the prompt with the setting off. A negative control: without the host's `end` handler, the test "the host ends
when pi-phone's side goes without a word" fails (the host stayed in CLOSE-WAIT, as found on the devbox).

## Settings

`test/chrome-relay-ui.test.ts` (a real Chromium, the app's server): Settings › Machines with the setting off shows no
relay row; on, the row with its state, the steps, the folder with Copy and Open folder, and Check connection, nothing
past the row or the screen; Settings › Pi's browser › Chrome relay saves `browser.relay`.

Layout check (the screenshot tool's), Machines sheet, before (off) → after (on): 390 px issues 0 → 0, findings
`decoration` 1 → 5; 1280 px and 1920 px issues 0 → 0, `decoration` 1 → 6. The new ones are the monospace path and
`chrome://extensions` (code, on purpose) and the sheet's own lines brought into view; no cut text, overlap, contrast,
small text, emoji or tap target (a 28 px Copy link was found and made a button).

![Settings › Machines › Chrome relay at 390 px](machines-relay-on-390.jpg)
![At 1280 px](machines-relay-on-1280.jpg)
![At 1920 px](machines-relay-on-1920.jpg)
![Settings › Pi's browser › Chrome relay](browser-relay-setting-390.jpg)

## Several Chrome profiles (PP-642, relay 1.1.0)

Found on the owner's Windows laptop (Chrome 158): with the extension in more than one profile, the 1.0.0 host took
the first and answered every other `409 Conflict`; chrome://extensions › Errors filled with "WebSocket connection to
'ws://127.0.0.1:47913/extension' failed: … Unexpected response code: 409", and Pi got whichever profile connected first.

Measured on devbox-01 with Playwright's Chromium 159, two profiles (each its own profile folder, the extension loaded
in both), a host running and pi-phone connected, 15 s (`/extension` upgrades counted at the host):

| Host and extension | Connections to `/extension` | Answered |
|---|---|---|
| 1.0.0 and 1.0.0 (master) | 21 | 1 × 101, 20 × 409 |
| 1.1.0 and 1.1.0 | 2 | 2 × 101 |
| 1.0.0 host, 1.1.0 extension (not updated host) | 2 | 1 × 101, 1 × 409, then it waits (4 s, doubled up to 5 min) |

`test/chrome-relay-chrome.test.ts` "two Chrome profiles …": each profile named in its popup (Profile name, Save), both
connected at once, `browser_relay` without a profile gets the card that asks which (each named, with its tab in
front), the owner chooses one, `browser_snapshot` reads that profile's tab and the other profile's Chrome has no
debugger on any tab; each popup says which profile Pi uses; `browser_relay status` lists both and the audit names
the profile. The card's text:

```
Let Pi's browser use your Chrome on devbox: choose the profile
Machine: devbox
Chrome profiles connected (2):
1. "Pi work" (Chrome/159.0.0.0); tab in front: Pi's page — http://127.0.0.1:…/page
2. "Shopping" (Chrome/159.0.0.0); tab in front: Shop — http://127.0.0.1:…/shop
Tab: the chosen profile's tab in front, and those Pi opens there
```

With fakes (`test/chrome-relay.test.ts`, 5 tests more): the host with two profiles (none refused, commands only to
the one chosen, each told who uses which, a rename heard, Stop of either), an extension of 1.0.0 beside a new one
(a profile by its `instance`, its events only once chosen, nothing sent it that it does not know), the popup's name
and the backoff, and `browser_relay` through the app (the card, a wrong or missing choice refused, the profile
named, one not connected). `test/relay-profiles-ui.test.ts`: the card and Settings › Machines › Chrome relay with
two profiles at 390, 1280 and 1920 px, nothing to fix in them (layout check inside the card: 0 at each width; the
relay row: 0 after giving its Recent commands a 44 px summary and no boxes while closed, which the check counted as 3
covered lines and a 42 px tap target once a host had an audit).

![The card at 390 px](relay-profile-card-390.jpg)
![The card at 1280 px](relay-profile-card-1280.jpg)
![Settings › Machines › Chrome relay with two profiles, 390 px](machines-relay-profiles-390.jpg)

The popup now has its Profile name (the pictures above, `popup-connected.png`, are of 1.1.0).

## Not measured yet

- **The owner's Windows laptop**: the extension is loaded by the owner, in his own Chrome (Load unpacked), never by
  Pi. Steps in PP-636.
- The debugging bar itself: a headless Chromium draws none; in a window Chrome shows "“pi-phone relay” started
  debugging this browser" on the tab while Pi uses it.
