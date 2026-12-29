# pi-phone

A single-user pi agent as one Android app. No Termux needed at runtime: the APK carries a Termux-built userland
(node, bash, git, rg, ssh, ...) and the server, and shows the UI in a WebView.

Built from two upstreams, cut down to what this app needs:

- https://github.com/badlogic/pi-termux-mobile: the Android shell (plain Gradle, Java, no NDK), the embedded
  Termux runtime, and the APK workflow.
- https://github.com/TannerMidd/pi-pocket (MIT): the server and the web UI, written against pi-durable 1.1.0; we run
  it on the pi packages 1.11.0 (pi-durable, pi-ai, pi-coding-agent, pi-codemode, chord, pi-schema, pi-mcp), which
  `@earendil-works/pi-env` needs for remote machines. 1.11.0 (PP-684): no storage change (schema 3, `pi.live` 4, the same
  document and task versions), so no safety copy; a codemode script now parks while it waits only on parked calls (an
  approval), which a 1.10 would not resume. Claude Opus 5.6 and Sonnet 5.6 come with pi-ai's catalog (effort low to max),
  and refuse a strict tool whose schema holds a word outside JSON Schema: pi-phone's tools are sent non-strict (Pi
  Durable sets no `constrainedSampling`), and the wiki's lose the `"~optional"` TypeBox 1 put in them
  (`extensions/para.ts`, `jsonSchemaOnly`). A direct call of a tool only scripts reach says how to reach it
  (`extensions/codemode.ts`, `directCallError`, as Pi 1.11's `ToolDefinition.directCallError`, whose agent session
  pi-phone does not use). `models.json`'s decision and image models (`"type": "classifier" | "image"` with their own
  `api`) are kept and made in Settings › Providers (`custom-providers.ts`); image_generate makes a provider's image
  models through `ModelRuntime.generateImages`. The app's model runtime, one for every session and never replaced,
  retires last in `close` (`ModelRuntime.dispose`), so an OAuth refresh under way as the server stops is saved; so do the
  team server's own and the check runtimes (`model-refresh.ts`, `custom-providers.ts`). File tools keep a leading `@`
  and Unicode spaces, and an image read names its file (Pi Durable's own tools). 1.10.0 (PP-645, as pi-pocket 0.34.0's #589): the schema stays 3,
  but Pi Durable stores each conversation's `pi.live` at version 4 (a retry's `from`) the next time it writes it, and
  `pi.tool` at 5; Pi 1.8 refuses a version 4 document ("has newer version 4 than 3"), so the safety copy
  `pocket.sqlite.before-pi-1.10` comes first when every `pi.live` is older (`storage-upgrade.ts`, `newestLiveVersion`);
  there is no schema step. Pi sends only the prompt sections and tools that changed mid-conversation (a new one after
  the others until the next compaction). Pi's runtime adds the Google AI Ultra plan with Pi's own Google client,
  approved for Pi only: pi-phone takes it out of its runtimes (`pi-only-providers.ts`), refuses its sign-in, and the
  Providers sheet says why. Codemode's default inline budget became 0 (scripts look tools up with `api()`): Only mode
  keeps its own 3,000 tokens. 1.8.0 (PP-562, the owner's decision of 2026-12-04, past
  pi-pocket's 1.7.0 of fbad1090 and 9f6c413e): hook answers, wraps and tool parks are tagged (`{ kind: "continue" }`,
  `{ kind: "decline" }` / `{ kind: "summary" }`, `{ kind: "tool" }` / `{ kind: "section" }`, `{ kind: "sleep" }`; an
  untagged `beforeCompact` answer is not read, so self-compaction would ask a model), a tool's `execute` may park (a
  slot then is `waiting` or `sleeping`, shown as running), pi-ai left out `mapStopReasonString` (Antigravity's
  `stopReasonOf`), `undici` is 8.12.4. Its data is one way: Pi Durable 1.6 stores `pi.tool` at 4 and `pi.generation`
  at 3, and 1.8 moves the database to schema 3 (indexed strings as plain text, in one transaction as it opens), which
  no older Pi Durable opens; so the safety copy `pocket.sqlite.before-pi-1.8` comes first (`storage-upgrade.ts`; the
  copy's check and the upgrade in a worker, `storage-upgrade-worker.ts`, as on the server's thread they held it 126 s
  and 7 s with the phone's 9.6 GB database on the devbox, and it could not answer), with each step in the server's 503 answer (`startup-step.ts`, header `x-pi-phone-starting`) for the app's starting
  screen (`MainActivity.showStep`). Going back means putting that copy back (now `before-pi-1.10`). 1.5.2 (PP-510, as pi-pocket 85ed5da3 did): pi-ai reports Claude
  Code 2.1.322, as Anthropic refuses newer models below 2.1.290; chord's `Context` and `JsonValue` come from
  `@earendil-works/chord/context` and `/json`; pi-ai continues an Anthropic conversation as a message thread, so a call
  the billing patch changes is sent whole (`disableContinuation`, as pi-pocket e8d2b314). 1.5.0 (PP-378, as pi-pocket 0.28.0 did): pi-ai no longer exports
  TypeBox, so every tool schema is built with pi-schema's builders (`obj(..., { open: true })` keeps each tool's JSON
  Schema as TypeBox wrote it; `tool-schema.ts` has `literal` and `record`, the two kinds pi-schema writes otherwise),
  and drop-ins too, with no TypeBox shim (the owner's decision of 2026-11-03: one way; see Drop-in extensions);
  a watch listener takes one call (`{ kind, value }`), the app hears stored commits through `observeCommits`, a
  conversation's view holds only a window of the newest entries, so a room keeps the active transcript from
  `Conversation.context()` (read again after a new head marker); a run the server stopped with no retry left ends
  `interrupted`, counted as failed; a compaction names its `trigger`. Its data is one way: Pi Durable 1.5 stores
  `pi.live` at version 3 as soon as a session runs, and a pi-phone on 1.4 then stops at start with "Document …
  (pi.live) has newer version 3 than 1". The database schema stays 2, so the safety copy before Pi 1.4's upgrade
  (`storage-upgrade.ts`) is not made again: back up first (Menu › This phone › Back up). 1.2.0 renamed tool results' `content` to `output` (the old field is silently ignored:
  a tool answering with it gives the model nothing), made `bash`'s nonzero exits error results, and brought its own
  codemode and image reads, which replace pi-pocket's codemode extension here.
  Imported at commit `e5456a832d47e7154faf04320dd7602ae5051bf7` (see `UPSTREAM.md`); we own the fork from there.

## 1. Layout

```
android/          Android shell: MainActivity (WebView), PiService (foreground service), RuntimeInstaller
scripts/          package-rootfs.ts (Termux packages -> rootfs.bin), package-runtime.ts (server -> runtime.bin)
src/server/       pi-pocket server, cut down; cc-patch.ts, phone-settings.ts are ours
web/              pi-pocket web app (Preact + htm, no build step), cut down
test/             node:test
.github/workflows/build-apk.yml
```

## 2. Runtime on the phone

App id `io.piphone`. Ten characters, the same length as `com.termux`, so `package-rootfs.ts` rewrites every
`/data/data/com.termux` in the Termux packages (ELF binaries, scripts, symlinks) to `/data/data/io.piphone` without
moving a byte. Binaries then find their libraries, configs, helpers (`git`'s exec path, ssh's config, openssl's
certs), and script shebangs at the app's own prefix. Rebuilding Termux packages is not needed.

```
files/usr/        Termux prefix (rootfs.bin)
files/runtime/    the server: src/, web/, package.json, node_modules (runtime.bin)
files/home/       HOME: ~/.pi/agent (pi auth, settings, skills), ~/.pi-pocket (database, config, uploads)
files/home/work/  default working folder for new sessions
files/tmp/        TMPDIR
```

- targetSdk 28: Android 10+ forbids `execve()` of files in app data for targetSdk >= 29. Sideload only.
- `RuntimeInstaller` keeps two parts, rootfs (`files/usr`) and runtime (`files/runtime`), each with a version stamp.
  The APK's own parts are extracted when the APK is new (its versionCode differs from `files/.apk-version`); a
  downloaded update replaces one part later. Each extraction goes to a staging folder with the system `tar` and is
  swapped in, so a failed one leaves the part before it whole. A failed extraction is an error, never ignored.
  `home/` is never touched by an update.
- `PiService`: foreground service with a partial wake lock; runs
  `usr/bin/node runtime/src/server/main.ts --host 127.0.0.1 --port 8787 --cwd home/work`
  with `HOME`, `PREFIX`, `PATH`, `LD_LIBRARY_PATH`, `TMPDIR`, `SSL_CERT_FILE`, `LANG` set. Log in
  `files/log/server.log` (appended, never cut). An exception nothing caught is written there with its stack under a
  `FATAL` line before the server exits with 1 (`fatal.ts`).
- What server.log says when something stands still (PP-606, after a session that would not open and a reopened app that
  showed "Starting…" over a server that had run for a day, with nothing in the log). Every line that matters has its
  time: the server's errors and warnings (`stampConsole`), the start (`since:` under "pi-phone is running."), and the
  app's own `pi-phone app: <time> …` lines (`PiService.note`).
  - The loop watch (`loop-watch.ts`, `loop-watch-worker.ts`, `loop-watch-clock.ts`): the main thread beats every 0.5 s
    into a SharedArrayBuffer, and writes a label as it starts something (`loopLabel`: each HTTP request's method and
    path, never its query, a long path part left out; a session's first view on its event stream; each tool call, in
    `extensions/policy.ts`'s `beforeTool`; the app's opening). A worker reads both each second and, when the beat is
    older than 2 s, writes `pi-phone loop: <time> the server's event loop has stood still for N s (since …); last
    started: <label> (N s before it stood still); rss N MB, swap N MB; while still: …; likely <cause>` itself
    (`writeSync(2)`: the main thread's writes wait for its loop), again at 10, 30, 60, 120, 300 and 600 s, and `… runs
    again after about N s still` when it beats again; at most 20 stalls an hour, the next line counting those left out.
  - What a stall was (PP-611): at each look the worker probes the main thread (`/proc/self/task/<pid>/stat`: state,
    utime, stime, majflt) and the process (`/proc/self/stat`), every 0.25 s while the beat is late. Each line says,
    from its last probe before the stall to the newest, `cpu <main's> of <monotonic time> (sys …; process …), majflt N
    (main N), state R n S n D n` (sampled while it stood), `GC N s in N (longest N s, <kind>)` (the main thread's
    `PerformanceObserver` 'gc' adds each collection to the shared buffer; it is told only once its loop runs again,
    so the last line waits for its next beat, and lines during a stall say `GC not known yet`), `slept N s` (wall
    clock beyond monotonic: the phone suspended) and `watch late N s` (the worker's own probes late: the whole
    process stood), then `stallCause`'s likeliest cause. Cost while nothing stands still: a 0.5 s timer, a 1 s one in
    the worker reading two /proc files, a copy of at most 240 bytes per label, and one shared-buffer add per GC.
  - Which call a stall was in (PP-612): on the phone (build #572) 26 of 40 stalls were the main thread in system calls
    (2.4 to 2.8 s of kernel time in 3.5 s). V8's sampling profiler could name the code, but it can deadlock Node 26.12
    (`fix/pp-612`, not merged: a full GC's parallel evacuation and the profiler's code events want the same mutex), so
    the owner chose this instead (2026-12-08): `startLoopWatch` times, once, every synchronous call the main thread
    makes into the kernel (`slow-calls.ts`), replaced where every caller finds it: `DatabaseSync.prototype.exec` and
    `prepare`, `StatementSync.prototype.run`, `get`, `all`, `iterate` and each step of an iteration (its iterator's
    `next`), so Pi Durable's, pi-para's and qmd's SQLite too; `fs`'s and `zlib`'s `*Sync` functions; `child_process`'s
    `spawn`, `exec`, `execFile`, `fork` (their synchronous part, the fork) and `*Sync` forms. `syncBuiltinESMExports`
    passes them to named imports; a module that copied one out before the watch started keeps the untimed one, so the
    server starts it before loading the app. A timed call made inside another (`exec` → `execFile` → `spawn`) counts
    once. Each call reads the clock twice and adds to its kind's total; only one over 200 ms builds its text and its
    stack (`Error.captureStackTrace` after the call, without the timing's frame) and writes `pi-phone slow: <when it
    began> N ms <kind> <method> <what>; from <caller> < …` (6 frames; what: the SQL's first words with its literals as
    `?`, never `expandedSQL`; the path or fd; a command's first two words; zlib's input size), at most 200 an hour.
    Each also goes in a ring of the newest 16 in a SharedArrayBuffer (`slow-calls-shared.ts`), and each beat writes the
    totals by kind there, so the stall's `runs again` line ends with `; sync calls in it N s: sqlite N s in N, fs …;
    slow calls: N ms <what>; from … | …` (the 4 longest that ran between its last beat and its first after) or `no call
    over 200 ms`. Cost (`scripts/bench-slow-calls.ts`, devbox): see PP-612; on a 1.7 µs SQLite `get` about 0.35 µs,
    most of it the two clock reads (0.1 µs each with the devbox's kvm-clock).
    The wiki's worker thread (PP-615) times its own calls the same way: its lines read `pi-phone slow: <when> N ms in
    the wiki's worker: <kind> …`; they do not go in the main thread's ring, as they never hold its loop.
  - The web app's errors nobody caught (`error` with an ErrorEvent, `unhandledrejection`): `web/index.html` posts each
    once, at most 10 a page, to `POST /api/client-errors` (anyone signed in); `client-errors.ts` writes
    `pi-phone web: <time> an uncaught error in <person>'s page <path>: <message> (at <file:line:col>)` and the stack's
    first 12 lines, each field cut, through `Secrets.redact`, at most 20 a person in 10 minutes.
  - As the app opens, `ExitReasons` logs the app process's exits Android kept since the last ones logged
    (`ActivityManager.getHistoricalProcessExitReasons`, Android 11+): when, the reason in words, status, importance, RSS,
    PSS and Android's description (the newest logged kept in the shared preferences `exit-reasons`).
  - The page's renderer gone (`onRenderProcessGone`: a crash, or Android ending it for memory) is a `pi-phone app:`
    line, then the dead WebView is removed and destroyed and the activity made again, which opens the page it showed;
    without the handler Android ends the whole app. Only `MainActivity`'s WebView has it: Pi's browser, the screenshot
    renderer, the progress bubble and the assistant's sheet do not yet, and they share the renderer process.
  - Measured on the devbox (`scripts/bench-stall.ts`: a synthetic data folder, the real server, `GET /` asked every
    100 ms while a long session opens): opening a session with 12 000 entries since its last compaction (a first view
    of 31 MB) took 0.8 to 1.1 s and held the loop at most 0.25 s; `/s/<id>` answers in 5 ms. The app's opening holds
    it longest: 3 s with 300 sessions, 5.2 to 5.7 s with 5000, mostly Pi Durable reading each session's documents
    (`findDocument`, synchronous SQLite) at the start; on a phone several times that.
- A long session's first view comes in parts, newest first (PP-607). Built and sent at once, the 12 000-entry view
  (31 MB) held the loop 0.4 to 0.7 s on the devbox (`room.push` and the stream's `JSON.stringify`, and before them
  `Conversation.context()` reading the whole transcript from SQLite in one block, 0.2 s, and building the model's
  messages a room does not use).
  - A room reads its active transcript with `activeEntries` (`room.ts`): `Conversation.entries` 64 at a time, newest
    first, down to the newest head marker's head, the loop free between pages (`setImmediate`); the same entries as
    `context()` (`test/view-parts.test.ts`: no marker, a compaction, one that keeps entries, a fork, a reset).
  - A tab whose code takes protocol 4 (`PROTOCOL` in `web/store.js`) gets as its full view only the newest entries
    that fit `viewParts.bytes` (256 KB as JSON, each entry measured once), with `more`: how many older entries are
    still to come, and an `order` of what it has. Each next part is an ordinary update (`push(client, false)`, the
    entries from a lower place, `client.parts`), sent from a timer while what waits to go to the tab (`Client.backlog`:
    the stream's and its compressor's buffers, or a poller's queue) is under `viewParts.waiting` (1 MB); the last names
    no `more`. An entry that comes meanwhile goes as usual, in its place; a transcript read again (a compaction) sends
    what it has whole. A tab of older code (protocol 3 and below) gets its first view whole, as before: the parts are
    plain updates its code would merge, but its Find would take a half view for the whole one.
  - The web: `view.more` while parts come. The transcript shows the newest rows as before (the place it shows from is
    noted once there are a fresh open's rows), with "Loading earlier messages…" at its top while all it has show; the
    earlier history's button shows only once the head marker came, last. Find waits for the parts ("Loading the rest
    of this session…") before it searches the earlier history; a jump to a message not there yet waits for its part.
- Changes reads a long session's whole history without holding the loop (PP-608). On the owner's phone (build #569)
  `GET /api/c/993/changes` held it 7.5 s (#993: 40 000 entries, 150 MB), as the session's page asks for it on opening
  and the first look since a start read the whole history in one block; on the devbox (bench-stall, 40 000 entries,
  190 MB) 0.72-0.76 s, of which Pi Durable's SQLite read (its `parseJson`) about 0.7 s, then `piEdits` 0.24-0.28 s
  (each edit's path resolved through its links, 5 000 of them), and a warm look 0.24 s.
  - `Transcripts.entriesAfter` reads 64 entries a page, the loop free between pages (`setImmediate`), and keeps only
    what `keep` keeps of each (Changes: `editFacts`), not the whole projected history. Export and `forkBefore` read
    through it too.
  - `piEdits` resolves each path Pi wrote once (not once per write), lets the loop in every 20 ms (`SLICE_MS`), and
    gives the same list as before (merged through links: where Pi first wrote any of the names, at its newest write).
  - The counts of untracked files start one git a loop turn (`spawnTurn`): a process start takes about 14 ms on the
    phone, and 8 started together held its loop 110 ms.
  - Measured after: the devbox's loop never stood still over 24 ms for Changes (cold look 0.9-1.0 s in all, warm 0.08-
    0.11 s); the result is byte for byte the same (`test/changes-long-session.test.ts`, and the bench's data).
  - Still holding the loop (devbox, same data): the Markdown export 1.06-1.27 s (`transcriptMarkdown` about 0.3 s and
    `send`'s synchronous brotli of 47 MB about 0.67 s; 1.7-1.9 s before), the System prompt editor's first read 63 ms
    (`Conversation.context()`), Find's earlier history 20-23 ms a page.
  - Measured (`scripts/bench-stall.ts`, devbox, the 12 000-entry session, `GET /` every 50 ms): the loop's longest
    stand-still opening it went from 417 to 720 ms to 27 ms (none over 20 ms with the room open), the probe's slowest
    answer from 419 to 732 ms to 30 ms; the first view from 31 MB in 0.84 to 1.12 s to 254 KB in 22 to 29 ms (336 ms
    when the room first opens), the whole transcript in 0.95 to 1.5 s. In Chromium at phone size the first rows show
    after 141 to 173 ms instead of 1.13 to 1.19 s (716 ms instead of 1.86 s for a room not open yet).
- One server per data directory, also on phones that end the app's process but not its child (PP-198: the new server
  found `harness.lock` held by a live pid and exited 1). Before each start `PiService.stopEarlierServer` waits for the
  server a destroyed service stopped, and when the lock's pid is this app's `node` running this runtime's `main.ts`
  (`/proc/<pid>/cmdline`, real uid in `/proc/<pid>/status`, not a zombie) it sends SIGTERM, then SIGKILL after 11 s
  (the server's own stop limit is 10 s), writing a `pi-phone app:` line to server.log; another pid is never signalled.
  `onDestroy` stops the server the same way (SIGTERM, SIGKILL after 11 s). The server itself waits up to 10 s for a
  live lock holder (`waitForLock`, the holder's pid and command line logged), then fails with "pi-phone is still
  stopping its earlier server (pid N), so it cannot start. Restart the app." (never a file to delete). Closing, the
  app ends every voice call's sideband first (`VoiceBridge.closeAll`: a close OpenAI does not answer is ended after
  1.5 s, not ws's 30 s) and keeps what was said before the storage closes.
- The status screen (`assets/status.html`, `MainActivity.show`): progress, and a failure with its reason, the log's
  last error on top (a `FATAL` line before any other, with the stack under it), Copy log (its last 256 KB) and Share
  log (its last 4 MB as a file through the share sheet: `LogProvider`, not exported, read grant on the intent only),
  then the log's last 64 KB scrolled to its end (PP-198). The last error is looked for only from the newest start on
  (after the app's `pi-phone app: <time> starting the server (start N)` line, else the server's `pi-phone is running.`),
  and never in a session's failed answer (`[error] No answer (model_error): …`, a model's or provider's refusal), a
  `model_error` line, or the app's own lines (PP-656: Antigravity's license refusal from an hour before showed as the
  last error). A failure has Restart pi-phone (`PiService.restart`: the service stops and starts again, a new start),
  and the screen keeps watching the state, so a new start takes it back to waiting; Force stop is not the only way out.
  The runner's state is said only by the newest start (`RunnerState`: each runner's number; a runner from before a
  restart or a destroyed service never says FAILED or STOPPED over the start that replaced it). server.log gets the
  service's start and stop, a swipe from Recents, each server start, the runner's failure (`the runtime failed (start
  N): java.io.IOException: server exited with code 1`) and the failure the screen shows, each with its time.
- `MainActivity`: starts the service, waits for `GET /` to stop answering 503, reads `ownerToken` from
  `home/.pi-pocket/config.json`, loads `http://127.0.0.1:8787/login?token=...` in a WebView. `GET /` is asked with a
  2 s read limit (`answers()`): a server that runs (the service's state RUNNING, the app reopened) and does not answer
  in time is shown as busy, "The server isn't answering (busy N s)", the seconds from the first question it left
  unanswered, never as starting (PP-606); the screen first says "Connecting to the server…" then.
- Android 12+ phantom-process killer and OEM battery savers can still kill children; document the adb setting.

## 3. Server and UI: what we keep from pi-pocket

Kept: the durable core (`app`, `room`, `projection`, `timing`, `entry-format`, `fence`, `docs`, `host`, `reload`
for built-ins, `lock`, `errors`, `paths`, `http` + api/conversation/events/assets/io/sign-in routes), `commands`,
`resend`, `shell`, `titles`, `prompts`, `skills`, `models`, `project-model`, `model-refresh`, `running`,
`transcripts`, `providers`, `workspace`, `files`, `changes`, `branches`, `git`, `export`, `worktrees` (forks
and new sessions in a git worktree of their own; wired through session creation; new files are copied in only where
each folder on the way is a real folder inside the worktree and nothing is in their place, with `COPYFILE_EXCL`, so a
symbolic link committed where the folder now has new files cannot carry them out: those stay out, named in a warning
notice, PP-599 from pi-pocket #521), owner-only `config`/`auth`;
extensions `prompt`, `subagents`, `codemode`, `plan`, `artifacts` (restored 2026-10-17: the `artifact` tool, its
sheet and viewer, and `/a/`, which also serves the sandboxed frame that runs HTML blocks in replies), `schedules`
and `goals` (restored 2026-10-17 without their PiP ties: `/schedule`, the `schedule` tool, `/until`; a goal's check
runs through the session's environment, so on a machine it runs there). `pi-sessions` (continue a pi CLI session with its history),
with two changes: a session file can be imported (`POST /api/pi-sessions/import`, kept in
`~/.pi/agent/sessions/--imported--/`), and a session whose folder is not on the phone continues in a folder chosen
for it. The same reader is the base for pulling sessions from other machines over ssh later. `omarchy.ts` stays only for its `colors.toml` parser, which
theme palettes use. The web app's chat, composer, transcript,
diffs, files and changes, sessions, session tree, subagents board, sheets for those, and the `pocket` and
`lantern` themes.

Removed, and staying out (the owner's decision, 2026-10-17; lines a person draws on the Grid route messages with answers
back since PP-702, built against what went wrong with linked sessions: section 4, "Lines that carry messages"): PiP, Agent Teams and linked sessions, memory, triggers
(GitHub watches, repository watches, webhooks), the built-in browser, the extension gallery, Lancet
Guard (ONNX), Web Push, the share target, the launcher (access modes, tunnels, QR), and the repo extras (docs
site, nix, lint config).

Drop-ins are back (the owner's decision, 2026-10-26, PP-171; they were cut on 2026-10-17): the owner's own modules in
`<data>/extensions`, loaded after the built-in ones, each off until turned on in Settings › Extensions (see
"Drop-in extensions" in section 4). The gallery that installs them stays out: nothing downloads a drop-in.

Kept on purpose (the owner's decision, 2026-10-17: no more trimming): multiplayer (`collab`, `spend`, people,
invites, roles, peek tiles), theme editing and Omarchy palettes, the Walker-style launcher, and the extension web
layer (`extension-web.ts`, `extension-commands.ts`, `http/extension-routes.ts`, `web/extension-ui.js`). Do not cut
them. pi-pocket's Chromium driver lives on in `test/support/` for the UI tests.

Multiplayer reaches other devices over Tailscale only (the owner's decision, 2026-10-18; no Cloudflare, no LAN mode).
The server always listens on 127.0.0.1 for the WebView (`PiService.java` passes `--host 127.0.0.1`); Settings ›
Access (`web/sheets/access.js`, `GET|PUT /api/access`, config `tailscale`) turns on a second listener on the
phone's Tailscale address (100.64.0.0/10, from the Tailscale app's VPN), with the same handler and terminals
(`src/server/tailnet.ts`). It looks the address up every 10 s and follows it as the VPN comes and goes; while it
listens, `app.access` is that URL, so invite links point there.

Dictation came back on 2026-10-18 (the owner's decision): pi-pocket's `web/voice.js` (mic beside Send, words as they are
heard, Alt+V) as it was. Since PP-384 the mic beside Send is off until a person turns it on in Menu › Dictation (see
Appearance options per person); Alt+V dictates either way. WebView has no Web Speech API, so inside the app `web/android-speech.js` stands in
`SpeechRecognition` on Android's own `SpeechRecognizer` (`Dictation.java`, bridge methods `dictationAvailable`,
`startDictation(lang)`, `stopDictation`, `abortDictation`; events back to `window.__piPhoneSpeech`). Android hears one
utterance per start; the stand-in starts the next one itself while dictating continuously, keeps every result, and ends
after a quiet one. RECORD_AUDIO is asked the first time the mic is tapped. The language is the device's, or the one picked
in Settings › Dictation (`web/sheets/dictation.js`, kept in localStorage per device). Guests in a browser use its own.

pi-phone is also the phone's **digital assistant** (PP-146, from @yichan002's #3): a `VoiceInteractionService`
(`PiAssistant.java`, `res/xml/assistant.xml`) whose session (`PiAssistantSession.java`) is a see-through window over
the app in front, holding a WebView on `/?assist=1` (`web/assist.js`): the web app draws the backdrop and the sheet,
with the transcript's own components once a message went. Android lists an assistant only with a recognition service
of its own, and then makes it the phone's default recognizer; `PiRecognition.java` passes each request on to the
phone's real one, and dictation names that one too (`Recognizers.real`), never "the default", which would be itself.
The sheet cannot ask for the microphone (no activity): it sends the person to Menu › Assistant, where the app's window
can. Until the server answers, the window shows a one-line page and loads the sheet once it does, so nothing is heard
before it can be sent. The app in front comes from the assist data (its activity's package, its name only). The
choices (where the words go, Send or by themselves, the app noted or not) are the server's (`src/server/assistant.ts`),
so Pi changes them through the settings tools; "the last session" is the one the app's window kept in localStorage.

## 4. Ours

- **Claude Code billing patch** (`src/server/cc-patch.ts`, ported from picassio/pi-cc-patch): rewrites direct
  Anthropic OAuth payloads so Pro/Max quota is billed. Installed through `PocketApp`'s `configureModels`, which
  wraps `ModelRuntime.streamSimple` to add `onPayload`. Gated on the OAuth identity block, so API-key and other
  providers are untouched. Toggle and Claude Code version in `~/.pi-pocket/phone.json`
  (`{"claudeCodeBilling":{"enabled":true,"version":"2.1.322"}}`), re-read on change. The version is never older than
  the one pi-ai's user-agent reports (`CLAUDE_CODE_VERSION`, raised with each Pi update that raises pi-ai's): an older
  stored one is raised when read, and the team server raises an older phone's the same way (PP-510). A billed Anthropic
  call is sent whole, never as a thread continuation, which would leave out the billing header.
- **Google Antigravity** (PP-555, `src/server/antigravity.ts`; the owner's decision of 2026-11-23, personal use, the
  risk of a suspended Google account accepted): a native provider `google-antigravity` ("Google Antigravity")
  registered as the app opens, after the accounts. It has no models and sends nothing until the owner signs in. **Sign
  in with Google** (`loginLabel`) is the sign-in Google's `agy` CLI does on a machine with no browser, through the
  Providers sign-in card as other OAuth providers: the risk (an `info` event), Google's consent page (an `auth_url`
  event: `accounts.google.com/o/oauth2/auth` with agy's OAuth client, the one pi-mono v0.70.6 ships, base64 as it keeps
  it; PKCE S256 from a 32-byte verifier, a 16-byte state, `access_type=offline`, `prompt=consent`, agy's seven scopes,
  `redirect_uri=https://antigravity.google/oauth-callback`, the parameters in Go's order), then a `manual_code` prompt
  for the code that page shows (or the page's whole address, whose state must match). The code is traded at
  `oauth2.googleapis.com/token` as agy's Go client trades it (`authorization_code` with the verifier, the form by name,
  `User-Agent: Go-http-client/1.1`); the email comes from the ID token. The project: `loadCodeAssist` with
  `{metadata:{ideType:"ANTIGRAVITY"}}`; an account with none gets `onboardUser` on its default tier (`free-tier` when
  none is marked), and the long-running operation is asked again (`GET v1internal/<name>`, every 5 s, 2 minutes at
  most) until it is done with the project; a tier that needs a Cloud project of the owner's own (Workspace) is refused
  with its reason. The credential (Pi's `auth.json`, as other OAuth sign-ins) keeps the tokens, the project, the email,
  and the `os_type`/`arch` (this server's, in Go's names; Android as linux) and `auth_method` (`consumer`) for the
  User-Agent. Renewal is agy's too: the refresh token at the same endpoint. The code, the verifier and the tokens are
  never in an event, a log line or an error message.
  **Requests** go from this server on agy's wire (below): `https://daily-cloudcode-pa.googleapis.com/v1internal:*`,
  headers `Host`, `User-Agent: antigravity/cli/<AGY_VERSION> (aidev_client; os_type=…; arch=…; cl=<AGY_BUILD>;
  auth_method=…)`, `Content-Length`, `Authorization`, `Content-Type`, `Accept-Encoding: gzip`, and agy's envelope: `project`, `requestId` `agent/<cascade>/<ms>/<trajectory>/<step+1>`, `request.labels`,
  `request.sessionId` (a 63-bit number), `model` (agy's id with its effort), `userAgent: "antigravity"`, `requestType:
  "agent"`; cascade and trajectory are UUIDs made stable from the session id (agy's conversation is one trajectory
  across the person's messages, its steps and `request_id`'s count going on: PP-655, as agy 1.5.15's and 1.5.30's TUI
  send them, with `last_execution_id` in the labels from the second message on), and the labels carry agy 1.5.30's
  `trajectory_source: CORTEX_TRAJECTORY_SOURCE_CLI`. `generationConfig` is agy's
  for that model: its `maxOutputTokens`, and `thinkingConfig` with `thinkingLevel` LOW/MEDIUM/HIGH (or the number agy
  sends, 100 for xhigh) or `thinkingBudget` (GPT-OSS); pi's `temperature`, `maxTokens` and request headers are not sent,
  as agy sends none. Contents, tools (`parameters` for Claude, `parametersJsonSchema` otherwise), tool results with
  pictures and thought signatures are pi-ai's Google conversion (`api/google-shared`); the SSE stream is read as
  pi-ai's Google adapter reads it. **Models** are `fetchAvailableModels`' (what `agy models` lists:
  `agentModelSorts`, disabled ones left out), fetched by the provider's `fetchModels` in Pi's model refresh and once
  after signing in: one model per `groupedModels` family (`gemini-4-neon`, `claude-opus-5-5`, …) whose efforts are its
  thinking levels (`thinkingLevelMap` low/medium/high/xhigh, off and minimal unsupported), the others as they are
  (`gpt-oss-120b-medium`, the orchestrators). The answer is also the catalog each request reads its model's settings
  from, asked again once after a restart.
  **The wire** (PP-558, `src/server/agy-wire.ts`, measured on the devbox on 2026-11-23: a local CONNECT proxy read
  agy's ClientHello in each tunnel and relayed the bytes unchanged to Google; mitmproxy read the requests). agy 1.5.15
  is a Go 1.28 binary. To Google's API hosts (`daily-cloudcode-pa`, `aicode`, `www.googleapis.com`, `oauth2`) it speaks
  HTTP/1.1 (its ClientHello offers only `http/1.1` there; HTTP/2 only to Clearcut and gstatic). Requests go with Node's
  `node:https` (undici writes `connection: keep-alive` first and `content-length` last whatever it is given): headers in
  Go's order (`goHeaders`: Host, User-Agent, Content-Length, the rest by name, `Accept-Encoding: gzip` last), no
  `Connection` header (removed, the connection still kept), Go's own `User-Agent: Go-http-client/1.1` for the token
  endpoint and Google's userinfo, a kept-alive agent per app, no TLS resumption (Go keeps no session cache), and the
  app's proxy (`proxyEnv`, as Go reads `HTTPS_PROXY`). TLS (`AGY_TLS`): Go's 13 cipher suites (TLS 1.2's in Go's
  order), its groups (agy 1.5.30, Go 1.28: `X25519MLKEM768, SecP256r1MLKEM768, SecP384r1MLKEM1024, P-384, P-521,
  X25519, P-256` with key shares for X25519MLKEM768 and P-384; agy 1.5.15 had X25519 and P-256 first and an X25519
  share), its 13 signature algorithms (ML-DSA first) in order, ALPN `http/1.1`, TLS
  1.2–1.3, `status_request` asked for, no session ticket and no encrypt-then-MAC: the ciphers, groups, key shares,
  signature algorithms, ALPN and versions are Go's exactly. What OpenSSL does not let Node change: the TLS 1.3 suites
  come first (Go puts them last), the extension order is OpenSSL's, `psk_key_exchange_modes` is always sent, Go's
  `signed_certificate_timestamp` and `signature_algorithms_cert` are never sent, and with OpenSSL 3.5 (the devbox, CI)
  the EC point formats are three instead of Go's one (the phone's OpenSSL 3.6 sends one, as Go). So JA4 is
  `t13d1311h1_f57a46bbacb6_3ff081f16b5f` against agy's `t13d1312h1_f57a46bbacb6_f50d94e863eb` (the cipher part the
  same; was `t13d5212h1_b262b3658495_8e6e362c5eac` with undici's defaults), and JA3 differs. agy's own order was the
  same on every connection (no shuffling in this build). Also left as Node does it: one kept connection per host where
  agy opens several (its parts each have a client), and the `CONNECT` request to a proxy, which only the proxy sees.
  **Go's own TLS** (PP-559, `native/agy-tls`, `src/server/agy-tls-proxy.ts`; the owner's choice of 2026-11-23, over
  the line above that shipped no Go binary). A small Go program makes the HTTP/1.1 requests with Go's `net/http` and
  `crypto/tls`: its handshake is agy's. agy 1.5.30 (PP-655, 2026-12-13) is built with Go 1.28's development tree of
  2026-12-07, whose default ClientHello no released Go sends: P-384 and P-521 before X25519 and P-256, a P-384 key
  share, a GREASE `encrypted_client_hello` (on only for a module of `go 1.28`), no `signature_algorithms_cert`. So the
  program is built with Go at that commit (`scripts/go-for-agy-tls.sh`: GitHub's archive of golang/go, `make.bash`
  bootstrapped by Go 1.27, kept by CI's cache), with Go's default groups: JA4 `t13d1312h1_f57a46bbacb6_3f0b252f59a9`
  and JA3 the same as agy 1.5.30's, 1894 bytes like its (measured through the same CONNECT recorder; Go 1.27 gave
  agy 1.5.15's `t13d1312h1_f57a46bbacb6_f50d94e863eb`). The request is written as Go
  writes agy's: Host, User-Agent, Content-Length, the rest by name, `Accept-Encoding: gzip` last (Go's client adds it
  and unzips the answer), no `Connection`. Built by CI for the APK (`android-arm64`) and the server's tests and image
  (`linux-x64`, `linux-arm64`) with `scripts/build-agy-tls.sh`; never committed. The server talks to it over a Unix
  socket of its own in the app's temporary folder (`os.tmpdir()`: on the phone the app's TMPDIR, as `/tmp` is not
  writable there: PR #12's first version bound `/tmp/agy-tls.sock` and failed with `bind: permission denied` on
  the phone), owner-only (umask 077), the address in `X-Agy-Target`; it reaches only https on `googleapis.com`
  (`--allow` adds a plain-http host:port for tests) and ends when the server's pipe to it closes. The host's address
  comes from the server's own lookup (`X-Agy-Dial`, the system's resolver: Android's private DNS, a VPN): Go without
  cgo reads only `/etc/resolv.conf`, which Android has not, and asked `[::1]:53` on the phone (`lookup ... connection
  refused`, measured on 2026-11-23). Without the program
  (a checkout that did not build it) or when it does not start, the requests go on `agyTransport` above, said once
  in the app's log; one that stops starts again at the next request. Dictation's gRPC stream stays on Node's HTTP/2
  (`AGY_GRPC_TLS`). Reviewed and reworked from PR #12, whose first version committed the binaries, bound `/tmp`,
  sent bodies chunked with Node's `Connection: keep-alive` passed on, reached any address, and added Clearcut
  telemetry (left out: see below).
  **Background reads** (`AgyBackground`): while the provider is in use, this server makes the reads agy makes, with its
  headers, at its times: agy's start before an account's first turn (userinfo, loadCodeAssist, fetchAdminControls,
  fetchUserInfo, retrieveUserQuotaSummary, fetchAvailableModels, listExperiments, fetchConfig, cascadeNuxes, in agy's
  order with its repeats; its picture and gstatic's plugin lists left out), `fetchConfig` every minute,
  `loadCodeAssist` and `fetchAvailableModels` every six minutes, `fetchUserInfo` at a conversation's first turn, and
  the quota after a turn unless read in the last minute; they stop 30 minutes after the last turn, as agy stops when
  closed. The start's `fetchAvailableModels` is the catalog requests read. The quota (`retrieveUserQuotaSummary`: per
  group of models, a 5-hour and a weekly window) is the provider's usage bars (`usage-limits.ts`, windows with their
  `group`), never a call of its own: the bars asking when agy is not running start it, as opening agy would. **Never
  sent:** agy's telemetry (Clearcut `play.googleapis.com/log`, the `cclog` scope) and its writes (`writeTrajectoryAcls`):
  that would be made-up usage data in Google's systems, so it is not done even to look more like agy. Nor its
  `checkpoint` requests (a Gemini Flash Lite summary per conversation), which would spend the owner's quota.
  Providers shows the risk on its row (`AgyRisk`): Google's terms forbid third-party clients, accounts are being
  suspended, a suspension closes Antigravity, Gemini CLI and Code Assist with one appeal. Fingerprint and how it was
  captured: wiki `resources/antigravity-agy-fingerprint`.
  **Media** (PP-556/557, `src/server/antigravity-media.ts`, `AgyMedia` on the app, on the same sign-in and its
  `toAuth` key; nothing is listed or sent while signed out). It is the same agy as the provider (`AgyRuntime`): its
  Cloud Code calls go on the provider's transport (`agy-wire.ts`: HTTP/1.1, Go's headers and TLS, one pool), the media
  models come from the provider's catalog (`imageGenerationModelIds`, `audioTranscriptionModelIds`; the background
  reads keep it current), and a media call starts agy's background reads as a turn does (awaited, but for the mic) and
  reads the quota after it as after a turn. *Images* join `image_generate`'s
  providers (`image-gen.ts`, `google-antigravity/<id>`: the catalog's `imageGenerationModelIds` in its order, Nano
  Banana 3 `gemini-nano-banana-3` first since 2026-12-08, then Gemini 3.1 Flash Image; *Automatic* after ChatGPT and
  OpenRouter takes the first; on the plan, no money) as agy's `generate_image` asks (Nano Banana 3 in the same shape,
  nothing added: captured from agy 1.5.30 on 2026-12-13, PP-655): `POST v1internal:generateContent` with agy's
  headers, `{project, requestId:"image_gen/<ms>/<trajectory>/<step>", request:{contents:[{role:"user", parts:[{text}, inline
  images…]}], generationConfig:{candidateCount:1, imageConfig:{aspectRatio}}}, model, userAgent:"antigravity",
  requestType:"image_gen"}` (no labels, session id, system text or safety settings: agy sends none), at most three
  images to edit, aspect 1:1 unless asked. The id is agy 1.5.30's: its tool is called by its `image-generator`
  subagent, a trajectory of its own, so each picture gets a new trajectory, at step 2 for a new picture (the subagent's
  first request calls the tool) and 4 for an edit (it looks at the images first), whatever session asked (1.5.15's tool
  was the conversation's own: its trajectory and the step after the calling request, which pi-phone sent until PP-655). *Speech to text* is agy's dictation stream: gRPC
  over HTTP/2 (`node:http2`, grpc-go's ClientHello `AGY_GRPC_TLS`: Go's without the CBC suites, ALPN `h2` only;
  through the app's proxy with grpc-go's CONNECT; Node's own SETTINGS and window updates)
  to `aicode.googleapis.com` `/google.gca.aicode.v1alpha.PredictionService/BidiGenerateContent`, headers in grpc-go's
  order (the pseudo-headers, then
  `content-type: application/grpc`, `user-agent: grpc-go/1.86.0-dev`, `te: trailers`, the Bearer token); messages
  written by hand as protobuf, byte for byte as captured: the setup (the model, `5{6{1:1}}`, `8{}`), the activity's
  start, 16 kHz pcm16 in 40 ms messages (`audio/pcm;rate=16000`), then audio stream end + activity end; Google answers
  the running transcript (cumulative, field 11) and a final one of the last turn only (field 6). The end goes only once
  Google has been quiet for 1.5 s (it has read all the audio: an earlier end cuts the transcript), then the stream is
  half-closed; the transcript is the final when it covers at least 80% of the running one, else the running one. No
  language or hint is sent, as agy sends none. `audio_transcribe` with `audio.transcribeModel` = `antigravity` (offered
  while signed in; refused with a language or prompt) cuts each 16 kHz part into its stretches of speech by loudness
  (`speechSegments`: 30 ms frames, gaps up to 1.5 s joined, at most 45 s) and sends each in a stream of its own, one
  after another, all at once; the stretches are the utterances' times. The message box's dictation engine
  `antigravity` (Settings › Dictation, offered while signed in; `voice.engine`) cannot reach gRPC from a page and
  must not hold the token: `web/agy-dictation.js` records the mic at 16 kHz (Web Audio), posts about a quarter second
  at a time to `POST /api/voice/agy-dictation/<id>/audio`, which feeds the server's stream and answers the running
  transcript; `…/end` answers the settled one. A dictation the page stops feeding is closed after 30 s. *Text to
  speech*: none (no speech model in the catalog, the account's live voice off, the TTS id in agy's binary answered 404),
  so `audio_speak` stays on the ChatGPT sign-in.
- **GitHub sign-in** (`src/server/github-login.ts`, `web/sheets/github.js`): GitHub's device flow with `gh`'s own
  OAuth app; the token goes to `gh auth login --with-token`, then `gh auth setup-git`. The agent's `git` and `gh`
  use it for private repositories; it lives in the app's home folder, where the agent can read it.
- **CI watch** (`src/server/extensions/ci-watch.ts`): the `watch_ci` tool registers GitHub Actions runs (default: the
  runs of the commit just pushed: HEAD and the remote origin's owner/name, read with `git` where the session works, the
  phone or its machine, PP-443); a durable background task per run looks every 30 s with the app's `gh` and sends
  the conversation one `[ci-watch]` message when it finishes (conclusion, jobs, failed steps and the end of their log,
  fenced). Ends with its run, after 2 hours, after 6 failed looks in a row (it says so), or when stopped (the tool, or
  Stop in the bar above the message box). A stop also withdraws a report still queued behind Pi's run, in the same
  commit (`stopWatches`): a run already finished when watched reports at once, so before PP-503 a stop in that turn
  still let it through. Survives restarts. A rerun (PP-720): the watch keeps the run's attempt from its start and takes
  a completed status only of that attempt or a newer one, confirmed by a second look 10 s later; right after `gh run
  rerun`, GitHub can answer the previous attempt's completed status for a few seconds.
  While Pi works, the report goes as the setting `ciWatch.delivery` says (PP-761, `src/server/deliver.ts`): steer (the
  default) joins the running turn at its next step (`whenBusy: "steer"`, placed at the next `postTools` or `final`
  boundary), queue waits behind the run (`followUp`). Queue piled reports up behind long runs (8 in one, #993), and Pi
  worked on with old facts; steer is the owner's choice. Both keep the same guarantees: delivered once its entry is in
  the transcript, withdrawn by an abort (or left by a failed run, taken back once idle twice) and sent again under a
  new request id, so neither lost nor twice. One setting for every session; no per-session override, and no `delivery`
  argument on `watch_ci` (the tool's description stays as it was). Menu › Reports while Pi works
  (`web/sheets/reports.js`).
- **The dock's folding lists** (PP-760, `web/dock-fold.js`): past two rows, the queue and the CI bar fold to one line
  each (how many, the newest, a chevron; at most 48 px, 44 px to tap on a phone), which opens the rows in a list that
  scrolls inside; the open ones share 40% of the window (`dock.js` `shareFolds`), so eight runs and eight messages no
  longer take half a phone's screen. Folded by default; the choice is kept per session in the browser
  (`pocket.dockFold.<id>`). Two rows or fewer show as before. Open, the CI list has Stop watching all
  (`ci-watch/stop` with `all`, as `watch_ci` stop without a run).
- **SSH keys** (`src/server/ssh-keys.ts`, `ssh-agent.ts`, `web/sheets/ssh-keys.js`): the app's keys for machines,
  one per purpose, never as private key files.
  - **Storage:** private keys are in the app's own database (`app.sqlite`, table `pocket_ssh_keys`, `app-database.ts`;
    in Pi Durable's `pocket.sqlite` before PP-382, moved out as the app starts). Public keys are in `<data>/ssh/keys/<id>.pub`, and names in `keys.json`.
  - **The agent:** `SshAgent` runs OpenSSH's `ssh-agent -D -a <data>/ssh/agent.sock` with the server, gives it each
    key on `ssh-add -`'s stdin, and starts it again if it ends.
  - **Generating and importing:** keys are ed25519 with no passphrase (background work has nobody to ask), and pass
    through a scratch folder in `<data>/ssh` (mode 700) only for `ssh-keygen`.
  - **Moving in:** keys from before (`~/.ssh/keys/<id>`) move in once at startup (`SshKeys.open`). Each must derive
    its public key, is stored, then its files are deleted; a mismatch stays and shows as its row's problem.
  - Each machine is assigned one key (Machines, next).
- **Devices** (`src/server/devices.ts`, `config.ts` `StoredDevice`, `auth.ts`; owner's decisions of 2026-10-19, wiki:
  pi-phone-sign-in-management): each sign-in is a device with a token of its own (sha256 in `config.json` `devices`),
  named from its browser, with created, last seen (written at most once a minute) and address. Login links,
  invites (an owner invite included) and Sign out every device make one (`Auth.signIn`); the cookie holds the
  device's token, so a person's own token never leaves the server. `Auth.session` reads a device's cookie first, then
  an old-style cookie holding a person's token (`legacy`: upgraded to a device on `GET /api/me`, so no one signs in
  again), then `Bearer` (the phone's service, the renderer). `GET /api/devices`: the owner's list is everyone's, others
  see their own; `POST /api/devices/<id>/sign-out`: the owner any, others their own; the device's tabs close (each
  event connection carries its device). `POST /api/sign-out-everywhere`: every other device of the person's, and a new
  token for them (`rotateOwnerToken`, or `rotateUserToken`). Removing a person removes their devices. **Web push**
  (PP-564; pi-pocket 3c74dadb, ea1e2444): `POST /api/push` binds the subscription to the device signed in there
  (`PushSubscriptionRecord.device`; none: refused), and `WebPush.list()` keeps only those whose device is still the
  owner's, forgetting the rest from `web-push.json` (both sign-outs call it), so a signed-out browser gets no more
  pushes and one from before devices none. Each push names its device; `web/sw.js` shows it only when
  `GET /api/push/device` (this browser's device; null for others) answers the same, so one the push service kept
  for a browser since signed out stays hidden. The phone's app
  (its WebView, `; wv)` from this phone) stays one device, replaced at each of its sign-ins, and signs in again by itself
  through the bridge's `signIn()`. People shows Devices ("Your devices" for others).
  **Recovery code** (break glass, owner's request of 2026-10-19): `POST /api/recovery-code` makes one **only from the app
  on the phone** (the owner's app device, from this phone, no `x-forwarded-for`; others get 403), shown once,
  kept as a sha256 (`config.recovery`), and ends the one before; six groups of four from 31 letters and digits (~120
  bits). `POST /recover` (same site only) with it signs the browser in as the owner, a device of its own, once, and adds a
  `security` phone event (PiService shows those even with the app in front, and opens the app). Wrong codes: 5 in 15
  minutes, then 429 for 15. The sign-in screen takes it as typed (spaces, dashes, capitals).
- **Choice** (`web/ui.js`): the sheets' dropdowns (Web access, Dictation, a machine's key, Ports) in the app's own
  style, the model and branch menus' `.pop-menu` rows, not the system's `<select>`: fixed to the screen under its field (over
  it with too little room), closed by a tap elsewhere, a scroll, a resize, or Escape. **Settings by link:** `/?sheet=<name>`
  opens a settings sheet (`LINKED_SHEETS` in `app.js`), so Pi can screenshot the app's own sheets after changing them.
- **Code review** (`src/server/review.ts`, the `review` tool in `extensions/subagents.ts`, `web/sheets/review.js`,
  `web/review-card.js`; PP-357, the owner's mockup of 2026-11-02 after research PP-309, wiki
  `resources/pi-review-research`): `review` start looks the target up where the session works (`app.runIn`: the phone
  or a machine): uncommitted changes (`git status`), a branch (merge base, its upstream first), a commit, a GitHub pull
  request (`gh pr view`, then `git fetch origin pull/<n>/head <base>` and the merge base: nothing is checked out; the
  reviewer reads with `git diff` and `git show <head>:<path>`), or folders. It spawns `review-<target>` through the
  `subagent` tool's own code (models, thinking and reports as for any subagent) with read-only tools (read, bash, grep,
  find, ls) and one message: pi-review's rubric (`third_party/pi-review/REVIEW_RUBRIC.md`, MIT, as upstream wrote it),
  the target's instructions, a focus, `REVIEW_GUIDELINES.md` from the repository's top, and pi-phone's output format,
  which ends with a `review-result` JSON block (verdict, findings P0 to P3 with file, line, body and suggestion,
  callouts). The record keeps `review` (label, files, the pull request's repo, number, head and merge base). The report
  draws as a card when its block parses (else as any report); Fix these uses `insertIntoComposer`; Post to GitHub asks
  Pi to run `review` post, which reads the reviewer's last answer, asks the person on a card, and posts
  `repos/<repo>/pulls/<n>/reviews` with `gh api` (line comments on lines `git diff <base> <head>` shows, the rest in the
  summary; "Request changes" for a P0 or P1, else "Comment", never "Approve"). `/review …` in the message box goes to
  Pi expanded (`expandReviewCommand`): the command as typed, then a `<review-request>` the transcript hides. `/review`
  alone opens the sheet (`GET /api/c/:id/review-targets`: `gh pr list`, the last commits, whether there are guidelines;
  branches from `.../branches`). Tests: `test/review.test.ts`, `test/review-ui.test.ts`.
- **`/better`** (`src/server/better.ts`, `src/server/better-runs.ts`, `web/better.js`; PP-506, a port of Nico Bailon's
  [pi-better](https://github.com/nicobailon/pi-better) 0.2.0, MIT, built on Felix Rieseberg's "Depth" prompt):
  `/better [prompt]` is one of the message box's own commands (`web/commands.js`, `BUILT_IN_COMMANDS`), for every
  session on the phone or a machine; it calls `POST /api/c/:id/better` and sends nothing to Pi.
  - **The helper is a fork of the session, owned by a durable task.** `pocket.better` (in `pocket-core`, so no module
    can be off for it) is a background task of the session: `fork` reads the session's context and forks it
    (`tx.forkConversation`, task-owned) at `closedCutoff`, the newest entry after which every tool call has its
    result (Pi at work has an answer whose calls still run); before the first message it creates a task-owned
    conversation, which starts as a copy of the session's agent. The same commit copies the session's provider
    identity (`ProviderDoc.sessionId`, OpenAI's `prompt_cache_key`) and marks the helper (`BetterHelperDoc`: its
    session, its cutoff). `ask` submits helper.md, the prompt and pi-better's "## Return" (`buildHelperTask`, under a
    request id the task's, so a restart finds the same submission), waits for the answer (20 minutes, then the helper's
    run is aborted), reads the last answer with text among the helper's own entries, and parses the last
    `<improved-prompt>` block whose tag opens a line (`parseMarkedPrompt`). The result goes into the session's
    `BetterDoc` (`last`: the prompt or the reason, by the task id and for the person who asked), which the view shows
    (`better`) and the model never sees; `run` holds the one under way (a second start is refused: one at a time).
    Stop is `abortTask`: the helper is the task's, so its run stops with it, and the abort handler writes "cancelled".
  - **Why a fork, and not the alternatives.** (1) pi-better's own way, a `pi -p --fork` process, needs Pi's CLI and
    its session file where the session works; pi-phone's sessions live in Pi Durable, and a machine session's tools
    run through pi-env, not a local `pi`. (2) A subagent (the `subagent` tool, as `/review` does) starts with a fresh
    context, its own instructions and a shorter tool list: a different opening, so nothing comes from the cache, and
    no copy of the chat. (3) A one-off request beside the session (`side-model.ts`) has no tools, so it could not read
    the code. (4) A loop of our own that sends the session's messages and runs tools by hand would duplicate Pi
    Durable's generation (retries, limits, compaction, tool tasks, machines). A fork is Pi Durable's own: the helper's
    first request is the session's transcript up to the cutoff, with the same system entries and tool loadout (they are
    positional), then the session's last answer and the task, so it starts with exactly the opening the provider
    cached; its tools are the session's, built by `HarnessOptions.env` from its folder, so on a machine it reads there;
    retries, the limit gate and spend work as for any run. `test/better.test.ts` checks the first request starts with
    the session's last request, message for message, with nothing between it and the task; and, as pi-ai's Anthropic
    provider sends both (a stub `fetch` catches the bodies), that the helper's body up to the session's last message is
    the session's byte for byte: model, thinking, system blocks, tools, and each cache marker's ttl (PP-508).
  - **The same prompt.** Sections render for the helper as for its session: the app treats a helper as its session's
    (`#parents`, so `rootOf`, `requesterOf`, spend, secrets, hidden values and the cache's retention follow), and the
    sections that read the conversation's own state read the session's (`host.betterSessionOf`): the wiki's (it names
    the session), the board's (PP-508: the helper's said "as in session #N, which this subagent works for") and
    Getting started's. Any section that differs changes the request's system blocks, which come before the messages:
    Anthropic then reads nothing from the cache and writes the whole context again (live, #993's first /better wrote
    305,705 tokens, $1.53).
  - **Read only.** pocket-core's `helperToolHook` (`beforeTool`) refuses in a helper every tool but read, grep, find, ls
    and bash, naming those the helper has. The tool list itself stays the session's, as pi-better keeps it, since
    narrowing it would change the opening. bash may still write; helper.md tells it not to, as upstream.
  - **Never in the session's context.** The session gets no entry; a helper is not compacted (`afterRun` skips it).
  - **Progress.** `BetterRuns` follows each helper's commits (300 ms at most), reads its own entries (after the cutoff)
    and its streaming answer (`LiveDoc.generation.message`): the step ("(1)" to "(4)" at a line's start, then the
    `<improved-prompt>` line), the tools with their results, newest last (`helperProgress`, `toolLabel` as
    pi-better's), and the session's view gets them. `web/better.js` draws the two rows in the dock (a six-cell meter,
    the step, the time, Stop; the newest whole tool chips, a count), the short forms on a phone, and puts the result in
    the box of the person who asked, above their draft, once per browser (`pocket.betterApplied`). A failure is a
    notice; one without a rewrite opens the helper, whose transcript holds the whole reply. Esc on a desktop stops the
    helper first (`stopBetterOnEscape`), then Pi as before.
  - **Subagent briefs.** A `subagent` spawn or send whose message starts with `/better` runs the same task with
    `kind: "brief"` (brief.md, `buildBriefTask`), owned by the tool call, which waits: the subagent gets the checked
    brief, or the call fails and the subagent never starts. Nothing in Pi's prompt says so (no prompt change).
  - **Left out.** `/better-boomerang` (the chat answers as a hidden turn, then rewinds): pi-phone has no tree to rewind
    to; Pi Durable could only hide the turn with omit edits, which keep it in the transcript and the session's
    history, and a busy session would have to wait. The fork already gives what boomerang is for: open the helper and
    watch it work, with the session untouched. pi-better's `better` setting (another model for the helper) is left out
    too: the helper runs on the session's model, which the cache needs, and models are the person's to choose.
  - Tests: `test/better.test.ts`, `test/better-ui.test.ts`, the machine case in `test/remote-session.test.ts`.
- **The library of skills and commands** (`src/server/library.ts`, PP-466 under epic PP-464; the owner's decisions of
  2026-11-09): the owner's own skills and slash commands, kept in the app and seen only where pinned.
  - **Storage:** the current files at `<data>/library/skills/<name>/` (an Agent Skills folder) and
    `<data>/library/commands/<name>.md` (a prompt template, as Pi's: `description`, `argument-hint`, `$ARGUMENTS`,
    `$1`…); sessions read these paths, so an edit shows at the same place. Each version's files in
    `<data>/library/.versions/<kind>/<name>/<n>/`; items, versions and pins in `app.sqlite` (`pocket_library_items`,
    `_versions`, `_pins`). A save writes version n+1 and makes it current (files swapped in beside the old folder,
    then renamed); undo and restore only move which version is current, so a save after them is one past the newest
    again. 50 versions kept, never the current one. Names by the Agent Skills rule, unique per kind (a skill and a
    command may share one: `/skill:x` and `/x`); SKILL.md's `name` must be its name; text files at plain relative
    paths only, 100 files and 1 MB at most; `scripts/` files are made executable.
  - **Pins:** `session` (a conversation id: it and its subagents, matched up the subagent chain), `board` (a project
    key: sessions whose board mode, their own or the nearest parent's as the board tools find it, is on with that
    project), `all`. Only the owner's sessions (the root's `createdBy` is the owner, or unset) have any: team sharing
    is not in this version.
  - **Loading:** `skillPlaces` takes the pinned SKILL.md files as one more place, after Pi's (project `.pi/skills`,
    `.agents/skills`, settings paths, `~/.pi/agent/skills`, `~/.agents/skills`) and before the app's built-in skills;
    the first of a name wins, as before. So a hand-placed skill of the owner's or the project's beats a library one of
    the same name (it is what Pi's CLI sees too, and the owner put it there on purpose), and a library one beats the
    app's bundled ones (the owner chose to pin it). `GET /api/c/<id>/library` says which pinned skill is shadowed and
    by what. The prompt's skills cache keys on the folder, the pinned files and `Library.revision` (bumped by every
    change), so a pin, unpin or edit loads again from the next request. Frozen skills (`frozenSkills`): a pin or unpin
    changes the names, so the section is sent again; an edit that only rewords a description is not (the session reads
    the newest SKILL.md at the same path anyway); live sends it. On a machine, the pinned skills are a second
    `skillBundle` placed by `MachineSkills` (own key by their files' hash), listed first and deduplicated by name with
    the app's and the tools'; a failed copy adds one line saying so.
  - **Commands:** pinned ones are appended to `promptTemplates(id)` after Pi's (first wins), marked `library` in
    `GET /api/c/<id>/prompts`; `submit` expands them as templates. `POST /api/c/<id>/library-command` fills one as
    typed for the message box: the composer's send, for a library template (`parseTemplate` with `library`), calls it
    and puts the text into the box instead of sending (PP-467); the hint under the box says so. A Pi template of the
    same name is not a library one, and sends as before.
  - **API** (owner only): `GET /api/library`; `GET|PUT|DELETE /api/library/<kind>/<name>` (PUT `{files}` for a skill,
    `{content}` for a command, `note`); `GET …/versions`, `GET …/versions/<n>`, `POST …/restore {n}`, `POST …/undo`;
    `PUT …/pins {scope, target, pinned}`. The same as `App.library*` methods for Pi's tools (PP-468), which add the
    cards. Tests: `test/library.test.ts`, the machine case in `test/remote-session.test.ts`.
  - **The page** (`web/library.js`, PP-467): Menu › Skills & commands opens it in the page slot (`page.module`
    `library`, as kept pages and the gateway's are: `APP_PAGES` in `extension-ui.js` keeps the module sync from closing
    them), `/?page=library:skills|commands` by link. Tabs and search over `GET /api/library` (each item's `versions`
    count is in it); the item beside the list on ≥960 px, alone with Back below. Pins: the Every session `Switch`,
    sessions by `MultiChoice` (its search is the session picker), boards by `Choice` from the Projects extension's
    list. The editor holds a skill's files (a `Choice` of paths, add and remove one) or a command's text, and saves
    them whole with a note; Versions lists them with Undo and Restore; Delete asks on an inline card (not
    `confirm()`), as the owner asked for a card. Keep on the rail is the owner's `libraryOnRail` (`POST /api/me`,
    `library.onRail` for `setting_change`, `library-rail` to their tabs), a rail button before the extensions'.
  - **Session menu:** Skills & commands (`library-session` sheet, `/s/<id>?sheet=library-session` by link): a
    `Switch` per item pins it to that session; a board pin on its board and an every-session pin show as `StateTag`s.
  - **Board settings** (`projects-web`): the owner sees every item with a switch that pins it to the board, through
    the Projects extension's `GET|PUT /api/x/projects/projects/<key>/library` (host `libraryBoard`,
    `libraryPinBoard`), since an extension's browser part reaches only its own routes. Test:
    `test/library-ui.test.ts` (Chrome, 390/1280/1920 px, layout check's must-fix kinds 0).
  - **Pi's tools** (`src/server/extensions/library.ts`, module "Skills & commands", PP-468): `skill_save` (name,
    description, body, other files, files to remove; SKILL.md's front matter is written by the tool, keeping keys the
    owner added), `command_save` (name, description, template, argument hint), `library_pin` (session, by default this
    one's root; board; every session; on or off), `library_list` (read only: items, pins, versions; one item's files of
    any kept version), `library_undo` (the version before, or a named one) and `library_delete`. All six are deferred
    (the base prompt pays nothing; skill-creator's description in the skills list is what points Pi at the library,
    and its body names the tools to load: adding "skill and command library" to the tool_search note changed no
    scenario in prompt-eval, so the note stayed as it was). Each change asks on a card (`form: { type: "library" }`,
    `web/library-card.js`): a save shows every file whole and, for an edit, the unified diff (the whole content then
    a tap away); a pin, an undo (with its diff) and a delete say what and where it is pinned. Pi only drafts: nothing
    is written before Approve, and an item whose version changed while the card waited is not overwritten (the tool
    says so). The owner's alone: a guest's session is refused before any card, and only the owner's Approve counts
    (`answerApproval`). Tests: `test/library-tools.test.ts`, `test/library-card-ui.test.ts`.
  - **skill-creator** (`src/skills/skill-creator/`, PP-465/468): the app's skill on writing a skill or a command Pi
    uses well (the research: wiki `resources/agent-skill-writing-best-practices`), in every session's skills list
    with a short description (200 characters at most) that also covers pinning, listing and undoing, naming the tools
    above. Measured with prompt-eval (Haiku 5.5, 10 runs): "make a /ssp-review command" and "what skills do I have"
    10/10, "undo the last change to my ssp-review skill" and "pin it to session 42" about 5/10 (Haiku sometimes looks
    for a file on disk instead), near misses 10/10 left alone. A forced-evaluation line for pinned skills ("decide for
    each whether it applies") was measured and left out: pinned skills were read 30/30 without it, a symptom-only
    request 8/10 → 10/10 with it, within noise.
- **Review's comments and checkpoints** (`src/server/review-loop.ts`, `web/diff.js`; PP-358, the owner's mockup of
  2026-11-02, after pi-review-loop): a checkpoint is a git commit of the whole working folder (untracked files too,
  ignored ones not) made with a temporary index (`read-tree HEAD`, `add -A`, `write-tree`, `commit-tree` on HEAD) and
  kept by `refs/pi-phone/review/<sha>`: the person's index, stash and branches do not change. "Since last review"
  (Review's default once there is a commit) is `git diff` from the checkpoint (HEAD before the first) to a snapshot
  tree made the same way (`GET /api/c/:id/review-loop?since=1` gives its `base`, `current` and files;
  `.../review-loop/diff?base&current&path` each diff). vs HEAD is the Changes list as before, with a "reviewed" chip on
  files not in the since list. Comments (`ReviewLoopDoc`, with the session, `fork: "current"`): a file, a side (new,
  old, or file), a line, the mode the old side meant (since or head) and words; `POST/PUT/DELETE
  .../review-loop/comments`. A line number's tap in Review opens the comment box under its row (`CommentRows` in both
  layouts), the file header's note button a note above its lines. Send review (`POST .../review-loop/send`) composes
  pi-review-loop's feedback ("Please address the following review feedback: 1. path:line (current|reviewed|HEAD)"),
  checkpoints, clears the comments, and the app puts the text in the message box (`insertIntoComposer`). Git runs
  where the session works (`app.runIn`). Tests: `test/review-loop.test.ts`, `test/review-loop-ui.test.ts`.
- **StateTag** (`web/ui.js`, PP-330; also to extensions as `pocket.StateTag`): a thing's state at the end of its title
  line as a word and a small dot in the theme's green, yellow, red, muted or accent ("Connected", "Ready", "Needs sign-in",
  "On", "Key decision"), never a ✓ or ⚠ dingbat. pi-phone's own screens had unslop's pass (PP-328, the owner's OK on the mockups of
  2026-11-02); `test/unslop-ui.test.ts` holds them to it. Its rules for `web/style.css`: whole-pixel type sizes, 12 px at the
  least (PP-399: the 8 to 11 px and under-0.86rem sizes went to 12; the subagents board's 8 px state squares keep
  theirs; avatars under 24 px show one initial) and then 13, 14, 16, 20, 24, a few 15 in tight places; contrast by
  token (PP-399, the owner's rule): words at 4.5:1 or more, hints (counts, times, keys) at 3:1 or more, with every
  palette that comes with the app on the ground, cards, raised segments and selected rows: `--muted` is the body 88 %
  toward the ground (92 % light), `--faint` 66 % (75 % light), a light palette's `--accent` and code colors 78 % and 66 %
  toward black (its fills keep the palette's accent), a dark palette's code colors that read under 4.5:1 on code's
  ground lifted toward white in oklab, a percent at a time, only as far as 4.5:1 takes them (`web/code-ink.js`, set by
  `themeVars` in the palette layer; miasma, solitude, matte-black and six more had some, PP-406; the rest keep the
  palette's), section and group titles (`.group-title`, a menu's or the board's headings) as words in `--muted`, not
  hints in `--faint` (PP-406), and words in a color on its own tint (initials, a board column's
  count) mix `--tint-ink-share` toward `--tint-ink-toward`; `test/theme-contrast.test.ts` computes them for every
  palette. Taps (PP-400): `.button` and a dropdown (`.choice`) are 40 px tall, a small button 40 on touch, a search field (the session list's, the pickers': models, branches, a list's
  choices) 40 on touch (PP-427); a smaller
  control that keeps its look (a chip, New, the composer's icons, a list's head, the top bar's branch tag and its
  24 px usage meter, PP-406) takes a 40 px tap through a `::before` or `::after` layer on `(pointer: coarse)`, kept
  inside a scrolling row's padding, which would clip it; the subagents bar and a watched CI run are 40 px rows, with
  8 px status dots on the grid (PP-406). The grid
  (PP-401): padding, gaps, corners and sizes from 12 px up in whole pixels on the 4 px grid, a value halfway between
  two going to the one on the 8 px grid (6 and 10 to 8, 14 and 18 to 16); rem paddings as pixels; corners from the
  `--r-*` tokens (2, 4, 8, 8, 12, 12, 16, 20, 24), never a token plus or minus a pixel; rows' lines in whole pixels
  (a session row 52, the title 48, a sheet's list row 44, its separator drawn as an inset shadow, not a border).
  Android's font scale reaches the WebView as text zoom (108 % on the owner's phone, PP-427): it multiplies every px font
  size and line height, so there a row as tall as its lines leaves the grid (a model row 54.88 for 52, 72.16 for 68),
  and no CSS rounds after the zoom. Decided in PP-433 (of three ways: text zoom off in `MainActivity`, which takes the
  font size away from people who need it; leaving the reports; or this): the app keeps the person's font scale, and the
  layout check measures control heights as at 100 %. It reads the zoom from a probe (a 100 px font computes as 108),
  takes back the part of a height that lines of text make (a box of lines gives its content height unless it is taller
  than its lines; a box of boxes, its rows, the tallest in each; a box taller than its children, none; a height CSS
  sets, none: a `height`, a `min-height` that holds the box, a `max-height` that caps it, read from the computed value
  (Typed OM) where `getComputedStyle` gives auto as px; PP-537, auton-ui's 16 px CitationChip read as 14.8; PP-538:
  words beside boxes, as in a flex button's anonymous item, are a box of their lines, auton-ui's DataTable sort button
  read as 29.59 for 28; an input or select as tall as its own line gives that line, not one stretched taller; a
  textarea of whole lines gives them, and one its script sizes to its scrollHeight in its style gives what the zoom
  added to the whole pixel it is at 100 %, the MentionInput composer read as 42 for 40), tests that on
  the grid ("control height at 100 % text"), and says the zoom in its report. The grid holds at 100 %, which the UI
  tests measure. A button laid over a box to make it one tap target (the top bar's `.title-open`, absolute, inset 0)
  has no lines of its own, so it takes the lines of the box it fills (PP-406: it was reported at 45.6 for 44).
  Picture thumbnails (PP-406): a row's are 140 px tall, their hairline drawn by `::after` over the picture's edge rather
  than a border around it (142); a lone one is its picture's height at the picture's shape, which is not a size of the
  design, so the check does not measure on the grid a control as tall as its one picture with `height: auto` (read
  with `computedStyleMap()`), unless a max-height holds it.
  Blocks as tall as their words (a message, the message box, a task's card) grow by their text's line height. Weights 400 to 600, section labels in sentence case without
  letter spacing, counts as a plain number after the label ("Settled 50"), paddings, margins and gaps on the 4 px grid
  (2 px steps and 1 to 3 px nudges inside small controls), icons on one scale with one stroke (PP-403): 16 px in
  rows, buttons and chips (12 and 14 went to 16), 20 in the rail, the top bar and sheet heads (18 to 22 went to 20),
  24 in empty states (26 and 28 went to 24), stroke 2 (the `Icon` default and the dominant one: the 2.2, 2.4, 2.5 and
  3.5 overrides went, and a step's marks are icons at 16 in their 20 px circle, not 10 px drawings at 1.7), no hue
  gradients. Icons are line icons from `ICONS` (`Icon`, or `iconElement` for Markdown built
  outside Preact), never emoji or symbol glyphs as icons (PP-402: React was `☺+`, tool calls `▣`/`◍`/`▦`/`⚙`, a
  subagent's row `✓`/`■`, attachments `📄`/`📎`/`🖼`): a tool call's line names one (`describeCall`'s `icon`, an `ICONS`
  name), peek tiles draw it, and rows of words only (`nowDoing`) leave it out. No side stripes (PP-416, the owner's
  picks of 2026-11-06 on the mockup pp416-side-tab-mockup, after Impeccable's scan in PP-411): a block that stands out
  says so with a border, a tint, an icon or a word, never a coloured `border-left` or inset shadow on one side. An
  interview's key question (weight critical) has its accent border and a `StateTag` "Key decision" (tone `accent`); the
  quoted passage above the message box a 1 px `--hair-2` frame with the reply arrow in the accent; Review's comments
  and file notes their 7 % accent tint, rounded all round, led by the chat icon. The memory lesson rules that had one
  went (no markup since 95e1298e). `test/side-stripes-ui.test.ts` holds them to it with the layout check's side-tab
  count. The Providers list shows once the plan limits and the OpenAI-compatible providers
  are in, so nothing moves under a tap.
- **Machines** (`src/server/machines.ts`, `web/sheets/machines.js`): other computers sessions can work on, through
  `@earendil-works/pi-env` (its daemon on the machine, deployed over ssh and verified by hash). `machines.json` holds
  name, `user@host[:port]`, and the SSH key; host keys the owner accepted are in the app's own `<data>/ssh/known_hosts`
  under one alias per machine (a changed key is refused, and replaced only on the owner's word: below). Three owner taps before anything runs there: scan the host key,
  accept it, "Install and connect" (deploys the daemon to `~/.pi/mobile/tools` on the machine); or one approval card
  for Pi's `machine_add` (PP-139, `extensions/machines.ts`): it scans the host key of the new address first
  (`Machines.scanNew`, under the id the machine will get, saving nothing), refuses one that is not the fingerprint Pi
  read on the machine itself (`expectedFingerprint`), and shows the address, the key and the host key on the card
  (`form.type: "machine"`, `MachineAddCard`; only the owner approves). Approve adds it, accepts that key, connects;
  Deny or a failed step saves nothing (a key made with `key: "new"` stays, and its public half comes back to Pi).
  `ready(id)` refuses a machine not connected yet, so the agent can never trigger a deployment without the owner's
  yes. Tested against the bundled `sshd` (`test/machines.test.ts`, `test/machine-add.test.ts`).
  **A changed host key** (PP-509: a VM moved between Proxmox hosts, and cloud-init made new keys): accept refuses a
  key that differs from the one trusted, and Forget took the machine back to new (scan, accept, Install and connect).
  Now `Machines.replaceKey` swaps the alias's known-hosts lines for the scanned ones and, for a connected machine,
  checks over ssh that pi-env is in the machine's Tools folder (`remoteToolsDir`: `~/.local/share/pi/tools` on Linux since
  pi-env 1.10, PP-645; `~/.pi/mobile/tools` before) with this app's hash (`deployDaemon`'s name and place, nothing
  uploaded; no hash tool counts as not there): then it connects again at once (`kept`); otherwise the machine waits for
  Install and connect. The row shows it when the health check says the key changed (`MachineHealth.hostKey`,
  `hostKeyChanged()`, which also reads pi-env's "The host key of <host> changed"): **Check the new key** scans, shows
  the old and the new with a warning to compare on the machine's console or guest agent, and **Replace key** calls
  `POST /api/machines/<id>/replace-key`. Pi's `machine_rekey` (deferred behind tool_search, so the base prompt does not
  grow) scans, refuses a key that is not the `expectedFingerprint` Pi read on the machine itself before any card, and
  shows one owner-only card (`form.type: "machine-rekey"`, `MachineRekeyCard`) with the old key and the new. A failed
  `machine_run` on a changed key says this way on. **Stale errors:** every machine change runs `Places.forget`, which
  closes the held connection and now also drops `health()`'s kept answer (a counter keeps a check that began before
  the change from being kept): the folder picker read "host key changed" for a minute after the key was replaced.
  `hello`'s machines carry `connectedAt`, so the Machines sheet (list and health) and a session's dock (`MachineBar`)
  look again in every tab when a machine connects; before, the row kept "Can't connect" after Install and connect
  until the sheet was opened again, and the dock until the tab was hidden and shown. pi-env passes
  `ControlMaster=no`, so there is no shared ssh master to renew; a Ports forward is its own ssh and ends with the
  machine. Tests: `test/machine-rekey.test.ts` (real sshd whose key changes), `test/machine-rekey-ui.test.ts`.
  **Windows** (2026-10-19): through Windows' own OpenSSH Server (pi-env's Windows daemons, x64 and arm64, are in the
  APK). The daemon runs command lines with Git Bash, so "Install and connect" runs one and refuses a Windows machine
  without it (install Git for Windows). Paths there are drive paths with forward slashes (`C:/Users/me`,
  `src/server/machine-paths.ts`): what the daemon answers with `\` (home, folder checks, listings) is turned to `/`
  once, so places, the web's path joins, and Git Bash read them alike. `machine_run` gives Windows the command line
  (Git Bash) instead of `sh -c`; `machine_copy` takes `<machine>:C:/…`. The environment section tells Pi it is
  Windows with Git Bash. Machine tools are not offered there.
  Its **terminal**: pi-env's Windows daemon has no pseudo-terminals ("Terminals are not supported on this system yet"),
  so `Places.terminal` opens one on the phone's own daemon running the app's `ssh -F <config> -tt <alias>` with PowerShell's
  `-EncodedCommand` (cmd.exe dropped the quotes around `C:\\Program Files`), which starts Git Bash `--login -i` in the folder
  (`CHERE_INVOKING=1`). Windows' sshd gives it a ConPTY.
  Adding one, "It's a Windows PC" shows a PowerShell script (`web/windows-setup.js`) with the chosen key in it, to paste
  into PowerShell run as administrator: OpenSSH Server installed by winget (`Microsoft.OpenSSH.Preview`: seconds, with
  progress; Windows Update's optional feature showed none for many minutes, and its DISM module fails in PowerShell 7),
  started, and automatic; the firewall rule
  `OpenSSH-Server-In-TCP` (TCP 22, every profile); the key in `administrators_authorized_keys` when sshd_config has
  `Match Group administrators` (rights by SID with icacls, as sshd demands), else `~/.ssh/authorized_keys`, written as
  ASCII (no BOM); Git for Windows by winget when Git Bash is missing; then the addresses to enter. Each step may run again.
- **Sessions on a machine** (`src/server/places.ts`): a session's `cwd` is a folder here, or
  `machine:<id>:<path on the machine>`. pi-pocket carries that one string everywhere; `Places.env(cwd)` gives
  `NodeExecutionEnv` or pi-env's `RemoteExecutionEnv` (one lazily started connection per machine), so the agent's
  `bash`, `read`, `write`, `edit` run there with no change to the tools. Its preamble (`machinePreamble` in
  `extensions/prompt.ts`) says that, and that every other pi-phone feature works there as anywhere: the wiki (the
  phone's, shared), secrets (bash's env goes to the machine), web tools, `file_to_markdown`, interview, artifacts,
  interactive answers, schedules, subagents, other sessions. A prompt that listed only limits had Pi there believe these
  stayed on the phone; all were checked working there on 2026-10-18. The environment section says which machine, that
  its git/gh logins are the machine's, that attachments are copied there, and that a command stops ~30 s after the link
  drops; AGENTS.md and the project's skills are not read for a machine (they would be the phone's). **The app's skills
  there** (`machine-skills.ts`, PP-441): plan mode named html-plan's SKILL.md, which a session there could neither see
  listed nor read (read runs on the machine; ENOENT, 2026-11-07). The skills that work on a machine (`src/skills/` but
  getting-started, Effective HTML's, and Design & video's `DESIGN_MACHINE_SKILLS` while it is on, not design-system and
  brand-extract, which use the phone's design systems; not Extension builder's, a phone flow) are copied by the skills
  section, on a session's first request, as one tar to `~/.pi/mobile/skills/<key>/<skill folder>/` and listed there,
  so read and bash (unslop's and business-motion-film's scripts) find them. `<key>` is a hash of their files; a `.done`
  mark says a copy is whole, is checked once per machine and key while the app runs, and touched then; copies whose mark
  is 30 days old go with the next copy. A failed copy is tried again by the next request, and until then the section
  says the app's skills are not there (no other list instead). Chosen over a read path to the phone's files, which
  would have left the skills' scripts out of bash's reach. OfficeCLI's and the statechart skill still come with their
  machine tools. The folder picker
  browses the machine through its environment (New folder makes one there). **Health:** a machine counts as set up once
  connected, but whether it answers now is `Places.health()`: every set-up machine `reach`ed at once (10 s each),
  kept a minute (dropped by any change to a machine), with `sshProblem()` saying what a failure means (key refused, host key changed, not reachable). It is
  served at `GET /api/machines/health` (`?fresh=1` checks again). The Machines sheet asks fresh as it opens and shows
  "Answers now" or "Can't connect" with the reason and Check again; the folder picker marks a machine that does not
  answer. Worktrees are for the phone's folders.
  The Files panel (pi-env's gitignore-aware `listFiles`), the file viewer, images in replies (the image route reads
  them there), Changes, diffs, and undo (git run there through `folder-access.ts`) work on a machine's folder.
  The Files panel uploads into the open file's folder or the session's (`workspace.putFile`), here or on the machine,
  never over an existing file. The dock says when the session's machine does not answer (`places.reach`, the
  daemon's `hello`); its connection starts again by itself, so Retry is a look.
  **A machine gone** (PP-581): removed, or a team machine no longer shared, its sessions stay. What runs on its own
  (the session list's timer, a view's head timer, MCP's tool list) looks a machine up with `Machines.find`, never
  `get`/`ready`, which throw: a session on a removed machine once threw "There is no such machine." out of the list's
  timer and stopped the server on every start. `Workspace.head` asks git only on a machine that is there and set up;
  the list marks such a session `machineGone` ("machine removed" in place of the machine's name), the dock says the
  machine was removed, and its requests fail with that. Removing a machine counts its sessions
  (`PocketApp.sessionsOnMachine`): the Machines sheet's confirm and the `machines.remove` card say how many stay.
  Attachments to a session on a machine are copied to `~/.pi/mobile/uploads/<session>/` there (out of the
  project and its git status), and the message names their paths there; images also go to the model as before.
  Branches (the top bar's chip and the branch sheet) stay phone-only: they read `.git/HEAD` from disk every few
  seconds; on a machine the branch shows in Changes.
- **Pi sessions on a machine**: Continue a Pi session lists a connected machine's `~/.pi/agent/sessions/*/*.jsonl`
  through its environment (first lines only: id, folder, first message as title), copies the chosen file into the
  imported folder with an `.origin.json` beside it, and the preview then defaults to the session's folder on that
  machine (checked there).
- **Pi sessions of any size** (PP-486, from pi-pocket #261): a session file is never held whole. `session-lines.ts`
  reads a file by position, on the phone or a machine (`openBinaryReader`), a megabyte at a time. Continuing reads it
  twice: `indexPiSession` keeps numbers for each entry (where its line is, its parent, the model it picks) and the few
  entries that change the context, finds the branch and Pi's context of it as `buildSessionProjection` does, then
  `PiSessionCopy` reads the branch's lines again and the session is written in commits of 8 MB; it joins the list with
  the last one (one that fails on the way stays out of it). The preview reads the file from its end (`readPiTail`).
  The list is pi-phone's own reading of Pi's folders, as `SessionManager.listAll` finds them, but a search looks
  through each session's first megabyte of text (Pi keeps all of it). Uploads and a machine's copy are written to a
  `.part` file as they come; only the header is checked then. Measured on a 287 MB session (143,650 entries, 9
  pictures of 4 MB): the heap after is as before (59 MB); with the heap capped at 96 MB it continues with RSS 50 MB
  over the start; uncapped, V8 lets garbage reach about 200 MB over the start, the same for 93, 287 and 561 MB files.
- **Claude Code sessions** (PP-496, `src/server/claude-sessions.ts`): the Pi sessions sheet and `pi_sessions` also list
  `~/.claude/projects/<slug>/*.jsonl` (subagents' `agent-*` left out) on the phone and on machines, from each file's
  first 40 lines: Claude Code's session id, the project's folder (the entries' `cwd`, or the folder above it whose
  slug names the projects folder), the first request as the title, its size and time, tagged Claude Code. Continue
  converts it into a Pi session file (format 3) in the imported folder, named after its id (`fromPi.session`), with an
  `.origin.json` that says what continues; then it continues as any Pi session. A machine's file is read there, over
  its connection, never copied whole. The converter reads the file twice: numbers per entry first (the branch is the
  walk back from the last message along `parentUuid`, plus the parts of the same answer and the tool results hanging
  off it, as parallel tool calls write them; `isSidechain` entries out), then only what continues. Mapping: an
  answer's parts (one entry per text, thinking, tool_use, all with the answer's `message.id`) become one assistant
  message (thinking keeps its signature, redacted thinking its data), tool_result blocks Pi's tool results (a result
  whose call is not in the answer before it left out), people's text and images user messages. Left out: Claude Code's
  records (mode, permission-mode, file-history-snapshot, attachments, api requests, titles), its local commands'
  caveat, command and output, and `<synthetic>` replies. What continues: from the last compaction (its
  `isCompactSummary` message as a Pi compaction, the `preservedMessages` before it as the kept messages) or all of it;
  when that is over 400,000 characters of text (an image counts 6,000), the last turns that fit, from a request on, after
  a summary made here (Claude Code's summary and the last 40 requests left out). The file records `anthropic/<model>`,
  and thinking seen makes Pi's thinking medium. The real case (agent-crew, 152 MB, 42,707 lines, 11 compactions)
  converts in about a second: 146 messages after its last compaction (93 tool calls, 33 thinking), 288,000 characters.
  Follow-ups (PP-498): a converted session starts with this app's default model (`Commands.defaultModel`), not Claude
  Code's: that ran on whichever account `anthropic` is here, which may be out of its limit, and nobody chose it here.
  The card names Claude Code's model and offers another (`continuePiSession`'s `model`, which must be signed in, or a
  400). The history goes to the model as it is, and the card says so; the values of the owner's saved secrets are
  masked as they are written (`Secrets.redact`, `[secret NAME]`, as tool output): people's text, answers, thinking
  (a changed one loses its signature, so Pi sends it as text), tool calls' arguments, tool results, the summary, the
  requests left out and the title (masked whole, then shortened). `.origin.json` counts the texts masked; values are
  never logged. A session whose first 40 lines have no request (Claude Code opened and closed: hooks, a notice and its
  cost; or only `/model`, as han-devbox's 26 KB agent-crew files are) is titled by its folder and start, "agent-crew
  · 2026-09-30 01:29 UTC", and marked "no request".
- **Pi's sessions as tools** (`src/server/extensions/pi-sessions.ts`; owner's decisions of 2026-10-19, wiki:
  pi-session-agent-tools): `pi_sessions` (the phone's or a machine's, a file changed in the last 2 minutes marked busy),
  `pi_session_import` (a machine's copied in with its origin, then continued in its folder there), `continue_in_pi`,
  and `pi_bring_back`: the sheet's and the session menu's own steps through `SessionControl`, as the person Pi works
  for, so the owner's only, as those are. An import counts against the hourly limit, as a start does.
- **Continue in Pi, and back** (`src/server/pi-handoff.ts`, `web/sheets/pi-handoff.js`): the session's context as
  the model has it (no system messages) becomes a Pi session file (format 3) in the machine's
  `~/.pi/agent/sessions/--<folder>--/`, with a `custom` entry naming the session and entries named `pp<entry>-<n>`;
  `SessionMeta.piLink` keeps the file, Pi's last message both have, the session's last model entry, and the file's
  size. Bring back appends Pi's messages after that one (compactions keep their message, edits apply) when neither
  side went another way; otherwise only as a new session (the machine import). Continue again appends the session's
  new messages to the same file, refused while Pi has unseen messages or after the session compacted past the link.
  The dock's Pi bar checks the file (one `stat`) when the session opens or the app comes to the front.
- **The app's own ssh, and none for Pi's bash** (`machines.ts`, `extensions/machines.ts`): the app connects with its
  own ssh, from `<data>/ssh/`.
  - **Its files:** `config` (`-F`: `IdentityAgent` is the agent, `IdentitiesOnly`), `known_hosts`, and the public
    keys.
  - **Who uses it:** `Machines.target()` gives pi-env the public key as `identityFile` with `configFile`, and port
    forwards and machine terminals use the same.
  - **Nothing in `~/.ssh`:** the app's files from before there (`pi-phone_config` and its `Include`,
    `pi-phone_known_hosts`) are moved or removed at startup. The owner's own files and lines stay, and the phone
    terminal's `ssh` is the owner's.
  - **Pi's tools instead:** `machine_run` (one command on a named machine, through `host.envOf`; a machine with
    `askRun` (Settings › Machines' "Pi asks before each command", the setting `machines.askRun`; off by default, as bash)
    shows each command on a card first, at most 1,500 characters, PP-230; secrets as in bash,
    their values redacted, output kept to its last 30,000 characters) and `machine_copy` (one file of up to 100 MB,
    phone to machine, machine to phone, or between machines: `<machine>:<path>`). Or a session on the machine.
  - **The prompt:** the phone prompt names the machines (alias, address, id) and these tools, and says its bash has no
    ssh.
  - **The guard:** the secrets module (required) refuses Pi's `read`, `write`, `edit`, and `bash` on the app's key
    stores (`<data>/ssh`, `app.sqlite`, `pocket.sqlite`, `secrets.json`, `<data>/mcp`, and since PP-563 the owner
    token's `config.json`, the push keys' `web-push.json` and Pi's `auth.json`; a command names one by its path, also
    through `~`, `$HOME` or `${HOME}`, or by its file name with its folder itself named, as `cd ~/.pi-pocket && cat
    config.json`; since PP-582 a folder spelled from any variable too, as `H=$HOME; cd $H/.pi/agent`: a best effort,
    since the hiding of parts of values below is what holds; `ssh-add` and `SSH_AUTH_SOCK` in commands), and every other
    tool that takes a file on the phone too (`pathsOf`: `browser_upload`, `machine_copy`'s phone side, `file_to_markdown`,
    `doc_image`, `wiki_ingest`, `interview`, `screenshot`, `image_markup`, `image_compare`, the screenshot tools' and `browser_save_pdf`'s
    paths; none of them writes into `<data>/extensions`; PP-204), and treats `machine_run` as bash for secrets.
  - **The launcher:** it offers "Terminal: <machine>" for each connected machine.
  - **`pi-ssh`:** for what needs ssh itself (rsync, tunnels, scp), `<data>/ssh/bin/pi-ssh` is `exec ssh -F
    <data>/ssh/config "$@"`. The config has a `Host` per machine with an accepted host key, by its alias, with its
    public key, its host-key alias and strict checks, and `Host *` signing through the agent. The coding tools'
    `bash` puts its folder on the PATH for phone sessions (`prepare` in `app.ts`). Pi uses the keys through the agent
    and never reads them: `pi-ssh <alias> 'cmd'`, `rsync -e pi-ssh`, `scp -S pi-ssh`, `pi-ssh -N -L`. Plain `ssh`
    in Pi's bash and in the phone terminal uses the owner's own `~/.ssh`, for other hosts.
- **The PARA wiki** (`src/server/para.ts`, `extensions/para.ts`): pi-para (npm, pinned) on Pi Durable. Its wiki
  (`~/.pi/wiki`), config (`~/.pi/para/config.jsonc`), qmd index and scheduler are pi-para's own, so pi on a computer
  with pi-para shares the format. Its nine `wiki_*` tools are pi-para's implementations wrapped as Pi Durable tools;
  its own `para` skill (read from the package) leads a `wiki` prompt section, ahead of the tools-only rule and the scoped
  context (schema, index, the scope's pages), which is cached per scope until a tool changes the wiki; pi-para's short
  guidance list is left out, the skill covering it.
  A session's scope is found as pi-para finds it, in its folder here or, for a session on a machine, asked there.
  qmd-engine and pi-para run on `node:sqlite` (`QMD_SQLITE_DRIVER=node`, set by `para-env.ts` before they load);
  the runtime package leaves out their bundled better-sqlite3 and qmd's tree-sitter grammars.
  The wiki runs in a worker thread (PP-615, `wiki-worker.ts`): qmd's store with its own SQLite connection, pi-para's
  scheduler, pi-para's search (`searchWiki`), the tools that take the store (wiki_query's own search, wiki_write,
  wiki_edit, wiki_move, wiki_lint, and the maintenance they queue), and what reads every page (wiki_migrate, the Wiki
  page's tree, a page's backlinks, the page count, the prompt's context, the open questions). wiki_summarize stays on
  the main thread: its module loads pi's coding agent, which in the worker cost about 110 MB more (measured). On the phone qmd's SQL on the main
  thread held the server's loop about 460 s in 9 hours (PP-612: the embedding check reading every page, a 68 s vector
  cleanup, vector searches up to 5.5 s). The main thread (`Para`) loads the config, makes the folder, reads a few
  pages, ranks with Jev, and asks the worker through `WikiThread` (`wiki-thread.ts`) over its port (`wiki-rpc.ts`:
  calls with an id and a time limit, errors carried back with their name, message and stack; notes for what needs no
  answer). `open().store` stands in for qmd's store, its methods the worker's; its `internal` throws rather than a
  search quietly leaving out what it could not reach. The worker asks back for a provider's key, and tells an
  embedding's cost (Spend), that the wiki changed (`markDirty`), and log lines. A worker that stops is started again
  and the store reopened (1 s, doubling while it stops within a minute of its start, at most 60 s), each said in the
  log, its unanswered calls failing with why; `close` stops the scheduler and closes the store there, then ends it.
  It holds the process open only while a call waits for it. Cost (devbox, 1,000 pages of about 8 KB): RSS +15 MB
  once open, +25 MB at the most; `GET /` every 50 ms answered within 65 ms through opening, refresh, wiki_query and
  the tree, against stalls of 3.9 s before (`test/wiki-worker.test.ts`).
  What of it goes into the prompt is `context-policy.ts`'s choice (PP-276), as are the secrets' and skills': Pi Durable
  keeps the prompt as system messages in the transcript and sends a changed section again, each copy staying until
  compaction (the index changed with every write anywhere: 12 copies of 21k characters in one session in 3 days).
  `tool` (default) keeps the section fixed (the skill, the rules, the scope) and Pi searches with `wiki_query` when it
  needs to: the owner did not want a search before every message, nor word of other sessions' writes (2026-10-31).
  `relevant`, the owner's pick, also has `commands.submit` add a part to a person's own message (`WIKI_BLOCK`,
  `<wiki-pages paths="…">`, after their text; the transcript shows the paths, not the text): `Para.relevant`, none
  for a message without a telling word ("ok", "Làm đi"); else the candidates, ranked (below). `frozen`
  returns the section the session has (`PromptInput.shown`), `live` is the old section. Secrets: `tool` says
  to use `secrets_list` (with `query`), `list` names them. Skills: `frozen` keeps the list the session has while it
  names the same skills (`frozenSkills`). Tools: `load` (default) keeps the `deferred-tools` extension
  (`deferred-tools.ts`) in the session's selection: its wraps mark the rarer tools `deferred` (Pi Durable leaves them out
  of the request until `modelTools` loads them), its `tool_search` (Pi Durable's) loads them, and its fixed section says
  so; a deferred tool called before it is loaded answers Pi Durable's "Tool <name> is not available", which its
  `beforeRequest` hook extends with how to load it (`explainNotLoaded`: call `tool_search` with its name, then again; the
  same words every request, so the context's prefix holds); `phone_control` and `computer_control` start answer with
  `control.addTools` for their screen tools. `all` puts the
  extension in `AgentDoc.extensions.remove` (`syncTools`, before each message and when the session's choice changes), so
  every tool is offered; switching re-declares the tool list once. A new session's tools: 47.5k characters (54) against
  84.3k (109). Tests run with tools `all` (`openApp`), but `deferred-tools.test.ts`. Every session's choice is
  `config.contextPolicy`, a session's own
  `SessionMeta.contextPolicy`; Menu › Compact context shows both, Pi's `context.*` settings change them.
  **Codemode's mode** (PP-379, from pi-pocket 0.28.0; `config.codemodeMode`, setting `codemode.mode`, the owner's, for
  every session: a session's selection cannot hold it, as subagents would then start in Only mode by default). pi-phone
  builds the codemode extension itself from Pi Durable's `createCodemodeTool` with a section of its own: in `on` one
  line (Pi Durable's section listed every tool the model already had again, 11,700 characters a session). Both modes'
  sections say `BASH_RESULT`: a script's `tools.bash` gives `{ output, exitCode, truncated }`, not text, and a failed
  command does not throw (PP-442: a script printed `[object Object]`; neither section shows a return type). In `only`
  its `wraps` getter (read at each resolve, so tools of modules turned on later count; `host.toolNames()`) takes `model`
  out of every tool's `callers` but `DECLARED` (codemode, and the tools whose transcript card reads their call's
  details: artifact, subagent, image_generate, video_generate, audio_speak, audio_transcribe, browser_run, show_screen,
  extension_create, never deferred then), tool_search with them, and blanks tool_search's section; the codemode section
  lists the tools for scripts, smallest first within Pi's default inline budget (12,000 characters), then their names;
  the rarer ones scripts find with `searchTools()`. A subagent given such a tool gets codemode with it; plan mode reads
  a tool's read-only hint from `agent.callable` too. `test/prompt-budget.test.ts` holds pi-phone's own part of a new
  session's first request (its sections and tool schemas, tools `load`; not Pi's four tools, AGENTS.md or skills) to
  85,000 characters: 95,269 before the codemode section shrank, 83,695 after.
  **Codemode's limits** (PP-648, from pi-pocket 0.34.0 #583): a script makes at most 200 tool calls and its calls ask
  for at most 20 approvals; past either the next call is refused with why ("This script made 200 tool calls…", "This
  script's calls asked for 20 approvals…") and the script goes on. A script's call is a Pi Durable nested call named
  `<codemode call id>/c<n>`: the codemode extension's `beforeTool` hook blocks `n > 200` (`scriptCallNumber`), so a
  script replayed after a restart counts the same. Its codemode tool wraps Pi Durable's `execute` with an
  `Approvals.gate` while the script runs, which counts each request whose `callId` starts with the script's call id as it
  asks (parallel calls too) and refuses the 21st before its card shows. The prompt does not name the caps (as upstream,
  919bfe92). Upstream's #579 (a call still in its hooks when its script ended still ran; hooks saw the script's id) is
  not a bug here: nested calls are tasks the codemode call owns, and hooks see each call's own `call.id`
  (`test/codemode-limits.test.ts` shows both).
  What Pi does with that prompt: `scripts/prompt-eval.ts` (PP-452, by hand on the devbox, never in CI: a real model,
  real cost). `prompt-eval-capture.ts` opens the app in a temporary home with a scripted model and keeps the real first
  request of a new session, on the phone and on a machine (a test sshd on 127.0.0.1); each scenario of
  `prompt-eval-scenarios.ts` (a message, the variant, the first call it expects: tool, argument checks, tools it must not
  call, how often a call may come at most) puts its message in that request and sends it to OpenRouter (`anthropic/claude-haiku-5.5` by default, `--model`
  for others), N runs each (3). No tool runs: read-only looks the prompt asks for first (a skill's file, the wiki,
  secrets_list) and, where a scenario stands them in, a look at the files it names get a stand-in result and the model is
  asked again (at most 3 rounds); the next call is judged (`prompt-eval-check.ts`, tested without the network).
  `--compare <ref>` captures that ref's request too, in a temporary worktree beside this tree's node_modules, and
  reports before and after: a scenario that passes less often exits 1, runs the provider kept failing exit 2 (left out
  of the passes, listed). The provider's prompt cache keeps it cheap: 34 scenarios x 3 runs x 2 trees about $0.15 on the
  default model. AGENTS.md: every prompt change runs it with `--compare origin/master`, its report in the ticket.
  The Wiki page is the module's browser part (`extensions/para-web/`, owner only): the PARA tree, qmd search, pages
  rendered with `[[links]]`, backlinks, freshness, an editor that saves through pi-para's `wiki_write`, and Ask Pi
  (`pocket.compose`). The app's markdown turns `[[page]]` into `#wiki:page` links anywhere; the Wiki page opens them.
  Capture (`para-capture.ts`): a session idle for `wikiCaptureMinutes` (config.json, 20 by default, null: only when
  asked from the menu) with entries past its watermark (`ParaCaptureDoc`) gets those messages, serialized by pi-para,
  under pi-para's capture prompt, sent to the archived "Wiki capture" session, reset first. That session selects only
  `pocket-para-capture` (the wiki tools and `CAPTURE_SYSTEM_PROMPT`), which the default selection leaves out; it runs on
  pi-para's `models.capture`, or the app's default model for "auto". The watermark moves when the capture's run
  answers, not when it is sent (PP-408: a capture whose model was at its weekly limit counted as done, and only an
  archived session said it failed). While it runs, `sending` (the entry it reaches, its submission) is kept in
  `ParaCaptureDoc`, so a restart still settles it, and the session's `at` is now, so the idle look does not send it
  again. A run that fails keeps the watermark, stores `failed` (session, time, the model's error), and tells the owner
  (`ownerNotice`, naming Wiki settings); the Wiki page shows it with a Wiki settings button until a capture answers.
  The same messages go with the session's next capture: the idle look's after it is active again, or the menu's. A
  new attempt is a new request id (the failed one's would answer with the failure). The idle look captures one session
  at a time, waiting for each run (`settled`): they share the capture session, reset for each.
  A new capture session (PP-586; the old one had grown to 0.17 GB): Wiki settings' Capture session row names it and has
  New capture session, which asks once more in place, then `POST /api/x/para/capture-session` (owner) runs
  `ParaCapture.renew`. Refused (409) while a capture is under way (`#capturing`, `#settling`, a `sending` watermark, the
  session busy); captures meanwhile wait (`#renewing`). One commit takes `wikiCapture` off the old session (still
  archived, titled "Wiki capture until <date>") and clears `ParaCaptureDoc.conversation`; the new one is made at once
  when there is a capture model, else by the next capture; then `SessionRemoval.remove` takes the old one out as Storage
  does (PP-573), with the same checks: a fork of it or Pi at work keeps it archived, and the answer says why
  (`stays`, in the person's language). Watermarks, `last` and `failed` stay, so nothing is captured twice.
  Wiki settings (a sheet from the Wiki page and the launcher) are the only way people change pi-para's config: the app
  writes `config.jsonc` with pi-para's own `saveParaConfig`, keeping what it does not show. They hold the capture model
  (picked with the app's model picker, PP-409: `pocket.pickModel`, every account's models with their plan figures, an
  account near its limit with its reset, "The default model for new sessions" first as `auto`, no thinking level; the
  sheet comes back after, saved through the same settings API, `captureModel` as `provider/id`, an account's provider
  `provider~account`) and minutes, the prompt context's budget and schema, the OpenRouter embedding model (from OpenRouter's
  `/embeddings/models`, with `pi-auth:openrouter`; a change reopens the search), and the health checks.
  Open questions (pi-para 0.8.5, `pi-para/questions`): tracked lines `- [ ] (date, #session) question`, resolved under
  "Resolved Questions" as `- [x] (date, #session) question → answer`. pi-para lists them in the wiki context and in
  `wiki_read`/`wiki_query` results, and `wiki_write`/`wiki_edit` name the ones new text may answer; the wiki section
  tells Pi its session number ("This is pi-phone session #N") so the lines it writes name it; a capture is sent every
  open question in the wiki (`Para.openQuestionsText`, at most 40) to resolve the ones its session answered; Wiki
  settings set `lint.questionDays` ("Open questions are stale after", 7 by default), after which `wiki_lint` warns.
  Search by meaning: qmd embeds through the remote provider and keeps vectors with sqlite-vec, loaded into node:sqlite;
  on Android from sqlite-vec's own release build, `native/android-arm64/vec0.so` (`scripts/sqlite-vec.ts`, checked
  against the release's checksum; `QMD_SQLITE_VEC_PATH`). Never a local model: `QMD_NO_LOCAL_MODELS=1`, and the
  runtime package refuses node-llama-cpp.
  Ranked by Jev (PP-312, as XuShi Visa measured on 24 pages and 40 questions: right page first 94% against 74% for
  keywords and meaning, 0.13 pages off the point a question against 0.95). Candidates (`Para.#candidates`): pi-para's
  search of the query (15, no graph boost, in scope) plus pages holding two of its telling words (qmd keyword hits per
  word; `tellingWords`: words from two letters, so Vietnamese syllables count, minus a plain-word list). Jev
  (`jev.ts`, OpenRouter's decisions route) judges each page's title and body start (1500 characters) as its own Noul
  question, the state holding only the query, 30 a request, side by side; kept at 0.6 and up (`JEV_MATCH`, swept
  0.45-0.7 there), best first, at most four for a message. A short query (two telling words, four words) also keeps the
  pages whose accent-free title holds its words: Jev scores a bare keyword's page 0.39-0.46. `wiki_query` ranks the
  same way (`Para.query`), reading pages in its `exclusive` turn but not holding it while Jev answers, with two
  differences (PP-361, PP-362, the owner's answers of 2026-11-02): 25 candidates instead of 15, and Jev also reads up
  to 2,000 characters of a long page's later lines holding half the query's telling words (`excerpt(…, words)`; a
  section added at a page's end was never read). On the owner's wiki (30 questions, `--as query`): right page first
  88% → 92%, present 92% → 96%, extra pages 0.17 → 0.73 of four; the least score stays 0.6 (0.45 found one question more
  for 0.97 extra pages). Not for a message's pages, where it made 0.15 → 0.75 extra pages in the prompt. A scoped query also
  ranks the other scopes' candidates in the same request and names the good ones under "Also in other scopes" (path,
  title, scope, score), also when its own scope has none. `scripts/wiki-eval.ts --as query` measures wiki_query. The model is
  `config.wikiRerankModel` (`wiki.rerankModel`, Menu › Wiki): absent, typesafe/jev-1.14 when OpenRouter is signed in;
  null, off (pi-para's own `wiki_query`, and for messages the old order: score 0.5 and up near the best, then pages
  with two telling words); a chosen model without the sign-in, or any Jev error, is a failure: the search's own order,
  said in the log, at the head of `wiki_query`'s answer, and on the Wiki settings card (`Para.rerank().last`). Jev's
  cost goes to Spend's wiki line. The lists of Jev models (here and Pi's browser's run model) are OpenRouter's decision
  models from TypeSafe (`/models?output_modalities=decisions`, `JevModels`, kept an hour).
  The wiki's files are the tools' alone: the prompt says so, and a hook refuses `write`, `edit`, and non-read-only
  `bash` commands that name the wiki folder (on the phone; a session on a machine works on that machine's files), naming
  the wiki tool to use. It keeps Pi honest rather than being a security boundary; nothing watches the folder, as only
  the tools, the Wiki page, and capture change it.
- **Cards as flows with numbered steps** (PP-729, Chord's design.md §20 "Flows kept by their owner" and "Questions
  service"): `Approvals.request` gives each card a `step` each time it is asked (a counter that starts at the clock, so
  no step comes again after a restart; asking the same id again is a new step). Every answer from a tab names the step it
  saw: the answer routes (`/api/approvals`, `/asks`, `/secrets/requests`, `/browser/asks`, `/computer/asks`,
  `/crd/asks`) refuse an answer without one (400), and the notification's Approve and the floating board send it too.
  `Approvals.waiting(id, step)` answers the card, or a 409 that says why its step is gone: asked again since, answered
  ("Tuan answered it already (yes)"), timed out, Pi took it back, its call ended, or "Tuan stopped the session before
  anyone answered" (`Commands.abort`/`stopFor` mark the conversation `stopping` while the run aborts; its cards end
  with outcome `stopped`, which `host.pendingApprovals` reports too). The last 500 ended cards are kept for these
  words; someone who may not see the card hears nothing. An answer whose work runs before it is given (a secret kept, a
  sign-in typed into a page or a window, Chrome Remote Desktop connected) `hold`s the step first, so a second tab's
  answer meanwhile is refused ("Tuan is answering this card now") and the work runs once; a failure releases it.
  `answer(id, …)` without a step stays the asker's own (a timeout, `interview_withdraw`, a site's done). A tab re-reads
  the cards after a reconnect from the full view (`view.approvals` with their steps); the Interview sheet reads its
  interview again when its card leaves the view. A Stop also ends the interview its run waited on: an observer marks it
  `cancelled` with who stopped it and why (`reason`), and `answerInterview` refuses an answer meanwhile (it would reach
  nobody: the call is gone). **Cards for several people** (`ApprovalRequest.audience`: user ids and `first`, `quorum`
  (more than half without `quorum`) or `all`): only they answer it, each once (`votes`, shown on the card); the step stays
  while answers come; `quorum` is denied as soon as it can no longer be reached, `all` on its first no. `quorum` and
  `all` take yes or no alone (no form); the decision's `by` names the people whose answers decided it. Such a card is
  never "simple" for the notification's Approve. It is the built-in modules' (`host.approvals.request`): no tool asks
  several people yet, as a tool's parameter is prompt text (prompt-eval first). Tests: `test/approval-steps.test.ts`.
- **Decision cards** (PP-284; owner's mockup, 2026-10-31): an interview card is an approval request with
  `form.type: "interview"`, so the phone already hears of it and the progress board counts it as waiting. The session
  pins its open cards in `DecisionBar` (web/transcript.js, sticky at the top of the scroller); `sessions()` gives a
  session `asks` (the first open card's title), which the list's mark says ("Pi asks you"), and the list's scope
  `waits` shows the sessions with `waiting`.
  **The waiting bar** (PP-375; owner's decisions of 2026-11-03, the bar's look kept as it was): `DecisionBar` holds every
  card that waits for the person: each of the session's approvals (interview cards, Allow/Deny cards, forms: an
  install, `setting_change`, `app_action`, a sign-in, Make a drop-in…; `waitingRow` words each kind), and a made
  drop-in's card while it waits for the owner (Switch it on, or Keep once checked: `made-card.js` keeps them in
  `waitingMade`, registered by each mounted `MadeCard`). Cards carry `data-waiting` (`approval:<id>` on a wrapper
  `.waiting-slot` around each approval card at the transcript's end, `made:<name>` on the made card, which stays under
  its extension_create call); an IntersectionObserver (0.4) leaves out those on screen. A row's tap (`showWaiting`)
  scrolls its card (the last of that key) to the middle, smoothly unless motion is reduced, and adds `waiting-lit` for
  2 s (accent border, `--window-ring`); an interview card's own Answer opens its form. More than two rows fold to
  one ("N cards wait for you", the count in the icon's place, a chevron), with Fold under the open list; folded or open
  is kept per session in `localStorage` (`pocket.waitingBar.<id>`), folded unless opened. Keep on a made card says
  "Kept <module>, version N" in a notice (Pi is not told), and its row leaves the bar.
- **The progress board** (PP-283, GitHub issue #5; `progress.ts`, `web/board.js`, `Progress.java`,
  `ProgressBubble.java`; owner's mockup v4, 2026-10-31): `Progress` reads the app's busy conversations and pending
  approvals (sessions and subagents; others such as the wiki's capture are left out), each one's newest peek line as
  "what it does now" (`doingText`, from its room, opened for it when no tab has it), and the sessions done in the last
  hour (`PhoneEvents.countSince`): what waits first, then the longest at work, five rows, a heading with the counts.
  A new version only when what it says (times aside) changes; `GET /api/phone/progress?after=` long-polls it, read
  again every 1.5 s, with `config.progressBoard` (notification on, bubble off, hideIdle on). PiService's `Progress`
  thread shows it, at most every 2 s, in the always-on notification (id 1, its quiet channel): title and first row
  collapsed, `DecoratedCustomViewStyle` rows (`progress_rows.xml`, at least 72dp) each opening its session only from two
  sessions on, the standard template for one or none (`ProgressLayout`, PP-505: HyperOS killed the service with
  BadForegroundServiceNotificationException when the one-row custom view inflated under its minimum height; a JUnit
  test, CI's `testDebugUnitTest`), and the standard template for the first 10 minutes after an install or update
  (`PackageInfo.lastUpdateTime`, PP-553: the system UI still held the replaced APK's resources, could not inflate
  progress_rows, "Resources$NotFoundException: Resource ID #0x7f070007", and Android killed the app on every
  restart until its cache was cleared), Approve for a simple card
  (`ACTION_APPROVE` to PiService, `POST /api/approvals/<id>`). With the bubble on and `Settings.canDrawOverlays`,
  `ProgressBubble` adds a `TYPE_APPLICATION_OVERLAY` circle (pi's mark `pi_mark.xml`, a turning ring while Pi works, the
  count, an amber badge), dragged to the nearest side; a tap opens `/?board=1` in a WebView window (bridge `PiBoard`:
  open, openApp, fold; a tap outside folds). Hidden a minute after the last run when hideIdle, unless a session finished that the owner has not seen (its blue chip). This phone has the switches;
  the bubble's turns on once Android allows it (`PiPhoneApp.overlayAllowed`, `askOverlay`). `progressBoard.opacity`
  (PP-286, 50 to 100 in steps of 5, default 100) is the board page's `body` opacity: the whole panel, text included, its
  session and forms too; the bubble stays solid. Opening the app from the board (PP-285) turns the board see-through and
  untouchable at once while its window stays for Android's background-start check; `MainActivity`'s focus and pause
  call `ProgressBubble.frontChanged`, so the board folds and the bubble hides without waiting for the 700 ms look.
  `board.finished` (PP-287): sessions, not subagents or archived ones, whose run ended in the last 24 hours (the app's
  `#endedAt`, so since the server started) and that have no row, newest first, each with the start of Pi's last text
  or error line (read once per run end) or done/failed; not in the notification. The board's Done tab and All's last
  section show them; a blue dot is `seen.js`'s `finishedUnseen` (the WebViews share localStorage, so opening it on the
  board or in the app clears it). The bubble counts the `finished` rows that ended after its `lastLook` (the board
  opened, or pi-phone in use) in a blue chip at its top left, as its other chips are, the number inside.
  pi-phone's Voice from the bubble (PP-290, the owner's picks): a double tap (a single tap waits 250 ms for it) opens the
  board at `/?board=1&call=1`, which starts Voice with Menu › Assistant's target (`assist.js` `targetFor`); the board's
  Voice line (a `Choice` of last, new or Assistant's session) does the same for another target. In the panel it is the
  app's voice view (`voice-view.js`'s `Recent`, `ModeChoice`, `CallControls`), its title a `Choice` that starts Voice
  again elsewhere; folded, a Voice chip (the `Wave`, mic, End); over the board, a bar back to it. The page checks
  `PiBoard.assistantHeld` (RoleManager ROLE_ASSISTANT: Android lets a microphone foreground service start from the
  background only for the app providing the VoiceInteractionService) and `micAllowed`, then `callStarting` starts
  `VoiceCallService` before `getUserMedia` (the board's WebChromeClient grants its own audio). `voice-call.js` tells
  `PiBoard.voiceCall` when there is no `PiPhoneApp.voiceCall`; the notification's buttons come back to the board. While
  `calling`, folding (outside, the dash, pi-phone in front) calls `__piBoardFold`: the page draws the chip and sizes the
  window to it (`PiBoard.pill`, CSS px), and `Progress` keeps the bubble even when idle. Ending the chip folds back to
  the bubble; ending in the panel goes back to the board.
- **Subagents' model and thinking** (PP-281; `subagent-defaults.ts`, `extensions/subagents.ts`,
  `web/sheets/subagent-settings.js`; owner's mockup v2, 2026-10-31): `config.subagentDefaults` (every session's) and
  `SessionMeta.subagentDefaults` (a session's own, `session` for its own model or level), each part on its own;
  `subagentDefaults(id)` resolves them with where each comes from. A spawn without `model` or `thinking` takes them; one
  with them (the person asked, as the fixed `subagents` section says) runs when the model is the setting's or in
  `config.subagentModels`, else after the owner's card (`subagent-model-*`), kept as the subagent's `approvedModel` so
  work may go to it. The session's level caps a subagent's only while no thinking is set. The spawn's details carry
  model, thinking and why (asked, approved, own, all, session), which its line shows. `models` (read only) is
  `modelsReport`: by provider with its plan windows (`usage-limits.ts`, asked afresh), each model ready or why not,
  context, highest thinking, price, and subagent marks. Menu › Subagents holds every session's model (the session's
  model picker, `pickModel`, PP-410: "As every session" for a session's own and "The session's own" first, their saved
  values `inherit` and `session` as before; the sheet comes back after) and thinking (a dropdown), and the
  allowed list (rows with state and plan bar, `MultiChoice` to add several, X to take one off); Settings › Providers
  keeps a row to it. A subagent's view (`conversationInfo`) carries its own spend, `Spend.conversationSpent`, with no
  limit (PP-339, from pi-pocket 0.28.0): its session's spend and limit stay on the session's. What each subagent runs
  on shows where it is listed (PP-492, from pi-pocket 0.28.0, #273): `subagentView`'s `runsOn` (`app.subagentModel`:
  the model's name, its thinking level, `other` when it is not its parent's model), sent in the parent's view and the
  board's list, and drawn by `SubagentModel` (`subagents.js`): a pill in the bar's rows, words in the board's sub-tiles
  (in place of "working") and its detail, an `external` icon before it for another model, the level left out when
  "off" (and on sub-tiles). A subagent's `pi.agent` change reschedules its parent's room, so a row follows a model
  change.
- **Secrets** (`src/server/secrets.ts`, `extensions/secrets.ts`, `web/sheets/secrets.js`): API keys and tokens Pi uses
  without seeing them, in Settings › Secrets. Each has an env-var name, a value (8+ characters, one line), a
  description, folders it may be used in (none: anywhere), whether machines may use it, and whether each use asks
  first. They are kept in `<data>/secrets.json` (mode 0600, written atomically, in backups like Pi's `auth.json`);
  the routes never send a value back. **Use:** app.ts installs its own `coding-tools` (Pi Durable's four tools), whose
  `bash` has a `prepare` that puts the secrets a command names (`$NAME`, `${NAME}`) into its environment. The stored
  command keeps the name. On a machine, pi-env sends `env` inside the daemon's `exec` request over SSH, never on a
  command line. The extension's `beforeTool` refuses a secret outside its folders and sends ask-first secrets through
  `Approvals`. **Redaction:** values, raw, base64 (with and without padding, and URL-safe), and URL-encoded, become
  `[secret NAME]`. Bash's streamed output goes through `Secrets.guard(env)`, the harness's env wrapped so `exec`'s
  `onOutput` is redacted; it holds back only an end of each stream that could still start a value (`redactStream`'s
  `safeCut`, indexed by each value's first characters: pi-pocket ecc77ef8 by @0xSamman and 944f5e2c, PP-563), so a
  value cut across chunks is still caught and a long one (a sign-in's 2,000-character token) holds back no ordinary
  output. **Parts of values** (PP-582): `replaceAll` (every redaction: tool results, streams, people's messages) also
  hides any part of a value of 12 characters or more (`MIN_FRAGMENT`) left after the whole values: a start or end a
  command cut off (`head -c`, `cut -c`), a middle, and a value `fold` split across lines (a part found grows across a
  line break while the value goes on). A part that is only a key's public prefix (`sk-ant-oat01-`, `github_pat_`:
  lowercase words ending in `-` or `_`, at most 20 characters) is not hidden. For a value that is a URL (PP-589), the
  scheme, host and port and the word segments its path starts with (`/v2/incidents/api/`) are public, as is the scheme
  alone before a userinfo, and a header word (`Bearer `); a part must reach 8 characters (`MIN_REACH`) past them, so a
  gh error's `https://api.github.com` stays whole beside a webhook secret on `https://api.…` (`publicPart`). A value
  with structure (PP-590, `secretSpans`) is secret only in its secret values, and a part must reach 8 characters into
  one: a JSON object's string values of fields named as secret (`private_key`, `private_key_id`, `*token*`, `*secret*`;
  not `*_uri`, `*_url`, `type`, `*email`), or an `*id` that looks random (`client_id`, not `project_id`), or else every
  string as long as a part; a PEM private key's numbers and strings of 16 bytes or more (DER walked: its headers,
  versions and algorithm ids, such as PKCS#8's `MIIEvQIBADANBgkqhkiG9w0BAQEFAASC` and `AgMBAAECggEA` between RSA's
  numbers, are public; in OpenSSH's format its check numbers and private strings, not its public key or comment). Field
  names, punctuation, armor lines, public keys and certificates are public. The base64 and URL-encoded forms
  `Secrets` hides take their value's parts. A part found grows only within its zone (the JSON string, the key's body),
  so what is around it shows: `"private_key_id": "[secret SA_KEY]"`. `Fragments` indexes each value's
  12-character parts by a rolling hash, built once per list of replacements (HiddenValues and Secrets keep the same list
  while nothing changes); about 30 to 50 ms for 1 MB of output on the phone. A stream holds back a part that reaches
  the end of what came, until the next chunk or the end. Parts under 12 characters stay as they are. **Only what can
  be told apart from ordinary text** (PP-657, `web/secret-strength.js`, shared with the cards): a secret holding a
  Google address had replaced every Google URL in output, the pieces of their base64, and the gcloud sign-in link Pi had
  to send. `plainReason` names a value that is not hidden, with its reason: `short` (under 12 characters,
  `SAFE_LENGTH`; 8 to 11 are still kept and used, under 8 refused as before), `address` (a URL, host, domain or email
  address whose path, query and userinfo hold fewer than 28 bits of randomness: the host never counts, so
  `oauth2.googleapis.com` and `https://accounts.google.com/o/oauth2/auth` are not hidden, a Slack webhook's path or a
  URL's password are), `words` (fewer than 28 bits, `MIN_RANDOM_BITS`, about a random 6-character token's).
  `randomBits` splits a text into words (`[A-Z]?[a-z]+`, `[A-Z]+`) and digit runs: a digit counts log2(10), a word whose
  letter pairs are among the 286 commonest in the app's English docs (99% of pairs there; at most one in five other)
  counts nothing (2 letters: only lowercase and standing alone), any other letter log2(26); punctuation nothing. A
  random 12-character base64 or hex token counts 40 bits or more (about 2% of them under 28), words and paths about 0
  to 27. Such a secret is left out of `#patterns` (all its forms), listed in Settings › Secrets with its reason, and
  `secret_request`'s card and the sheet's form warn as it is typed. **At token boundaries:** each form is a token
  (`Replacement.form`): raw, base64url and URL-encoded of `[A-Za-z0-9_-]`, base64 of `[A-Za-z0-9+/]` (`=` only after
  it). A whole value is replaced only when the character before and the one after are not of its alphabet (`bounded`;
  before it, an escape `\n` or a `%XX` counts as a break), so `Bearer X`, `?key=X&`, `"X"`, `/X/` and `X` at a line's
  ends are hidden and `xX`, `X_2`, base64 inside a longer base64 are not. A part (`Fragments`) is indexed only when
  what it writes of the value (base64 groups and escapes decoded, `rawOf`) counts 28 bits, so `.google.com/` in a value
  hides nothing, and is hidden only standing alone, or when it counts 48 bits or more (`SURE_BITS`, about 10 random characters: no text holds that
  by chance; `echo $TOKEN | base64` writes most of the token's base64 inside a longer one). A stream holds a token
  that reaches the end of what came until the next chunk says what follows it (`replaceWhole`'s `more`), and keeps the
  last 3 characters each stream sent for the boundary before (`leads`). Values extensions hide (no `form`) are
  replaced as before. **The switch:** Settings › Secrets › "Hide secret values in output" (`secrets.redact`, config
  `redactSecrets`, on by default) and a session's own (`sessions.redactSecrets`, the session menu's "Hide secrets in
  output", `SessionMeta.redactSecrets`, its subagents follow it) set `Secrets.redacting`: off, no saved value is
  replaced in that session's output, tool results, stream or messages. Keys found by their shape, values extensions
  hide, the key-store guard and every other guard stay. **Keys by their
  shape** (PP-578, `secret-scan.ts`, from pi-pocket's scanner): after the values, `Secrets.redact` and the stream hide
  any key no one saved whose shape is a provider's (`ghp_`, `github_pat_`, `sk-ant-api03-`/`oat01-`, `sk-proj-`,
  `sk-or-v1-`, `AKIA`, `AIza`, `ya29.`, `xoxb-`, Slack and Discord webhooks, npm, PyPI, GitLab, Hugging Face,
  DigitalOcean, Linear, Stripe live, SendGrid, Telegram bots), a signed JWT, or a PEM private key with its body (`\n`
  in a JSON string too; a cut-off one to its last base64 line), as `[hidden <kind>]`. Regexes only. Not a key: an
  example or a mask (upstream's checks: `EXAMPLE`, `your-`, `xxxxx`, one character over and over), a random part
  without both letters and digits (`sk-ant-oat01-something-else`), a shape inside a longer word (`task-ant-`), a PEM
  header without a body (code that names it), public keys and certificates. A text with none of the shapes' starts is
  passed in one regex test; about 26 ms for 1 MB of code on the phone. The stream holds back an end that may still
  become one (`secretTail`: a shape started, its start cut short, a private key without its END, at most 16 KB), and
  the tool's result is hidden again at `afterTool`, which now runs with no values saved too. It reaches people's
  messages, every tool's result, bash's stream, what the phone and push are told (`PhoneEvents` redacts each event's
  words and its sentences' values with `Secrets.redact`), and the progress notification's few words (`progress.ts`
  hides before it cuts). A `!` command holding one runs with it, and is stored and shown as `[hidden <kind>]` (its entry,
  Running now, what Pi gets): the command as typed stays only in memory until it runs (`Shell.#typed`), and a restart
  before then fails it without running. One holding a hidden value is still refused. **A key pasted into a message**
  (PP-591, `pasted-keys.ts`): the message goes to Pi at once, hidden, as before; the owner's own message (`via` none:
  only the owner keeps secrets) keeps each key's value in memory, by its request id, as `Shell.#typed` does, never in a
  document or an entry. When the message's submission is committed with its entry (`app.ts`'s commit listener), its
  cards go under it; until then (a queued message) at the transcript's end. The room view's `pastedKeys` lists them to
  the person who pasted them alone, without values; `POST /api/c/<id>/pasted-key` `{ key, action: save | dismiss,
  name }` answers (`Commands.answerPastedKey`, owner only). Save refuses a name that is no variable's or is taken (the
  card offers the kind's name, `GITHUB_TOKEN`, `_2` and on when taken), stores the value with `Secrets.set`, and writes a
  note (`Commands.note`): Pi reads `[note] <name> saved the [hidden github-token] from their message in Secrets as
  $NAME` with its next message. Dismiss forgets it; a restart forgets them all; past 20 held, the oldest goes. Not
  approvals on purpose: an approval is a call Pi waits on (the session shows waiting, the phone hears "Pi asks"), and
  Pi does not wait here. A private key is not offered (Secrets keeps one line). No tool: the value never reaches Pi,
  and the decision is the person's on the card. Pi's own words are not
  rewritten in the transcript (Pi Durable has no hook before an answer is committed). **The app's own secrets** (PP-563, pi-pocket #308 by @0xSamman; `core-secrets.ts`): the owner token
  (`config.json`), the push private key (`web-push.json`) and every string under a key or token field of Pi's
  `auth.json` go to `HiddenValues` with no session, so every session and subagent shows `[owner token]`,
  `[push private key]`, `[auth <provider>]`. `CoreSecrets.sync` runs as the app opens, after the owner token rotates,
  and before and after each tool (it parses a file again only when its text changed); a changed value stays hidden as
  an old one, the last 200. The key-store guard keeps Pi's tools from those three files. Every tool's result goes through the extension's `afterTool` (output, details, and
  structured output). A person's message is redacted in `commands.ts` before it is sent. **Asking:**
  `secret_request` is an approval with `form: { type: "secret" }`. Its card (`SecretRequestCard` in
  `transcript.js`) has a hidden field, answered by `POST /api/secrets/requests/<id>` (owner only); a plain Allow is
  refused. `secret_save` runs a command through the unguarded env (`host.envOf`: the phone, or the session's machine)
  and stores its stdout, for the owner only and after a card showing the whole command (at most 1,500 characters; Run
  and save). The secrets it names go into its `env` as bash's do, a secret not allowed in the folder refused before the
  card (PP-439: without them `op item get` failed there while bash's ran). A failed command's stdout is never shown
  (pi-pocket's review of our port, 2026-10-26); its stderr's last 2,000 characters are, with the half-written stdout,
  the secrets, and every token-shaped word (20+ key characters with a letter and a digit) hidden (`failedSaveStderr`). The store writes its file from a copy before memory changes, and a
  broken file's log line quotes none of it. `secrets_list` and
  `secret_request` are allowed in plan mode, as are `wiki_query`, `wiki_read` and `wiki_summarize`. None of this
  is a boundary against a model set on leaking a value; it keeps values out by accident. The approval card's heading
  is now "Pi asks before this … call", no longer Lancet Guard's.
- **OpenAI-compatible providers** (PP-248, picassio/pi-phone#4; `custom-providers.ts`, `web/sheets/custom-providers.js`):
  Providers › Add an OpenAI-compatible provider writes Pi's own custom provider into `~/.pi/agent/models.json`
  (`api: "openai-completions"`, `baseUrl`, `headers`, `models` with `contextWindow`, `maxTokens`, `input`,
  `reasoning`, and `output: ["text", "image"]` for a model marked *Makes images*, PP-275). Listed and editable: the file's `openai-completions` providers with a base URL that are not Pi's
  built-ins; everything else in the file (other providers, `$schema`, a model's other fields) is kept. **Writes:** only
  a plain-JSON file is rewritten (one with comments is refused, not stripped); each change is loaded first by a
  throwaway `ModelRuntime.create({ modelsPath: <temp>, refreshOnCreate: false })` and refused on a schema error or a
  composition error of the changed provider, then written atomically and reloaded with
  `ModelRefresh.refreshAfterChange()` (waits out a refresh already under way, which may have read the old file).
  **The key:** typed into the form, it goes into Secrets as `<ID>_API_KEY` (an unrelated secret of that name is not
  overwritten), or a saved secret is picked; the file gets `"apiKey": "$NAME"` only. Pi resolves `$NAME` from
  `process.env` alone (pi-ai's default auth context; `ModelRuntime.create` takes none), where secrets never are, so
  `CustomProviders.sync()` gives Pi the value with `setRuntimeApiKey(id, value)`, in memory, first in Pi's order:
  as the app opens (before sessions resume), after each change, and on every Secrets change; a secret removed takes
  the key away and the models with it. No key: the literal `no-key` (Pi lists a provider's models only when it has
  one; local servers ignore it). Header values are written escaped (`$` as `$$`, a leading `!` as `$!`), so they
  are sent as typed; one unchanged keeps its form. **Find models:** `GET <base>/models` from the server with the key
  (typed, a secret, or the provider's own through `models.getAuth`), 15 s, read as `{ data: [...] }`, with what
  OpenRouter, Groq, vLLM and LM Studio say of context, output, image input and reasoning; errors carry the status,
  never the key or the body. **The key stays with its address** (PP-482, pi-pocket #255's review fixes): Find models
  with the saved key (`keep`) asks only the saved base URL; a save that moves a provider refuses `keep` (the key is
  given again: typed, a secret by name, or none) and refuses no key while Pi keeps a sign-in for that id in
  `auth.json` (pi in a terminal; Pi uses it before the file's key); while the move is saved, the provider is in
  `#moving`, so `sync` gives Pi no key for it until the new address is loaded, and a save that fails gives back the
  key the file still names. **Who:** `/api/custom-providers` is the owner's; on the team server the role needs
  `providers.custom` too (policy `ROUTES`; the owner's role only, not the seeded Admin or Member). **Pi:** app_action
  `providers.customSave`, `providers.customFind`, `providers.customRemove`, each on a card; `key` is only a secret's
  name (the person types the value on a `secret_request` card), and the help lists the providers there are.
- **Web account providers** (PP-631, PP-632; `src/server/webauth/`, the setting `webauth.providers`, off by default;
  the whole design in [docs/web-account-providers.md](docs/web-account-providers.md)): a site's model through the
  owner's own account, signed in in a Chrome of its own on the machine `webauth.machine` names (`MachineEngine` with
  `dir` `.pi/mobile/webauth/<site>`: a window, stealth's flags, a profile Pi's browser never touches; its tabs in no
  `TabOwners`). Pi reaches it as the custom provider `webauth-<site>`, registered in memory by
  `CustomProviders.registerLoopback` (nothing in `models.json`; the key is the loopback server's token of this start,
  `setRuntimeApiKey`, hidden as `[webauth token]`, never in `process.env`). The server (`server.ts`) is OpenAI's chat
  completions on 127.0.0.1, streaming only, 300 s per request, a client gone or the time up aborting the request in the
  site's tab. One request per account at a time, a doubling rest after a 429, a daily count against
  `webauth.dailyLimit` (`usage.ts`). Sign-in: `app_action webauth.signIn` shows a real tab of that Chrome in the asking
  session's Browser panel (place `webauth:<site>`, `#signInBrowsers`, not `#browsers`), where the owner takes over and
  signs in; `browser_*` keep acting on the session's own browser. "Sign in again" (401, `webauth_signin`) and the
  model's error (502, `webauth_model`) differ. Tool calls are read from the model's text (`<tool_call>` lines,
  `prompt.ts`), a call that cannot be read being a `webauth_format` error. Gemini first (`providers/gemini.ts`:
  `SNlM0e`/`cfb2h` from the page's scripts, `StreamGenerate` with `f.req` and `at`); ChatGPT and Claude next.
- **Site tools** (PP-669, PP-670, PP-679; `src/server/sites/`, the setting `sites.enabled`, off by default): a site the
  owner uses often becomes tools Pi replays without a model or a read of the page. No site comes with the app: no
  preset, no site's signer or name in `src/` (`test/sites-no-site.test.ts`); each pack is the owner's own data, and the
  tests play a made-up site with a made-up signature. A general feature, apart from Muse and
  the web account providers (which are their own kind), though it reuses their parts: `WebAuthProfiles` and
  `SignIns` for its Chrome and its sign-in in the Browser panel (key `site-<id>`, place `webauth:site-<id>`).
  **Pack** (`types.ts`, `spec.ts`): data, saved on the owner's card (`site_pack_save`, which can bring its tools in
  with it, a new one off): id, name, origins, home, sign-in (`signIn.qr`: generate, poll, the status codes;
  `signIn.page`), a signed-in check, how it answers (`answer`: its code path, ok codes, signed-out codes), and
  signers: `{id, adds, script, ms?}`, scripts the pack carries. The card shows the pack as `packText` (its JSON with
  each script out, then each script whole as code) and the diff of that; `site_list whole=true` gives a pack and its
  tools back whole. Never where it runs: that is the owner's
  settings per site, `sites.<id>.machine` (none by default: no machine is ever picked), `.proxy`, `.mode`
  (headless | window), `.stealth`, `.minSeconds`, `.perHour` (`config.sites`), read by `MachineEngine` with `dir`
  `.pi/mobile/sites/<id>`. **Learn** (`learn.ts`): a run in the site's work tab with PP-635's `NetworkRecorder` on its
  DevTools connection (Network on only while a run is open); after each move (open, click or type by role and name,
  press, wait) it lists the page's controls and the site's JSON XHR/fetch requests on its origins, with the answer's
  shape, the run's example inputs found in the address, and the pack's signer whose names it carries, or, with none,
  the names that look like a signature (`looksSigned`: a sign-like name whose value is masked or a hex digest, with a
  time beside it); a tool from such a request is refused until the pack has a signer for it or they are dropped.
  `op=code` finds a text in the page's own scripts (DevTools' Debugger, pauses skipped, `scriptParsed`,
  `searchInContent`, `getScriptSource`; a stretch around each place, 8000 characters at most, `hide` applied) for Pi
  to write the signer as the page computes it. The address is the
  recorder's masked one, so no credential reaches a tool: a masked or cut value it would need is refused by name
  (drop, set, or a signer). **Tool** (`site_tool_save`): API mode (first choice) from one request (inputs become
  `{param}`s, a signer's names dropped for the signer), with `output` (a path, fields by path, `a[].b`, a limit,
  `text: plain`); UI mode from the run's steps (typed inputs as `{param}`s) and a `read` of selectors. `parseTool`
  checks it whole: every address on the origins, every `{name}` a parameter, the signer the pack's, and an effect
  that fits (`read` never for a request other than GET, a paying address, or a click on a control `riskyWord`
  names). The card (`form.type: "site"`, `web/site-card.js`) shows it whole, what it asks the site, a try's sample,
  and the diff for a new version. **Store** (`store.ts`): `<data>/sites/packs/<id>.json`,
  `<data>/sites/tools/<site>/<name>.json` (on or off, current version, 50 versions kept); a new tool is off, an edit
  keeps its state, undo and restore move the current version; a pack file holds its versions the same way (50 kept,
  undo and restore on a card, `pack-undo`), and a pack file of PP-670's (no versions) is not read and says to add the
  site again. **Replay** (`replay.ts`): API mode is the site's own
  request made in the page's isolated world (`fetch` with `credentials: include`: its cookies, its origin), the tab
  first loaded at `home` only when it is off the site; signed again at each call by the pack's signer
  (`signers.ts`): its script run as the body of `async (request, site)` in the page's isolated world only
  (`SiteTab.evaluate`, never Node), given the query without its names, the time and its `state` (kept in memory per
  site and signer, emptied after a refusal or a pack change), with `site.json` (a GET with the cookies, no code check:
  a signed-out answer may still hold keys), `site.md5` (page code: Web Crypto has none) and `site.sha256`; raced
  against its `ms` (3000, at most 15000) in the page and that plus 2 s in the app; it may set only the names it adds
  or the query has. A signer that fails is `setup`, naming how to fix it in the pack. UI mode finds each
  control by role and name (exact before contained), clicks with DevTools' mouse, types with `Input.insertText`,
  reads with selectors. The site's refusal (its code not ok, an HTTP error) is `said`, its words and its answer's start
  verbatim (a bot check's code, say); its signed-out code is `signin`; what no longer matches (404, a path or every
  item's field missing, a control gone) is `broken` with its step. **Repair**: a broken API tool's error names the
  page it was learnt on, filled with the call's arguments, to learn again; a broken UI tool leaves the tab at the step
  and opens a run seeded with the steps before it, so the model goes on from there; either way `site_tool_save` with
  the same name is a new version on the owner's card. **Safety** (`sites.ts`): one request at a time per site (a lane;
  a stop while waiting leaves it), `minSeconds` between calls (waited for) and `perHour` (refused, naming when the
  next may go); a tool whose effect is send, pay, book or delete asks the owner each call (the `risky` card); only the
  owner's sessions use any of it. **Tools** (`tools.ts`, extension `pocket-sites`, installed again on each change):
  `site_list`, `site_pack_save`, `site_learn`, `site_tool_save`, `site_tool_set`, `site_sign_in` and each tool that
  is on as `site_<site>_<name>`, all deferred; the section `site_tools` names the tools that are on, and is absent
  (the prompt as before) while none is. QR sign-in: the site's link drawn by `qrcode` as a data URL on the card,
  polled every 2 s in the site's lane; the site's done answers the card itself (`approvals.answer`).
- **Extension points for people's values** (from pi-pocket 0.22.0, PP-167; `hidden.ts`, `extension-points.ts`):
  `host.hide`, `host.commandEnv` and `host.ask`, with pi-pocket's names and signatures, beside Secrets rather than in
  its place. **One redaction:** `Secrets` holds the app's `HiddenValues`; given a session, `redact`, `longest` and
  `guard(env, id)` replace its hidden values (`[label]`) with the secrets' forms, longest first, so streamed output,
  every tool's result (the secrets extension's `afterTool`, object keys too), messages, edits sent again and `@` files
  go through the same code. The stream keeps stdout and stderr in order and flushes what it held at an omission
  (pi-pocket's `stream`). A session's values hold in its subagents (`rootOf`). A `!` command holding a hidden value is
  refused: it would be stored as typed. **Command env:** the harness's env is `commandEnvs.wrap(secrets.guard(env,
  id))`, so bash, `!` commands and goal checks (`envFor`) get what providers add; a provider has 5 s, and one that
  throws or hangs adds nothing. What the caller sets (bash's PATH, the secrets a command names) wins over a provider:
  pi-pocket lets the provider win. **Ask:** an approval with `form: { type: "ask" }` (fields, never values), answered
  by `POST /api/asks/<id>` through `answerAsk`, which checks each field (`checkValues`) and hands the values to the
  asker in `ApprovalAnswer.values` only. The person Pi works for answers it (the owner when nobody is known;
  `cannotAllow`), anyone who can steer declines, and a plain Allow is refused. `AskCard` in `transcript.js`; the
  decision is kept with `ask: true` (Answered / Declined). What its person types and has not sent is kept in this
  browser (`ask-answers.js`, PP-487 from pi-pocket 0.28.0): `pocket.ask.<person>.<session>`, by ask (`id@callId`, the
  same when the call asks again after a restart; with no call `id@createdAt`, where `createdAt` is the time the task
  first asked it, kept in a task document, `AskTimes`, by `askedAt`: PP-596, pi-pocket c7ed30fb; `askedAt` refuses a
  task not live in the session, `test/ask-time.test.ts`), a secret field never. It goes only on a sure sign that the ask
  ended: Send or Decline on the card, the session's decisions saying its call was answered or declined since it asked,
  its call's result in the transcript (`settleShownAsks` in `store.js`, on each view), or sign-out. A view without the
  card says nothing: after a restart the server's first view comes before the tool, run again (`replay: "safe"`), asks
  again (`test/ask-restart-ui.test.ts`). What no sign ends (no call, a session not opened again) goes once unseen for
  a day (`sweepAsks` at start). An interview needs none of it: its draft is saved on
  the server as the person goes. An interview's Submit and Skip are its person's or the
  owner's too (`answerInterview`; others help with the draft), and nothing is allowed for someone who can no longer
  steer there (`canSteer`). **Access ends, work ends** (PP-577, pi-pocket 3c74dadb): `setAccess`, `removeUser` and a
  teammate's change run `#cancelRevoked`, which withdraws that person's queued messages (one scan of Pi Durable's
  `queued` submissions) where they can no longer steer, declines the approvals they asked for there, and stops Pi's
  runs for them (`commands.stopFor`, holding others' queued messages as a Stop does). The runs' stops start first, at
  once, and `stopFor` asks for the abort right after the queue's keep without waiting for it (PP-649, pi-pocket #580): a
  call whose hooks let it through while the scan ran would otherwise start for someone who may no longer steer
  (`test/access-revoke-window.test.ts`). **A stopped call writes nothing** (PP-649, pi-pocket #584): pi-phone's own
  tools whose writes go outside the call's commit (`schedule`, the session and folder group tools) call `stopped(context)`
  (`stopped.ts`) right before they write, also after a card; `test/tool-abort.test.ts`. **A right is checked in the
  commit that writes** (PP-730, after Chord's design §6 "Step checks", `step-check.ts`): a route checks first, to answer
  at once, and the commit of its write checks again, last, after its own reads (`stepCheck`, `commitAs`; `configureAs`,
  `submitAs`, `resetAs` admit Pi Durable's own changes in such a commit), with the person as `config` has them now: a
  right taken away meanwhile (`see` a session, `steer`, `drive` with the wheel, `start` sessions) refuses the whole
  commit. Writers that take a commit's check get one (`StepCheck`: schedules, goals, subagent retirement, interview
  helpers; `UPKEEP` for the server's own), and a tool's writes get `runCheck` (the person the run works for may still
  steer there). A write outside the store (a file, git, a process, a card's answer, the Grid's lines) checks right
  before it with nothing awaited between (`rightNow`; `requireDriver` reads the turns, then checks the person now); so
  do Pi Durable's writes that take no transaction (`abortSubmission`, `abortTask`, `compact`), right before they are
  asked for. `#cancelRevoked` waits for an empty commit before it scans, so a write whose check passed just before the
  change is found and withdrawn. A card's answer, one vote of several included (PP-729), is checked right before
  `approvals.settle`; Freeze (`SessionFreeze.set`, the Grid's Kill and Freeze) before its store changes; the pages a tab
  holds (PP-732, `setReferences`) against each module's page access as the person is now; a drop-in's own writes after a
  wait call `host.stepCheck` (the Grid's sectors; Pi's grid_sector, grid_cell, grid_settings and grid_arrange). `test/step-check.test.ts` takes each kind of right away between check
  and write. **A
  fork's uploads:** someone
  invited to one session loads its folder and its own uploads, and of the uploads folders it was forked from only the
  files at their top (named in the messages it inherited, with random bits), never their listing; in the uploads only
  these rules hold, so a session in a folder that holds them (home) gives no other session's (`conversationFile`,
  `#remotePath`). Built-in modules and drop-ins use them; pi-pocket's
  `host.browser` is not ported (Pi's browser here is pi-phone's own). `host.roleOf(personId)` (from pi-pocket 0.27,
  PP-343) gives a person's role from `config.userById`, undefined for an id that is no person; its other half, the
  scroll position in `host.browser`'s snapshot, is not taken with `host.browser`.
- **Sessions an extension starts** (from pi-pocket 0.28.0, PP-380; `extension-sessions.ts`): `host.sessions.start(source,
  { title?, cwd?, model?, thinking?, message? }, key)` makes an ordinary top-level session, like New session (not
  linked: pi-phone has no pi-pocket `linkedSessions`; Pi's own `session_start` is `host.sessions.startLinked`), for the
  person Pi works for in `source`, with their checks before anything is made (who may start sessions, the source's
  spend limit, the folder, the model's provider, a blank message, a message with no model to take it). The session and
  a record of the call (`ExtensionSessionCallsDoc` on the source, by `sha256(session:<source>:<key>)`, the newest 1000
  kept 30 days) are one commit: `Commands.createSession` takes the model, the thinking level and an `init` that runs
  in its commit, where a second call with the same key that finds the record throws, so its commit makes nothing. A
  repeat returns the first session, acts for the first call's person, skips the creation checks, and sends the first
  message once (its request id is found before `Commands.submit`, whose spend check would refuse a repeat). Thinking
  is lowered to a level the session's model has (`levelAtMost`). The Extension builder's `server-part.md` documents it.
- **Drop-in extensions** (PP-171; the owner's decisions of 2026-10-26; `reload.ts`, `web/sheets/extensions.js`): the
  loader gets `<data>/extensions`, whose `node_modules` is linked to the app's (`prepareDropInFolder`), so a module
  imports the packages the server runs. The owner puts files there; nothing downloads them, and the secrets
  extension's hook keeps Pi's write, edit and bash out of the folder (an enabled drop-in reloads when its file changes,
  and has the host, secrets included). Each is off until the owner turns it on. **Refused** (`Refused`, kept as
  `ExtensionInfo.refused` beside its error): a drop-in with a tool of a built-in tool's name, refused whole (the
  built-in wins; the owner's choice), one that builds its tool schemas with TypeBox (Pi 1.5, PP-378: `typeBoxUse`
  reads its source for `Type` from pi-ai or a `typebox` import before it runs, and a tool schema with TypeBox's `~kind`
  after; the reason says to use pi-schema, and the skill's `check.mjs` says the same first), and one that returns no
  extensions and adds nothing. For that one the host it
  gets is a proxy noting the members it looked for that pi-phone lacks, so pi-pocket's browser modules (which return
  nothing without `host.browser`) are refused saying so. Built-in tool names are `BUILT_IN_TOOLS` (a module that is
  off cannot be asked without running it), with every tool installed now but by a drop-in; `test/drop-ins.test.ts`
  turns every built-in module on and fails when one installs a tool the list lacks. A drop-in with a built-in
  module's file name is never loaded (`nameClashes`). Turning one on that is refused answers 409. The sheet shows the
  folder, what drop-ins can use, each drop-in's refusal in the person's language, and the name clashes; the
  `settings` tool's help says the same. pi-pocket's gallery modules (fixtures in `test/fixtures/gallery`): secrets is
  refused for its tools (and, installed as `secrets.ts`, for its file name), browser-sign-in and browser-runs for
  `host.browser`. No `_pocket.d.ts` is linked there: pi-phone has no `types/pocket.d.ts`.
  **Installing** (PP-173; the owner's decisions of 2026-10-26): on the phone the folder is in the app's private
  storage, out of reach of file apps, and the hook keeps Pi out (strictly, the owner's choice), so modules come in
  through the app. Settings › Extensions' **Add drop-in…** uploads a `.ts` or a `.zip` (`POST
  /api/extensions/drop-ins?name=&replace=1`, the owner's); `extension_install` (in `extensions/settings.ts`, the
  owner's; a guest is refused before anyone is asked) reads a file, folder or zip on the phone and asks on a card
  (`form: { type: "extension" }`: path, size, files, what is left out and replaced, the module's first 40 lines;
  Install, the owner only). Both read with `drop-in-install.ts` (its own zip reader: stored and deflate, no zip64 or
  encryption) and install with `PocketApp.installDropIn`: one module `<name>.ts` at the top with `<name>.*` and
  `<name>/` (a lone wrapping folder is read from inside; the rest is left out and said so), no absolute path or `..`,
  no symbolic link, at most 5 MB and 1000 files, never a built-in module's name; what it replaces needs the owner's
  yes (the upload's confirm, the card), and it is switched off (and uninstalled) before its files change. It lands off.
  A `.js` alone is refused: the loader's modules are `.ts`, and a `.js` beside one is its browser part.
  `/?sheet=extensions` opens the sheet.
  **Removing** (PP-372; before it pi-phone had no way, and Pi must never delete the app's data files itself):
  `PocketApp.removeDropIn(user, file, { data })`, the owner's: switched off and uninstalled (`loader.apply`), then
  `removeModule` deletes `<name>.ts`, the files named for it (`<name>.js`) and `<name>/` from the drop-in folder only
  (a drop-in named like a built-in, never loaded, can be removed too; a built-in never). `<data>/extension-data/<name>/`
  stays unless `data`, and the answer says where it is. Callers: Settings › Extensions' Remove on each drop-in (an
  inline confirm in its row, the app's own, with a switch for its data; `DELETE /api/extensions/<file>?data=1`),
  `app_action extensions.remove` (args `file`, and `data` on|off, default off: `AppAction.optional` lets an arg be left
  out; the card first, as every app action), and the Creator's Undo past a first version. A made drop-in removed this
  way shows as removed on its cards (`fresh` in `creator.ts`), its versions kept to restore.
- **More places for browser parts** (PP-371; the owner's OK of 2026-11-03 on the mockup pp371-mockup;
  `web/extension-ui.js`): five additions to `pocket` (the API stays 2), each kept per module version like the rest, so
  turning a module off, a reload, or a failure takes them away, and safe mode loads none. `KINDS` gains `dock`,
  `overlay`, `panelTab`, `sessionMenu`; rail, menu and launcher specs may open a `panelTab` or (again) an `overlay`.
  - **`pocket.dock({ id, component, sessions? })`**: `ExtensionDocks` is the last child of `composer.js`'s dock (so
    `dock.js` counts it as a bar), a strip 32 px high per module, cut not wrapped; `sessions(id)` filters (a throw is
    no). At most `DOCKS` (2) modules' docks show, the newest by load order (`record.seq`, numbered as tabs start
    loading modules, which is the server's list order), the older above.
  - **`pocket.overlay({ id, title, component, width? })`**: `ExtensionOverlays` in `App`, before the sheets
    (`z-index` 15, under the sheets' 20). Dragged by its title (pointer capture); where it is let go is kept in
    `localStorage` (`pocket.overlay:<module>:<id>`). `fitOverlay` keeps it on screen and, on phones (`BOTTOM_SHEETS`),
    above the message box and the keyboard (`visualViewport`), again on resize, the keyboard, and the message box's own
    resizes. × hides it in that version (`record.closed`) until it is added again or a rail button's `overlay` opens it.
  - **`pocket.panelTab({ id, title, icon, component })`**: the side panel's place is Files', Pi's browser's and
    computer's (one at a time), so a tab is a panel of the same kind: `store.extensionPanel` (`{ module, id }`, kept for
    each session as they are), drawn by `PanelHost` after Pi's computer in priority, beside the conversation on wide
    screens and over it on phones (`files-tile`, back button, `useBack`). Its bar has the tabs: Pi's browser's and
    computer's when they are there (switching to them), then every module's. The top bar's panel button (`sidebar`)
    opens the last tab or the first; Files, Pi's browser or computer opening, or the People panel docking, close it.
  - **Each session's panel** (PP-493, from pi-pocket 0.28.0, #274): which panel a session shows (Files with its tab,
    Pi's browser, Pi's computer, an extension's tab, People, or none) is kept as its layout (`panel-layout.js`), in the
    tab's `sessionStorage` (`pocket.layouts`, with whose they are, "none" too, so a panel closed here stays closed) and
    the device's `localStorage` (`pocket.layouts.<person>`, panels only), 200 sessions each. A panel opened or closed
    is kept at once (a `store.subscribe`); `navigate` and Back show the layout of the session they go to, and `start`
    the one of the session the page opens on, once the person is known. A tab's one panel for every session from before
    (`pocket.files` and the rest) goes to the session it shows first, once. An extension's tab whose module the server
    no longer lists shows none. Sign-out forgets that person's layouts. The home screen shows no panel.
  - **`pocket.sessionMenu({ id, label, hint?, run })`**: rows in the menu's session part (`sheets/menu.js`) after Export,
    `run(sessionId)`; a failure is the module's notice.
  - **`pocket.theme(tokens)`**: only `THEME_TOKENS` (the palette's `--o-*` and the colours `style.css`'s `:root` makes
    from them; never sizes, fonts or corners), each value `CSS.supports("color")` and without `; { } < > \`. One
    unlayered `<style id="pocket-extension-theme">` holds `:root{…}` for every module that set colours, the newest
    loaded module's value per token, so it wins over `@layer pocket, palette, theme`; inline sizes stay. Gone with the
    last module that set one.
  - **What `extension_inspect` sees**: ready reports list the new kinds' ids; a tab also posts `{ state: "places" }`
    (whose docks show and wait in the session it has open, and per colour token its setters, winner first) when that
    changes, kept as the newest (`ExtensionWebs.places()`, only modules still served); the tool lists the tokens
    `pocket.theme` takes (parsed from `THEME_TOKENS`), the places in its overview, and a module's dock waiting or
    colours lost (`placesOf`).
  - Tests: `test/pocket-places-ui.test.ts` (Chrome, 390 and 1280 px, screenshots with `PHONE_SHOTS`), places reports
    in `test/extension-inspect.test.ts`. The focus-timer template shows a dock while a round is on.
- **The Grid** (PP-701, epic PP-700; `src/extensions-bundled/grid.ts` and `grid/`): a drop-in that comes with pi-phone,
  off by default (the owner's form WiFFGQYb), on the API of PP-706 alone, after Kurowire (MIT, `third_party/kurowire/`).
  The owner wanted the canvas and its animation after PP-699 advised against it (2026-12-29); its gap read
  (`~/work/tmp/kuro-gaps/report.md`, form TyjUJXMd) added what follows.
  - **What is on a grid**: only what the person put there (`host.data` key `spots`: by grid, by card `s<id>`/`a<id>`, a
    point), one grid per board and `loose`; a session on one grid at most (`applyOps`, on the server's `change` too);
    subagents of members follow (placed by their session, kept once shown); archived sessions leave as the next change
    is written. Add (search, Tick all) and Remove are done at once with an Undo on a toast (`addOps`, `removeOps` give
    the inverse); so are a move and a tidy. The server checks every change (`checkOps`) and that each card is a session
    or subagent the person may see; viewers read (`access: view`), steerers change (`access: steer`).
  - **Data**: `GET view` (`host.sessions.list` with `{ person }`, the spots, `relations().sends`), `web.follow` (one
    `host.sessions.on` of each kind per person while a tab of theirs shows the Grid's page, sent on with
    `web.send(…, { to })`; PP-711: each listener read every session at each beat of the list, about 1.7 times the
    list's own work, and stayed for good once the page had opened. PP-732 replaced the page's own lease (a `tab` key,
    a word every 30 s, let go after 90 s, `grid/watches.js`) with presence from references: the app holds
    `page:grid:main` for the tab while the page shows, and its link dropping lets go at once; `pocket.onConnect` tells
    a page whose link came back to read its view again), `POST change`, `GET
    lines` (`lastLines`, for idle cards in sight). One drop-in event goes to each tab of its person made JSON once
    (`Client.send`'s `json`, PP-715), not once a tab.
  - **Work counters** (PP-715, after Chord's cost guards, its design §30): the server counts what grows with what is
    open (`work.ts`: lists read a beat, events made JSON and sent, conversations worked out, diffed, sent whole or as
    ops, held), the page what it draws (`grid/work.js`, `window.piGridWork()`: page draws, models, faces, boxes, culls,
    cards, conversations, their items and Markdown). Always on; tests assert counts per hop beside the frame-time
    tests, which depend on the machine (`test/grid-work.test.ts`, grid-ui's "counted": a pan, one change, a new message,
    and a pan near over cards with their conversations, each drawn as it comes in sight, at most twice: from what the
    tab kept and as the server's whole one comes). The counters gate the build on CI; frame times gate only off GitHub's
    runners (PP-721, `FRAME_GATE` in `test/helpers.ts`: not with `GITHUB_ACTIONS=true`, 2 vCPUs whose frames come in
    whole vsyncs, nor `PI_FRAME_GATE=0`; there they are a console line and a diagnostic). A card's face is worked out
    again only as its entry (the server sends a new object only for one that changed), mood, last line or session's
    title does; its time at each draw. Boxes are worked out once a model, so a pan's frames work out none. Unseen is `pocket.unseen` (each browser's), times via
    `pocket.serverNow`.
  - **Kuro's moods** (`model.js moodOf`): needs you > at work (working, limited) > waits (subagents at work, or
    `linkedAtWork`) > asleep (settled, archived) > failed > glad (unseen) > ready; subagents: calls, works, hurt, glad
    while reporting, asleep.
  - **Motion** on the app's one clock (`pocket.tick` with `motion.js`'s kinds): Kuro reads while it works, blinks while
    it waits, hops while it calls; a line with work flows at 16 px/s; ready and asleep faces stand still, so a grid at
    rest keeps the clock quiet (Kurowire 0.8's calm default). A message passing is a finite Web Animation along the line.
  - **Lines** (PP-736, pack G1 of PP-735; `grid/routing.js`, after Kurowire 0.18's `routing.ts`, `routing/*.ts` at
    `ef20b2c`): at right angles out of the sides that face each other, out 24 before they turn, each corner a quadratic
    curve of radius 10. Lines that share a side are a bundle: at most 28 apart around its middle (40 of its ends left
    free), in the order of their other ends, so they never cross. A line whose direct elbow goes through a card goes
    around it: A* on the lines the cards' edges give (±24), a turn costing 60 units of length, only cards within 600 of
    its ends counted. `Router` keeps each route with its reach until its ends, or a card within its reach, stand
    elsewhere: a pan draws nothing, a change that moves no card keeps every route, a card moved works out its lines and
    those near it. While a card is dragged its lines take the direct elbow and the others stay (Kurowire 0.17's drag fix);
    let go, they go around again. Counted (`route`, `route.search`, `route.kept`, `route.straight`;
    `test/grid-links-ui.test.ts`). Strokes are in grid units, thicker far out (`--grid-thick`, 0.85 of the inverse zoom
    between 1 and 3.4, set on the lines' layer as the camera rests, never while it moves). Kin (cell, fork, task, run,
    started) share one quiet solid line, a drawn line is the out colour, only recent messages and notes are dotted; one
    ring at the end of who leads (the parent, the starter, the sender, the main card), none at the other.
  - **Colours and states** (PP-738, pack G3 of PP-735; the owner, 2026-12-31: "Kurowire is that colourful", with his
    pictures of Kurowire 0.18, then "port it from their code, don't make it up"): ported from Kurowire's source at
    `ef20b2c` (`third_party/kurowire/README.md` lists file by file). Its tokens (`kurowire.module.css`, `themes/sheet.ts`)
    are the app theme's colours on `.grid-page`: `--accent` is `--grid-run` (`--hl-op`, cyan as its Neon theme; at work
    and waiting alike, `--grid-wait` is the same), `--good` `--grid-done`, `--warn`, `--bad` `--grid-fail`, `--quiet`
    `--muted`, `--operator` `--grid-lead` (`--hl-kw`); its Neon theme's light is the grid's (glow 20 %, sights, operator
    tint 14 %, uplink widths 3 and 7, words on their colour). Words in the accent are `--grid-run-ink` (45 % toward
    `--text`: measured, the pure colour is 3.8 to 4.3:1 on a card, the main card's paper the least). Cards
    (`cards/cards.module.css`): the edge by how it does (at work accent 55 % and its light, a 26 px shadow at the glow
    share; needing you warn and its light; failed bad; an answer unseen good 70 %), the two sights (`::before`, one box
    of gradients) in that colour, quiet at rest; who leads (`data-operator`: the main card, a board's lead) on paper
    tinted 14 % with its line, its writing field and its sights in its colour; selected and far rings as thick on the
    screen from anywhere by `--grid-resting`, set as the camera rests (Kurowire's `camera.resting`), never at a pinch's
    step: a width that followed every step had grid-ui's 60-card pan and pinch at p95 50 to 67 ms against 33. So are
    `--grid-unzoom` (far letters) and `--grid-label` (a drawn line's words) now, both on the stage: each change of them
    styles every card anew, and they changed at every 5 % of a pinch; meanwhile the plane's scale carries them (Kurowire's
    `FromAfar`: "laid out anew by it, so only once the view rests"). Sights are drawn only where they say something (at
    work, waiting, needing you, failed, an answer unseen, who leads, selected), in `currentColor`, and a far card's sign
    is one masked box: on all 60 cards, and with a variable set on each, they cost grid-ui's pinch +50 % style work. The head
    (`.head`, `glance/face.tsx`): 52 high, Kuro, the name and maker's mark over a role tag (always one: Main, a board's
    key and part, Subagent, Agent) and the model or whom it waits on (`doing`: "Waiting on Cy and Dee", "Waiting on 3
    agents", a cell as one), the pill beside them; the mark, then the pill's word, go before the name is cut (a flex
    shrink of a million, as Kurowire's), so a name of 30 letters reads whole at 60 %; collapse and ⋯ 32 px without a
    finger on a wide screen, a thumb's 44 with one. The pill (`pillOf`): Ready, Running with its ring, Waiting, Needs
    you, Failed, Done (with a dot while the answer is unseen); far out its sign beside the face (`Named`). Lines
    (`links/line.tsx`): the quiet line over its faint light; work on it (a kin session at work at its far end, a
    message on its way along a drawn line) makes it the accent at 45 %, heavier, its light stronger and breathing, and a
    dashed flow goes over it toward who does the work at Neon's pace (`900ms steps(18)`); a message's pulse runs along
    it once (a dash of 0.14 of its length, 1.1 s, a Web Animation); the work's name is on its middle (`FlowLabels`:
    mono 13 px in grid units, a dot; not far out, not when the card doing it is collapsed); answered, the line calms at
    once and says "Answered: …" on green for 2.6 s (`SHOWS`, its `pass` keyframes), then a draw takes it off. What
    Kurowire loops in CSS (the flow, the light's breath, the pill's ring) runs on the app's clock (`motion.js` flows,
    breathes, turns): the no-looping-css rule. Not taken: Kurowire's lift shadow on every card, and its role tag's 10.6 px
    letters (12 here). Each line's element is made again only as it changes (`lineNode`, counted `line`): a session's
    start draws its card and its own line, a pan none (`test/grid-look-ui.test.ts`, which also takes the pictures with
    `GRID_SHOTS`).
  - **Cards** (PP-712, the owner's "why does our grid not look like the original?", 2026-12-29; `grid/cards.js`): as
    Kurowire's large cards, 400×500 at 100 % (`CARD`): a head (Kuro, title, maker's mark, the board part as badges,
    the model short, `shortModel`; a pill of the mood; the subagents' count that folds their cell; collapse; ⋯), the
    session's live conversation and a message box in the card (`send` as the person's words; + opens more; the app's
    mic through `pocket.useDictation`/`MicButton`). PP-701 had small cards and left sending to a dialog (kuro-gaps row
    26 rated an in-card composer a medium fit for phones); the owner wanted the original. Kept light: a conversation is
    asked for only by the cards in sight and near (zoom ≥ `NEAR` 0.6, `NEAR_PHONE` 0.8; a quarter of the view around),
    12 at most, nearest the middle first, plus the one written in (`cull` sets `talking`); each gets its newest 30 items
    (`pocket.useTalk`, below). Under near and above far (0.5) an open card is the compact card, laid out once and
    scaled by 5/3 (`.grid-card-glance`); far out a large card's title is 44 px, a cell's 36 px, at every zoom. Nothing a
    pinch changes lays a card out again: Build APK #653 failed on GitHub's 2-vCPU runner (60 cards, p95 66–167 ms) when
    the glance's size and the far title followed `--grid-unzoom` step by step, and every pointer move read the
    stage's place (`getBoundingClientRect`, a forced layout each time; now read as a press starts and on a resize);
    collapsed (per card: `{ all, but }`, per device, Kurowire's) it is `SMALL` 300×140 at any zoom. A tap selects;
    on a card too small to read it flies there (`goTo`, filling a phone's width, centred in what the controls leave);
    a second tap opens the session. Writing in a card keeps it above the keyboard (`keepInView`: its foot first, its
    head only when the whole card fits, so the stage's resize coming after the visual viewport's does not move it back;
    on focus, at the next paint after the stage's or the visual viewport's resize, and as a flight lands). A view fitted by itself fits again when the stage's size changes until
    someone moves it (the stylesheet can come after the first draw). Cards are elements made again only when what they
    show changed (`cardNode`), so a drag redraws one card; a card's conversation redraws only itself.
  - **Cells**: a session's subagents are one card (`c<id>`, kept on the server like a session's, `cellsOf`): name,
    "N agents · led by X", what the lead was last asked (from its conversation when in sight, else the newest member's
    task), a row each (Kuro, name, model, task, state, time; its menu is the subagent's), and New subagent, Message the
    lead, Fold. Subagents are no longer cards of their own (`a<id>` places stay unused).
  - **Ports and the toolbar**: dots on the middle of each side of the selected card (a mouse's hovered one), where lines
    meet cards (a dot drawn there too); a drag from one draws a line to the card let go on (`gestures.js` `link`/`linked`,
    the browser's own hit test), a tap starts Connect to…. A finger in a conversation scrolls it (`scroll`, then a
    `fling` on the frames) and never lifts the card; a mouse there reads it as a page. The toolbar: select / pan (V, H;
    pan makes every press move the grid), + Agent with its menu, note, line, tidy, ⋯. Measured (`test/grid-ui.test.ts`,
    and on the owner's phone, an Android 17 WebView, with 25 large cards): a pan and a pinch with all in view and a pan
    near with 4 conversations drawn kept every frame at the display's rate (p95 16.2 ms at 60 Hz), as PP-701's small
    cards did (16.3 ms).
  - **Camera**: one transform on the world, `will-change` only while moving; the dots move by a transform within a tile;
    a kept view (per device) stays only while every card is in it; flights to a card are finite frames. Gestures are a
    pure tracker (`gestures.js`): one finger pans, two pinch, a held finger (420 ms) lifts a card, a mouse drags at once;
    a dragged card aligns with its neighbours (`snapped`, guides). A long-press timer that wakes early waits again.
  - **Overlays**: "N for you" (flies to the next), "N running" (`pocket.showRunning`), Find; the small map, zoom, Fit,
    Tidy (`tidied`), collapse. "See on the grid" is a `sessionMenu` row with `row` and `running`, opening the page with
    `{ focus }`.
  - **Tools**: `grid_view`, `grid_place` (deferred: `deferred-tools.ts` names them).
  - **Pi arranges it** (PP-705, after Kurowire's `layout`, `place`, `line_up`, `tidy`, `add_uplink`, `cut_uplink`):
    `grid_place` (x and y, `beside` a card on a side, or a free spot; `family` puts a session's family by it, `model.js`
    `familyOf` and `arrange.js` `familyToBring`, and its subagents' cell, so their lines show; one on another grid is
    left there and named),
    `grid_arrange` (tidy, or a row, a column or a block of the cards named), `grid_line` (draw or cut a line that carries
    messages, through `host.sessions.connect`/`cut` as the session, so a person's cut refuses it) and `grid_undo`. Pi
    does not see the grid: the server lays it out as the page does (`grid/arrange.js`, open card sizes: a phone shows
    them collapsed, smaller, so the room stays) and tells Pi each place and what lies over what. For PP-718 (a session
    made from a card joins its grid by it, its family's count on the card, hiding a card) the pieces are kept apart:
    `familyOf` (the same relations the lines are drawn from), `familyToBring`, `spotsBy` and `joinOps` (the changes
    that put cards by another, clear of the rest, with their Undo, as `addOps`/`removeOps`/`inverseOps` give them);
    PP-705 names nothing `hidden` or `linked`. Each change is kept per
    person (`host.data` `pi-changes`, the newest 20) with what undoes it (`inverseOps`: every card it touched back on the
    grid it stood on; a line drawn, cut; a line cut, drawn again) and goes in the Activity (`pi-<kind>`, with the
    session's title). The page hears `pi-change`: a toast with Undo (`POST undo`, the person's; taking back Pi's line
    is a person's cut). Cards a change from elsewhere moved (Pi, another tab, an Undo, a tidy) glide there: one Web
    Animations transform from where each was drawn, 420 ms, new ones fading in, the lines fading back after; a drag let
    go here does not glide, nor anything with reduced motion or a hidden page. Not Kurowire's: no sizes (cards have
    theirs), no `views`/`show` (Pi does not move the person's view), no cells to make (a session's subagents are its
    cell).
  - **Sessions join by themselves, "+N linked", hiding** (PP-718; the owner, 2026-12-30, #993). The session feed hears
    a session just made (`host.sessions.on(source, "created")`, `session-feed.ts` `MadeSession`): each beat looks through
    the list it already read for sessions made in the last 2 minutes (`MADE_MS`) that came, or got their fork, starter,
    runner or task board, since it looked (the runner: `ranBy`, a task session's run's `reportTo`, the session that ran
    it with task_run and hears its reports, read from the boards' runs once a list, `Projects.runReporters`; shown only
    to whom may see it; a `run` line, in the family); told once a beat, as a list, to whoever sees them, and only while someone listens.
    The Grid listens for each person with cards on a grid (from the app's ready, or their first change). A session
    whose origin, starter, runner or board main session (the first on a grid) is on a grid the person did not turn it off for
    (`host.data` `settings`, `{ [grid]: { join } }`) is put by that card (`joinOps`), one change a grid, kept as the
    change of the session it came from (`pi-changes` kind `join`: the toast, Undo, `grid_undo`, the Activity's
    `pi-join`). Nothing else is read for one whose card is on no grid (`feed.read` counts reads of the list, PP-715).
    A card's "+N linked" is `model.js` `linkedOff` (its family as `familyOf` has it, and the sends of the last half hour,
    each read once for the whole grid): the page lists them (`LinkedPanel`) and puts the ticked ones by it (`spotsBy`,
    clear of hidden cards too, `addOps` with its Undo). Hidden cards (`host.data` `hidden`, `{ [grid]: [card] }`, per
    person; `POST hide`, view access) keep their places: the page places every card, then leaves out the hidden ones
    and their cells (`hiddenOn`, `isHidden`), so their lines go; they are not counted on top, and "N hidden" marks
    one that needs the person. Show hidden cards (this device) draws them faded, with their lines. A card taken off a
    grid leaves its hidden list there. Pi's `grid_hide` hides and shows (kept with Undo) and sets `join`.
  - **Ways to linked cards out of sight** (PP-745; the owner, 2026-12-31, #993, Kurowire 0.18's teaser; ported from
    Kurowire ef20b2c `cards/stubs.tsx`, `cards/stubs.module.css`, `grid/view.ts` `show`). Kurowire's sectors are views
    of their own, so its stubs name the agents in other sectors; here the sectors are frames on one plane, so
    `model.js` `stubsOf` also counts a hidden card and one in the same sector more than `STUB_FAR` (1600) away, edge to
    edge, over `linesOf` of every card (hidden ones too), the lines that stay only (not a message's of the last half
    hour, nor a note's). It is worked out with the model; the page names them (`stubsShown`, with the sector's name,
    "hidden" or "far off", and Kurowire's `open` while a message is on its way between the two) under a key that is
    the same while they are, so a card draws them again only as they change (`useStubs` keeps the element; counted as
    `stubs`). Only from `STUBS_ZOOM` (40 %) up, by the stage's `data-stubs`, so a zoom draws nothing. A press flies
    there (`goTo`) and picks it; a hidden one (or the cell of a hidden session) is shown first with `hideCards`' Undo.
    Not Kurowire's Escape for the list: Escape closes the page, as everywhere in the app; a press elsewhere closes it.
    Each chip is pressed as 44 high, drawn as 28 (a phone's main card near, at 0.9, keeps 40 on the screen).
  - **The main card, finished ones, many at once** (PP-719; the owner, 2026-12-30, #993: "how do I hide those, how do
    I tell the main session"). `model.js` `hubOf(cards, main)`: the person's mark (`settings[grid].main`, set by
    `POST look`, view access) first, as a choice the person makes must win, then the board's main session, then the card
    most others hang from by `forkOf`, `startedFrom` or `ranBy` (at least `HUB_LEAST`, 2; the oldest of equals). Its box
    is `HUB_SCALE` (1.5) larger everywhere a size is worked out (the page's `sizeOf`, `arrange.js` `sizeFor`), and it is
    drawn at its own size with `scale(1.5)` from its top left, so its letters, face and badge grow with it and nothing
    inside is laid out twice; `hubAfter` sizes what joins by a card that it makes the main one. `tidied(..., hub)` lays
    the hub's group out first, the hub in the middle, depth-1 neighbours taking turns right and left, deeper ones on
    their side. Finished = Kuro asleep (`finished`, `finishedOf`, not the hub): CSS `.finished` (by colour only: the card's
    `--text`, `--body`, its border, Kuro's face and eyes, a maker's and a role's colour set to muted ones; a smaller face)
    and `.dim` lines (a hairline stroke) unless live. Never `filter` or `opacity` on a card: Build APK #660's grid-ui
    "60 cards" went to p95 83 ms on CI with `filter: grayscale(1); opacity: 0.6`, each such card a surface of its own at
    every frame without a GPU; the perf test settles two thirds of its cards and checks no card has either; `settings[grid].dim` false turns it off. Far out a card shows `refOf`:
    the first `[A-Z]{2,6}-n` ref in its title, else `#id`. Picking several is a page state, not a tool: a tap toggles,
    and `gestures.js` `box` makes a drag from the empty grid a `box`/`boxed` pair (a second finger `unbox`es and
    pinches), drawn by writing one element's style, so a box drag draws no page; one-finger pan stays the default.
    Pi's `grid_hide` gets `finished` (its description unchanged, so no prompt eval).
  - **Acting on it** (PP-702; the owner's form TyjUJXMd; PP-712 brings Kurowire's large cards, so each piece is one
    component in `grid/act.js`, the message box `Composer` among them, for the card to hold later): a finger held on the
    empty grid (`gestures.js` `hold`, or a mouse's right button) opens New session here… (`POST start`:
    `host.sessions.create` for the person, the card at that point or beside it) or Note here; the empty grid's Start
    starts one with the goal as its first message. A card's menu is a list the page builds (`itemsOf`). Stop, Archive and
    Take off ask first: `GET loss` names what ends (`run`, `subagents:n`, `answers:n`, `held:n`, `unanswered:n`,
    `waits:n`, `lines:n`, `cards:n`), and Cancel has the focus; Archive and Take off have an Undo (a stop has none).
    Everything done is noted per person (`host.data` `activity`, the newest 300) for the Activity's Everything; its Tasks
    are the app's messages along lines.
  - **Lines that carry messages** are the app's (`session-routes.ts`, below), drawn and cut here (`POST connect`, `cut`,
    `withdraw`, `release`), heard by `host.sessions.on(…, "routes")`. `linesOf` puts them first (kind `route`); a line's
    words are its newest message between the two (`labelOf`: blue out, green Answered, amber ended), a 40 px button at
    its middle that opens its history; a message leaving and its answer coming back each travel it as a dot.
  - **Notes** (`n<n>` cards, `host.data` `notes`): each a page in Documents (`host.documents`, the person's: a board's grid
    in `project:<KEY>`, the other in `mine`), a title kept free with a number. Who is told (`linked`: joined by a note
    line; `grid`; `global`: every session on the person's grids): `host.annotateTurns("grid-notes")` names them once,
    again only when the set or a page's save time changed (in memory; a restart tells once more).
  - Each card's next schedule (`GET schedules`, `host.schedules.list`, read as the page shows and comes back into sight),
    and Answer for Pi's questions (the entry's `interview`, `pocket.openInterview`).
  - Tests: `test/grid-act.test.ts` (start, send, lines and answers, loss, archive, notes told once, schedules),
    `test/grid-act-ui.test.ts` (Chrome: hold to make a session, right-click a note saved to Documents, Connect to… with a
    buzz, blue then green words and a dot each way, the line's history, cut and Undo, the Activity, a stop asked with
    Cancel first, a schedule, Answer opening the form, nothing spills at 390/1280/1920).
  - Tests: `test/grid.test.ts` (geometry, motion, gestures), `test/grid-model.test.ts`, `test/grid-server.test.ts`
    (bundled and off, tools, one grid, refusals), `test/grid-ui.test.ts` (Chrome at 390/1280/1920: add with Tick all and
    Undo, faces, collapsed, lines, fold, menu and Undo, find, tidy, pan, pinch, held drag kept, tap opens, mouse and
    wheel, far glance, motion on the clock and still with reduced motion, a message's dot, See on the grid, nothing
    spills, 60 cards' frame times, only reported on CI, and their work counted).
  - **Sectors, cells, guardrails, Freeze and Kill** (PP-723, under PP-703; Kurowire rows 64, 65, 70, 83, 84, 87). All of
    it is the drop-in's data per person (`host.data` `sectors`, `cells`, `settings[grid].guard`/`.frozen`) and general
    host API, no `POCKET_API` change:
    - A **sector** (`k<n>`: grid, name, `worktree` or `core`, folder, root, branch, members) is a worktree made as a task
      run's (`place-worktrees.ts` `placeWorktree`, which `project-runs.ts` now uses too: `.worktrees/sector-<name>`,
      branch `sector/<name>`, through `host.worktrees.make`, the owner's) or the project's folder. A session moved in
      gets its folder (`host.sessions.update` `folder`, `commands.configure` cwd: from its next step); `POST start` with
      `sector` starts one there. Closing (`host.worktrees.close`) runs `git worktree remove` without force, so uncommitted
      changes refuse it, named; the branch stays (Kurowire keeps `refs/kurowire/closed/…`; a branch is pi-phone's
      ref, as task runs keep theirs), and its sessions go back to the root. The page draws each sector as a frame
      around its sessions' cards (`model.js` `sectorFrames`, worked out with the model: a pan does no work for it), its
      label at a fixed size on screen (`--grid-label`) above the frame.
    - **The sectors' list, git and Merge** (PP-724, Kurowire `ef20b2c` `rail/`, `git.ts`, `merged.ts`, `grid/git.ts`,
      `dialogs/merge.tsx`). Git runs at the project's place through `place-worktrees.ts`: `worktreeState` is one shell
      script whose output has `@@name` sections (a look on the phone spawns one process, two only while a squash by
      hand is being found), `mergePlaceWorktree` checks the same state first and refuses, changing nothing, naming up
      to 5 files; `host.worktrees.state`/`merge` are the owner's, as `make`/`close`. Merged is read from git, as
      Kurowire does: noted in `branch.<name>.pi-merged` when we merge, else found from the commits made in the
      worktree (its HEAD's reflog) being in the project's branch, or merge-tree's clean tree being the project's (a
      squash by hand). A new worktree gets only the git-ignored files the owner lists (`settings[grid].copy`, `.env*`
      at first), not Kurowire's "all but build outputs": copying a phone's `node_modules` would take minutes and
      space; with `carry`, `git stash create` applied there and the untracked files. Kurowire's agents report their
      state (`report_status`); here a session's board task stands for it (`SessionEntry.task`, the worker task:
      Blocked, Review as "Ready to review" while nobody there works, the bar from its checklist), so the boards'
      `onChange` now schedules a session list beat. The page reads git as the grid opens, when sectors change, 600 ms
      after one of their sessions stops working and every 20 s in sight (3 s while a merge's sheet is open, whose
      button waits for a read); the list (`rail.js`, `story.js`) is drawn from one text of all it says, so the same
      element is kept while that text is the same: a pan draws none of it (`rail` counter). A desktop's column is
      an overlay at the stage's left, not a column beside it: the stage keeps its size (the camera, the sheets and
      the thumb measure it), and a fit keeps clear of it (`room`). A card dropped with its middle in another sector's
      frame moves into it (asked first while it works). Closing after a merge keeps the branch (PP-723's rule), and
      its sessions are archived unless switched off, those at work stopped first.
    - **Plans and files over the grid** (PP-742, Kurowire `ef20b2c` `glance/plans.ts`, `glance/plan.tsx`,
      `board/plans.ts`, `grid/large.tsx`). Pi reports a plan with `plan_steps` (Plan mode's module, `extensions/plan.ts`;
      allowed in plan mode, as it changes nothing in the work; `subagents: "always"`; deferred for now: in every
      prompt, with or without a sentence saying when, it took other behaviour down in prompt-eval, interview-end-audit
      10/10 → 3 to 7/10, and no wording tried made Pi call it by itself at least 8 times in 10; PP-752): its steps once, then `done`;
      steps anew are another plan, `[]` none (`step-plans.ts` `planAfter`, 1 to 12 steps of 120 characters). Kurowire's
      `report_status` also carries a state and a line for the sector; here the session's state and its board task say
      those, so the tool has only the plan. It is kept with the session (`SessionMeta.plan`, the catalogue: every list
      beat has it, no read of a document per session) or with the subagent in its parent's record
      (`SubagentRecord.plan`), and comes in `SessionEntry.plan`. The page works out how it stands at each draw
      (`model.js` `planOf`, Kurowire's `standingOf`): `goes`/`waits` while the session is on it, `old` once it is
      through with steps left (grey, "12m ago", the pill Answered), `done` and gone `PLAN_LINGERS` (6 s) after it
      answered; the card's element changes only with `planKey` (look, done, the ago, the steps), so a pan draws none.
      No `over` as Kurowire's ("it has begun something else"): a new run makes an old plan go on until Pi says another.
      A path in a card's words opens the app's file viewer in a sheet read through that card's session: `Markdown`
      marks its root with `data-conversation`, `openFile(path, id)` opens `{ type: "file", conversationId }` when it is
      not the session open here (the Files tile is that one's), and the sheet, `actions.view`, downloads and Office
      previews take its id; @ Mention only for the session open here. The grid stays under the sheet, so Esc or back
      leave it as it was, drafts included.
    - **Tidy and placement** (PP-737, Kurowire `ef20b2c` `geometry.ts` `tidied`, `board/arranging.ts` `tidiedUp`,
      `board/spots.ts` `crewSpot`): `arrange.js` `tidiedBy` is the one tidy of the page and of `grid_arrange`. It goes by
      `TIDY_LINES` (route, fork, started, task, run, subagent; not `send`, which a message of the last 30 minutes draws,
      nor `note`), with boards' leads as roots (`rootsOf`, Kurowire's `ROOT`) and the main card's `hubbed` group first;
      gaps 140 by 60, loose rows at least 1600 wide. Before, a tidy laid out the whole grid at once by every line, and
      a line across two sectors pulled one's cards into the other's columns: the frames grew over each other (the
      repro, two sectors of three and one line across, is `test/grid-arrange.test.ts`). Now each sector
      (`sectorOfCards`: its sessions' cards, their cells of sessions and their subagents' cells, hidden ones too) is
      tidied on its own with the lines within it, like Kurowire, whose sectors are grids of their own; the blocks stand
      side by side by where they stood, their frames' pad and head counted, what is in no sector last, in rows as wide
      as the grid was (or its widest block: a phone's view, at 15 % at least, still holds a grid kept narrow); from where the
      frames stand, so a second tidy moves nothing. A card placed by another (`geometry.js` `spotNear`, used by
      `placeCards`, `spotsBy`, `joinOps`) takes Kurowire's `aroundLead`: right of it then left, rows 0, 1, -1 centred on
      it, a row as tall as the new card and 50; then, where Kurowire fills rows 2 and -2, a second column (pi-phone's
      cards are 500 tall, Kurowire's crew 340); then rows to 2 and -2 farther out; 20 clear of every card; past 40
      rings, `freeSpot`. Never above or below the card, so its line is short and goes round nothing. A card that becomes
      the main card by those that join it (`joinOps`: two hang from it now) is larger (PP-719) and reaches over the first
      one beside it; that one is put by it again first (`moved`, with its Undo), so the crew still stands three a side.
    - **300 cards** (PP-739, Kurowire `ef20b2c` `stores/sight.ts`, `grid/stage.ts` `useSight`, `cards/shell.tsx`,
      `stores/awake.ts`). Measured first (`test/grid-300-ui.test.ts`, master 1c807c82 at 390 and 1280): every card was
      drawn whole (21,014 elements in the world far out), each frame of a pan or a pinch looked at all 300 for last lines
      (600 near, for conversations too), far out the page read 84 sessions' contexts for last lines, and near it opened
      9 to 12 conversations. Now `sight.js` decides what each card holds as the view rests, or moves slower than
      0.45 px/ms (looked at most every 120 ms): `near` all of it, `name` its far words, `mark` (smaller than 46 by 22 px
      on screen, from 10 %, the least zoom now as Kurowire's) and `bare` (more than 240 px out of sight) nothing, its
      colour by its mood (`.grid-card[data-sight]`). Changes are filled from the middle outwards at Kurowire's costs a
      frame (all at once where frames are dear), and each card hears only of its own look (`useSight`), so a change
      draws only the cards it changes and a pan draws none. The cards in a part of the grid come from squares of 500
      grid units (`geometry.js` `indexOf`, `boxesIn`, made once a model), so `cull` looks at those around the view, not
      at all of them, and far out at none (no last line shows there, so none is asked: looking from afar reads no
      session). Near, the 3 cards nearest the middle show their conversation, a phone 1 (`talksAtOnce`; the server still
      allows `MAX_TALKS`); the rest show their state and last line from the feed, anew each beat. Last lines are kept
      in `<data>/last-lines.json` (`session-feed.ts`, written 2 s after a change and as the server stops): one from
      before a restart holds until the session's next run ends, so a restart reads no context again. A card written in
      or carried keeps all on it (`sight.keep`). Not taken: Kurowire's `glance` level between near and far (pi-phone's
      far words are its `Named`), and waking a conversation only when pressed (pi-phone runs no process per session).
    - **A card over the whole screen on a phone** (PP-740, Kurowire `ef20b2c` `phone/order.ts`, `pager.tsx`,
      `growing.ts`, `inside.tsx`, `pages.tsx`; `grid/inside.js`). A finger's tap (`pointerType` not a mouse, width under
      700 px) opens the card at any zoom, as a layer over the Grid's whole page, not the stage; a mouse keeps the map's
      tap (select, bring near) so a narrow desktop window and the tests' clicks work as before. The pages are
      `orderOf`: rows of 200 grid units from the left, a cell's members (`a<id>`, or a cell of sessions' `s<id>`, lead
      first) in its place, notes last; each page knows the map card it is seen as (`card`), which it grows out of
      (300 ms, one transform on the compositor) and goes back into (280 ms). They lie in the browser's own scroller with
      `scroll-snap` (no gesture of ours: the app's edge swipe is off on the page, `swipe: false`), two drawn at each side
      of the one open, those beside drawn once it rests 250 ms; a neighbour shows its last line, the page open its live
      conversation (`pocket.useTalk`), so a swipe opens one conversation and the map's stop while a card is open (`cull`
      asks none): at most two for the 250 ms after a swipe. The map is `display: none` under it once grown (400 ms), so
      its motion and painting stop; a swipe draws no card of the map (`inside.swipe`, `inside.page` counters). Back is
      `pocket.useBack` (new in the drop-in API, `web/back.js` `useBack`): one layer above the page's, so the phone's back
      closes the card before the page; a swipe changes the page, not the history. The map's camera does not move to
      open; leaving jumps it only when the card it goes back into is out of sight. Drafts are the page's `drafts` by card
      id, shared by the open card's box and the map card's. Not taken (pack A's other items, for later): the open card in
      the address, double tap for two zoom levels, the bar's name opening "Who is here", a pull down or a pinch to leave.
    - **A thumb's foot and sheets from below on a phone** (PP-741, Kurowire `ef20b2c` `phone/line.tsx`,
      `phone/phone.tsx` `useRound`, `sheets/frame.tsx`, `sheets/sheets.module.css`, `sheets/in-sight.ts`,
      `dialogs/dialogs.module.css` `.ways`). "N for you" stands at the foot on the left under 700 px (the top chip there
      goes): it counts the cards in `order` whose mood is `calls`, `hurt` or `glad` (asks, failed, an answer not seen),
      in that order and then the grid's, not faded; a press opens the first over the whole screen and begins a round
      (the page's `round`, whom one went to). In it "Next: <name> asks you something / failed / is done ›" stands over
      the box of the card open, the first of them not gone to yet; none while the one open asks (that waits for you
      first), none once everyone was, and it goes while one writes. Back on the map the round ends. Every box of the
      grid is one frame, `sheet.js` `Sheet` (`act.js` `Dialog`, the add, linked and hidden lists): under 700 px a layer
      over the stage (the scrim; a tap there closes) with the sheet standing on its foot, its handle and title on top (a
      drag down of 96 px, or a flick of 0.5 px/ms past 24 px, closes it), what it holds scrolling as one (rows 56 high),
      and its buttons side by side at its foot, 48 high, without Cancel unless it asks (`asks`: a Confirm, the kill
      switch). It is over the keyboard because the app's page is only as high as the keyboard leaves it
      (`interactive-widget=resizes-content`, Android's `adjustResize`), so nothing measures the keyboard; the field with
      the caret is scrolled into sight as the body changes height. Each sheet is a `pocket.useBack` layer, so back closes
      the one on top, then the card open, then the page. Wider, its layer, body and parts are `display: contents`: the
      box near the top it was. Not taken: Kurowire's half second in which a new sheet takes no press (`calm.ts`; the
      tests' clicks come sooner), the ⋯ sheet with the minimap, "Who is here", and a card's menu as a sheet.
    - A **cell** (`g<n>` card: goal of 400 characters at most, lead, members) draws its sessions as rows
      (`GroupCard`); their own cards are not drawn and their lines go to it (`linesOf` `alias`). Tell everyone is
      `host.sessions.send` to each, its request id `<key>:<session>`, so a retry sends nothing twice.
    - **Guardrails** are enforced by the drop-in's own `beforeTool` hook (Pi Durable's `hook(ToolTask)`): only
      `session_start`, `session_fork`, `task_run`, `subagent` spawn, `task_merge` and `session_send` are looked at, so
      every other call returns at once. Refused: a start while the grid is frozen, inside a cell, with `spawn` off, or
      with `most` sessions on it (subagents do not count); `task_merge` with `merge` off; a send or start past `sends`
      an hour (counted by `SessionControl.used`, as `sessionSendLimit` is). `push` is said only, in the
      `grid-guardrails` turn note, which tells a session on a grid its sector, cell, guardrails and freeze once each
      time they change. A git merge or push in a command is not looked at: the sheet's table says so.
    - **Freeze** (`session-freeze.ts`, `<data>/session-freeze.json`): a frozen session (or its subagents) starts no new
      run; the person's own words still go. Held, durably, with the request id they came with: a `session_send` to or
      from one (a negative number, which `session_unsend` takes back), and any `commands.submit` with `via` (a task
      run's report, a line's word, review findings). A line delivers none to it (`session-routes.ts`); a schedule that
      comes due sleeps `FROZEN_RETRY_MS` and looks again; `session_start` from one is refused. Unfreezing sends what
      waited, in order, and pumps the lines. Messages already queued in a running session's inbox go with its run (Pi
      Durable places follow-ups at the run's end; holding those would need the durable queue itself).
    - **Kill** names before (`GET kill`): each run and its subagents, each task run that ends without its answer and
      who is told, each message on a line withdrawn or left without its answer, each queue (`commands.queuedTexts`),
      held messages, and what the sessions' commands left running (`host.processes.list` for a person). Then it
      freezes the grid first (nobody is told or set to work again), stops each run without holding its queue, withdraws
      the lines' messages, and with the switch stops the processes. Pi's `grid_settings` kill asks on a card naming the
      same, and leaves its own run out.
    - Tools (deferred): `grid_sector`, `grid_cell`, `grid_settings`. Tests: `test/grid-sectors.test.ts` (worktree and
      its runs, branch kept, dirty refused, cell told once, guardrails refused with why, Freeze and Undo, Kill named and
      done), `test/grid-sectors-ui.test.ts` (Chrome: frames and a cell's rows, a pan over them does no box, face, card
      or model work, Freeze chip and Undo, the kill switch, Tell everyone, the guardrails' table, nothing spills).
- **Lines that carry messages** (PP-702, `session-routes.ts`; the owner's form ACAGNWAQ, 2026-12-29: a line drawn on the
  Grid lets two sessions message each other, the answer coming back along it). The owner removed pi-pocket's linked
  sessions and Agent Teams on 2026-10-17 (section 3); their reports came back by themselves from every started session,
  sat in a lead's queue where a stop, a failed run, a spend limit or a restart lost or doubled them (pi-pocket #557, #558,
  #578, #586), and a lead started teams on its own. This is built against each:
  - **Only a drawn line routes**, between two sessions the person sees and steers; `session_send` along it is still
    `session_send` (its description unchanged; its answer says it went along a line). A cut is kept (`cuts`): Pi never
    draws it again (`SessionControl.connect` from a session refuses it); only a person does. A cut Pi makes itself
    (`grid_line`, PP-705) is kept with its session (`session`) and holds nobody back: Pi may draw that line again.
  - **One message out at a time to each session, in a run of its own**: one whose answer comes back waits on the line
    (`waiting`) until its session is idle with nothing of ours `delivered` there, then goes as a follow-up (`route-<n>`
    request id). Pi reads queued messages together and answers once, so one answer for several would be no one's.
  - **The answer is the durable submission's** (`SubmissionRecord.answer`), read when `Submission.wait` settles, and sent to
    the sender with request id `route-answer-<n>` *before* the ledger says `answered`: a restart in between sends it again
    and finds the first. `delivering` (the message itself) works the same way; delivered messages are watched again at a
    start. The storm test sends 36 messages among four sessions and restarts the router halfway: each answer once, to its
    sender.
  - **Ends are told**: `aborted` tells the sender it was stopped and holds the rest for that session (`held`) until it runs
    again (busy without one of ours) or the person presses Go on; any other unanswered end tells why. A sender session
    takes its message back with `session_unsend` (its number from `session_send`), a person from the Grid: one not
    delivered is never seen, one delivered tells the other side (steered in) that nobody waits for it. A cut withdraws
    what is out the same way. A session gone or archived fails what waits for it, and its sender is told.
  - **Spend**: each message counts toward the sender's hourly limit; answers and notices count toward none.
  - Kept in `<data>/session-routes.json` (lines, cuts, held, the newest 500 messages and every one still out), written
    whole. Drop-ins: `host.sessions.routes/connect/cut/withdraw/release`, `on(…, "routes")`; and acting for a person
    (`{ person }` as the source: `create`, `send` as their own words, `stop`, `fork`, `update`), `host.documents`,
    `pocket.openInterview`. Tests: `test/session-routes.test.ts`.
  - **Replies without a line** (PP-722; the owner, 2026-12-30, after #993 never heard that PP-719's task session had
    done the two jobs it sent it): `session_send` takes `replies`, by default on when the sender started the target
    (`linkedFrom`) or ran its task (`task_run`, the run's `reportTo`), off otherwise. The message goes as any message
    goes (queued or steered); the answer of the run it joins (its submission's `answer`, as along a line) comes back to
    the sender once as `[reply from #N "title" to your message M ("…")]` with the answer (cut at 60,000 characters), a
    follow-up that wakes an idle sender. Not pi-pocket's reports again: one reply per message sent, never a later run's;
    request id `route-reply-<submission>`, so a restart sends nothing twice; out replies (`replies` in
    `session-routes.json`, the newest 200 settled kept) are watched again at a start. A stop or a failed run tells the
    sender; one taken back with `session_unsend` (marked `unsending` first) tells nobody. A line with answers keeps its
    own way (one answer, no reply besides); along a line without, the message is noted there and the reply comes too.
    The prompt's line on sessions says it, with no default on the parameter (the prompt budget).
- **Presence from references** (PP-732, epic PP-716, after Chord's design §19; `src/server/references.ts`,
  `web/here.js`, `web/references.js`): each tab's link (its event stream, a `Client`) holds references to what it
  shows: `session:<id>` (held as it joins the room, released as it leaves), `page:<module>:<id>` (the page over the
  conversation, which the tab says with `POST /api/references`, the whole list each time, numbered), `board:subagents`
  (`setBoard`). Who is on something is the set of its holders, one row per person (`peopleOf`: tabs, devices by the
  signed-in device or else address and browser, away when every tab is hidden); a session's `presence` is its
  holders with who types. A dropped link is a departure at once (`detach` drops all it held): no consumer-side
  linger, no leases. Each open, close and drop changes a reference's holders once (`presence.change`, counted), and the
  same said again changes nothing. Smoothing is the app's: `web/here.js` shows a departure, or fewer tabs or devices,
  only once it lasted 3 s (a reload, a session switch and a network change come back sooner), and an arrival and every
  other change at once. The people button says a session is open on several of the person's own devices (a tablet
  and the count; the People panel's "here · you, on 2 devices"). `References.follow(prefix, listen)` runs a person's
  work from their first reference under the prefix to their last: drop-ins get it as `web.follow` (their own
  `page:<module>:` pages, for people their browser part lets in, started as the version installs), which took the
  place of the Grid's lease (`grid/watches.js`, PP-711); `pocket.onConnect` tells a page to read again once its link
  came back. Feeds follow the same references (PP-728, next).
- **Feeds only while followed, as folded deltas** (PP-728, epic PP-716, after Chord's design §11, "Followed members and
  demand" and its watches that fold while the receiver is busy; the Grid proved both, PP-715; `src/server/feeds.ts`,
  `web/feed.js`, `web/follows.js`). A tab follows a feed by holding `feed:<name>`: named as it connects (`f`) and with
  each list of what it shows after (`POST /api/references`, `feeds`). The session list is followed while the tab is in
  sight (everything in the app reads it), Running now while its sheet is open and in sight. A feed goes only to the
  tabs that hold it, and its work runs only while one does: a beat of the session list with no follower, no board open
  and no drop-in listening reads nothing (`list.idle`); Running now, which tabs polled every 2 s, is worked out every
  2 s per person while one of their tabs follows it (`References.follow`) and sent only as it changes. What goes is
  what changed since what each tab has (one module for both sides, `web/feed.js`): a feed is named parts of rows with
  an `id`; the server makes a snapshot once a beat for those who see the same (each row made JSON once, the parts that
  did not change kept) and for each snapshot tabs hold the update once (`sendFeed`: the rows that changed or came, the
  order when a row came, went or moved; the whole when that is no larger), so a burst within a beat is one update and a
  tab back in sight gets all it missed folded into one. Snapshots are numbered from the clock (`rev`), so a server
  started again never reuses one; a delta from a number the tab does not have is a gap (`FeedGap`): it connects again
  and reads the whole once. A new connection reads the whole once, or only the number when it names the one it holds
  (`sl`, which was the list's hash, PP-491). The subagents board takes the same deltas (whole as it opens). Tabs below
  protocol 6 follow the list always and get it whole. Notices: the same one again to a tab within 1.5 s is folded into
  it (`notice.folded`); those about a session reach only its tabs, as before. Modules' events: `web.send(…, { shown:
  true })` goes only to the tabs that show one of the module's pages or sheets (`sheet:<module>:<id>`, which the tab
  holds beside its page; not a page, so `web.follow` does not start for it); the Projects board gathers its changes for
  250 ms into one `changed` (`projectIds`) for those tabs. The session view was already followed (each session opened
  is its own connection, and its updates carry only what changed). Counted (`whole:`, `delta:`, `held:`, `bytes:`,
  `send:<event>`, `running.beat`, `board.changes`; `test/feeds.test.ts`): a tab that does not follow gets nothing; ten
  renames go as at most two deltas; a tab back in sight gets one; a reconnect reads the whole once.
- **Drop-ins that come with pi-phone, and the API the Grid needs** (PP-706, epic PP-700; the owner's form WiFFGQYb: the
  Grid is a drop-in shipped in the APK, off by default, and the app adds only general drop-in API for it). All of it is
  addition: `POCKET_API` stays 2.
  - **Bundled drop-ins** (`src/extensions-bundled/`, loader source `bundled`): drop-ins in every way (the drop-in host
    proxy, TypeBox and tool-name refusals, the same API) but in the app's own folder, so an update updates them; off
    until the owner turns them on (`#isOn`: only built-ins default on); never removed (`removeDropIn` takes the owner's
    drop-in folder only); an owner's drop-in of their name is a name clash and never loads (`builtInFiles` lists them
    too, so an install of that name is refused). Settings › Extensions says "comes with pi-phone"; `extension_inspect`
    lists them apart; the `settings` tool's help says so.
  - **Sessions for drop-ins** (`session-feed.ts`, on `host.sessions`, beside its `start`): `list(source, { scope })`
    (each session and subagent the person may see, its state in a word, what joins it, its last words when known;
    `source` a session or `{ person }`, for routes), `on(source, "changed" | "removed" | "sent", fn, { scope })`
    (worked out at the session list's own 400 ms beat, per listener's person, by comparing each entry's JSON; `sent` from
    `session_send` and `session_start`, kept 30 minutes for `relations`), `relations(source)` (links and sends),
    `lastLines(source, ids)` (the end of the last answer, redacted: from the run-ended event the phone hears, else read
    from the context, 12 at a time, kept until the next run ends). `list(caller, query)` with a string is still the
    `sessions` tool's. "Unseen" stays in each browser (seen.js), so it is `pocket.unseen`, not a field.
  - **`host.data`** (`extension-data.ts`): each drop-in's own data for each person, JSON by key, in
    `extension-data/<name>/people/<person>.json` (written whole, renamed into place, kept in memory), so Remove with its
    data takes it too. The loader's drop-in host proxy binds it to the module (`PocketHost.dataFor`).
  - **A session's conversation in a card** (PP-712, `pocket.useTalk(id)`, `web/talks.js`): a hook; the tab tells the
    server which sessions its cards show (`POST /api/talks`, as peek tiles' `POST /api/peeks`, a list of its own, at
    most `MAX_TALKS` 12, sessions and subagents the person may see), and the room of each sends `talk` events at the
    peek tiles' pace (once a second at most): `talkOf` in `projection.ts`, the newest 30 items (user, assistant as
    Markdown, a run of steps counted as one, events), each text cut at 2000 characters, all within 24 kB, from the newest
    400 entries; `start` when they reach the conversation's own start; `live` (busy, the words so far, steps). After the
    first whole, a tab of protocol 5 (`TALK_OPS_PROTOCOL`) gets what changed as Chord's delta ops (PP-715,
    `diffRevisions` on the server from what the tab has, `applyImmutable` in `talks.js`, served from the package as
    `/vendor/chord/delta/`): a new message is a splice of the items, a streaming answer an append to `live.text`, and
    the items a card had stay the same objects, so the Grid draws only the new ones (`TalkItem`, its element kept by
    item). Tabs that have the same are diffed once a beat, each update made JSON once; whole when ops would be larger. A
    tab with more than 256 kB not taken yet (`TALK_BACKLOG`) is held, and gets what changed meanwhile as one update
    (folded) once it catches up. Older tabs get the items whole when they changed, else only `live`. Events skip the
    store (`onTalk`), so a streaming answer redraws one card. A hidden tab asks for none. And `pocket.useDictation`/`MicButton`, the composer's dictation for a
    drop-in's own box (shown as Menu › Dictation shows the composer's mic). Tests: `test/talks.test.ts`.
  - **pocket**: `openPage(id, props)` (props in `state.page.props`, JSON only), a page's `bare: true` (no app head; the
    drop-in draws it all, a canvas), `sessionMenu`'s `running: true` (a button on each session of Running now,
    `extensionRunningActions`), `tick(spec)` (the app's one clock: `tick.js` `addMoving`, its own variables only, a
    `set` that throws stops and says so, gone with the version), `serverNow()`, `unseen(id)`, `showRunning()`,
    `useBack(open, close)` (PP-740: a layer of the drop-in's over its page, which back closes first; `web/back.js`).
  - Tests: `test/extension-loader.test.ts` (bundled), `test/session-feed.test.ts` (list, scopes, rights per listener,
    sends, lastLines, host.data), `test/drop-in-api-ui.test.ts` (Chrome: Running now's button opens a bare page with
    props, tick in view and gone under reduced motion, serverNow, unseen, changes heard, data kept).
- **Left running** (PP-704, `background.ts`): what a session's commands start in the background and leave running.
  Every command of a session's environment (`PocketApp.#wrapped`, outermost) carries `PI_PHONE_SESSION` (its
  conversation) and `PI_PHONE_RUN` (this pi-phone's id, kept in `<data>/background.json`, so another pi-phone's processes
  on the same machine are not its; this server start's; a counter); every process it starts inherits them.
  Once the command ended, the processes still carrying a run's marks are left running: found in `/proc` (the phone and
  the server edition read it directly; a Linux machine runs `LINUX_SCRIPT` through its pi-env daemon, one `grep -z` over
  the environments), grouped into trees from the process whose parent is not left, zombies out. Chosen over wrapping
  each command (`setsid` tricks, pid files) because it needs nothing of the command and survives restarts: a run of an
  earlier start is never at work, so after a restart everything marked shows. Ports: Linux matches socket inodes with
  `/proc/net/tcp{,6}`; Android denies apps that file and netlink, so on the phone the ports a process names (command,
  `PORT`, its output's addresses) count when a connection to 127.0.0.1 answers. The output's end is the file its fd 1
  points to. A place is looked at 1.5 s after a command there ends, every 15 s (phone) or 60 s (machine) while something
  is left there, and when Running now asks and the look is older than 4 s / 30 s; machines with something left are kept
  in `<data>/background.json` too. Stop: SIGTERM to the tree's processes that are still the ones seen (pid and
  start), SIGKILL 3 s later; one on a machine only after a yes (`confirm` from the app's question, an approval card for
  `background_processes`). Windows machines (PP-714) have no `/proc`, and Windows gives no simple way to read another
  process's environment: `WINDOWS_SCRIPT` runs Windows PowerShell (64-bit, `-EncodedCommand` from Git Bash) with a
  little C# (`Add-Type`, C# 5 for 5.1's compiler) that opens each process the account may read, finds its PEB with
  `NtQueryInformationProcess`, and reads its environment, command line and standard output handle with
  `ReadProcessMemory` (64-bit layouts); the handle, duplicated, names the output file when it is a disk file. Start is
  its creation time in hundredths of a second since 1601, with the machine's own now as the reference, so `since` holds
  on the phone's clock. Ports by process from `Get-NetTCPConnection -State Listen` (none listening is no error, other
  trouble is). Chosen over a job object per command, which would need pi-env's daemon to make one and keep it after the
  command ends; the PEB read needs nothing of the daemon and survives restarts, as `/proc` does. Stop on Windows:
  `taskkill /PID` for TERM (no signal there: a window closes, a console program refuses), `Stop-Process -Force` 3 s
  later. macOS machines are not looked at yet (PP-713). Shown in Running now (`BoardSession.processes`,
  a session with only that is on the board, with no prompt), the session list (`processes: { count, ports }`, the top
  bar's chip) and `host.sessions.list` (the Grid's card chip). Tests: `test/background.test.ts` (parsers, trees, ports,
  and a real server left running, found with its port and output, stopped; a Windows machine that answers as one),
  `test/running-board.test.ts`.
- **Jobs** (PP-731, `jobs.ts`, after Chord's jobs, its design §15): one shape for background work that outlives the call
  that starts it. Intent: `Jobs.start` writes the record (`running`, kind, label, arguments as JSON, conversation, key)
  to `<data>/jobs/<id>.json` before the work begins. Run: output into a tail (`OutputBuffer` of `chord/output`, the last
  200 lines, 8 KB at most, dropped bytes and lines counted), a status in a few words; each change marks Chord's
  `Progress` (the first commit at once, then one each 250 ms at most and by size at 100 KiB/s, changes in between
  folded), and each commit writes the record and sends `job` to the owner's tabs once (made JSON once). Finish:
  `finish`/`fail` (or `run`, which does either and throws on), once; ended records beyond 20 a kind go. A record found
  `running` at start was cut off (a crash): recorded `interrupted` at its last write, its output kept; a clean stop
  (`Jobs.close` in `PocketApp.close`, the sites' `stop({ restarting })`) records what runs the same way. Chosen as a
  file per job (not one file, not the database): a running job's commit writes only its own few KB. Work Pi Durable
  carries on across a restart (a CI watch) starts a job of its own again by its key, whose first line names the
  cut-off one. On it: machine-tool installs and removals (`machine-tools.install`/`.remove`: the scripts' output; one cut
  off is told once by `machine_tools status` for its machine), Stop of what was left running (`background.stop`: the
  tree's output, each signal), site learning runs (`sites.learn`, key the site: a line per move; one cut off is told once
  by the next `site_learn` read of that site, with its moves), video making (`video.make`: the provider's job and
  states; one cut off is told once after the session's next `video_generate`), CI watches (`ci.watch`, key run and task:
  a line per status, the report). Counted (`work.ts`): `job.start`, `job.mark`, `job.commit`, `job.end`, `send:job`;
  tests assert counts, not times, read after `Job.settled()` (no paced commit in flight: PP-750, one still on the thread
  pool landed after a count). Tests: `test/jobs.test.ts`, `test/machine-tools-jobs.test.ts`, and the moved jobs'
  own (`background`, `sites`, `videos`, `ci-watch`).
  Shown (PP-733): `job` carries `jobView` (kind, label, phase, times, status, the output's tail and the lines it dropped,
  conversation, error; never the arguments or result), and goes only to the owner's tabs that follow Running now (PP-728).
  Running now's feed has a `jobs` part: `shownJobs`, the running ones and those cut off within a day, unless a later job
  of the same kind and key carries it on; the owner sees every one, anyone else those of sessions they may see. The
  sheet (`web/sheets/running.js`) takes `job` events outside the store (`onJob`) into a map by id and shows, of each job,
  the newer of the feed's row and the event's (by `at`), so between the feed's beats a job's change draws its row alone (memoized, `running.job`; `running.job-event` counts the events):
  its kind, how long it has run or when it was cut off ("Cut off by a restart"), its status, its last 4 lines (all of
  them when tapped). Pi's `jobs` (deferred) lists them, or one with its last lines. Tests: `test/jobs.test.ts`,
  `test/running-board.test.ts`, `test/work-ui.test.ts` (in a Chromium: one job's output draws its row alone).
- **Diagrams** (`web/rich.js`, pele 1.6.0 pinned): a ```mermaid block in any Markdown (replies, wiki pages, later
  interview questions) is a rich block of kind `mermaid` (`richKind` in `ui.js`), shown as **Diagram** with its code a
  tab away. pele is one 0.7 MB module, served as `/vendor/pele.mjs` and imported the first time a diagram shows.
  `mount()` draws it with `links: false`, `zoom: "auto"` (pan and zoom when large), and DOMPurify's SVG profile as
  `sanitize`. Its colors are CSS variables (`--pele-*`, set from the theme's on `.rich-diagram-canvas`), so a theme
  change needs no redraw. A diagram pele cannot read shows its error, with the line. **Statechart marks** (PP-316,
  `web/style.css`, after pstack's `references/render.md`): the statechart skill's classes on a state's node are coloured
  from the same variables: the groups (`blue`, `orange`, `purple`, `yellow`, `teal`, `tan`, `pink`) as a 30% tint of a
  series colour on `--pele-surface`; `breaks` (series 7, red: fill tint, border, words) and `mayBreak` (series 3,
  orange), whose `classDef` is a style attribute with the chart's own light colours, so these rules are `!important`;
  `bugPath` (series 8, blue border, after the bug marks so it shows on the broken state too) and `repeats` (series 4,
  dashed). Checked in `test/statechart-ui.test.ts`.
- **Interview** (`src/server/interviews.ts`, `extensions/interview.ts`, `web/sheets/interview.js`): pi-interview's
  `interview` tool, native. It keeps pi-interview's question format (`single, multi, text, image, info`,
  `recommended`, `conviction`, `weight`, `context`, `content`, `media`, rich options), its checks and normalisations,
  and its words back to Pi (MIT, ported to `interviews.ts`). Questions come inline or as a path, read through the
  session's env. The call is replay-safe. It stores `{ questions, draft, status }` in `InterviewsDoc` by call id, with
  recommendations pre-selected (except `conviction: "slight"`), then waits on `Approvals` with
  `form: { type: "interview", callId, title, count }`. The card (`InterviewCard`) has Answer, which opens the sheet,
  and Skip, which is a deny. The phone notification says "Pi has N questions: title". The sheet saves the draft 600 ms
  after each change (`POST /api/c/<id>/interviews/<callId>` with `action: save`), and `submit` or `cancel` ends it
  and answers the approval. A plain Allow is refused. An optional `timeout` ends it as pi-interview's timeout does.
  Only a sent form gives Pi answers in pi-interview's words. A cancelled or skipped one decides nothing (PP-696): Pi
  is told not to act on it and to ask in chat; what the person changed is listed as "picked before cancelling (not
  confirmed)", and pre-selections left as they were (`prefillOf`, compared answer by answer) as "your pre-selected
  recommendations, not the person's answers". A timeout lists them the same way, then Pi goes on with its judgment.
  Media: images (paths through `fileUrl`, data: or https URLs), tables, Mermaid (pele), HTML (`HtmlPreview`).
  Chart.js charts are not drawn: the tool's description points to Mermaid pie and xychart. Image answers upload to
  the session's upload folder and reach Pi as paths; in a session on a machine, each is copied there as the draft is
  saved (`Workspace.placeUploads`), and Pi gets its path there. `async: true` returns at once with a short id; a
  durable background task (`pocket.interview`) holds the approval instead, and once it ends sends the outcome as a
  message starting "Interview <id> finished." (`src/server/deliver.ts`, shared with `watch_ci`): while Pi works, as
  the setting `interview.delivery` says (PP-761), steer (the default: into the running turn at its next step, so Pi
  does not work on without the answers) or queue (after the run). Allowed in plan mode.
  `interview_withdraw` (deferred; PP-702, Kurowire's withdraw) ends such an open interview as `withdrawn` with Pi's
  reason: its card is answered, the task ends without a follow-up (Pi knows), and the form says "Pi withdrew these
  questions" with the reason. A waiting call's interview cannot be withdrawn: Pi is in the call.
  **Helpers** (`src/server/interview-helpers.ts`, `POST /api/c/<id>/interview-helpers`), for single and multiple choice
  questions while the interview waits, for those who steer, on the session's own model (`src/server/side-model.ts`,
  shared with titles: spend counted, held-back sessions ask nothing): More options (up to 3, added to the question),
  Review (a rewrite of the question and options, shown as a proposal; using it renames the draft's choices by
  position), and Ask beside each option (a thread kept in the interview as `asked`, by `<question id>\n<option>`). Docs are copied as JSON, not with
  `structuredClone`: `tx.doc` objects are proxies, which it cannot clone ("#<Object> could not be cloned").
- **Web access** (`src/server/web/`, `extensions/web.ts`, `web/sheets/web-access.js`): pi-web-access's tools, native, with
  the same names and arguments. **`web_search`** searches with the one provider the owner picks in Settings › Web
  access (`config.web.provider`; none: off, with an error saying so). One to five queries run in parallel, and each
  fails on its own. There are 38 providers in `web/providers/`, one `SearchProvider` file each. They are ported from
  pi-web-access 0.42.0 (by three subagents, against `types.ts` and `http.ts`), plus OpenRouter's web plugin (Exa
  engine on gpt-oss-20b, results from its `url_citation` annotations) and DeepSeek's Search API. A provider's key
  has one place: a Pi sign-in for model providers (`{ kind: "pi" }`: openai, google, mistral, xai, kimi-coding, zai,
  deepseek, openrouter, read with `models.getAuth`), otherwise a secret named as pi-web-access's env var
  (`{ kind: "secret" }`, `Secrets.value()`), or none. There is no fallback between providers. A filter an API cannot
  apply throws, with the hint to search without it. A Pi sign-in's provider also gets the chat models it lists
  (`Credentials.models`): xAI's runs on the newest Grok among them (`newestGrok` in `web/xai-responses.ts`, highest
  version, the plain model before its variants; none listed fails naming Settings › Providers), not a fixed id. Left
  out: Gemini Web (cookies), OpenAI through a ChatGPT subscription, and Bright Data (needs a SERP zone setting).
  **`x_search`** (PP-659, `web/x-search.ts`) searches X with xAI's server-side `x_search` tool on the Responses
  endpoint, with the xAI sign-in's key, from any session on any model; it is not a Grok request option. Its arguments
  are xAI's filters (`allowed_x_handles` or `excluded_x_handles`, 20 at most, not both; `from_date`/`to_date` as
  `YYYY-MM-DD`, which it checks, as xAI ignores another form silently; image and video understanding). Grok's answer
  and its citations come back as `web_search`'s do (`xaiResponses`, shared with the xai provider: the links the
  annotations cite, then the tool calls' sources, then `citations`, merged by link with the first real title and
  excerpt any gave). xAI gives few: a text citation's title is its number ("1") and server-side tool outputs are not
  returned, so a link with no title is named from itself (`@handle on X`, `decrypt.co › xai-launches-grok-4-7`) and
  one with no excerpt has none: the text around the citation was Grok's answer again, as the owner saw (PP-659). Fenced as data; xAI's errors as it said them, and a failed or incomplete response too. It is offered
  only while xAI is signed in: `web.ts` asks `host.xSearch.offer()` as it builds its tools, and the app builds the
  module again when the sign-in came or went (`PocketApp.syncXSearch`, at each sign-in and sign-out in Settings ›
  Providers and before each message). It is one of the rarer tools (`deferred-tools.ts`), loaded with tool_search,
  as the prompt was 84,484 of its 85,000 characters and the tool's schema is about 1,100: the first request is the same
  signed in or out (`test/prompt-budget.test.ts`). A call while it is not offered gets Pi Durable's "not available"
  with why (a `beforeRequest` hook of `pocket-web`): the setting signed out, tool_search signed in; deferred-tools'
  own explanation leaves it alone. The tool itself refuses without the key. `http.ts` has `request()` (30 s, key hidden in
  errors), `mcpCall()` (for Exa, Parallel and Baizhi without keys), and the filter helpers. **`fetch_content`**
  (`web/fetch.ts`) runs where the session works (`host.envOf(cwd)`): an HTML page goes through Readability over
  linkedom, then turndown; documents (by content type or extension) through markit (`markit-engine`, our fork with
  the Android build); a GitHub repository is cloned `--depth 1` into `~/.cache/pi-phone/github/`, an issue or PR is
  `gh … view --comments`, and a blob is fetched raw; images come back as images (5 MB at most), and text as it is.
  One call's output is held under 30,000 characters and 1,200 lines, shared by its addresses: the harness cuts a tool's
  output at about 2,000 lines, which once dropped the note from the end. A longer text is saved whole to
  `~/.cache/pi-phone/fetch/<hash>.md` (the env's `$HOME`), and the note goes first. Both tools are allowed in plan
  mode. The release build's `npm ci --os=android --cpu=arm64` installs `markit-engine-android-arm64`, and
  `package-runtime.ts` refuses to package without it.
- **Documents** (`src/server/documents.ts`): markit (`markit-engine`, our fork with the Android build) turns files into
  Markdown. Which files are documents is markit's own answer: `documentKind` asks its converters' `accepts()` (by
  name and type), and pi-phone keeps no list of its own. The converters are PDF, DOCX, PPTX, XLSX, iWork (Pages,
  Numbers, Keynote), EPUB, ipynb, CSV/TSV, RSS/Atom, HTML, ZIP, and audio (tags). Images count only with
  `{ images: true }` (`file_to_markdown`), for their EXIF; attached images go to the model as pictures. Text Pi reads
  as it is (plain text, code, JSON, YAML, XML), which markit would only fence, is not converted. A `.xml` is a feed
  only when its type says so. `.xls` and the OpenDocument formats are not markit's. The engine loads on first use. Four places use it:
  - **Attachments:** when a message is sent, each document gets `<file>.md` beside it in the uploads folder. Both go to
    a machine for a session there, and the message line reads `… → as Markdown: <path>.md (size)`. A file markit
    cannot read is a notice, and goes as it is.
  - **`file_to_markdown`** (`extensions/web.ts`): reads through the session's env, so it works on machines; converts
    on the phone; writes `<file>.md` beside the file through the env; returns the text, bounded as `fetch_content`'s.
    Not allowed in plan mode, as it writes.
  - **`fetch_content`:** document URLs. HTML still goes to Readability first, for the article rather than the whole page.
  - **`wiki_ingest`:** a file source is read where the session works (the phone, or its machine: PP-444), relative to
    its folder, through the session's environment; a document is converted to `<file>.md` beside it. pi-para reads
    files on the phone's disk only, so it gets the text (`sourceType` text), and the raw copy is saved with
    `saveRawSource`, its `original_path` the file's place (`<machine>:<path>` on a machine).
- **Tool-use rules** (prompt sections, each from its module, so off with it): `asking` (`extensions/interview.ts`:
  choices and multi-part questions go through `interview`, a single yes/no stays in chat), `web` (`extensions/web.ts`:
  research with `web_search` and `fetch_content`, local documents with `file_to_markdown`, not curl), and
  `plan_mode` while plan mode is off (`SUGGEST_PLAN` in `plan.ts`: suggest it before large or risky changes; only a
  person turns it on). They were added after Pi asked a multi-part decision in chat and researched with `gh` and `npm`
  though the tools were there: a tool's description alone did not change the habit, as the wiki's rules had shown.
- **A batch's file and shell calls in order** (PP-203, `batch-order.ts`): Pi Durable runs one answer's calls at once,
  or the whole round one at a time when any tool of it is `sequential`; so `bash` in [edit X, bash `cat X`] could run
  before the edit landed (seen on machine folders, each call a round trip over ssh). `edit`, `write` and `bash` are
  wrapped (`inBatchOrder`): before running, each waits for the tool tasks of the `edit`, `write` and `bash` calls before
  it in the round (`LiveDoc.tools`, in the model's order, read at the call's start; `waitForTask`, so a restart keeps
  the order). Other tools stay parallel, with these too. Not `executionMode: sequential`: that would serialize every
  tool of the round. Code mode's nested calls are not round slots; a script awaits them in its own order. Pi's
  browser's tools (`browser_*`) are a second group (PP-469): each waits for the browser calls before it, not for the
  file and shell calls, which do not wait for them either. Before, [browser_upload, browser_click Done] clicked first
  (the upload reads its files before it reaches the browser's queue).
- **A batch's browser calls keep the numbers they were written with** (PP-469, after session #141416: on Azure
  DevOps's production approval Pi sent browser_type([62]) and browser_click([64]) in one message; typing showed the
  environment's link above Approve, the controls were numbered again, and the click went to [64] of the new read, the
  link). Each call is resolved against the read Pi saw when it wrote the call: the newest before its assistant
  message. Which message: the call's tool task's input (Pi Durable's `ToolTaskInput`: `assistant`, the message's
  entry, for a model's call; `parent` for a nested call, followed up to the model's call; `callerOf` in
  `extensions/browser.ts`, through `api.getTask`); a task naming none is an error. `PiBrowser` keeps that read
  (`#written`: the tab in front, its `observed` and elements) when the message's first browser call runs, in the
  browser's queue, so nothing of the message ran before it. A call that takes numbers (click, type, select, hover,
  focus, drag and its target, select_text, upload, scroll, screenshot and its marks, sign-in and code cards'
  fields: `#run`'s `indices`) is checked there before anything is done: each number must name the same control now as
  then (the same tab, the same document by its time origin, `documentOf`, the same node, the same role); else it is
  refused as stale ("[64] was button "Approve" when this call was written; an earlier call in the same message changed
  the page, and [64] is now link "…". Nothing was done"), with the page now. A number it did not have then is refused
  too. Nothing is guessed or mapped to another number. A page that did not change, or changed only in values (three
  checkboxes ticked in one message), keeps working; calls in messages of their own use the newest read as before. A
  script's calls (code mode) keep the message's read but are not checked: a script reads as it runs. browser_ask_user
  and browser_permission keep the read before the person's hand or a reload (`written`). With the batch order above,
  nothing else of the message runs between a sign-in card and its filling.
- **The reminder on edits by script** (PP-100, PP-206; `extensions/prompt.ts`): a bash result gets one line ("this
  command wrote files by script…") when the command writes files by script (`writesByScript`: sed or perl -i, `cat >`,
  tee, a program's writeFileSync or open(…, "w")) and one of the files it names is a project file. Not a project
  file: under /tmp or $TMPDIR (as written, or the server's TMPDIR), a name with `.local.`, or one git ignores in the
  session's folder (`git check-ignore` through `host.run`, here or on the machine; outside a repository nothing is
  ignored). A write that names no file it can read (a variable, a path built in the program) keeps the reminder.
  Relative names are the session folder's; a `cd` in the command is not followed.
- **The date with the messages, not in the prompt** (PP-598 with PP-216; pi-pocket 0.33.0's #518 and 0.26.0's #179):
  the environment section said `Today: <date>` (UTC), so the first request of each day rewrote it, and on a model
  without system messages in mid-conversation (Claude: `resolveTranscript(context, false)` folds them into the head)
  every open session wrote its whole prompt cache again. A `beforeRequest` hook (`extensions/prompt.ts`,
  `message-dates.ts`) now puts a user message `<date>Today: Sunday 2026-12-06, Asia/Saigon</date>` before the first
  user message of the request and before the first one of each later day, each from that message's own timestamp, in
  the app's time zone (as schedules' clock times), with the weekday. It is not stored: the same transcript always gives
  the same request, so a request starts with the one before it, every message source (a person's, a subagent's report,
  a scheduled one, a turn note) gets it alike, and the transcript the app shows is unchanged. No setting puts the date
  back in the prompt: Pi has it either way. Upstream leaves it out (`PI_POCKET_PROMPT_DATE=1` brings it back) and
  reads its runtime facts with `background` `runtime`, which pi-phone's prompt never had. `test/prompt-prefix.test.ts`
  (upstream's idea): across days, each request of a session starts with the one before, byte for byte. Antigravity
  numbers its requests by the messages (its trajectory by the person's messages, its step by the contents), so its
  transport folds each note into the user message after it (`foldDateNotes`): a note of its own made agy's steps 2, 3, 4
  where agy sends 1, 2, 3. The other transports number nothing by the messages (Copilot's `X-Initiator` reads only the
  last one, which is never a note).
- **A session's own system prompt** (PP-560, `system-prompt.ts`; the owner's choices of 2026-11-29): the owner replaces
  Pi's prompt for one session, with no length limit. Menu › System prompt (`web/sheets/system-prompt.js`, linked as
  `?sheet=system-prompt`) and the setting `sessions.systemPrompt` (`base: <text>`, `full: <text>` or none; target the
  session). The owner's alone: the routes (`GET`/`POST /api/c/:id/system-prompt`), the setting (`owner: true`) and its
  card refuse anyone else; a teammate's tab gets the card without its texts (`room.ts`, `withoutTexts`); the setting's
  value and the card's subject say the mode and the length, never the words. Pi's own `setting_change` call shows what
  Pi wrote, as all its calls do.
  - **Modes.** `base` replaces Pi's own part: the request's system text is the override, then the kept sections in
    their order, then the agent's instructions. Kept (`KEPT_SECTIONS`), by why: safety, `safety` (the guidelines' rule
    on guards, `GUARD_RULE`, which a base override would otherwise drop with the guidelines), `secrets`, `web`,
    `mcp_servers`, `browsing`, `phone`, `computer`, `sessions` (fenced data from outside as data, not instructions;
    asking before what pays, sends, books or deletes; passwords), `app-settings`, `plan_mode`, `role-policy` (the
    approval cards); tool guides and the facts tools work on: `codemode`, `tool_search`, `artifacts`, `environment`;
    not Pi's own: `project_context` (AGENTS.md), `skills`. Replaced: `preamble`, `guidelines`, `language`,
    `pocket_docs`, `seeing`, `interactive_answers`, `asking`, `schedules`, `projects`, `docs`, `wiki`, `capture`,
    `design_system`, `images`, `goal`, `getting-started`, `subagents`, and any section not named (a drop-in's, a new
    one's): `test/system-prompt.test.ts` lists every section the code defines and fails on one in neither list. `full`
    replaces the whole text: the request's system text is the override alone, then the agent's instructions. Tool
    schemas are not prompt text and go as before in both modes; the code's own guards (approvals, plan mode's blocks,
    secrets' hiding, the wiki's refusals) do not depend on the prompt.
  - **Where.** A `beforeRequest` hook (`extensions/prompt.ts`) rewrites each request's messages
    (`overrideMessages`): the first system message's content becomes the override and its sections the kept ones;
    later system messages keep only changes to kept sections and their tool changes, and go when nothing is left. Pi
    Durable still renders and stores every section as before, so the transcript, compaction's estimate and clearing
    the override are unchanged; only what is sent differs. Chosen over a `streamSimple`/`onPayload` wrapper (as the
    Claude Code billing's): the hook knows the conversation and works on the transcript's own shape, the same for
    every provider, before pi-ai builds a body. With Claude Code billing on, its patch still adds its identity block
    to the body, after the hook.
  - **Subagents and helpers.** The hook reads the override of the request's session (`rootOf`; a `/better`
    helper's, `betterSessionOf`): a subagent runs on it, with its own "You are the subagent …" line (the agent's
    instructions, kept in both modes), from its next request after a change or a clear; one started while it is set
    too.
  - **Kept in** `SystemPromptDoc` (`pocket.system-prompt`, a conversation document, latest only, copied by a fork):
    durable across restarts, out of the sessions list (`SessionsDoc`), which every tab and commit reads, so a long text
    is not copied with each of them. No limit on the text; the route reads a body as big as an upload (50 MB). An
    empty text is refused: clear it instead.
  - **Instructions for Pi** (the agent's `instructions`, `Commands.setInstructions`): kept in both modes, last, as
    without an override. Both may be on: the override replaces Pi's prompt, the instructions still follow it.
  - **The prompt cache.** The override is fixed text, so the prefix stays the same from request to request and caches
    as Pi's own prompt does; setting, changing or clearing it changes the first system block, and the next request
    writes the cache again (the editor says so). In base mode a changed kept section still goes as Pi Durable's patch.
    With no override nothing changes: the prompt budget (`test/prompt-budget.test.ts`) measures the same.
  - **The editor** starts from the session's prompt as its next request renders it (`PocketApp.promptSections`:
    the agent's sections rendered with what the transcript shows, as Pi Durable does): Base from Pi's own part (the
    sections base replaces), Full from the whole prompt, both without the agent's instructions; a saved override from
    its text. It shows the characters, about how many tokens (four characters a token) and the share of the model's
    window, warns that a change drops the prompt cache, and warns past 30% of the window.
  - **Pi's card** (`setting_change` with the setting's `card`, form `system-prompt`, `web/system-prompt-card.js`):
    the session, the mode and length before and after, the unified diff, and the whole text after; the owner approves
    (`answerApproval` refuses anyone else).
- **Saved system prompts** (PP-661, `saved-prompts.ts`; the owner's choices of 2026-12-18): a library of system
  prompts, each a name, a mode (`base`/`full`) and a text, with versions.
  - **Kept in** the app's database (`app.sqlite`, as the skill library's records): `pocket_saved_prompts` (an id that
    a rename keeps, the person, the name, unique per person in any case, the current version) and
    `pocket_saved_prompt_versions` (each version's mode, text and note). A change of mode or text keeps a new version
    (a restore too, so the history stays in order); a rename keeps none; 50 kept, never the current one. No length
    limit; the routes read a body as big as an upload. Keyed by person, used by the owner alone (session prompts are
    the owner's): `/api/system-prompts` (list without texts, `POST` add), `/:id` (`GET` with the text, `PUT` with
    `expect`, the version it was made from, a 409 when newer, `DELETE`), `/:id/duplicate`, `/:id/versions[/:n]`,
    `/:id/restore`.
  - **Copy, not link.** A session never runs on a saved prompt: choosing one copies its mode and text into the
    session's `SystemPromptDoc` with `from: { id, name, version }`, so a later edit in the library changes no
    session, and the sheet can say "a copy of X, version n", Edited, or that a newer version is saved (Copy it
    again). A text written on the card or in the sheet for the session clears `from`.
  - **Switching.** `SystemPromptDoc.off`: Pi's own prompt is chosen and the copy kept (`activeOverride` is what
    requests send, `copyOf` the copy); `setSystemPrompt(null)` sets it when there is a copy, so choosing the copy
    again brings it back as edited. One copy per session: choosing another saved prompt replaces it, and the sheet
    warns first. Every change counts from the session's next request; the cache is written again as before.
  - **Menu › System prompt** (`web/sheets/system-prompt.js`): Pi's own prompt, each saved prompt, and "Written for
    this session" as choices; the session's copy under the saved prompt it came from while that is still saved, else
    under Written. Each choice keeps its draft while the sheet is open. Save applies; **Save as new prompt** adds it
    to the library and uses it; **Update** saves it over the saved one (`expect`) and uses that version.
  - **Settings › System prompts** (`web/sheets/system-prompts.js`, `?sheet=system-prompts`): the list, add, edit
    (name, mode, text, a note), duplicate, delete on a question of its own, and the versions with Restore.
  - **Pi** (`system-prompt-tools.ts`, in the System prompt module): `system_prompt_save` makes or edits one (text,
    mode, `rename`) after the owner approves a `system-prompt` card without `session`: the saved prompt's name, the
    version it replaces, the note, the diff and the whole text; a prompt changed while the card waited is not
    overwritten. `system_prompt_list` reads. Both are deferred (`deferred-tools.ts`): the prompt budget is unchanged.
    A session is set from the library with `sessions.systemPrompt` `saved:<name>`, whose card shows the text and
    which saved prompt and version it copies.
  - **No default.** A new session starts on Pi's own prompt; subagents and `/better` helpers run on their session's
    (`rootOf`), forks on their source's (the document is copied, `off` and `from` with it).
- **Languages** (PP-81, PP-236): English, Simplified Chinese (`zh-CN`) and Vietnamese (`vi`). The list is in
  `web/i18n.js` (`LANGUAGES`, Auto by the browser's tags), `src/server/i18n.ts` (phone notifications, Auto by Android's
  locale), `PocketApp.LANGUAGES` and `appearance.language`; Pi's prompt says the person's language (`section("language")`).
  Agents write to each other in it (PP-354, from pi-pocket 0.28.0): the subagents and sessions guides say to write a
  subagent's brief and what goes to another session in the language of the person Pi works for and to ask for answers
  in it; the guidelines say to answer a `[via session …]` message in that message's language. No setting: pi-phone
  has no pi-pocket ASD-STE100 rule to replace, nor PiP.
  Each language has `web/i18n/<id>.json` (sentences), `<id>.server.json` (server messages) and Android's
  `res/values-<qualifier>` (zh-rCN, vi). `scripts/i18n-check.ts` reports each catalog and fails on a placeholder that
  differs; `--missing <id>` and `--missing <id>.server` list what one lacks. Vietnamese wording: `web/i18n/vi.glossary.md`.
- **Settings and extensions:** each feature's settings are in Settings (the menu), and follow its module.
  - **Extensions' own rows:** an extension adds its row with `pocket.menu`, which the menu lists with the app's settings
    and drops when the module is off. The wiki's "Wiki" row opens its settings sheet; the Wiki page has no Settings
    button of its own any more.
  - **Web access:** a core sheet, shown only while `pocket-web` is loaded (`webAvailable()` in `commands.js`, from
    `server.extensions`), in the menu and the launcher alike.
  - **Secrets:** required (`REQUIRED` in `reload.ts`), like the system prompt. Bash gets values from the app itself,
    so turning the module off would keep values flowing while dropping their redaction from other tools and the
    ask-first approvals.
  - **Diagrams and documents:** core, with no module to turn off.
  - **The Extensions sheet** lists Secrets, Interview and Web access by title, in `ORDER`.
- **Math** (`web/math.js`, KaTeX 0.19.0 pinned): a marked extension turns `$…$`, `\(…\)` (inline) and `$$…$$`,
  `\[…\]` (display; as a block only at a line's start, inside a sentence it stays inline) into
  `<code data-math="inline|display">` placeholders, with the TeX as text. `data-math` is the one data attribute
  added to the sanitizer's. A single `$` follows pandoc's rule (it opens before a non-space, closes after one, and
  not before a digit), so prices stay text. `Markdown` calls `drawMath` after every render: it loads KaTeX (`/vendor/katex/katex.mjs`
  and its CSS; `katexFile` in `http/assets.ts` serves the module, the stylesheet, and the woff2 fonts) the first time,
  and replaces each placeholder with KaTeX's output (`trust: false`, `throwOnError: false`). A drawn one stays,
  because Preact leaves unchanged HTML alone, so there is no cache to clear. In `ui.js`, sanitizing skips
  `code[data-math]` (no path links, no inline-code part).
- **OfficeCLI** (`src/server/officecli.ts`; owner's decisions of 2026-10-18): Word, Excel, and PowerPoint files.
  - **Binary:** the fork picassio/OfficeCLI's Android release (`android-v1.0.157`: NativeAOT for `linux-bionic-arm64`,
    one 52 MB binary; the CoreCLR folder build crashes on bionic). `scripts/officecli.ts` fetches it in CI, checked
    against its sha256, into `native/android-arm64/officecli/` (gitignored); `package-runtime.ts` refuses without it.
    Bundled in the APK, as the owner chose.
  - **Pi's bash:** `<data>/bin/officecli`, a wrapper written at start-up, on the PATH of phone sessions' bash (beside
    `pi-ssh`). It sets `LD_LIBRARY_PATH=$PREFIX/lib` (Termux's OpenSSL 3: Android's BoringSSL libssl aborts every
    command), `OFFICECLI_SKIP_UPDATE=1`, and `OFFICECLI_NO_AUTO_INSTALL=1` (a bare `officecli` installs itself into
    other agents' config folders). No wrapper tool: it is a CLI made for agents (JSON output, element paths).
  - **Skills:** OfficeCLI's 11 (`third_party/officecli/skills/`, at the fork's commit), with each install section
    replaced by "already installed, never install or update it" (its README). Offered as `SkillSources.builtIn`, after
    every other skill place, so one of the owner's by the same name wins; only where OfficeCLI runs.
  - **Files viewer:** a .docx/.xlsx/.pptx that is binary to the viewer shows in an iframe of
    `/a/office/<conversation>?path=` (`Workspace.officePage`: read as a download is, here or on the machine, then
    `officecli view <file> html` with no resident process), in the artifacts' sandbox CSP. `hello`'s
    `server.officecli` says whether it runs.
  - **Machines:** see Machine tools.
- **Images** (PP-275; owner's request of 2026-10-31: pi-codex-imagegen only, with OpenRouter's Nano Banana or any model
  that supports images, and a setting for the model; `image-gen.ts`, `extensions/images.ts`, `web/sheets/images.js`):
  `image_generate({ prompt, images?: path[] (at most 5, an edit), aspect?: 1:1|16:9|9:16|4:3|3:4, n?: 1..4, model?,
  person? })`. No model runs here. **ChatGPT sign-in:** ported from IgorWarzocha's pi-codex-imagegen (MIT,
  `third_party/pi-codex-imagegen/`): `POST chatgpt.com/backend-api/codex/images/generations` or `/images/edits`
  (`images: [{ image_url: <data URL> }]`), `model: gpt-image-2.5`, `size: auto`, its headers (`ChatGPT-Account-ID` from
  the token, `originator: codex_cli_rs`), answer `{ data: [{ b64_json }] }`. It ignores `size` (a 1024x1024 ask came
  back 1536x1024, 2026-10-31), so the aspect goes in the prompt (`Aspect ratio 16:9.`), which it follows (1672x941,
  1254x1254). The route takes any model id (a made-up one too), ignores `quality: high` and names no model in its
  answer (measured 2026-11-10), so ChatGPT picks the model and the quality: the id `openai-codex/gpt-image-2.5` stays
  for saved settings, and people see it as *ChatGPT Images (ChatGPT picks the model and quality)* with a note in Menu ›
  Images, no version (PP-481, owner's choice (a)). **OpenRouter:** `POST /api/v1/chat/completions` with `modalities` (image and text, or image alone for an
  image-only model), `image_config.aspect_ratio` and `usage.include`; the images are data URLs in `message.images`, the
  cost is `usage.cost`. Its models are those of `GET /api/v1/models` with `image` in `architecture.output_modalities`
  (kept an hour; routers priced -1 left out), priced from `pricing.image_output` per million tokens. Its newer
  `/api/v1/images` API (which also lists `openai/gpt-image-*`) is not used. **The owner's providers:** only a model
  marked *Makes images* (`output: [text, image]` in models.json, as pi-ai's image models say it; Find models reads
  `architecture.output_modalities`), the same chat-completions shape, the aspect in the prompt; `/images/generations` is
  not tried. **The setting** `image.model` (`config.imageModel`, Menu › Images, `setting_change`): a listed model, or
  null for *Automatic*: ChatGPT's when signed in, else OpenRouter's first, else none, which fails naming the setting (a
  documented default, not a fallback). A stored or asked model that is not listed now fails the same way; nothing falls
  back to another provider. **Files:** written through the session's `ExecutionEnv` (the phone, or the machine a
  session runs on): `images/<YYYY-MM-DD-HHMMSS>-<prompt's first words>[-n].png` and `images/latest.png`, always PNG
  (another format converted with Photon). **Pi's context** gets paths, sizes, the model and the cost only; the result's
  `details.images` carry the paths, and the chat draws them from `api/c/<id>/file` (a machine's through its env), so a
  picture costs no tokens; Pi `read`s one to look. **Spend:** OpenRouter's (and a provider's reported) cost is the tool
  result's `usage` (`pi.usage.tools`: the session's spend and its limits); ChatGPT's images are a count by day in
  `SpendDoc.images` (Spend's *Images (ChatGPT sign-in)*). **A real person:** `person` set (the description asks for it on
  a photo of someone or a named likeness) asks the owner on a card first. **Session models that write images:** pi-ai's
  `AssistantMessage` holds text, thinking and tool calls only, and `openai-completions` neither asks for `modalities`
  nor reads `message.images`, so an image a chat model would write never reaches the chat. When the session's model
  writes images (OpenRouter's list says so, or the owner's mark), the `images` prompt section says that, and that Pi
  makes images with `image_generate`, passing its own model if it likes; otherwise the section is empty.
- **Media** (PP-296; the owner's picks of 2026-11-01: ffmpeg everywhere, one engine, the phone, the server edition and
  machines; `media.ts`, `extensions/media.ts`): `media({ action: info | image | frames | clip, path, ... })`. The engine:
  on the phone `native/android-arm64/ffmpeg/` (`scripts/build-ffmpeg-android.sh`: NDK r27c, API 26, FFmpeg 9.0.2 with
  x264 and libwebp, GPL, about 10 MB each, only the demuxers, decoders, encoders and filters the tool uses; its own
  libraries linked in, Android's libc/libm/libz the phone's, as a fully static bionic executable's TLS segment is
  refused on Android 10+; built in CI and cached by the script's hash; Termux's ffmpeg would add 80 packages, about 395
  MB); in the server edition `native/linux-<arch>/ffmpeg/` (`scripts/server-tools.ts`: BtbN's pinned static build, the
  one machines install, linked into /usr/local/bin); on a machine its ffmpeg tool's wrappers in `~/.pi/mobile/tools/bin`
  (run through bash, so Windows' Git Bash runs them), else `command -v ffmpeg`, else an error naming Menu › Machines ›
  Install tools. Each operation is ffmpeg's arguments built in `media.ts` (`imageArgs`, `frameAtArgs`, `framesArgs`,
  `sheetArgs`, `clipArgs`), run through the session's `ExecutionEnv`; ffprobe's JSON read in short (`readProbe`:
  image, video or audio, size, length, width and height, fps, codecs, turn). Frames are never wider than the video; a
  clip is H.264 CRF 26 veryfast, AAC 128k or muted, at most `height` (720) lines, +faststart. Output in `media/`,
  `<YYYYMMDD-HHMMSS>-<file's name>[-n|-sheet|-clip].<ext>`; Pi gets paths, sizes and dimensions. The phone's PATH has
  the ffmpeg folder (`#toolPath`). GPL notice: `third_party/ffmpeg-android/README.md`.
- **Making videos** (PP-298; `video-gen.ts`, `extensions/media.ts`, `web/sheets/videos.js`, `web/transcript.js`):
  `video_generate({ prompt, duration?, aspect?, resolution?, audio?, first_frame?, last_frame?, references?, model? })`
  through OpenRouter's async videos API: `POST /api/v1/videos` (`frame_images` with `frame_type`, `input_references`,
  images as data URLs), `GET /api/v1/videos/<id>` every 8 s until `completed` (its `usage.cost`, the tool's `usage`)
  or failed (20 minutes at most), then `GET .../content?index=0` with the key. Length, shape and resolution are checked
  against the model's `supported_*` before anything is paid. The models: `GET /api/v1/videos/models`, kept an hour,
  priced from `pricing_skus` (seconds' keys, dollars or `cents_*`; the lowest silent and with sound; by tokens, none).
  `video.model` (`config.videoModel`, Menu › Videos): a listed model, or null for the default. Saved as
  `videos/<YYYYMMDD-HHMMSS>-<prompt's first words>.mp4` through the session's env, probed by the media engine; the chat
  plays it from `api/c/<id>/video?path=` (mp4, webm, mov; `Range` answered with 206, here by a read stream, on a machine
  by its env's `openBinaryReader`). OpenRouter's account settings may allow only some providers: Kling 3.0 is served by
  AtlasCloud alone (2026-11-01), and the error OpenRouter gives (which providers are allowed, and where to change it) is
  passed on. Pictures given to it (and to `image_generate`'s edits) go upright (PP-304): a JPEG whose Exif orientation
  turns it (`jpegOrientation`, a phone's portrait photo stored landscape) is turned by the media engine
  (`uprightPicture`: ffmpeg applies the orientation as it reads; at most 2048 on its long side) into
  `media/<stamp>-<name>-upright.jpg`, and that is sent; models take the pixels as they are.
- **Transcribing** (PP-305; `audio.ts`, `extensions/media.ts`): `audio_transcribe({ path, format?: text|srt|vtt|json,
  language?, prompt?, model? })` on the openai-codex sign-in, which `/v1/audio/transcriptions` refuses (401): a realtime
  transcription socket (`/realtime?intent=transcription`, Bearer + `chatgpt-account-id`) per ten-minute part, the part
  turned by the media engine into a 24 kHz mono pcm16 WAV (`pcmPartArgs`, `wavData`), sent at once with 2 s of silence
  after it, server VAD (0.5, 500 ms silence, 300 ms padding) cutting utterances: `speech_started/stopped` give
  `audio_start_ms/audio_end_ms` by item, `conversation.item.input_audio_transcription.completed` the text and tokens;
  after the audio Pi commits what is left, and a part is done when that commit came back (`committed` with an item VAD
  did not start, or `input_audio_buffer_commit_empty`: OpenAI read it all, in order) and every utterance has ended and
  has its text. Sending is not reading: a 10-minute part takes a while to go out, so no timer guesses the end. Times are offset by the
  part; cues of at most 7 s and 84 characters (`cuesOf`, split by words, time shared by length) make SRT and VTT. Model:
  `TRANSCRIBE_MODELS` (gpt-4o-transcribe default); language and prompt default to Settings › Voice's (`voice.language`
  unless auto, `voiceWords()`). Saved as `transcripts/<stamp>-<name>.<txt|srt|vtt|json>`; Pi gets the path and the
  start.
- **Reading aloud** (PP-306; `audio.ts`, `extensions/media.ts`): `audio_speak({ text, voice?, style?, format?: m4a|wav,
  model? })` on the Codex sign-in, which `/v1/audio/speech` refuses (429): a realtime socket (`/realtime?model=`,
  `SPEAK_MODELS`, gpt-realtime-mini default) per part of at most 600 characters cut after sentences (`speakParts`),
  session output audio only, pcm 24 kHz, `VOICES` (marin default), instructions to read word for word (and the style);
  the text goes between `<<<`/`>>>` markers, since a bare text that reads like a request was answered instead of read
  (seen live). Each part's `response.output_audio_transcript` is compared with its text by letters and digits
  (`saidAsWritten`); a part read wrong is read again once, then the tool refuses and saves nothing. The parts' pcm is
  joined into a WAV (`wavOf`) and made an AAC m4a by the media engine (`m4aArgs`: the phone's slim ffmpeg encodes only
  AAC and PCM, so no mp3 or ogg; `-f mp4` since it has no ipod muxer for .m4a), or kept as WAV; saved as
  `audio/<stamp>-<text's first words>.<m4a|wav>`.
- **Media on the xAI sign-in** (PP-666; `xai-media.ts`, wired into `image-gen.ts`, `video-gen.ts`, `audio.ts`): the
  OAuth token pi-ai's xAI sign-in keeps (the Grok CLI's device code, scopes `grok-cli:access api:access`), as a bearer to
  `https://api.x.ai/v1`, where chat on it goes. Tried live 2026-12-20 on a Plus plan with $0 credit: every call below
  answered 200 and drew on The X Subscription's weekly pool (`creditUsagePercent` 9% → 14% after two images, a 5 s
  video and a line of speech), not on API credit; `/v1/models` answers 403 to this token, so nothing is listed from it.
  **Images** `xai/grok-imagine-image-2.0`: `POST /images/generations` (`model`, `prompt`, `n` for all at once,
  `aspect_ratio`, `response_format: b64_json`), or `/images/edits` with `image: { url }` (one data URL) or
  `images: [{ url }]` (up to five); an image comes as `b64_json` or a temporary `url` (imgen.x.ai; an edit answered
  so), downloaded. **Video** `xai/grok-imagine-video-1.5`: `POST /videos/generations` (`model`, `prompt`, `duration`
  1-15, `aspect_ratio`, `resolution` 480p/720p/1080p, `generate_audio`, `image`, `last_frame`, `reference_images`, each
  `{ url }`) → `request_id`, `GET /videos/{id}` every 5 s until `done` (`video.url` on vidgen.x.ai, downloaded) or
  `failed` (`error.code` and `message`), 15 minutes at most (a 5 s 480p one took 1-3 minutes). **Speech** model `xai`
  (`audio.speakModel`): `POST /tts` (`text`, `voice_id` of `XAI_VOICES`, eve default, `language` from Settings › Voice,
  or `auto`; `output_format: { codec: pcm, sample_rate: 24000 }` so the samples join the WAV/m4a pipeline); raw bytes or
  the JSON envelope (`audio`, `content_type`) both read; mp3 (xAI's default, as a request without `output_format` got)
  is decoded by the media engine. It gives no transcript, so parts (15,000 characters) are not checked, and no style.
  A voice is its model's: `audio.voice` holds OpenAI's and xAI's (`ALL_VOICES`); auto is each model's default, and a
  set voice of the other family fails naming the setting. **Never auto:** `image.model`'s, `video.model`'s and
  `audio.speakModel`'s automatic choices are unchanged; xAI's models are used only when named (setting or call); with
  no other image provider, auto's error says to name xAI's. **Errors:** xAI's status and body word for word (2000
  characters), with the method and path; nothing is retried (401, 402, 403, 429 included) except one 403 whose `code`
  is `unauthenticated:bad-credentials` ("The OAuth2 access token could not be validated", seen live once before the same
  call passed), asked again once with a refreshed token (`getAuth` with `minOAuthValidityMs` just past the stored
  token's remaining life, which forces pi-ai's refresh under its lock). **Usage and price:** around each call the plan's
  usage is read again past its minute's cache (`UsageLimits.get(xai, true)`, which publishes to every tab, so the header
  chip and the models tool see it too) and the answer says `xAI weekly usage: 9% before, 14% after (…)`, an error
  too; `usage.cost_in_usd_ticks` (1e10 a dollar) is shown as xAI's price, in dollars, in the answer and `details.price`,
  and not counted as money in Spend, since the plan pays it.
- **Media on the owner's Muse account** (PP-667; `src/server/muse/`, wired into `image-gen.ts`, `video-gen.ts`,
  `audio.ts` and the tools; the settings `muse.*`, `muse.enabled` off by default: off, no Chrome, no model, no relay
  call). Media only, never a chat provider. **Its Chrome:** `MachineEngine` on `muse.machine`, headless (Muse signs in
  and works headless, measured), stealth on, `dir` `webauthDir("muse")`, and `muse.proxy` as `--proxy-server` (the new
  `LaunchOptions.proxy`, `checkProxy`: a scheme, a host of letters, digits, dots and dashes, a port; a Chrome running
  with another proxy, kept in `$P/proxy`, starts again; your Chrome takes none). Its work tab is `WebAuthProfiles`'
  (`CdpTab`, now with `insertText`, `press`, a real mouse `click` and `hearBlobs`), none of it in `TabOwners`.
  **A request** (`site.ts`, the page's scripts and their readers in `page.ts`, read live 2026-12-20): `muse.ai/thread/new`
  (a new side chat), the request in words (`museMessage`: "Create an image: … Aspect ratio 16:9. Send me the image
  file only.", a video's length, aspect and sound, speech's text and voice), files first in the composer's file box
  (a `DataTransfer` of `File`s and a change event: an image to edit, a first frame), `Input.insertText`, Enter. Then
  the thread's `[data-message-item]`s after the request's own are read every 2 s: Muse works while its Stop button shows
  or a message is `aria-busy`; done with an attachment `[data-testid=hatch-chat-attachment-presentation-<image|video|
  audio>]`, or `said` when it stays quiet without one for 45 s (4 minutes for a video: Muse may answer first and send
  it when made), which fails with Muse's words verbatim (a refusal, its rolling 24-hour video limit). 5 minutes in all
  (12 for a video). **The file:** Muse's files reach the page over its own encrypted socket (`hatch.metaaivm.com`),
  never as a URL; the page makes them `blob:` URLs when the viewer opens ("Open generated image …", "Open animated
  video ….mp4") or Play is pressed. So the tab hears `Network.responseReceived` for `blob:` while it opens the
  attachment, takes the biggest of its kind (the preview is a 498×280 webp), `fetch`es it in its own world and reads it
  out in 2 MB base64 parts; the viewer's biggest `<img>`/`<video>` if no response was heard. Measured: a 2048×1152
  webp of ~1 MB in 27 s, a 5.0 s 1280×720 h264+aac mp4 of 5.6 MB in 59 s, an mp3 (24 kHz) in 24 s. **One at a time:**
  `Muse`'s lane per account; a stop while waiting leaves it. **Sign-in** (`muse.signIn`): with `muse.email` and the
  secret `muse.otpSecret` (an https address answering `{ otp, receivedAt }`), the email in the page's box, then the
  code (`otp.ts`: only six digits received after the ask, less 30 s, polled every 3 s for 2 minutes) typed in the code
  box: never logged or shown. A profile that tried before shows "Log into Muse" with the account: its Log in needs a
  real click (a script's does nothing, measured). Without the inbox, Muse's page opens in a session's Browser panel
  (`SignIns`, place `webauth:muse`) and `muse.signInDone` checks. **The relay** (`relay.ts`, `muse.relay`
  `project/zone/instance`, `muse.relayMachine`, `muse.relayGcloud`, `muse.relayIdleMinutes` 15): one for the app's
  life; before a request, when the proxy does not answer (curl through it from Muse's machine to muse.ai), `gcloud
  compute instances describe|start` there, then the proxy waited for (4 minutes at most); `idleMinutes` after the last
  use, `stop`; when it was started and last used is kept in `muse-relay.json`, so a restart still stops it. Names and
  gcloud's command are checked before they go into a shell line. **Models:** `muse/muse-image`, `muse/muse-video` (4-30
  s, 720p, aspects of the tool, first frame only), audio_speak `muse` (`style` is the voice; `voice` refused; Muse's mp3
  made the m4a or wav asked for); listed only while on, never auto, "on your Muse account (no charge in money)".
- **Menu › Audio and the chat** (PP-307; `web/sheets/audio.js`, `web/audio-results.js`): three `Choice` dropdowns (the
  owner's call) for `audio.transcribeModel`, `audio.speakModel`, `audio.voice` (`config.audioChoice`, null for the
  default; `GET /api/audio`, `PUT /api/audio/<transcribe-model|speak-model|voice>` with `{ value }`, and the settings
  of the same ids). The voice's Sample: `GET /api/audio/sample?voice=` reads a sentence in the person's language with
  the reading model set now, once, kept as `<dataDir>/audio-samples/<model>-<voice>-<language>.m4a`. OpenRouter's audio
  models are left for later (owner, 2026-11-01). In the chat, audio_speak's file plays from the video route (now also
  m4a, wav, mp3) in a player whose waveform the page decodes from the file (48 peaks, tap to seek);
  audio_transcribe's result carries its first four lines with their start (`details.transcript.lines`), shown with
  how many more, Copy (the file through `actions.view`) and Open file. The lines say what they did: the text read and
  its voice and length, the file heard and its lines and format; video_ask's says its question.
- **Watching videos** (PP-297; `video-gen.ts`, `extensions/media.ts`, `web/sheets/videos.js`): `video_ask({ question,
  path | url, model? })` through OpenRouter on the owner's key: `POST /api/v1/chat/completions` with a `video_url` part,
  a base64 data URL (mp4, mov, webm) or a YouTube address (Gemini on AI Studio takes those alone), `usage.include`; the
  answer and `usage.cost` (the tool result's `usage`, so Spend counts it). A file larger than 20 MB, taller than 720
  lines, or in another container is first a 720p mp4 in `media/` (`clipArgs`, the media engine where the session
  works); still over 45 MB, Pi is told to cut the part to ask about. The models: `GET /api/v1/models` with `video` in
  `input_modalities` and a price (no `:free`, `:batch`, `~` routers), kept an hour. `video.askModel`
  (`config.videoAskModel`, Menu › Videos, `setting_change`): a listed model, or null for google/gemini-3.5-flash-lite;
  one not listed fails naming the setting.
- **Screenshots** (`src/server/screenshots.ts`, `extensions/screenshot.ts`, `android/.../Renderer.java`; owner's decision of
  2026-10-18): Pi sees what it made. `screenshot({ artifact | path | url, widths = [390, 1280, 1920], fullPage, settle })`
  (1920, a large screen's, since PP-420: the owner found 1280 not enough). Its pictures go as they are, not scaled:
  1920 px wide and at most 2000 tall a part, under the 2000 px a side models take, so its text is as sharp as the
  1280 one's. Measured on the phone (Settings › Appearance open, 800 px tall): 37 KB at 390, 83 KB at 1280, 92 KB at
  1920; a model that scales a picture to 1568 px a side (Claude) reads a 1920 × 2000 part as about 3,100 tokens, a
  1280 × 2000 one as about 2,100. The 4000 px cap stays: the renderer's display is width × 4000 (31 MB a frame at 1920).
  A whole-page picture lays the view out as tall as the page, so `position: fixed` follows it: with a modal dialog open
  (the layout check's `modal`), the dialog sat mid-page (y 1650–2340 of 4000 on visa-dashboard's case page, PP-501).
  Then both renderers (`tab-render.ts` `modalOpen`, `Renderer.java` `modalOpen`) lay the page out at the view's height
  again, measure it there and picture that, and the answer says so (`modalNote`, by the shot's height being the view's:
  an app from before it pictures the whole page and says nothing). The view rather than the whole page because the
  person cannot scroll the page behind a modal, and a step that opened it is not run twice (it may have sent a form).
  asks the app's service, which long-polls `GET /api/phone/renders` (beside `/api/phone/events`), to draw the page in an
  off-screen WebView of the app (on a private virtual display of its own at density 1, laid out at the page's size, at most
  4000 px tall; the picture is the frame the GPU composed, since `view.draw` into a canvas misplaced composited layers,
  PP-10). Before the frame, the page runs `layoutCheck()` (`layout-check.ts`): what spills out of its box or its parent and
  a page wider than the screen, with sizes, printed under each picture, signed in with the app's cookies and the owner
  token on its own pages; it posts JPEGs to `POST /api/phone/renders/<id>` and Pi gets them as images. Artifacts render
  at `/a/<conversation>/<id>/latest`, HTML and SVG files at `/a/file/<conversation>?path=` (artifact sandbox), Office files
  at `/a/office/`. Without the service polling (tests, a server not on the phone) a render fails at once, saying so.
  Every render loads fresh (PP-539): the WebView with `LOAD_NO_CACHE`, a Chrome tab with `Network.setCacheDisabled`
  (`tab-render.ts`), so a page rebuilt between two renders of its address is drawn new, not from its cached index.html.
  The page itself (PP-542; ZeroHop's Settings › Project crashed with Error 500 and was called clean): the layout check's
  `page` finding leads the report, "This page is an error page: HTTP 500", "shows an error: …" or "looks empty: 3 words,
  5 elements in view", and the report then says its layout counts for nothing. The main document's status comes from
  the renderer as `window.__piHttpStatus` (a Chrome tab's `Network.responseReceived` for the main frame's Document; the
  WebView's `onReceivedHttpError` for the main frame, while the page is still that address, its fragment left out),
  else from the page's Navigation Timing (`responseStatus`, Chrome 109 and later; Pi's browser's live tabs too). An
  error screen is a dev server's overlay (Vite's `vite-error-overlay`, Next's `nextjs-portal` with its dialog,
  webpack's), a `[data-error-boundary]`, a `role=alert` holding half the page's words, or a short error phrase (80
  characters at most; English, Vietnamese, Chinese) as a heading or the largest type with at most 120 words of prose
  (a stack trace's `pre` and `code` are none), or as half the prose. Empty: under 10 words and 10 elements in view, no
  picture, canvas, video, frame or background image over half of it. Open shadow roots count; a document with no body
  (an SVG) is left out.
  Still loading (PP-543; the same page at 3 s on the phone showed six pulsing skeleton rows under a header and a bottom
  nav of 13 words, and was called clean): "This page is still loading: a skeleton covers 100 % of its main content
  (main…)". The main content is the largest `main` or `[role=main]` in view, else the body, without the app's chrome
  (header, nav, footer, their roles, what is fixed). Each row of the view in it is marked by what shows there: real
  content (words, controls, pictures of 24 px and more, drawings of 48 px and more) or a loading state (a skeleton's
  bones: wordless filled boxes under a skeleton, shimmer, `animate-pulse` or placeholder class, or `[data-skeleton]`,
  or running an endless animation; a spinner: an endless turning animation, a spinner or loader class, a
  `role=progressbar` without a value; a "Loading…" line in English, Vietnamese, Chinese or Japanese; an
  `[aria-busy=true]` box with no real content in it). A row with any real content is real; loading rows at 60 % of the
  marked ones or more, or a loading marker and nothing real (an empty `aria-busy` box), make the finding. Rows, not
  areas: a skeleton card beside real cards shares their rows and counts for nothing, and one skeleton card among a
  page's content covers a small share. An error screen comes before it, and it before "looks empty" (a lone spinner
  and "Loading…" is still loading).
  In the app's own words (PP-554; ZeroHop's #/tickets/KHONG-CO on the phone, a small mono "Error 404" over the heading
  "No ticket KHONG-CO" and "The link may be broken, or the page was moved or deleted.", was called clean): when no stock
  phrase leads, in a main content of 80 words or less, among its first four blocks and before any other heading, a
  status label of 40 characters at most ("Error 404", "404", "HTTP 500", "Lỗi 404", "404 error") that is a heading
  itself or stands over a heading or larger type: "shows an error: Error 404 · No ticket KHONG-CO". Else, among its
  first six blocks, under a heading, a line of 200 characters at most that says the thing is not there ("may be
  broken", "moved or deleted", "doesn't exist", "could not be found", "không tồn tại", "不存在", "已被删除"), when
  the main has no field to type in (a search that found nothing is a screen). A dashboard's "404" under its card's
  title, a status table and a search with no results are none.
  huashu-design's facts (PP-545; owner's choice of 2026-11-21 after research PP-540: all four groups; alchaincyf's
  `scripts/design_lint.py`, MIT, `c4cc219`, rules rewritten in the page script, its fixtures adapted): template
  decoration (`decoration`: a label of three parts or more joined by " · ", up to 80 characters; a trailing → on two
  links or buttons or more; 01/02/03 on three short labels or more outside `ol`, `time`, tables, timers and code; small
  monospace labels, 14 px or less, four times or more outside code and tables; one accent word in an h1 or h2: up to
  three words and 40 % of its text in another colour, style or face), a UI face as display type (`ui-display`: the
  page's largest words, 48 px or more, in Inter, Roboto, Arial, Helvetica, Segoe UI or the system's), and in a file
  page (`PAGE_SHIM` sets `window.__piFilePage`) pictures by a relative address (`relative-image`) and what it logs as
  errors (`logged`: console.error, and a script or stylesheet that failed to load, kept in
  `window.__piConsoleErrors`). All advisory but the errors. The report's `look`: the ground (body's, else the root's)
  by its oklch class, the display face (the largest words) and the body's, and the look families as facts, not faults:
  warm paper with a serif display or a clay accent (#D97757 within 0.07 in oklab), a near-black ground with one vivid
  colour, hairline newspaper (8 boxes over 200 px with a 1 px side, outside tables, and 90 % square corners), a card
  kit (one radius and shadow four times or more, a phone frame left out). Its `skeleton`: 32 × 20 cells over the first
  screen (844 px at a phone's width, 16:9 on a desktop, whatever the view), each box, picture and control marking the
  cells its edges cross and words the cells they cover, centred and scaled. The `screenshot` tool keeps each
  conversation's skeletons (`LookMemory`: 24 pages, 50 conversations) and names a page whose skeleton correlates 0.8
  or more with another page's at the same width: huashu's slop page and its reskin measure 0.96 at 390 and 1280, three
  real drafts 0.12 to 0.32, unrelated sites up to 0.56. Measured on the devbox: react.dev, MDN, GitHub, HN, Vercel,
  Stripe, Apple and noma.dk give none of the new findings; linear.app gives the decoration it uses (trailing arrows,
  small monospace labels) and Inter at 64 px; the check costs 0 to 26 % more (linear.app at 390: 214 to 269 ms;
  react.dev at 1280: 347 to 383 ms).
  Allowed in plan mode. A `seeing` prompt section asks Pi to look before calling an artifact done; Effective HTML's and
  OfficeCLI's pi-phone notes point to it.
  - **On a machine, app shells, file pages** (PP-440; reported from a session on devbox-01, 2026-11-07, proved there
    live in session #370894 first). *Localhost:* the phone renders, so `http://127.0.0.1:5191` in a session on a machine
    was the phone's (connection refused). Decided: keep rendering on the phone and open the port to it, rather than
    render with the machine's Chrome (another renderer and layout, a machine tool required, artifacts and the app's
    pages unreachable from there) or rewrite to the machine's LAN address (a dev server bound to loopback, Vite's
    default, is not on it: proved live, it timed out). `screenshot` and `redline` turn a url on localhost, 127.x, [::1]
    or 0.0.0.0 of a session on a machine into `http://127.0.0.1:<port here>` through `Forwards` (`host.machinePort`):
    a forward the owner opened in Ports is used and stays; one opened for the shot closes after its last render. The
    app's own port stays the app's. The answer names the machine and the port; the machine preamble says it. A page
    whose own links name `localhost:<its port>` reaches the phone's there, which the answer's port explains.
    *Files:* a path there is read through the session's environment as before (`workspace.downloadFile`); the 6.5 MB
    single-file app was blank because the sandbox (an origin of its own) makes `localStorage` throw, and it read it
    outside a try: the same on the phone. A file page now starts with `PAGE_SHIM` (`file-pages.ts`): storage in memory,
    empty at each load, and the page's uncaught errors kept for the layout check, which says them ("The page threw:
    …"). Artifacts keep the plain sandbox. *Full page of an app shell:* the height was the document's
    (`getContentHeight()`, `scrollHeight`), one screen when the page scrolls in its main area. Each request carries
    `PAGE_HEIGHT`, run by both renderers: a document that scrolls keeps its height; one that does not gets the view's
    height plus what its scroll box (half the view or more) hides, so a box sized by the view shows everything. The
    layout check names a box that still hides content (`scroller`: a fixed height, or the 4000 px cap). Tests:
    `chrome-renderer.test.ts` (shells, sandboxed storage and errors), `remote-session.test.ts` (localhost through a
    forward over the test sshd), `screenshot.test.ts`.
  - **A first screen sized by the view** (PP-552; found 2026-11-21 in PP-544's run, on the phone: a `min-height:
    100svh` first screen and a 174 px section gave a 1018 px picture of the first screen alone, and an 18vh margin cut
    a menu's last row). Laid out as tall as the picture, the view's lengths grew with it. Decided: keep laying out
    tall (the phone's renderer draws only what is laid out, and entrances and lazy pictures need the page in view) and
    keep the view a document was measured in: `PAGE_HEIGHT`'s `FREEZE_VIEW`, for a document that scrolls itself only
    (an app shell still grows, PP-440), turns vh, svh, lvh, dvh, vb, vmin and vmax in its readable style sheets,
    shadow roots, adopted sheets and style attributes into pixels at the view's height, holds media queries on height,
    aspect ratio and orientation to what they matched, and keeps an html as tall as the view by a percentage. Stopping
    the window's resize events was tried and dropped: Chrome runs a window's earlier bubble listeners before a later
    capture one (a --vh script sized the screen again). What still grows is said: the layout check's `grown` ("The
    page grew when laid out as tall as its picture … the picture shows 1018 of its 1192 px"). Real sites (vercel.com,
    linear.app, framer.com, tailwindcss.com, astro.build, supabase.com at 390 and 1280) give the same heights as before.
    Tests: `chrome-renderer.test.ts` (svh, dvh in calc, html and body at 100 %, a media query on height and
    orientation, a style attribute, an 18vh margin, at 390, 1280 and 1920; the --vh script; a shell).
  - **A body that scrolls by itself** (PP-147; found 2026-10-25 as a picture one screen high, the rest of the page
    missing; reproduced 2026-12-06 on the phone with html at 100 % and `overflow: hidden`, body at 100 % and `overflow:
    auto`: a 390×2979 picture, the body's 844 px on top and white below, the layout check silent). The body's
    scrollHeight was taken as the document's, so the page counted as one that scrolls itself and `FREEZE_VIEW` held the
    html, and the body in it, at one screen. Now `ROOT_HEIGHT` (`layout-check.ts`) leaves the body out of the document's
    height when it scrolls by itself (html's overflow not visible, so the body's does not go to the view; standards
    mode), and the body is one of the boxes `PAGE_HEIGHT` and the layout check's `scroller` look at: it grows with the
    view like a main area, and one of a fixed height is said ("The page scrolls inside body …"). The phone's renderer
    no longer reads `getContentHeight()` since PP-440. Tests: `chrome-renderer.test.ts` (`/body-shell` at 390 and
    1280, `/body-fixed`).
  - **Entrances at the picture** (PP-521; measured 2026-11-20 in session #317051 on auton-ui's Rail and ZeroHop's
    site: a render showed a whileInView stagger at 0.7 and 0 opacity after 2 s, and an observer-gated rail empty after
    6 s, while Playwright's Chrome showed every card within 900 ms; the layout check said nothing, as opacity 0 was
    no finding). Not reproduced on 2026-11-21: the phone's renderer in front ran rAF at 120 a second and its observer
    fired, and a machine's headless Chrome's render tab was visible, at 60 a second; so what stops the clock is not
    known, and the fix does not depend on it. Each request's `check` starts with `FINISH_ANIMATIONS` (`renderRequest`):
    the page's finite animations still running after the wait (CSS animations and transitions, Web Animations, a
    stagger's delays) are finished before the page measures itself, and the picture, drawn after the script, shows
    where they end; endless, paused and scroll-driven ones stay. In the check, so every renderer does it, the app on
    the phone as it is too, and never on a live tab (`browser_layout_check` runs `layoutCheck` alone): finishing
    changes the page. The report counts them (`finished`), and words at opacity 0 of their own, in flow and in view,
    40 x 24 px or more with 12 letters or more, outside a layer, are a finding (`hidden`): an entrance an observer or
    a script never started leaves its content out of the picture. Test: `layout-check.test.ts` with the tab's clock
    stopped (`Animation.setPlaybackRate` 0) on `test/fixtures/layout/entrance.html`; auton-ui's `work.html?enter=1`
    with the clock stopped: the rail's cards 0 before, 1 after.
  - **The layout check's design rules** (PP-395, from the rules a script can measure, PP-394: the unslop, design-artifact
    and html skills and the owner's UI rules; wiki `resources/pi-phone-measurable-ui-rules`). A spill is `scrollWidth` past `clientWidth`, which counts absolute
    pseudo-elements too: where an empty `::before`/`::after` that draws nothing widens a touch area (content "", no
    background, border, shadow or outline: auton-ui's `.hit-area`, `.hit-area-inline`), the width is the children's
    boxes and the words' lines instead, and a child whose pseudo-element draws reaches its own `scrollWidth` (PP-534,
    reported by #317051 against Build #515: 10 false spills on auton-ui's `_check/inline.html` at 390). Besides spills, it finds:
    text cut by the nearest box that hides its overflow (a text node's Range past that box: more than 2 px sideways, or
    half its font size at the bottom; an ellipsis or line clamp said; a scroller is no cut; once per box, its size
    against the extent of all its words, as a title of several runs of words is one cut); an element over another's
    text or control (`elementFromPoint` at three points of each text's first line and each control's centre, in view
    only; not a cover when it is transparent with no words of its own, a hit area laid over a title; a dialog, menu or
    layer over 40 % of the view; or a fixed, sticky or absolute bar that content scrolls under); tap targets under
    40 px at widths up to 480 (the page's own width: a phone page wider than its screen stretches `innerWidth` to its
    content, so without a width given the check goes by the root's `clientWidth`, which stays the screen's, PP-414;
    controls inside controls, labelled check boxes and disabled controls left out; PP-519: a target in a sentence is
    WCAG 2.5.8's inline exception, a control laid out inline (inline, inline-flex, inline-block) whose line holds words
    that are not its own nor another control's (text nodes of its nearest block whose Range rects meet its box's
    height): a link inline as words gets no tap-target, grid or cover check, as before for an `a`; a chip drawn as a
    box there gets no tap-target finding, but one under 24 px tall with no hit area laid past its box is its own kind
    (`inline-target`). auton-ui's `hit-area-inline` is 20 px, kept inside its 24 px line on purpose, so a hit area of
    its own passes, not 24 px; a chip alone in a cell, one in a flex row (blockified) and chips with only spaces
    between them are not in a sentence; PP-400: a control's hit area counts, its box with an absolutely placed ::before or ::after past
    its edges and a field's label, so a small control that keeps its look with a hit layer passes; PP-436: a layer placed
    in a positioned ancestor counts when it lies over the control, so a stretched link, whose ::before or ::after is
    absolute with all four insets 0 over its card, takes the card's box; read from the computed style, never a class
    name, and words of that card under its layer are not covered, while a control under it still is; PP-554: a point
    past the edge of a box that clips the element, or within 1 px of it, shows none of it and is not covered, as
    ZeroHop's Domains field half scrolled out of its main with the tab bar laid after the main; and a bar pinned to the
    view, fixed or sticky, covers only what cannot scroll clear of it, its scroller's room left below for a bar in the
    lower half of the view, above for one in the upper half, so the page's end under a bar with no room left still is);
    padding, gaps, corner radii and control heights off the 4 px grid or not whole pixels (0, 1 and 2 px pass as
    hairlines and nudges, pill corners pass, svg icons need whole pixels only; PP-520: in a zoomed canvas, as React
    Flow's viewport draws its nodes with `transform: matrix(0.7, …)`, control heights and icons are divided by the
    scale they are drawn at, their own transform's and their ancestors' multiplied (the computed matrix and `scale`),
    and a finding that remains says "at zoom 0.7"; PP-539: an element turned by its own or an ancestor's rotation or
    skew, auton-ui's spinner mid-turn (16 px drawn 18.2 to 19.2), is measured at its laid-out size (its used width and
    height, an SVG's too), which no transform changes; a tap target is measured as drawn, as a finger gets it, its hit
    layer's insets at the zoom of the box it is placed in, so a pin that keeps its size with 1 / zoom passes; what is
    drawn on a canvas, a scaled ancestor or `.react-flow` or `[data-canvas]`, is no card inside a card outside it, while
    a card inside a node still is: FlowCanvas's 42 px nodes and 11.2 px icons were 60 and 16 at zoom 1); text under WCAG AA contrast (4.5, 3
    for large text) against its ancestors' background colours composited, with its own and its ancestors' opacity
    (PP-414: over a linear or radial gradient, its colour is worked out from the computed style where the words sit,
    at three points of the first line and the middle of the last, the lowest ratio kept and the finding naming the
    element that paints it, "(gradient on section.hero)"; a glow faded to nothing under the words is no finding; a
    background picture, a repeating or conic gradient, a colour hint, a calc() stop, background-size or a fixed
    background: not measured, never guessed; disabled controls exempt); text under 12 px; emoji,
    pictographs and symbol glyphs as icons (✓, ✗, ★, geometric shapes; ©, ®, ™ pass); gradient text; uppercase or
    capitalised labels and tracked capitals; negative tracking under 16 px; paragraphs over 90 characters a line. Only
    what shows counts: hidden, transparent and wholly clipped elements are left out, and since PP-436 visually hidden
    content (a chart's screen-reader table: the element or an ancestor a box of 1 x 1 px or less that hides its
    overflow, a clip of no area, a clip-path inset that meets itself, or opacity 0; its own box keeps its natural size,
    so the ancestors tell), for every kind. Visibility goes by the element's computed value, which inherits, so a child
    set visible inside a hidden parent still counts, as it shows. A box of `display: contents` has none (0 x 0): an
    element in one is held to the nearest ancestor with a box, and its overflow hides nothing (PP-501). An open modal
    dialog that shows (the last in the page's order) is measured alone, as the person cannot reach the page behind it; overlaps are
    measured inside it (a layer within it is still one), and the words say "measured inside the open dialog …; the
    page behind it is left out" (`modal` in the report). A modal is a `<dialog>` opened with `showModal()` (`:modal`),
    a dialog marked `aria-modal="true"`, or a `role=dialog`/`alertdialog` whose page around it is shut, any of three
    ways: every other child of body is `aria-hidden="true"` or `inert`, or has no words and no control (React Aria,
    Headless UI); the page cannot take a pointer while the dialog can (body, or every other child of body,
    `pointer-events: none`: Radix's DismissableLayer); or points just outside the dialog's four edges land on one
    element outside it with no words and no control (the dimmed overlay). None of these marks its dialog `aria-modal`.
    Radix's `aria-hidden` alone is not enough: it leaves a child of body that holds an `aria-live` region unhidden,
    as visa-dashboard's `#root` (live on Build #492). A dialog open with the page around it reachable
    (`data-state=open` alone) is no modal. Findings are grouped (the same
    kind of element with the same numbers once, with a count), at most 20 groups a kind kept and 3 shown with a count
    of the rest, so a whole app screen stays a screenful; a summary line names more than 6 font sizes or text
    colours, more than 2 families, or icons in more than 2 sizes or stroke widths. The check is a script the server
    sends with each render request, so a server update changes it without a new APK. Pi's browser runs the same
    script in the page in front: `browser_screenshot` without `index` answers with it (measured just before the
    picture; a page it cannot run on still gets its picture and the reason), and `browser_layout_check` (deferred)
    gives it without a picture. Element names quote the page, so Pi's browser fences them as page data. Later rules
    (equal rows, alignment, nested radii, glows, motion, copy) are listed on the wiki page.
  - **Tells adapted from Impeccable** (PP-415; the owner's choice of 2026-11-06 after research PP-411, wiki
    `resources/impeccable-design-skill-research`: port rules by hand, not its 3.1 MB WebAssembly bundle or its skill).
    Nine of Impeccable's 62 detector rules, reimplemented in the same page script with its thresholds
    (`third_party/impeccable/README.md` lists them; Apache-2.0, Paul Bakaus, commit `c8891a9`, credited in the
    script's header): broken images (loaded, nothing to draw); skipped heading levels (outside a footer); cards inside
    cards (a card: a border on three sides or a shadow, with corners or a background; innermost only, in flow, with
    10 characters of words, at least 50 x 40; not a control or list item drawn as a card, a field's box, a band along
    the outer card's edges, inside a menu, listbox, tab list, radio group or toolbar; the outer card not a dialog or a
    panel 80 % of the view tall); side-tab stripes (border-left or -right of 2 px on a rounded box, 3 px on a square
    one, coloured with chroma, the other sides at most 1 px or half as wide; or an inset shadow 2 to 12 px drawn as a
    stripe); glows (a coloured shadow, blur 6 px or more since PP-430 and blur x alpha at least 3, lit area at most twice the
    element's, with no offset or on a dark background); pulsing dots (16 px or smaller, round, animated for ever,
    since PP-425 only when its keyframes change opacity or scale: `getAnimations()` keyframes, so a spinner, which turns, is none);
    justified text in a column of 45 characters or fewer without hyphens; tight leading (under 1.3 on body text over
    50 characters and two lines, below 24 px, not headings, bold titles or code); the same words (4 to 48 characters)
    in three or more distinct spots of one card. ui-verify holds broken images, skipped headings and nested cards to
    zero; the others are fixed in what Pi made unless the design asks for them (a live state's pulse).
    `test/layout-polish-ui.test.ts` holds pi-phone's main screens to none but the pulse (which, since PP-363, steps
    with the app's clock and loops no more, so the check finds none).
  - **auton-ui's rules** (PP-430; the owner asked through session #317051 on 2026-11-07). The owner's Auton UI library
    proved them on 17 fixtures (its `doctor-responsive.mjs` CHECK items 7 and 8, `doctor-selftest.mjs`), from
    jakubkrehel/skills' better-ui and better-typography (MIT, `third_party/jakubkrehel-skills/`) and unslop's signs;
    the fixtures are ported as they are into `test/layout-check.test.ts` (19 since PP-432: 10 found, 9 passed). Concentric radii
    (`concentric`): a painted child in a painted surface with an even gap (the same on three sides or more within 1 px,
    1 to 12 px) must have, in each corner it sits in, outer radius = inner + gap + border within 2 px, radii as drawn
    (scaled down as CSS does when they do not fit, so a pill in a pill passes); children under 20 px, square inner
    corners, fixed children (absolute ones are checked since PP-432), corners of 4 px or less on both (PP-432: no curve
    to see) and scaled boxes are left out, and so is a corner inset as far as the outer radius or further (gap +
    border ≥ outer radius: the inner corner lies outside the outer curve, nothing to follow; PP-537, auton-ui's
    ChoiceCards, radius 8 at 12 px in radius 12). Corner bleed (`corner-bleed`, PP-432, auton-ui's definition): a painted
    child of 20 x 20 px or more, less than 1 px from both edges of a rounded corner of its parent (after the parent's
    border), the parent's overflow visible, and parent radius minus parent border minus child radius over 2 px, radii
    as drawn: its corner pokes out of the curve, like a progress fill in a rounded bar. pi-phone adds one limit: the
    child must paint at that corner (its background, its shadow, or a border on a side that meets there), so a footer
    whose only paint is a top divider passes (the board's task cards). The report suggests the fix: `overflow: hidden`
    on the parent, or the fill in an absolute `inset: 0` overflow-hidden layer with `border-radius: inherit`. Tabular figures (`tabular`): numeric-looking text of two
    digits or more in td, th, cell, gridcell, timer, progressbar, meter, output, `aria-live` or status without
    `tabular-nums` (a monospace first family passes); a reply's markdown tables set it on every cell (PP-431). Gradient surfaces (`gradient`): a gradient of two colours or more
    on 1600 px² or more, showing (opacity above 0.05); one colour drawn as a gradient is a fill, `data-allow-gradient`
    opts out. Side stripes, extended: an inset shadow `0 Ypx 0` along the top or bottom too, and a `::before`/`::after`
    bar (absolute, 4 px or thinner along half the box or more, coloured, on a rounded or painted box); tabs and
    separators pass. Gradient text needs a gradient (not any background image); a shimmer (an endless animation of the
    background's position, auton-ui's "Thinking…") and words under `[aria-busy=true]`, `[role=status]` or
    `[data-allow-gradient]` are a running state, not a finding (PP-536, ZeroHop's report). Controls, for tap targets,
    control heights, covers and the redlines (`control`, `controlOf`): a tabindex makes one only with no role or a widget
    role, and with no role only up to 200 px tall, so a focusable tabpanel, region or scrolling box is none, and the
    controls inside it are measured on their own (PP-536). Static CSS tells (`css-tell`), only
    those a computed style or the document shows: `transition: all` with a duration; line height 1.05 or less on text
    of two lines or more (headings too; not code, and not twice with tight leading); a text field under 16 px on a
    phone; a scroller in a dialog without `overscroll-behavior: contain`; a viewport `maximum-scale` of 1 or less or
    `user-scalable=no`; `font-feature-settings: "tnum"` where it is set without `tabular-nums`. Skipped, as a computed
    style cannot show them: line height set in px (every line height computes to px), `100vw`/`100vh` (computed to
    px), `outline: none` without a `:focus-visible` replacement (needs the stylesheet and a focus state), `active:scale`
    and bounce easing (a pointer state, motion). The main screens stay at none of these (`layout-polish-ui.test.ts`);
    ui-verify treats them as it treats Impeccable's tells (fixed in what Pi made unless the design asks).
  - **Pixel compare** (`image_compare`, `image-compare.ts`, PP-396): for pixel-perfect work, a picture against a
    reference (a mockup or design file, or a screenshot kept once it was right: `screenshot`'s save,
    `browser_screenshot`'s path). A tool of its own, not a `compare` option on the screenshot tools: one place for any
    two picture files (also phone and computer screenshots and generated images), and `screenshot` gives several
    pictures per call (widths, parts of a tall page), which a single reference would not match. pixelmatch 8.0.0 (ISC,
    pure JavaScript, 37 KB; its pngjs is for its command line only) counts the pixels whose colour moved past
    `threshold` (0.1 by default) and leaves out anti-aliased edge pixels unless `antialiasing` counts them; Photon,
    already in for markup, reads PNG and JPEG and writes the diff (no pngjs or jpeg-js in our code). Changed pixels are
    grouped into areas (8 px cells joined within 16 px, then overlapping boxes merged), the 12 largest named top to
    bottom in the reference's pixels, the rest counted. The diff picture (`<picture>-diff.png`, or `out`, a PNG only)
    is the picture faded to gray, changes red, anti-aliasing left out yellow, areas framed in blue with numbers; Pi sees
    it as a JPEG unless nothing changed. Pictures of different sizes are not compared: the answer names both sizes,
    and `resize: true` scales the picture to the reference's (Lanczos; it says when that stretches it). Up to 30
    million pixels each. Deferred (`tool_search`); the `seeing` section names it. Not in plan mode (it writes a file);
    `pathsOf` checks both pictures and the diff's place, the default one beside the picture too.
  - **Redlines** (`redline`, `browser_redline`, `redline.ts`, PP-398): a page measured from its DOM and the numbers drawn
    on its picture, as a designer's redlines. The measure is a page script like the layout check, sharing its helpers
    (`PAGE_HELPERS`: names, styles, opacity, clipping regions, colours, backgrounds); `Screenshots.render` takes it as
    `check` (the request's script, so no APK change) and the shot keeps its raw answer, and Pi's browser runs it in the
    same step as its picture (`screenshot`'s `script`, so the card's typing stays hidden). Auto mode takes the main
    blocks: surfaces (a background that differs from what is under it, a visible border, a shadow or a background
    picture; the biggest 24, none over 90 % of the page) and controls (the first 24, none inside another), of the top
    layer only when a sheet or dialog is open (a modal, as the layout check finds it with the same page script,
    `PAGE_HELPERS`' `modals()`: `:modal`, `aria-modal`, or a dialog whose page around it is shut, as Radix's is; the
    topmost the one whose middle shows at its middle; the page under its backdrop is left out, and the answer names the layer); a selector takes up
    to 40 elements it finds, wherever they are. Each block answers its box, padding, border, corner radii (a pill when one is at
    least half its short side), the gap to its next placed sibling below or beside it (not across words, as inline code
    in a sentence; `auto` when a `flex: 1` filler, `justify-content` or an auto margin spreads it, so it is drawn and
    said but never checked or listed as spacing), and the type of its first words; the page answers its type styles by
    use. `planRedline` makes the shapes in CSS pixels (padding strips green, gaps magenta, radius tags blue with a
    quarter-arc sign, control sizes orange and tap targets under 40 px on a phone red, type tags purple above their
    line) and the legend; without a width (`browser_redline`) the page's width is the root's `clientWidth`, as in the
    layout check (PP-424: a phone page wider than its screen stretches `innerWidth`, 616 in a 412 px view); `markup.ts`'s `drawRedlines` draws them on each part of the picture (a tall page's parts at
    their offset) and adds the legend as a band under the last. Tags never cover each other: what is off a spec is
    placed first, each tries five places around its own, and one with no room stays out (counted in the answer). A
    spec is a plain list (`padding`, `gap`, `spacing` for both, `radius`, `font`, `weight`, `line`, `target`) or a
    tokens.css (`--space-*`, `--radius-*` but pills, `--text-*`, `--leading-*` in px, `--weight-*`; px, rem at 16 px,
    `var()` followed); an unknown name or a file with none of these fails, saying what it takes. Against a spec the
    picture numbers only what is off it, in red with the spec's nearest non-zero value ("gap 23, spec 24"); the answer
    lists the misses (one per element and value, alike elements counted), 20 at most. A picture file has no DOM: the
    tool says so and names `image_compare`. Both tools are deferred; `pathsOf` checks the page file, a tokens.css spec
    and `save`. `redline` is not in plan mode (it may write); `browser_redline` is, as all of Pi's browser.
  - **Steps before the shot** (`src/server/render-steps.ts`, PP-423): `screenshot` and `redline` take `steps`
    (`{click}`, `{type, text}`, `{press}`, `{wait: ms | selector}`, 12 at most, waits 15 s in all), checked by
    `checkSteps` (the schema is one open object a step: four object shapes cost every request about 400 characters of
    the prompt budget). `stepsScript` runs them in the page: pointer and mouse down and up then `click()`, a field's
    value set through its prototype's setter with an input event (as React and Preact hear typing), keydown and keyup
    at the focused element (the page's handlers, not the browser's default actions), a wait polling for a visible
    match; a click or type waits up to 5 s for its element, as the wait for a selector does (`FIND_MS`; 2 s before
    PP-501, short for a page that draws only once its data came, as visa-dashboard's case page; Playwright's actions wait
    so too). A step that finds nothing in a web page rendered without Pi's browser's sign-in adds `STEP_SIGN_IN_NOTE`:
    the render had no sign-in, and how to get one. It answers at once and keeps its place in `window.__piSteps`;
    both renderers (`Renderer.java`, `chrome-renderer.ts`) run it per width after the page is laid out at its picture's
    height and read `STEPS_STATE` every 100 ms for 20 s (`STEPS_MS`), then measure and picture; a failure is the
    render's error ("a step failed: step 2 (click \"#x\"): nothing matches \"#x\""). Each shot answers `steps` with
    their count: an app from before them answers none, and the server refuses its pictures (they would show the page
    closed) saying to update the app. The request waits 90 s plus 20 s a width when it has steps.
  - **Behind a sign-in** (PP-500; reported from #214022, which could not shoot visa-dashboard's signed-in screens: the
    renderer had the app's sign-in only). A `url` whose origin one of the session's tabs in Pi's browser showed (a tab
    taken in, navigating, or read: `PiBrowserOptions.saw`) is a site signed in to there. The origins are kept by
    `<place>#<session>` in `browser-sites.json` (`BrowserSites`, PP-504), through the idle sweep or browser_close
    closing the tabs and a server restart, as the sign-ins stay in the place's profile (live on Build #492: after an app
    update the session's browser came back with one blank tab, and its screenshots rendered without the sign-in); a
    session archived or deleted forgets them. Such a url renders with that browser's sign-in (`App.signedInRender`), for work the owner asked for (Pi's browser is the owner's): on the phone,
    `Renderer.java` makes its WebView in Pi's browser's profile (`profile: "pi-browser"` in the request, set before
    anything else on the view, no owner token) and each shot answers `profile`; an app that does not is refused, saying
    to update it (`parseShot`, as for steps). In a Chrome (a machine's, the server edition's) it renders in a tab of its
    own there (`tab-render.ts`, the server renderer's code, now shared: CDP viewport per width, the same check, steps,
    height and parts), owned by no session while it lives (`renderTabs`, owner `RENDERING` = 0 in `TabOwners`), so no
    session takes it for its own or a page's window, and closed after; the session's tabs and the one in front stay. A
    machine's Chrome reaches its own localhost, so no port is opened. Not rendered out of sight, with an error saying
    what to use (`browser_screenshot`, `browser_layout_check`): a machine's browser in window mode (a new tab would come
    to the front of someone's window) and a browser Pi attached to. The answer says "rendered with the sign-in of Pi's
    browser on <where>". A web page rendered without it that shows a password field (the layout check's and the
    redlines' `password`, `PASSWORD_SHOWN`) gets `SIGN_IN_NOTE`: why, `browser_open` and sign in, or a secret step. No
    prompt text changed: the answers explain.
    *Secret steps:* `{type: css, secret: NAME}` (`checkSteps`), its value looked up by the tool (`host.secrets`, marked
    used; `browserSecretNames` puts screenshot and redline under the secrets' rules: folders, ask-first cards, not for
    teammates). Only the page's script holds the value (`stepsScript` drops the name there); answers and errors say
    `type [secret NAME] into "#pass"`. Into a password field only, as its picture shows dots: any other field fails
    the step. *Steps across pages:* a step may send a form; its script goes with the page. `__piSteps.resume` counts
    the steps done; a renderer that reads no state (a new page) waits for it to be complete and starts the script again
    there (`window.__piStepsFrom`), up to `MAX_PAGES` (5), then measures the height again. A click or a key first waits
    until the renderer has read that it counts as done (`seen`, set by each read of `STEPS_STATE`): the fixture's
    sign-in, read 100 ms before its click, clicked again on the next page ("nothing matches #go"). A renderer from
    before it never sets `seen`; after 1 s the steps stop waiting. Tests: `screenshot-signed-in.test.ts`.
    *Idle tabs (PP-501):* on Build #490, #214022 worked half an hour without its browser (building, deploying); the
    sweep (`BROWSER_IDLE_MS`) closed its tabs, so the next screenshots of the site went to the phone without the sign-in
    ("The phone could not render …: nothing matches" for a button the signed-in page shows) and `browser_eval` ran in the
    new blank tab its next action opened (`location.pathname` "blank"). The render never touched the session's tab: the
    test reads its address in the page before and after a screenshot with steps, and Chrome's page list.
  - **ui-verify** (`src/skills/ui-verify/SKILL.md`, PP-405): pi-phone's own skill, in every session like
    getting-started (`builtInSkills()`'s `src/skills/`, not behind Design & video, as the screenshot tools it uses are
    always there). It puts the checks above in one order: `screenshot` at 390, 1280 and 1920 px (the layout check's numbers
    before the picture; Pi's browser: `browser_layout_check`), `redline` with a spec (a design system's tokens.css,
    the mockup's numbers, else the owner's 4 px rules), `image_compare` against a reference (threshold 0.15 for JPEG
    screenshots), fix and rerun until the must-fix kinds are zero (cut text unless intended, overlaps, contrast under
    AA with muted hints at least 3:1, text under 12 px, emoji or symbol icons, tap targets under 40 px on a phone), and
    a report with before/after counts and the redline or diff picture. The design skills' final checks point to it: a
    sentence in the pi-phone notes of Effective HTML's `html`, `html-prototype` and `design-artifact` and of unslop
    (its `NOTE` in `scripts/sync-unslop.ts`, so a sync keeps it; each vendoring README says so), and design-system's
    step 5, ours. AGENTS.md asks the same counts of every UI change. Two references from huashu-design (PP-547;
    `third_party/huashu-design/`), named by one line of its body, its description unchanged: `look-pass.md`, for a
    designed page once the numbers are clean (screenshots kept with `save`, cut into screens with `media` and read at
    real size; eight questions; only the worst three fixed per round; one round per draft, 3 to 5 for the final; still
    rebuilding in round 5 means the direction is wrong, so stop and ask; first and last shown), and `critique.md`, for
    "is it good?" (concept first, capping the total at 6.0 when it scores 5 or less; five execution dimensions weighted
    by medium; ten common problems; a report template). html-prototype's pi-phone note names
    `references/app-paradigms.md` there (eight paradigms of the 2025 and 2026 App Store Awards finalists, each with "on
    the web", and the presentation board for several screens).
  - **Hooks** (`src/server/hooks.ts`, PP-418/PP-419; the owner's ask of 2026-11-06: checks the agent cannot skip, each
    on or off): the prompt and the skill only ask; a hook is the app doing it. `HOOKS` is the registry (id, title, what
    it does, when it runs, default, owner-only); `config.hooks` keeps only what differs from the defaults
    (`hookOn`, `setHookOn`); `setting_change hooks.<id>` (area `hooks`) and **Menu › Hooks** (`web/sheets/hooks.js`,
    `GET /api/hooks`, `PUT /api/hooks/<id>`, `/?sheet=hooks` for screenshots) change them through `setHook`, the
    owner's; extensions read them with `host.hookOn(id)`. The sheet also lists the automatic behaviours that keep
    settings of their own (the wiki's capture after idle, auto-compact) with their value, read only: their settings stay
    where they were. First hooks: `artifactCheck` (PP-421) and `uiReminder` (PP-422).
  - **Check artifacts on publish** (`artifactCheck`, PP-421, `extensions/artifacts.ts` `checkArtifact`): after the
    version is committed, an `html`, `svg` or `openui` artifact (not Markdown) is rendered from
    `/a/<session>/<id>/<version>` at `DEFAULT_WIDTHS` (`screenshots.ts`), one render request per width, all at once,
    each waited for 40 s; the result appends `describeLayout` per width, the screenshot tool's words, without the
    pictures (Pi takes them with `screenshot`). A width that failed or timed out says why; every width failing alike
    (no phone renders) is said once; the publish never fails for it. Off: the result is the publish alone. The phone's
    renderer takes requests one at a time, so the three widths still render one after another (about 6 s on Chrome).
    A request's time runs only while it is first in line (`Screenshots`, PP-429): each width gets its own 40 s, not 40 s
    behind the widths before it and other sessions' screenshots; when the first one's time runs out and no renderer took
    it, the ones behind it fail with it. A local Chrome (`ChromeEngine`) has started once it answers `/json/version`,
    within its 45 s start, not when it writes its port: on a busy runner its first answer came 7.6 s after the port, past
    a request's 5 s.
  - **Remind to check UI before finishing** (`uiReminder`, PP-422, `ui-reminder.ts`; the hook in
    `extensions/screenshot.ts`): the generation's `onYield` (as goals') reads the turn back from the transcript (to the
    newest message that is not the app's own follow-up: this reminder, a goal's check) and lists the UI files written or
    edited after the turn's last look (`screenshot`, `redline`, `browser_screenshot`, `browser_redline`,
    `browser_layout_check`, `image_compare`; codemode scripts' calls too, failed calls not; artifact publishes count as
    edits while `artifactCheck` is off). Any: `continue` with `[via hook ui-reminder] …` naming them, which the
    transcript shows as sent by the hook. Once a turn because the turn's transcript then holds the reminder, so a restart
    that runs the hook again sends none twice (a memo in the generation task did not hold across its continues: the first
    try, with one, looped). Subagents have the same hook (they drop only the subagent tools). Throwaway files do not
    count (PP-446; probe pages in `~/tmp` and checked-elsewhere fixtures cost a turn of explaining each): an edit whose
    path, resolved by the session's place (`env.absolutePath`: `~`, relative), is under the place's temp folders
    (`host.tempFolders`: on the phone `/tmp`, `~/tmp`, `$TMPDIR`, `os.tmpdir()`; on a machine `/tmp` and `~/tmp` there)
    or under a folder named `fixtures`, `__fixtures__` or `test-fixtures` at any depth (`isThrowaway`). Paths resolve
    only when the turn has unchecked UI edits; one that does not resolve (a machine gone) still counts, as a hook that
    threw would lose the turn's answer. Tests give the app `tempFolders` (their folders are all under the system's temp
    folder).
  - **The prompt cache's lifetime** (PP-475, story PP-472; measured in PP-474, wiki resources/anthropic-prompt-cache-1h;
    `cache-retention.ts`). The owner's decision (2026-11-10): a setting, off by default, for every session
    (`config.cacheRetention`, absent: short) and for one (`SessionMeta.cacheRetention`, which comes first); no automatic
    turn-on for orchestrators. `short` is pi-ai's default (Anthropic's 5 minutes); `long` makes pi-ai mark the cache
    breakpoints `ttl: "1h"` (Anthropic; OpenAI's Responses API: a 24-hour retention), where a write costs 2× the input
    price against 1.25× (pi-ai's `calculateCost` prices `usage.cacheWrite1h` so, and Pi Durable's `UsageDoc` sums it,
    so Spend's totals need nothing more). It pays when a session waits 5 to 60 minutes between turns; switching a
    session with a context rewrites its whole prefix once at the 1-hour price (an entry cannot be upgraded, PP-474).
    **How it reaches pi-ai:** Pi Durable's stream options (`HarnessSettings.stream`) are harness-wide, read with no
    conversation, so the app wraps `models.streamSimple` (`installCacheRetention`, outermost, so once a request and not
    at every try of the limit gate): a request with Pi Durable's provider session id and no `cacheRetention` of its own
    waits for `#conversationOfSession` (the busy conversation whose `ProviderDoc` has that id, as the limit gate finds
    it) and goes with `cacheRetentionOf(id)` (the root session's own, else the setting for all: subagents follow their
    session). A request that sets its own keeps it: Pi Durable's summarizer and the side model send `"none"`. A team
    account's request relays `cacheRetention` to the gateway (`RELAYED`), which sends it on. A lookup that throws fails
    the request with the reason. Menu › Compact context, "How long the prompt cache lasts" (owner's: it changes what Pi
    spends): this session (inherit, 5 minutes, 1 hour) and every session; Pi's `sessions.cacheRetention` and
    `sessions.sessionCacheRetention`. `test/cache-retention.test.ts` holds it with the faux provider (the options each
    request carries) and pi-ai's Anthropic payload (no ttl by default, `ttl: "1h"` when long).
  - **The cache keeper** (PP-209, from pi-pocket 0.26.0's #180 by @Haichiu; `cache-keeper.ts`). The owner's decision
    (2026-12-06, reopening the task the triage closed): the 1-hour cache and self-compaction answer a long *idle* wait;
    the keeper answers a long *tool call* inside a run on the 5-minute cache, and costs no 2× write. After a request
    that ended in a tool call, it sends that request again with `maxTokens: 1`, no retries and `disableContinuation`
    (pi-ai's `getCacheWarmingRequestOptions`, so an Anthropic thread is left alone) at 90% of the lifetime, while
    `0.9 × missCost − warmCost ≥ $0.05` (pi-ai's `evaluateCacheWarming` and `CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS`;
    0.9 is upstream's `TOOL_HAZARD`), at most `MAX_WARMS` (6) and `MAX_AGE_MS` (30 minutes) a tool call. Never: a
    finished answer (idle), the run's end (`runEnded`, from the `pi.live` listener), the 1-hour cache (its first refresh
    falls past the cap), a payload whose hash (provider output caps left out, observed under every shaper by
    `installPayloadObserver`, installed first) differs from the real request's, a payer past a spend limit, and `held`:
    the session compacts (Pi Durable's, or `SelfCompact.keeperHold`: a self-compaction compacting or with its summary
    ready, PP-472, whose old prefix is never read again) or a call waits for an approval. A held or capped entry is
    dropped, not paused: once its cache lapses a later warm would only write it again. `compactBeforeExpiry` runs only
    after a run ends, the keeper only inside one, so they never overlap. **Order:** `install` sits just inside
    `installCacheRetention`, so it sees each request's retention, and its warms go through the image guard, the limit
    gate (`noWait`: a warm never queues), timing and the billing patch. **Spend:** `Spend.recordWarm` commits the warm's
    usage into the conversation's `UsageDoc` under `provider/model` (the account it went to; a `~team-` account's part
    in `team`/`teamCounted` too) and its cost to the payer captured when the tool call's warms started, with
    `SpendDoc.counted`, in one commit; the commit listener sees `SpendDoc` in it and owes nothing more (`alreadyPaid`),
    so a restart neither loses nor doubles it and a run someone else starts meanwhile does not pay for it.
    `SpendDoc.cacheWarms` keeps the count, cost and saving (`WarmSettlement`: the miss avoided less the warms when the
    run's next request came while warm, else minus their cost: conservative), shown in Spend. On by default as
    upstream (`config.cacheKeeper`, absent: on; upstream's env switch became the setting `sessions.cacheKeeper`, Menu ›
    Compact context). **Subscriptions** (the owner's decision of 2026-12-06): warmed by default, and
    `sessions.cacheKeeperSubscriptions` (`config.cacheKeeperSubscriptions`, absent: on; the switch below the keeper's,
    disabled while it is off) leaves them out: `accountRefused(model.provider)`, asked at each warm, refuses a team account
    whose sign-in on the team server is OAuth (`TeamAccountsClient.subscription`, from its list's `oauth`, which
    `refresh` now compares too) and any other that `UsageLimits.limited` calls a subscription (an OAuth sign-in of
    Claude, Codex, Copilot, Antigravity or xAI: the plan windows' own test); API-key accounts stay warmed. **A warm leaves out
    the real request's `onPayload`** with its signal and telemetry: Pi Durable's runs the `beforeProviderRequest` hooks in
    the request task's invocation, which has ended while the tool runs, so a warm that called it failed with "Task N
    invocation has ended" before it was sent: no warm ever went out in the app until this (live check of build #559, fixed
    on `fix/pp-209-live`); the payload check still catches a hook that changed the request. **Each decision not to warm
    is one log line** (`Cache keeper: no warm for session N on provider/model: why.`): at the tool call (not replayable,
    no cache lifetime, a cache longer than the cap, no prompt tokens, payload not seen) and at the warm (`#refused`'s
    reasons, a payload that differs, a warm not sent or failed, with the provider's error); a real request that comes
    first, the run's end and shutdown say nothing. Tests: `test/cache-keeper.test.ts` (fake clock and streams),
    `test/cache-keeper-spend.test.ts` (the app: spend by payer and account across a restart, the setting, a ready
    self-compaction, a spend limit), `test/cache-keeper-live.test.ts` (the app with Pi Durable, pi-ai's Anthropic transport
    at a fake API, claude-opus-5-5 signed in by OAuth, the billing patch and a real bash call; its cache stands in as 15
    seconds, and as the real 5 minutes with `KEEPER_LIVE_LONG=1`).
  - **Room for a summary, and a run that failed says so** (PP-566, from pi-pocket #307; `compaction.ts`). Pi Durable
    writes a summary in at most 0.8 × `reserveTokens` (13,107 tokens with its default 16,384), thinking included; a long
    session's summary, which folds in the one before, outgrew it, stopped at `length`, and from then every compaction
    and run failed. Where Pi's settings set no `compaction.reserveTokens`, the harness's settings give every model Pi
    knows an override of its own (`summaryReserve`: room for its whole output, at most 32,768 and a quarter of its
    window, never under 16,384), with Pi's own per-model values (`getCompactionSettings(model)`); a model's own reserve
    in Pi's settings stays. A 200k window now compacts near 167k instead of 184k; auto-compact at a percentage and
    self-compaction are unchanged. A run that failed with no failed answer of its own (its compaction failed) keeps a
    "Run failed: why" line at the end of the open transcript until a run starts (`transcript.js`, from the session
    list's `failure`); the list's row and the phone's `failed` event already said it. `test/compaction-reserve.test.ts`,
    `test/run-failure-ui.test.ts`. Pi Durable reads these settings about 22 times a tool round (each `resolveSettings`
    spreads them), so `compactionReader` gives one result back while Pi's settings and the model list stay the same,
    and the app keeps the model list 5 seconds, read again when the providers or their models change
    (`#knownModels`, `knownModelsChanged`; PP-596, pi-pocket c09e0d31): with 1,669 models a tool round took about
    half the CPU after.
  - **A summary reads the end of long tool results** (PP-650, from pi-pocket 0.33.1 #524; `compaction-tail.ts`). Pi
    Durable's summarizer kept the first 2,000 characters of each tool result, so a build log or test run lost its end,
    where the failure is. The app gives `Harness.open` a telemetry context that marks only a compaction's `summarize`
    phase; its `models.completeSimple` call is found by that span, the range read again at the checkpoint's `tail`, and
    the request's `<conversation>` block rebuilt from it: the same as Pi Durable's, but a long result keeps its start and
    end (2,400 characters; an error 3,000, two thirds for the end). The block must equal Pi Durable's serialization of
    those messages first; a request that differs fails with an error naming `compaction-tail.ts`, not sent half changed.
    `test/compaction-tail.test.ts`.
  - **A refused turn leaves the context** (PP-658, `refusals.ts`). pi-ai maps a filter's stop (Anthropic `refusal`,
    `sensitive`; OpenAI `content_filter`; Gemini's safety reasons; Bedrock's guardrail) to `stopReason: "error"` and keeps
    only `rawStopReason`. Pi Durable leaves the error out of the next request, but not the turn that led to it, and
    Anthropic's guidance is to reset that turn or be refused again. `markRefusals` (a `streamSimple` wrapper) adds a
    `pocket.refusal` diagnostic to such a message, known by `rawStopReason`, with Claude's `stop_details` type and
    category read off the event stream through `options.fetch`. The generation's `afterResponse` hook, before Pi Durable
    stores the refusal, appends one `pocket.refusal-reset` entry whose context edits replace the turn since the newest
    good assistant message: its first user message becomes one line, its other user messages are omitted, each tool
    result keeps its call id with a line as its text. Context edits rather than a `beforeRequest` hook: the hook sees no
    refused message (Pi Durable already dropped it) and compaction's summary does not run it; edits reach every reader
    of the context (generation, compaction and its tail, the cache keeper's copy of the newest request, forks). The
    entries keep their own content, so the chat shows them; the error card says the turn was left out
    (`refusal.leftOut`). `test/refusal-reset.test.ts`.
  - **Self-compaction** (PP-473, story PP-472; the owner's ask of 2026-11-09: an orchestrator session that waits long
    should not pay for a cold cache when its agents report back; `self-compact.ts`, `extensions/self-compact.ts`, module
    "Compact while waiting"). Anthropic's prompt cache lasts 5 minutes: a wake-up after it writes the whole context
    again at the cache-write price (Opus: 150k tokens about $0.95, against about $0.08 read warm). Three parts, each
    switchable for every session in Menu › Compact context (`config.selfCompact`: `tool` on, `remindAt` 40,
    `beforeExpiry` off; Pi's `sessions.compactSelf`, `sessions.compactRemindAt`, `sessions.compactBeforeExpiry`):
    - **`compact_self`** (`focus?`; deferred: the base prompt is at 84,926 of the 84,940 budget, and the tool would add
      462; native tool additions keep the cached prefix, so loading it costs no cache) sets `SelfCompactDoc.queued`.
      Refused in a subagent: its final answer is its report to its parent, which the summary turn would replace (a
      subagent compacts after its report instead, PP-513 below). The
      generation's `onYield` (first decision wins; kept in the generation's memo so a restart applies it again) answers
      a queued one with a continuation, `[via compact-self] …` (`summaryRequest`): Pi Durable's format (Goal,
      Constraints & Preferences with the owner's rules, Progress, Key Decisions, Waiting on, Next Steps, Critical
      Context), the focus, and the pending work read from the app. **Why a continuation and not Pi Durable's
      summarizer:** `CompactionTask` serializes the summarized messages into a new user message and sends it with
      `cacheRetention: "none"`, so it pays the full input price for the whole context (PP-474 measured it: $0.83 at
      150k on Opus 5.5, more than the $0.80 cold wake-up); the continuation goes through the generation's own request
      path (the same system messages, tools, messages in order, `beforeRequest` hooks, session id and pi-ai's cache
      breakpoints), with the request as the last user turn, so it reads the warm prefix at $0.20/M and writes only the
      answer before it and the request. `test/self-compact.test.ts` holds it with the faux provider's prefix cache: the
      summary request reads at least 97% of its prompt from the cache. The next
      `onYield` (its turn's newest user message is the request) keeps the answer as `ready` (context tokens before,
      the answer's cost, the model); the run ends, and `SelfCompact.afterRun` (from the submission's commit, before
      auto-compact, which waits) calls `conversation.compact(SELF_COMPACT_MARK)`. Its `beforeCompact` hook supplies the
      summary, so no model is asked: Pi Durable's cut (`keepRecentTokens` 20k) always keeps the summary turn (the
      newest entries), so the compaction entry holds the app's sections (`appSections`): what the session waits on,
      its board tasks in In Progress or Review (`Projects.tasksOfSession`), the files read and changed in the
      summarized part (Pi's cumulative file lists, from `read`, `edit`, `write` calls), and the last message a person
      wrote (`AuthorsDoc`), word for word, with a line saying Pi's summary is among the recent messages. A message
      that came before the request (a report) ends the wait: Pi Durable gives the turn to it, the next `onYield` finds
      `asked` without its request, and drops it. Reused from Pi's compaction: the summary format, `keepRecentTokens`
      and the cut rules (Pi Durable's), the focus as custom instructions, and the read and modified file lists; not
      branch summaries (Pi Durable has no tree).
    - **Pending work** (`SelfCompact.pending`, from the app's state, never the model's memory): subagents busy or asked
      after their last answer (`SubagentsDoc`), sessions linked from this one and working, `CiWatchesDoc`, `ScheduleDoc`,
      and the board tasks above (its own work, not a wait). `waitKey` names a wait.
    - **The hook "Remind to compact while waiting"** (`compactReminder`, on): an `onYield` with nothing queued, the
      session waiting, the answer's context (`input + cacheRead + cacheWrite + output`) at or past `remindAt` of the
      model's window, no compaction in the turn, and a wait not reminded yet (`SelfCompactDoc.reminded`) continues with
      `[via hook compact-reminder] …` (`reminderText`): the wait, the context, a cold wake-up's cost, compacting's (the
      context read warm and 2k tokens of summary) and the wake-up after it (the prompt's system messages, 20k kept and
      the summary), at the model's catalogue prices. Pi decides; the prompt-eval scenarios `compact-long-wait`,
      `compact-brief-wait` and `compact-nothing-pending` hold that it does so well. A scenario is a new session's first
      message, with no spawn before it, so the first two give the work a time minutes before the run (a fixed date read
      days old against Today, and Opus rightly looked at the status of work "asked" five days before: PP-512), and they
      allow one look at the subagent's status (stood in: at work), not two, nor a send or a stop.
    - **Compact before the cache expires** (`beforeExpiry`, off): after each run, a timer at the session's cache
      lifetime less a lead (`SelfCompact.timingOf`, `cacheTiming`: 5 minutes less 30 s, or with the 1-hour cache 60
      minutes less 5; the prompt cache's lifetime below); when it fires, a session still idle, waiting, its measured context past `remindAt`, and not held back by a
      spend limit, is sent the summary request itself (`whenBusy: "reject"`, as the person Pi works for there); the same
      `ready` path compacts it. A report that comes first starts a run: the session is busy when the timer fires, and
      that run's end plans anew. Timers live in memory: a restart drops them until the next run ends.
    - **What it saved** (`savingOf`): (before − after) × the cache-write price (`writePrice`: the catalogue's 5-minute
      write, or twice the input price for a session on the 1-hour cache) − what compacting cost: the summary answer's `usage.cost`
      and the answers after compact_self's result (the request its result took; `turnInfo`), all real usage. The after
      is the next request's whole prompt, as `before` is: the compacted view's messages plus Pi's sections and tool
      schemas (`promptTokensOf`, read from the system messages before the compaction drops them; the wake-up writes them
      again). Without them a 349k compaction said 22k after where the wake-up wrote 91k, and the saving read $0.35 too
      high (PP-480). The reminder's estimate counts the same prompt. The summary request's cached read and its write are kept with it (`read`,
      `written`), and the server log has the line. The reminder's estimate uses the same prices: a cold wake-up is the
      context at the write price; compacting is two requests reading the context warm, about 1.5k tokens written and 2k
      of summary. Each is kept in the session (`SelfCompactDoc.done`, 50; the room sends
      `selfCompactions`, and the transcript's compaction divider reads "Compacted: why, before → after tokens, cost,
      saved about …" in the person's language) and in `SpendDoc.selfCompactions` (count, cost, saved, the newest 100;
      Spend's "Compacting while waiting" group, the owner's). Spend keeps plain copies of the records the commit read: a
      document's records cannot be read once their commit settles ("Cannot use a settled overlay", found in PP-475: a
      self-compaction after an earlier one broke Spend's summary).
    - **Quiet in the transcript** (PP-477; the owner, 2026-11-10: the request and the summary as messages were noise).
      Display only: the model's context keeps the request and its answer, which the compaction needs.
      `selfCompactionsOf` (`web/turns.js`) reads the rows by id (the context repeats the kept rows after the
      compaction entry, and the history holds them before it): a message nobody typed that starts with
      `[via compact-self] ` and Pi's answers after it leave the transcript. The compaction entry that came after it (its
      text holds `SUMMARY_POINTER`, which the transcript's `SELF_COMPACT_POINTER` matches; a test holds them equal)
      carries Pi's summary, so the "Compacted" line opens it with the app's sections under "Read from the app's state
      when it compacted" (`selfSections`, without the line meant for Pi). Not placed yet, one quiet row stands where
      the request was: "Compacting this session…" while the room says `selfCompacting` (`SelfCompactDoc.asked` or
      `ready`) and it is the newest request, the answer being written not drawn and the live line saying "Compacting
      context"; after, "Not compacted", opening Pi's summary, or "Not compacted: the summary turn gave no summary.".
      The same in the live view, after a reload and in the history (read with the context, so a request on one side of
      the compaction entry finds it on the other); `test/self-compact-ui.test.ts`.
  - **A cold subagent compacts before new work** (PP-511, story PP-472; the owner, 2026-11-14: the main session often
    reuses a subagent long after its last answer, with a large context; `cold-subagent.ts`). `subagent send` checks the
    subagent first (`ColdSubagents.check`): with `config.selfCompact.coldSubagent` on (the default; Menu › Compact
    context, Pi's `sessions.compactColdSubagent`), the subagent idle (`LiveDoc.run`), its last answer's `timestamp`
    older than its cache's lifetime (`SelfCompact.timingOf`: it follows its session's), its context measured (not an
    estimate after a compaction), at least 50k tokens, and the cost rule (`coldCosts`) over the new work's n requests.
    Kept: the first request writes the context C again (`writePrice`), and each later one reads it from the cache:
    C × write + (n − 1) × C × read. Compacted: Pi Durable's summarizer reads the part it summarizes (C less Pi's
    prompt P and the 20k kept) uncached at the input price and writes 3k of summary at the output price; then the first
    request writes C' = P + 20k + 3k and each later one reads it: C' × write + (n − 1) × C' × read. It compacts
    when kept costs more. n (the owner's rule, 2026-11-14) is the subagent's own: the assistant answers after each
    message it was given, up to the next, averaged over its newest 5 finished runs (`requestsPerRun`; by the message,
    as Pi Durable hands a run to a new generation task at each tool round, so the task that appended an answer is no
    run); 10 without any, kept in 1–40 (`requestsOf`). The context's growth during the run is alike both ways and
    left out; the summarizer's real input is smaller (tool results cut to 2,000 characters, no thinking), so the rule
    leans toward sending as it is. Pi Durable's summarizer, not self-compaction's warm-prefix summary: the cache is
    cold, so there is no warm prefix to read, and a subagent's summary turn would take its report's place.

    | Opus 5.5 ($4 in, $5 write, $0.20 read, $20 out), 5-minute cache | C | n | kept | compacted | saving |
    | --- | --- | --- | --- | --- | --- |
    | P 35k (C' 58k) | 120k | 1 | $0.60 | $0.61 | −$0.01, sent as it is |
    | P 35k | 120k | 30 | $1.30 | $0.95 | $0.35 |
    | P 35k | 180k | 1 | $0.90 | $0.85 | $0.05 |
    | P 35k | 180k | 10 | $1.22 | $0.95 | $0.27 |
    | P 35k | 180k | 30 | $1.94 | $1.19 | $0.76 |
    | P 69k (C' 92k) | 180k | 10 | $1.22 | $1.05 | $0.17 |
    | P 69k | 180k | 30 | $1.94 | $1.42 | $0.53 |

    It pays from about 131k at n = 1 with P 35k, 84k at n = 10, 69k at n = 30 (P 69k: 165k, 118k, 103k). With the
    1-hour cache ($8 write) at 180k and P 35k: $1.76 against $1.13 at n = 10. The send puts the figures (`ColdPlan`:
    tokens, idle time, prompt, the newest entry, what it spent and wrote so far, n and the saving the rule expects)
    in the reporter's input, whose first phase is then `compact`,
    before `deliver`: `ColdSubagents.compact` waits for a compaction already under way (a manual one in
    `LiveDoc.compactions`), or takes a compaction entry placed after the check as done, before it starts one
    (`conversation.compact()`), so a reporter run again after a restart compacts once; the message is submitted only
    in `deliver`, under its request id, so it goes once. It records the compaction as the subagent's
    (`recordCompaction`, reason `cold`, once by its entry: the subagent's compaction line, Spend's group): its cost is
    what the subagent spent since the check (it was idle), the after is the prompt plus the compacted view's messages,
    the saving `coldSaving`: the rule's kept and compacted over the same n, from the real after and cost (n = 1 is
    `savingOf`). The reporter writes the outcome to `SubagentRecord.compacted` (by its task id), which the
    send waits for (a watch) and words: "Compacted X first: 182k → 58k tokens; its cache had gone cold (23 min since
    its last answer); about $0.76 saved over ~30 requests. Sent to X." Those are the record's figures, Spend's too
    (PP-514: the send said the rule's guess, $3.31 over ~40 requests, while Spend recorded the first request's $1.18).
    **One source for the figures** (PP-514): the record. `subagent status` after a recorded compaction that nothing
    measured since says its `after` plus the messages placed since (`ColdSubagents.figures`): the view's estimate
    alone counts only the messages, as the compaction dropped Pi's prompt from them (it said about 20k where Spend had
    66.8k). The finish record names the subagent's account (`anthropic~han-acc/…`, as the cold one), by
    `SelfCompact.#answered` (#18). A failed compaction is not followed by the message (no uncompacted fallback): the
    send says so, and the reporter reports the subagent failed. `subagent status` shows each subagent's context, its
    share of the model's window, the time since its last answer, and whether its cache is warm (working, or within its
    lifetime) or cold. One clause in the tool's description ("a cold, large one compacts first"), paid for by dropping
    its repeat of the guide's "those that arrive together come in one": the budget went from 84,934 to 84,928.
    `test/subagent-cold.test.ts`; the prompt-eval scenario `subagent-cold-send`.
  - **A subagent compacts when it finishes its work, while its cache is warm** (PP-513, story PP-472; the owner,
    2026-11-14: "Khi agent xong việc, chủ động self compact"; `cold-subagent.ts`, the reporter's `finish` and
    `summarize` phases in `extensions/subagents.ts`). A large context costs on every request, warm or cold; PP-511
    compacts only when the cache already went cold, at a cold rewrite's price. Compacting at the end of the work reads
    the context once from the warm cache, needs no timer (which Android's Doze could miss), and leaves the subagent small
    whenever its next work comes.
    - **When:** the reporter that delivered the work, once its report is in the outbox (the courier has it, so the report
      is never delayed), goes on to `finish` when the work was answered: `ColdSubagents.finished` decides with
      `config.selfCompact.finishedSubagent` on (the default; Menu › Compact context › "Compact a subagent when it
      finishes its work", Pi's `sessions.compactFinishedSubagent`; its own switch, as it runs at another time, for
      another reason, than PP-511's), the context measured and at least 50k, and `warmCosts` over the subagent's own n
      (`requestsPerRun`, `requestsOf`, as PP-511). Then one commit checks that it is still idle (`LiveDoc.run`, no
      compaction under way), its inbox empty, no newer work sent (`SubagentRecord.askedAt` equals the reporter's
      `askedAt`), no summary turn of its own asked or ready, and that it is no reviewer (the `review` tool's end with
      their review); and marks `SubagentRecord.finishing` (the reporter) and `SelfCompactDoc.asked` (reason `finish`).
    - **The rule** (warm prices both ways; a next run after the cache went cold would pay more for the context kept, so
      it leans toward keeping): kept, n × C × read; compacted, C × read (the summary turn) + 3k × output + C' × write
      + (n − 1) × C' × read, with C' = P + 20k + 3k. A run of one request never pays: the summary turn reads it once
      already. Opus 5.5 at the catalogue's prices ($4 in, $20 out, $0.20 read, $5 write), P 35k, 5-minute cache:

      | C | n | kept | compacted | saving |
      | --- | --- | --- | --- | --- |
      | 600k | 10 | $1.20 | $0.57 | $0.63 (kept and cold: $4.08) |
      | 600k | 4 | $0.48 | $0.50 | −$0.02, kept |
      | 150k | 10 | $0.30 | $0.48 | −$0.18, kept |
      | 150k | 30 | $0.90 | $0.72 | $0.18 |

      It pays from about 252k at n = 10, 150k at n = 20, 118k at n = 30, 103k at n = 40; at 600k from n = 5.
    - **The summary** is the subagent's own, as compact_self's (PP-473): `summary` submits `summaryRequest("finish")`
      as an input under the reporter's request id (`whenBusy: "reject"`: a person's message that runs now wins).
      **Why a new input and not `onYield`'s continuation:** a continuation in the work's run would make the summary
      that run's answer, which the reporter reports, and the report would wait for it. A new input after the run is a
      new run whose request is the previous request's messages, then its answer, then the request: Pi Durable renders
      the same system messages (a changed section is appended as a new system message, never rewritten in place) and
      the same tools, so the prefix is byte for byte the previous request's and reads the warm cache.
      `test/subagent-finish.test.ts` holds it on the faux provider's requests (the messages start with the previous
      request's, tools equal) and on pi-ai's Anthropic payload of both, caught in `onPayload` with a fetch that never
      goes out (`system` and `tools` equal, the previous `messages` first once the moving `cache_control` marks are
      taken out); the faux cache reads at least the whole previous prompt and writes only the work's answer and the
      request. The format asks for the task, the report in short, files, branches and commits, decisions and open
      points: what the main session may ask next. `SelfCompact.onYield` keeps the answer as `ready` (reason `finish`),
      and `afterRun` leaves that compaction to the reporter, which compacts with `SELF_COMPACT_MARK` (the same
      `beforeCompact`: no model is asked; the app's sections are the subagent's own, `pending` leaving its parent's
      linked sessions and board tasks out). A subagent compacting after its work is no wait of its parent's.
    - **Work sent meanwhile** waits in its own reporter (`afterFinishing`, a watch on `SubagentRecord.finishing`) at the
      start of `compact` and `deliver`, and goes once it is cleared, under its own request id, so once. The send says
      "Sent to X. It gets the message once it has compacted its context after its last work."; `subagent status` says
      "compacting after its work". PP-511's check skips a subagent that compacts itself (its summary turn asked or
      ready, or a compaction under way); it stays the safety net for a subagent that was small, or not compacted.
    - **Restart-safe:** `finish` runs again from its checkpoint; the summary request's id makes it go once, and a
      compaction placed since the plan's mark is taken as done (recorded once by its entry), one under way waited for.
      A failure clears the summary turn's state and says so in the subagent (the work is done and reported); the
      reporter clears `finishing` in its last commit, and its `abort` clears it too, so no work waits forever.
    - **Recorded** (`recordCompaction`, reason `finish`): the transcript's "Compacted: it had finished its work, its
      prompt cache still warm, …" line and Spend's group, with `warmSaving`: the next run on the context kept against
      the summary turn's real cost and the next run on what is left, at warm prices. `requestsPerRun` leaves summary
      turns out of the runs it averages.
  - **A subagent stuck at work** (PP-570, from pi-pocket #329, #320; `stall-facts.ts`, the `pocket.subagent-stall-watch`
    task in `extensions/subagents.ts`). Apart from PP-511/513/515, which deal with idle subagents. Work sent to a
    subagent starts the parent's stall watch (`SubagentsDoc.stallWatch`, background) unless it runs; it looks once a
    minute (`STALL.lookMs`), no model call: a subagent at work whose progress (`progressOf`: its run, the answer as it
    streams, its calls and their output) and transcript (newest message's time) have not changed is quiet; a wait for a
    person's approval or a provider's limit (`host.limitWaiting`) is not. Past the notice time (30 minutes by default)
    the parent gets one report through the courier, `[subagent X stalled: no progress for …, waiting on its bash call
    since HH:MM UTC …]` (`SubagentRecord.stall`, once a quiet spell); past the stop time (60) the stuck call alone is stopped
    (`host.stopToolCall`: `abortTask` of its tool task, so the subagent goes on with that result), or the run when no
    call runs, and the parent and the session (a notice) are told; `STALL.maxStops` (2) times for one message
    (`SubagentRecord.stops`), then a person decides. The look commits its marks before it acts (`act` phase), so a
    restart stops nothing twice. It ends when no subagent works or waits for work. `status` of one at work adds what it
    runs, a card it waits on, a limit or retry, and "last activity N ago" (stalled past the notice time); of an idle one
    that failed or was stopped, how its last work ended. The two times are the owner's (PP-583): settings
    `subagents.stallNotice` (0, 10, 15, 30, 60, 120 minutes) and `subagents.stallStop` (0, 30, 60, 120, 240), Menu ›
    Subagents, `config.subagentStall` (only what differs from 30 and 60; 0: off), read at each look through
    `host.stallTimes`. The quiet limit of commands (PP-569) stops a silent bash at 15 minutes before this.
    `test/subagent-stalls.test.ts`.
  - **What a parent keeps of its subagents** (PP-597, from pi-pocket #513). `SubagentRecord.reported` (the answers
    reported, so each goes once) keeps the newest 200, and `SubagentsDoc.reporters` the newest 64
    (`SUBAGENT_RECORDS`): the document is written at each commit and grew with every answer. Reporters stay keyed by
    the call's tool task (`api.taskId`): Pi Durable gives each call of a run, and each nested call, a task of its own,
    kept across a restart, so two spawns in one run keep two reporters (pi-pocket moved to `taskId:callId`; the
    digest's overwrite was a suspicion that `test/subagent-records.test.ts` cleared). Task ids are integer keys, which
    an object lists in ascending order: the oldest go first, and the stall watch's newest 20 are the last.
  - **The `subagent` tool runs again after a restart** (PP-597, from pi-pocket #513: c7ed30fb, 2a98c698, 922ff7b8;
    `replay: "safe"`, was `unsafe`, whose cut-off call the model saw as "interrupted and may have partially run").
    `stop` reads the subagent's run (its task) and the messages queued, in one commit, and keeps them as its target
    (memo `subagent.stop.target`) with whether they were there (`subagent.stop.hit`); it aborts only while `stopHits`:
    the same run, a message it saw queued that has started since, or one still queued while the subagent is idle. A
    stop run again after the subagent took newer work stops nothing; one with nothing to aim at says "X had no work to
    stop." `spawn` and `send` keep their answer (memo `subagent.sent`: the text, the reporter, a cold compaction's
    plan, what it runs on), the owner's answer to a model's card (`subagent.model.allow`) and a `/better` brief's task
    (`subagent.brief`); a run cut off after its commit finds its reporter under the call's task and sends nothing
    again. Not taken: pi-pocket's `stoppedBy` (a report saying who stopped a subagent), part of its held follow-ups.
  - **No new subagent work past a spend limit** (PP-597, from pi-pocket #513: c7ed30fb, 5e456394). `spawn` and `send`
    fail with `host.heldBack`'s reason ("No spawn now: this session reached its $1.00 spend limit. Stop and tell the
    user …") before a `/better` check or a model's card, so no subagent or reporter is made. A reporter whose message
    waited (a cold compaction, `afterFinishing`) checks again before it submits: past a limit it sends nothing, the
    subagent's record fails with "the message was not sent: …", and its report waits in the outbox with the others
    (the courier's own hold) until the owner raises the limit. A message submitted before a restart
    (`submissionByRequest`) is followed to its answer: the limit blocks new work, never collecting what went.
  - **Idle subagents retire** (PP-515, story PP-472; the owner, 2026-11-14: "Dọn đi"; `subagent-retire.ts`). A session
    kept every subagent it spawned (#993: 106, most idle for days), and `subagent status` and the subagents bar listed
    them all. `SubagentsDoc.retired` (oldest first: name, conversation, `retiredAt`, `idleSince`, what it was asked)
    holds those that left `agents`.
    - **When:** `SubagentRetirement.auto` at the start of every `subagent` call (the tool's own retirement, before it
      reads the registry), and `atStart` for every session with subagents at the server's start, before
      `harness.resume()`: no timer per subagent (Android's Doze, and nothing to schedule). The threshold is
      `config.subagentRetireDays` (`subagents.retireAfter`, Menu › Subagents: 1, 2, 3, 7, 14 or 30 days, 3 by default,
      0 never). `retire(parent, 0)` is "Retire idle subagents": the subagents bar's button (`POST
      c/:id/retire-subagents`, who can steer) and the app action `subagents.retire` (the owner's card).
    - **Idle since** the newest of `askedAt`, `answeredAt` and the timestamps of the subagent's 40 newest entries (a
      person's own message to it counts), on the app's clock (`app.now`). One commit checks and moves the record, so a
      restart retires it whole or not at all. **Never retired:** a run or a compaction (`LiveDoc`), messages queued
      (`InboxDoc`), its own summary turn asked or ready (`SelfCompactDoc`), `finishing` (PP-513), a reporter at work
      for its name (`pocket.subagent-reporter` tasks of the parent, pending to sleeping: work sent and not reported, or
      compacting before or after it), or its report waiting to go (`outbox`, `sending`).
    - **Kept:** its conversation; its parent (`#noteSubagents` reads `retired` too, so `rootOf`, access, Spend and the
      cost figures stay its session's); its name where it shows (`subagentNameOf`: its own view's title, the running
      list, the progress board); Plan mode follows it. Its name is free: a spawn makes a new one.
    - **The tool, its text unchanged** (no new action; the prompt budget stays): `status` without a name lists those
      working, compacting, with a report on its way, or idle under a day (`RECENT_MS`; `recent()` reads entries only
      for one old by its record), then "and N older idle ones (status all lists them)."; `status all` lists every one
      in the registry; `send`, `stop` or `status` of a retired name answers "X was retired (idle 4 days); spawn a new
      one." and sends it nothing.
    - **The bar** (`web/subagents.js`): the view carries `subagentsRetired` (a count); open, the bar ends with
      "Retired · N", which fetches the list (`GET c/:id/retired-subagents`, newest first) as rows that open each
      conversation, and "Retire idle subagents", which asks in the bar (how many; their conversations are kept). Open,
      it stays while there are retired ones, after the button took the last rows. `/?sheet=subagent-settings` opens
      Menu › Subagents by link. The settings list (`settings` without an area) must stay within a tool result's 50 KB:
      the per-session `context.session*` helps now point at their global setting's values instead of repeating them.
      `test/subagent-retire.test.ts` (its clock moves by days), `test/subagents-ui.test.ts`,
      `test/subagent-settings-ui.test.ts`.
  - **A subagent's step** (PP-600, the idea of pi-pocket 0.33's `team step` by Tanner Middleton, not its code). Its own
    tool `subagent_step` (message: one line, cut to 80 characters; eta: minutes left, 0 to 1440) in the extension
    `pocket-subagent-own`, which subagents keep when they leave `pocket-subagents` out. The tool is `deferred` and the
    spawn loads it in the child alone (`offerTool`: its `modelTools.add`, and an explicit `tools` list), so no session's
    prompt carries it and the prompt budget holds; a session that calls it anyway is refused. It writes
    `SubagentRecord.step` (`text`, `at`, `eta` as a time) in the parent's `SubagentsDoc`; new work clears it.
    `subagentView` carries it while the subagent works (the bar's row under its name, its folded line, the board's
    tile line and detail), the peek summary's agents too (peek tiles); `status` adds `step "…" N ago, about M left` (or
    "past its estimate"). The stall watch's quiet spell starts at the newest of the transcript, its progress print and
    the step. Durable, not upstream's memory: a step is rare, one small field. `test/subagent-step.test.ts`.
  - **Two subagents on one file** (PP-600, the idea of pi-pocket 0.33's same-file note). `pocket-subagent-own` wraps
    `edit` and `write`: after a change that worked in a subagent, its path (from the folder it works in, so worktrees
    of their own never meet) is kept in memory by parent (`changes`, an hour, 2000 at most; a restart forgets them).
    When another subagent of the same parent changed it within the hour and still works (`LiveDoc.run`), one commit
    sets `SubagentRecord.overlap` (file, the other's name, when) on both, and puts one report in the parent's outbox
    (`[subagent a and b both changed f: … give parallel edits worktree: true]`, once for the file and pair), with a
    courier of the parent's conversation (`conversationId`: the commit is the subagent's tool's); the second gets a
    note in its result. The subagents bar shows the newest pair in a warning line; new work clears it. Not seen: changes
    made with bash. `test/subagent-same-file.test.ts`.
  - **`worktree: true` on spawn** (PP-600, as `task_run` makes a task's, `project-runs.ts`). Before the commit,
    `worktreeFor` runs in the parent's folder (here or on a machine, `host.run`): `git worktree add -b
    subagent/<parent>-<name> <top>/.worktrees/subagent-<parent>-<name> HEAD`, `.worktrees/` in the repository's
    `info/exclude`; a branch or folder there already is refused (never reused), and a folder outside git with a commit
    is refused with why. It is kept with the call (`api.memo`), so a call run again after a restart takes the worktree it
    made. The child is configured with that `cwd`, `SubagentRecord.worktree` keeps folder and branch, the
    spawn's answer says both, and its answers' reports read `[subagent X answered, no reply needed; its work is on
    branch B]` (the report card shows the branch). It starts from HEAD: uncommitted changes stay in the parent's folder.
    Nothing removes it but a person (with git). The tool's text grew by the parameter and one clause
    only, the spawn's model words left to the subagents' section, so the prompt stays at 84,919 characters.
    `test/subagent-worktree.test.ts`.
  - **Reports across a restart** (PP-600, checked against pi-pocket 0.33's rescan of linked sessions' recent runs): a
    subagent's answer is not lost here, as the reporter (`deliver` resubmits under its request id and finds the
    settled submission) and the courier (`outbox`, `sending`) are durable tasks. Proved by two runs, closing the app
    while the subagent works and while its report waits for the courier; each arrives once after the restart
    (`test/subagents.test.ts`). No rescan added.
- **Server edition** (`--platform server`, PP-20; the owner's decision of 2026-10-20, board epic PP-19): the same server in
  Docker (`Dockerfile`, `deploy/`), behind Caddy. `main.ts` runs as `phone` unless told `--platform server` (the image sets `PI_PHONE_PLATFORM=server`). On a
  server, Pi's browser is a `ChromeEngine` with its profile kept in `~/.pi/mobile/browser`, screenshots come from
  `chrome-renderer.ts` (a headless Chrome that takes the render requests the phone's service would, and signs in only to
  the app's own address), OfficeCLI is the Linux build, and there is no Tailscale serving. Its tools are fetched by
  `scripts/server-tools.ts` from the machine tools' pinned releases. The image is built on the machine
  that runs it (`docker compose up -d --build`; the owner's decision, 2026-10-20: not published from CI), and checked with
  `deploy/smoke.sh`. Since PP-316 (owner's decision of 2026-11-01) CI's `server-image` job builds it and runs
  `deploy/smoke.sh` on every push, as the image now carries TLC: Temurin's JRE 21 and tla2tools.jar (the TLC machine
  tool's pinned files, ~160 MB, linked as `/opt/tlc`), with `TLA2TOOLS=/opt/tlc/tla2tools.jar` and
  `JAVA=/opt/tlc/bin/java` set for the server and so for Pi's bash; the smoke test runs the statechart skill on the
  boba Bug model there and wants exit 1 and the repo's chart and report.
- **Team edition** (PP-21; `src/gateway/`, `src/controller/`, `deploy/compose.yaml`): a **gateway** in front of one
  pi-phone container per person.
  - **Sign-in:** better-auth 1.7.12 on the gateway's `node:sqlite` file, with password, the twoFactor (TOTP) and passkey
    plugins, and admin with roles owner and member. Sign-up is off: accounts come from the setup token and invites.
    Migrations run from the options before better-auth starts, so its schema check sees the tables.
  - **The gateway's data** (`store.ts`): the setup token, invites, and each person's key and owner token.
  - **Forwarding:** everything outside `/auth/` goes to the person's container, HTTP and WebSockets, with that
    container's owner token (`PI_PHONE_OWNER_TOKEN`, which `ConfigStore` takes) and none of the browser's cookies.
    pi-phone's own sign-in, invites, devices and people routes are refused.
  - **Containers:** they carry `PI_PHONE_GATEWAY=1`, so the menu offers the gateway's account page and its sign-out.
  - **The controller** (`controller.ts`) holds the Docker socket alone, has no network, and serves a Unix socket with a
    shared secret. Each person gets `pp-user-<key>` on `pp-net-<key>` (with only the gateway attached) and `pp-data-<key>`,
    with CapDrop ALL, no-new-privileges, no published ports, a PID limit and memory/CPU caps.
  - **Hardening** (PP-26; deploy/README.md › Security has the route table):
    - **8080 only from Caddy:** `proxy-guard.ts` lets in the addresses of `PP_TRUSTED_PROXY` (Docker DNS, looked up again
      on a miss at most once a second). Containers share networks with the gateway, so they could otherwise call sign-in
      directly with a made-up `X-Forwarded-For` and dodge better-auth's per-address limit.
    - **Origin on changes:** non-GET `/auth/gw/*` needs Origin equal to `PP_ORIGIN` (the Lax cookie still reaches a
      same-site, cross-origin page, such as another tailnet machine). Pi's `#teamCall` is in-process and exempt.
    - **Sign-in audit:** a better-auth `hooks.after` (`onSignInFailed`) records failed password, TOTP, backup-code and
      passkey steps with the email and Caddy's address; 429s from the limiter (before hooks) are recorded by the
      gateway on `finish`, once a minute per address.
    - **Bodies:** `readBody` answers 413 past its limit and 400 for anything but a JSON object (it was a 500).
    - **Backups** include `boards/` (`pocket.sqlite`, `wiki.sqlite`, `documents.sqlite`) through `VACUUM INTO`
      snapshots; before, shared boards, project wikis and team documents were left out.
    - **Caddy** adds `X-Frame-Options: SAMEORIGIN` only where the app sent none (`?`; a plain `header` replaced the
      gateway's DENY, seen live) and a `Permissions-Policy` (camera,
      microphone, geolocation for self only).
  - **Sharing sessions** (PP-53; wiki `projects/pi-phone-shared-sessions`):
    - **Base path** (`web/base.js`): the app's URLs are relative to `<base href>`, which `serveApp` writes from
      `x-pocket-base` only when it matches `/space/<key>/<write|watch>/` (the gateway sets it and strips a client's).
      Routes stay `/s/<id>` inside the app; `at()` and `routeOf()` convert at the address bar. Import-map addresses
      start with `./`; `import()` and `new URL()` use `document.baseURI`.
    - **Scoped accounts** (`extensions/sharing.ts`, `shares.json`): one per teammate per level, writer `guest` and
      watcher `viewer`, with `User.team`; today's guest and viewer rules apply. The sharer's pi-phone sends the
      gateway each teammate's whole list with the account's token (`/internal/shares` put), which `pp_space` keeps.
    - **Gateway** `#space`: 404 unless shared; forwards with the scoped token and the base; terminal refused.
    - **Teammates' limits:** `refuseTeammate` (files, branches, undo, shell), `cannotAllow`, and `mayUseMachines`
      in the policy and secrets hooks.
    - **Continue in mine:** `PiHandoff.sessionFile` → gateway `copy` (checks the share; the sharer's own token on
      `/api/x/sharing/export/<id>`) → `piSessions.import` + `continuePiSession` in the teammate's pi-phone.
    - **Tools:** `sessions_shared`, `session_share` (card), `session_unshare`.
- **Custom roles** (PP-22):
  - **The gateway** keeps roles in its own tables (`pp_role`, `pp_user_role`), with `roles.ts` holding the catalogue and the
    seeded roles. better-auth only ever sees owner/member, and people actions go through its internalAdapter, since its
    admin API wants its own admin. Every gateway route checks a permission, and `pp_audit` logs the changes.
  - **Each person's pi-phone** gets its role's policy (`policy.ts`) on `POST /api/policy`, sent by the gateway before it
    forwards anything and again when the policy changes; browsers can't reach that route.
  - **How a pi-phone applies it:**
    - **Extensions:** browser.ts, web.ts and machines.ts are turned off without their permissions (byPolicy), and
      `setExtensionEnabled` refuses turning them on.
    - **Tools:** the required `extensions/policy.ts` refuses the rest (secrets, settings, machine tools) and tells Pi what the
      role leaves out.
    - **Routes:** api.ts refuses the routes in `ROUTES`, and terminal.ts the terminal.
    - **Models:** modelList, configure and submit hold to the allow list.
    - **Spend:** the monthly cap counts from what the person had spent when the month began.
    - **The page:** `server.policy` lets the menu, rail and launcher leave items out (`roleAllows`).
- **Idle stop and always on** (PP-33):
  - **The gateway** counts what is open to each person's pi-phone: forwarded requests, a page's event stream, and
    WebSockets. It also notes when each was last used, and sweeps every minute with the controller's list (`GET /people`).
  - **A running pi-phone stops** when nothing is open to it, it is past the server's idle minutes (`pp_setting`
    idle_minutes), and its `GET /api/activity` (owner only, refused from browsers) says it is not busy. Busy means
    anything in Running now; waiting approvals don't count.
  - **A visit during a stop** waits for the stop, then starts the container again.
  - **Always on** (`pp_always_on`): never stopped, and `#keepUp` starts the container if the list shows it stopped,
    then sends the role's policy, trying for 30 s while it boots.
- **Rolling updates** (PP-34):
  - **Controller:** the list marks each container `current` when its image id is the people image's. `ensure` makes
    again a container of an older image, keeping its volume: when it's stopped, or with `renew` while it runs (stopped
    gracefully first).
  - **Gateway:** after the idle stops, the sweep renews running, non-busy, outdated containers one at a time. Visits wait
    on it through `#starting`, and each must take its role's policy before the next one starts.
  - **A gateway made again** is on no person's network. Before asking a running container it hasn't reached, the sweep
    goes through `ensure` (`#doing`).
- **Export and backup** (PP-35):
  - **Controller:** `export` streams a person's `/data` through Docker's archive API, from a helper container
    (`pp-export-<id>-<random>`, labelled `export`). The helper has the volume read-only and no network, is never
    started, and is removed when the stream closes.
  - **Gateway:** a person export is `/auth/gw/people/<id>/export`, gzipped as it streams. The server backup is
    `/auth/gw/backup`: a `VACUUM INTO` copy of the gateway's database plus each person's tar, kept in a temp folder
    (sizes must be known for the headers) and written by `tar.ts` (ustar).
  - **Who:** both need `server.manage`, since they hold everyone's sign-ins and secrets. The seeded Admin doesn't get
    it. Restore is documented, and was rehearsed on the devbox, in deploy/README.md.
- **Effective HTML** (`third_party/effective-html/`; owner's decision of 2026-10-18): plannotator/effective-html's 7
  skills (MIT, at commit `975b047`) for HTML artifacts: `html` (router), `design-artifact`, `html-wireframe`,
  `html-prototype`, `html-plan`, `html-diagram`, and `big-pics-little-words` (by name only). Built-in skills of every
  phone session (`SkillSources.builtIn`, first among the app's, after the owner's). Each gets one marked note: publish with
  the `artifact` tool, self-contained, phone widths first, say what could not be checked; `design-artifact`'s also
  points to unslop's sign list (PP-327, below) and to five references pi-phone added beside it (huashu-design's ideas,
  below). Plan mode's prompt points long
  plans to `html-plan`, as an artifact beside the numbered list.
- **OpenDesign** (`third_party/open-design/`, PP-238; owner's choice of 2026-10-29: options A + D of PP-182, the
  content without the daemon): nexu-io/open-design (Apache-2.0) at commit `fa19ff40`, copied by
  `scripts/sync-open-design.ts` from a clone at that commit (it refuses another commit or local changes).
  - **Kept skills** (PP-242): 10 of the 69 upstream folders that ship their own licence, all MIT: five HTML deck
    templates (`html-ppt-zhangzara-*`: signal, blue-professional, monochrome, editorial-tri-tone, neo-grid-bold) and five
    GSAP skills (core, timeline, scrolltrigger, plugins, performance). Left out: the 128 that name an `upstream:` with no
    licence file, those overlapping pi-phone's own (pptx, docx, pdf, slides, frontend-design, web-artifacts-builder,
    Effective HTML, OfficeCLI), and those needing fal, Replicate or Venice keys or the OpenDesign daemon. Design &
    video's skills (below). Each gets one marked note (publish with `artifact`, check with `screenshot`; GSAP from
    jsDelivr at 3.15.0), and a deck's description is rewritten from its `template.json` (upstream's describes an example
    subject, which would make Pi pick it for that subject). The table of skills, sources and licences is the folder's
    README.
  - **Design systems** (PP-241, `src/server/design-systems.ts`): all 152 of upstream's, but only `DESIGN.md`,
    `tokens.css` and `manifest.json` each (2.8 MB of 41 MB: no previews, translations or derived files), and an
    `index.json` the sync script writes (id, name, category, and a one-line summary from under DESIGN.md's title, as
    upstream's manifest descriptions are mostly a generic "Bundled OpenDesign package for X"). The person's own are
    `<data>/design-systems/<id>/` in the same shape (Pi writes them when asked, or measures them from a site with
    brand-extract, below), listed first and winning over a
    bundled id; a folder there missing a file or a valid manifest is listed as a problem, never skipped silently. Every
    tokens.css binds the schema's core tokens (`REQUIRED_TOKENS`: colour roles, three font stacks, type scale, spacing,
    radii; all bundled ones do).
  - **The `design-system` skill** (`src/design/skills/design-system/`): a SKILL.md and `systems.ts`, run with node from Pi's
    bash (`list [category]`, `search <words>`, `show`, `tokens` with `var()` resolved for Office's plain hex, `check`).
    It reads the person's folder from `PI_POCKET_DIR`, which `main.ts` sets for every child process. A command rather
    than a tool: no extra tool in every session's list, and Pi reads the files itself. The skill says how to apply one:
    paste the `:root` block into an artifact and style only through `var(--*)`; in officecli, map `--bg`, `--fg`,
    `--muted`, `--border`, `--accent` and the first font family of each stack.
  - **The `brand-extract` skill** (`src/design/skills/brand-extract/`, PP-240; the idea and format are OpenDesign's):
    from a site's address, Pi opens it in Pi's browser at desktop size, gives `measure.js` (one expression, 14 KB of
    JSON at most on real sites, about 150 ms) to `browser_eval`, looks with `browser_screenshot`, binds every token of
    the schema from the measurements (the main buttons' fill is the accent, or the links' colour when buttons are
    neutral; spacing from the base unit the paddings share; hover states and absent status colours are mixed and said
    as chosen), writes the three files into the person's folder, runs `systems.ts check`, and shows a sample page with
    `screenshot`. Values only, never logos or images. A design about a real brand needs its assets instead:
    `references/assets.md` (PP-547, from huashu-design's brand-asset protocol; one line of the body names it) gets the
    logo always (svgl's API, Simple Icons, the brand's own page, the header's inline SVG, the site's icon), the product
    pictures or interface under a 5-10-2-8 bar, then colours with `measure.js`, into a `brand-spec.md` the design reads
    from, each named product's logo in a comparison. With browser_eval off it says so and stops (no guessing from a
    picture). `measure.js`: computed styles of up to 4,000 visible elements; text colours weighted by characters,
    backgrounds and borders by area; headings, a paragraph, a link, the buttons; sizes, families, loaded faces;
    spacing, radii, shadows; the widest centred container's max-width; `:root` custom properties whose names say
    colour, font, size, space, radius or shadow. `test/brand-extract.test.ts` checks it on a brand page in Chrome.
  - **Default** (`design.default`, `config.designSystem`; Menu › Design system, `sheets/design-system.js`, `GET
    /api/design-systems`, `POST /api/settings { designSystem }`): none by default. When set, a `design_system` prompt
    section (phone sessions only, where the files are) names it, its summary and both file paths; Pi uses it unless
    asked otherwise. A default whose folder is gone is said so in the prompt and the sheet, not replaced. The
    setting lists no choices (152 would flood `settings`); the skill finds ids.
- **Motion Video Kit** (`third_party/motion-video-kit/`, PP-245): echris6/motion-video-kit (MIT) at `e4b1c00`, its
  `business-motion-film/` whole (SKILL.md, references, scripts, templates; 113 KB) in `skills/`, one of Design &
  video's skills. One marked note: render on a machine with the HyperFrames machine tool (PP-246), never on the phone;
  the scripts need ffmpeg, numpy and scipy there (say what is missing, no workaround); each Gauntlet critic is a fresh
  subagent; stills from `screenshot`. **Draw-twice check** (PP-413; owner's decision of 2026-11-06 after research
  PP-407, wiki `resources/openfilm-video-agent-research`): our `scripts/twice.sh <folder> [count=12]` takes the
  duration from `hyperframes info --json`, snapshots the same evenly spaced times twice (`hyperframes snapshot --at …
  --no-end -o .hyperframes/artifacts/twice/{a,b}`), each time in its own fixed shuffle (Park-Miller in awk), compares
  each pair with ffmpeg (8×8 area averages, largest RGB difference, over 32 of 255 is a different picture: OpenFilm's
  `look` limit) and says the times, the two stills and the usual causes (exit 1; 0 same; 2 could not check; a warning
  when every still is identical). `hyperframes check` passes a composition whose `onUpdate` keeps a counter; this
  catches it (YMAX 133 against 0 for the pure one on devbox-01). A second marked note in SKILL.md: run
  `hyperframes check` and `twice.sh` before every render; step 7 and quality-bar's Determinism row point to it.
  `test/motion-twice.test.ts` runs it against a stand-in `hyperframes` drawing with the server edition's ffmpeg.
- **Unslop** (`third_party/heydamir-unslop/`, PP-327; owner's decision of 2026-11-01 after research PP-300, wiki
  `resources/unslop-research`): heydamir/unslop's `skills/unslop/` (CC BY 4.0, Damir Sokolovsky) at `1d13095`, whole
  (SKILL.md, agents/, references/ with its five webp refs, scripts/; 1.4 MB), copied with upstream's LICENSE by
  `scripts/sync-unslop.ts` (refuses another commit or local changes), one of Design & video's skills. It fixes an
  existing AI-looking UI: audit against `references/signs.md`, a direction the person approves, nine passes, re-render.
  One marked note (the attribution's "modified"): look with `screenshot` (Pi's browser on a machine), never
  `snapshot.mjs` or `story.mjs` on the phone; direction with `interview`, mockups as an `artifact`; the project's icons
  (pi-phone's `ICONS`), never emoji, tokyo-night or a chosen design system as the brand (polish mode); images with
  `image_generate`, asked first; keep the credits; three craft-floor lines adapted from Impeccable's
  `reference/craft-floor.md` (Paul Bakaus, Apache 2.0, `c8891a9`; PP-417 after research PP-411): browser surfaces
  (selection, caret, scrollbars, focus rings, underline offset, tabular numerals) themed from the palette, shadows with
  an offset and a soft blur, more space above a heading than below it. Effective HTML's `design-artifact` note has one sentence more: go
  through unslop's `references/signs.md` before calling a UI or artifact done. Not in the prompt (every session would
  pay for it); a skill only.
- **Impeccable's rules** (`third_party/impeccable/`, PP-415): no file copied; nine detector rules of pbakaus/impeccable
  (Apache-2.0, Paul Bakaus) at `c8891a9` reimplemented in `src/server/layout-check.ts` (see the layout check above),
  with upstream's LICENSE and a README naming each rule, what was kept and what changed. Nothing to sync.
- **jakubkrehel/skills' checks** (`third_party/jakubkrehel-skills/`, PP-430): no file copied; the better-ui and
  better-typography checks auton-ui proved, reimplemented in `src/server/layout-check.ts`, with upstream's MIT LICENSE
  and a README naming each rule and its source. Nothing to sync.
- **huashu-design's ideas** (`third_party/huashu-design/`, PP-544; owner's choices of 2026-11-21 after research PP-540):
  alchaincyf/huashu-design (MIT) at `c4cc219` is not bundled (its description would compete with every design skill
  here, its scripts need Playwright and Pillow); its ideas are rewritten in English as pi-phone's own references of
  Effective HTML's `design-artifact`: `directions.md` (an optional three-direction process: six candidates from three
  logics, six cards, three real drafts shown as artifacts and chosen in an `interview`, run only for a new editorial
  brief or when the person asks for options; a look ledger kept as a wiki page), `borrowing.md` (borrow a mechanism,
  never the expression; the remake test), `colour-type.md` (colour derived in oklch, chroma by area, ten type
  pairings, the overused faces) and `materials.md` (hero material first; `image_generate`, then Wikimedia Commons with
  credit, then saying what is missing; never emoji or grey blocks). No skill description changed. Only upstream's
  LICENSE is copied; the README lists each file's sources. Nothing to sync.
  The style catalogue (PP-546; the owner's choice of the full 92 and the overview sheets): `styles.md` rewrites
  upstream's `design-styles.md` in English, numbered as its sheets (W01–W20 web, P01–P20 slides, I01–I20 infographics,
  A01–A12 app, E01–E12 East Asian, X01–X08 carousel): what each is known from and for, its one mechanism, cues, how to
  build it, the share plain HTML carries, fonts, the `design-system` systems that match, and what to avoid;
  `directions.md`'s random pick draws `S % N + 1` from the medium's section and from East Asian. The seven sheets are in
  `design-artifact/assets/sheets/` (1,231,809 bytes of JPEG, about as much in `runtime.bin`, which gzip cannot shrink),
  for Pi to `read`. Six are upstream's as they are (renders of its MIT specimens); the carousel sheet was rendered again
  on the devbox with upstream's `build_specimens.py` after each PolyForm Shield bird sticker was replaced by a flat
  silhouette of its size and muted colour, so none of their pixels ship. The 92 per-style specimens (about 12 MB) are
  left out.
- **Design & video** (`extensions/design.ts`, PP-247; owner's decision of 2026-10-29): the built-in extension that
  owns all of the above, so the owner can drop it in one switch (Settings › Extensions, or `extensions.design.ts` with
  `setting_change`). On by default. While on, `PocketApp.builtInSkills()` adds `DESIGN_SKILLS` (`src/design/skills/`,
  `third_party/open-design/skills/`, `third_party/motion-video-kit/skills/`, `third_party/heydamir-unslop/skills/`: 13
  skills) after Effective HTML's; the `design.default` setting is listed; the module's `design_system` section names the default; the menu shows Design
  system (`pocket-design` among `hello`'s extensions). Off: none of them, so sessions carry none of the 13
  descriptions, and `setDesignSystem` and `GET /api/design-systems` answer 409. The prompt's skills cache keys on the
  app's skill folders (`host.builtInSkills()`), so the switch shows from the next request, not after its 30 s: a running
  session gets the new list as a later system message (its first stays earlier in its context, as Pi Durable keeps them;
  `test/skills.test.ts`, PP-324). The
  person's design systems and the chosen id stay on disk while it is off.
- **Formal checks** (`extensions/formal.ts`, `formal-checks.ts`, PP-316; owner's decisions of 2026-11-01 after research
  PP-301/PP-302, wiki `resources/statechart-and-pstack-research`): pstack's `statechart` skill (cursor/plugins
  `pstack/skills/statechart/`, MIT, Lauren Tan) at `0b46ec3` (pstack 0.15.46, PP-549; first at `ae5650f`), copied by
  `scripts/sync-statechart.ts` into `third_party/pstack-statechart/skills/statechart/` (SKILL.md,
  references/render.md, scripts/ without test/), with statechart-art's four boba models (MIT, Kevin T. Ngo, at
  `09c959c`: order, day, counter, bug, each with the chart and report /statechart wrote) as `examples/`. The sync
  runs the copied script on each example with TLC (so on a machine with the TLC tool): statechart-art's chart is kept
  where it is byte for byte what this commit writes, and an example marked `redrawn` gets this commit's (day: since
  pstack #1292 an arrow into a parent state ends at its border, and the parent starts at its first child); any other
  difference stops it. A spec that does not parse is exit 2 with SANY's line and column, not a Java stack trace. It checks a TLA+ model with TLC and writes `chart.mmd` (Mermaid, in the
  reader's words), `report.md` (each broken rule with its shortest path) and `tlc.out`; exit 0 holds, 1 a rule breaks,
  2 an error. Needs Node 22.18+ (or Bun, Deno 2), Java 11+ and tla2tools.jar 1.7.4.
  - **pi-phone's changes** to SKILL.md: one marked note (run only where `TLA2TOOLS` is set, a machine with the TLC
    tool or the server edition; never install Java or TLC, never mise; `sh` the script; exit 1 is a broken rule
    reported with its numbered path; show `chart.mmd` as a mermaid block, which the app draws with the marks above;
    render.md only for an SVG file asked for; on the phone an unchecked chart only, said so, with no marks, and an offer
    to check it on a machine; where the examples are), and `disable-model-invocation` dropped so Pi may pick it.
  - **The extension**, on by default, a switch like any (Settings › Extensions, `extensions.formal.ts` with
    `setting_change`). While on, `builtInSkills()` adds `FORMAL_SKILLS` (phone and server sessions), and sessions on a
    machine with the TLC tool list the copy the tool put there (`ToolSpec.skillsModule`, checked in `machineSkills`).
    Off: no session lists it (a session's skills section is made with its first prompt, so a running session keeps
    what it had, as with Design & video). It adds no tool and no prompt section.
  - **Not done**: pstack's other skills (Cursor's Task API and models), a mode from chart to TLA+ skeleton (not in
    upstream's commit), a machine-tools install tool for Pi (Install tools is the owner's, in Settings › Machines).
    Twelve of pstack's other skills came later, as the pstack commands below (PP-550).
- **pstack commands** (`extensions/pstack.ts`, `pstack.ts`, PP-550; owner's decisions of 2026-11-21 after research
  PP-541, interview e4JC4GXj, wiki `resources/pstack-update-2026-11`): thirteen pstack skills at `0b46ec3`
  (interrogate, blast-radius, ketchup, ketchup-video (PP-551), reflect, correct, why, how, bro, in-your-own-words,
  create-formal-verification-skill, unslop as `unslop-writing`, teach) in `third_party/pstack/skills/`, copied by
  `scripts/sync-pstack.ts`. The script applies `third_party/pstack/pi-phone.patch`, which must apply cleanly, so a
  newer upstream it does not fit is adapted again by hand (`--write-patch`).
  - **Bundled, not in the library** (the owner's choice over library first): they update with the app, and the
    extension switch turns them all on or off.
  - **Slash commands only.** Each keeps `disable-model-invocation: true`. Pi's `formatSkillsForPrompt` leaves such a
    skill out of the skills section, and `skillCommands` still lists it. So the prompt with the extension on is the
    prompt with it off, character for character (`test/pstack.test.ts`, measured on from the default, then off),
    and `test/prompt-budget.test.ts` measures with it on (it asserts so) and is unchanged. The prompt is at its
    85,000 limit.
  - **Adapted, each part marked** (`<!-- pi-phone: adapted|added -->` … `<!-- /pi-phone -->`; the test fails on an
    unmarked added line). Cursor's Task tool, AskQuestion, arena and its model slugs become `subagent`, `interview`,
    `models` and the board, wiki, session and library tools.
    - `/interrogate` asks the owner on one `interview` card which ready models to use: each ticked model approves one
      adversary, and Pi spawns on those only, never swapping one in. Each adversary gets a git worktree beside the repo
      with the uncommitted changes copied in. The subagent tool has no worktree of its own, and its `model` is passed
      only when the person asks, which the card is. A finding survives only when Pi's rerun of its command fails.
    - pstack's `worker.md` rules (minus the pull request lines) go only into the briefs `/interrogate` and `/how` give
      subagents. The system prompt stays as it is.
    - `/ketchup` puts the calls waiting on the owner on an async `interview` card. `/reflect` edits skills through
      `skill_save` (the owner's card), never the app's files, and puts facts in the wiki.
    - `unslop` is renamed, as heydamir's `unslop` (Design & video) is the UI skill of that name.
    - `/ketchup-video` (PP-551) is narrated: pstack's is silent. Each slide's subtitle is its spoken line, one
      `audio_speak` file per slide, and a slide holds at least its line plus half a second. The video is rendered with
      the HyperFrames machine tool on a machine. The voice is laid in with ffmpeg (`adelay`, `amix`) and muxed as AAC,
      so it does not depend on HyperFrames' audio. Before any voice or render, one `interview` card (Render or Not
      now) gives the machine, the slides and length, the voice's length, the render's time and the model's own time.
      Nothing is made before Render. The mp4 comes back to `videos/` and is embedded as Markdown.
  - **The extension**, on by default (the owner's choice of 2026-11-21, interview cUcyv9eu, PP-551; built off at
    first, PP-550), a switch like any (`extensions.pstack.ts`): `reload.ts` leaves it out of `OFF_BY_DEFAULT`. While it is on, `builtInSkills()` adds `PSTACK_SKILLS` for phone and server
    sessions. They are not copied to machines.
  - **Not done**: `/tdd` (not chosen), arena, swarm and the other skills.
- **Videos in replies** (`web/ui.js`, PP-551): the Markdown renderer turns an image whose path is a session's mp4, webm
  or mov (`![alt](videos/clip.mp4)`, which `imageSource` makes `api/c/<id>/file?path=…`) into the chat's video
  player, `figure.made-video.md-video` with the alt text as its caption. It plays through the video route
  (`api/c/<id>/video`, PP-298), which answers ranges, here or on the session's machine. The element is built after
  the sanitizer, which still forbids `video` in Markdown's own HTML. Other images stay images. Checked in
  `test/videos-ui.test.ts` at 390, 1280 and 1920 px.
- **Extension builder** (`extensions/extension-builder.ts`, `extension-builder.ts`, PP-367; owner's decisions of
  2026-11-03 after research PP-365, wiki `resources/deepseek-harness-creator-mode-research`): Pi makes a drop-in from
  a chat request. A built-in extension like Formal checks, **on by default** (the owner's choice), a switch like any
  (Settings › Extensions, `extensions.extension-builder.ts` with `setting_change`); while on, `builtInSkills()` adds
  `BUILDER_SKILLS` (`src/extension-builder/skills/`), off no session lists it, nor its tool. No prompt section.
  - **The skill** `extension-builder` (SKILL.md under 8 KB; `references/` server-part, browser-part, practices,
    verify): when a drop-in is the answer (not a setting, a theme, an artifact or an OpenUI answer); deliver a small
    working version first from a template in the session folder (`<cwd>/<name>/`), check it, `extension_install` the
    folder (the owner's card; it lands off), the owner turns it on (or `setting_change`, a card), look at it with
    `screenshot` of `http://127.0.0.1:8787/?page=<module>:<id>` at 390, 1280 and 1920 px, fix the same files, report what
    was not checked; never a mock preview. The rules: no secrets in chat (`host.ask`, Secrets), never write the
    drop-in folder or reach into the app, data in `<data>/extension-data/<name>/` (an update replaces `<name>/`), the
    owner's UI rules (no emoji, `ICONS` names only, `pocket.Choice`/`MultiChoice` never `<select>`, `StateTag`, whole
    pixels on the 4 px grid, sentence case, theme variables, every word through `t()` with the drop-in's own `WORDS`
    for vi and zh-CN, since the app's catalog has only its own words), one operation two callers (page and tool on the
    same server function, `web.send` after a change), erasable TypeScript without `any`.
  - **Templates**, each a real drop-in (`test/extension-builder.test.ts` loads every one; `-ui.test.ts` draws them):
    `zone-time` (one read-only tool), `focus-timer` (rail button with a badge and a page, browser only),
    `snippets` (menu row and launcher action to a sheet, `localStorage`, `pocket.compose`), `checklist` (routes and
    two tools on the same functions, `web.send`, a folder client with `pocket.style`, `pocket.toolCall`). Server
    parts type `host` and `web` with small local types (pi-phone ships no `_pocket.d.ts`); `tsc` checks them, as they
    are under `src/`.
  - **`scripts/check.mjs`** (in the skill): reads a drop-in folder, never runs it: one top `<name>.ts`, Node's
    `stripTypeScriptTypes` (erasable only) then `--check` as a module, no `any`, `pocketApi = 2`, tool names against
    `BUILT_IN_TOOLS` and icons against `ICONS` (read from the app's own `reload.ts` and `ui.js`, so they stay in step),
    `web.client` entries present, no emoji or dingbats, no `<select>`, no part pixels; own colours are a note.
  - `pocket.MultiChoice` (`web/ui.js`'s) is given to browser parts beside `Choice`, an addition: API version stays 2.
  - **`extension_inspect`** (PP-368, `extension-inspect.ts`, the module's one tool): read-only, in plan mode's
    `ALWAYS_ALLOWED` and `BUILT_IN_TOOLS`, deferred (loaded with `tool_search`, as `extension_install` is). Without a
    name: the kinds a browser part adds and `pocket`'s members (parsed from `web/extension-ui.js`: `KINDS` and the
    object `pocketFor` freezes), the icons (`ICONS` in `web/ui.js`), the theme's variables (`web/style.css` `:root`),
    read once (the files change only with an update); the names a drop-in may not take (`loader.builtInToolNames()`,
    the same set `#checkNames` refuses by, the built-in module files, `pocket-*`); tools other drop-ins have; for the
    owner, each drop-in's state in a word. With a module's name, the owner's (errors can name the server's folders):
    its files by name and size (`<name>.*` and `<name>/`, never contents), on or off, loaded or refused or failed with
    the loader's words, what it installed (tools marked read-only, sections, hooks, wraps, routes, its browser part's
    access, commands), and what tabs reported. Reported through `PocketHost.extensionModules`.
  - **Browser reports**: `web/extension-ui.js` posts `POST /api/extensions/browser-reports` (`{ module, url, state,
    … }`, anyone the part loads for): a drop-in's browser part (hello's `ui` entry has `dropIn: true`) its `adds` (ids
    per kind) once ready; every module its failure (`failed to load`, `was stopped`, or `failed to draw` from the
    `Guard` around its page or sheet, with the title). `ExtensionWebs.report` keeps the newest of each state per module
    in memory, only when `url` is the version served now (a tab not yet reloaded is dropped, `kept: false`); ids
    checked, errors cut to 1000 characters, gone with the module. A report that cannot be sent goes to the console.
  - **Attribution**: DeepSeek Harness's `cordis-plugin-development` (MIT, at `ce7073d`): its MIT `LICENSE` and a
    README of what was adapted in `third_party/deepseek-harness/` (SKILL.md's loop, `practices.md` from its practices
    and user-actions, `verify.md` from its verification); the rest is pi-phone's own.
  - **The Creator flow** (PP-369; owner's decisions of 2026-11-03 on the mockup pp366-mockup frames 1–3; after
    DeepSeek Harness's background Creator, `creation-recommendations`: shape only, no code). `creator.ts` (tools and
    routes, in this module, so off with it), `made-drop-ins.ts` (names, checks, versions), `web/made-card.js` (cards).
    - **Rights**: a made drop-in gets the same host and rights as any drop-in (the owner's choice: no limited host).
      Safety is the owner's cards (Make it, Install, Undo/Restore when Pi asks), the install landing switched off, and
      only the owner switching it on. The first card says so.
    - **Names**: `made-<name>` (`MADE_NAME`: lowercase, digits, single hyphens, up to 40 after the prefix). The prefix
      is reserved: `PocketApp.installDropIn` refuses it unless `creator` (so `extension_install` and the upload refuse
      it), and a name a module already has (built-in, drop-in, or a clash) is refused unless the Creator made it
      (`made.json` there): then it is that drop-in's next version.
    - **1. Card**: `extension_create` (name, title, brief, places from `MADE_PLACES`), owner only, from a phone session;
      approval `form: { type: "creator", module, title, brief, places, next }` (`CreatorCard`: Make it / Not now; Allow
      is the owner's in `answerApproval`). Not now: nothing is written.
    - **2. Subagent**: on Make it, the scratch folder `<session cwd>/.made/made-<name>/` (a next version whose folder is
      gone starts from the installed version's files), `made.json` saved (`phase: "writing"`, `build.n`), then
      `api.executeTool("subagent", spawn | send)` as a nested call: the session's subagent machinery, its subagents'
      model setting and reports. `subagentTask` gives it the brief, places, the skill's path, the folder, the file
      rules and limits, the check command, and the ending line `READY made-<name>: <note>` or `NOT READY …: <why>`.
      Its report reaches Pi as any subagent's; Pi then calls `extension_made install` (the tools' text and the skill
      say so). Pi, not the server, carries the flow from report to install: no new durable task.
    - **3. Checks** (`checkMade`, running none of its code): `packageFromPath` (no links, no `..`, one module at the top),
      the module is `made-<name>.ts`, nothing left out (only the module, its `.js`, its folder), at most
      `MADE_MAX_BYTES` 1 MB and `MADE_MAX_FILES` 200, no `defineTool` name among `builtInToolNames()`, and the skill's
      `scripts/check.mjs` (its `problem:` lines; `note:` lines kept as notes). `parseReady` reads the subagent's last
      answer (`host.lastAnswer`) first.
    - **4. Install**: the `extension` card (the same as `extension_install`'s, from the scratch folder), then
      `installDropIn(..., { creator: true })` (lands off), then the version kept. Switch it on: the progress card's
      button posts `/api/extensions/<file>` (owner's), as Settings does; `setting_change` too. `extension_made
      checked` (needs it on) records Pi's look at 390, 1280 and 1920 px (PP-426).
    - **5. Progress card**: `MadeCard` under the activity group of the `extension_create` call (outside the group, so
      folding does not hide it), from `GET /api/x/extension-builder/made/<name>` and the module's `made` events
      (`web.send` on every change; a browser part `extension-builder-web/` exists for that, and names the tools'
      calls), refetched when hello's `ui` changes (a module switched). Five steps (written, checks, installed off,
      waiting for you to switch it on, checked in the app), each done, now, to come or failed; Switch it on; Open the
      subagent; once on or checked, the versions with Keep, Undo, Restore… (Undo and Restore ask inline first).
    - **6. Versions**: `<data>/extensions/.versions/made-<name>/<n>/files/` + `version.json` (n, time, one-line note,
      size), and `made.json` (the state; `current`). Every installed version is kept, newest 20 (the installed one
      always). Undo installs the newest before `current`, or, from the first, `PocketApp.removeDropIn` (off, then
      `removeModule`) with `current: null` and the versions kept; Restore installs a kept one; both land off. Routes
      `POST made/<name>/keep|undo|restore` are the owner's buttons; `extension_made undo|restore` ask on a card
      (Allow is the owner's). Settings › Extensions shows `MadeList` (every made drop-in, removed ones too).
    - **7. No setting** beyond the module switch: every step that changes the app already waits for the owner, and
      turning the Extension builder off removes the tools, the routes and the cards' data together.
    - Tests: `test/creator.test.ts` (names, ready line, checks, versions, the flow with cards, the reserved prefix),
      `test/creator-ui.test.ts` (Chrome at 390 and 1280 px, screenshots with `PHONE_SHOTS`).
    - **`/make <what>`** (PP-428, `src/server/creator-commands.ts`): expanded in `submit` as `/review` is, after a
      prompt template of the name (which wins): the command as typed, then a `<make-request>` (read the skill, call
      `extension_create`, go on as it says) the transcript hides (`COMMAND_REQUEST` in `web/transcript.js`). The words
      come with the message only, so a new session's prompt does not grow. Builder off: 409; nothing after it: 400. In
      the "/" list (`web/commands.js`) for the owner while the module is on; alone, its `run` answers `{ fill }` and the
      composer leaves `/make ` in the box with an example notice, sending nothing. Tests:
      `test/creator-commands.test.ts`, `test/creator-commands-ui.test.ts`.
- **Machine tools** (`src/server/machine-tools.ts`; owner's decisions of 2026-10-18): command-line programs run where
  bash runs, which in a session on a machine is the machine, so OfficeCLI, ripgrep, and fd are installed there.
  - **Catalog** (`TOOLS`): OfficeCLI 1.0.157 (upstream's builds for linux/darwin x64 and arm64, the fork's NativeAOT
    build for Termux on Android), ripgrep 15.2.0 and fd 10.5.0 (static musl builds for Linux and Android, and macOS),
    each pinned with its sha256 (OfficeCLI's and rg's from their releases; fd publishes none, so the files'). rg and fd
    are offered only when the machine has none of its own. **Windows** (2026-10-19): the projects' own Windows builds
    (OfficeCLI's `.exe`, rg's and fd's `.zip`s, x64 and arm64), installed by the same script in Git Bash (curl, sha256sum,
    `unzip -p` for a zip); a program keeps its `.exe`, and the wrapper execs it by its drive path (`C:/Users/…`).
    **Computer use (ocu)** (PP-177, `OCU_TOOL`): our fork's release v1.1.2-pp.3 of open-computer-use
    (picassio/open-computer-use: password fields marked `[password]` and typing into them refused unless the call says
    `allow_password_input: true`, which pi-phone sends only for the owner's take-over input and a saved secret by name;
    since pp.3 (PP-270) snapshot ids and stale_ref, element states, covered parts of a window blacked out, `headed` for
    input at a point, and an `Error:` line, used as **ocu 1.1.2-pp.3** below), linux-x64,
    linux-arm64 and windows-x64, pinned to the release's SHA256SUMS; command `ocu`; `desktop: true` puts "needs a
    desktop session on Linux" beside it in every list. Computer control (`computer-control.ts`) runs `ocu mcp`.
    **Computer use driver** (PP-690, `CU_DRIVER_TOOL`, `cu-driver`, `optIn`, `desktop`; computer control on Windows and
    macOS runs on it since PP-692 and names it when missing; Linux's stays on ocu until it moves):
    badlogic's pi-roam-computer-use drivers (MIT), built and released by our fork's GitHub Actions
    (picassio/pi-roam-computer-use, a GitHub fork of badlogic's: our changes reach `main` by small pull requests and
    upstream is merged, never rebased on; PI-PHONE.md there lists each patch with its commits, why, and whether it went
    upstream, and how to take upstream (merge or Sync fork, then raise tags and SHA-256). Tags
    `driver-windows-v<n>-pp.<m>`, `driver-v<n>-pp.<m>` for macOS, `driver-linux-v<n>` (pi-phone's own, no `-pp`), each published as a
    pre-release with its `.sha256` after CI's fmt, clippy, tests and the built driver's hello check; its notes name the
    upstream tag (the tag without `-pp.<m>`) and that tag's commit. A weekly workflow (`pi-phone-upstream.yml`) opens or
    updates one issue "Sync upstream" when upstream has commits or a newest driver tag not merged, or merged and not
    released; it never merges). The macOS build holds up nothing: CI builds it only when run by hand, and it and the
    macOS release are `continue-on-error`, as GitHub's macOS runners may never come for the fork and there is no Mac yet. windows-x64 (and arm64, the x64 build emulated), darwin (one universal file),
    and linux-x64 and linux-arm64 (`driver-linux-v1`, PP-693: our Rust driver, static musl, AT-SPI over D-Bus and X11;
    started over SSH it finds the user's desktop by the newest process of the same user with a DISPLAY, so ocu's Xvfb
    sandboxes work as they are; Wayland is refused, saying so), each asset with its own tag in `says`; `version`
    (`pp.2` since the Linux builds) names the set and rises when any changes, so every machine installs it again. Fork patch: the
    Windows driver answers `apps`, `tree` and `screenshot` while locked, marked `locked: true`, and refuses acting (the
    owner's decision of 2026-12-27; upstream refuses all but status). `pinnedStart`: the wrapper checks the sha256
    before every start (exit 97, "install it again", when the file changed); on Windows it is a PowerShell given as
    `-EncodedCommand` (no quoting between Git Bash and Windows) that opens the file read-only and share-read, checks it,
    starts it with the same input and output and closes the file once it runs, as the plugin does; arguments go in
    `PI_PHONE_TOOL_ARGS`. On Windows over SSH the driver itself enters the signed-in desktop (a trigger-less task, run
    once and deleted, joined by two named pipes): no task, bridge or token of pi-phone's. `hello`: the install's last
    step starts it without input and wants its hello frame's JSON with `"version"` equal to `says` (the last line, shown
    on the card), instead of `--version`, which the driver refuses.
    **ffmpeg and HyperFrames** (PP-246, 2026-10-29), both `optIn` (listed, not ticked: big). `FFMPEG_TOOL` 9.0.2:
    ffmpeg and ffprobe, static GPL builds, `onlyIfMissing`; Linux and Windows (x64, arm64) from BtbN's FFmpeg-Builds
    (GPLv3, the 9.0 branch at n9.0.2-17, the month-end autobuild of 2026-09-30, which BtbN keeps two years; sums from
    its checksums.sha256; a `.tar.xz`, so the machine needs xz), macOS from Martin Riedl's 9.0.2 release builds (signed;
    `--enable-nonfree`, so not ours to pass on: each machine downloads its own; sums from his `.sha256` files, one zip
    per program). An asset's `more` names further programs (ffprobe), each with its wrapper, from the same download or
    one of its own (`from`); a tar's members come out in one `tar -x`. `versionArg: "-version"`. Android has none.
    `HYPERFRAMES_TOOL` 0.8.216 (HeyGen, Apache-2.0), Linux and macOS: an npm app (`npm`), its download Node 24.22.2 LTS
    (nodejs.org, SHASUMS256.txt) unpacked whole; `third_party/hyperframes/` holds a package.json naming hyperframes
    exactly and its package-lock.json (every package pinned with its sha512 integrity), copied to `<version>/app/` before
    the script, which runs that Node's npm: `npm ci --ignore-scripts --omit=dev` with a throwaway cache. HyperFrames
    needs no install script (esbuild's only checks its binary). `needs: ["chrome", "ffmpeg"]`: `install` puts them first
    when they are not installed at their versions, even where the machine has its own (HyperFrames wants the headless
    shell, whose BeginFrame capture is deterministic); a tool whose needs failed is not tried. The wrapper sets
    `HYPERFRAMES_NO_TELEMETRY=1`, `DO_NOT_TRACK=1` (its PostHog telemetry), `HYPERFRAMES_NO_UPDATE_CHECK`,
    `HYPERFRAMES_NO_AUTO_INSTALL`, `HYPERFRAMES_NO_OPTIONAL_INSTALL`, `HYPERFRAMES_SKIP_SKILLS` (no self-updates or
    installs at run time: a feature needing an optional package fails, naming it), and (`envCommands`)
    `HYPERFRAMES_BROWSER_PATH`, `HYPERFRAMES_FFMPEG_PATH`, `HYPERFRAMES_FFPROBE_PATH` at pi-phone's wrappers in the
    tools' bin. Checked on devbox-01 (2026-10-29): a 5 s 1080p30 render in 10 s, BeginFrame capture; tcpdump saw
    no PostHog name or address, only cdn.jsdelivr.net (the composition's GSAP) and Google Fonts (HyperFrames' font
    localization). Windows is left out: untried, and its Chrome would be a wrapper Node cannot spawn.
    **TLC** (PP-316, `TLC_TOOL` 1.7.4, `optIn`, ~165 MB): Eclipse Temurin's JRE 21.0.13+9 (the release's `.sha256.txt`
    sums), unpacked `whole`, its `bin/java` the program (`Contents/Home/bin/java` on macOS, `java.exe` on Windows), and
    tla2tools.jar 1.7.4 as a `files` entry (a download of every platform, checked with the others before anything is
    kept, then `<version>/tla2tools.jar`; the sum is the one the skill's own `run.ts` pins). `args` puts
    `-XX:+UseParallelGC -cp {dir}/tla2tools.jar tlc2.TLC` before the caller's, so `tlc` runs TLC. `sessionEnv` gives
    bash in sessions there `TLA2TOOLS` (the jar) and `JAVA` (the program) while the machine has this version
    (`sessionEnvOf`, exported by `prepare` in `app.ts` after PATH), which the statechart skill's script uses instead of
    mise. Its `skills` are the statechart skill, listed while Formal checks is on (`skillsModule`). Linux x64 and arm64,
    macOS, Windows x64; none for Android (the phone has no Java). Checked on devbox-01 (2026-11-01): the install
    script in 23 s, 161 MB; the four boba models with the session's variables in 3 to 4 s each, Bug exit 1, every chart
    and report the same as statechart-art's.
    **Chrome Remote Desktop** (PP-263, 2026-10-31, `crd.ts`; `CRD_TOOL`, `optIn`, `windowsOnly`, `installer: "crd"`):
    Google's host, so the owner unlocks and sees a Windows machine from their phone: Pi's computer use cannot pass the
    lock screen (the secure desktop takes no UI Automation input), and CRD's host is a service that can. **The one
    exception to the sha256 rule:** Google publishes the MSI at a rolling address (always the newest build), so a pinned
    sum would break with each release; the machine downloads it itself (never passed on by pi-phone) into
    `~/.pi/mobile/crd` and `Get-AuthenticodeSignature` must say `Valid` with a signer subject of `CN=Google LLC` (alone
    or followed by a comma), else the download is deleted and nothing is installed. `msiexec /i … /qn /norestart
    /l*v ~/.pi/mobile/crd/install.log`, with an administrator check first (an elevated token: OpenSSH gives an
    administrator's session one; a non-administrator or a UAC-filtered token is refused, saying so) and msiexec's codes
    named (1603, 1618, 1625, 1925, 740, …). Installed at any version counts as installed (`offered` only when absent).
    Windows x64 and the owner's own machines only (`ChromeRemoteDesktop.supports`); Linux and macOS later. Its scripts
    run with Git Bash through pi-env's daemon and Windows PowerShell by `-EncodedCommand`, as `computer-windows.ts`'s.
    - **Status** (`statusScript`, `parseCrdState`): the product in the Uninstall keys (`Chrome Remote Desktop Host`,
      publisher Google LLC; its version and product code), the `chromoting` service, and
      `%ProgramData%\Google\Chrome Remote Desktop\host.json`. Connected = installed, service Running, config present;
      else installed, not connected; or not installed. Shown on the machine's row (Settings › Machines) and in the
      Install tools list; `computer-windows.ts`'s status line carries it too (`WindowsState.crd`).
    - **Connect** (Google's headless flow): the owner opens https://remotedesktop.google.com/headless (Begin, Next,
      Authorize) and pastes the "Windows (PowerShell)" command into a hidden field, with a PIN typed twice. The server
      takes only `--code` (Google's `4/…`) and `--redirect-url` (https on remotedesktop.google.com alone, a plain
      path, no query: anything else is refused) and runs `remoting_start_host.exe` with `--name=$env:COMPUTERNAME`.
      The code, the redirect and the PIN go to the machine as variables of pi-env's exec (its protocol: on no command
      line), cleared from the environment before the program starts; the PIN goes to its input (it asks twice when
      `--pin` is absent: `start_host_main.cc`), the code and the redirect as its arguments, the only way it takes them
      (so they are on its command line for the seconds it runs; the code works once). Its output and every error have
      the values replaced (`scrub`), on the machine and again on the server; nothing is kept, logged, put in an approval
      or shown to Pi. "OAuth error" means the code expired or was used: the card says to get a new one and stays open.
      Where: on the machine's row (Connect to your Google account) and on Pi's card. **Pi's way in is
      `computer_control setup` with `crd: install | connect | remove`**, not a new tool or an `app_action`: setup is
      already where Pi prepares a Windows machine for computer control (`task`), it asks on cards, and the locked
      screen is found there; an `app_action` cannot carry a form with hidden fields, and a new tool would weigh on
      every prompt. Install and remove cards show what changes (`installPlan`, `removePlan`); connect's card (form
      `crd-connect`) is answered only by the owner, through `POST /api/crd/asks/<id>`, and only once the machine is
      connected (`answerCrdConnect`; a plain Approve is refused).
    - **Remove:** the service stopped, `msiexec /x <product code from the Uninstall key>` (log `remove.log`), and the
      host config files deleted; the machine stays offline in the owner's list at remotedesktop.google.com/access until
      they delete it there. On the row after a confirmation, or Pi's card.
    - **Locked screen:** when `computer_control` (status, or start) finds a Windows desktop locked, Pi is told to ask the
      owner to unlock it with Chrome Remote Desktop from their phone when it is connected, otherwise to offer to set it
      up (`lockedNote`).
  - **Install:** the machine downloads each itself (curl or wget), checks the sha256 (sha256sum or shasum) before
    keeping anything, into `~/.pi/mobile/tools/<tool>/<version>/`, and a wrapper `~/.pi/mobile/tools/bin/<command>`
    (marked `# pi-phone-tool <id> <version>`, written by a quoted heredoc) runs it with what it needs (OfficeCLI: no
    self-update, no self-install; Termux's OpenSSL on Android). Older versions are removed. OfficeCLI's skills are copied
    with it (`<version>/skills/`, a tar from the phone's `third_party/`).
  - **Where it shows:** adding a machine lists the tools, ticked but for the `optIn` ones, under "Install and connect"; after connecting, the
    ticked ones the machine has a build of (and, for rg and fd, has none of) are installed. Pi's `machine_add` card lists
    them too, ticked the same way (`form.tools`, PP-177); Approve sends the ticked ids (`POST /api/approvals/<id>` `{allow, tools}`,
    refused when the card did not offer one), and the tool installs those the machine offers once connected
    (`toolsToInstall`). A tool that fails leaves the machine added and says why. A connected machine has
    Install tools: each tool's state there (installed and its version, the machine's own, not installed, no build),
    offered ones ticked. `GET /api/machines/tools` is the catalog; `POST /api/machines/<id>/tools` the status, or
    `{install: [...]}`. What is installed is kept as `Machine.tools` (machines.json).
  - **Pi's `machine_tools`** (PP-325, deferred, owner only): `status` reads each tool as Install tools does
    (`MachineTools.status`, every connected machine without `machine`) and names the updates; `install`, `update`
    (without tools: every tool there at another version) and `remove` show the owner one card first (`form.type`
    `machine-tools`: the machine, each tool with its version from and to and its size, a need of another marked
    `needed`, a tool another installed one needs noted), and Approve runs what Install tools runs (`MachineTools.install`,
    its needs first, `installScript`; Chrome Remote Desktop by `crd.ts`). Only the owner approves it (`answerApproval`).
    `remove` (`MachineTools.remove`, `removeScript`) deletes the tool's folder and only wrappers marked as that tool's,
    and leaves the machine's own programs alone; Settings has no Remove button for the pinned tools. Each install step
    names itself (`step=`), and the script's EXIT trap prints `Failed while <step> (exit N).` on a failure, which both
    Install tools and the tool show. The environment section (owner's sessions) names `machine_tools` and the updates
    `Machine.tools` shows (`outdatedTools`), for Pi to offer; no setting: the card is the gate. The updates are those of
    the session's first render, kept from its section as shown (`frozenUpdates`, PP-598): an install or update elsewhere
    changed this line in every open owner's session and rewrote its prompt cache; status says what is behind now.
  - **Sessions there:** bash's command gets `PATH="$HOME/.pi/mobile/tools/bin:$PATH"` first (`prepare` in `app.ts`),
    then the installed tools' `sessionEnv` exports (TLC's `TLA2TOOLS` and `JAVA`);
    the environment section names the installed tools (`toolsNote`), with how to render with HyperFrames where it is
    (`hyperframes render <folder> -o <file>.mp4`, check with ffprobe, its own SKILL.md inside the package, never
    `npx hyperframes`); the skills section lists the installed tools' skills at their paths on the machine
    (`machineToolSkills`), which Pi reads there, after the app's own copied there (`machine-skills.ts`). `machine_run`'s description says the tools are in
    `~/.pi/mobile/tools/bin`, not on its PATH.
  - **Tests:** `remote-session.test.ts` serves a tool from a local HTTP server; its sshd runs with `SetEnv HOME=` the
    test's folder, so nothing reaches the real home.
  - **Tests** stand in a script for the binary (`test/officecli.test.ts`); `openApp` turns OfficeCLI off, as on the
    phone the real binary would run.
- **Interactive answers** (Open Intelligent UI): Pi writes a program in OpenUI Lang 1.0, and a frame draws it with
  Open Intelligent UI's component library: layout, inputs bound to `$state`, charts, tables, MapLibre maps with OSRM
  street routes, Wikipedia photos, KaTeX math, SVG, flashcards, 59 `@functions`. It shows in a reply as an
  `openui`-fenced block (rich-block kind `openui`, view "Answer"), or as an artifact of type `openui`.
  - **Source:** `third_party/open-intelligent-ui/`, the library from commit `0321343` (MIT), with its README listing
    what was kept and our two changes, each marked `pi-phone:` in the code.
  - **Build:** `scripts/intelligent-ui.ts` (esbuild, which also runs on Android) builds `src/frames/intelligent-ui.tsx`
    plus the library into `web/vendor/intelligent-ui/`. That is ES modules split so icons, MapLibre and KaTeX load
    on use (about 25 MB, mostly about 5,000 one-icon chunks), the CSS and fonts, and MapLibre's worker as one module.
    It is gitignored, built in CI before the Android install, and `package-runtime.ts` refuses to package without it.
    The dev dependencies (React 19.2.3, `@openuidev/react-lang` 1.0.0, MapLibre 6.14.0, lucide-react 0.562.0, zod
    4.6.6, esbuild 0.28.2) are pinned to the source's lockfile.
  - **Frame:** `/a/openui`, or an `openui` artifact's page (`openUiPage` in `http/artifacts.ts`: the program as
    JSON with `<` escaped), runs under the artifacts' CSP sandbox with an opaque origin. Its files come from
    `/vendor/intelligent-ui/` with `Access-Control-Allow-Origin: *`, which module scripts from an opaque origin need.
    MapLibre's worker is fetched and started from a Blob URL, because a worker cannot start from another origin.
  - **Messages** (the frame and `web/openui.js`'s `OpenUiFrame`; only the parent's or frame's window counts):
    - `iui-ready`, then `iui-program` with the program (null for an artifact, whose page holds it), theme, and the
      state kept for this answer, which the renderer takes as `initialState`;
    - `iui-state`: the renderer's `onStateUpdate` (form fields and `$` bindings). The page keeps it 600 ms after the
      last change, or on leaving, at `PUT /api/c/<id>/answer-state/<key>` (`OpenUiStateDoc` in `openui.ts`, the newest
      200 per conversation, 64 KB each; viewers read, those who steer write). The key is `answerKey`: FNV-1a hashes of the
      program for a block, or of the artifact's address (with its version) for an artifact;
    - `iui-fetch` for `/api/wiki`, `/api/image-search` and `/api/street-route`, which the frame's `fetch` sends to the
      app, which asks `GET /api/openui/<name>` signed in (`src/server/openui.ts`, ported with their caches);
    - `iui-ask`: `@ToAssistant`'s words, with form values and context, submitted as the person's message;
    - `iui-size`: the frame's height.
  - **Guide:** `openui_guide` (`extensions/openui.ts`) returns a pi-phone preface plus their prebuilt system prompt
    (`system-prompt.txt`, about 8,500 tokens), on request. The `interactive_answers` section says when to use it.
  - **Tests:** `test/openui.test.ts` renders the guide's three examples and a map, chart and math program with the
    library in Node (`renderToString`, stylesheets emptied by a plugin), with no errors.
- **Pages kept from artifacts** (PP-370; the owner's mockup pp366-mockup, frames 4 and 5): **Keep as a page** on an
  artifact's card in the chat and in the viewer puts the artifact on the person's rail as a page of their own.
  - **Data:** `KeptPagesDoc` (`pocket.kept-pages`, session scope), `{ users: { <userId>: [{ conversation, artifact }] } }`
    in rail order, at most 24 each (`src/server/kept-pages.ts`). The list a person gets is worked out each time: a page
    shows only while its session exists, they can see it (`canSee`, so a person invited to one session, or the server
    edition's shared accounts, never get another's), and the artifact is there; with its newest version, title and type.
    It reaches their tabs in `hello` (`keptPages`) and a `kept-pages` event, sent when their list commits and when an
    `ArtifactsDoc` they keep a page of changes, so a page loads its new version (its frame's address names the version).
  - **On or off:** `artifacts.pages` (config `artifactPages`, on when absent), the owner's, in Settings › Pages and with
    `setting_change`. Off, every list is empty and keeping is refused (409); the lists stay, and come back when it is on.
  - **Routes:** `GET/POST /api/kept-pages` (keep or remove, `{ conversation, artifact, kept }`, explicit, never a toggle),
    `POST /api/kept-pages/order` (every kept page, each once), `PUT /api/kept-pages/on` (the owner's).
  - **Pi:** `app_action pages.keep` (session, artifact, kept on/off) and `pages.order`, each after the person's card,
    for the person it works for (`owner: false`); their answers list that person's pages. No tool of its own.
  - **The page** (`web/pages.js`): the page slot's module `kept` (as the gateway's `gateway`), drawn in the conversation's
    place with the board's header (title, session and version, *Remove from the rail*, Close; Esc and Back close). The
    frame is the viewer's: `/a/<conversation>/<id>/<version>` with the artifacts' CSP and the same `sandbox` (no
    `allow-same-origin`), so it has no cookies and no way into the app. An `openui` artifact draws in `OpenUiFrame`, its
    `@ToAssistant` going into the message box (`ask`) and its state kept in the artifact's conversation.
  - **Bridge:** the frame's only message is `{ type: "pi-compose", text }` (from its own window, text up to 20,000
    characters): the page closes and the text goes into the message box of the session the person is in
    (`insertIntoComposer`, as `pocket.compose`); with no session open it says so and nothing happens. The artifact viewer
    takes the same message. The artifact tool's prompt section says how.
  - **Rail:** `keptPageRailItems` after the extensions' buttons, the `artifact` line icon and the title; on a phone, the
    drawer's rail. The rail's tools are one flow (`web/rail.js`, PP-756): the app's, Skills & commands, the extensions'
    and the kept pages, each icon in the 20 px box, nothing in the rail scrolling. As many as fit the rail's height show
    (counted from the rail's height and its other parts' layout sizes, never the flow's own, so there is no layout loop;
    again on each resize), and the rest go behind **More**, whose badge adds theirs up and whose grid of cells (icon over
    name, as many columns as the screen's height needs) opens each as its button would. Settings and you stay; the
    folded rail keeps three tiles' room for its sessions. `test/rail-more-ui.test.ts`. **Settings › Pages** (Menu › App › Pages): on or off for the owner, then the person's pages with up,
    down and *Remove from the rail*.
  - **Tests:** `test/kept-pages.test.ts` (per person, order, newest version, visibility, removal, off, Pi's actions) and
    `test/kept-pages-ui.test.ts` (Chrome, 390 and 1280 px: keep from the card, the rail, the page, the bridge, removal).
  - **`/page <what>`** (PP-428): expanded as `/make` is, into a `<page-request>`: build it with the artifact tool, fix
    what the layout check finds, then `app_action pages.keep` with the session's number (the person's card is the
    offer). Needs `pocket-artifacts` and `artifacts.pages` on (else 409); shown in the "/" list then; alone, it opens
    Settings › Pages.
- **Inline artifacts** (PP-255, learnt from T3 Code's `html_render`, MIT; UPSTREAM.md): a small HTML page in the chat
  above Pi's reply, in the app's theme, live.
  - **Tool:** no new tool, for the prompt budget (master measured 84,923 of 85,000 characters): `artifact` takes
    `inline: true` (a bare boolean, no description), and the `artifacts` section says when and how (small visuals;
    long pages stay cards; no page background or outer card, fluid width, fixed chart heights, no vh or height:100%;
    colours only as `var()` of shadcn/ui's names, which models know, plus `--success`, `--warning`; local images by
    absolute path; 512 KB), paid for by tightening its other lines: 84,939 after. HTML only; an edit stays inline
    (the latest version's flag is the default). Stored on the version (`ArtifactVersion.inline`), sent in the tab's
    artifacts and in kept pages (`KeptPageView.inline`).
  - **Publish** (`inline-artifact.ts`): at most 512,000 bytes not counting `data:image` URIs (`pageBytes`); images in
    `src=` or `url()` by absolute path (or `file://`; never `//host`) read with the session's env (here or its
    machine), each checked by its bytes (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO magic; an SVG root) and at most 5 MB,
    embedded as data URIs; a missing or non-image file fails the publish naming it; the result at most the artifact
    limit (2,000,000 bytes). Always rendered on publish: at 390 px with the `artifactCheck` hook off, at its three
    widths with it on; each width says `Height at W px: H px` (the layout check's `contentHeight`, reported only on a
    page that sets `__piInline`) and the layout check's notes carry what it threw and logged (the shim's errors).
  - **Served** (`http/artifacts.ts`, `inlinePage`): the bootstrap first in its head (else after its doctype): charset
    and viewport when missing; `<style id="pi-theme">` with Tokyo Night and a light default under
    `prefers-color-scheme`, and the base sheet (html: an 8 px gutter, `background: var(--page, var(--background))`,
    the theme's text, face and size); `PAGE_SHIM` (storage in memory, errors kept); a script: the theme from
    `#pi-theme=<json>` before the first paint (then taken off the address), and in a frame `pi-theme` messages from the
    parent, `pi-size` heights (ResizeObserver on html and body; scrollHeight when it overflows, else html's box;
    `fills` for a page as tall as its frame), http(s) link clicks posted as `pi-open-link`, an Esc the page left alone
    as `pi-escape`. Variable names and values are filtered (`--[a-z0-9-]+`, no `;{}<>`). Same CSP sandbox.
  - **Theme** (`web/page-theme.js`): the app's tokens as the page in front has them (every palette and look, light
    and dark): `--bg`, `--body`, `--card`, `--card-2`, `--raised`, `--accent-fill`, `--accent-ink`, `--muted`,
    `--line`, `--line-strong`, `--focus-ring`, `--ok`, `--warn`, `--err`, `--accent`, `--hl-kw`, `--hl-op` under
    shadcn/ui's names (shadcn's `--accent` is the quiet surface; the brand is `--primary`), charts from the colours
    PP-399 checks for contrast; each resolved by painting one pixel and reading it back, so oklab mixes reach the page
    as `#rrggbb`, which chart libraries read; `--radius`, `--font-sans`, `--font-mono`, `--font-size` as they are. A
    MutationObserver on html's attributes and head's subtree (and the system's light or dark) looks again at the next
    frame and 700 ms later (a theme's @import sheets), and posts only a change.
  - **In the chat** (`web/inline-artifact.js`): under the activity group that published it, as `MadeCard`, so above
    the reply whether the group is open or folded; one per published version still there. A bar (title, zoom 50 to
    200 %, full screen, Open in the viewer; 40 px targets), then the stage (8 px out each side, so the page's words line
    up with the reply's) with the frame: the artifacts' sandbox, `color-scheme` as the theme's (else the frame's
    ground is not transparent), the first address kept (a theme change never reloads it). Height: `useFitHeight`
    (`run-frame.js`) from `pi-size`, 48 to 2400 px, remembered per version for a frame drawn again; a page that grows
    with its frame is held. Zoom is CSS `zoom` on the stage (the page reflows to width / zoom and fits again). Full
    screen is the same element made fixed over the app (nothing reloads); Esc, from the app or the page, comes back.
    Links open with `window.open` (the WebView sends them to the browser) only while the person's activation is live;
    `pi-compose` as from the viewer. The viewer and a kept page give an inline version the theme too (fragment and
    live messages), on its own ground.
  - **Tests:** `test/inline-artifact.test.ts` (flag, edit, images, limits, bootstrap, a card untouched),
    `test/artifact-check.test.ts` (height 216 px and the thrown error, hook on and off, real Chrome),
    `test/inline-artifact-ui.test.ts` (Chrome at 390, 1280, 1920: above the reply, no inner scroll, the accent fill in
    dark and light, live without a reload, zoom, full screen covering the window and Esc from the page, the viewer).
    Prompt-eval scenarios `artifact-inline` and `artifact-card`.
- **Other sessions** (`src/server/session-control.ts`, `extensions/sessions.ts`): the part of PiP that stays, as
  tools in every session: `sessions`, `session_read`, `session_start`, `session_send`, `session_wait`,
  `session_stop`, `approvals` (deny only). They act as the calling session's requester with that person's rights;
  a session never messages or stops itself; messages carry `[via session #N "title"]`; an hourly limit on sends and starts
  per session (the owner's `sessionSendLimit` in config.json, 30 by default or none; a session's own `sendLimit`
  first; the session menu's Other sessions sheet); what is read is fenced as data. Why a run failed is read there
  too (PP-499): the model's context leaves failed answers out, so `session_read` and `session_wait` take the newest
  answer's `errorMessage` from the entries when it failed and no message from people came after it. No panel, no follows, no repository watches.
  - **A subagent made a session, and forks to the end** (PP-697): `session_fork` without `message` forks to the
    newest entry, nothing lost (`commands.forkToEnd`, also `POST c/:id/fork-end` and a subagent's Menu › Make it a
    session, on a sheet that names the title); a session forks so as `fork` does, a subagent (one of `subagentsOf` its
    parent, retired too, not a `/better` helper) through `#split`: an ownerless fork of its conversation, listed with
    `forkedFrom: { id: subagent, entryId }`, in its folder (its own worktree stays nobody's to remove: no `worktree` in
    the meta), on its model, thinking level and tool list, with its library items (session or board pins) pinned to
    the new session and its session's `SystemPromptDoc` copied. `asSessionAgent` (`subagent-runs.ts`) takes what makes
    it a subagent out of `pi.agent`: "You are the subagent …" becomes the session's Instructions for Pi (or none),
    `pocket-subagents` and agent teams are no longer left out, `subagent_step` goes. Its `SubagentsDoc` starts empty
    and no reporter knows it, so it reports to nobody. **While it works it is refused** (the owner's choice between
    refusing and forking the last settled point): its newest entry may be a call without its result, so the card is
    never raised (`checkFork`), and this session forking itself to its end, on that very call, is told to fork before a
    message instead. With `message`, a subagent is refused: it forks to its end only. Who may start a session may do
    it (a guest invited to one session may not), of a subagent of a session they see. What reads its history follows
    `forkedFrom` up to the subagent's session: the purge keeps that session's rows (the fork's `parent` is the subagent,
    owned by it), its removal waits (`stays: "fork"`), the session search counts the new session as its fork, and the
    new session's banner says "From the subagent … of …". `test/subagent-split.test.ts`, `subagent-split-ui.test.ts`.
  In the list, a session whose linked sessions (`linkedFrom`, at any depth) are at work (a run, a limit wait, working
  subagents) shows the working square with "Its linked sessions are working" (PP-337, from pi-pocket 0.28.0;
  `linkedAtWork` in `web/sessions.js`): it waits for their reports. pi-phone has no Priority tab to move it to Working.
  A message marked `[via session #N “title”]` (and no person's own) shows as an agent's card (PP-352, from pi-pocket
  0.28.0; `LinkedMessage` in `transcript.js`, on the subagent report's card): the session's name from the list (or the
  marker's title, for one this person cannot see, without Open), Open, its text as Markdown, folded past 10 lines or
  900 characters at a whole line. The text the model reads is unchanged; a tap opens the message sheet as before.
- **Session search** (PP-588; `src/server/session-index.ts`, `session-search.ts`, tools in `extensions/sessions.ts`,
  deferred): `session_search`, `session_entries`, `session_sketch`, `session_facts`. Owner's decisions (2026-12-05,
  #993): keyword search only, no model (funes was turned down for its local embedding and rerank models), no raw SQL
  from Pi.
  - **Index:** SQLite FTS5 in `<data>/search/sessions.fts.sqlite`, its own file, contentless (`content=''`,
    `contentless_delete=1`, `unicode61 remove_diacritics 2`): words only, no text kept, no images, base64 or thinking.
    A row is one part of an entry (conversation, entry, part, time, kind text/tool_use/tool_result/summary, role
    person/pi/tool, person, tool, folder, size); messages up to 8000 characters, tool arguments and output up to 1000.
    Snippets come from the entry read again (`rowsOfEntry` gives the same rows each time). The key-store guard keeps
    Pi's tools out of the folder.
  - **Build:** `SessionIndexer` reads each conversation through Pi Durable's `conversation.entries` (one page of 48
    entries a batch, from its high-water mark, kept with its rows in one transaction), and writes one transaction here.
    Paced to 20 % of the time when no run goes, 5 % (at least 2 s apart) while Pi works (`indexPace`); it starts a minute
    after the app opens; commits with entries queue their conversation (`#committed`). The most recently active first.
    A pass that ends takes out the rows of conversations no longer known. A lost file (checked each batch) or a corrupt
    one (at open, or an error saying so) is made again from nothing; `pocket.sqlite` is never touched.
  - **Search:** FTS5 `bm25`, the query made of quoted terms (nothing Pi writes is FTS5 syntax); filters by session
    (with its subagents and forks), folder, since/until, from (person, pi, tool, or a person's name), kind. Rights:
    `canSee` for each conversation (a guest's list goes into the query). A search for one session catches it up first
    (5000 entries); the conversations the index has not read are scanned, newest entries first (1500 entries, 40
    conversations at most), and the answer says how far the index is.
  - **Removal for good (PP-573):** `SessionSearch.forgetSessions(ids)` takes the sessions' rows out, with their
    subagents' and every conversation under them; `SessionRemoval` calls it right after its commit. A removal it missed
    (the index could not open) and the rows a start's cleanup purged go at the build's first pass (`#sweep`: every
    conversation the catalogue no longer has); slimmed images need nothing (the index holds no pictures). Going back to
    the cleanup's copy removes the index's folder, so it is built again from the copy.
  - **Output:** fenced in `<session-transcript>` (`defang`), with `Secrets.redact` for the session read and the calling
    one (parts of values too, PP-582); titles too.
  - **Measured** (`scripts/session-index-bench.ts`, on a copy of the owner's 9.6 GB database of 2026-12-04): see PP-588.
- **Total Recall** (PP-651; `src/server/total-recall.ts`, `compaction-citations.ts`, `compaction-tail.ts`, tools in
  `extensions/total-recall.ts`; from pi-pocket 0.34.0's transcript recall, #547 #550 #551 #570 #573). Owner's decisions
  (2026-12-13, 2027-01-01, #993): on by default, recall across providers allowed, a switch for each.
  - **The tools:** `transcript_search` (words in the index above, newest first, in this session's range; `mode:
    "substring"` scans the entries' whole text, 2000 entries or 4 M characters a call, and names the next call when it
    stops) and `transcript_read` (an entry by id, 1 neighbor each side by default, pages of 4000 characters with a
    footer that gives the next offset; a page too small for its header, 80 characters and the footer fails with the
    maxChars that fits). Upstream's limits: 12 hits, 8000 characters a read, 6 calls and 28 000 characters a run.
  - **The range:** the session's own entries and what it inherited as a fork (Pi Durable's lineage, each parent up to
    its fork point), after its last reset (head markers walked back with `findLatestHeadMarker`). Recall results are
    never history; `!!` commands, the prompt and bookkeeping are not shown. Rights: the person the session works for
    must see it. Text fenced in `<session-transcript>`, secrets replaced.
  - **Providers:** with the setting `sessions.crossProviderRecall` off, an entry recorded under another provider (an
    answer's own provider, else the provider of the first answer after it) is withheld; only looked for when the
    session's usage names more than one provider.
  - **Offered after a compaction:** the tools are deferred; a `pi.compaction` entry committed (`#committed`) adds them to
    the conversation's `modelTools` (and to an explicit `tools` list), and the section `total_recall` renders only while
    they are offered, so a session that never compacts pays nothing (prompt budget unchanged).
  - **Citations:** the summarize request (compaction-tail's wrapper) labels each source message `[User e#42]` and asks
    for `[src: e#id]`; the answer keeps only ids it was shown or that the earlier summary cites, which the session still
    sees as sources (`TotalRecall.sources`), at most 5 a line and 60 a summary. Off: the earlier summary's citations
    leave the request and the answer cites nothing. Not taken: upstream's anchors, History index footer, clipped marks.
  - **In the app:** `e#42` in rendered Markdown is a link (`ui.js`, `citeLinks`, outside code and links); a jump to an
    entry the transcript does not hold joins up to 5 pages of earlier history above it, as Find does, and further back
    opens the messages around it in a sheet (`GET /api/c/:id/around?entry=`).
  - **Not taken:** upstream's recall index of controls (edits, provider spans, redactions): pi-phone edits no entries
    and redacts as it reads; PiP; 8280fe391's read-only history controls for worktree sessions (pi-phone's worktrees
    have no such sharing).
- **Pictures as files** (PP-587; `src/server/media-store.ts`, `media-sync.ts`, `media-move.ts`). 6.2 GB of the owner's
  9.6 GB database was base64 images in entries. Owner's decisions (2026-12-05, #993):
  - **New pictures:** an `afterTool` hook (pocket-core, after the others) turns each image part of a tool result into
    a file and a text part `{type: "text", text: "[Image …, kept …]", pocketMedia: {v, sha256, mimeType, bytes, width,
    height, store: "media" | "machine", machine?, machineName?, path?}}` before the result is committed; the owner's
    own pictures go the same way as they are sent (`commands.ts`). A `beforeRequest` hook gives each request its
    pictures back, for that request only (Pi's image guard still shrinks them after). A text part, not an empty image:
    an older build, Pi's summarizer and the session search read one line. Only the app writes `pocketMedia`: the hook
    drops it from parts a tool returned.
  - **Where:** a session on the phone: `<data>/media/<aa>/<sha256>.<ext>`, for good, in backups. A session on a
    machine: on that machine, `~/.pi/mobile/media/…` there, or the file `read` read there while its SHA-256 matches
    (not in `/tmp`, `/var/tmp`, `/dev/shm`, `.cache`). It waits in `<data>/media-outbox/<machine id>/` (backed up, the
    only copy) until `MachineMedia` pushes it over the machine's pi-env connection (`.part`, rename, size checked;
    `sha256sum` there first for a `path`); then it is a file of the phone's cache `<data>/media-cache/` (256 MB, least
    recently used out, not backed up). A machine gone from pi-phone leaves its pictures in `<data>/media`.
  - **Loading:** memory (64 MB) → media folder → outbox → cache → the machine (its media folder, then `path`), every
    file checked by its SHA-256. A machine that does not answer (`Places.reach`, 8 s) is remembered as off for a
    minute: the model gets `[Image on <machine>, which is not connected: …]`, and the transcript's image says so
    (`imageMachines` in the projection).
  - **Route:** `/api/c/:id/image/:entry/:index` as before: rights by session (`visibleEntry`), never a path, hash or
    machine from the browser; a file on a machine is read only when its SHA-256 is the entry's.
  - **Old pictures:** once, in PP-573's cleanup at a start, as a row step after the slimming and before the compaction
    (`ROW_STEPS`, `moveImagesToFiles`): one row at a time found by SQLite, files flushed before the batch's
    transaction (8 MB) that names them, the room checked before each batch (stops there when short). The plan carries
    each session's and subagent's folder (`mediaMovePlan`); others take their owner's or fork parent's.
  - **Menu › Storage** (PP-573's sheet): its line's hint and its top (`web/sheets/storage-use.js`) say the database,
    its copies, the pictures here, the cache, and what waits for each machine, with the push's progress and **Send
    now** (`GET /api/media/usage`, `POST /api/media/push`).
  - **Later cleanups:** the slimming turns a `pocketMedia` part before the head into the same line as an image (what
    it frees is the file's room on the phone); the media step then sweeps the media folder and the outbox of files no
    entry names, once a day old (after a purge, a slimming, or a stopped batch). Files on machines are not swept yet,
    and going back to the copy from before a cleanup finds swept pictures gone (they were before a compaction).
- **Notifications** (`src/server/phone-events.ts`, PiService): a session's run ending (with the end of its answer),
  failing, or waiting for an approval becomes an event; PiService long-polls `GET /api/phone/events` with the owner
  token and posts a notification per session while the app is not in front. Tapping one opens the session
  (`/login?next=/s/<id>`, or `navigate` when the app is up). A `limit` event: a run began to wait 10 minutes or more
  for a provider's limit (once for the wait, Providers' switch).
- **Waiting out provider limits** (PP-135, from pi-pocket 0.21.0; owner's decisions of 2026-10-24): `limits.ts`
  classifies a failed request (status and limit headers from a recording `fetch`, or the text); `limit-gate.ts` wraps
  `models.streamSimple` between `timing.ts` (inside) and the image guard (outside) and waits inside the request, keyed
  by provider id for an account's limit (each account `anthropic~work` waits alone) or `provider/model`. The time is the
  provider's reset, else the account's usage bars (`usage-limits.ts`, a full window's reset), else growing gaps; the
  owner's hours (default 6) are a ceiling only, and a weekly window, billing or a sign-in fails at once. xAI's refusal
  for money (PP-660: "You have either run out of available resources or do not have an active Grok subscription", or an
  API team's "used all available credits or reached its monthly spending limit") is never a rate limit: with the xAI
  sign-in's Weekly bar full it is that plan window's limit with its reset (not waited for, as a weekly window), else it
  fails as it came. xAI's bars are its plan's weekly included usage, read as the Grok Build CLI reads it
  (`cli-chat-proxy.grok.com` `/v1/user`, then `/v1/billing?format=credits` with the sign-in's token and
  `x-xai-token-auth: xai-grok-cli`; undocumented, so another shape is "usage unavailable"). pi-phone never
  switches by itself; side requests (titles, interview helpers, image descriptions) pass `noWait`. **The account card**
  is not a Pi Durable approval (those belong to a tool call, and a request inside a generation phase has none): it is
  derived from the gate's in-memory wait and the other accounts' usage bars, shown in the waiting conversation's root
  session (`limitOffers` in the view), and answered by `POST /api/c/<id>/limit/answer`. It is durable through the
  replay: after a restart the replayed request waits again and the card comes back, unless the answer was given; the
  gate keeps the answers (Wait: `declined`; Move: `moved`, so the replay goes to the new account at once) and the
  long-wait notices sent (`told`) in `provider-limits.json` with the gate. Move sets the waiting conversation's model
  (`conversation.configure`) and sends the same request through the other account's provider id in the same stream;
  a subagent's move sets its root session's model too (the session's own model id under that account). The card
  lists every account that qualifies (same base provider, same model, allowed by the role, signed in, no closed gate,
  every window under 100%; `#qualifies`) in a dropdown (`Choice`, the app's own), each with the use of the window that
  ran out, and one Move for the account picked (the first until another is picked): the
  person's own first, then team accounts (`isTeamAccount`, `~team-` in its id, or registered from the team server),
  marked `team` ("(team)") as they spend the team's subscription, each the emptiest first. The person chooses; the
  answer names the account, which is checked again with fresh usage (`recheckLimitAccount`): refused, the card is made
  again and the refusal says why. The older usage banner over the composer hides while a card is up. The notice's "at HH:MM" is
  in the server's zone (the phone's own for the app's notification) and, for a web push, in the zone the browser told
  when it turned notifications on (`PushSubscriptionRecord.zone`). The team server never waits: `/internal/llm/stream` adds the provider's status and limit headers to an error line
  (`facts`), and the pi-phone marks the failed message with them (`withFacts`) for its gate.
  **Whose a failure is** (PP-568, from pi-pocket #347, #370, #405): a 5xx (not 529) whose text names this
  conversation's own failure (`conversationFailure`: a code such as `previous_response_not_found`, an
  `invalid_request_error` on `previous_response_id`, or those words; never an overload) is `{ type: "request" }`: its
  stream backs off alone (`#retryRequest`, `Waiter.own`: the same steps, 30 minutes and `maxTries`), no gate closes,
  and a gate it held as canary frees the next waiter. A Claude Fable claim, or a Fable 429 that names no shared window
  (`five_hour`, `seven_day`), is the model's; a usage limit through a gateway (`openrouter`, `vercel-ai-gateway`,
  `cloudflare-ai-gateway`) or a `vendor/model` id is the model's. `provider-limits.json` is version 2: a version 1
  account gate of Claude or a gateway is dropped once on load. The hint comes from the error text only, not a copy of
  the 5xx body. The private wait shows (PP-583), in its own words rather than as a limit: `LimitGate.retries()` lists
  the requests napping in `#retryRequest` (`Waiter.own.until`), the room adds `ClientLive.retrying` when no limit's
  wait is there, and the live line says "Retrying after X's server error · next try in …" with Retry now (it pokes
  that nap) and Stop; the peek tile's last line is `{ kind: "retry" }`. The session list shows no limited square for
  it. `test/limits-scope.test.ts`, `test/limit-wait-ui.test.ts` (390 and 1280 px).
- **Windows pages open in Pi's browser** (PP-249: MSAL's sign-in popup on Teams web did nothing, the WebView had no
  multiple windows). A window becomes a tab in front, with `window.opener` kept, and every answer starts with what
  happened: "The page opened a window: <url>; it is tab N now (in front)", "The page tried to open a window: <url>
  (why)", "The window <url> closed itself; tab N, the page that opened it, is in front again" (`#notes`). The page's
  `Page.windowOpen` gives the address and whether a click did it (fired for blocked windows too).
  - **Phone** (`PhoneEngine.asksWindows`): `PiBrowser.java` supports multiple windows; `onCreateWindow` keeps the
    page's `WebViewTransport` message, posts `POST /api/phone/browser-window` {opener, tab, gesture}, and waits for a
    `window` request: `open` makes a fresh tab (same profile, settings, scheme and local-address rules, not loaded:
    the page loads it) and hands it over; refused, the transport gets null and the page's window closes.
    `onCloseWindow` closes the tab. The server finds the window's DevTools target as the one whose `openerId` is the
    opener's (`Target.getTargets` on a second connection to the opener), as its page never loads a marker.
    `SessionEngine.watchWindows` gives the ask to the session owning the opener; the action that clicked waits for
    it (`#settleWindows`, 3 s). The setting `browser.popups` (Settings › Pi's browser, `setting_change`): allow;
    ask: the tool that acted shows the generic approval card (its own name, the address) and `answerWindow` opens or
    refuses (while taken over, the person's own window opens); off: `setJavaScriptCanOpenWindowsAutomatically(false)`
    (window.open without a click returns null) and `onCreateWindow` refuses (with a click the page's window is
    closed at once). The WebView is told the setting with each `tabs`/`open` request and a `popups` request when it
    changes. A WebChromeClient now exists: its dialogs are cancelled, as with none.
  - **Chrome** (a machine's, the server edition's): Chrome opens a window a click opens and blocks one without (no
    setting); a `Page.windowOpen` takes the new tab in at once (`#adoptPopupsOnce`, between actions too), its opener
    from `Target.getTargetInfo`'s `openerId`.
- **Scripts that read the page** (`browser_eval`, PP-244: a brand's computed colours, fonts and spacing; DOM queries).
  `BrowserPage.evaluateIsolated` runs the expression with `Runtime.evaluate` (`returnByValue`, `awaitPromise` when
  asked, `timeout` 10 s and the call's own 11 s) in the main frame's isolated world `pi-eval` (`Page.createIsolatedWorld`):
  it shares the DOM, not the page's JS objects. Before each script, every frame in the page's frame tree (frames of
  other sites are in other processes and out of reach) gets that world made one that only reads, by
  `browser/eval-world.js` (`Runtime.callFunctionOn`, idempotent; also `Page.addScriptToEvaluateOnNewDocument` with the
  world's name for documents to come): `Document.prototype.cookie`, frames' `contentWindow`/`contentDocument`, the
  navigator's members but what it says of the browser, and every window property but a reading allowlist (`KEEP`, the
  language's own, the DOM's node interfaces and reading ones) become accessors that throw "… is not available in
  browser_eval"; on every DOM interface's prototype every setter throws, every method outside a reading allowlist
  (`READS`: querySelectorAll, getAttribute, getPropertyValue, getBoundingClientRect, …) throws, and getters of promises
  the page settles later (`ready`, `finished`, `loaded`, …) throw. So nothing holds a token (cookies, storage, caches,
  cookieStore), nothing sends (fetch, XHR, sockets, beacons, workers, windows, postMessage), no HTML or attribute goes
  in (an `onerror` would run in the page's world, where cookies are), and nothing is left to run later (timers,
  listeners, observers). Kept for detection only: `CanvasRenderingContext2D` (PP-454, a plain interface: its methods
  refuse, and `getContext` is not a read) and `MediaRecorder` (PP-460) as a stand-in that throws "Constructing
  MediaRecorder …" when called or made, with the real prototype (instanceof; `start`, `stop`, `requestData` refuse),
  the prototype's `constructor` pointing back at it, and a static `isTypeSupported` that asks the real one (a
  boolean). No `MediaStream` global, and `captureStream` (canvas, media elements) is not a read, so nothing can be
  recorded; `typeof` still tells whether they exist. Overrides are non-configurable; one that cannot be made is
  answered by name and the script does not run. `input.value`/`valueAsNumber`/`valueAsDate` and `textarea.value` read empty for password fields and for
  fields holding a value the person typed on a card (`cardFills`, passed in each time, kept append-only in the world).
  `location` is unforgeable, so a `javascript:` address set there would run in the page's world (a child frame's, by
  `window[0].location`: Chrome 157 and 158; the world's own `location` does not): the page's scripts are off while the
  script runs (`Emulation.setScriptExecutionDisabled`), which drops such a navigation for good (it is not queued), and a
  dynamic `import()` too. Only then (PP-624): a page's timer or event that comes while they are off is dropped as well,
  so the frames are made so with them on, and only read again (`Page.getFrameTree`, by each frame's `loaderId`) with
  them off, making a frame or a document that came meanwhile so. Not a fully closed box: a plain http navigation (`location.href = …`), or a `postMessage` to a cross-site
  child frame through `window[0]`, still sends what the script read of the page, as Pi could with `browser_open`. The
  answer is the value's JSON with card values taken out (`hideTypedJson`: raw and as escaped in JSON), withheld while a
  short card value shows (PP-228), fenced as the page's, cut at 50,000 characters with a note outside the fence. Secret
  values in it are redacted as in every tool result. Setting `browser.eval` (Settings › Pi's browser › Scripts,
  `setting_change`): on (the default) or off, when the tool refuses naming it. Allowed in plan mode (Pi's browser is).
- **No DevTools command wipes a profile's data** (PP-637; `browser/cdp.ts` `wipeOf`, `WipeRefused`): every command
  pi-phone sends to a browser goes through `Cdp.send`, on every engine (the phone's WebView socket, a machine's
  Chrome, one attached, a page's session, a frame's), and no other file opens a DevTools socket or writes a command
  (`test/cdp-wipe-guard.test.ts` checks the sources). `Cdp.send` refuses, without sending anything, a command that
  deletes stored data: `Storage.*` that clears or deletes (`clearCookies`, `clearDataForOrigin`,
  `clearDataForStorageKey`, shared storage, buckets, trust tokens), `Storage.setCookies` with no cookie,
  `Network.clearBrowserCookies`, `Network.clearBrowserCache`, `Network.deleteCookies` without a name or without a
  site (`url` or `domain`), `DOMStorage.clear`, `IndexedDB.clearObjectStore`, `deleteDatabase` and
  `deleteObjectStoreEntries`, `CacheStorage.deleteCache` and `deleteEntry`, `Target.disposeBrowserContext`. Its error
  says what it would have deleted and that nothing was sent. pi-phone itself sends none of them; a feature that needs
  one must add its own owner card (`risky.ts`) and a way past the guard, as removing a profile's folder
  (machine-engine, webauth's forget) keeps its own owner action. Why: on 2026-12-10 `Storage.clearCookies` and then
  `Storage.setCookies` (to put back the rest) wiped the 220 cookies of Pi's browser's profile on tualh-laptop, for good
  (PP-630). That came from a script of Pi's own that talked to Chrome's DevTools port directly, outside pi-phone: this
  guard does not stop such a script (bash, `pi-ssh`, `machine_run` with node or curl on the port in
  `DevToolsActivePort`), nor a page's own scripts. browser_eval cannot send DevTools commands (its world only reads).
  A single cookie is deleted with `Network.deleteCookies` by name and site, with its `partitionKey` for a partitioned
  one (`cf_clearance`).
- **Frames and shadow roots in Pi's browser** (PP-376; `BrowserPage.#withFrames`): `snapshot.js` walks the document and
  every open shadow root in it (200 at most; `cache.roots`), so web components' controls and text are the page's; a
  control's hit test uses its own root's `elementFromPoint`, and the focus check the deep active element. Other frames:
  those in the page's process come from `Page.getFrameTree`; a Chrome's frames of other sites (out-of-process) are
  attached as they come (`Target.setAutoAttach`, flattened, `waitForDebuggerOnStart`; `Cdp.adopt`),
  each set up before it runs: the local addresses refused there too (`Fetch.enable`, on the phone's rules), its dialogs
  answered, its own such frames attached; one whose setup fails stays paused. No filter: `waitForDebuggerOnStart` holds
  the page's workers too, also those a filter `iframe` keeps from being attached, and those never ran (Chrome 157). The
  Azure portal's blades wait for their workers and went to `/Error/PageLoadTimeout` after 60 s on a full load (PP-516;
  loaded in 3 to 7 s without it). So every target is attached, and each that is not a frame (workers, service workers)
  is let run at once and detached. A read the page does not answer in 30 s (`BrowserPage.answerMs`) says why in words
  (`PageNotAnswering`): the tab busy or held when the browser still answers for it (`Page.getNavigationHistory`, the
  browser's own), else the browser or its link. The phone's WebView keeps every frame in
  the page's process (`BrowserEngine.oopif` false), so its tree has them all. Each read lists the frames (40 at most),
  places each by its element in its parent (`DOM.getFrameOwner`, `DOM.resolveNode`, `OWNER_BOX`: content box, shown),
  composed up to the main frame with the part in view, and runs the same snapshot in the isolated world `pi-read` of
  each frame in view (12 at most). A frame's controls are numbered with its slot (`FRAME_SPAN`: slot × 10,000,000 +
  its number there; the main frame is slot 0, so its numbers did not change), placed in the main view, listed only
  where the frame shows them, and say their frame (`(in a frame: pay.example)`, "an inline frame" for srcdoc); its
  visible text follows the page's under `[In a frame: …]` (3,000 characters each); its page key is kept by slot
  (`frame_keys`) for the act-time check. Acting on one runs the scripts in its frame (`#evaluateAt`; the focus with a
  user gesture, as a frame of another site takes it only so), and its point goes up frame by frame, each frame element
  hit-tested in its parent (`#toMain`): covered or out of view there is stale. Input goes to the page's target, which
  Chrome routes into the frame (a click by its point; `Input.insertText` and keys to the focused frame); a file field or
  chooser is its frame's session's. `browser_text`, `browser_wait`, marks and the card's hides (`areasOf`) search the
  frames too, so a sign-in card or a secret typed into a frame is hidden there as on the page. Not covered:
  browser_eval stays in the main frame (its world makes frames unreachable); dialogs of a frame in the page's process
  answer as before (declined), a frame of another site's through its session.
- **Closed shadow roots in Pi's browser** (PP-638; `BrowserPage.#pierce`, `closedRoots`): Cloudflare Turnstile's
  checkbox is in a closed shadow root of its frame (challenges.cloudflare.com), whose element is in a closed shadow root
  of the page; no script reaches it, so reads listed none. Before each read of a document (the main frame's, each
  frame's in view), DevTools describes it with its shadow roots (`DOM.describeNode`, `depth -1`, `pierce`: no node
  tracked, nothing run in the page), and each closed root (40 at most, nested ones too; a frame's document inside is
  its own read's) is resolved with its host into the world the read runs in (`pi-read`, or the main frame's own without
  stealth) and kept there by host (`window.__piBrowser.closed`, a WeakMap). `snapshot.js` (`cache.rootOf`), the focus
  checks, `ROOTS` (text, marks, options) and selection walk them as open ones. Only documents of at most 3,000 elements
  are described (`MAX_PIERCED_ELEMENTS`): 22,000 (a long Wikipedia article) are 8.5 MB and 0.9 s on devbox-01, 2,700
  (a GitHub repository) 1 MB and 0.1 s. A checkbox or radio made see-through over what the page draws for it, at least
  8×8 (Turnstile's: opacity 0 over its whole label), is listed and clicked as shown (`seeThrough`); one shrunk out of
  sight still goes through its label. The hit guard (`hitGuardScript`) sees a press inside a closed root as its outermost
  host (the event's path stops there for a script outside), so it lets one through when that host is in the path and
  the point is the control's in its own root. With stealth, a control in a frame first read less than 1.5 to 3 s ago is
  clicked after that (`#afterShown`): a hand does not click a widget the moment it shows. Measured on nopecha's
  Cloudflare demo (devbox-01, Chrome 157 headless with stealth, a new profile each run): `browser_click` on the listed
  checkbox gave `cf_clearance` 16 of 16 times, no picture puzzle; without a click, 0 of 2 in 40 s.
- **Drag and drop in Pi's browser** (`browser_drag`, `BrowserPage.drag`, PP-376; as Playwright's `dragTo` in
  Chromium): both points are resolved and hit-tested as a click's (the source again after bringing the target into
  view); an offset (`dx`, `dy`, CSS pixels) must end in the view. With `Input.setInterceptDrags` on, the pointer goes
  down on the source and moves in 12 steps (16 ms apart, `buttons: 1`) and comes up at the end, so pointer-based
  widgets (sliders, sortable lists, maps) see a person's drag. When the page starts an HTML5 drag, Chrome gives its
  data (`Input.dragIntercepted`) instead of starting a system drag, and the remaining steps are `Input.dispatchDragEvent`
  dragEnter/dragOver with that data, then dragOver and drop at the end (dragstart, dragenter, drop with the
  DataTransfer's data, dragend all fire). The read marks `draggable` (an element with `draggable="true"`, a slider:
  `input[type=range]` is now listed as role slider with its value, or a grab/move cursor; such elements are listed as
  clickable too). `browser_run` offers DRAG when the page has something draggable: `drag_target` (what) and
  `drop_target` (any clickable control), `RunPage.drag`. HTML5 drags that start inside a frame of another site are not
  caught by the page's interception (pointer moves still go there).
- **browser_run waits for a click's effect** (`RunPage.settle`, `BrowserPage.quiet`, PP-457): after each CLICK the
  run waits, in the clicked control's frame, until the document has not changed for 300 ms and no combobox or menu
  button that says it is expanded still lacks its options (no option or menu item shows, nor the list it controls),
  3 s at most; then it reads the page the next decision judges. Before, it read the page 50 ms after the click: a
  portal that drew its options 1.2 s later was judged "did not work", clicked again (a second list) and the run ended
  stale. A CLICK the run model picks on a combobox that is open while no option shows is not clicked again (that
  closes it, or opens another list): the step waits the same way and says so ("waited for the options of …, which is
  open"). Every click costs at least the 300 ms of quiet. Measured with a stub run model on the PP-448 fixture with
  1.2 s and 3.6 s delays (test/browser-stale.test.ts); not with the PP-451/453 eval, which runs Jev through
  OpenRouter.
- **The run model for one call** (`runDecider` in `browser/run.ts`, PP-451): browser_run and computer_run take an
  optional `model`, `jev` or `session`, Pi's choice for that call over the owner's setting (`browser.runModel`,
  `browser.sessionRunModel`), with no card on a test site: Jev is cheaper and faster than most session models. On a
  real site the owner decides (PP-456, `run-model-card.ts`, `test-sites.ts`): each step's page goes to the run
  model's provider, so a `model` other than the setting's runs behind `SiteGuardDecider`, which judges every step's
  page and, at the run's first real-site step, asks on a card (`form.type: "run-model"`: the site, the setting's
  model, Pi's, the provider). Approve once: Pi's model for the rest of the run. Deny, or nobody within 5 minutes (a
  schedule): the setting's model from that step on, said in the report (`…, after the owner's card for … on …
  (…)`); this is the owner's answer, not a fallback, and the setting's model failing (Jev without OpenRouter) stops
  the run with why. Decisions already made on a test site stay Pi's model's, charged to it (`usage`, by Jev model).
  Test sites: `isLocalAddress` (localhost, 127/8, ::1, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10), hosts
  under .test, .localhost, .local, .example, .invalid, .internal, file: and about: pages, and the owner's
  `browser.testSites` (hosts or `*.suffix`, at most 30; Settings › Pi's browser › Test sites). An address is judged
  as written, so a machine's own localhost is a test site. computer_run's window (`app:` in its state) is never one:
  its override always asks. Only the owner approves; no `model`, or the setting's own, never asks. `jev` is the setting's
  Jev when it names one, else typesafe/jev-1.14 (the documented default); left out, the setting decides as before.
  `jev` without the OpenRouter sign-in is an error that names Settings › Providers and model `session`, before the
  browser starts; never a quiet switch. The report says who chose (`… by Jev (typesafe/jev-1.14) as Pi asked` / `as the
  setting says`); the run card shows the model only. Jev's cost still goes to Spend (`chargeSession`).
- **Ask before paying, sending, booking or deleting** (`risky.ts`, PP-455, the owner's decision of 2026-11-08):
  before the one action of Pi's that may do one of those, the owner answers a card (`form.type: "risky"`): Approve
  once or Deny. Where: Pi's browser (browser_click, any kind; browser_press Enter or Space on the control in focus;
  browser_type with submit; each CLICK step of browser_run) and computer control (computer_act click, secondary action,
  Enter or Space on the focused element; each step of computer_run). Which control: its name, or for a form's submit
  its submit button's name, holds a word of `RISKY_WORDS` (en and vi whole words, any case; zh anywhere in the name),
  or the form goes to an address with pay, payment, checkout, order, purchase or transfer in its path or query
  (`page.submitOf`, `page.focusedControl`: a button's formaction, the form's action, or the page's own address). Look-
  alikes stay out ("Payment history", "Booking.com"); some safe ones ask ("Send feedback", "Delete filter"): a tap,
  the safe side. The check runs inside the same browser queue slot as the click (`PiBrowser.#mayAct`), or before ocu
  is called (`ComputerControl.act`), and the action's element is still checked to be the one read; `approve` is a
  required parameter of every clicking method, so no path clicks without it. A Deny, nobody answering within 5 minutes
  (`RISKY_WAIT_MS`), or a session that does not work for the owner throws `RiskyRefused`: nothing is done, and a run
  stops `blocked` with that detail. Each action has a card of its own (`risky-<task>-<call>-<n>`); only the owner
  approves (`answerApproval`), anyone who can steer may deny. The run models are told such a step goes to the owner
  (`RISKY_RUN_NOTE` on CLICK). Always on, listed in Settings › Hooks' built-ins with no switch: a switch would be a
  way to pay without asking. Not covered: a frame Pi cannot read that has the focus (Enter there is not checked), a
  computer app whose focus ocu does not name, and phone control (banking and payment apps are refused there already).
- **Key chords in Pi's browser** (`chordOf`, PP-376): `browser_press` takes a key (the named ones, now with Home,
  End, Delete and Space, or one character) after modifiers joined by `+` (Ctrl/Control, Alt/Option, Shift,
  Meta/Cmd/Command/Super/Win; `Ctrl++` is the plus key), sent as DevTools' `modifiers` bits on both events. A letter in
  a chord is the key's own (`a`, `A` with Shift); with Ctrl, Alt or Meta held the key has no text (`rawKeyDown`: a
  shortcut types nothing), and Ctrl/Meta+A also carries the `selectAll` command, as typing's clearing does. Pi's own
  press of a key that types a character (not Enter) is refused while the focus is in a password field
  (`focusedPassword`: the deep active element in the main frame, or, when a frame has the focus, in any frame); the
  panel's keys (the person's own) are not checked.
- **Focus in Pi's browser** (`browser_focus`, `BrowserPage.focus`, PP-376): the control's own `focus()` in its frame (a
  user gesture there, as for typing), checked against the deep active element; one that takes none is an error. The
  read says `focused` on the listed control with the focus: `snapshot.js` gives its own (`focused`) or that a frame
  element has it (`active_frame`); then the frame whose element is the parent's active one (`DOM.describeNode` of the
  active element against `DOM.getFrameOwner`'s node, kept in each frame's box) gives its own, down to 4 levels.
- **Click kinds in Pi's browser** (`browser_click`'s `how`, PP-376; as computer_act's): `double` is two presses and
  releases with `clickCount` 1 then 2 (click, click, dblclick); `right` the right button (`buttons` 2: the page's
  contextmenu); `long` a press held `duration_ms` (300 to 5,000, 800 by default): `Input.dispatchTouchEvent` start and
  end while pages are laid out as a phone's (touch on), the left button held at desktop size. The point is checked as
  a click's. Two touches within Chrome's double-tap time are a double tap to the page.
- **Clicks checked where the page hears them** (PP-447, after session #348424: on a React console whose data loads in
  steps, `browser_click` on a combobox opened another tab and "Match again" hit "Human handoff" below it; Playwright's
  hit target check). The act-time check (`#point`: as read, in view, not covered) ran a DevTools round trip or more
  before the press, which on a machine is long enough for the layout to move. Now `#point` also waits until the
  element's box holds still for a frame (330 ms at most), and `#guarded` puts a hit guard (`hitGuardScript`) in its
  frame (and a guard that stops everything in each frame around it) before the input: a capture listener on the window
  that stops, before the page's listeners, every trusted press, release, touch or context menu event not aimed at the
  element (a release that pointer capture sends elsewhere passes while the point is over the element), and every
  such event and click after a miss; clicks themselves pass otherwise (a label sends its own to its field). When
  nothing reached the element, it is pointed at again, three tries; when it got part of the input, or kept moving,
  the action is refused as stale (the tool answers with the page now) and names what the input would have hit. All
  click kinds and an upload button's click; a hover, a drag and the panel's own input are not guarded. A listener the
  page put on the window's capture phase earlier still runs first.
- **Lists a page draws, options that come late** (PP-448, the same console: auton-ui's FilterSelect is a button with
  role combobox whose options a portal renders at the end of the body, once data comes; `browser_select` said it
  "showed no options"). `#chooseOption` (a combobox, button or listbox without native options) clicks it unless it says
  it is open, then waits for an option to show anywhere in its frame and open shadow roots (`optionsShown`, polled
  every 50 ms, `OPTIONS_WAIT_MS` 3 s: aria-controls is not needed, as portals often lack it), reads the page and picks
  the option by name with a guarded click. No option and no sign it opened (its aria-expanded, unless the page drew
  the control again; a listbox or menu showing) is refused as stale with the page now: it did not open, nothing else
  was clicked.
- **`browser_open` is always a new document** (PP-449, the same console: after its role changed on the server,
  opening the app's address with another #route showed the old role). An address that differs from the page's only in
  its #part (or not at all, with one) is a same-document navigation to Chrome: `Page.navigate` answers without a
  `loaderId`, only the hash changes, and a single-page app keeps its state. Then `navigate` waits for the new address
  (2 s at most; a reload sent before it would load the old one) and sends `Page.reload`, waiting for its load (5 s to
  start). The query changing is a new document already (checked with Chrome 155). bfcache plays no part:
  `Page.navigate` never takes a page from it. The tool's description says so ("Always a fresh load, even for a #part
  change"). The panel's address bar goes through the same `navigate`.
- **Rows clickable by their look that hold buttons** (PP-462, after session #37196: Confluence's database view
  switcher, in a frame of the page, listed only each row's "Reorder" and "more" buttons). Its rows (Atlassian's
  ViewPicker: a ListItem box with the drag handle, then a ViewCard with `cursor: pointer` and a React `onClick`, heard
  on React's root, holding an icon, the name and the "more" button) have no role, no tabindex and no handler of their
  own. `snapshot.js` lists things clickable by their look as the outermost element with the pointer, never one around a
  control, and never one whose parent has the pointer: so the card was left out for its button, and its name for its
  parent. Frames played no part: the snapshot runs with the same rules in each frame's isolated world (another site's
  too, over its own session), checked with the same list in the page, in a frame of the page's site and in one of
  another site. Now a row (the outermost element with the pointer around an element, by its parent's) that holds a
  control and no link has the element holding its words listed, once, named by them: the parent of its first visible
  text node outside its controls, svg, img and role img (an icon's label is an attribute or hidden text, never what
  the row shows; text in a box of a pixel is a screen reader's), if that element holds no control. The row itself is
  still not listed, as a click at its centre may land on its buttons, and the hit guard only lets a click on the part
  through. Build #471 listed the row's first part with a name instead: on the live page that was the layout icon, so
  every row was "Table layout" ("Default view" for the default), and a click on it, next to the drag handle, was
  refused as moved (the press started the row's drag, and the release landed on another node); the fixture now has
  such icons and a drag that draws the icon again on a press. A row with a link is left as it was: the link goes where the row does
  (Trello's cards). The page's listeners are not read: React's are all on its root, so they tell nothing about a row;
  rows with neither pointer nor role stay words. Measured on 14 sites at both sizes (Hacker News, Wikipedia, GitHub,
  MDN, npm, Stack Overflow, YouTube, Amazon, Atlassian, Trello, Booking, Google Maps, X, LinkedIn): the same
  clickable entries before and after.
- **Selecting text in Pi's browser** (`browser_select_text`, `BrowserPage.selectText`, `SELECT_TEXT`, PP-376): in a
  field (input with a selection, textarea) its own selection (`setSelectionRange`, focused): all, a text in its value,
  or characters start to end (clamped). Elsewhere a DOM range set with `setBaseAndExtent` over the visible text nodes
  of the page, or of the control (open shadow roots included): its text matched with any white space between words
  (across elements), the first place in view else the first (scrolled to), or characters by position; a start at a
  node's end begins at the next node, so a selection does not take a block's edge. The page's text first, then each
  frame in view. No clipboard. The answer names Pi's own text and the characters, never the selection's text; a
  password field, a field filled from a card, and a text that is (part of) a card value (3 characters or more) are
  refused, as whether it is found would tell the value.
- **Whole-page pictures** (`browser_screenshot`'s `full_page`, PP-376): a clip of the page from its top, the view's
  width and its scroll height up to `FULL_PAGE_MAX` (4,000 CSS pixels: 8,000 at a phone's two device pixels, the most a
  model takes), with `captureBeyondViewport`. Marks by text or control and the card's hides are found anywhere in that
  part (`areasOf` with `whole`: in the page's coordinates; frames placed with their boxes extended past the view), so
  a value typed on a card below the fold is blacked out too; areas given are in the page's coordinates. Only engines
  with `wholePage` (a Chrome's: the server edition's, a machine's, an attached one): the phone's pictures come from its
  display (PP-114), a view at a time, so it is refused there in words. Not with `index`.
- **Permissions in Pi's browser** (PP-376; `PERMISSION_WATCH`, `PiBrowser.#askedPermissions`, `browser_permission`):
  the location, the camera, the microphone, notifications and reading the clipboard. Every document (main world; a
  frame of another site's session too) wraps `geolocation.getCurrentPosition`/`watchPosition`,
  `mediaDevices.getUserMedia` (camera and/or microphone by its constraints), `Notification.requestPermission` and
  `clipboard.readText`/`read`, noting the name and origin (a frame of the page's own site notes it in the page's list),
  the last ten; the next read takes them (`takePermissions`) and says each was denied, or allowed for that site. A
  Chrome engine (`grantsPermissions`: the server edition's, a machine's, an attached one) answers them as Pi's browser
  says: before `open` loads a site and on each main-frame navigation, `Browser.setPermission` for that origin, denied
  unless the owner allowed it (`camera`, `microphone`, `geolocation`, `notifications`, `clipboard-read`; Chrome refuses
  them on insecure origins, which cannot ask either), so a window-mode Chrome shows no prompt at the machine. The
  owner's allowances are the session's browser's, by origin, until it closes (DevTools' overrides). Setting
  `browser.permissions` (Settings › Pi's browser › Permissions, `setting_change`): deny (the default: Pi is told, and
  may ask with `browser_permission`, which shows a card and grants for the site in front; `allow: false` denies again
  without one) or ask (the tool that acted shows a card per site and permission, as windows do, and an allowed one is
  set at once: the page must ask again). The phone's WebView allows none (its WebChromeClient denies the location,
  and grants no permission request) and has no DevTools override, so there the answer says so and the tool refuses.
  A headless Chrome has no location, camera or microphone: allowed, the page may still get none.
- **Downloads in Pi's browser** (PP-376; `PiBrowser.#takeDownloads`, `BrowserEngine.downloads`): each tab's page has
  `Browser.setDownloadBehavior` `allowAndName` into its engine's folder, events on (for the browser's profile, which is
  pi-phone's own): a `ChromeEngine`'s temporary folder (removed with it), a machine's `~/.pi/mobile/browser/downloads`
  (the launch script makes it; shared by the sessions there). A page's `Page.downloadWillBegin` (its frames' too) says
  which downloads are its; `Browser.downloadProgress` and `Page.downloadProgress` how they go. Before each read, the
  answer waits for the page's downloads (60 s at most): one over `DOWNLOAD_MAX` (25 MB, by its size or what came) is
  cancelled (`Browser.cancelDownload`; one already done is removed unread); a done one is taken from the folder (read,
  then removed: the machine's through `MachineAccess.readFile`, the daemon's `readBinaryFile`) and saved by the app
  (`#saveDownload`) in `downloads/` where the session works (its env: a session on a machine writes there), by the
  page's name made safe (`downloadName`), " (2)" and on when taken; the answer starts "The page downloaded <name>
  (<size>): saved as <path>." One still going is named once, and saved by a later answer. The phone's WebView hands a
  download to its DownloadListener (it has none), not to DevTools, so its engine has no `downloads`; a browser Pi
  attached to (the owner's own) is not redirected either: there the answer says the page began downloading and where
  it goes (the browser's own place, or browse on a machine).
- **The network recorder** (PP-635; `browser/network-recorder.ts`, `PiBrowser.network`, `browser_network`, the panel's
  Network view). Mechanism learnt from AICoworker's `network-recorder.ts`, our own code, without its parts that keep
  header values, request bodies and every response body, or replay requests. Behind `browser.network`
  (`config.browserNetwork`, Settings › Pi's browser › Network, `PUT /api/browser/network-recorder`, `setting_change`;
  the owner's; off by default): `Network.enable` is a DevTools surface a site's bot check may notice (stealth, PP-617),
  so with it off no tab ever turns Network on, `browser_network` refuses naming the setting, and nothing else changes.
  - **Per tab, on its own connection**: with the setting on, `#attach` starts a `NetworkRecorder` on the tab's page
    session (`Network.enable` with small buffers, `NETWORK_BUFFERS`: 8 MB, 2 MB a resource, for a phone's memory), so
    the same code runs on the phone's WebView, a machine's Chrome and an attached browser (each a page `Cdp`). The
    setting turned on starts every open tab, off closes each recorder (`Network.disable`) and forgets its log
    (`networkChanged`). The tab's connection ending (closed, the browser gone, detached) disposes it (`cdp.onClose`).
  - **On only while read**: each `list`/`get`/`clear` and each panel read keeps it on for `NETWORK_IDLE_MS` (10 min);
    unread that long it turns Network off (its log stays) and the next read starts it again, saying requests from
    before are not in it.
  - **What it keeps**: the four events of a request (`requestWillBeSent`, `responseReceived`, `loadingFinished`,
    `loadingFailed`; a redirect closes the entry before it with its status), as an entry: seq, ts (wallTime), method,
    masked address, type, status, mime, size (encoded bytes), duration (from DevTools' timestamps), fromCache, why it
    failed, header names only, whether it sent a body (never the body). `maskUrl`: no user, password or fragment; the
    path (a JWT segment masked); query names with their values, masked when the name is sensitive (token, key, code,
    state, session, signature, …: `sensitiveName`), the value secret-shaped (a JWT; 32+ mixed letters and digits), one
    of the person's card values, or changed by secrets' `redact`; others cut at 64 characters; `data:` as its type and
    length. Then secrets' values (`secrets.redact`) and card values (`page.hideTypedJson`) are taken out of every text.
    A ring of `NETWORK_RING` (500) per tab, fields cut, its memory counted (`entryBytes`, about 3.8 KB for 5 entries,
    under 1 MB for 500 with long addresses, tested).
  - **A body only when asked**: `get` with `body` reads `Network.getResponseBody` then (the browser keeps bodies only
    while recording, the newest ones), masks sensitive JSON and form values and JWTs (`maskBody`), cuts at `BODY_MAX`
    (64 KB); a binary one is described. No request body or header value is ever kept or given.
  - **Surface**: `browser_network` (deferred; `list` the compact table seq | method | path | status | ms | size | mime,
    the page's own origin as a path, `api` for XHR/Fetch/EventSource/WebSocket, `filter`, `since`, `limit`; `get`;
    `clear`), through `act()` as every browser tool (fenced as the page's data, the owner's only, in the session's
    queue); `browser_snapshot` adds one line, "Network: N requests since the last snapshot" (`sinceMark`), or that it
    stopped unread; the panel's Page / Network switch (`BrowserState.network` while on) reads `GET /api/browser/network`
    every 2 s while shown (the same log; each read keeps it on), with API calls only and Clear. The browsing section
    adds `NETWORK_PROMPT` only while the setting is on: off, the prompt is as before (no budget spent on a tool that
    refuses).
  - **Limits**: frames of other sites in processes of their own (OOPIFs) and workers' own requests are on their own
    sessions, not recorded (a page's request a service worker answers shows, `fromCache`). A web account's sign-in
    browser (`direct`, PP-632) never records.
  - Measured (`test/perf/network-recorder.ts`, devbox-01, Chrome 157, a shop on 127.0.0.1): a machine's Chrome and an
    attached one each list the page's 5 requests, its 2 API calls with `api`, bodies with tokens masked, no token,
    cookie, Set-Cookie, x-api-key or request body in anything given. prompt-eval (Opus, 10 runs, the prompt naming it):
    "which API does the page call" went from `browser_eval` on `performance` entries (0/10) to `tool_search` →
    `browser_network` (10/10); with the setting's default prompt, the snapshot's Network line leads there too.
    The phone's WebView reaches DevTools the same way (`PhoneEngine.connect`), not measured yet: on the owner's phone,
    stealth tabs need a WebView with REQUESTED_WITH_HEADER_ALLOW_LIST, which it lacks now.
- **The Browser panel's pictures** (`PiBrowser.#startFrames`, PP-199): while a tab watches, a capture first (`surface:
  false`, 5 s), then the screencast. A capture is held as long as the page's main thread is busy (headless Chrome, a
  big dialog rendering), and a still page's screencast sends nothing: when no picture came 4 s after the cast started,
  the frames start again after 2, 4, 8, 16, then every 30 s; after 3 tries the state says why (`pictureError`) and the
  panel shows its last picture with a bar, or the error with Retry (`POST /api/browser/frames`). A failed frame
  acknowledgement (which would end the cast) starts it again. The last picture is kept (`lastFrame`) and sent to a tab
  that starts watching, so a panel opened while Pi is not browsing, or while the cast runs for another tab, shows it.
- **The Browser panel's stream** (PP-200): the event stream says only that a picture is there (`browser-frame`: its
  number and size); the panel keeps one request waiting at the server for the next (`GET /api/browser/frame?after=N`,
  a JPEG, up to 2 s, then the event stream's word starts it again), decodes it off the main thread
  (`createImageBitmap`) and draws it on a canvas, so a slow link or phone gets the newest picture, never a queue. A
  frame is acknowledged to Chrome at once while the tabs keep up (they took the one before), else when taken or after
  500 ms. The panel says how big it draws the picture (`POST /api/browser/watch` with `width`/`height`: its box ×
  `devicePixelRatio`, at most 2) and the cast is that size (the largest watcher's; at most twice the page, 1600 px).
  Take over: a tap's two mouse events go at once; keys and text go without waiting for the page (Pi's own presses still
  wait for a navigation). `node test/perf/browser-stream.ts [local|tailscale|slow]` measures it (a throttled link to
  a headless Chrome, the panel in another).
- **Pi's browser on a machine** (PP-274; `browser/machine-engine.ts`, `browser/attached-engine.ts`):
  - **Window mode** (`browser.machineMode`, kept on the machine as `browserMode: "window"`; headless unset; Settings ›
    Machines and `setting_change`, through `setMachineBrowserMode`, which stops its Chrome so the next action starts it
    in the new mode; the launch script also restarts a Chrome whose `~/.pi/mobile/browser/mode` differs). The same
    Chrome search and profile, without `--headless` and `--disable-gpu`, with `--disable-backgrounding-occluded-windows
    --disable-renderer-backgrounding --disable-background-timer-throttling`. Without stealth, headless or a window, also
    `--enable-unsafe-swiftshader` (PP-664): on a machine with no GPU, `--disable-gpu` alone left Chrome 159 headless no
    WebGL at all (157 fell back to SwiftShader, deprecated) and a window none on 157 or 159, measured. Only a real Chrome, Chromium or Edge: the
    headless shell exits 8. Linux: computer control's desktop setup line runs first (`ComputerControl.prepareOf`), and
    no `DISPLAY` or `WAYLAND_DISPLAY` exits 7. Windows: sshd's commands run in session 0, so Git Bash registers a
    one-shot task "pi-phone browser" as the user (Interactive, Limited: no password, not elevated, no trigger) whose
    action is Chrome itself, starts it, waits for DevToolsActivePort and unregisters it in a `finally`; Chrome then
    runs in the desktop session and its port comes through the same ssh forward. Nobody signed in exits 21, a locked
    screen 23 (LogonUI in that session). macOS is refused before anything runs. `launchProblem` words each exit.
  - **Your Chrome** (PP-621; `browser.machineMode` `user`, kept as `browserMode: "user"`; mechanism learnt from
    AICoworker's `chrome-debug.ts`, our own code). The machine's Google Chrome (not Chromium, Edge or the headless
    shell: exit 24) as a window on a copy of the person's own profile, for their sign-ins in a browser pages cannot
    tell from theirs. `chromeProfileScript` reads where Chrome keeps profiles (Windows `%LOCALAPPDATA%\Google\Chrome\User
    Data`, macOS `~/Library/Application Support/Google/Chrome`, Linux `~/.config/google-chrome` or
    `$CHROME_CONFIG_HOME`/`$XDG_CONFIG_HOME`) and its `Local State` (`readChromeProfiles`: `chromeProfilesOf` lists its
    `info_cache`, in `profiles_order`, each folder with the name Chrome shows). The profile is the owner's choice, never
    Pi's: `browser.chromeProfile` (kept as the machine's `chromeProfile`, Settings › Machines' **Chrome profile** reads
    the list through `GET /api/machines/:id/chrome-profiles`). `chooseChromeProfile` takes the name (NFC, trimmed),
    then the folder, then the name in other capitals; none chosen, none by that name, or two by it are refused by
    `profileProblem` with the profiles there (the owner has 30-odd work and client profiles on his laptop, so the one
    used last may be a client's). A change stops a running one (`#forward.profile`, and `$P/copied` in the launch
    script). `copyLocalState` keeps that profile and `os_crypt` (the keys its cookies and passwords are encrypted with:
    DPAPI and app-bound on Windows, so only that user's Chrome there reads them), and nothing else, so Chrome opens it
    with no picker and no `--profile-directory`; it is staged in `local-state.json` (a `trap` removes it however the
    script ends). The launch script copies that one profile folder with tar into `~/.pi/mobile/browser/profile-copy`
    (`USER_COPY`) without `COPY_EXCLUDES` (caches, `Sessions`/`Current *`/`Last *`, LevelDB `LOCK`, `Singleton*`,
    `lockfile`); tar's exit 1 for "file changed as we read it" passes, any other error stops it (exit 25: on Windows
    Chrome locks its cookie database while it runs, so the person closes Chrome first). It writes `First Run` (Chrome
    157 with a window on a profile without it opens no DevTools port until its welcome is through, measured) and marks
    `Preferences` as closed cleanly (no "Restore pages?"). Chrome then starts with `--remote-debugging-port=<port>
    --user-data-dir=<copy> about:blank`, nothing else: no stealth flag, no Chrome features (refused), no
    `--no-first-run`, no `--no-sandbox` (root exits 27), no window flags (a covered window may stop drawing the
    panel's frames). A fixed port, the first of six random ones (20000–59999) curl cannot connect to (no curl: exit
    28), written to `user-port` (Chrome writes no DevToolsActivePort for a fixed port): Chrome 157 (Linux) and 158
    (Windows) started with `--remote-debugging-port=0` tell every page `navigator.webdriver` true, with a fixed port
    false (measured, nothing attached). Chrome refuses DevTools on its default user data dir ("DevTools remote
    debugging requires a non-default data directory", measured), hence the copy. On Windows the one-shot task as in
    window mode, its arguments only those, waiting for the port to answer. The copy is made again at each start (a
    Chrome running in this mode is kept, as any) and removed by `stopScript` and by any other mode's start. Stealth,
    when on, is in the page's world only (the probed facts, the preload, isolated reads, a hand's input), as in window
    mode; the copy's process is pi-phone's, so it is not "a person's own browser" (`keepsWindow` stays for
    `browser_attach` to a Chrome pi-phone did not start).
  - **Chrome features** (PP-454; `browser.chromeFeatures`, `config.browserChromeFeatures`, Settings › Pi's browser ›
    Chrome on machines, `PUT /api/browser/chrome-features`, `setting_change`; the owner's). Feature names every Chrome
    `MachineEngine` starts gets as one `--enable-features=a,b` (headless, the headless shell, a window on Linux and
    on Windows through `PI_FLAGS`); pi-phone passes no other `--enable-features` there, and Chrome takes only the last
    one. `parseChromeFeatures`: names of letters, digits and underscores (so they go into the shell script as they
    are), at most 10, each once; none clears. First use: `CanvasDrawElement`, HTML-in-Canvas (`drawElementImage`,
    `<canvas layoutsubtree>`) in Chrome 155 and 156 (wiki `resources/html-in-canvas-chrome-status`; Chrome 157 renames
    the attribute `content="drawable"`, and the flag may change). A change stops every machine engine's Chrome
    (`setBrowserChromeFeatures`, as a mode change does) and its answer says so; the launch script keeps the features in
    `~/.pi/mobile/browser/features` and restarts a Chrome started with others (a change while pi-phone was away), and
    the engine compares them with its forward's. Not the phone's WebView (it takes no flags), the server edition's own
    Chrome, or a browser Pi attached to. `browser_eval`'s world keeps `CanvasRenderingContext2D` as a global (its
    methods refuse like every other, and `getContext` is not a read), so `typeof
    CanvasRenderingContext2D.prototype.drawElementImage` detects it: "function" with the setting on devbox-01's
    Chrome 155, "undefined" without (measured 2026-11-08, 0.4 to 0.8 s to start Chrome and read it).
  - **Stealth** (PP-619; `browser/stealth/`, `browser.stealth`, `config.browserStealth`, Settings › Pi's browser ›
    Stealth, `PUT /api/browser/stealth`, `setting_change`; the owner's; on by default). For the Chrome
    pi-phone starts (`MachineEngine`, the server edition's `ChromeEngine`, and pi-phone's own profile attached), and the
    phone's WebView (PP-620, below); not a person's own Chrome (PP-621). Mechanisms learnt from AICoworker/crawbot, our own code,
    without its mistakes (no `chrome.runtime`, no fixed platformVersion, no colour depth 30, no sensor permissions, no
    `hasFocus()` forced, no input to a hidden tab, coalesced pointer events).
    - **Facts, not made up** (`identity.ts`): `probeBrowser` reads what the browser shows a page by itself, on a tab of
      its own at `file:///` (Client Hints need a secure context), before anything lists tabs. The identity is that,
      with HeadlessChrome made the family's brand (`familyOf` the binary) and the reduced user agent
      (`Chrome/<major>.0.0.0`, the OS frozen as UA-Reduction freezes it): `Emulation.setUserAgentOverride` with
      `userAgentMetadata` and `acceptLanguage` (the languages without q values: given with them, they showed in
      `navigator.languages`, measured). On Linux Chrome's own platformVersion is "" (headed too, measured).
    - **Two starts** (headless): `--user-agent` is the only way to a service or shared worker's user agent (measured:
      neither `Network.` nor `Emulation.setUserAgentOverride` on their sessions changes it), and Chrome blanks Client
      Hints' architecture, bitness, formFactors and fullVersionList with it (measured). So a fresh Chrome starts
      without it, is probed, and starts again with it; the facts stay on the machine (`FACTS_FILE`, printed by the
      launch script for a running one with its agent, removed with a fresh start) for a server started again, and for
      pi-phone's own profile attached (`AttachedOptions.stealth.facts`).
    - **Facts never stop the browser** (Build #580): kept facts that are not whole (`factsOf`) are read again; a Chrome
      kept running with its user agent (the server started again, `facts.json` lost or never written) gives no full
      versions in Client Hints, so the version is `Browser.getVersion`'s product's and the full version list is written
      from the brands as Chrome writes it (`fullVersionOf`; equal to Chrome's own, tested), the rest as it shows them,
      and Chrome stays running (its sign-ins with it). A Chrome that cannot be read at all works without stealth's
      identity (its flags stay): the server's log says why, once per engine.
    - **One screen in every frame** (PP-630, `HEADLESS_STEALTH_FLAGS`): a headless Chrome's screen is 800×600, and
      `Emulation.setDeviceMetricsOverride` (1920×1080, `STEALTH_SCREEN`) reaches only the page's process, so a frame of
      another site (a process of its own) read 800×600 under a 1280×900 window. DataDome's device check runs in such a
      frame: g2.com gave Pi's browser on tualh-laptop its slider ("Automated activity… developer or inspection tools")
      5 of 5 times, and its page 6 of 6 with `--screen-info={1920x1080}`, nothing else changed (`docs/stealth/datadome.md`).
      Headless only (a window has a real screen); the launch script's stealth mark (`STEALTH_MARK`) changed with it, so
      a Chrome running from before starts again.
    - **Workers** (`workers.ts`): the browser's own connection auto-attaches every new target held at its start; a
      service or shared worker gets the identity (`Network.setUserAgentOverride`, kept while its session lasts) and the
      preload (`Runtime.evaluate` before its script: its OffscreenCanvas WebGL), then runs. Dedicated workers the same
      from the page's auto-attach; a service worker the page also attaches goes on at once there (an override on that
      second session waited on the first, measured).
    - **Preload** (`preload.ts`, `preload-page.js`): in every frame (`Page.addScriptToEvaluateOnNewDocument`, OOPIFs
      on their sessions) and worker; only what the probe found off: webdriver, a software WebGL renderer named as the
      platform's GPU, `outerWidth`/`outerHeight` of a window around the page (headless). Every function it puts in place
      reads as native (toString, name, length, no prototype, not constructible), from another frame's realm too (each
      frame's toString swaps its own lookup with the same-origin frames around it, given the tab's random secret as an
      argument a native toString ignores), and an error through one has a native stack (`captureStackTrace`). The
      permission watch is wrappers there, its notes told only on a DOM event of a random name to Pi's isolated world.
    - **Nothing of Pi in the page's world**: every read and script of Pi's (`evaluate`, the hit guard, frame boxes via
      `DOM.resolveNode` with the isolated world's context, uploads) runs in `READ_WORLD_NAME` of the main frame (a
      context per document, dropped on `Page.frameNavigated`); dialogs are answered by DevTools (`#answerDialog`, no
      `__piDialogs`); no `Runtime.enable` (a person's input in a window: a promise awaited in the isolated world, no
      binding). A test hooks 17 DOM functions in the page's world: Pi's read, type and click call none.
    - **Input** (`human.ts`): Bezier paths (14–60 steps of 7–22 ms, 1–3 moves per step: Chrome gave up to 3
      coalesced events), a click at 30–70 % of the control held 45–130 ms (the hit guard as before), a scroll in
      `Input.synthesizeScrollGesture`s at 700–1600 px/s, typing per key with its code (US layout), 45–165 ms apart,
      Vietnamese through IME composition as Telex types it; a field is clicked into, not focused by script; text past
      400 characters goes in as one paste. A hidden tab is brought to the front (`Page.bringToFront`) or input is
      refused.
    - **Flags** (`flags.ts`): never `--enable-automation` (refused), AutomationControlled off, the WebRTC policy (ignored
      by Chrome 157 on Linux, measured: the LAN address hides behind mDNS anyway), a 1280×900 window, software WebGL
      where there is no GPU, no `--disable-gpu`. Focus is emulated only headless.
    - **Phone size is a narrow window**: a computer cannot pass for a phone (fonts, GPU features, 32 cores, codecs: each
      patch one more lie), so with stealth the phone size is a 412-pixel desktop window, no touch, the computer's own
      identity; UA-sniffing sites serve their desktop page there. Off, it is the Pixel 8 emulation as before.
    - **A machine starts at desktop** (PP-628, `defaultSize`): every place but the phone (`machine:<id>`,
      `attach:<id>:<port>`) lays pages out at 1280×800 until a session picks Phone (kept in `browser-sizes.json`, as
      a choice of the place's default is not); a 412-pixel desktop Chrome was a sign in itself. Its screen and window
      agree: headless, a 1280×887 window on `STEALTH_SCREEN`; with a window, the computer's own screen (no screen in
      the metrics override, which reaches only the page's process: frames of other sites read the real one).
    - **A person's own Chrome attached** (`BrowserEngine.keepsWindow`, PP-618's combo 6): no emulation of any kind
      (size, user agent, touch, focus, no page-world script); `browser_size` is refused; with stealth, only Pi's quiet
      ways (isolated reads, hand input). Its view (`BrowserState.viewport`, PP-627) is the window's own, `innerWidth` ×
      `innerHeight` read as the tab is taken in and again when the screencast's frames change shape (resized there):
      the panel's frame takes that shape (a page over 600 px wide as wide as the panel lets it be, a narrower one at most
      460 px, as a phone), taps map against it, and the frames go up to twice it (1600 × 1720 at most), not twice
      412 px. While the session's run works between its steps, the panel's status says so ("Pi is working: the page
      waits for its next step."), not "Pi is not browsing now.".
    - Measured (`docs/stealth/`, devbox-01, Chrome 157): sannysoft 1 failure → 0 (headless and a window); creepjs
      headless 67 % → 0 % (window 33 % → 0 %), stealth 0 %.
    - **Per session** (PP-665; `browser.sessionStealth`, target the session: inherit | on | off, `SessionMeta.browserStealth`,
      `App.browserStealthOf` (a subagent's is its root's), `POST /api/c/<id>/browser-stealth`, the session menu's "Pi's
      browser stealth" row; the owner's). Why: over tualh-laptop's DERP relay (110–140 ms a round trip) a hand's mouse
      path (14–60 awaited steps) made a click on an internal dashboard take 22–47 s (wiki
      `resources/pi-browser-slow-on-tualh-laptop`); a trusted site needs no disguise. Split by where it lives:
      - Per tab, the session's: `PiBrowserOptions.stealth()` goes to `BrowserEngine.stealth(tab, on)` (before the setting
        for all) as each tab is connected to, so a tab without it gets `init` without stealth: direct input (one
        `mouseMoved` to a click), no preload, no identity override, reads in the page's world, a phone size emulated as
        without stealth. `MachineEngine` reads what a Chrome started without stealth shows a page once, as it runs
        (`forward.read`), for a session with it on; `ChromeEngine` reads it at every start anyway; `AttachedEngine` gives
        a person's Chrome its quiet ways (`asIs`) by the session's value. The phone's WebView is made with stealth or
        without (`newTab`'s `stealth`), a window as its opener was.
      - Per process, the setting for all's: a machine's Chrome flags (no automation flags, `--user-agent` without
        HeadlessChrome, `--screen-info`) and its workers' cover (`coverWorkers`) stay as it started; only
        `browser.stealth` starts it again. One Chrome per mode was not made: a second Chrome is a second profile (sign-ins
        twice, its own launch, forward and facts), more than the per-tab part needs; a session off on a Chrome with
        stealth's flags shows only those (no `webdriver`, a real user agent), which a trusted site does not mind.
      - A switch (`App.setSessionBrowserStealth`) runs `PiBrowser.stealthChanged()` on the session's browsers and its
        subagents' when what it gets changes: a Chrome tab is connected to again (what the old connection set ends with
        it: its preload script, overrides, isolated world after the reload) and reloaded; a phone tab is opened again at
        its address (`#reopen`). Cookies stay (the same profile). Other sessions' tabs get no command
        (`test/browser-session-stealth.test.ts`, a real Chrome: off 1 mouse move and ~0.4 s a click, on ≥14 moves and
        ~1.1–1.5 s on devbox-01, Chrome 157 and 159).
    - **The phone's WebView** (PP-620): Chrome on Android, not a WebView. A tab keeps how it was made: `PhoneEngine`
      sends `stealth: {preload, channel}` with `open` and `window` while the setting is on; the app keeps the channel
      with the tab (`tabs` gives it back to a server that restarted), and a change of the setting closes the phone's tabs.
      The app (`PiBrowser.java`, `ChromeIdentity.java`) sets, before the tab loads: Chrome's reduced user agent
      ("Android 10; K", `Chrome/<major>.0.0.0`, "Mobile" as the WebView says, as Chrome on Android sends since 110),
      Client Hints from the WebView's own (`WebSettingsCompat.getUserAgentMetadata`: same brands, order, versions and
      GREASE, "Google Chrome" for "Android WebView") with `Build.MODEL` and `Build.VERSION.RELEASE`; no X-Requested-With
      where the WebView has the allow list (`setRequestedWithHeaderOriginAllowList`, empty); Chrome's viewport (wide
      viewport, overview); the preload in every frame at its document's start (`WebViewCompat.addDocumentStartJavaScript`,
      origins `*`). It needs the WebView's USER_AGENT_METADATA and DOCUMENT_START_SCRIPT: one that lacks them refuses the
      tab, naming the feature (no tab without stealth in its place). Cores, memory and touch points are the phone's own,
      Accept-Language its locales, `Sec-Fetch-Dest` already `document` (PP-618's headers): nothing to change there.
    - **X-Requested-With** (PP-620): a WebView without the allow list (158 on the owner's phone; Google cancelled the
      header's removal) sends it on every request: navigations, subresources, forms, frames, workers. An app cannot
      leave it out, only choose the name in it: Chromium reads the app's package name once per process, as WebView
      starts, from the application (`org.chromium.base.ApkInfo`'s constructor; `BuildInfo` before Chromium split it).
      `PiApplication` (the manifest's `application`) answers that one read with an installed app's name: Chrome's
      (`com.android.chrome`), else Settings', else pi-phone's own (a name no app has makes WebView throw as it starts);
      `RequestedWith` tells the read by its stack. Mihon's idea (Apache-2.0), pi-phone's code.
      - Its scope: the whole process, whatever `browser.stealth` says: every tab of Pi's browser, the app's own screen
        (its requests to the server on 127.0.0.1 carry `com.android.chrome` too), the screenshot tool's WebView.
        Nothing of pi-phone's reads the header (`rg -i x-requested-with src web android`: only comments). WebView's
        other uses of the host name get Chrome's too: its host version code and installer, the host certificate the
        Storage Access API checks (`ApkInfo.getHostSigningCertSha256`): Pi uses none of them. Everything else in the
        app (Activities, services, `context.getPackageName()` off Chromium's stack) gets `io.piphone`.
      - It is not Chrome: Chrome on Android sends no X-Requested-With, so a site that checks the header's presence
        still tells a WebView. It breaks when Chromium renames `ApkInfo` or reads the name elsewhere: the header
        carries `io.piphone` again, nothing else changes (docs/stealth/phone.md measures it after each WebView update).
      - The cost: a stack read on each call of the application's `getPackageName` (the app's own few, mostly from
        Activities, which do not go through it).
    - Its preload (`phonePreloadConfig`): `window.chrome` as Chrome on Android (`loadTimes` and `csi` as Chrome 157 has
      them, from the document's navigation timing; no `app`, no `runtime`); WebRTC as Chrome gives it with mDNS: a host
      candidate's address an `<uuid>.local` name, a related address 0.0.0.0 port 0, on every surface a page reads its
      own candidates from (the icecandidate event, local descriptions, offers and answers, getStats' local candidates,
      the selected pair, an ICE error's address); Pi's names go back to the addresses where they are handed to the
      browser (descriptions set, candidates added), so a page's own two connections still connect (measured). Limits: a
      peer elsewhere cannot reach the host candidates (as Chrome's outside its network; STUN and TURN candidates
      work); a frame whose document-start script the WebView does not run would have the WebView's own WebRTC.
    - Its page (`StealthOptions.device`): no emulation (no metrics, user agent or touch override: the WebView is a
      phone's, at its display's size; focus emulated, as the app's display never has it); reads in the isolated world;
      a click is a finger's tap (held 45–130 ms), a double tap two, a long press a held touch; a scroll is a finger's
      swipes (`swipePlan`: raw touches, `scrollPlan`'s gestures within the room the place has, 15 px of touch slop added,
      a rest before lifting so it does not fling; `Input.synthesizeScrollGesture` with touch did not scroll a
      headless Chrome, measured). Dialogs are the app's to answer (the WebView tells DevTools of none): `dialogs`
      requests set whether they are accepted (only when that changes) and read those shown. At desktop size the
      phone stays Chrome on Android, 1280 px wide (no desktop is faked).
  - **HTML-in-Canvas in screenshots** (PP-454). The screenshot renderer is Android System WebView, measured on the
    owner's phone (WebView 156.0.8078.47, 2026-11-08, a page reporting it through `screenshot`): `drawElementImage`
    undefined and no `layoutSubtree`, and an app cannot pass it Chrome flags. Decided: keep rendering on the phone
    (PP-440's reasons hold: a second renderer and layout, a machine tool required, artifacts and the app's pages out of
    a machine's reach), and say it. The layout check reports `canvas: { uses, chrome }` when the renderer lacks
    `drawElementImage` and the page has `canvas[layoutsubtree]` or `canvas[content=drawable]`, or really called it:
    the call throws there ("… drawElementImage is not a function"), an uncaught error a file page keeps
    (`PAGE_SHIM`'s `__piPageErrors`). A page that only feature-detects it (its typeof, its name in a script) is not
    one (PP-459: Blueprint Bank's storyboard got the line; it was found by the name in an inline script). Not by
    putting a stand-in on the prototype: the page's own feature test would then take the HTML-in-Canvas path. Each
    width's words then name it, the renderer's Chrome, and that Pi's browser on a machine draws it with
    `browser.chromeFeatures` set (`browser_screenshot` there).
  - **Someone at the window**: a window's pages get a DevTools binding (`BrowserPage.watchInput`: trusted
    pointerdown, keydown and wheel, at most one per 400 ms, on every document; the binding's calls come only with the
    Runtime domain on). Pi's own CDP input is trusted too, so an event counts only while Pi is not acting and 1.5 s
    after its last action or the panel's input (`#ownInputUntil`); then `windowInUse` is true for 15 s (the panel's
    line) and Pi's next answer starts with a note, once. Only for engines with `visibleOn` (window mode, a browser
    attached that is not headless).
  - **Where a session browses** (`BrowserPlaces`, `browser-places.json`): `phone` or `machine:<id>`, chosen with
    `browser_open`/`browser_new_tab`'s `machine` or the panel's Browse on (`PUT /api/browser/place`); none kept when it
    is where the session works. `browserFor` takes an attached browser first, then the choice, then the cwd's place.
    The owner's tabs get the map in `hello` (`server.browserPlaces`) and `browser-places` events; `browserPlace()` in
    `store.js` reads it. Forgotten when a session is archived or deleted; a subagent's goes with its session's (by
    `rootOf`: subagents are not in the sessions list, and the minute's sweep took them for gone, PP-450).
  - **Attach** (`browser_attach`, `attachBrowser`; ideas from howaboua's pi-browser, MIT): a port, a DevToolsActivePort
    file read on the machine, or none: the first of the default profiles' files (`DEFAULT_ACTIVE_PORTS`, Chrome,
    Chromium, Edge, Brave on Linux, macOS and Windows), which Chrome's `chrome://inspect/#remote-debugging` opt-in
    writes (`activePortScript`: its folder is the profile, its second line the browser endpoint). The port is opened
    on the machine's 127.0.0.1 through the app's forward; no host is taken. Everything goes over the browser's own
    WebSocket (`connectBrowser`: the file's path, else `/json/version`'s; waits a minute, as the opt-in may ask the
    person at the machine): pages are flattened sessions on it (`Cdp.attach`), as the opt-in opens no per-page or HTTP
    endpoint. The profile comes from the file, else the listening process's command line (`inspectScript`: `ss`/`lsof`
    and `/proc/<pid>/cmdline` or `ps`, where Chrome on Linux rewrites its arguments as one line; `Get-NetTCPConnection`
    and `Win32_Process` on Windows). pi-phone's own profile (`~/.pi/mobile/browser/profile`) attaches without a card;
    anything else waits for the owner's card (machine, port, version, profile, tabs, "carries its profile's sign-ins").
  - **Tab ownership on an attached browser**: the session owns the tabs it makes (`Target.createTarget`, `background`
    where the browser has a window, so the owner's tab stays in front) and pages whose `openerId` it owns (their
    windows, found by `tabs()` and taken in by `#adoptPopups`); `tabs: "all"` takes the pages open at attach too. The
    owner's other tabs are never listed, attached or emulated. Owners are kept in `TabOwners` under
    `attach:<machine id>:<browser endpoint id>`, so a detach and attach keep them and a restarted browser (a new id)
    shares its restored tabs again. A picture of a windowed browser's tab activates it first (a background tab may draw
    none); Pi's actions and the panel's frames run in the background (focus emulation, as on every page). The
    `AttachedEngine` is one session's (no `SessionEngine`), place `attach:<machine id>:<port>`, one session per
    endpoint, kept in memory only (a restart ends it). Its `close()` closes only the tabs Pi made; `PiBrowser.detach()`
    drops Pi's sessions without closing anything, and the connection and forward close. Card fills
    (`answerBrowserAsk`) find it by the card's `place`. Its answer is fenced as the page's. Not taken from pi-browser:
    its worker on the machine (`pi-browser-worker.mjs`, which needs node there): pi-phone reaches the loopback port
    through its own ssh forward, so nothing runs or installs on the machine; and its tool surface.
  - **The Chrome relay** (PP-636; `browser/relay-engine.ts`, `native/chrome-relay/` the extension,
    `native/chrome-relay-host/` the host, `RELAY_TOOL`, `browser_relay`, Settings › Machines › Chrome relay; the
    setting `browser.relay`, off by default; ideas from AICoworker's relay extension, read, not copied): the person's
    everyday Chrome on a laptop or VM, which Chrome lets no DevTools reach without a flag (and not at all on its
    default profile). Chrome on Android has no extensions: the phone keeps its WebView.
    - **Only the transport changes.** The relay speaks DevTools' own messages: the extension answers as a browser's
      connection does (`Browser.getVersion`, `Target.getTargets/createTarget/closeTarget/activateTarget`,
      `attachToTarget` flattened, `detachFromTarget`) and sends a page session's commands to `chrome.debugger` (frames'
      and workers' own sessions too, `Target.setAutoAttach` flattened since Chrome 125). So pi-phone connects with
      `Cdp` itself (`Cdp.connect({ url })` to the forwarded host), and `attach`, `send`, `on`, the wipe guard of
      PP-637, `BrowserPage`, `tab-render.ts`, `screenshots.ts` and every `browser_*` tool are the ones every engine
      uses; no second path. `RelayEngine` is `AttachedEngine` (a person's browser: `keepsWindow`, no emulation, stealth
      `asIs`) with three differences: no `Browser.setPermission` (Chrome gives an extension none), its page sessions
      noted for the audit, and `release()` gives the tabs back (`Relay.release`) instead of closing a connection it
      does not own. Its place is `attach:<machine id>:relay`, so the panel's Detach, card fills and the rest are an
      attached browser's. `Cdp` got two small things for it: an `audit` hook on a browser connection (every command, and
      why one was refused) and `sessionId`.
    - **The extension** (MV3; permissions `debugger`, `tabs`, `storage`, `alarms` only; host permissions
      `http://127.0.0.1/*` only; a `key` fixes its id, which the host lets in by its `Origin`). Every tab gets a target id
      of its own, random, kept for the tab's life across the worker's restarts (`storage.session`), without the
      debugger: Chrome's "started debugging" bar shows only from a tab's first command (`chrome.debugger.attach`, then
      a `Page.getFrameTree` probe), and goes after 2 minutes without one (detached; pi-phone hears its sessions end,
      and its next action attaches again with a full page set-up). Only Pi's tabs are listed or attachable: those it
      opened (`Target.createTarget`, in the background), the one the owner's card gave (`Relay.grant`) and windows
      their pages opened; any other is refused by name. Cancel on Chrome's bar takes that tab back; Stop in the popup
      takes every tab back, detaches, disconnects and stays stopped until Resume. Refused there too, whatever pi-phone
      sends: the wipe guard's commands and every read of cookies or storage (`Network.getCookies`, `Storage.getCookies`,
      DOMStorage, IndexedDB, CacheStorage reads). The popup shows the state, Pi's tabs and the newest 30 commands (who,
      method, time). It looks for the host every 2 seconds for a minute after its worker wakes (Chrome's 30-second
      alarm wakes it), so a host just started is found in seconds; the host's pings keep the worker awake.
    - **The host** (the machine tool `relay`: Node 24 of its own, the host script and the extension beside it in
      `extension/`, the folder the person loads unpacked; `script` in `ToolSpec` copies both, as skills were copied): an
      HTTP and WebSocket server written on Node alone (RFC 6455), on 127.0.0.1:47913, where the extension looks. A
      token of 32 random bytes at each start, printed once with the port as its first line; pi-phone reads it over the
      machine's pi-env exec (`MachineAccess.launch`, streamed output), forwards the port (`forwards.ts`) and connects
      at `/pi?token=`. One pi-phone at a time; every Chrome profile's extension at once (PP-642, below). It answers
      `Relay.status` itself and every command while no extension is connected with what to do, and passes the rest
      through. It lives only while pi-phone holds
      it: it ends when pi-phone's connection closes or none came within a minute (the server stopped: its ssh, its
      forward and pi-env's daemon end), and with it the token and the port.
    - **Safety.** `browser_relay` (default `use`) starts the host, waits up to 45 s for the extension, then asks the
      owner on a card naming the machine, the browser and the tab in front there (title and address); only that tab
      (none with `tab: "none"`) is given, kept in `TabOwners` under `relay:<machine id>:<extension instance>`. The
      audit (who: the session; the tab's target id; the method; the time; refusals) is kept per host (2000) and
      shown by `browser_relay status` and the row; refusals go to the server's log. `browser_detach` gives every tab
      back and stops the host; Disconnect (the row, `browser_relay disconnect`) and the setting off stop it too.
      Settings › Machines › Chrome relay (shown while the setting is on): its state, the steps to load the extension,
      its folder with Copy and Open folder (the machine's file manager in its desktop: a one-shot scheduled task on
      Windows, xdg-open after the desktop line on Linux), Check connection, Disconnect and the newest commands.
    - **Chrome profiles** (PP-642, relay 1.1.0). The extension loaded in several profiles of one Chrome (found on the
      owner's laptop: the host of 1.0.0 took the first and answered the others 409, which Chrome logged over and over,
      and Pi got whichever profile connected first). Each profile's extension is a profile to the host: its id is the
      random `instance` kept in that profile's `chrome.storage.local`, its name the popup's Profile name ("Profile" and
      4 of the id by default; Chrome tells an extension no profile's name, and an email would need `identity.email`,
      which it does not ask for). The host keeps every profile connected; pi-phone chooses one (`Relay.select`) and its
      commands go there, events come only from there; with one connected and none chosen, that one, so 1.0.0's flow is
      unchanged. `Relay.profiles` lists them with each one's tab in front; every profile hears who uses which
      (`Relay.state`), and its popup says so. `browser_relay use` takes `profile` (a name or id); with several
      connected and none named the card (form `relay-profile`) asks the owner to choose, each named with its tab in
      front (the owner's alone); the card for one profile names it too (`Profile:`). Since each profile finds the host
      on its own time (2 s while its worker is awake, the 30-second alarm otherwise), pi-phone waits for the profiles it
      saw on that machine before (up to 32 s; one that did not come is forgotten) and 3 s more for one not seen. The audit notes the profile. An extension of 1.0.0 is a
      profile by its `instance`; a host of 1.0.0 is refused with what to update. A connection the host refuses makes
      the extension wait 4 s, doubled up to 5 minutes, so Chrome's log is not flooded.
- **Onboarding** (PP-232; plan `projects/pi-phone-onboarding`): the first-run welcome's state is per person in
  config.json (`User.welcome`: absent shows it, `done`, `skipped`). A config from before it (no `onboarding: 1`)
  marks everyone done once, so only new pi-phones (a team member's own included) welcome their owner; guests never get
  it. `hello` sends `user.welcome` (`show` / `done` / `skipped`); `POST /api/me {welcome}` and the setting
  `onboarding.welcome` (Pi's setting_change) set it, and the person's tabs hear `welcome`.
  The welcome (`web/welcome.js`, over the app at z-index 18, under the sheets so a sign-in's dialog and Providers open
  on top): 1 language (`POST /api/me {language}`; the page loads again in it), 2 a model (the providers' OAuth
  sign-in for anthropic, openai-codex, github-copilot, openrouter, "An API key" opens Providers; behind the gateway with
  team models, a radio list sets `defaultModel`), 3 this phone (the bridge: notifications, run unrestricted, mic, the
  side key; read again on `visibilitychange`) or this browser (web push, the install prompt). Full screen on a phone, a
  card when `min-width: 960px`. Test: `test/welcome-ui.test.ts` (devbox).
  Getting started (PP-235): `app.gettingStarted` (`POST /api/getting-started`; Menu › Getting started, the welcome's
  "Get started with Pi") opens the owner's session again (`User.guide`, back in the active list) or makes one titled
  "Getting started" in the default folder, on a model there is, and sends "Show me around." in their language (the page's
  for "auto"); with no model it is refused (409) and the web app shows the welcome instead. The built-in module
  `onboarding.ts` adds a prompt section in that session (read the `getting-started` skill: `src/skills/`, a built-in
  skills folder) and the `guide` tool (set / tick / untick / finish) that keeps `GuideDoc`, which the view sends as
  `guide` and `web/guide.js` shows as a bar under the header (one line on a phone, the list on wide screens); `finish`
  settles the session. Tests: `test/onboarding.test.ts`, `test/getting-started-ui.test.ts` (devbox).
  `show_screen` (same module, owner's decision C): a card in the chat with an Open button for one of the app's sheets or
  Android's settings (`SCREENS`, Menu › Hooks among them since PP-426; the bridge's `openSettings`, `openNotificationSettings`, `runUnrestricted`, `askMic`,
  only in the app); nothing opens without the tap. Settings a guide needed: `dictation.language` (per person,
  `User.dictation`; their devices follow it, Menu › Dictation sets it) and `notifications.device` (target: a web push
  device; off forgets it, on only on the device itself).
  What's new (owner's decision G): release notes in `whatsnew/<version>.md` (packaged with the runtime and the Docker
  image), a header of `title`, `date`, `big` (`whats-new.ts`). The newest big release's card (`hello`'s
  `user.whatsNew`; `User.whatsNewSeen`) shows on the session list (phone) and the home screen (wide) for the owner
  past the welcome; a new owner's welcome counts it as seen. Show me marks it seen and opens Getting started with
  `whatsNew` (Pi reads the file, the skill's What's new topic); Dismiss marks it seen; `onboarding.whatsNew` shows it
  again.
- **No looping animations; one app clock** (PP-363; the owner, 2026-12-08, after the phone stayed hot): a running CSS
  animation keeps the WebView drawing at the display's rate (120 Hz at a high DPI on the phone; measured 2026-12-07,
  screen on: the app's process at 44 to 73% of a core, RenderThread 32 to 40%). So nothing in the app's stylesheets
  loops (`test/no-looping-css.test.ts` refuses `infinite` there and in `web/` scripts). `web/tick.js` is the app's one
  clock. It first beat twice a second, stepping `data-tick` on <html> (PP-363: the phone's app process 44–73% → 2–15%
  of a core), which the owner found too jerky; he compared 2, 10, 15, 30 and 60 a second and chose **30** (PP-610).
  - It beats 30 times a second while something in its `MOVING` list is in view, and sets that element's own variables
    (`--pulse` along a sine, `--turn` for an arc, `--qx`/`--qy`/`--step` for a quadrant, `--caret`, `--ring`,
    `--sweep`, `--glow`) on its inline style; style.css draws from them, with fallbacks that are the still look. Never
    a value on <html>: 30 restyles of the whole page a second. A beat restyles the moving elements and what is in
    them (a working session: about 4 elements of 280; the 2 Hz data-tick restyled 100 to 140).
  - The list is kept, not queried: a MutationObserver adds and drops elements as nodes come and go or classes change,
    and an IntersectionObserver keeps only those in view moving (one scrolled away or in a part not shown waits).
  - Beats keep to a grid of 1/30 s (each timer aims at the next point, so no drift), each drawn at the time it runs.
    Pulses fade along a sine (1.4 s), arcs turn in 27 steps a turn (0.9 s), quadrants step at their old pace, carets
    blink once a second, the typing dots light as a wave, listening rings widen with an ease-out.
  - Once a second it calls `everySecond` callbacks (the times that count up); with only those, it beats once a
    second. It stops while the page is hidden, and while motion is reduced (`data-motion`) the variables go.
  - `test/heat-ui.test.ts` counts frames and style recalculations in a trace (headless Chrome draws a page it just
    opened in fewer frames for a few seconds, so it waits 6 s): about 30 frames a second while something moves, 0
    when nothing does. Measured on the devbox (headless, 60 Hz), Chrome's CPU in % of a core, old CSS / 2 Hz / 30 Hz:
    working session open 8.8 / 2.8 / 10.6; the list with one working 5.4 / 2.8 / 9.4; everything at once 31 / 2.1 /
    24.5; idle 4.8 / 0.4 / 0.1. A main-thread beat costs more a frame than a compositor animation, so at 60 Hz the
    30 Hz clock costs about what the old CSS did; on the phone the old CSS ran at 120 Hz.
  Places with nothing live stay still (the empty session's logo). One-off animations (sheets, routes, rows arriving)
  stay. The Intelligent UI frame still loops in a few places of its vendored libraries (an image loading, a map
  loading, the map's location dot, an inline spinner), only while those show; left as they are.
- **Appearance options per person** (PP-345): most of Appearance is per browser (`theme.js`, localStorage), which Pi
  cannot reach. An option ported from pi-pocket that Pi must be able to change is kept with the person instead
  (`User.appearance`, `APPEARANCE_DEFAULTS` in `config.ts`): `hello`'s `user.appearance` has every option with its
  default filled in, `POST /api/me {appearance: {option, on}}` (Appearance's switch) and the settings
  `appearance.<option>` (target: the person) call `app.setAppearance`, and the person's tabs hear `appearance`. So far:
  `quoteReply` (on), and `micButton` (off; PP-384, GitHub #7): the message box's dictation mic, a switch in Menu ›
  Dictation and Pi's `dictation.micButton` (area dictation, where people look for it; same store). Off by default (the
  owner, 2026-11-04: keyboards have voice input of their own), and the web treats a missing value as off (`=== true`).
  Off, the composer leaves `MicButton` out (the row's model chip gets the room; on a phone while Pi works Send stays, as with no
  recognizer); it still shows while dictation listens (Alt+V), so it can be stopped.
- **Profile pictures** (PP-353, pi-pocket #205 and its follow-up cf0bd65): `avatars.ts` keeps one file per person in
  the app's data folder (`avatars/<id>`, PNG, JPEG, WebP or GIF by its bytes, 512 KB at most); `User.avatar` is the
  time it was set, a version in the picture's address (`api/avatar/<id>?v=`, cached for good, only for someone who may
  see that person in `people()`). `POST`/`DELETE /api/me/avatar` (the name sheet's `MyPhoto`, which crops the middle
  to a 192 px PNG in the browser) and the setting `people.photo` (Pi: a file on the phone, or none) call
  `app.setAvatar`, which tells everyone's lists and the rooms' presence. `Avatar` and a message's author mark show the
  picture when the people list has a version. Removing a person removes their picture. On the team server each
  account is a person of its own here, with its own picture; nothing is copied between pi-phones.
- **Reply to a passage** (PP-345, pi-pocket #204 and #209): `web/quote-reply.js` watches `selectionchange` and shows a
  Reply button for a selection inside one `.reply` while the message box is there; `store.replyQuotes` holds the
  passages (per session), the composer shows them as strips and sends `withQuotes(passages, text)` (`quote-text.js`:
  `> ` lines, cut at 1,500 characters), refusing a command or a template with a quote; `UserEntry` shows a message
  that starts with quote lines as `.reply-quote` (`splitQuotes`). With a mouse the button sits above the selection (below
  it at the top). On a touch screen pi-pocket put it under the selection, but in pi-phone's WebView Android's floating
  selection toolbar goes just above the selection, or just below it when there is no room above, and the handles hang
  under the line: the button docks at the bottom edge of the conversation, or the top, whichever is clear of the band
  from 64 px above the selection to its handles (28 px) and 64 px below; with neither clear (a selection taller than
  the screen, where the toolbar sits over its middle), the one clear of the words and handles. Test:
  `test/quote-reply-ui.test.ts` (390 px touch and 1280 px). Not taken: pi-pocket's `rangeText` (math as TeX):
  pi-phone's math has no `data-tex`, so the selection's text is used.
  Several passages (PP-576, pi-pocket #306's Separate look): `store.replyQuotes` is a list, kept in localStorage per
  session (`pocket.quotes.<id>`, read with the session as its draft is, so a reload or coming back keeps it);
  `quoteReply` adds a passage at the end (one already there is not added again), `dropReplyQuotes(id, texts?)` takes
  some or all away. The composer stacks a strip each (× on each; with more than one a bar says how many, with Clear
  quotes; one line each, 8 px apart so the ×s' 40 px touch areas do not overlap, scrolling past three), sends
  `withQuotes(passages, text)` (each a quote of its own, a blank line between), and after the send drops only the
  passages that went, so one quoted meanwhile stays. `UserEntry` shows each leading quote as its own `.reply-quote`
  (`splitQuotes`). Not taken: pi-pocket's default look, quotes as pieces inside the textarea (`quote-box.js`, its
  caret, Backspace, undo, history and dictation rules, and the Fade, Tint and Ghost looks): pi-phone keeps PP-345's
  strip above the box, which needs none of that and keeps a quote out of the words a phone keyboard edits.
- **A call's pictures** (PP-341, pi-pocket #191): `ToolStep` shows a `read`'s images only in its opened body, as the
  file is on screen elsewhere (often the person's own attachment); every other call's images (pi-phone's screenshot
  tools, `fetch_content`, a codemode `image()`) are new and show under its line, closed or open.
- **Code in people's messages** (PP-351, pi-pocket #200/#201): `UserEntry` draws a message with `QuotedText` →
  `CodedText`, which finds Markdown's code only (`CODE`: a ``` fence on lines of its own, or a span closed by as many
  backticks as opened it) and leaves the rest to `MentionedText`, so `*` or `#` never change what was typed; a fence
  with a language is colored by `Highlighted`. Fenced data for Pi (`FencedText`) is untouched.
- **Edit a queued message** (PP-344, pi-pocket #194): `Commands.editQueued` (`POST /api/c/<id>/edit-queued`) takes a
  message that still waits in `InboxDoc` (not a command's card) back with `abortSubmission` and answers its first text
  part (no wiki pages) without `[from: …]`, split from its attached files; each file line maps to the session's own
  upload by its file name (`attachedFile`; on a machine the line names the copy there, same name), a document's
  ` → as Markdown` part dropped. Only its sender: the request id says who (`requestPerson`), a person's own (`u:`)
  for the composer's Edit; for Pi, `session_unsend` (`SessionControl.unsend`, deferred) takes back one its session
  sent with `session_send` (`p:` and `[via session #<root> …]`, stripped), whose answer now gives the message's number.
- **A message goes once** (PP-484, from pi-pocket 0.28: f5d693ee, 6043bfd0, de882e72, f4bc61b7, f1782983, a6053e8c,
  48b4404d). The box keeps no send of its own: `onTheWay` (composer.js, by conversation) holds the message, `!` command
  or extension command on its way (`beginSend`, `endSend`), so a box made again meanwhile (the composer is keyed by its
  conversation) shows it read only with Send off. Each send has one request id for its conversation and exact message
  (`requestFor`: its kind, words with quotes, and files), kept in `localStorage` (`pocket.sendRequest.<id>`) beside the
  draft until it is known sent (a 2xx); a lost answer, a 5xx, a refusal or a reload keep it, so the same message sent
  again reuses it and `Commands.submit` (`submissionByRequest`), the shell's `ShellRequestsDoc` and the extension
  commands' `CommandRequestsDoc` give back the first. Changed words end it (`update`), also when the same are typed
  again. Once it went, its words leave the draft (what was put in meanwhile stays), its quotes and files leave the box;
  text sent to the box during a send ("Send to Pi") waits until it ended. Edit on a queued message waits for a send on
  its way (`afterSend`), then names its conversation and goes to that conversation's box, or waits for one in
  `pocket.takenBack.<id>` (`takeBack`). Not taken: upstream's cross-tab wait (`after`), as pi-phone is one app per
  phone; b474df54 (a remote session's edit), as pi-phone's `uploadDirectory` refuses no machine session.
- **Interrupt and Stop keep the queue** (PP-567, from pi-pocket #299 and 53f1a942). Interrupt marks every message in
  `InboxDoc` `onAbort: "keep"` (Pi Durable 1.8) before it aborts the run (`Commands.#keepQueue`), then admits its own
  message ahead of them in one commit (`#firstAhead`): the kept items leave `items` while it is admitted (an idle
  conversation places what waits as an input comes) and come back behind it without their keep, so Pi answers the
  Interrupt first and the others after it, each still its own submission (its sender, Edit, `session_unsend`). This
  leans on `applyBoundary` picking by place in `items`, which `test/queue-kept.test.ts` holds. A batch of subagents'
  reports is not kept and not discarded: withdrawn, it goes back to its courier, which sends it again. A person's Stop
  (`POST /abort`, and voice) keeps people's messages the same way, held in the queue while the session is idle; the
  bar above the box (`HeldBar`, also after a failed run left messages) has Send now (`Commands.sendHeld`,
  `POST /api/c/<id>/send-held`: a `continue` submission, which places them), and each row keeps Edit and Withdraw.
  Stop still discards reports; `session_stop` (no `hold`) withdraws everything, as its words say, kept items too.
  Upstream takes the messages out (a handoff task, `HeldDoc`) and sends copies; pi-phone keeps them in place.
- **Nothing vanishes around a Stop** (PP-646, from pi-pocket 0.34.0 #556, #564, #569; `stop-gate.ts`). A Stop is two
  commits, the queue's keep and the abort: a message admitted between them was withdrawn by the abort, and one admitted
  while the aborted run wound down waited behind a run that starts no next one. `Commands.stops` (`StopGate`) knows each
  Stop of this process (`abort`, `stopFor`, an Interrupt) from its start until its run ended (`begin`), and every
  admission checks it in its own commit before it writes (`check`): `Commands.#admit` (a message, a report through the
  inbox), turn notes' commit (before any annotator is asked), a schedule's sending; the run's abort mark counts too (a
  spend limit's stop, the stall watch's). Held back, it throws `StopUnderway`, and `afterStops` admits it again once the
  Stop is over: it goes in after the Stop, as if sent a moment later (into an idle session, which also places what the
  Stop held). An Interrupt waits for a Stop under way; its own message goes in past its own stop (`#firstAhead`), and
  what comes meanwhile waits until it is in, then queues behind it. `test/stop-races.test.ts`.
- **A command quiet too long is stopped** (PP-569, from pi-pocket #329; `deadline.ts`). `withQuietLimit` wraps the env
  of every session's commands (`PocketApp.#wrapped`: Pi's tools here and on machines, goal checks): a call with no
  `timeout` of its own that prints nothing for `ConfigStore.commandQuietMinutes` (default 15, 0 never; quiet time on
  `performance.now()`, so a clock step or a phone waking from sleep counts none) is cancelled, which ends its process
  group, and its result is an `ExecutionError` saying so after what it printed, with a hint to pass `timeout`. The
  owner sets it in Menu › Machines (`CommandQuiet`, `POST /api/settings {commandQuietMinutes}`) or as
  `machines.commandQuiet`. Upstream ties it to its Background tasks extension; pi-phone has none, so it is a setting
  of its own. `test/command-quiet.test.ts`, `test/command-quiet-ui.test.ts`.
- **Back to main session goes up** (PP-572, from pi-pocket #302). Each route entry `back.js` writes keeps the route it
  was opened over (`history.state.pocket.from`; a replace keeps the one it replaces'). The composer's button calls
  `navigateUp` (`store.js`): when the subagent was opened over its parent, `upTo` goes back to the parent's entry (a
  traversal that the app follows, as a swipe back); otherwise (from the list, a notification, or with a layer open) the
  parent takes the subagent's place. Back from the parent then never opens the subagent again. Back itself is
  unchanged. `test/subagents-ui.test.ts`.
- **A shown file read again; a subagent's model** (PP-340, pi-pocket #187 and #185): each `openFile` request and each
  pick in the Files tile carries a new `n`, which `FileView` gets as `refresh` and reads the file again on, keeping the
  text on screen until the new text arrives (another path shows the loader). A subagent's top bar line has a model tag
  (`.title-model`, `shortModel`) that opens the model sheet: on a phone the composer hides its model chip while Pi works.
- **The boot screen's failure** (PP-342, pi-pocket #249): an inline script in `index.html`, before `app.js`, watches
  `error` and `load` in the capture phase until `app.js` has run: an `error` on that script (a module of its graph did
  not load: a content blocker, the network) or an `ErrorEvent` (a module threw as it ran) turns the static boot screen
  to `.boot.failed` with "could not start" and the reason, in the language i18n.js would pick (`pocket.language`, else
  the browser's: three sentences inline, as the catalogs are not loaded yet). The CSP hashes it like the other inline
  scripts (`appPolicy`). The Android shell's own stages (unpacking, starting, a failed runtime) stay on its status
  screen (`assets/status.html`), which hands over to the page only once the server answers. Not taken: the
  `fingerprint.js` rename (pi-phone has no such file).
- **A repeat does not pile up** (PP-571, from pi-pocket a58fde47 and 9983ea0f). At its time a repeating schedule whose
  last message (its request id for `runs - 1`, `sendingRequest`) is still `queued` in the session sends no other
  (`Schedules.#queued`; a phase run again after a crash that finds its own message sent counts it as sent): the time
  is skipped (`#skip`: `Schedule.skipped`, `skippedAt`, the next time; `runs` stays so the next check finds the same
  message), and the chat says it in one line from "Schedules", which counts while nothing else is said
  (`sayWhatWasSkipped`). The Schedules sheet, the Running now board and the schedule tool's list show the count. A
  one-time schedule never skips. A pause or resume hands the schedule to a new task that keeps the request id of the
  last message (`input.last`, 81ca1479). `test/schedules-queue.test.ts`, `test/schedules-ui.test.ts`.
- **Sleeping work wakes after a suspend** (PP-647, from pi-pocket 0.34.0 #561). Node's timers count on the monotonic
  clock, which stops while Linux or Android suspends (a phone in Doze without the battery exemption ignores the
  service's wake lock; a laptop or server image that sleeps): Pi Durable's own timer for a sleep then fired that much
  after its wall-clock time, so a scheduled message due during a night's suspend went out hours late. The app now arms
  the wake itself (`Harness.open`'s `onWake`, `#armWake`: one timer at the earliest sleep's time, from the harness
  clock, armed again in steps and when it fires early), only once startup's own `harness.resume()` ran, and
  `#watchClock` looks every 30 seconds whether the clock moved more than a second further than the monotonic clock;
  then it arms the wake again from the clock and resumes the harness, so work due meanwhile goes out at once and the
  rest at its time. `test/schedules-clock.test.ts` (a clock that jumps 31 minutes, one that jumps to 2 s before the
  time, a schedule due while the server starts).
- **A spend limit skips a repeat** (PP-596, from pi-pocket 0.33's c7ed30fb). `#stopped` marks a spend limit
  (`spend: true`) apart from nobody left to steer. In the commit that would send, a repeat held back by a spend limit
  skips that time (`Schedule.spendSkipped`, `spendSkippedAt`, the next time; `runs` stays) and the chat says it in
  `sayWhatWasSkipped`'s counted line, with the limit's words; a one-time schedule, and any schedule whose person can
  no longer steer, is cancelled as before. A count of its own, so the Schedules sheet, the Running now board and the
  tool's list keep saying why each skip was ("for a spend limit"); `held()` answers `skips`, and the board's held
  line says "At its time it is skipped" for such a repeat (`heldSkips`). `test/schedules.test.ts`,
  `test/schedules-ui.test.ts`.
- **Pause, windows, compact first** (PP-574, from pi-pocket #303, #324, #342). `Schedules.pause(id, paused, by)`
  (`POST /api/c/<id>/schedules/<sid>/pause` `{ paused }`, and the `schedule` tool's pause/resume with `by: "pi"`)
  sets `Schedule.paused`, gives the schedule a new task (`#handOff`) and aborts the old one,
  which finds it no longer its own (`ownedBy`) and ends; a paused task sleeps 30 days and looks again. Resumed, a
  repeat goes on from its next time still to come; a one-time one whose time passed goes out at once. The message is
  admitted in the commit that reads the schedule again, so a pause or cancel comes wholly before or after it. A repeat
  every so many minutes can have a window (`every 30m between 8:00 and 22:00 on weekdays`, `Repeat.window`): runs
  start at the window's start, a window whose `to` is at or before `from` ends the next day, and a run due late past
  the window's end (the server was down) waits for the next (`outsideWindow`, checked again in the sending commit).
  `compactBefore` (a repeat only): before each sending after the first, when the session is idle and no other schedule
  of it compacts, the conversation's `keepRecentTokens` (and its model's override) becomes the estimate of the last
  sending and all after it, `conversation.compact()` runs, the summary is placed, the settings come back
  (`ScheduleState.restore`, also in the abort), and the message goes out. The Schedules sheet has a Pause/Resume icon
  per row and a "compacts first" box under quick add; Running now shows a paused one with no times.
  Pi resumes its own pause at once; a person's (the owner's call) only after an approval card (`tool: "schedule"`,
  naming the schedule, who paused it and when) with `ApprovalRequest.allowedBy` = that person: `cannotAllow` lets them
  or the owner allow it, before the other rules, and anyone who can steer deny it; the cards show Allow only to them
  (`mayAllow` in `store.js`). Allowed, it resumes only if the same pause still holds; else the tool says it changed.
  `test/schedules-pause.test.ts`, `test/schedules-compact.test.ts`.
- **Archiving with repeating schedules** (PP-338, pi-pocket #215): archiving cancels no schedule. `updateSession`
  answers `{ repeating }` (the session's schedules with `every`, when it archived it), `POST /api/sessions/<id>` passes
  it on, `setArchived` adds a notice per session that opens its Schedules, and `SessionControl.update` gives it to
  `session_archive`, whose answer tells Pi to tell the person. The Schedules sheet marks each schedule of an archived
  session with a StateTag.
- **Image guard** (`image-guard.ts`, outermost on `models.streamSimple`): no image over 2000 px a side reaches a
  model (Anthropic refuses them in a request of more than 20 images). Sizes come from the headers; only bigger ones are
  scaled by Photon, one at a time. The whole history goes with every request, so each scaled image is kept by a
  SHA-256 of its base64 in an LRU of 32 MB and 128 images (`ImageCache`): scaled once per process (PP-198: 15 images
  scaled on every request, until the phone's server died). A failure in the guard (the Photon worker, WebAssembly out
  of memory) never fails the request or the server: one log line, the image goes as it was, or, in an Anthropic request
  of more than 20 images, a text note takes its place; the failure is cached too.
- **Downloads**: the viewer's Download asks `GET /api/c/<id>/download` (here or on the machine, up to 200 MB); in the
  app the bridge's `download` saves it to Downloads through MediaStore and notifies, elsewhere it is a browser download.
- **Ports** (`src/server/forwards.ts`, `web/sheets/forwards.js`): `ssh -N -L 127.0.0.1:<free>:127.0.0.1:<port>`
  with pi-env's `sshArguments` (without `ClearAllForwardings`); the phone's browser opens `http://127.0.0.1:<free>`.
- **Branches on a machine**: `branches.ts` takes a git runner; on a machine it is the folder access's git, and the
  chip's branch is asked of git there every 15 s (`Workspace.head`), the view rebuilding when it changes.
- **This phone** (`web/sheets/phone.js`): notifications, battery optimisation (the bridge), and **backup and restore**
  (`src/server/backup.ts`): a `.tar.gz` of the data folder (its database through SQLite's backup), `.ssh`,
  `.pi/agent`, `.config/gh`, `.gitconfig`. A restore is checked (only those paths), unpacked to
  `~/.pi-phone-restore`, and swapped in by the next start (`applyRestore`, before the database opens), what was
  there moving to `~/.pi-phone-before-restore/<time>/`. It takes an archive the size of the real data (PP-562; the
  1 GB limit is gone): the upload goes to a file as it comes (`receiveArchive`, never whole in memory), refused 507
  when its announced size, or the room left while it comes, leaves less than 512 MB free; the archive is listed once
  (`tar -tvzf`, line by line) for its members and the bytes they unpack to, and unpacked only with room for those.
  The sheet sends it with XMLHttpRequest (`apiUpload`) to show its progress. The server's 15-minute request limit
  holds: a 10 GB backup needs about 12 MB/s, which the app's own WebView on the phone has.
- **Storage** (PP-573, the owner's decisions of 2026-12-05; `web/sheets/storage.js`, `src/server/storage-cleanup.ts`,
  `session-remove.ts`, `db-maintenance.ts`, `artifact-delete.ts`). Measured on the phone's 9.6 GB database of
  2026-12-04: images in entries 6.2 GB, 3.7 GB of them before their conversation's newest head; archived sessions
  0.03 GB. So the cleanup does three things, at a start, before the storage opens (rows never change behind an open
  `Harness`): purge the rows of sessions removed for good, slim old images, compact.
  - **Removing** an archived session (the owner's; Pi's `session_remove` on a card each time, which only the owner can
    allow): one commit moves it from `pocket.sessions` to `pocket.deleted`, out of folder groups and rails, and retires
    its artifacts; then its schedules and live tasks stop, its clean worktree goes (branch kept), and its uploads on
    the phone go; a machine's stay (owner's decision). Each step again at a start until `done`. It stays when a session
    forked from it is still in the app (forks go first when both are chosen), when Pi works in it or its worktree,
    when the worktree has changes, an env file git ignores or another session in it, and for the Wiki capture session.
  - **The cleanup** (`pending-maintenance.json`, removed before it runs; `last-maintenance.json`, `running` until it
    ends): no Pi Durable schema 3, a `next_seq` behind the plan's (a restored copy), or less free than twice the live
    pages plus 512 MB, and nothing changes. Then `VACUUM INTO pocket.sqlite.before-cleanup` (rows counted against the
    database's; kept 14 days, left out of backups); the purge in one transaction (groups grow by owned subagents,
    owner conversation or owner task; a group stays with unfinished work or when a surviving conversation needs it as a
    fork's parent or an owner, to a fixed point); slimming in one transaction: in every conversation no fork reads,
    each `pi.tool-result` image before the newest head entry's `head` becomes a text block naming the tool, the file
    (its call's `path`, `file`, `url` or `artifact`) and the size; user messages stay. The model's context is
    unchanged, as it starts at that head. Slimming is the first of the row steps (`ROW_STEPS`: between the purge and
    the compaction, in order, each when its plan asks, with its progress; one that throws fails the cleanup before the
    compaction); the second is PP-587's move of the pictures left to files (`media`, see Pictures as files: the plan's
    `media` carries each conversation's place; it checks the room before each batch itself). Then `VACUUM INTO
    pocket.sqlite.compact`, rows counted and `quick_check`,
    the database closed (its log must be gone) and the file renamed over it: one write, room for one copy (owner's
    decision, instead of upstream's `VACUUM` in place). A stop before the rename leaves the database whole; the next
    start marks the record `stopped` and removes partial files. The record's purge marks `pocket.deleted` (`purged`,
    or `kept`) once the storage is open. The worker (`db-maintenance-worker.ts`) tells each step to the starting
    screen (`startup-step.ts`, stage `cleanup`).
  - **Going back**: `restore-cleanup-copy.json` puts the copy in at the next start and sets the database aside as
    `pocket.sqlite.before-restore` (with its log; 14 days).
  - **Removing a copy sooner** (PP-592, the owner's request of 2026-12-06: a 9.06 GB copy otherwise waits 14 days):
    `POST /api/storage/remove-copy` (`StorageCleanup.removeCopy`, the owner's; `app_action storage.removeCopy` on a card)
    removes `pocket.sqlite.before-cleanup` or a copy from before a Pi upgrade (`pocket.sqlite.before-pi-1.10`, the
    earlier `before-pi-1.8` and `before-pi-1.4`), only those names, with its `-wal`, `-shm` and `-journal`, and answers the status with the
    bytes freed. Refused (409) for the cleanup's copy while `restore-cleanup-copy.json` asks for it, and for any copy
    while `last-maintenance.json` says `running`. Storage's status lists the upgrade copies (`upgradeCopies`) so the
    sheet can offer the same button; `pocket.sqlite.before-restore` stays out: it is the database a going back set
    aside, and waits its 14 days.
  - **Deleting an artifact** (viewer and Artifacts card; `app_action artifacts.delete`): one commit retires every
    version's body (current-only documents: their revisions go), removes it from the index and from every rail, and
    keeps its last version in `ended`, so the artifact tool's next version for that id is past it.
- **Phone control** (PP-141, part A of epic PP-140: this phone; owner's decisions of 2026-10-25, wiki:
  `resources/sim-use-phone-control-research`): Pi reads and operates other Android apps on the phone.
  - **Android:** `PiAccessibility.java` is an accessibility service in pi-phone's own APK (config
  `res/xml/phone_control_service.xml`: window content, gestures, screenshots, interactive windows, view ids; both window
  events, so the node cache behind `getRootInActiveWindow()` stays fresh). It is off until the owner turns it on in
  Android's Accessibility settings (Android 13+ first wants App info › ⋮ › Allow restricted settings for a sideloaded
  app). `PhoneControl.java` long-polls `GET /api/phone/control` like `PiBrowser.java` and answers
  `POST /api/phone/control/<id>`: `status`, `front`, `apps`, `tree` (windows; the nodes of the app in front only, short
  keys, children fetched in parallel, a password field's text never sent), `tap`, `press`, `swipe` (`dispatchGesture`),
  `type` (`ACTION_SET_TEXT` on the node the server names, found again by window id and child path and checked to be
  where it was read, or the focused field; never a password field; Enter is `ACTION_IME_ENTER`, Android 11+), `button` (global actions), `open` (the app's launch
  intent, from the service, which Android lets start activities from the background), `shot` (`takeScreenshot`, Android
  11+, JPEG at most 2000 px, with the screen's size), `banner` (a `TYPE_ACCESSIBILITY_OVERLAY` over the status bar, "Pi
  is using your phone · N min" with Stop, and an ongoing notification with Stop). Ported from lycorp-jp/sim-use's
  bridge (Apache-2.0, `third_party/sim-use/`); no HTTP server on the device, no adb.
  - **Server:** `phone-control.ts`: the channel (`PhoneRequests("phone control")`), control sessions per device
  (`phone` now; other phones with pi-phone and devices behind a machine are later kinds of `PhoneDevice`) kept in
  `phone-control.json` with who approved, the conversation, the apps, the home screen's package and the end, so a
  restart keeps them; a timer and every call end them at their time. `phone-outline.ts` renders the tree as an outline
  numbered `[n]` like the browser's controls (port of sim-use's `AndroidOutlineRenderer` and friends: regions
  Top/Content/Bottom and toolbars, lists with their row count, clickable wrappers folded into their label, skeleton and
  dividers left out, a popup over the app listed alone, the keyboard; unlike sim-use a full-screen scrollable list stays,
  so Pi can scroll it by number).
  - **Scope:** a session touches only the apps on its card and the home screen; another app needs another card, unless
    the card follows along (`follow`, the owner's choice of 2026-10-25, after Samsung's Settings › Battery turned out to
    be another package): an app that comes to the front right after Pi's tap, long press or typing in one of the named
    apps joins (`followed`, saved, shown in the live line). One step only: not from a followed app, nor after back, home
    or recents, nor from the home screen. `screen()` reads again once an app joins, as the service held its nodes back.
    Never:
  `io.piphone` (Pi must not tap its own cards), the built-in lists (`NEVER_GROUPS`: banks and wallets, global and
  Vietnamese, crypto; password managers and authenticators) and the owner's own list, which only the owner changes, in
  Menu › Phone control (no tool: the owner's decision, an exception to "a tool for everything"). The server checks the app
  in front (`front`) before each act but open, back and home, renders only an allowed app, and sends the scope
  (`allowed`, `never`, `until`, and the apps' names) with every scoped request; the service checks it again against the
  app in front at that moment, refuses a session the owner stopped on the phone even before the server hears of it, and
  shows the session's banner again before it reads or acts when it is not up (pi-phone's process started again in a
  session the server kept), so Pi never has the phone without the banner.
  - **Tools** (`extensions/phone.ts`, permission `phone.control`, which the gateway's catalogue does not have, so no role
  on the team server has it; the owner's Pi only; plan mode blocks them): `phone_control` (start = a card, `form.type: "phone"`,
  `PhoneControlCard`, only the owner approves; stop; status), `phone_screen`, `phone_act` (tap, long_press, type a text,
  never into a password field, swipe, scroll, button, open_app, wait; each answers with the screen after it; typing a
  saved secret by name is for a later round), `phone_screenshot` (marks by element or area, in screen
  pixels). A device parameter, `phone` by default, for the later kinds.
  - **Stop:** the banner's and the notification's Stop (the service posts `POST /api/phone-control/stop` with the owner
  token), the session's live line in the app (`PhoneControlLine`, from `server.phoneControl` in hello and
  `phone-control` events to the owner's tabs), `phone_control stop`, or adding one of its apps to the Never list.
  Pi's next call says how and when it ended.
- **Voice** (PP-185, tasks PP-186 to PP-194; owner's decisions and approved plan of 2026-10-27, artifact `plan-voice`;
  wiki: `resources/codex-voice-for-pi-howaboua`): a voice call with the session's Pi, and Codex dictation, on the
  owner's openai-codex (ChatGPT) sign-in.
  - **Core** (`src/server/voice.ts`, PP-186): the token comes from the model runtime's auth (refreshed when it ran out)
    and stays on the server: never in what the page gets, the logs, a refusal's words (OpenAI's error text has it taken
    out) or the transcript. The page holds only the media.
  - **How a call is set up**, per live model, as the model check found it for this sign-in (and Settings › Voice says
    it): `key` (the server mints a 60 s key with `POST /v1/realtime/client_secrets` carrying the call's whole
    configuration, the page posts its SDP to `/v1/realtime/calls` with it and names the call, `rtc_…`), `server`
    (minting refused with 401/403 but a call is not: the page gives the server its SDP, the server posts it with the
    sign-in), or `codex` (`gpt-live-*`: ChatGPT's private calls endpoint, `intent=quicksilver`, never used unless picked).
    Not a fallback: each model's way is what the check found, shown with it. Checked live on 2026-10-27: minting,
    calls with a key or the sign-in, and joining a call by id all accept the Codex token.
  - **The model check** mints a key per candidate (and posts a made-up SDP offer only where minting is refused or for
    Codex's endpoint): a 404 hides the model. Setting a live or dictation model, a voice or a language checks it the
    same way first (a voice with the live model, a language with the dictation model); a refusal says OpenAI's reason
    and nothing is kept. Kept in `config.json` (`voice`, only what differs from the defaults; `voiceCheck`).
  - **Settings** (`voice.*` in the settings tools, owner only): live and dictation model, engine (android or codex),
    voice, language (auto or a code), mode for new sessions (work, chat, think), turns (hands-free: semantic VAD that
    stops the voice when you talk; tap; hold), progress (text or answer), cueSeconds (20), reader (live or device),
    dailyLimit (minutes or none), noise (near_field, far_field, off), eagerness (auto, low, medium, high),
    autoMuteSeconds (0 to 600, 0), muteKey (off, headset, volume, both; headset), proximityMute (false), vad (semantic,
    server; semantic), vadThreshold (0 to 1, two places; 0.7) and vadSilenceMs (200 to 3000; 500). A session's
    own mode in `SessionMeta.voiceMode` (`sessions.voiceMode`).
  - **The mic in a call** (PP-201: people near the owner were heard after he finished). Every change of the mic goes
    through one place (`setMic` in `web/voice-call.js`): the track off (nothing is sent) or on, the view, the
    notification (`update`: Muted / Unmute), and the server (`POST /api/voice/calls/:call/mic {muted, by, turns}`, in
    order; `VoiceCall.muted`, `micBy`, `turns`; a call begins with Settings › Voice's turns, muted for hold). The
    bridge's `session.update` on a mode change uses the call's turns, not Settings › Voice's. `by` says who: you, tap,
    auto, proximity, key, notification, hold.
    - **Tap to talk** (`turns: tap`): turn detection stays semantic VAD (it is what ends the turn); the mic opens with
      a tap and closes at `input_audio_buffer.speech_stopped` or `committed`, so what is said after the owner's turn is
      never sent. A call starts open for its first turn (starting it was the tap); switching to tap in a call starts
      closed. With Codex's `gpt-live` the turn ends only if its channel sends those events (untested).
    - **The quiet** (`autoMuteSeconds`, hands-free only): counted from the voice's end (`response.done`, again at
      `output_audio_buffer.stopped`; the device reader's last reading) and from the mic turning on; talking
      (`speech_started`) or the voice starting again stops it; still speaking when it ends counts again. Off (0) by
      default: hands-free stays as it was, and the owner turns it on where he wants it.
    - **Keys** (`muteKey`): "mic" from the app toggles the mic (tap: a tap; hold: the first press opens as holding
      does, the next commits and asks for the answer). A headset's button: `VoiceCallService` holds a `MediaSession`
      only during the call (playing state, so Android routes media buttons to it), HEADSETHOOK / PLAY_PAUSE / PLAY /
      PAUSE. The volume keys: only while the app's window (`dispatchKeyEvent`) or the side-key sheet
      (`onKeyDown`/`onKeyUp`) is in front, and then they do not change the volume; not a `VolumeProvider` (that would
      take the volume keys away everywhere). The notification's Mute toggles the same way.
    - **Proximity** (`proximityMute`, off by default: a speakerphone call is never at the ear). The rule: at the ear =
      the proximity sensor near (below its own range, at most 5 cm) and the phone not face down (accelerometer z above
      -7 m/s²). Away for 0.5 s is "away": the mic mutes (`by: proximity`); at the ear for 0.3 s is "ear": it turns on
      again only if the sensor muted it, never a mic the owner, tap to talk or the quiet muted. Hold to talk ignores it.
      A phone without the sensor says so once (a notice naming the setting); the call goes on.
    - **The view**: a wide mic button in words above End (Mute / "Mic off · Tap to unmute" on `--err-soft`; in tap to
      talk "Tap to talk" in the accent / "Listening"), in the voice view, the side panel and the assistant sheet (one
      `CallControls`); the status says why it is off (the quiet, the ear); Hands-free / Tap to talk / Hold to talk.
  - **Hearing in noise** (PP-195): calls and Codex dictation carry `audio.input.noise_reduction` (`{type: near_field |
    far_field}`, or null for off; `noiseReduction`), and hands-free's semantic VAD the setting's `eagerness`
    (`turnDetection`; low waits longer for the turn's end, which helps in noise). The page's own `session.update`
    (Hands-free / Hold to talk, `callInput` in `web/voice-call.js`) carries both from the same settings, so it never
    drops them. OpenAI took both noise types (calls and dictation), null, and each eagerness with the ChatGPT sign-in
    (2026-10-28, minting only: `~/work/tmp-ocu/codex-noise-check.mjs`); any other value is a 400, as the fake OpenAI
    answers too. The page also asks the mic for the browser's echo cancelling, noise suppression and gain control.
  - **One language** (the owner: two settings were confusing): the owner's dictation language is `voice.language`
    (Menu › Dictation sets it; `dictation.language` refuses the owner). `dictationLanguage()` gives it to Android's
    recognizer, where "auto" sets EXTRA_ENABLE_LANGUAGE_DETECTION among `LocaleList.getDefault()` (Android 14+;
    before, the phone's first language), and a browser takes auto as its own language. Others keep their own.
  - **Words to listen for** (PP-293, `voice.words`, `voice.wordsSessions`): OpenAI's transcription `prompt` in a
    call's key, the bridge's session and Codex dictation's: `wordsHint` joins the person's words (up to 800 characters,
    empty by default: a default fits one person only) and, with wordsSessions on, "Names:" the session's title and
    folder and the eight sessions used last (not archived); `POST /api/voice/dictation` takes the message box's
    `session`. Settings › Voice has a box (saved when left, Clear) and the switch.
  - **Turns by loudness** (PP-201, `voice.vad: server`): semantic VAD has no loudness threshold, so people talking
    near the owner could start a turn. With server, hands-free and tap to talk use `{type: server_vad, threshold:
    vadThreshold, silence_duration_ms: vadSilenceMs, interrupt_response: true, create_response: mode !== think}`
    (OpenAI's prefix padding, 300 ms), in the key, the bridge's updates and the page's (`callInput`); Codex dictation's
    `server_vad` gets the same threshold and silence (with semantic it keeps OpenAI's defaults). 0.7 by default, above
    OpenAI's 0.5: by loudness is for a noisy place. Semantic stays the default (calls as they were). OpenAI took
    thresholds 0 to 1 and silences 200 to 5000 for calls and dictation, and `create_response: false`, and refused 1.5
    and -1 with a 400 (2026-10-28, minting only: `~/work/tmp-ocu/codex-vad-check.mjs`); the fake OpenAI answers the
    same.
  - **Minutes** in `SpendDoc.voice` by day (seconds of calls and of Codex dictation), shown in Spend; a call or a
    dictation is refused once today's minutes reach the daily limit. Calls are in memory: a restart ends them.
  - **Bridge** (`src/server/voice-bridge.ts`, PP-187): once a `key` or `server` call is named, the server joins it by id
    (`wss://…/v1/realtime?call_id=`, the sign-in's headers) and sends `session.update`: the call's whole configuration
    but the model, its instructions with `<startup_context>` (the session's title and its last ~6000 characters of
    the owner's messages and Pi's text) and, in "Pi works", the tools `ask_pi({request})` and `stop_pi()`. ask_pi
    submits `[voice] request` (`VOICE_PREFIX`) as the owner's message, steering a busy Pi, answers the tool at once and
    asks for the ack. The bridge follows the session's view: Pi's new text is queued in pieces (`speechChunks`: two
    sentences, then paragraphs; `speakable` drops code and Markdown) and each goes as a system item (`Pi says: …`) with
    `response.create` only when no response runs (the next after `response.done`); a tool call with no text is a cue
    (`Pi is working: bash …`) when nothing was spoken for `cueSeconds`; with progress `answer` only Pi's last text,
    when the run ends. "Pi thinks": no tools, `create_response: false`; each transcript of the owner goes to Pi as it
    is and Pi's words are read out (`Read aloud: …`). Codex's `gpt-live` has no sideband: the page passes the data
    channel's events (`POST /api/voice/calls/:call/events`) and gets the server's as `voice` events; a
    `delegation.created` goes to Pi and Pi's words to `delegation.context.append` (channel `speakable`). OpenAI
    closing the sideband ends the call (its minutes count).
  - **Transcript** (PP-188): a request handed to Pi is the owner's message `[voice] …`, shown with a "voice" mark. What
    else was said goes in a `pocket.voice` entry (`VOICE_ENTRY`, `Commands.voiceTurns`, written when a response ends:
    the owner's words unless they went to Pi in that response, and the voice's) shown as quiet rows. What the voice says
    for Pi (Pi's words read back, cues) is not kept again. In "Chat only" the entry carries a model message
    (`[voice chat, before this message] …`), so Pi gets the talk with its next message, as `Commands.note` does;
    otherwise none: Pi never sees it. Secrets are redacted as in messages; export and peeks show the rows.
  - **The view** (PP-189, `web/voice-call.js` the call, `web/voice-view.js` the view): the message box's waveform button
    (beside the mic, which stays dictation) starts a call in the session, one at a time in the app. The page asks the
    server for the call (`POST /api/c/:id/voice/call`), opens the mic (echo cancelling, noise suppression), makes an
    `RTCPeerConnection` with the mic's track and a data channel (`oai-events`), and posts its offer: with the key to
    OpenAI (`connect-src` allows exactly `…/v1/realtime/calls` besides the app's own server, `voiceConnect` in
    `http.ts`; OpenAI answers with `Access-Control-Allow-Origin: *` and exposes `Location`, checked 2026-10-27) and names
    the call (`joined`), or to the server (`sdp`). The key is used once and not kept. The view is a `PanelHost` panel
    (`voicing` before the browser's and computer's): full screen over the chat on a phone, at the right on wide screens;
    Back or × hides it and the call goes on (the button, lit, shows it again). It is built from the assistant sheet's
    parts (`assist-words`, `assist-wave`, `assist-controls`, one loud button) and the panels' bar, with the session's
    last turns above: what you say as heard and what the voice says (the data channel's transcription and transcript
    deltas), a wave from the mic's or the voice's loudness (Web Audio analysers), Mute (the track disabled: silence
    goes, the call stays), End (red), Type instead, the status with the time, and Hands-free / Hold to talk for this
    call (a `session.update` on the data channel: semantic VAD, or none; holding enables the track and clears the
    buffer, letting go commits and asks for an answer, not in "Pi thinks"). A pending approval shows "Pi needs your
    OK": approvals stay a tap in the chat. The mode chip (and a Voice row in the model chip's menu) sets the session's
    mode; a call going on follows (`VoiceBridge.modeChanged`: a new `session.update`, no hang-up). The call going (not
    End) after 50 minutes starts it again, with the session's context; earlier, the view says it ended. A spoken
    request's title is its words, not `[voice]`.
  - **Settings › Voice** (PP-190, `web/sheets/voice.js`, Menu › Voice, `?sheet=voice`): the live models of the last
    check with their way (`short-lived key`, `through pi-phone`, `Codex's own · private`), Check again, voice (the
    realtime voices; the server checks the pick with the live model), language (auto or a code), the defaults for new
    sessions, progress and cue seconds, reader, dictation engine and model, the daily limit and today's minutes. Each
    choice is `POST /api/settings {voice}`, checked as Pi's `setting_change` is. Settings › Dictation has the engine too.
    **Codex dictation** (`web/codex-dictation.js`): a SpeechRecognition-shaped recognizer `voice.js` uses when the
    engine is codex (the owner's, WebRTC and a mic at hand): a short-lived key for a transcription session
    (`POST /api/voice/dictation`), the page's own offer to OpenAI, `…transcription.delta` as words coming and
    `…completed` as settled, one result per item; Stop commits the buffer and waits up to 2.5 s for the last words, then
    ends (`…/dictation/:id/end` counts its seconds). **Spend** shows voice minutes today and this month, and the daily
    limit (Change opens Settings › Voice).
  - **The app** (PP-191, `VoiceCallService.java`, `VoicePage.java`, `MainActivity.java`): the WebView's
    `onPermissionRequest` grants `RESOURCE_AUDIO_CAPTURE` only to the app's own origin (`http://127.0.0.1:8787`), only
    for audio (anything else asked is denied whole), and only once Android allows pi `RECORD_AUDIO` (asked then, the
    first time; the request waits for the answer). The page tells the window of its call through `PiPhoneApp.voiceCall`
    (`{state: start | update | end, session, title, muted, muteKey, proximity, handOver}`, `web/voice-call.js`): a foreground service
    (`foregroundServiceType="microphone"` and `FOREGROUND_SERVICE_MICROPHONE` declared for a later targetSdk; at 28 a
    plain foreground service keeps the mic) shows the call's notification (`Notification.CallStyle.forOngoingCall` from
    Android 12, with Mute; before, an ongoing notification with Mute and End; a chronometer; a tap shows the call), and
    holds the audio: focus `GAIN_TRANSIENT` (voice communication), `MODE_IN_COMMUNICATION`, and the route (Android 12+:
    `setCommunicationDevice` to a BLE or SCO headset, else wired or USB, else the speaker; before: Bluetooth SCO when a
    headset is there, else the speaker unless wired), all given back on end. Mute and End reach the page as
    `__piVoiceAction("mute" | "end")` (`VoiceCallService.page`, set by the window whose call starts). While a call runs
    the WebView's renderer keeps its priority hidden (`setRendererPriorityPolicy(IMPORTANT, false)`); the WebView is
    never paused. The window going (swiped away) ends its call and the notification. A notification tap opens
    `/s/:id?voice=show`; `?voice=start` starts a call there (`voiceFromShell`).
  - **Pi thinks and its reader** (PP-193): the live model never answers (`create_response: false`, no tools); each
    transcript of the owner goes to Pi as `[voice] …`; Pi's words (`speechChunks`) are read by the reader setting.
    `live`: a system item `Read aloud: …` and `response.create` with "read it exactly as written", one response at a
    time. `device`: the server sends the page `voice {call, say}` (`BridgeHost.say`) and the page reads it with the
    device's own voice, one after another (`readOut`): in the app Android's text-to-speech (`Speech.java`, the bridge's
    `speakAvailable`/`speak(id, text, language)`/`stopSpeaking`, events to `__piPhoneSpoken`; voice-communication
    audio, the phone's engine as the person set it up: pi-phone runs no model for it), in a browser its speech
    synthesis. The language is Settings › Voice's (the device's own for auto). Talking over it (`speech_started`) or
    holding to talk stops it and drops what waits. A device with no voice does not start a call in Pi thinks with this
    reader: it says to pick the live model (no other reader takes its place). OpenAI's text-to-speech is not a reader:
    `/v1/audio/speech` refuses the ChatGPT sign-in (429 `billing_not_active`, checked 2026-10-27,
    `~/work/tmp-ocu/codex-tts-check.mjs`). The reader's first name, `android`, reads as `device`.
  - **The side key and home** (PP-192): `assistant.talk` (`dictate` or `call`, Menu › Assistant's "When the sheet
    opens", Pi's `assistant.talk`). With `call` the sheet starts a call in its target session instead of listening (a
    new session is made first); its waveform button (while listening, after sending, after nothing heard) does so for
    this time. The call's controls (`CallControls`, shared with the voice view) take the sheet's foot, the session's
    transcript above. The sheet's WebView grants the mic like the window's but cannot ask Android: without it the sheet
    says so and sends the person to pi-phone. The sheet's bridge `voiceCall` starts the same notification; when the
    sheet hides (`onHide`) it calls `__piVoiceHandOver` (the page ends its call with `handOver`, so the notification
    stays) and starts the app's window with `EXTRA_VOICE_START` (and `EXTRA_VOICE_BACK` unless Open took the person
    there): the window starts a new call in the same session (startup context carries the talk so far) and, once it is
    up, goes back behind the app that was in front (`moveTaskToBack`). A call ended while it is still being set up ends
    on the server too (`STALE` in `voice-call.js`). Home: **Voice** beside New (the session list; on the desktop's home
    beside New session; in the sidebar only its waveform) makes a session titled Voice in the default folder and calls
    in it, with Settings › Voice's mode and turn-taking for new sessions.
  - **Routes:** `POST /api/c/:id/voice` (mode), `POST /api/c/:id/voice/call` (start), `GET /api/voice`,
    `POST /api/voice/check`, `POST /api/voice/calls/:call/{sdp,joined,end}`, `POST /api/voice/dictation[/:id/end]`,
    `POST /api/settings {voice}`. Tests: a fake OpenAI (`test/support/fake-openai.ts`).
- **Computer control** (PP-178, epic PP-175; owner's decisions of 2026-10-26, mockup v3; wiki:
  `resources/open-computer-use-for-pi-phone`): Pi reads and operates desktop apps on the owner's machines, through
  Computer use (ocu, the machine tool of PP-177), as phone control does Android apps.
  - **Transport:** one `ocu mcp` per control session, from its start to its end (ocu keeps each app's element numbers in
    its own memory), as `ssh <pi-env's sshArguments> sh -c '<script>'` with the machine's key: JSON-RPC lines over its
    stdin and stdout (`ocu-client.ts`, calls one at a time). The script checks the ocu wrapper
    (`~/.pi/mobile/tools/bin/ocu`), runs the machine's **desktop setup line** (Menu › Computer control, or Pi's
    `computer_control setup`, whose new line waits for the owner's card, PP-230; kept in `computer-control.json`: the
    owner never edits a file) and execs `ocu mcp`. ocu
    finds the desktop's display and buses itself; a virtual desktop's environment script goes in the setup line.
  - **Windows** (PP-179, `computer-windows.ts`; sessions there run on the computer-use driver since PP-692, below, so
    what follows is only kept until PP-694 removes it: the status, the task's removal on a card, the menu's API): Windows'
    sshd runs what pi-phone starts in session 0, where UI Automation sees no window. So ocu ran in the owner's signed-in
    desktop session behind pi-phone's **bridge**:
    - **The task:** "pi-phone ocu", a per-user scheduled task registered with `Register-ScheduledTask` as the user ssh
      signs in as, `LogonType Interactive` ("run only when the user is logged on": no password is stored or asked) and
      `RunLevel Limited` (never SYSTEM, never elevated); triggers at that user's logon, and pi-phone starts it on demand
      (`Start-ScheduledTask`) when a connection finds no bridge. Settings: on battery too (a `schtasks` task stays Queued
      on battery: wiki `resources/1password-cli-windows-laptop`), no time limit, `IgnoreNew`. The action is
      `conhost.exe --headless powershell.exe -File bridge.ps1 -Tools <machine tools>`: Windows PowerShell 5.1, on every
      Windows, so no new runtime; a console without a window, which ocu and the PowerShell it starts per call share.
    - **The bridge** (`BRIDGE`, ASCII, as PowerShell 5.1 reads a file without a BOM as ANSI): a TcpListener on
      127.0.0.1 alone, on a port the system picks; at each start a new 32-byte random token, written with the port and
      its pid to `bridge.json`, whose ACL is the user's alone (no inherited entries). A connection's first line is JSON
      with the token (compared in constant time; a wrong one is refused and logged without it). `run: "mcp"` starts
      `tools\ocu\<version>\ocu.exe mcp` (the version checked to be only a version) with its own window-less console and
      passes bytes both ways until either end closes: the same MCP as over ssh's stdio, one ocu per connection, so
      `OcuClient` is unchanged. `run: "sign"` shows the sign: a Windows Forms window (C# through `Add-Type`), topmost,
      `ShowWithoutActivation` and `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` (it never takes the focus from the app Pi
      works in), titled `pi-phone` (so never controlled), with Stop; it speaks the GTK window's `ready`/`stop` and goes
      when the connection closes. Each connection runs in a runspace of an STA pool; a mutex keeps one bridge per
      session. Its log (`bridge.log`) never has the token.
    - **The connection:** `connectScript` (Git Bash, then PowerShell by `-EncodedCommand`, so no quoting) reads how the
      machine stands and the bridge's port and token, starting the task first when the user is signed in; it exits 20
      (not set up) or 21 (nobody signed in: explorer.exe of that user in a session other than 0), else prints `bridge
      <port> <token>`. pi-phone opens the port through `forwards.ts` (to 127.0.0.1, as for Chrome's DevTools; one
      forward per bridge port, closed after its last connection) and `connectBridge` makes the connection a process
      (`OcuProcess`) for `OcuClient` and the sign. The token is only in memory and that connection: never logged, in an
      error, or in what Pi reads. Every check above is the same; Linux is unchanged.
    - **Status:** ready, not set up, or not logged on (`windowsState`: the task, explorer of the user in a desktop
      session, LogonUI there for a locked screen, the bridge's pid alive); `computer_control status` and Menu ›
      Computer control show it. A locked screen is ready, said so: UI Automation reads, input does not arrive.
    - **Setup:** `computer_control setup` with `task: install | remove` asks the owner on a card whose subject is
      `taskPlan` (what is made, for whom, and the registration's PowerShell whole); only then the install script writes
      `bridge.ps1` from its input and registers and starts the task, or the remove script unregisters it, stops the
      bridge by its command line and deletes `~/.pi/mobile/computer`. The owner's tap on Set up or Remove in Menu ›
      Computer control is their yes (`POST /api/computer-control/windows`). A desktop setup line is refused on Windows.
  - **Server** (`computer-control.ts`): sessions per machine (one at a time), kept in memory; a restart ends them (their
    ocu and window went with the server; `ended` says so) while the Never list and setup lines stay. Every call is
    checked before ocu gets it: the session's apps by name or window title (and, with `follow`, apps that appear in
    ocu's list right after Pi acted in a named one: one step, never the Never list); never pi-phone itself (its window's
    app name), the phone's two groups as desktop names (`NEVER_GROUPS`, matched in an app's name, id and window title)
    or the owner's own list (Menu only; adding one ends a session using it); no `set_value` into a `[password]`
    element, no `type_text` or character key while the focused element is one (ocu's outline, `computer-outline.ts`;
    pi-phone's ocu build refuses too); an element number only while ocu's newest read still has the same element there
    (the panel's reads renumber: Pi reads again when it moved); and nothing while the owner has taken it over.
  - **ocu 1.1.2-pp.3** (PP-270): `computer-outline.ts` reads `Snapshot:`, `Window id:`, `Other windows:`, `Covered:`,
    `Screenshot omitted:` and the `Error: <code> retry=… suggestion=…` line, and an element's ` States: …` (checked,
    focused, disabled, …) apart from what it is, so a focus or a tick never makes "no longer what you read". Every action
    names the newest read of its app (`snapshot_id`, from `live.outlines`, the panel's reads included, after pi-phone's
    own check between Pi's read and that one) and, when the app's name matches more windows, its `window_id`; ocu then
    checks the element against the live window and refuses a stale one with `stale_ref`, which Pi is told plainly ("read
    it again", nothing was done). Only the owner's Take over tap sends `headed: true` (a real click at a point); Pi's
    click at a point is refused here until the real-mouse mode (PP-267). Parts other windows cover come black in the
    pictures, `computer_screenshot` lists them, the panel says so in a line under its status (`cover`), and a window
    minimised or wholly covered gives ocu's reason instead of a picture.
  - **The window on the machine** (`SIGN`; on Windows the bridge's, above): a GTK 3 window through python3-gi (which ocu needs on Linux anyway), on
    top, never taking the focus, "Pi is using this computer until HH:MM" and Stop, its app named `pi-phone` (so never
    controlled). It is a second ssh process: `ready` when shown (the session starts only then, else nothing starts),
    `stop` when pressed; it goes when its input closes. Stop pressed while ocu still starts ends the session at once.
  - **Ends:** at its time, on Stop (the machine's window, the panel's foot, Menu › Computer control), `computer_control
    stop`, 20 s after Pi's run ends unless another starts (`runEnded`/`runStarted`, as phone control), a Never-list
    change, or ocu ending.
  - **Tools** (`extensions/computer.ts`, permission `computer.control`, not in the gateway's catalogue: owner only, not on
    the team server; plan mode blocks them): `computer_control` (start = a card, `form.type: "computer"`, machine, apps,
    the minutes Pi asks for, 5 to 60, required; stop; status, with a machine its apps; setup), `computer_screen` (ocu's
    outline and the time left), `computer_act` (click, double or right click by element (a point of the window's
    picture waits for the real-mouse mode, PP-267), set_value, type_text, press_key, scroll, secondary_action, wait; answers with the window after it;
    set_value and type_text take `secret: "NAME"` instead of value or text, as `browser_type` does: the secrets
    module's hook checks the folder, machines and ask-first (`browserSecretNames` covers `computer_act`), the value goes
    to ocu alone with `allow_password_input: true`, and what Pi reads, the panel's status and the card say
    `[secret NAME]`. A password field takes only that: plain text or a character key there is refused before ocu,
    pointing to `secret` or `computer_sign_in`), `computer_run` (PP-180, `computer-run.ts`: browser_run's loop for a
    window: each step reads ocu's outline through `ComputerControl` (so every computer_act check holds), offers CLICK on
    elements that are not containers, SET_VALUE on fields (roles by ocu's AT-SPI and UI Automation names; Linux's
    `text` with a value or action, never Windows' label `text`; disabled and readonly left out), PRESS_ENTER, TAB,
    ESCAPE, SCROLL on the largest list or document, WAIT, DONE, BLOCKED; asks the same run model with the same answer
    checks (`readAnswers`, `concealSecrets`: a `{ secret }` value goes to ocu by name and reaches the run model as
    `[secret NAME]`); a window changed under a step is read again up to 3 times; stops on needs_value, stuck_loop (3
    unchanged), unverified_done, budget (steps, 10 min); its report is `report()` fenced with `fencedScreen`; charged
    like browser_run; its secrets go through `browserSecretNames`),
    `computer_screenshot` (PNG, marks by element or area; what the owner typed on a sign-in card blacked out over
    every mark), and `computer_sign_in` (PP-183, modelled on `browser_sign_in`): Pi names the username, password or
    code field by its number from its newest read (each still the element it read; a username that is a password
    field is refused), in the session's apps (Never list included); a card, `form.type: "computer-sign-in"` (machine,
    app, fields with fixed labels Username, Password, Code: never the window's words; for a sign-in, not a code alone,
    the Secrets name `LOGIN_<MACHINE>_<APP>` and whether one is kept). The owner answers it at
    `POST /api/computer/asks/<id>` (`answerComputerSignIn`, owner only; a plain Allow is refused): typed values or
    the kept sign-in go through `ComputerControl.fill`, ocu's set_value with `allow_password_input: true` per element,
    only while the asking conversation's session controls the machine; Remember saves the username and password as
    JSON in Secrets with ask-first. Not now fills nothing. The values never reach Pi, the transcript, the model or the
    log: `computer-typed.ts` keeps each (with the element it went into) for the session, and every ocu text Pi gets
    afterwards (`screen`, `act`, `picture`, errors) reads it as `[username for <app>]`, `[password for <app>]`,
    `[code for <app>]`; `computer_screenshot` blacks out that field and every element whose name or value shows a
    value; a value under 3 characters in a field that shows it withholds the window (text and picture) while it shows,
    as PP-228 does in Pi's browser. The panel's pictures are the owner's own view and are not masked, as the browser
    panel's are not. ocu cannot start apps: Pi asks the owner to open one.
  - **The panel** (`web/computer-panel.js`), built from the browser panel's parts and classes (`pb-*`): the top bar's
    monitor button, docked where Files and the browser go (one panel at a time; `computerOpen`), covering the screen on
    phones with the small preview above the message box while Pi acts. Tabs are the session's windows; the status line
    is what Pi does; the picture is ocu's screenshot (`computer-frame` events to tabs that watch,
    `POST /api/computer/watch`), after each action and every 3 s while watched and Pi is not acting, with the box on
    the element Pi last acted on (`.cu-hit`, in fractions of the window); the foot has the session, minutes left and
    Stop. **Take over** (owner's choice B): Pi's calls are refused until Hand back; a tap on the picture is ocu's click
    at that point, text and keys (Enter, Backspace, Tab, Escape, arrows) go to the field in focus, a password field too
    (owner's decision 2026-10-27: the owner may type passwords there; Pi never types one as text). Only these calls
    send ocu `allow_password_input: true` (ocu 1.1.2-pp.2's per-call opt-out), so ocu's own guard stays for every
    other call. Each answer says whether the focus is in a password field; the panel's hidden field is then
    `type=password` (`autocomplete=new-password`), as the browser panel's. What the owner types is never logged, put
    on the panel's status or box, or kept. Routes: `GET /api/computer?session=`, `watch`, `tab`, `take-over`, `input`, `stop`.
  - **Menu › Computer control** (`web/sheets/computer-control.js`, phone control's parts): the setup steps, each machine
    (state: ocu's or the computer-use driver's version, or not installed or not current; Linux's setup line with Save;
    Check, which lists what ocu or the driver reads, the app in front and those never touched marked; Stop), the Never
    list, how cards work.
    `GET /api/computer-control`, `never`, `prepare`, `check`, `stop`.
  - **Tests:** `test/support/fake-ocu.ts` answers ocu's MCP for a few apps (a demo window with a password field, an
    editor, 1Password, a ticker whose numbers move, a help viewer opened from the demo) and plays the window on the
    machine; `computer-control.test.ts` and `computer-tools.test.ts` (the tools through the app);
    `computer-control-ui.test.ts` (Chromium: the card, the panel, take over, the sheet).
  - **Computer-use drivers** (epic PP-688, owner's decision 2026-12-27: ocu goes; badlogic's Windows and macOS drivers
    and our own Linux one, all on pi-roam-computer-use's protocol 2). `src/server/computer/` (PP-691), after its
    `protocol.ts`, `driver-process.ts` and `drivers.ts` (MIT, `third_party/pi-roam-computer-use/`):
    - `protocol.ts`: frames (u32 length, u8 kind with a more-follows bit, u32 id, body), messages over 64 KiB in pieces
      that may mix, the decoder, the request types.
    - `driver-client.ts`: `DriverClient` is one driver, started by pi-env's daemon over the machine's connection
      (`openProcess`, plain pipes; `places.processConnection`), its stderr only its log. It must say hello with protocol
      2, its version and system within 60 s, or it is refused. Requests go by id, a picture's bytes before its answer; a
      caller giving up or 45 s without an answer sends `cancel` (the driver does not begin it or stops halfway).
      `DriverClients` keeps at most one per machine, started at its first use and shared, ended 5 minutes after its last
      use. While kept (a control session) it hears `ping` every 2 minutes (a driver ends itself after 10 silent
      minutes), and one that does not answer a ping in 90 s is ended as hung. A driver that ends by itself fails the
      request in flight with its log's last line, which is never sent again (an action may have been done), and starts
      again on the next use. Three deaths in 5 minutes pause it until the first is 5 minutes old, with the last reason.
      A machine without the driver fails with its command's error (no death).
    - `backend.ts`: `ComputerBackend`, what computer_* tools talk to (PP-692): status, apps, tree, screenshot, act, keep,
      stop, with typed answers; refusals are `DriverFailure` with the driver's code (`locked`, `in_use`, `ambiguous`
      with `candidates`, ...). pi-phone's own rules (card, apps, Never list, password guard, asking first) stay in the
      tools above it.
    - Tests: `test/support/fake-driver.ts` speaks the protocol with frame code of its own (Notepad and Calculator,
      a slow, a hung and a dying button, a locked screen, pictures in pieces), run by pi-env's local daemon in
      `test/driver-client.test.ts`: no Windows in CI.
    - **Computer control on the driver** (PP-692): Windows and macOS machines (`engineOf`: `windows`, `darwin`) run
      their sessions on the driver; Linux stays on ocu (the owner's decision of 2026-12-29) though `cu-driver` has its
      Linux builds since PP-693, until its sessions move to it and PP-694 removes ocu. A Windows or Mac machine needs `cu-driver`
      at `CU_DRIVER_TOOL.version` (no fallback to ocu: the error names Install tools). `app.ts` makes one
      `DriverClients` (connection `places.processConnection`, command `cuDriverStart`); `ComputerControlOptions.driver`
      gives a machine's `driverBackend`, `open` starts the sign by pi-env (`openProgram`). A session starts the driver
      first (`status`: `problem`, missing permissions refuse it), then the sign, then `keep()`s it (pings) until it
      ends.
    - **Reads** (`computer/driver-view.ts`): `apps` (pid, in front, other windows) and `tree` become ocu's outline
      text, so Pi reads as it did and `parseOutline`, `computer-run.ts` and `computer-typed.ts` work unchanged: `[n]`
      numbers are pi-phone's (`RefNumbers`): a ref keeps its number while its driver runs (a number never names another
      element; the driver says `gone` for a dead ref), new refs get the next. Every element a read, an answer or a
      candidate list showed is kept with the window it was in (`known`), so an action by number names its ref and
      window. A driver that ended clears them (`onEnd`): old numbers name nothing until the window is read again.
      Toggles' `0`/`1` read as the state `checked`; `password` as `[password]`, its value never shown; values on one
      line, 500 characters (20,000 with `full`); `Screen locked:`, `In front:`, `More:`, `Scrolled out:` lines.
    - **Actions** (one vocabulary for both engines, `ComputerAction`, the driver's verbs): `press` (element, or
      `menu` "File > Save"; `choose`; `contextMenu`), `type` (`replace`; into the field in focus without an element),
      `key` (`count`), `scroll` (pages of the element's or window's height, as `dy`/`dx`), `click` (element or a
      point of the picture, divided by its `pixelsPerPoint`). An element by `index` or by `label`/`role`: pi-phone
      finds it (the driver's `tree` with that label and role, then the same label over one that starts with it over
      one that holds it), so the risk card sees the real element; several that fit are refused, numbered. On ocu the
      same verbs map onto its tools (press = click, type with `replace` = set_value, type without an element =
      type_text, key = press_key); what ocu cannot do (`menu`, `choose`, `window`, a key or text into a named element
      without `replace`, `count`) is refused before it is asked. The real-mouse mode (`ComputerSession.realMouse`,
      `real_mouse` on start, shown on the card) is the driver's `mayDisturb` on every action, and needed for any click
      on the driver and a point click on ocu (`headed`). Risk cards: the element, the menu path's last item and the
      choice; Enter or Space the focused element.
    - **Answers:** what it did, the driver's notes (`chose`, a menu's items closed again, `arrived`, `note`,
      `raised`), `Surroundings: unchanged (…)` or `changed: in front A → B; keyboard …; pointer …; the windows' order`,
      then the window read again (pictured too while a tab watches). The panel shows the change in a line
      (`ComputerPanel.moved`), cleared by the next action that changes nothing. Refusals in Pi's words
      (`refusalText`): `in_use`, `busy`, `gone`, `ambiguous` with numbered candidates, `may_disturb` (the real-mouse
      mode), a broken promise (`took_focus`, `raised_window`, `moved_pointer`, `took_keyboard`: done, said so), `locked`
      as `ComputerLocked`, to which the tools add how the owner unlocks it (Chrome Remote Desktop on Windows, PP-263).
      The fork reads while locked (PP-690), so `computer_screen` says `Screen locked:` and actions are refused.
    - **pi-phone's guards on top:** the card and the apps it names, the Never list and administrators' apps (the
      driver's `administrator`), plain text or a character key into a password field refused (the element's
      `password`, or the newest read's focus), a secret or a sign-in card's values typed by the driver itself
      (`replace`), hidden in everything Pi reads; Take over's tap is the driver's click with `mayDisturb` at the
      picture's point, its text and keys `type`/`key` into the focus.
    - **The sign** (`computer/sign.ts`): Windows: a launcher by pi-env (PowerShell, `-EncodedCommand`) writes the
      window's script to the user's temp folder, registers a one-shot task (the user, `Interactive`, `Limited`, no
      trigger) running it in `conhost --headless` in the signed-in desktop, connects to the named pipe of a random name
      the window serves with an ACL of the user alone (a stronger client may open a weaker server's pipe), deletes task
      and file once connected (20 s, else "is someone signed in?"), then passes `ready`/`stop` on; the window is the
      bridge's Windows Forms one. macOS (untested: no Mac yet): osascript's dialog with Stop, refused when it ends at
      once. Live check of the sign and the actions waits for PP-689 (the owner's laptop unlocked).
    - Tests: `computer-driver.test.ts` (the control on the fake driver: reads, numbers, labels, typing and passwords,
      menus and risk, clicks and the mode, refusals, lock, apps and follow, Take over and sign-in, a dying driver),
      `computer-windows-tools.test.ts` and `crd-app.test.ts` (the tools in the app), `computer-windows-ui.test.ts`
      (Chromium: the menu's rows, the card, the panel's note).
- **Terminal** (`src/server/terminal.ts`, `web/terminal.js`): a shell in a pseudo-terminal through pi-env's
  `openTerminal`, on a machine over its connection or on the phone through a local daemon (pi-env's Android build;
  PiService sets `SHELL` to the bundled bash). Owner only, and only from the app's own page (`Origin`), at
  `/api/terminal`. A shell outlives its WebSocket (a phone drops it in the background): it waits 15 min with the
  last 256 KB of its output, and a socket with its `id` takes it up again; `close` ends it. Input sent before the
  shell is up is queued. Paste and Select (a finger cannot select in xterm.js) open a text box over the screen. xterm.js 6 (ES modules, served from
  `/vendor/`) in a full-screen sheet with a row of keys a phone lacks (Esc, Tab, sticky Ctrl, arrows). Opened from the
  session menu, the launcher, and a connected machine's row.
- **The session list** (`web/sessions.js`, after T3 Code's sidebar v2, MIT, owner's choices of 2026-10-19): a scope
  picker (`pocket.sessionScope` on the device: `all`, `group:<id>`, `folder:<cwd>`, `archived`) in place of the tabs;
  sections Pinned, Active (newest first; a group's `task` sessions under its `lead`), and Settled (folded; `open:settled`
  in `pocket.closedGroups`). `settledOf(session)`: never while busy or waiting; `SessionMeta.settle` `{state, at, reason}`
  settles until activity (`updatedAt` past `at` + 10 s), or keeps active (Un-settle); otherwise a day idle settles.
  Sessions get `group` (`{id, title, role}`) from an extension (`host.groupSession`: a project's team) and `settle` from
  the Settle action (`POST /api/sessions/<id> {settled}`), `session_settle`, or `host.settleSession` (a task run ended, a
  branch merged). Rows: where (project, folder, machine), pin, time or working time (`busySince`); title; task ref and
  branch, or why it settled; status on the right.
  **Hundreds of sessions** (PP-491, from pi-pocket 0.28: 28aecb15, d932290f). As the rows change wholly (it opens,
  another scope, a search starts or ends) a screenful draws at once (`firstRows`, the window's height kept from its
  `resize`, as reading it after a draw laid the page out), the rest `ROWS_PER_FRAME` (40) a frame; a list that opens
  scrolled draws down to where it was, and a search's matches past the screenful wait for the typing to pause
  (`TYPING_PAUSE`). A row is one `memo` component (`ui.js`) that gets words, not clocks: `when` (`whenOf`) for the
  minute and the working second, `hit` (`hitOf`) for a search, `number` only under 9; only the first 30 rise in.
  `content-visibility: auto` with each row's usual height (`three-lines` when it has a third line), the 2px between
  rows its own padding. The search's haystack is kept per session object (`haystackOf`), and matches are marked by the
  browser (CSS Custom Highlight API, `::highlight(session-search)`, static ranges; `withMark` where it is missing), so
  rows that stay draw nothing. Not taken: `drawnRows` (rows kept as elements, whose closures upstream then had to
  free, e82d5fef) and the kept hidden list while searching (`Kept`): memoized rows already skip, measured.
  **The list sent again** (pi-phone's own): each session opened is a new stream, which sent the whole list (109 KB
  with 400 sessions). The tab names the list it holds (`sl`, `listHash`: FNV-1a and length, `web/list-hash.js` and
  `src/server/list-hash.ts`), and `#sendSessions` sends `null` for it when it is the same (`sessionsHeld`). Who is in
  each session (`people`) is in the list only while two people or more are connected: alone, opening a session no
  longer changes it.
  **Work counters in every feed** (PP-727, after Chord's cost guards, its design §30; PP-715 began them for the Grid):
  one module, `web/work.js` (`countWork`, `workCounts`, `resetWork`; `window.piWork()` in a page), which the server
  imports through `src/server/work.ts` (it names what the server counts). Always on, never shown. Server: the session
  list (`list.beat`, `list.read`, `list.rows`, `encode:sessions`, `send:sessions`, `list.same`), peeks (`peek.compute`,
  `encode:peek` once a beat for every tab that shows the tile, `send:peek`), Running now (`running.read` each answer,
  `running.sessions`, `running.tasks`, `running.schedules`: every visible session's schedules read each board), a
  history read in pages (`history.page`, `history.entries`), the Markdown export (`export.build`, `export.entries`,
  `export.chars`) and a whole answer compressed on the loop (`compress.sync`, `compress.bytes`), the search index
  (`index.read`, `index.entries`, `index.write`, `index.rows`, `index.targets` for each read of every conversation,
  `index.search`). Page: the list (`list.apply`, `list.draw` for each list shown, `list.row`), peeks (`peek.apply`,
  `peek.tile`), Running now (`running.load`, `running.draw`, `running.row`). Tests assert the counts of a typical change
  (`test/work.test.ts`, `test/work-ui.test.ts`): one session renamed draws its row once in each list and is made JSON
  once a beat for three tabs; one session's message draws its tile, not the other tiles; an answer of Running now that
  changed nothing draws no row, and a session that starts draws its own. Running now keeps what did not change of each
  answer (`keptBoard`, `keptEach` from `store.js`), its rows are `memo` components, and its times tick in components of
  their own (`Elapsed`, the timeline), so neither an answer every 2 s nor the second draws the sheet. Counts gate the
  build, on CI too; times are only reported (PP-721). Seen, left for PP-728: each beat works out every row of the list,
  the list draws once a second while a session works (only the working rows with it), and each board of Running now
  reads every session's schedules. PP-728 sends the list as what changed and only to tabs in sight, and Running now only
  as it changes; a beat still works out every row (each made JSON once, to compare), and a board still reads every
  session's schedules, once a beat per person now rather than once a poll per tab.
- **Self-hosting**: the agent works on a clone of this repo in `home/projects`, pushes, CI publishes a release, and
  the app updates from it (section 5).
- **Projects** (extension `extensions/projects.ts`, off by default; the store is `projects.ts`): project boards whose
  tasks people and Pi share. Tables `pocket_projects`, `pocket_project_members`, `pocket_tasks`, `pocket_task_links`,
  `pocket_task_comments`, `pocket_task_sessions`, `pocket_task_activity`, `pocket_board_sessions` in the app's own
  `app.sqlite` (backed up whole, as `pocket.sqlite` is; the team server's boards keep `pocket.sqlite` in their folder).
  **Why a file of their own** (PP-382): in Pi Durable's `pocket.sqlite`, through connections of their own on the
  server's one thread, a board write that ran while Pi Durable's write transaction awaited between its statements
  waited for the lock synchronously (`DatabaseSync`'s busy timeout), so that transaction could never finish: the
  server stood still 5 s and the write failed, "database is locked". Pi 1.5 starts the tools of one answer while it
  still commits their starts: of 80 board tool calls made three at once, 56 failed so (0 with Pi 1.4). `moveAppTables`
  moves every `pocket_` table, with its rows and indexes, into `app.sqlite` as the app starts (the data folder's lock
  held, before Pi Durable opens; a row there already stays, so a start cut short finishes the next time), then drops
  it from `pocket.sqlite`. The app's connections are synchronous: each transaction ends before another starts, so they
  never wait on each other across an await. A tool's error that names a database ("database is locked", `SQLITE_…`)
  also goes to the server's log (a `pocket-core` `afterTool` hook). A project has a key (`PP`); tasks are numbered in it (`PP-12`).
  - **Shared and personal parts** (PP-38, `boards.ts`):
    - **Shared:** projects, members, tasks, links, comments, activity, and who worked on what. Everything reaches it
      through the async `Boards` interface. Here that's `localBoards` on the same store; on the team server it will be
      the gateway's board service (PP-39).
    - **Personal:** places, runs, board mode and main sessions stay on `Projects` itself.
    - **`Team`** takes both.
  - **Board rules for sharing** (PP-39), in the store, so the phone and the gateway apply the same:
    - **Roles:** members are lead, member or viewer (`pocket_project_members.role`); a board's owner and the app's
      owner lead it, and only leads manage members.
    - **Team boards:** `owner = TEAM`, managed by `Person.managesTeam`, with `open` letting everyone see them as
      viewers. `Person.seesAll` sees every board and changes none.
    - **Unsharing and leaving** give the person's tasks, and their Pi's (`pi:<id>`), back to nobody, with a comment.
      `forgetPerson` hands a gone account's boards to the team.
    - **Pi's actor** carries its session's `closer`, so "Pi never closes what it worked on" works without board mode.
- **The board service** (PP-39, `src/gateway/boards.ts`):
  - **Where it lives:** the team server keeps the shared part of every board in the gateway, on its own
    `/data/boards/pocket.sqlite`.
  - **How pi-phones call it:** `POST /internal/boards { method, args, pi? }` on the gateway's internal port (8081),
    which only their networks reach and Caddy never sends to. The owner token identifies the pi-phone (`boxByToken`).
  - **The actor** is made by the gateway from that pi-phone's person, never taken from the call. Rights are live,
    from the role: projects.create, projects.share, projects.delete, projects.team, and projects.view_all looks logged.
  - **Sessions** are kept as `<key>:<number>`.
  - **Personal fields** (folder, places, main session, autoRuns) are refused.
  - **Lookups:** the store's internal ones (taskById, projectById, allProjects, sessionsOf) only show what the
    person sees.
  - **Removing an account** calls `forgetPerson`.
- **Pi-phones on the board service** (PP-40, `remote-boards.ts`):
  - **The switch:** behind a gateway (`host.teamServer`: `PI_PHONE_GATEWAY_URL` from the controller, plus the owner
    token), `Boards` is `remoteBoards`, and every board call goes to the gateway.
  - **The mirror:** each pi-phone mirrors the boards its person sees into its own store (`Projects.mirror`), so the
    personal parts work unchanged. It follows in full on start (`sync`), after each write, and on the gateway's push
    (`POST /api/x/projects/changed`, which the gateway refuses from browsers). A board no longer seen is
    `unmirror`ed: its runs are stopped, and their sessions are told.
  - **Personal fields** are kept here only (`personalOf`, `setPersonal`) and laid over answers. `update` splits them
    off.
  - **Sessions:** the pi-phone's own come back as plain numbers; others' stay `<key>:<n>`.
  - **Pushes:** the gateway tells every running pi-phone about each change, so one taken off a board lets it go. A
    task given to someone's own Pi ("pi" from them becomes `pi:<id>`) starts their pi-phone, with its policy, and
    reaches only them.
  - **Runs** act as this pi-phone's own person (`Team.#person`). Queueing a run also gives the task to the person's own
    Pi on the gateway.
  - **Project wikis** (PP-42, `src/gateway/project-wiki.ts`): Pi's knowledge about a shared board's project.
    - **Storage:** pages by slug, in the gateway's `/data/boards/wiki.sqlite`, with FTS5 search. Queries become
      quoted word prefixes, so FTS syntax never comes from outside.
    - **Who may:** the board service decides: those who see the board read, leads and members write, and a Pi's
      writes are named "Pi (person)". Every write is pushed like a board change, and a deleted board takes its wiki.
    - **Pi's tools** (team server only, in board mode): `project_wiki_search`, `project_wiki_read`,
      `project_wiki_write`, `project_wiki_edit`. Pi's prompt lists the board's pages; plan mode allows the two reads.
    - **The Wiki tab's routes:** `projects/:key/wiki`, `wiki/:slug` (GET, PUT) and `wiki-search`.
  - **Board screens on the team server** (PP-43):
    - **Who's who:** `GET people` answers the gateway's teammates and `me` (`people`/`me` board-service calls), and
      `team: true`.
    - **Sharing:** the settings sheet's `TeamSharing` gives each teammate a standing (not on it, viewer, member,
      lead; `PUT members` with `roles`), plus "Everyone on the team can see it", Move to the team, and Leave.
    - **Making and listing:** New project offers "A team board" to those who manage them. The picker groups boards
      into Mine, Team and Shared with me.
    - **Elsewhere:** a "Mine" sheet (`GET mine`: given to you or your own Pi, every board), the Wiki view, and
      cards showing "Pi (person)". The gateway's `/auth/shared` page lists boards shared with you, each opening its
      settings in your pi-phone (`/#project:KEY`).
  - **Pi's team tools** (PP-45, `extensions/team.ts`, team server only): `team_people`, `team_invite`, `team_person`
    (role, reset two-factor, disable, enable, remove, always on), `team_roles`, `team_role_save`, `team_role_delete`,
    `team_audit`, `team_server` (idle minutes).
    - **How they reach the gateway:** `POST /internal/team { route, method, body }`, which runs the gateway's own
      `#gatewayRoute` as the pi-phone's person (`#teamCall`), so their role decides exactly as on the pages. Audits
      name the actor `pi:<id>`, shown as "Pi for X".
    - **Never:** an allow list (`TEAM_ROUTES`) keeps passwords, exports, backups and setup out.
    - **Cards and guests:** every change asks this pi-phone's person on an approval card. Guests never get them.
      Plan mode allows the reads.
  - **Documents** (PP-46): people's documents, in folders, as markdown pages, by scope.
    - **The store** (`doc-store.ts`, `DocumentStore`):
      - **Scopes:** `mine`, `team`, `project:<board id>`.
      - **Folders** nest, never inside themselves. A page's title is unique in its scope, so `[[Title]]` names one
        page.
      - **History:** every save is a version (history, restore).
      - **Deletes and links:** deletes are kept to restore, and backlinks come from `[[Title]]`/`[[Title|words]]`.
      - **Search:** FTS5, with queries as quoted word prefixes.
    - **Where they live** (`docs-access.ts`, `Docs`): a pi-phone keeps Mine (and, on the phone, its own boards'
      documents) in `documents.sqlite`. On the team server, the team's and shared boards' documents are in the
      gateway (`src/gateway/docs.ts`, `DocService`, `POST /internal/docs`).
    - **Who may:** team documents are read by anyone with `pi.use`, and written with `docs.team`. A project's follow
      the board's standing (`BoardService.standing`/`seen`).
    - **Names:** scopes travel by outside names (`project:<KEY>`). Deletes are audited, and a deleted board takes its
      documents (`BoardService.onRemoved`).
    - **The extension** (`extensions/docs.ts`): routes `scopes`, `call` and `search`, for this pi-phone's person only.
    - **Pi's tools** (PP-48): `doc_search`, `doc_list`, `doc_read`, `doc_history`, `doc_write` (with a folder path,
      made if missing), `doc_edit`, `doc_move`, plus `doc_delete` and `doc_restore` on a card.
      - **Place:** mine, team, or a board's key; the default is the session's board, else mine.
      - **Who:** only this pi-phone's person; Pi's saves are "Pi (person)".
      - **Plan mode** allows the reads. A prompt section keeps documents apart from the wikis.
    - **Search by meaning** (PP-49, `embeddings.ts`): each page is cut into passages (by heading, about 800 tokens,
      title and folder in front), kept in `doc_chunks` with a hash of model and text, and embedded on OpenRouter in
      batches of 32 after each save (`indexer`).
      - **Kept:** only changed passages are embedded again; a new model embeds everything again (`doc_meta.model`).
      - **Search:** keyword (FTS5) and cosine over the query's vector, merged by reciprocal rank fusion (k 60).
        By meaning, only pages within 0.1 of the best match count (`NEAR`): measured on the devbox with
        text-embedding-3-small, matches scored 0.25–0.55 and the rest 0.1 or more below; a fixed floor cut short queries.
        Pages saved before passages existed are cut when the store opens.
        Search uses meaning only when the stored vectors are of the current model (`embeddedWith`); right after a
        change it is by keyword and starts embedding again. The setting is "Embedding model for search" (wiki and Mine).
    - **Images** (PP-49): `doc_images` rows (bytes in SQLite, so backups and `forgetScope` include them); pages show
      one as `![name](image:<id>)` (`IMAGE_REF`).
      - **Clean:** `image-meta.ts` types a file by its bytes (PNG, JPEG, WebP, GIF, 10 MB) and drops metadata:
        PNG text/time/eXIf chunks; JPEG APPn but JFIF, ICC and Adobe, and comments, with a minimal Exif carrying only
        the orientation; WebP EXIF/XMP chunks (VP8X flags cleared); GIF comments and app blocks but looping ones.
      - **Described:** `describer` sends each image once to a vision model (`DESCRIBE_IMAGE`); a failure stores ""
        and waits for another model. The description replaces the image's markdown in what FTS and the passages
        read (`#searchable`), so the page is found by it; the pages that show it are indexed again.
      - **Models:** Mine uses `docs.imageModel` (config `docsImageModel`, a signed-in model that reads images,
        through `app.describeImage` and `completeSimple`; cost in Spend's "Wiki and documents"). The gateway uses
        `docs_vision` with the server key (OpenRouter chat completions), set on the Server page or by `team_server`.
      - **Sizes:** extension routes take `maxBytes` (up to 16 MB; docs' `call` takes 16 MB), and the gateway's
        `/internal/docs` reads up to 16 MB (64 KB elsewhere). The web shows images as data URLs, cached per tab.
      - **Pi:** `doc_image` reads a file where the session works (`host.envOf`) and answers the markdown to put in a page.
        A failed query embedding falls back to keyword search, with a log line.
      - **Mine:** the wiki's embedding model plus the person's OpenRouter key; cost through `Para.chargeEmbedding`.
      - **Team and projects:** the gateway's own model and key (`pp_setting` docs_model/docs_key), set on the
        Server page; spend per month in `docs_spend_<month>`. The key is never answered back nor audited. Pi may
        set the model (`team_server`) but never the key: `#teamCall` refuses `docsKey`.
  - **Each member's own environment** (PP-41):
    - **Places:** a member's places (their clone) are personal.
    - **Runs** stay in the runner's pi-phone, and are laid over the shared task there (`task.run`).
    - **Each step is shared:** `Projects.onRunChanged` leads to `recordRun`, a "run" activity of the gateway's with
      state, branch and `session: <key>:<n>` (`<key>:0` before a session exists).
    - **Names:** the gateway names whose pi-phone a session, comment or step is in (`by`).
    - **The task sheet** links your own sessions, names others' ("In Binh's pi-phone"), shows others' runs in the
      activity ("Binh's Pi ran it · on task/PP-12"), and shows a card while someone else's Pi works on it.
  - agent-board's five types and hierarchy (Epic → Story/Task/Bug; Story → Task/Bug/Sub-task; Task, Bug → Sub-task)
    and its eight states. The store keeps what must hold whatever a model does: who sees a project (the owner all;
    others the ones they own or are members of; viewers only read), the hierarchy (no circles), Done only after a
    person where `operatorReview` is set, after a Bug's `fixVerified`, and after a parent's children; Pi never moves
    to Done a task its own session set In Progress (that session is the task's `worker`), and never lifts
    `operatorReview`. `blocks` links show as "waiting on" (`waitingOn`) and never move a task or start work: the
    project's main session orchestrates (owner's decision of 2026-10-19), not a daemon.
  - **Board mode**: Pi uses a board only in sessions where the person said yes. `board_mode` asks once on an inline
    card (an approval with `tool: "board_mode"`, drawn by `BoardModeCard`); a no is kept and Pi does not ask again;
    `PUT /api/x/projects/board-mode/<session>` is the session's switch. Every other board tool except
    `project_list` refuses while it is off. A subagent's conversation where nobody decided (no row of its own) follows
    its parent's board mode, up the chain (`host.parentOf`; PP-397): the same project, closer and rules, in the tools
    and in the prompt section, which names the session it follows; its own on or off still wins, and `board_settings`
    changes are refused there (they are the parent session's). Pi acts as the person it works for (`requesterOf`). Its rules
    (`boardRules`, full or light) include reading a task's state on the board before telling the person what is left
    or waits for them, never from the wiki or memory, and fixing a note that differs (the owner, 2026-11-01: an old note
    had Pi remind him of tasks he had done), and pstack interrogate's rule (PP-316): a finding (a bug, a broken rule, a
    regression, a fix that works) counts only when a run proves it; what no run has shown is said as a suspicion, with
    the run that would settle it.
  - Routes under `/api/x/projects/` (`projects`, `projects/:key`, `projects/:key/tasks`, `projects/:key/members`,
    `tasks/:ref`, `tasks/:ref/comments`, `tasks/:ref/links`, `board-mode/:conversation`); changes are sent to
    open boards as the module's `changed` event. Tests: `test/projects.test.ts`.
  - Screens: the browser module `extensions/projects-web/` (`index.js`, `projects.css`). The page `projects`, with ACS's
    original board look in the app's tokens (column canvas lighter than the board, cards darker, near-square corners;
    light themes: grey columns, white cards), a column per state (16rem, the load fill on collapsed ones), and cards
    with type, priority, parent, waiting-on, progress, and a footer. Desktop: mouse drag between states, placed by
    position (the midpoint of its neighbours). Phone: the states as tabs over one full-width column at a time
    (scroll-snap), and a long press opens Move to. Sheets: `task`, `new-task`, `new-project`, `project` (name, folder,
    sharing, delete), `move`, `board-mode` (the session menu's "Board for this session").
  - **The agent team** (`project-runs.ts`, `Team`), owner's decisions of 2026-10-19: the project's main session
    orchestrates (no auto-unblock, no daemon). `POST projects/:key/team` starts the main session in the project's folder
    (`LEAD_RULES` in its prompt: plan, delegate, review; never implement). A task given to Pi (`onAssignedToPi`) is
    queued at once when the project runs tasks by itself (`autoRuns`), else the main session is told and asks with
    `task_run` (an approval card, "Run PP-12 now?"). A run remembers the session whose `task_run` queued it
    (`report_to`, PP-326): every report about it (done, stopped, failed, needs the person, still working) goes to that
    session too when it is not the main session, so a project worked from one session hears its tasks end. Runs (`pocket_task_runs`: queued → starting → running → done,
    failed, stopped, or cancelled) start at the project's place with the most room under its cap (`places`, default
    the folder with 2); each gets a worktree `<repo>/.worktrees/<ref>` on `task/<ref>` from the repository's current
    branch (`.worktrees/` in `info/exclude`), made with commands at the place (`host.run`, Git Bash on Windows), and a
    task session there (`host.startSession`, as the project's owner) whose prompt has `taskRules`; the task goes In
    Progress. The session's end (`host.onSessionEvent`, the phone's events) is reported to the main session
    (`host.sendToSession`, after its current work): Review → done ("Done"), Blocked → "Needs the person", otherwise
    "Stopped"; failed → "Failed"; an approval → "Needs the person". `host.quietSessions` keeps task and main sessions'
    ends from the phone. `GET tasks/:ref/diff` (3-dot) and `POST tasks/:ref/merge` (`--no-ff` into the base, only when
    the repository is on it and clean; then the worktree and branch go, and the task is done where its rules allow).
    A restart fails runs cut off while starting; a running run's end that came while the server was down is not seen.
  - **Review in Review** (PP-359, owner's decisions of 2026-11-02/03 after research PP-309, mockup approved): a
    project's `reviews` (personal on team boards, like `autoRuns`; off by default). A task session that ends with its
    task in Review, while the run has had fewer than `REVIEW_ROUNDS` (2) rounds, starts a reviewer instead of the Done
    report: `prepareReview` (branch against the run's base as it is here, `exact`, not its upstream) and `reviewPrompt`
    in a session in the worktree, started in plan mode (`host.startSession` `plan`), grouped with the task sessions,
    its end quiet on the phone. The run keeps `reviews` (rounds) and `review_session` (the reviewer now; the minute
    check watches it instead of the task session). Its end: `parseReviewResult` of its whole last answer
    (`lastAnswer(…, true)`) becomes a comment on the task as Pi in the reviewer's session (verdict, counts, findings);
    P0 or P1 with rounds left go to the task session (`sendToSession`: fix, commit, comment, end in Review; the next
    round follows its end); after the last round with P0 or P1 left, the main session hears "Needs the person"; clean,
    "Done … Reviewed N times". No result (a failed reviewer, no block) is said in a comment and the run ends as Done
    with that said; a review that cannot start (no merge base) is a comment, and the run ends as it would without.
  - **A tool for every action** (AGENTS.md): `project_update` (folder, places, runs by itself), `project_share`,
    `project_team` (start the main session), `project_delete` and `task_delete` (a card first), `task_cancel_run`,
    `task_diff`, `task_merge` (a card first: merging is the person's call), `task_link_session`; `task_get` shows the run.
    Pi's sessions link themselves to the tasks they make, change, or comment on: the main session as `main`, others as
    `linked` (a task session that set In Progress stays `worker`).
  - A project's folder is typed or chosen with the app's folder picker: `pocket.pickFolder({ start, title })` (an
    extension API) opens `CwdSheet` in its `pick` mode (browse, make folders, here or on a machine) and answers the
    folder or null; it takes the sheet's place, so the sheet comes back with the choice (`new-project` keeps a draft).
  - A model is chosen the same way (PP-409): `pocket.pickModel({ title, sub, value, entries })` opens the session's
    model picker (`web/sheets/model.js`, `pickModel`) in its pick mode: every model of every signed-in account with its
    plan figures (`usageLine`, and `usageReset` once a window is 90% used), search, favorites, scoped and all, and
    `entries` (`{ value, label, detail? }`) first; no thinking level, voice row, default footer or Providers link (the
    caller's sheet comes back when the picker goes, which would close Providers at once). It answers
    `provider/id`, an entry's value, or null; it takes the sheet's place, so the caller opens its sheet again. Callers:
    Wiki settings' capture model (PP-409), Menu › Subagents' model, every session's and a session's own (PP-410).
  - Links: `/?page=<module>:<page>` opens an extension's page once its module is ready (`openPageWhenReady` in
    `extension-ui.js`: opened earlier, the module list would close it); `#task:PP-3` opens a task, from a link anywhere
    or the address (asked again until the sheet shows, as the linked page's opening closes sheets). For Pi's
    screenshots of what a tap shows (PP-369's live check): `/s/<id>?run=<module>:<row>` runs a session menu row (with
    that session), a menu row or a launcher action, and `?panelTab=<module>:<tab>` opens a side panel tab
    (`openLinkedWhenReady`). The Creator flow's progress card stays under its extension_create call (at the transcript's
    end it took room, PP-375): when it waits for the owner and is scrolled away, the waiting bar leads to it; the skill's `check.mjs` applies the app's `web.client` name
    rule (no path).
  - `pocket.openPageOf(module, page)` opens another module's page (never its sheets), once that module is ready. A
    board's Docs button uses it to open Documents on the board's place (PP-47).
- **Images ready before the message** (PP-347, pi-pocket 0.28's #236). An image uploaded for a message starts being made
  small enough for the model at once (`prepareModelImage` in `model-images.ts`, from the upload route); the message
  that sends it takes the one made (`modelImage`), or makes it then (after a restart, or past the 24 kept). Made one at
  a time, as the image guard scales (`image-guard.ts`): a phone given five photos at once decodes one at a time; what
  comes out is within 2000 px, so the guard passes it by its header. Not taken: #236's composer parts (attached files
  kept across reloads, the box dimmed while sending), left to the composer's own port (PP-377's ui1).
- **HEIC and HEIF photos** (PP-348, pi-pocket 0.28's r028/heic-228). `heic.ts` converts one to JPEG before it is made
  small (`model-images.ts`), in a worker (`heic-worker.ts`, 30 s and a 512 MB heap at most), one at a time; its size
  is read from the `ispe` boxes of its top-level `meta` box first, and a photo whose size cannot be read, or past 50
  million pixels (pocket: 64; a 48 MP camera's photo is the most here), fails at once. The decoder is libheif-js
  1.23.5, LGPL-3.0, as WebAssembly (`wasm-bundle`): a separate npm package, loaded unchanged from `node_modules`, so
  replaceable, with its license there and its credit in README. Checked on the phone (2026-11-03, Android arm64, Node
  26.4.0): the test photo converted in a worker in 257 ms, 103 MB RSS. The attachment's line gets
  `[Image: shown to you as JPEG.]` (and Pi's read tool's size note when it was scaled), which the transcript's
  attachment list reads past; an upload whose browser says nothing useful gets its type from its name (`uploadMime`);
  the message box shows a file chip where a browser cannot draw the photo.
- **Running now as a board** (PP-355, after pi-pocket 0.28's #232 and its b4 fixes). pi-phone keeps Running now as a
  sheet (the rail's pulse) rather than pocket's board in the conversation's place: `GET /api/running/board`
  (`runningBoard` in `running.ts`) gives the sessions at work (a scheduled message's sleeping task is not work: it is
  left out, and a session with nothing else too) with their folder, model, spend, oldest waiting call and the message
  they work on (`lastPrompt`, the newest `pi.user` entry within 400, cut at 2,000 characters, kept while the newest entry
  stays the same), each task's `since` (when this server first saw it: the task graph has no start time), and every
  scheduled message the person can see, soonest first, with its next times (`upcomingOf`: up to 24 within 8 days, kept
  until it changes; `when.ts` keeps one formatter per zone) and `held` (`Schedules.held`). The sheet asks every 2 s and
  moves its elapsed times and countdowns each second between answers; its timeline has a lane per session and a mark
  per time, over 24 hours or 8 days. Not taken: pocket's session matrix, filters and zone names, its board layout and
  the bar per run (pi-phone's tasks are rows), and the theme-surface parts.
- **Favorite models** (PP-350, after pi-pocket 0.28's #169). pi-pocket keeps stars in each browser's localStorage;
  pi-phone keeps them with the person (`User.favoriteModels`, `provider/modelId` in the order starred, at most 100),
  so every device and Pi see the same: `hello`'s `user.favoriteModels`, `POST /api/model-favorites` (one star),
  `model-favorites` events to the person's tabs, the setting `models.favorites` (a person's, all at once), and the
  `models` tool marks the favorites of the person the calling session works for (`favorites: true` lists only them).
  Providers has Favorite models (folded; every model, by provider, with a star) instead of pocket's stars beside the
  subagent models, which pi-phone moved to Menu › Subagents (PP-281); the picker sorts favorites right after the
  current model and has an All models / Favorites filter within its scope. A star allows nothing.
- **All artifacts** (PP-349, pi-pocket 0.28's #237 and its fix 537580d). `PocketApp.artifactOverview` reads the
  artifacts index of every unarchived session the person can see, 8 sessions at a time, one entry per artifact with
  its current version, and checks the person again at the end (a share removed meanwhile takes its entries out);
  `GET /api/artifacts`, the sheet `all-artifacts` (the rail's grid button, the launcher), and Pi's `artifacts_list`
  (deferred; `SessionControl.artifacts`, as the person the session works for, with which they keep as pages). A row
  opens the current version in its session; its Keep as a page is the artifact card's (`KeepButton`, PP-370). Differs:
  a session whose artifacts cannot be read fails the list with its error, instead of being left out quietly.
- **Priority in the session list** (PP-346, pi-pocket 0.27's Priority tab, adapted). pi-phone's list has a scope
  picker instead of tabs, folder groups and a Settled shelf: Priority is a scope there (`sessions.js`,
  `priorityGroups`), which groups by what a session asks of you and nothing else (pins, folder groups, links and
  settling do not shape it; a row names its folder group): Needs you (a call waiting, `approval` in the session list:
  the oldest call of the session and its subagents, cut to 200 characters, with how many wait; a failed run not yet
  seen, with `failure`, its reason cut to 120; failed subagents nobody dealt with, `failedAgents`), Ready to read,
  Working, Quiet (folded at first). A call is answered in its row with a peek tile's rules (`PeekApproval`: a command
  too long to show whole, or a card with more to answer, opens where it waits); Dismiss marks a failed run seen and
  dismisses failed subagents; Mark all read marks finished runs seen, clears marks and reads chat; both undo from their
  notice (`seenSnapshot`, `restoreSeen`, `setChatReadAt`). The open session stays in the group it was in as it opened
  while it is read. The rail's Sessions button counts what needs you, in a badge that is a control of its own beside it
  (PP-535; `needsBadge`, `showNeeds`): amber (`--warn`) when a session waits for an answer or an approval, red (`--err`)
  for failures only, its title and label naming the kinds ("1 needs you: 4 subagents failed in …"). A tap sets the scope
  to Priority and sends `pocket:show-needs`, which every `AllSessions` hears (Priority, search cleared, Needs you open, from
  the top); beside the conversation it unfolds a folded sidebar, on a phone it leaves the drawer for the list. Its touch
  area is an empty `::after`: 24 px up and out, clear of the Sessions button's middle, and 40 px on a phone, where the
  Sessions button is no control. Reported by the owner, 2026-11-21: a "1" he took for a question was 4 failed subagents
  seen only under Priority. `sessions.listOpens` (a person's: last, all,
  priority, recent; Appearance; tabs hear `list-opens`) picks the scope the list opens on, once per page load.
  **Recent** (PP-613; the owner, 2026-12-08: too many sessions to find one): `recentRows` makes one flat list (the
  `flat` group, no heads, a row's folder group as its tag): sessions at work (`waiting`, `atWork`, or waiting on linked
  sessions at work) first, then the rest, each part by `updatedAt`, newest first; pins, folder groups, links and
  settling shape nothing, archived sessions stay out. Chips under the picker (`.recent-spans`, 40 px under 960 px or on a
  coarse pointer) reach back Today (this device's midnight), 7 days, 30 days, or All (`pocket.recentSpan`, default All);
  a session at work shows in every span. A search filters the same rows in the same order. A row's time says
  `updatedWhen` ("5m", "3h" today, "yesterday 21:30", a date) where the others say `timeAgo`. A span shares the
  section's key, so the rows it keeps are the same elements. A session whose subagents work (PP-753; the owner saw
  two such rows on top saying "22m" with no ring) shows at work: the working ring as a busy one has, in every view,
  and its time and place by `activeAt`, the later of its `updatedAt` and `subagents.at`. The server gives `at` in the
  list's entry only while one of its subagents works (`#subagentActivity`: the newest `askedAt`, `answeredAt`,
  `step.at` and the stall watch's `stall.since`, kept each minute while it works), from the records it holds, with no
  read and no extra list update. Not taken:
  pocket's "Show N more" cut of Needs you, the call opening in place with keyboard focus, and the theme-surface parts.
- **The composer's menu** (PP-383, GitHub #6; the owner merged Places and the / button into it): `ComposerMenu`
  (`.composer-menu-button`, icon `more`, left of Attach, on every width) opens a `.pop-menu` above it, fixed in the
  coordinates `fixedOrigin` gives: **Commands** (icon `slash`), then the open session's places as rows from `PlacesOf`
  in `sheets/menu.js` (`placeList`, the same entries and counts the Places sheet's tiles draw), then Session menu
  (`fromPlaces`, so no tiles twice). Icon `more` (⋯), as the app's other "more" menus: the grid read as an app launcher
  once commands joined it. Opened with a mouse or the keys the focus goes into the rows (arrows, Home, End move; Tab
  closes); opened with a finger it stays in the box, so the keyboard stays up; Escape anywhere closes it and gives the
  focus to the button; a tap elsewhere closes it. The swipe up from the box still opens the Places sheet (`app.js`).
  Commands opens the composer's own command list, the one typing `/` opens (`suggestCommands`), so it scrolls and
  filters the same way. An empty box gets a `/`, a draft gets `/ ` in front of it, a command name already at the start
  keeps it; the caret goes after the name. While `byButton` holds, the name is read up to the caret (`commandAt`), so
  the draft after it does not stop the list, and a pick (tap, Tab or Enter) always fills the box with `/<name> ` before
  the draft, caret after it, never running a command that takes nothing (typed `/`, such a pick runs at once, as
  before). On a 320 px box Attach hides while Pi works; the menu stays. Test: `test/composer-focus-ui.test.ts`.
- **MCP servers** (epic PP-517; design `~/work/pp328/mcp-design.md`, the owner's decisions of 2026-11-20 on the epic):
  built in, not a drop-in (pi-pocket has none in its core; the gallery's pocket-mcp, MIT, has three fixed tools and no
  machines: its fences, image limits and fingerprints are taken). `@earendil-works/pi-mcp` (pinned with Pi) does the
  protocol.
  - **The servers' file** (`mcp/config.ts`, PP-523): `<data>/mcp/servers.json`, mode 0600, the shared `mcpServers`
    shape (so an entry from Claude, Cursor or Pi pastes in) checked by `validateMcpServerConfig`, plus pi-phone's
    fields: `runs` (`session`, the default: where the session works; `phone`; `machine:<id>`), `folders` (as a
    secret's: empty is every folder; a computer's root, `/` or `machine:<id>:/`, holds all of its folders), `idleMinutes` (30), `startTimeout` and `timeout` (60 s, at most 600),
    `askEachCall`, `planMode` (trust the server's read-only hints), `hiddenTools` (names or `*` patterns). Unknown
    fields are refused: the file is a trust boundary. `env` and `headers` values are text or `${NAME}` of a secret,
    filled in when the server starts; Pi's `!command` values are refused (a command outside bash's checks), and so is
    the legacy SSE transport (pi-mcp has none). Two names whose tools would share a namespace (`a-b`, `a_b`) are
    refused. Each entry is approved by its fingerprint (SHA-256 of the canonical entry and its name, all but
    `enabled`): an entry changed outside the app reads but does not run until the owner approves it again. Pi's tools
    stay out of `<data>/mcp` (`keyStoreRefusal`), as out of the secrets' file. A file that is not JSON moves aside, as
    the secrets' does; an invalid entry stays in it, out of use, with its reason (`problems()`).
  - **Running servers** (`mcp/manager.ts`, PP-524): one instance per (server, place, folder), shared by the sessions
    there (one Godot editor per project), started on its first call. The program runs in pi-env's daemon
    (`openProcess`, `Places.processConnection`): the phone's own, or the machine's over the app's ssh, so one code path
    serves both and nothing else needs ssh; its stdio is MCP through pi-mcp's `PipeTransport`. It starts in the
    session's folder (or the entry's `cwd`; with `runs` on another computer, that computer's home); `~/` in the
    command, args, cwd and env values is that computer's home. Secrets fill `${NAME}` at the start, only where the
    folder may use them; a secret that asks first keeps the server from starting until PP-527 brings its card. A call
    waits the entry's `timeout`, which the server's progress extends, never past 10 minutes; one that times out is
    cancelled and says the tool may still run. A server that dies starts again on the next call after 1, 5, then 30 s;
    three deaths (a failed start counts) in 5 minutes mark it failed, tell the owner (`ownerNotice`), and keep it down
    until a reconnect. A call in flight when it dies fails with "the tool may have run": no call is ever sent twice.
    `idleMinutes` without a call closes stdin and kills its process group. At most 6 run; a new one stops the one used
    longest ago with no call running, and is refused when all are busy. An entry changed or turned off stops its
    instances, also one still starting: after each wait of a start (the cap making room, a forward opening, the
    connect) it checks that the instance is still the manager's, not closed since (`generation`), and its entry on,
    approved and the same; if not, it closes what it opened and says it did not start (no death, no program left).
    Its stderr (the last 64 KB) is for the owner's page, never the model; so are a server's words when it fails to
    start or list its tools (an error page's body, a JSON-RPC message): Pi hears `failureWords` (an HTTP status, a
    JSON-RPC code, "it closed the connection", the daemon's or ssh's own errors), the owner's log has the rest. The
    log and the owner's notice go through `secrets.redact`. The secrets an entry names are checked at every call and
    listing for the session that makes it, as an instance serves sessions of other folders (an HTTP server's is one
    for all): the session's folder must be one the secret allows, and a server that runs on a machine (or is reached
    through one) takes only secrets whose Machines switch is on. A secret set to ask is asked once for each session
    (`McpStartOptions.who`: `session <id>`) while the server runs, again after it stops. (Security review of
    PP-517, 2026-11-20: 5 P2 and 5 P3, each with a test in `test/mcp-review.test.ts` that fails on the code before.) Checked live on 2026-11-20 from
    the phone to devbox-01 over pi-ssh: the call in 728 ms, the remote process gone after the idle stop.
    On a machine it gets what bash gets in a session there: `/bin/sh -c` puts `~/.pi/mobile/tools/bin` before the
    daemon's PATH and `exec`s the program with its arguments as given, and the installed tools' variables
    (`sessionEnvOf`) come under the entry's own `env`. A wrapper is a command like any: GoPeak on a machine without a
    GPU runs as `xvfb-run -a -s "-screen 0 1280x800x24" npx -y gopeak@2.3.8` (or with `DISPLAY` in its env), and the
    idle stop ends Xvfb with it (the daemon kills the process group; checked on devbox-01, 2026-11-20).
  - **Their tools** (`mcp/tools.ts`, `mcp/result.ts`, PP-525): each tool of a server that is on and approved is a tool
    of its own, `mcp__<server>__<tool>` (pi-mcp's `createMcpToolName`: 64 characters, a hash on a clash), deferred
    (only `tool_search` offers it; codemode scripts call it any time) and `replay: "unsafe"`. They are the extension
    `pocket-mcp` (a reserved name, so the gallery's drop-in `mcp` cannot replace it), installed again when the servers
    or their tools change. The tools come from `<data>/mcp/tools-cache.json`, per server with the fingerprint they were
    listed for: after a restart they are found with no server started, and a changed entry drops them. The manager
    lists a server's tools as it starts and on `tools/list_changed` (GoPeak's compact profile changes its list as it
    runs), and tells the cache with the fingerprint the listing was for; a listing that ends after its instance closed,
    or for an entry since changed, is not kept. The server's text in a declaration is cleaned (invisible characters
    out, `defang`, one paragraph, 1000 characters after "MCP server <name> (<its description>)"), and so is every
    `description` and `title` inside its schema (`cleanSchema`); a schema over 8000 characters is offered as any
    object. Its `readOnlyHint` reaches plan mode only with the entry's `planMode`; `hiddenTools` are left out. An
    answer is fenced (`fencedMcp`: `<mcp_result>`, a note that it is data), text past 20 KB cut in the middle with the
    whole saved in a temporary folder of the session's environment, where `read` reaches it; pictures checked by
    their first bytes (PNG, JPEG, GIF, WebP), at most 4, 3.7 MB each and 8 MB in all, the rest said (without the type
    the server named, which is its text outside the fence). A JSON-RPC error
    from the server is fenced as `<mcp_error>` (2000 characters). The secrets' `afterTool` hook hides their values as
    in every result.
  - **By folder, and the prompt** (`mcp/tools.ts`, PP-526): with a server that may run, `pocket-mcp` brings its own
    `tool_search`, Pi Durable's with the same declaration (so the request is the same size), installed after
    `deferred-tools` so sessions use it, also those whose tools are all. It searches the other deferred tools and the
    MCP tools of the servers serving the session's folder only, as they are now: a server in scope that never listed
    its tools starts for it first (20 s at most; one later says it is still starting), and its tools are found in that
    same search. A tool of another folder's server called anyway (a script can) says the server does not serve this
    folder; one not loaded says to load it with tool_search (`explainNotLoaded`). The section `<mcp_servers>` names the
    servers serving the folder, one line each (name, description, tool count, where it runs), and is left out when
    none does, so a session without MCP servers has the prompt it had (84,931 characters on 2026-11-20). One server of
    111 tools adds 271 characters (`test/prompt-budget.test.ts` holds it under 300), none of its tools. codemode's
    Only mode keeps them deferred and unlisted (its listing leaves deferred tools out); there the section says
    scripts find them with `searchTools`. prompt-eval has 8 MCP scenarios on two new variants, `mcp` (a Godot project
    a GoPeak stand-in serves) and `mcp-loaded` (its scene tools loaded by a first turn).
  - **Cards and who may use them** (`mcp/admin.ts`, PP-527): `list_mcp_servers` lists the servers, never a value that may
    be a key: `env` and `headers` by name alone (`DATABASE_URL` holds a password as well as `API_KEY`), a URL without
    its user, password, query and fragment (`maskedUrl`), an argument's value after `=` and the argument after a flag
    that speaks of a key, token, secret, password or auth (`maskedArgs`), unless they are only `${NAME}`s; `mcp.test`
    shows the tools' names only in the characters a name has. `set_mcp_server`
    saves, turns on or off, or removes one after a card (`form: { type: "mcp-server" }`, `web/mcp-card.js`) with the
    whole entry, its diff for a change, where it runs, its folders and its secrets, and a warning for a package run
    with npx, uvx and the like without a pinned version. Approve is the owner's alone (`answerApproval`); a Deny
    changes nothing; only the owner's message may ask. Turning on an entry changed elsewhere approves what the card
    showed. Both wait for tool_search. A secret set to ask is asked on a card in the session that calls (a call, or
    tool_search listing its tools), once for each session while the server runs; `askEachCall` asks before each call, with
    its arguments. MCP servers run as the owner, so a guest's message is refused (its tool_search finds none of their
    tools, its prompt names none), and a teammate's only where the share lets Pi use the machines
    (`teammateMayUseMachines`). Plan mode blocks every MCP tool but those the server marks read-only when the entry has
    `planMode`.
  - **No tool named `mcp_…`** (PP-533): Anthropic bills a subscription request that offers a tool whose name starts
    with `mcp_` and anything but a second `_` as extra usage, so with none left every request fails with 400 "You're
    out of extra usage" (the probe `~/work/pp328/probe-billing.ts`, 2026-11-21: the name alone does it, not the
    description or the schema; `mcp__server__tool`, `set_mcp_server` pass). The admin tools were `mcp_servers` and
    `mcp_server_set` until then: a session failed from the moment tool_search loaded them. `tool-names.ts` keeps the
    rule (`MCP_UNDERSCORE_NAME`); `test/tool-names.test.ts` checks every tool the app registers (built-in, deferred,
    an MCP server's), and a drop-in with such a tool is refused whole (`Refusal` kind `extra-usage`, and
    `checkMade` for one Pi makes). The section tag `<mcp_servers>` and the `mcp_result` tags are no tool names. A session
    that loaded the old tools kept failing after the rename: Pi Durable 1.5 sends a tool loaded mid-conversation as a
    `tool_addition` block in a system message, and its removal as a `tool_removal`, and these stay in the history. So
    the billing patch (`cc-patch.ts`) drops such blocks for names `MCP_UNDERSCORE_NAME` matches, and a system message
    left empty (the probe: that history fails on #512, passes with the patch).
  - **Settings › MCP servers** (`web/sheets/mcp.js`, `mcp/page.ts`, PP-528; Menu › MCP servers, `/?sheet=mcp-servers`,
    the owner's): each server with its command or URL, where it runs, its folders, tools' count and secrets by name, its
    state (off; changed since approved; failed; running; on), and On, Change, Test, Reconnect, Stop, Remove. The form
    takes a command, its arguments one per line (so `-screen 0 1280x800x24` stays one), env `KEY=value` lines, where it
    runs (where the session works, the phone, or a machine), or a URL and header lines; folders, description, ask
    before each call, trust read-only in plan mode. Import JSON takes an `mcpServers` block (or its inside) and saves
    each valid server, a name already here only with Replace. The page is the owner's own hand: Save, On and Import
    approve the entry as shown, with no card. Test starts the server for a folder the owner names (a secret that asks
    first is allowed for that start) and says its tools' count and time. Routes `/api/mcp…`, owner only; every change
    sends `mcp-servers` to the owner's tabs, which read the list again. Pi's side: `mcp.enabled` (target the server;
    an entry changed since approved is turned on only through set_mcp_server, whose card shows it), `mcp.test`,
    `mcp.reconnect`, `mcp.stop`. Not added to `show_screen` (it would grow every request).
  - **Over HTTP** (`manager.ts`, PP-529): pi-mcp's `StreamableHttpTransport`, from the server Node on the phone, one
    instance per server (no folder). `headers` name secrets as `${NAME}` (a bearer token), filled at the connect,
    asked first where set. An entry's `runs` is `phone` (the default) or `machine:<id>`: then the URL's host and port
    are forwarded to the phone (`#machinePort`, as a render's) for as long as the instance runs, and the URL goes to
    `127.0.0.1:<forwarded port>`. A connect that meets the network, a timeout, a 408, 429 or 5xx is tried twice more
    (0.5, 1.5 s); a 401 is not. A tool call is never sent again (pi-mcp retries no POST), but for a session the server
    forgot (404 with our session id, `McpSessionExpiredError`): the call was not read, so a new session and the call once
    more. An HTTP error in a call says only its status (an error page's body is the server's text). No legacy SSE.
  - **OAuth** (`mcp/oauth.ts`, PP-530, the owner's choice of v1; after pocket-mcp's oauth.ts): an HTTP entry with
    `oauth` (pi-mcp's settings: client id, `${NAME}` client secret, scope, callback, registration, metadata URL). The
    connection's auth provider is pi-mcp's `createMcpAuthProvider`: the stored access token, refreshed when it is
    about to expire or refused (once for every request waiting, under a per-server lock), never a browser flow. A
    server that wants a sign-in is not a death: the call says the owner must sign in (Settings › MCP servers › Sign
    in, or `mcp.signIn`). The sign-in (`startMcpSignIn`): a refresh when the stored tokens allow, else the authorization
    URL (PKCE S256, a client registered or the owner's) with a loopback callback on the phone for 10 minutes, which
    the phone's own browser reaches by itself; from a browser elsewhere the owner pastes the address it ended on
    (`responseFromRedirectUrl`: it must carry this sign-in's state). Tokens, client and discovery live in
    `<data>/mcp/oauth.json` (0600, out of Pi's tools), never on the page or to Pi, and hidden from every output
    (`HiddenValues`, `[mcp oauth <server>]`); a file that is not JSON moves aside (`.broken-<time>`), as the servers'
    does, rather than be written over by the next sign-in. Kept there, not as Secrets entries: a secret is usable by name in bash.
    A new sign-in or a sign-out reconnects the server.

## 5. Build

`.github/workflows/build-apk.yml` on every push to `master`:

1. `scripts/package-rootfs.ts`: resolve the Termux package set from the aarch64 index, download, check SHA-256,
   extract without maintainer scripts, rewrite the prefix, drop dangling symlinks, `tar --hard-dereference`
   (Android forbids hard links in app data) to `rootfs.bin`, manifest `termux-packages.json`.
2. ffmpeg and ffprobe for Android (`scripts/build-ffmpeg-android.sh`, NDK r27c; cached by the script's hash) into
   `native/android-arm64/ffmpeg/`; the check job fetches the server edition's ffmpeg for the media tool's tests
   (`node scripts/server-tools.ts linux-x64 ffmpeg`, cached by `machine-tools.ts`'s hash).
3. `npm ci --omit=dev --ignore-scripts --os=android --cpu=arm64`, then `scripts/package-runtime.ts` tars
   `src/`, `web/`, `package.json`, `node_modules` to `runtime.bin` and writes `runtime-version`.
4. `scripts/versions.ts assets` writes the shell, rootfs, and runtime versions into the APK's assets.
5. `gradle assembleDebug` (one variant: debuggable, for `run-as` over adb) signed with the fixed key from secrets
   (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, alias `pi-phone`).
6. When the tests and the build pass on `master`, a GitHub release `build-<run>` with `pi-phone.apk`, `rootfs.bin`,
   `runtime.bin`, `termux-packages.json`, and `manifest.json`; the last 10 by build number are kept. The repository is
   public, so the phone downloads without credentials. Releases go one at a time (the release job's `concurrency`
   group, never cancelled midway; GitHub cancels an older build still waiting when a newer one queues), and a build
   whose number a release already reached is not released (`scripts/releases.ts order`), so Latest, which phones
   update from, is always the highest build (PP-734: build-666 published after build-667 and became Latest). The notes
   start at the highest release below the build, its tag fetched when the checkout lacks it.

### Updates

Three versions (`scripts/versions.ts`): shell (the tracked files under `android/`), rootfs
(`scripts/package-rootfs.ts`, which holds the package list), runtime (the commit). CI reuses the latest release's
`rootfs.bin` while the rootfs version is the same, so a code change does not ship newer Termux packages by accident.

The app (`Updater.java`) reads `releases/latest/download/manifest.json` once per process after the UI loads, and
when the web menu asks (`window.PiPhoneApp.checkForUpdates()`, owner only, shown only inside the app):

- Same shell, different rootfs or runtime: "Update available"; on yes, the parts are downloaded, checked against
  the manifest's size and SHA-256, and handed to `PiService`, which stops the server, swaps them in, and starts it
  again. A few seconds; durable runs continue after.
- Different shell, newer versionCode: "App update available"; the APK is downloaded, checked, and committed through
  `PackageInstaller`; Android asks the user to confirm (needs "install unknown apps" for pi once). Data stays.

Type checking (`tsc`) runs in CI; the full `npm test` runs in CI and on a devbox, never on the phone (AGENTS.md), with
a per-test timeout of 3 minutes and `--test-force-exit`, so a stuck test fails by name instead of stalling the run
(PP-329). UI tests' `after` hooks go through `cleanUpAll` (`test/helpers.ts`): every step runs even when one fails.
`ChromeEngine` starts Chrome in a process group of its own and `close()` waits for the whole group (its helpers write
the profile's cache after the browser has gone) before it removes the profile.

## 6. Tasks

1. Done: remove the old stack (experimental-stack server, `bin/`, `client/`, `contracts/`, Expo `app/`).
2. Done: import pi-pocket at the pinned commit; drop repo extras and the launcher; pin dependencies.
3. Done: billing patch through `configureModels`, `phone-settings.ts`, tests.
4. Done: Android shell, `package-rootfs.ts`, `package-runtime.ts`, CI workflow with a signed APK.
5. Done: cut server and web features (section 3, first list); `check-web-imports.ts` in CI.
6. Install on the phone; verify: runtime extracts, server starts, UI loads, Claude login, one prompt, bash/git/rg
   from the agent, the billing patch on an Opus prompt.
7. No more trimming: the features left in section 3 stay.
8. Done: GitHub sign-in for the app's `git` and `gh` (`github-login.ts`, the GitHub sheet); updates from releases.
9. Self-hosting: the agent works on a clone of this repo in `home/projects` and pushes; the release reaches the app.
