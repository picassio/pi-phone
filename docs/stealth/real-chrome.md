# Your Chrome, and a Chrome of yours attached (PP-621)

Two ways Pi's browser can be a person's real Google Chrome on a machine:

1. **Your Chrome** (new): **Settings › Machines › Pi's browser here › Your Chrome (a copy)**
   (`browser.machineMode` `user`). pi-phone starts the machine's Google Chrome as a window on a copy of the Chrome
   profile the owner chose there (**Chrome profile** under it, or `browser.chromeProfile`). Design: DESIGN.md, "Pi's browser on a machine › Your Chrome". Code:
   `src/server/browser/machine-engine.ts` (`chromeProfileScript`, `copyLocalState`, `launchScript` with `mode: "user"`).
2. **A Chrome of yours attached** (`browser_attach`, the owner turned on remote debugging himself): Pi only attaches.
   Nothing of the browser changes: no user agent, size, touch or focus emulation, no script in its pages' world;
   `browser_size` answers that its pages keep the window's own size and identity. PP-619 built it; this change adds a
   test of it against a real Chrome (`test/browser-attach-chrome.test.ts`: a tab Pi opened tells a page the same user
   agent, platform, webdriver, languages, window, screen, pixel ratio and touch as a tab Pi never touched, before and
   after `browser_size phone`).

## What your Chrome's command line is

```
chrome --remote-debugging-port=<a free fixed port> --user-data-dir=~/.pi/mobile/browser/profile-copy about:blank
```

Nothing else: no `--headless`, no `--enable-automation`, no `--disable-blink-features`, no `--no-first-run`, no
`--no-sandbox`, no Chrome features, no window flags. Stealth (on by default) is only in the page's world, as in PP-619.

Which profile: the one the owner chose, by its name as Chrome shows it in `Local State` ("Tuấn") or its folder
("Profile 3"); never the one used last, which on the owner's laptop (30-odd work and client profiles) may be a
client's. None chosen, a name no profile has, or one two share: refused before anything is copied, with the list, e.g.
`Pi's browser as your Chrome on tualh-laptop copies one Chrome profile, and none is chosen: Pi's browser does not pick
one itself. Choose it in Settings › Machines › tualh-laptop › Chrome profile, or the setting browser.chromeProfile with
target tualh-laptop. Its Chrome profiles: "Tuấn", "Gấu", …`.

The copy: that profile's folder, without caches
(`Cache`, `Code Cache`, `GPUCache`, the Dawn and shader caches, `CacheStorage`, `ScriptCache`, `blob_storage`), the last
session's tabs (`Sessions`, `Current *`, `Last *`) and locks (LevelDB `LOCK`; `Singleton*`, `lockfile`,
`DevToolsActivePort` live beside the profiles and are never copied). Its `Local State` keeps only that profile and
`os_crypt` (the keys its cookies and passwords are encrypted with). A `First Run` file and `Preferences` marked as closed
cleanly. Made again at each start, removed when Pi's browser there stops; the person's own profile is only read.

## Measured

### Three things Chrome does (devbox-01, Google Chrome 157.0.8103.78, a window on Xvfb; laptop, Chrome 158.0.8127.108)

| What | Measured |
|---|---|
| `--remote-debugging-port=0` | **`navigator.webdriver` true** in every page, on Linux (157) and Windows (158), nothing attached; a fixed port (9555, 41234, 41237): false. So your Chrome takes a fixed port, the first of six random ones (20000–59999) nothing answers on. Chrome writes no `DevToolsActivePort` for a fixed port; the script keeps it in `user-port`. |
| DevTools on the default user data dir | Refused: "DevTools remote debugging requires a non-default data directory. Specify this using --user-data-dir." Hence the copy. |
| A window on a profile without `First Run` | No DevTools port at all until the welcome is through (8 s, no `DevToolsActivePort`); with the file, the port in under 6 s. |

The webdriver measurement: a page that sends `navigator.webdriver` to a local server, in Chrome started with only that
flag and a fresh profile (devbox: 3 runs of port 0, all true; 4 runs without the flag or with a fixed port, all false;
laptop, temporary profile in `%TEMP%`, read over DevTools: port 0 true twice, fixed port false).

### Tests (devbox-01, real Google Chrome 157 on Xvfb)

`test/browser-real-chrome.test.ts`, 5 tests:

