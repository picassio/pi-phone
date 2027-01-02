English | [简体中文](README.zh-CN.md) | [Tiếng Việt](README.vi.md)

# pi-phone

pi-phone runs the [Pi](https://github.com/earendil-works/pi) coding agent on an Android phone, as one app. It carries
its own Linux userland (Node.js, bash, git, gh, ssh, ripgrep, fd, npm), runs Pi on
[Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable), and shows a mobile web UI in a WebView.
No Termux, no laptop, no cloud VM.

> **Status:** a personal project, built and tested on a Galaxy Z Fold 8 (Android 17). Sideload only (it targets
> Android SDK 28, see [DESIGN.md](DESIGN.md)). Expect rough edges.

<p align="center">
  <img src="docs/images/phone-sessions.png" width="250" alt="The session list on a phone">
  <img src="docs/images/phone-session.png" width="250" alt="A session: Pi ran commands, wrote a file, and answered with code and a table">
  <img src="docs/images/phone-approval.png" width="250" alt="Pi asks before changing a setting: an approval card with Deny and Allow">
</p>
<p align="center">
  <img src="docs/images/desktop-session.png" width="760" alt="On a wide screen: the session list beside a reply with a Mermaid diagram and a table">
</p>

<sub>Made with a demo app and a scripted model (`scripts/readme-shots.ts`): no real sessions, accounts, or projects.</sub>

## What it does

Each line links to its part of [docs/features.md](docs/features.md), which has the details and the setting names.

### Sessions
- Sessions, subagents and tool calls are stored as they happen. Kill or update the app mid-run and the work goes on
  where it stopped. [Durable sessions](docs/features.md#durable-sessions-and-notifications)
- A notification and a floating bubble show what each session does from any app; cards waiting for you are pinned at
  the top of their session. A card answered in another tab, asked again, timed out or stopped takes no second answer:
  the tab says why ("Tuan answered it already", "Tuan stopped the session"). [Notifications](docs/features.md#durable-sessions-and-notifications)
- The session list has Priority, Recent and folder groups, and settles idle sessions.
  [Session list](docs/features.md#the-session-list)
- `/review` has a read-only subagent review changes or a GitHub pull request; `/better` rewrites a prompt against
  your real code. [Code review](docs/features.md#code-review)
- A session can run on its own system prompt, or on one you saved in Settings › System prompts.
  [System prompts](docs/features.md#system-prompts)

### Subagents, context and cost
- Subagents run on the model you pick, report their step and minutes left, and can work in a git worktree of their own.
  [Subagents](docs/features.md#subagents-compaction-and-the-prompt-cache)
- A subagent can become a session of its own, with its whole history (its menu's **Make it a session**, or Pi's
  `session_fork`). [Other sessions](docs/features.md#plan-mode-schedules-and-other-sessions)
- Compaction at a share of the context you set; `compact_self` before a long wait; a 1-hour prompt cache; a keeper that
  holds the 5-minute cache warm during long tool calls. [Compaction and cache](docs/features.md#subagents-compaction-and-the-prompt-cache)
- Total Recall: after a compaction Pi searches and reads the session's original messages (`transcript_search`,
  `transcript_read`), and the summary cites them as `e#id`, which opens the message. [Compaction and cache](docs/features.md#subagents-compaction-and-the-prompt-cache)
- Spend by person and session, with limits. Plan usage for Claude, Codex, Copilot and Google Antigravity accounts,
  and an xAI sign-in's weekly usage. [Spend and usage](docs/features.md#models-providers-and-spend)

### Models and tools
- Claude Pro/Max (Opus 5.6 and Sonnet 5.6 among its models), Codex, Copilot, OpenRouter, API keys, several accounts per
  provider, and your own OpenAI-compatible server, its decision and image models too. A run that hits a plan limit waits
  for the reset or moves to another account.
  [Providers](docs/features.md#models-providers-and-spend)
- At your own risk: Google Antigravity (it sends nothing until you sign in), and Gemini through your own Google
  account (off by default, `webauth.providers`). [Antigravity and web accounts](docs/features.md#models-providers-and-spend)
- `bash`, `read`, `write`, `edit` and `codemode` scripts (at most 200 tool calls and 20 approvals per script).
  [Tools](docs/features.md#tools-codemode-and-pictures)
- MCP servers, local or over HTTP with OAuth. [MCP servers](docs/features.md#mcp-servers)
- Your own skills and slash commands, kept in a library and pinned to a session, a board or every session.
  [Skills and commands](docs/features.md#skills-and-slash-commands)

### Planning and other sessions
- Plan mode, interview forms, schedules (time windows, pauses; work due while the phone slept goes out when it wakes)
  and GitHub Actions watches; their results and later answers join Pi's running turn, or wait until it ends (Menu ›
  Reports while Pi works); past two, the watched runs and the queued messages fold to one line each above the message
  box. [Plan mode and schedules](docs/features.md#plan-mode-schedules-and-other-sessions)
- Pi reads, starts and messages other sessions (one it started, or whose task it ran, answers it by itself), and
  searches every old session through a word index.
  [Other sessions](docs/features.md#plan-mode-schedules-and-other-sessions)
- What Pi leaves running (dev servers, test runs, tunnels, on the phone, Linux and Windows machines) shows in Running now, the
  session's top bar and its Grid card, with ports, output and Stop. [Left running](docs/features.md#plan-mode-schedules-and-other-sessions)
- Background work keeps a record with the end of its output (machine-tool installs, Stop, site learning runs, videos,
  CI watches): one a restart cut off is told to Pi once, where it got to (`machine_tools status`, the next `site_learn`
  or `video_generate`). Running now shows the running ones live with their last lines and those a restart cut off, and
  Pi lists them with `jobs`.
- The Grid (comes with pi-phone, off until you turn it on): the sessions you put on it as large cards on an endless
  plane, as Kurowire's: each with its live conversation and a message box in the card, a head with Kuro's face, its part,
  model and state; a session's subagents as one cell of rows; one grid per board and one for the rest; lines join related
  sessions (drag from a card's dot to draw one) and carry the messages between them, as Kurowire draws them: around the
  cards, the lines of a side side by side, corners rounded, thicker far out, a ring at the end of who leads; in Kurowire's
  colours and states, ported from its code: a card's edge, sights and pill lit by its state (at work and waiting cyan, done green, failed red), the main card
  tinted, a line carrying work lit and glowing with its task's title on it, then "Answered: …" in green; a toolbar (select, pan, + Agent,
  note, line, tidy); pan, pinch, drag to place, tap to bring a card near (zoomed out it is the compact card). On a phone, as
  Kurowire 0.18's, a tap opens a card over the whole screen (it grows out of its card), a swipe goes to the next card in
  the grid's order (rows from the left, a cell's members in its place, notes last), the phone's back leads to the map
  where it was, and what you typed stays with each card; "N for you" at the foot, where the thumb is, counts who asks
  you, who failed and answers not seen, goes into the first, and "Next: … ›" over its box goes round the others; every
  box of the grid (add, settings, sectors, a new session) comes up from below with its action at its foot, over the
  keyboard, and back or a drag down closes it. A session's plan (Pi's `plan_steps`) shows under its card's head as the
  step it is at, a bar and "3 of 7", grey once it stops with steps left (its pill Answered, not Done); a path in a
  card's answer opens that session's file over the grid, and Esc or back returns to the grid as it was. Hold on the empty grid for a new
  session or a note (a page in Documents); Connect to… draws a line along which a session's messages go and their
  answers come back once (blue out, green answered; cut it, take a message back); Stop, Archive and Take off name what
  ends first; the Activity, schedules and Pi's questions on the cards. Ask Pi to arrange it: put a session on it with
  its linked sessions, line cards up, tidy, draw or cut a line (never one you cut); the cards glide there, and its toast
  has Undo. Tidy goes by the lines that stay (not a message of the last minutes or a note's), from the main card and the
  boards' main sessions, each sector on its own inside its frame, the frames side by side. A session made from a card (a fork, one it starts, a task it runs, a task session of its board) joins that grid by the card
  by itself (three to its right, three to its left, centred on it, then a column farther out; never above or below), with Undo (More › New sessions join turns it off per grid); a card's "+N" lists its linked
  sessions not on the grid, to put by it; under a card, a chip for each card it is linked to out of sight (in another
  sector, hidden, or far off), four named and "+N" for the rest, as Kurowire 0.18's: a press flies there (a hidden one
  shows, with Undo); Hide keeps a card on the grid without showing it or its lines ("N hidden" on
  top, with Show; More › Show hidden cards shows them faded). The main session stands out (larger, a ring and a
  "Main" badge; its board's main session, the one most hang from, or a card's Make main), finished ones step back
  (More › Dim finished cards), far out each card says its short ref (PP-712, #993), and More › Hide finished sessions
  or Pick several hides or takes off many at once, with Undo. Hundreds of cards stay smooth, as Kurowire 0.18's: far
  out a card is its face, state and name, furthest out its colour (needing you and failed bright); near, the 3 nearest
  the middle (a phone 1) show their conversation; looking from afar reads no session. Sectors: a frame of cards whose sessions work in one git
  worktree of the project (branch sector/<name>) or in the project's own folder; new sessions started in one work there,
  a card moved in follows from its next step (dropped into a sector's frame too; asked first while it works), and
  closing it keeps its branch. A new worktree gets the project's .env* (and the git-ignored files you list), and, if you
  ask, your uncommitted changes. The sectors stand in a list, as Kurowire 0.18's (a column on a desktop, chips on a
  phone): who works on what, whom they wait on, what needs you, Ready to review, Blocked, Last:, how far from their
  tasks' checklists, and how the branch stands (↑ to merge, ↓ behind, ✎ not committed, Merged). Merge… shows what it
  would bring (commits, lines, files, conflicts by name), refuses uncommitted work or a conflict naming the files,
  merges (as one commit if you like), closes the sector and archives its sessions. Cells: sessions given one goal as one
  card, a row each, led by one, with Tell everyone; nobody in a cell starts sessions. More › Guardrails…: whether the
  grid's sessions start sessions or subagents, the most sessions, merging, sends an hour (refused past them), pushing
  (said in their prompt only), with a table of which is which. "N running" opens Freeze (no new run starts; what they
  send each other and their schedules wait; Undo) and the kill switch, which names each run it stops, each task that
  loses its answer, each message withdrawn, and (a switch) what their commands left running. Pi does all of it too.
  [The Grid](docs/features.md#the-grid)
- Project boards (an extension), with a main session per project and task sessions in git worktrees.
  [Projects](docs/features.md#projects)

### Pi's browser
- A browser of Pi's own that you watch and can take over. Pi reads pages as numbered controls, frames and shadow roots
  included, and asks you before anything that pays, sends, books or deletes. [Pi's browser](docs/features.md#pis-browser)
- `browser_run` carries out a goal step by step, decided by the session's model or Jev.
  [Browser runs](docs/features.md#browser-runs)
- Sign-ins go on cards you fill in; Pi never sees the password. [Sign-ins](docs/features.md#sign-ins-and-passwords)
- An optional network recorder lists the requests a page makes. [Network recorder](docs/features.md#the-network-recorder)
- On a machine: headless Chrome, a window, a copy of your Chrome profile, or your own Chrome through the Chrome relay
  (several profiles). Stealth is on by default and can be set per session.
  [Pi's browser on a machine](docs/features.md#pis-browser-on-a-machine)
- Site tools, off by default (`sites.enabled`): a general feature, no site comes with the app; Pi learns a task once on
  a site you add, then calls it again without a model. [Site tools](docs/features.md#site-tools)

### Web, documents and design
- `web_search` over 37 providers, `fetch_content`, `x_search` on your xAI sign-in, and `file_to_markdown` for PDF and
  Office files. [Web access](docs/features.md#web-access-x-search-and-documents)
- OfficeCLI for `.docx`, `.xlsx` and `.pptx`. Math, Mermaid, HTML artifacts (inline in the chat too), interactive
  answers, and 152 design systems. [Replies and design](docs/features.md#replies-artifacts-and-design)
- `screenshot` at 390, 1280 and 1920 px with a layout check, `redline`, `image_compare`, and hooks that check UI before a
  turn ends. [Screenshots and UI checks](docs/features.md#screenshots-and-ui-checks)

### Images, video and audio
- `image_generate` on ChatGPT, OpenRouter, Antigravity, xAI or (off by default) Muse; `video_generate`, `video_ask`,
  `audio_transcribe`, `audio_speak`, and a `media` tool on ffmpeg. [Images, video and audio](docs/features.md#images-video-and-audio)

### Secrets, wiki and extensions
- Secrets used by name and hidden in output; a key you paste is hidden at once. [Secrets](docs/features.md#secrets-extensions-the-wiki-and-documents)
- A PARA wiki Pi consults and writes, documents in folders, and drop-in extensions that Pi can write for you; some come
  with pi-phone, off until you turn them on in Settings › Extensions.
  [Wiki, documents, extensions](docs/features.md#secrets-extensions-the-wiki-and-documents)

### Machines and control
- Sessions on other machines over SSH (Linux, macOS, Termux, Windows), with tools installed from the app, and Pi and
  Claude Code sessions continued from them. [Other machines](docs/features.md#other-machines)
- Pi operates apps on this phone, and desktop apps on your Linux, Windows and macOS machines (in the background on
  Windows and macOS, by an element's number or its label), in sessions you approve on a card.
  [Phone apps](docs/features.md#this-phones-apps), [desktop apps](docs/features.md#your-machines-apps)

### People and the app
- Your laptop and invited people over Tailscale, who else has a session open (your other devices too), devices you
  can sign out, voice calls with Pi, the side key's assistant, and dictation. [People, devices and voice](docs/features.md#people-devices-and-voice)
- A terminal, Changes with undo, backups, storage cleanup, English, 简体中文 and Tiếng Việt, and updates from GitHub
  releases. [The app](docs/features.md#the-app)
- A server and team edition in Docker. [Server and team edition](docs/features.md#server-and-team-edition)

## Install

1. Download `pi-phone.apk` from the [latest release](https://github.com/picassio/pi-phone/releases/latest).
2. Open it on an arm64 Android phone and allow the install (sideloading).
3. The first start unpacks the runtime (about a minute), then signs in by itself.
4. Sign in to a model provider: ⋯ (the session menu) › Providers.

Updates come through the app afterwards; uninstalling deletes its sessions and logins. To run it on a Linux server,
for one owner or a team, see [deploy/README.md](deploy/README.md).

### Keys for memory and search

A model sign-in is enough to start. Two more keys turn on the wiki's full search and web search:

| Key | Where it goes | What it turns on | Without it |
|---|---|---|---|
| **OpenRouter** | ⋯ › App › Providers › OpenRouter: sign in, or an API key from [openrouter.ai/keys](https://openrouter.ai/keys) | The wiki's and documents' search by meaning (`wiki.embeddingModel`), Jev ranking of the wiki's results (`wiki.rerankModel`), Jev for `browser_run`, and OpenRouter's models for images, video and `video_ask` | The wiki is searched by keyword only, in its own order |
| **DeepSeek API** | A key from [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) in ⋯ › App › Providers › DeepSeek, then ⋯ › App › Web access › DeepSeek | `web_search` through DeepSeek's Search API (about $0.75 per 1,000 searches); the same key also gives the DeepSeek models | `web_search` needs another provider; DuckDuckGo and SearXNG need no key |

The model that writes the wiki's captures of idle sessions (`wiki.captureModel`) can be any model you are signed in to.
Search by meaning and Jev's ranking cost a fraction of a cent each time, counted in Spend.

## First steps

1. The welcome asks for the app's language, a model sign-in and the phone's permissions. Each step can be skipped.
2. **Getting started** (Menu › Getting started) is a session where Pi shows only the topics you pick.
3. **+ New** in the session list starts a session in a folder on the phone or on a machine. The model menu under the
   message box picks the model and the thinking level.
4. Approve or deny the cards Pi puts in the conversation: risky commands, settings, sign-ins, questions.
5. To change a setting, open it in the session menu (⋯ › App), or ask Pi ("use Jev for browser runs") and allow its card.

More in [Every day](docs/features.md#every-day) and [Settings, and asking Pi instead](docs/features.md#settings-and-asking-pi-instead).

## How it is built

```
android/   Android shell (Java): WebView, foreground service running node, runtime installer, updater
src/server pi-pocket's server, cut down, plus pi-phone's parts (machines, places, SSH keys, secrets, web access,
           documents, interview, wiki, screenshots, CI watch, GitHub login, Claude Code billing patch)
web/       pi-pocket's web app (Preact + htm, no build step)
scripts/   Termux rootfs and runtime packaging, OfficeCLI, versions, release notes, web import, i18n and doc link
           checks, the README's pictures (readme-shots.ts: a demo app shot in Chrome, run on a computer)
test/      node:test
```

[DESIGN.md](DESIGN.md) explains the design and its decisions; [HANDOVER.md](HANDOVER.md) the current state and next
steps; [AGENTS.md](AGENTS.md) the rules for working on it (for people and agents).

```bash
npm install --ignore-scripts
npm run check   # tsc, web import check, i18n check, doc link check
npm test        # node:test; UI tests need Chromium
node src/server/main.ts --port 8788 --data /tmp/pi-data --cwd /tmp   # the server, without the Android shell
```

The APK is built by GitHub Actions only ([.github/workflows/build-apk.yml](.github/workflows/build-apk.yml)).

## Credits

pi-phone is mostly other people's work, put together for a phone. Thank you to everyone below.

### Built from

- **[Pi Pocket](https://github.com/TannerMidd/pi-pocket)** by Tanner Middleton (MIT). The server and the whole web UI started from pi-pocket 0.14 (commit `e5456a8`) and were cut down for a single-user phone app. Its design, its durable-first architecture, and most of the UI you see are pi-pocket's. License: [LICENSE-pi-pocket](LICENSE-pi-pocket).
- **[pi-termux-mobile](https://github.com/badlogic/pi-termux-mobile)** by Mario Zechner (badlogic). The idea and the first working version of an Android app that embeds Termux-built binaries and runs Pi: the Android shell (WebView, foreground service, runtime installer), the Termux package resolver behind `scripts/package-rootfs.ts`, and the APK workflow started from it (commit `a36765b`). The repository has no license file; its code is used here with credit, and permission should be confirmed with its author.
- **[Pi](https://github.com/earendil-works/pi)** by Earendil (MIT): `pi-durable` (the durable harness, tools, codemode, image reads), `pi-ai` (models and providers), `pi-coding-agent` (sign-ins, settings, sessions, skills), `pi-codemode` (the QuickJS sandbox), `pi-env` (remote execution over SSH), and `chord`. pi-phone is an app around them. The app's icon is Pi's logo ([pi.dev/logo.svg](https://pi.dev/logo.svg)), which belongs to the Pi project; pi-phone is an unofficial app, not affiliated with or endorsed by Earendil or the Pi project.
- **[pi-para](https://github.com/picassio/pi-para)** and **[qmd-engine](https://github.com/picassio/qmd-1)** (MIT): the PARA wiki, its tools and context, and its search.
- **[pi-cc-patch](https://github.com/picassio/pi-cc-patch)** (MIT): the Claude Code billing transform, ported to `src/server/cc-patch.ts` with its tests.
- **[pi-mono](https://github.com/badlogic/pi-mono)** v0.70.6 (MIT): its Cloud Code Assist provider (`google-gemini-cli.ts`) and Antigravity OAuth client, the base of `src/server/antigravity.ts`.
- **[pi-codex-imagegen](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-codex-imagegen)** by Igor Warzocha (MIT, Copyright (c) 2026 Igor Warzocha): `image_generate`'s ChatGPT (Codex) route, its images endpoint, request and headers, ported to `src/server/image-gen.ts`; see `third_party/pi-codex-imagegen/`.
- **[sim-use](https://github.com/lycorp-jp/sim-use)** by LY Corporation (Apache-2.0, Copyright 2026 LY Corporation): phone control's outline of the screen (`src/server/phone-outline.ts`, from its `AndroidOutlineRenderer` and classifiers) and its accessibility service (`PiAccessibility.java`, `PhoneControl.java`, from its device bridge's tree, gesture, input and capture handlers), ported and changed; see `third_party/sim-use/` (its license and NOTICE).
- **[jev-ultrafast](https://github.com/browser-use/jev-ultrafast)** by Browser Use (MIT, Copyright (c) 2026 Browser Use): Pi's browser reads pages with its `snapshot.js` (adapted in `src/server/browser/snapshot.js`), and acts with its act-time checks (the element as observed, in view, not covered). Ideas also from [jev-ra](https://github.com/brnyxx/jev-ra) (MIT) and [browser-use](https://github.com/browser-use/browser-use) (MIT); the browser panel's design from [Kuvo Code](https://github.com/serhatandic/kuvo-code) (ideas only, no code).
- **[pi-roam-computer-use](https://github.com/badlogic/pi-roam-computer-use)** by Mario Zechner (badlogic) (MIT, Copyright (c) 2026 Mario Zechner): the computer-use drivers' protocol, and the driver client after its `protocol.ts`, `driver-process.ts` and `drivers.ts` (`src/server/computer/`); see `third_party/pi-roam-computer-use/`.
- **[Kurowire](https://github.com/pasevin/kurowire)** by Aleksandr Pasevin (MIT, Copyright (c) 2026 Aleksandr Pasevin): the Grid's Kuro face (its paths, moods and motion), its camera geometry, gestures, collapsed and far cards, its overlays, and its lines and their routing (v0.18), ported from React to the Grid drop-in in `src/extensions-bundled/grid/`; see `third_party/kurowire/`.

### Contributed

- **[@yichan002](https://github.com/yichan002)** ([#3](https://github.com/picassio/pi-phone/pull/3)): the idea and a first version of pi-phone as the phone's digital assistant, opening with the message box listening. The assistant sheet grew from it.

### Bundled and used

- **[Termux](https://termux.dev)**: every binary in the app's userland is a [termux-packages](https://github.com/termux/termux-packages) build (Node.js, bash, coreutils, git, gh, OpenSSH, ripgrep, fd, npm, and their libraries), downloaded from the Termux repository and checked against its SHA-256 index; [termux-exec](https://github.com/termux/termux-exec) makes their scripts run. Each package keeps its own license; the build's `termux-packages.json` lists the exact packages and versions.
- **[xterm.js](https://github.com/xtermjs/xterm.js)** (MIT): the terminal.
- **[Preact](https://preactjs.com)** (MIT), **[htm](https://github.com/developit/htm)** (Apache-2.0), **[marked](https://github.com/markedjs/marked)** (MIT), **[DOMPurify](https://github.com/cure53/DOMPurify)** (MPL-2.0 or Apache-2.0), **[node-qrcode](https://github.com/soldair/node-qrcode)** (MIT): the web app.
- **[OfficeCLI](https://github.com/iOfficeAI/OfficeCLI)** by iOfficeAI (Apache-2.0): Office files, built for Android (NativeAOT) in our fork [picassio/OfficeCLI](https://github.com/picassio/OfficeCLI), with its skills in `third_party/officecli/`.
- **[effective-html](https://github.com/plannotator/effective-html)** by plannotator (MIT): the HTML design skills in `third_party/effective-html/`.
- **[OpenDesign](https://github.com/nexu-io/open-design)** by nexu-io (Apache-2.0): its design systems and five deck templates (by Zara Zhang, MIT) and GSAP's skills (by GreenSock, MIT), in `third_party/open-design/` with their licences.
- **[motion-video-kit](https://github.com/echris6/motion-video-kit)** by echris6 (MIT): the `business-motion-film` skill in `third_party/motion-video-kit/`.
- **[unslop](https://github.com/heydamir/unslop)** by Damir Sokolovsky ([@heydamir](https://x.com/heydamir), CC BY 4.0): the `unslop` skill in `third_party/heydamir-unslop/`, with one note added by pi-phone.
- **[Impeccable](https://github.com/pbakaus/impeccable)** by Paul Bakaus (Apache 2.0): nine of its detector's rules, reimplemented in the screenshot layout check, and three lines of its craft floor, adapted in the unslop note; licence and list in `third_party/impeccable/`.
- **[jakubkrehel/skills](https://github.com/jakubkrehel/skills)** by Jakub Krehel (MIT): the better-ui and better-typography checks (concentric radii, tabular figures, static CSS tells) that auton-ui proved, reimplemented in the screenshot layout check with unslop's stripe and gradient signs; licence and list in `third_party/jakubkrehel-skills/`.
- **[huashu-design](https://github.com/alchaincyf/huashu-design)** by alchaincyf (MIT): the three-direction process, borrowing, colour and type, materials and the 92-style catalogue, rewritten as references of `design-artifact`, with its seven overview sheets; licence and list in `third_party/huashu-design/`.
- **[pi-review](https://github.com/earendil-works/pi-review)** by Earendil (MIT): its review rubric, as written, in `third_party/pi-review/`, which `/review`'s subagent follows.
- **[pi-better](https://github.com/nicobailon/pi-better)** by Nico Bailon (MIT): `/better`, ported, with its `helper.md` and `brief.md` as written in `third_party/pi-better/`. helper.md is built on the "Depth" prompt from [Felix Rieseberg's](https://felixrieseberg.com/how-to-be-more-ambitious-a-tutorial-for-humans-with-models/#depth) "How to be more ambitious: A tutorial for humans with models".
- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)** by Lauren Tan ([@poteto](https://github.com/poteto), MIT): the `statechart` skill in `third_party/pstack-statechart/`, with the four boba models of **[statechart-art](https://github.com/kevintngo/statechart-art)** by Kevin T. Ngo (MIT) as its examples, and thirteen of its skills as the pstack commands in `third_party/pstack/`.
- **[TLA+ tools](https://github.com/tlaplus/tlaplus)** (MIT): TLC, and **[Eclipse Temurin](https://adoptium.net)** (GPLv2 with the Classpath Exception): its Java, installed on machines from their releases and built into the server edition's image.
- **[ripgrep](https://github.com/BurntSushi/ripgrep)** (MIT or Unlicense) and **[fd](https://github.com/sharkdp/fd)** (MIT or Apache-2.0): installed on machines from their own releases.
- **[FFmpeg](https://ffmpeg.org)** (these builds GPL): installed on machines, downloaded by each machine from [BtbN's FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) (Linux, Windows; GPLv3) and [Martin Riedl's builds](https://ffmpeg.martin-riedl.de) (macOS; GPL, built with `--enable-nonfree`, so for the machine's own use only). pi-phone does not carry or pass them on.
- **[HyperFrames](https://github.com/heygen-com/hyperframes)** by HeyGen (Apache-2.0): rendering HTML to video, installed on machines from npm with its pinned lockfile in `third_party/hyperframes/`, run by **[Node.js](https://nodejs.org)** (MIT) from nodejs.org.
- **[libheif-js](https://github.com/catdad-experiments/libheif-js)** by Kiril Vatev (LGPL-3.0; libheif by Dirk Farin and struktur AG, LGPL-3.0): HEIC and HEIF photos decoded to JPEG, as WebAssembly. It is not MIT: it ships as its own npm package (`node_modules/libheif-js`, its license beside it), loaded from there and not changed, so it can be replaced with another build of it; its source is at the link. With **[heic-convert](https://github.com/catdad-experiments/heic-convert)** and heic-decode by Kiril Vatev (ISC), **[jpeg-js](https://github.com/jpeg-js/jpeg-js)** (BSD-3-Clause) and **[pngjs](https://github.com/pngjs/pngjs)** (MIT).
- **[open-computer-use](https://github.com/iFurySt/open-computer-use)** by Leo (iFurySt) (MIT, Copyright (c) 2026 Leo): computer use on machines (ocu), built in our fork [picassio/open-computer-use](https://github.com/picassio/open-computer-use) (password fields marked and refused) and installed as a machine tool; its license and notices in `third_party/open-computer-use/`.
- **agent-board** and **ACS (agent-crew)** by Picassio (MIT): the task types, states, and task protocol of Projects, and the board's design.
- **[pi-web-access](https://github.com/nicobailon/pi-web-access)** by Nico Bailon (MIT): `web_search` and `fetch_content`, and the 37 search providers ported from it to `src/server/web/providers/`.
- **[markit](https://github.com/shift-labs-ai/markit)** by Shift Labs (MIT): documents to Markdown, through our fork [picassio/markit](https://github.com/picassio/markit) (npm `markit-engine`), which adds the Android build.
- **[Readability](https://github.com/mozilla/readability)** (Apache-2.0), **[linkedom](https://github.com/WebReflection/linkedom)** (ISC), and **[Turndown](https://github.com/mixmark-io/turndown)** (MIT): web pages to Markdown.
- **[pi-interview](https://github.com/nicobailon/pi-interview-tool)** by Nico Bailon (MIT): the `interview` tool's question format, its checks, and its answers to Pi, ported to `src/server/interviews.ts`; the form is pi-phone's own.
- **[KaTeX](https://katex.org)** (MIT): math in replies and wiki pages.
- **[Open Intelligent UI](https://github.com/thesysdev/open-intelligent-ui)** by Thesys (MIT): the component library for interactive answers, in `third_party/open-intelligent-ui/`, on **[OpenUI](https://github.com/thesysdev/openui)** (`@openuidev/react-lang`, MIT), **[React](https://react.dev)** (MIT), **[MapLibre GL JS](https://maplibre.org)** (BSD-3-Clause), **[Lucide](https://lucide.dev)** (ISC), and **[Zod](https://zod.dev)** (MIT). Maps use [OpenFreeMap](https://openfreemap.org) tiles of [OpenStreetMap](https://www.openstreetmap.org/copyright) data and the public [OSRM](https://project-osrm.org) server; photos come from Wikipedia and Wikimedia Commons, under their own licenses.
- **[pele](https://github.com/obsidianmd/pele)** by kepano (MIT): Mermaid diagrams and charts in replies and wiki pages.
- **[Photon](https://github.com/silvia-odwyer/photon)** (Apache-2.0): image resizing, in WebAssembly.
- **[quickjs-wasi](https://github.com/vercel-labs/quickjs-wasi)** (MIT): the codemode sandbox.
- **[jiti](https://github.com/unjs/jiti)**, **[undici](https://github.com/nodejs/undici)**, **[ws](https://github.com/websockets/ws)** (MIT).
- Fonts: **[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)** and **[Geist](https://vercel.com/font)** (SIL Open Font License 1.1; see `web/fonts/`).

### Learned from

- **[pi-subagent](https://github.com/badlogic/pi-subagent)** by Mario Zechner: named in the first design as the subagent experience to mirror (the subagents here are pi-pocket's).
- **[pi-browser](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-browser)** by Igor Warzocha (howaboua, MIT): `browser_attach`'s tab ownership (Pi's tabs open in the background, windows they open are Pi's by Chrome's opener, the owner's tabs are left alone), its use of the browser's own connection, and finding a browser whose remote debugging was turned on at `chrome://inspect/#remote-debugging` (design only, no code).
- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)**'s interrogate by Lauren Tan: the board rule that a finding counts only when a run proves it (wording only).
- **[T3 Code](https://github.com/pingdotgg/t3code)** by Ping (MIT): inline artifacts follow its visual replies (`html_render`): a themed page above the reply, shadcn/ui's variable names, the theme in the page's address then in messages, the frame fitted to the page's reported height, links handed to the app, local images embedded at publish, the 512 KB limit, zoom and full screen. Rewritten for pi-phone (the artifact tool's `inline`, the app's own tokens).

## License

pi-phone's own code is [MIT](LICENSE). The parts above keep their own licenses: pi-pocket's code here stays under
its MIT license ([LICENSE-pi-pocket](LICENSE-pi-pocket)), and the bundled Termux packages under theirs. Pi's logo,
used as the icon, is the Pi project's and is not covered by pi-phone's license.