- With Google Chrome: a person's profile made by Chrome itself, with a cookie, then Pi's browser as your Chrome there
  (stealth on): the browser process's command line is exactly `--remote-debugging-port=<5 digits>
  --user-data-dir=<copy> about:blank` (no `--enable-automation`, `--headless`, `--remote-debugging-pipe`,
  `--disable-blink-features`, `--no-sandbox`); `navigator.webdriver` false; `document.cookie` is the person's
  (`pi_session=signed-in`); the user agent has no `Headless`; the copy is gone after; the person's profile unchanged
  (each file's size and time; Chrome's own `Crash Reports` aside, which Chrome on Linux keeps there for every user
  data dir).
- With a stand-in Chrome: what is copied and what is not, the `Local State`, `Preferences`, a running copy kept, the
  copy removed on stop; the launch script's flags with stealth on and Chrome features set; the Windows task's
  arguments; every refusal (no Google Chrome, no profile, a file it cannot read, root, no curl, no display).

Results, 2026-12-10, on master `07f59ab5` with this change: `npm run check` clean; 11 files (these, the machine,
window, mode, attach, chrome-features and stealth ones, `stealth-facts`) 46/46 pass. The layout check of Settings ›
Machines with your Chrome chosen: 0 issues at 390, 1280 and 1920 px, as with a window (its first label, "Your Chrome
(a copy of your profile)", was cut at 390 px: now "Your Chrome (a copy)").

Again on master `0c522ab0` with the profile chosen (`browser.chromeProfile`): `npm run check` clean; browser-real-chrome,
the `browser-machine*` files, browser-attach-chrome, stealth-live and browser-panel-size-ui 31/31 pass; the sheet with
the Chrome profile row 0 issues at 390, 1280 and 1920 px.

### Bot detectors with your Chrome (devbox-01, `scripts/stealth-detectors.ts --mode user`)

A VM without a GPU, on Xvfb: Chrome with no flags has no WebGL there at all (a person's computer has a GPU); headless
and window mode get software WebGL from `--enable-unsafe-swiftshader`, which your Chrome does not get.

| Detector | Your Chrome, stealth off | Your Chrome, stealth on | Window mode, stealth on (PP-619) |
|---|---|---|---|
| sannysoft: WebDriver (New) | missing (passed) | missing (passed) | missing (passed) |
| sannysoft: red rows | 2 (WebGL vendor and renderer: no WebGL on this VM) | 2 (the same) | 0 |
| sannysoft: Fingerprint Scanner FAIL/WARN | 0 | 0 | 0 |
| sannysoft: user agent | Windows (stealth off: Pi's desktop emulation, as before PP-619) | Linux, `Chrome/157.0.0.0` | Linux |
| creepjs: headless / like headless / stealth | 0 % / 50 % / 0 % | 0 % / 50 % / 0 % | 0 % / 50 % / 0 % |
| browserleaks WebRTC: local IP | none (mDNS) | none | none |
| areyouheadless | 502 (site down) | 502 | 502 |
| Turnstile non-interactive (peet.ws) | Success | Success | Success |
| Turnstile managed (peet.ws) | the checkbox | the checkbox | the checkbox |

Pictures: `sannysoft-user.jpg`, `creepjs-user.jpg` (WebRTC addresses hidden), `turnstile-managed-user.jpg`,
`turnstile-noninteractive-user.jpg` (your Chrome, stealth on).

### On tualh-laptop

Not measured with your Chrome: its setting `browser.machineMode` is headless, and your Chrome would copy the owner's own
profile from `%LOCALAPPDATA%\Google\Chrome\User Data`, which this work does not touch. PP-618 measured a real Chrome
there (a copy of pi-phone's profile, a fixed port 9333, attached): webdriver false, sannysoft 0 red, creepjs headless
0 %, Turnstile managed and Cloudflare's interstitial at the checkbox.

For the owner, once a pi-phone build with this change is installed (about 5 minutes):

1. On tualh-laptop, close every Google Chrome window (Chrome on Windows locks its cookies while it runs; the copy
   stops with a message saying so). Stay signed in, screen unlocked.
2. On the phone: **Settings › Machines › tualh-laptop › Pi's browser here → Your Chrome (a copy)**, or
   ask Pi to set `browser.machineMode` to `user` for tualh-laptop and approve the card.
3. Just under it, **Chrome profile → Tuấn** (your own, not a client's), or ask Pi to set `browser.chromeProfile` to
   `Tuấn` for tualh-laptop and approve the card.
4. Tell Pi in a session: "PP-621: measure the laptop". Pi opens the five PP-618 pages with `browser_open` (machine
   tualh-laptop), reads the same values, and adds them here.
5. Afterwards set it back to *Headless (no window)* the same way: the copy is removed when Chrome stops.

## On the phone: the phone's own Chrome

Chrome for Android has DevTools on an abstract unix socket, `@chrome_devtools_remote`, only while USB debugging is on
(Developer options), and it lets only the `shell` user (adb) or root connect: pi-phone is another app with its own user,
so it cannot connect, and no permission an app can ask for changes that. Ways to it, all outside pi-phone:

- **From a machine over USB, today, with no change**: the phone plugged into one of the owner's machines with adb,
  `adb forward tcp:9333 localabstract:chrome_devtools_remote` there, then `browser_attach` (machine, port 9333). That
  is the attached path above: nothing of Chrome changes. Not tried here (no phone on a machine's USB); the profile line
  of the attach card would say "not known".
- **On the phone alone**: Wireless debugging (Android 11+) paired with a code, then an adb client inside pi-phone
  connecting to the phone itself (as Shizuku and LADB do). It needs the owner to turn on Developer options and pair,
  again after each reboot or network change, and an adb client (TLS pairing) in the app. Not built: it needs steps
  outside the app, as the task allows only when none are needed.

## What still shows

- **A VM without a GPU** has no WebGL in your Chrome (no flag gives it software WebGL). A person's computer has a GPU.
- **Turnstile managed** stays at the checkbox, as on every tier in PP-618.
- **TLS, HTTP/2**: Chrome's own (nothing changed).
- **Sync**: the copy is signed in to Chrome as the profile was, so Chrome Sync, when on in that profile, runs in the
  copy too (`--disable-sync` would stop it, a flag pages cannot see; left out as the task allows no other flag): pages
  Pi visits there may show in that account's history.
- **The panel's picture** when the window is covered or minimised: your Chrome gets none of window mode's flags that
  keep a covered window drawing.
- **Stealth off** keeps Pi's old desktop emulation (a Windows user agent on a Linux Chrome), as in every mode.
