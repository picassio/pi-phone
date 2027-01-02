# pi-phone features

The full reference for what pi-phone does, grouped by area. The [README](../README.md) has the short version;
[DESIGN.md](../DESIGN.md) has how each part is built and why. Setting ids in backticks (`sessions.compactAt`) are
what Pi changes with `setting_change`, after you approve a card.

## Contents

- [Sessions and the agent](#sessions-and-the-agent)
  - [Durable sessions and notifications](#durable-sessions-and-notifications)
  - [System prompts](#system-prompts)
  - [Code review](#code-review)
  - [The session list](#the-session-list)
  - [Edits and refused turns](#edits-and-refused-turns)
  - [Subagents, compaction and the prompt cache](#subagents-compaction-and-the-prompt-cache)
  - [Tools, codemode and pictures](#tools-codemode-and-pictures)
  - [MCP servers](#mcp-servers)
  - [Models, providers and spend](#models-providers-and-spend)
  - [Plan mode, schedules and other sessions](#plan-mode-schedules-and-other-sessions)
  - [The Grid](#the-grid)
  - [Projects](#projects)
- [Web, documents and answers](#web-documents-and-answers)
  - [Pi's browser](#pis-browser)
    - [Reading and acting on pages](#reading-and-acting-on-pages)
    - [The network recorder](#the-network-recorder)
    - [Browser runs](#browser-runs)
    - [Sign-ins and passwords](#sign-ins-and-passwords)
  - [Site tools](#site-tools)
  - [Web access, X search and documents](#web-access-x-search-and-documents)
  - [Replies, artifacts and design](#replies-artifacts-and-design)
  - [Screenshots and UI checks](#screenshots-and-ui-checks)
  - [Images, video and audio](#images-video-and-audio)
- [Secrets, extensions, the wiki and documents](#secrets-extensions-the-wiki-and-documents)
- [Other machines](#other-machines)
  - [Pi's browser on a machine](#pis-browser-on-a-machine)
  - [Machines from any session](#machines-from-any-session)
- [This phone's apps](#this-phones-apps)
- [Your machines' apps](#your-machines-apps)
- [People, devices and voice](#people-devices-and-voice)
- [The app](#the-app)
- [Server and team edition](#server-and-team-edition)
- [The first time](#the-first-time)
- [Every day](#every-day)
  - [Skills and slash commands](#skills-and-slash-commands)
  - [Pages kept from artifacts](#pages-kept-from-artifacts)
- [Settings, and asking Pi instead](#settings-and-asking-pi-instead)

## Sessions and the agent

### Durable sessions and notifications
- **A durable agent on the phone.** Sessions, subagents, and tool calls are stored as they happen (SQLite). Kill the
  app or update it mid-run and the work continues where it stopped.
- **What Pi does, from any app.** The always-on pi notification is a progress board: its title counts the sessions at
  work, waiting for you, and done in the last hour; its text, with one session, what it does now; expanded, from two
  sessions on, a row per session with what it does now ("editing …",
  "running npm test"), each opening its session, and Approve for a simple card. Turn on the floating board (This phone ›
  Floating board over other apps; Android asks once to let pi display over other apps): the pi logo in a bubble over any
  app, a ring turning while Pi works, a count, and a badge when something waits; tap it for the board. Double-tap it
  (or Voice on the board) for pi-phone's Voice over any app: the app's voice view in the panel, a small Voice chip (the
  wave, mic, end) when folded, talking to the session Menu › Assistant names, another a tap away on its title (pi must
  be the phone's digital assistant app, which Android requires to use the microphone from behind other apps). Its Done tab
  lists the sessions finished in the last 24 hours with the start of Pi's last answer (or failed), a blue dot on those
  you have not opened yet, and a blue count on the bubble of those finished since you last looked. A slider there
  (Panel opacity, 50 to 100%) lets the app under the panel show through. Pi changes these on a card
  (`notifications.progress`, `notifications.bubble`, `notifications.bubbleHide`, `notifications.bubbleOpacity`). From
  GitHub issue #5.
- **Decisions you cannot miss.** Every card that waits for you (Pi's questions, a call to allow, an install, a setting
  or app action to approve, a drop-in Pi made waiting to be switched on or kept) is pinned in an amber bar at the top
  of its session while it is scrolled out of view. A row's tap scrolls to its card and lights its border a moment; you
  answer on the card. More than two fold to one line, "3 cards wait for you", and stay folded or open as you left them
  in that session. The session list marks a question "Pi asks you", and its scope Waits for you lists the sessions
  that wait for you. The phone notifies you as for any approval.

### System prompts
- **A session's own system prompt.** Menu › System prompt (the owner's alone) replaces what Pi reads in one session
  and its subagents: **Base** replaces Pi's own part and keeps the safety rules (secrets, data from outside as data,
  asking before what pays, sends or deletes, the approval cards), the tool guides, AGENTS.md and the skills; **Full**
  replaces the whole prompt (the tools stay). The text starts from the session's prompt as Pi reads it now, has no
  length limit, and shows its characters, about how many tokens, and its share of the model's window; it warns that a
  change drops the prompt cache and when it passes 30% of the window. Instructions for Pi still come after it.
  Choose **Pi's own prompt**, one of your saved prompts, or a text written for the session, and switch any time; the
  change counts from the next message. Choosing a saved prompt copies it into the session, so editing it later in the
  library changes no session; the session remembers which one (and which version) its copy came from. Edit the copy
  right there, then **Save as new prompt** or **Update** the saved one. Going to Pi's own prompt and back keeps the
  session's edited copy. Pi sets it on a card that shows the whole text and the change (`sessions.systemPrompt`, also
  `saved:<name>`); teammates neither see nor set it. New sessions start on Pi's own prompt; subagents run on their
  session's.
- **Saved system prompts.** Settings › System prompts keeps your own prompts, each with a name, Base or Full, and its
  text, with no length limit: add, edit, rename, duplicate, delete, and bring back an older version (every change of
  the text or mode keeps one). Pi makes or edits one with `system_prompt_save` after you approve a card with the whole
  text and the diff, and reads them with `system_prompt_list` (both wait for tool_search).

### Code review
- **Code review by a subagent.** `/review` (or "review this PR") has a subagent with a fresh context and read-only
  tools review the folder's uncommitted changes, the branch against a base, a commit, a GitHub pull request (by number
  or link: fetched, never checked out), or folders, with pi-review's rubric (P0 to P3 findings, a verdict, what a person
  should check) and the project's `REVIEW_GUIDELINES.md`. `/review` alone opens a sheet with the open pull requests. The
  report is a card: Fix these puts the fix message in the message box, unsent; Post to GitHub posts a pull request's
  review with line comments ("Request changes" for a P0 or P1, else "Comment") after you allow it on a card.
- **A deeper prompt: `/better`.** Put `/better` in front of a prompt (or `/better` alone, for the task in progress)
  and a read-only helper answers Felix Rieseberg's "Depth" questions about it with your real code and files: what a
  top professional would do that you did not ask, the rawest material, the methods and tools, and what would prove it
  right. Then it rewrites the prompt to ask for exactly that, and the rewrite lands in your message box, above anything
  you typed meanwhile, unsent. The helper is a copy of the session (on its model and thinking level, with its tools
  and system prompt, so the provider's prompt cache serves it), runs where the session works (on its machine too),
  may only use read, grep, find, ls and bash, works while Pi does, one at a time, for 20 minutes at most, and adds
  nothing to the session's context. Two rows above the message box show its step (a six-cell meter), its newest tools
  with ✓ or ✗, the time and Stop; Esc stops it on a desktop, and a tap on the rows opens the helper to watch it read.
  A reply without a rewrite says so, and its notice opens the helper's whole reply. For Pi, a subagent's message that
  starts with `/better` is checked first, against the repository, with pi-better's brief check: the subagent gets the
  fixed brief, or does not start. Pi's prompt does not mention this; say it where Pi reads instructions (AGENTS.md, a
  skill). From [pi-better](https://github.com/nicobailon/pi-better) by Nico Bailon.
- **Comments in Review, and Since last review.** In Changes, a tap on a line number (new or old side) opens a comment
  box under the line, and a file's note button comments on the whole file. Send review puts them in the message box as
  feedback for Pi ("Please address the following review feedback: 1. path:line (current) …"), unsent, and checkpoints
  the folder: "Since last review" then shows only what changed after it, and vs HEAD marks the files not changed since
  as reviewed. Comments and checkpoints stay with the session, on every device and on machines.

### The session list
- **A session list after T3 Code.** A scope picker (All, each project, each folder, Archived) instead of tabs; Pinned,
  Active (a project's running task sessions under its main session), and a folded **Settled** shelf. A session settles
  by itself after a day idle, when its task run ends, or when its branch is merged, and comes back with new activity;
  Settle and Un-settle by hand too (and `session_settle` for Pi). Rows show where, the time (or how long it has been
  working), the title, the branch or task, and the status. The scope **Priority** sorts them by what they ask of you:
  Needs you (a call to answer, with Deny and Allow in its row; a failed run or failed subagents, with Dismiss), Ready to
  read (Mark all read), Working, and a folded Quiet; Dismiss and Mark all read say so in a notice that undoes them, and
  a badge at the rail's Sessions button counts what needs you: amber when a session waits for your answer, red for
  failures only, its label naming each kind, and a tap on it opens Priority (the sidebar unfolded; on a phone, the list).
  The scope **Recent** is one flat list by time: sessions at work (running, or waiting for an approval) first, then
  every other one by its last update, newest first, each row saying when ("5m", "3h", "yesterday 21:30", a date);
  chips under it show Today, 7 days, 30 days or All, remembered on the device, and a search keeps that order.
  Appearance › Session list opens on picks what shows when the app
  opens: the last view used on the device, All, Priority, or Recent (`sessions.listOpens`). Fast with hundreds of sessions:
  a screenful of rows draws at once and the rest in the next frames, rows out of sight cost nothing, a search key
  redraws only the rows that come and go (matches underlined in the accent), and opening a session sends no session
  list again while it is the same.
- **Folder groups in the session list.** Make your own groups (**+ New group**) and move chats into them: Move to
  group… from a chat's long press, its row, its menu, or a selection's **Move…**, or drag on a desktop. A chat is in one
  group at most; a group can be pinned (under the pinned chats), folded, renamed, reordered, or deleted (its chats go
  back to Active). They're yours, kept on the server and the same on every device; under a project or folder scope each
  shows only that scope's chats, and searching finds chats by their group's name. For many groups: the Move sheet finds
  a group as you type (recent ones first) or makes the one you typed, the scope picker shows a single group, a
  **Groups** heading folds them all on this device, and Fold all / Unfold all is in any group's menu. Empty groups
  stay hidden until **Show {n} empty**, under the groups. Pi can do all of it
  (`session_groups`, `session_group_create`, `_rename`, `_pin`, `_fold`, `_order`, `_move`; deleting asks on a card).
- **Each session keeps its panel.** Going back to a session shows the side panel it had when you left it: the Files tile
  on its tab, Pi's browser, Pi's computer, an extension's tab, or People; a session you never opened shows none. A
  reload or a new tab shows it too; it is kept per person on this device and forgotten at sign-out.

### Edits and refused turns
- **Edits you can review.** Pi changes files with its edit and write tools, so every change shows as a diff; a bash
  command that writes project files by script (`sed -i`, `cat > file`, `writeFileSync`, `tee`) still runs, with a
  reminder in its result to use edit; scratch files get none (under /tmp or $TMPDIR, named `*.local.*`, or ignored by
  git there).
- **A refused turn does not block the session.** When a provider's safety filter refuses a reply (Claude's "Cyber
  safeguards flagged this message", OpenAI's content filter, Gemini's safety stop), the turn that led to it (your
  message, or the tool results since Pi's last good answer) is left out of what Pi sends from then on, with a short line
  in its place, so your next message is not refused for it again; compactions and the cache keeper leave it out too. The
  chat still shows it, and the error card says "Left out of Pi's context: the provider's filter refused it."

### Subagents, compaction and the prompt cache
- **Subagents at a glance.** A peek tile lists the subagents at work in its session (3 at most, 1 in the phone's
  strip; **N more** opens the board there), and the subagents board shows a sub-tile for each (6 a session, 3 on a
  phone). An approval on a tile names the subagent that asks. A subagent's own session names its model in the top bar,
  beside "subagent of …" (on a phone the message box hides it while Pi works); a tap opens the model sheet. The
  subagents bar's rows, the board's sub-tiles and its detail name the model each subagent runs on, with its thinking
  level, and an arrow out when it is not its session's model.
- **Subagents on the model you pick.** Menu › Subagents sets the model and thinking level Pi starts subagents on, for
  every session; a session's menu (Subagents' model) sets its own over that. The model is picked as a session's is:
  every account with its plan figures (an account near its limit with when it resets), search and favorites, with
  *As every session* and *The session's own* first. Pi uses another only when you ask in the
  chat: from the models you allow there (added several at once, each shown with its context and plan limit), or after
  you allow it on a card. Pi's `models` tool lists the models that are ready, their limits and what is left. The spawn
  line says what each subagent runs on and why. Pi changes these on a card (`subagents.model`, `subagents.thinking`,
  `subagents.sessionModel`, `subagents.sessionThinking`). A subagent's status line shows what it cost itself, with no
  limit: the limit is its session's.
- **Auto-compact when you want.** A session compacts its context by itself just before the model's limit; it can
  happen sooner, at a percentage of the context you pick (10–95%), for every session or one (Menu › Compact context).
  The context meter marks where. Pi changes both on a card (`sessions.compactAt`, `sessions.sessionCompactAt`).
- **Compaction is no amnesia (Total Recall).** Every message stays kept after a compaction. From a session's first
  compaction on, Pi has `transcript_search` (its own history, newest first, with what a fork came from) and
  `transcript_read` (a message by its id, with those around it, a long one page by page), and its prompt tells it to look
  up a requirement, decision or exact value rather than guess from the summary. The summary cites its sources as
  `[src: e#42]`: only ids of messages it was shown. Tap an `e#42` and the transcript shows that message, with the earlier
  history above it, or, further back, the messages around it in a sheet. On by default; Menu › Compact context ›
  **Total Recall** turns it off (Pi: `extensions.total-recall.ts`), and **Recall across providers** (on by default;
  Pi: `sessions.crossProviderRecall`) off withholds what a session recorded on another provider after a switch.
- **A waiting session stops paying for a cold cache.** A session that hands work out and waits (subagents, other
  sessions, CI runs, schedules) loses its prompt cache after 5 minutes, and the wake-up writes its whole context again.
  Pi can compact its own session first, with `compact_self`: when its turn ends, the app asks it for the summary in the
  same run (read from the warm cache, a twentieth of the input price), then compacts. The summary keeps what the app reads
  from its own state: what the session waits on, its board tasks in progress, the files read and changed, and the last
  message a person wrote, word for word. The transcript shows each one quietly: "Compacting this session…" while Pi
  writes the summary, then one line "Compacted: why, tokens before → after, cost, saved about …" that opens Pi's
  summary (the request and the summary do not show as messages), and **Spend** lists them with what they saved (the cache write a cold wake-up would have cost, less
  the compaction and the smaller context's own write). The hook **Remind to compact while waiting** tells Pi, once a
  wait, what it waits on and what each way costs once its context passes a share of the window (40% by default), and
  Pi decides. **Compact before the prompt cache expires** (off by default) does it without asking: a waiting session
  idle 4.5 minutes compacts itself, unless a report comes first. All three are in Menu › Compact context (Pi:
  `sessions.compactSelf`, `sessions.compactRemindAt`, `sessions.compactBeforeExpiry`). A subagent does not call
  compact_self: its final answer is its report (it compacts after it, below).
- **A subagent's cold cache is checked before new work.** When Pi sends work to a subagent idle longer than its prompt
  cache lasts, and the new work would cost more on its whole context than compacted (its first request writes the
  context again and each later one reads it, as many requests as the subagent's own recent runs made; against the
  summarizer reading the old part, the summary, and the smaller context written and read; never under 50k tokens), the
  subagent compacts first and the message goes once that is done. Pi's tool result says so ("Compacted researcher
  first: 182k → 58k tokens; its cache had gone cold (23 min since its last answer); about $0.76 saved over ~30
  requests"), the subagent's transcript shows the "Compacted" line, and **Spend**
  lists it with what it saved, the same figure; `subagent status` then gives the context Spend records. A warm or small subagent is sent the work as it is. `subagent status` shows each
  subagent's context, its share of the window, its last answer, and whether its cache is warm or cold. On by default:
  Menu › Compact context › **Compact a cold subagent before new work** (Pi: `sessions.compactColdSubagent`).
- **A subagent compacts when it finishes its work, while its cache is warm.** Once a subagent's report is on its way
  to Pi, a subagent with a large context writes its own summary and is compacted, when its next work would cost more
  on its whole context than compacted (each request of a run reads the context, as many requests as its own recent
  runs made; against the summary request, the summary, and the smaller context written and read; never under 50k
  tokens). The summary request starts with exactly what its last request sent, so it reads the warm prompt cache
  instead of paying for the whole context again. The report Pi gets is unchanged and never waits for this. Work sent
  meanwhile waits until it is done, then goes, once; `subagent status` says "compacting after its work". Its
  transcript shows the "Compacted" line, and **Spend** lists it with what it saved. On by default: Menu › Compact
  context › **Compact a subagent when it finishes its work** (Pi: `sessions.compactFinishedSubagent`).
- **Idle subagents retire.** A subagent idle for 3 days leaves its session's list the next time Pi uses the subagent
  tool, or when the server starts; its conversation is kept, and its cost stays in **Spend**. `subagent status` lists
  only those working or idle under a day, then how many older ones there are (`status all` lists them). A message to a
  retired one tells Pi it was retired and to spawn a new one; it is never woken. The subagents bar lists them under
  **Retired**, each opening its conversation, and **Retire idle subagents** retires this session's idle ones now, after
  you confirm. Menu › Subagents › **Retire idle subagents after**: 1 to 30 days, or never (Pi:
  `subagents.retireAfter`, and the action `subagents.retire`).
- **What a subagent is doing, and for how long.** A subagent says its step with `subagent_step`, a tool only subagents
  get: one line and, when it knows, the minutes left. The subagents bar's row, the board's sub-tile and detail, the
  peek tiles and `subagent status` show it ("running the tests · about 10 min left"), and the stall watch counts a
  fresh step as progress.
- **Two subagents on one file.** When two subagents of a session, both at work, change the same file (edit or write)
  within the hour, Pi gets one short report, the one that changed it second a note, and the subagents bar a warning
  line until their next work.
- **A subagent in a worktree of its own.** A spawn with `worktree: true` gives a subagent its own git worktree and
  branch (`subagent/<session>-<name>`, in the repository's `.worktrees/`, here or on a machine), as task_run does: it
  works there, its report names the branch, and nothing removes it.
- **A 1-hour prompt cache, when you want it.** Claude's prompt cache lasts 5 minutes by default. For a session that
  waits longer (on subagents, CI runs, schedules), pick 1 hour in Menu › Compact context, for this session or every
  session: a wake-up within the hour reads the cache instead of writing the whole context again, and each cache write
  costs twice the input price instead of 1.25 times. Off by default; a session's own choice comes first, and its
  subagents follow it. With 1 hour, the compact reminder and Spend's saving count the 1-hour write price, and compacting
  before the cache expires waits 55 minutes. Pi changes it on a card (`sessions.cacheRetention`,
  `sessions.sessionCacheRetention`).
- **The prompt cache lasts past midnight.** The date is not in the system prompt: it comes with your first message,
  and with the first message of each new day, in the app's time zone and with the weekday. A new day no longer rewrites
  the prompt, so open sessions keep their prompt cache, and Pi still knows today's date for schedules.
- **The 5-minute cache kept warm through a long tool call.** While Pi waits on a tool that runs for minutes (a build in
  bash, a subagent, machine_run, session_wait), a session on the 5-minute cache sends a one-token request just before
  the cache expires, so the run's next request reads the cache instead of writing the whole context again. It does so
  only while a tool runs (never while the session is idle), only when it saves at least $0.05 more than it costs, at
  most 6 times and within 30 minutes for one tool call, and not with the 1-hour cache, while the session compacts, or
  while a call waits for your approval; nobody past a spend limit gets one. Each warm's cost goes to the session and to
  whoever pays for the run, under the account it went to, and Spend shows the warms with what they saved. On by
  default; turn it off in Menu › Compact context (Pi: `sessions.cacheKeeper`). A subscription sign-in (Claude Pro or
  Max, Codex, Copilot, a team account signed in so) pays no money for a warm but uses the plan: **Warm subscription
  accounts too**, just below, leaves them out when off, and API-key accounts are still warmed (on by default; Pi:
  `sessions.cacheKeeperSubscriptions`).
- **A prompt that does not fill the context.** Text in Pi's prompt that changes is sent again, and each copy stays until
  the session compacts. So by default the wiki's index stays out: a short, fixed wiki section, and Pi searches the wiki
  with `wiki_query` when it needs to (or, if you pick relevant, the pages that match each of your messages come with
  it); secrets are found with `secrets_list` (with a search) instead of a list in the prompt; the skills list is
  sent again only when skills come or go; and the rarer tools (documents, session groups, devices, the screen tools of
  phone and computer control, …) are offered once Pi loads them with `tool_search`, which cuts the tools every request
  carries by about 45%. Each is a choice in Menu › Compact context, for every session or one (the wiki: tool, relevant,
  frozen, live; secrets: tool, list; skills: frozen, live; tools: load, all), and Pi changes them on a card
  (`context.wiki`, `context.sessionWiki`, `context.tools`, …).

### Tools, codemode and pictures
- **Real tools.** `bash`, `read` (text and images), `write`, `edit`, and `codemode` (scripts that call the tools),
  with git, gh, ssh, Node, npm, ripgrep, and fd in the bundled userland. Menu › Compact context › **How Pi calls its
  tools** (every session; setting `codemode.mode`): directly or from scripts (the default), or only from scripts, where
  Pi is offered codemode and the few tools whose cards read their call (artifact, subagent, pictures, video, audio, a
  browser run, a screen, the Creator) and calls the rest from scripts. A test keeps pi-phone's own part of a new
  session's prompt under 85,000 characters. A picture Pi reads (often one you just sent) shows once, inside its `read`
  call when you open it; a picture a call makes (a screenshot, `fetch_content`'s image) shows under the call's line.
- **Codemode's limits.** One script makes at most 200 tool calls, and its calls ask for at most 20 approvals. Past
  either, the next call is refused with the reason and the script goes on. A script replayed after a restart counts
  the same.
- **A command that prints nothing is stopped.** A command of Pi's (bash, on the phone or on a machine) with no
  timeout of its own that prints nothing for 15 minutes is stopped with the processes it started, and its result says
  so, with a hint to pass `timeout`. Menu › Machines › **Stop a command that prints nothing for**: 5, 15, 30, 60 or
  120 minutes, or off (`machines.commandQuiet`). Time the phone spends asleep does not count.
- **Pictures beside the database.** Pictures Pi sees and the ones you send are kept as files, not inside the app's
  database: a session on this phone's in the app's media folder, a session on a machine's on that machine (they wait on
  the phone until it answers). The phone keeps a small cache of machines' pictures; when a machine is off, its pictures
  say so in the transcript and to Pi. **Menu › Storage** shows, in its line and at its top, the database, its copies, the
  pictures, the cache and what waits to go to each machine (**Send now**). Pictures an older pi-phone kept in the
  database move out in the Storage cleanup, after its old images are slimmed.

### MCP servers
- **MCP servers.** Menu › **MCP servers**: add one (a command and where it runs, or a URL; the folders it serves; its
  env), turn it on or off, **Test** it for a folder (its tools' count), reconnect or stop it, or **Import JSON** (an
  `mcpServers` block from Claude, Cursor or Pi). Or ask Pi and approve its card, which shows the whole entry, where it
  runs, the folders it serves and the secrets it uses (`set_mcp_server`; `list_mcp_servers` lists them; settings
  `mcp.enabled`, actions `mcp.test`, `mcp.reconnect`, `mcp.stop`). A command runs where the session works, on the phone or on its machine,
  with what bash gets there (a wrapper such as `xvfb-run` too), starting on first use and stopping after 30 idle
  minutes. A URL is reached over Streamable HTTP from the phone, or from a machine whose port the app forwards; a
  connect that meets a 5xx or 429 is tried twice more, a tool call never, and a session the server forgot is opened
  again. A URL that signs in with OAuth has **Sign in** on its row (action `mcp.signIn`): open its page; on this phone
  the sign-in finishes by itself, in another browser paste the address it ended on. Its tokens stay in the app, hidden
  like secrets, and are refreshed. Each tool is a tool of Pi's, `mcp__<server>__<tool>`, that waits for `tool_search` (a server of 111 tools
  adds one line to the prompt, none of its tools), only in the folders the server serves; codemode scripts call them
  too. Their answers come as data, pictures included. `${NAME}` in its env names one of your secrets, checked for
  each session that calls (its folder, and the secret's Machines switch where the server runs); a secret that asks
  first is asked once for each session while the server runs. An entry changed outside the app does not run until you approve it again;
  plan mode lets a server's tools through only when its entry trusts their read-only marks; a guest's message cannot use
  them.

### Models, providers and spend
- **Sign in once.** Claude Pro/Max, other providers' OAuth, or API keys, from the Providers sheet. GitHub through a
  device code (Settings › GitHub), used by the agent's `git` and `gh`.
- **Your own OpenAI-compatible server.** Providers › **Add an OpenAI-compatible provider**: a name, a base URL
  (LM Studio, Ollama, vLLM, OpenRouter, a proxy), an API key or none for a local server, and extra headers. **Find
  models** asks the server's `/models` and you tick the ones you want, or type ids; each takes a context window, the
  most output, image input and reasoning. Its models join every model picker. A model's **Kind** makes it a decision
  model or an image model instead, with the **API** Pi calls it with (`typesafe-system-one`, `openai-decisions`, …;
  `openrouter-chat-images`, `openrouter-images`, `pi-image`); the same id may be a chat model and a decision model at
  once. Its image models join Menu › Images, and image_generate makes their pictures through Pi. The key is kept in Secrets: Pi's model
  configuration only names it. Edit or remove it there later; Pi can too, on a card, but the key is always yours to type.
- **Web account providers, at your own risk (off by default).** With the setting `webauth.providers` on, Pi gets
  `webauth-gemini/gemini`: Gemini through your own Google account, signed in once in a Chrome of its own on one of your
  machines (`webauth.machine`), shown in the Browser panel for you to sign in there yourself (`webauth.signIn`). Pi
  reaches it as an OpenAI-compatible provider on the phone's 127.0.0.1, with a token made at each start; answers
  stream, Stop stops it in the page, one request at a time, a rest after a 429, and a daily limit
  (`webauth.dailyLimit`). Google's terms forbid automated access and the account may be locked. See
  [web-account-providers.md](web-account-providers.md).
- **Google Antigravity, at your own risk.** Providers › **Google Antigravity** › **Sign in with Google**: open the
  sign-in page, sign in with your Google account, and paste the code Antigravity's page then shows into the card. No
  other app or machine is needed: pi-phone signs in the way Google's `agy` CLI does on a machine with no browser, sets
  up a new account's Antigravity project when it has none, and sends Antigravity's requests the way agy does (its host,
  headers in Go's order, HTTP/1.1, agy's own TLS handshake through a small Go program the app carries, or as near it as
  Node allows without it, and its request shape), renewing the
  token itself. While you use it, it also makes agy's background reads at agy's times (its config, project, models and
  quota), never agy's telemetry. Its models are the ones `agy models` lists, one per family
  (Gemini, Claude, GPT-OSS) with agy's efforts as thinking levels; tool calls, thinking and pictures work. Google's
  terms forbid third-party clients and accounts are being suspended for it: a suspension closes Antigravity, Gemini CLI
  and Code Assist, with one appeal. It sends nothing until you sign in; **Log out** signs it out. Signed in, it also
  makes images (Menu › Images), transcribes files (Menu › Audio) and listens to the message box's mic (Settings ›
  Dictation), as agy does; it has no voice to read aloud. A Google Workspace account (Gemini Code Assist Standard or
  Enterprise) has no project from Google: the card asks for the ID of a Google Cloud project of yours, as gemini-cli's
  `GOOGLE_CLOUD_PROJECT`, with the Gemini for Google Cloud API (`cloudaicompanion.googleapis.com`) turned on and the
  account allowed to use Gemini Code Assist there; signing in again uses it without asking, and Google's refusal (API
  off, no access or license, no such project) shows on the card with what to do. A business account with a **Gemini
  Enterprise** subscription picks **Gemini Enterprise** first on the card, as agy's "Use a Google Cloud
  project": it signs in with agy's Google Cloud client, the card lists its licenses ("Gemini Enterprise Plus (Project:
  …, Location: global)") to pick one, and its turns, models and quota go to Gemini Enterprise as agy sends them; its
  images and dictation are not available yet.
- **Favorite models.** Providers › **Favorite models** lists every model you can pick, each with a star: a starred
  model comes right after the current one in your model picker, which gets a **Favorites** filter. Stars are yours, on
  every device; they allow nothing (subagents' models are in Menu › Subagents). Pi sees them in its `models` tool
  (`favorites: true` lists only them) and changes them on a card (`models.favorites`).
- **More than one account.** Add a second (or third) Claude, Codex, Copilot, or Google Antigravity account in
  Providers; each has its own sign-in, and its models are listed per account ("Claude Opus · Work"). A session uses
  the account of the model you pick for it, so you can start a session on any account or move one to another. An
  Antigravity account has its own Google project and quota bars. What runs outside a session's model picks its
  account in its setting, each on that account's own sign-in: ChatGPT Images and Antigravity's image models per
  account in Menu › Images (`openai-codex~work/gpt-image-2.5`, `google-antigravity~work/…`); transcription and
  reading aloud in Menu › Audio (`openai-codex~work/gpt-4o-transcribe`, `google-antigravity~work`); voice calls and
  Codex dictation in Settings › Voice (ChatGPT account), Antigravity's dictation in Menu › Dictation. The first
  account stays the default everywhere. A team server can share an Antigravity account as a team account too.
- **Plan usage.** Each Claude, Codex, Copilot, and Google Antigravity account's limits as its own app shows them: the
  5-hour and weekly windows (Copilot: the month's premium requests; Antigravity: per group of models), with reset times, as bars in Providers, in the model menu, and as a
  meter in the session's top bar that opens to every window. At 90% of a window the session says so, with **Switch to** your other
  accounts; a request that fails on the limit offers **Continue on** another account. pi-phone never switches by itself.
  The last figures stay across a restart (no sign-in is kept with them), so the meter shows them at once; ones more
  than 7 days old or whose windows all reset since are dropped, and a sign-in or sign-out forgets the account's.
  An xAI sign-in shows its plan's weekly included usage (monthly on older plans) in the session's top bar and in Pi's
  `models` tool; xAI's refusal when that pool is spent counts as the window's limit, with its reset, not as a sign-in error.
- **Wait out provider limits.** A run that hits a 429, an overload, or a Claude or ChatGPT plan window waits inside
  its request until the provider's own reset (its headers, else the account's usage bars, else growing gaps), then goes
  on by itself, a restart included. The live line says whose limit and when it tries again, with **Retry now** and
  **Stop**; the session's row, peek tile, and the subagents board show an amber square. When other accounts of the
  same provider have room, the card's dropdown lists every one, with how much of the window that ran out it has used:
  yours first, then a team server's shared accounts, marked *(team)* as they spend the team's subscription, each the
  emptiest first (the first is picked until you pick another). You choose: **Move** sends the waiting request to the
  account picked (checked again
  at that moment; one that filled up meanwhile is refused, with why, and the card refreshes), and the session uses it
  from then on; a subagent's card moves the subagent and its session. Or **Wait until** the reset. While the card is up, the usage banner over the message box
  steps aside. A reset further away (a weekly window), billing, or an expired sign-in fails at once, with the reset time.
  **Providers › Wait for a limit**: off, 1, 6 (the default), 12, or 24 hours at most, and one phone notification for a
  wait of 10 minutes or more (on unless you turn it off; a browser's push says the time on that browser's clock).
  Titles never wait.
  From pi-pocket 0.21.0 (named windows: #128 by @piromagnus).
- **Spend.** What Pi spent, by person and by session, with limits the owner sets (past one, Pi takes no new
  messages there, and sends its subagents no new work: it says why, and their reports wait until the limit is
  raised). The wiki's search by meaning has a line of its own: its remote embeddings (indexing and queries),
  with requests and tokens, in the total and in nobody's limit.

### Plan mode, schedules and other sessions
- **Plan mode.** The Plan button by the message box: Pi reads and plans before it changes anything (it still records
  decisions and findings in the wiki, and uses its browser in full to look at the live app or a site), and a long plan
  comes as a reviewable HTML page.
- **Interview.** Pi asks several questions at once in a form (choices with its recommendation, text, photos), and waits
  for the answers, or carries on and gets them later. A key question is framed in the accent and tagged Key decision.
  Answers to a form Pi did not wait for join its running turn at its next step, so it does not work on without them;
  Menu › Reports while Pi works sets them to wait until the run ends instead (for Pi: `interview.delivery`, steer or
  queue).
- **Schedules and goals.** Pi messages itself later or on repeat (`schedule`), and a session can keep working toward a
  goal it checks. Archiving a session cancels none of its schedules: a notice says how many repeating ones keep
  running there and opens them (Pi's `session_archive` says so too), and its Schedules mark each "Session archived".
  A schedule due while the phone slept goes out as soon as it wakes.
  A repeat can run only inside a time window (`every 30m between 8:00 and 22:00 on weekdays`), and can compact the
  session before each sending, keeping its last run (a box under the Schedules sheet's add, or the tool's
  `compact_before`). The sheet's pause icon pauses one and resumes it; Pi's tool pauses and resumes too; to resume
  a pause of yours it asks first, on a card only you or the owner can allow (who paused it, and when). A repeat that a
  spend limit holds back skips that time, says so in the chat and counts it in the sheet, and goes out again once the
  limit is raised; a one-time schedule is cancelled.
- **Running now.** The rail's pulse opens everything at work across sessions: each session's model, spend, the call it
  waits on and the message it works on (a tap shows it whole), each task with how long it has been at work, and Stop;
  then every scheduled message on a timeline (the next 24 hours or 8 days, a lane per session, a mark each time one goes
  out), with a countdown, its repeat, who set it, Cancel, and a held one saying why and that it is cancelled (a repeat
  held by a spend limit: skipped) at its time unless that changes first. Times move each second. While it is open the
  server works it out every 2 s and sends only what changed; with it closed, nothing.
- **Left running.** What a session's commands start in the background and leave running (a dev server, a watcher, a
  test run, an ssh tunnel), on the phone and on Linux and Windows machines (macOS machines not yet): each one in Running
  now under its session, with what it runs, since when, the ports it listens on, and (a tap) where its output goes and
  its last lines, keys hidden; Stop sends it SIGTERM, then SIGKILL a few seconds later, after a question for one on a
  machine. A chip in the session's top bar and on its Grid card says how many, with a port, and opens Running now. Pi
  has `background_processes` (found with `tool_search`): the list, and Stop, which asks you on a card for a machine.
  Every command a session runs carries `PI_PHONE_SESSION` and `PI_PHONE_RUN` in its environment, which is how its
  processes are found; on the phone, Android hides which ports a process listens on, so the ports it names (in its
  command or its output) count when they answer. On Windows, which has no SIGTERM, Stop asks with `taskkill` (a window
  closes; a console program such as a dev server does not) and ends what is still there a few seconds later; finding
  them needs Windows PowerShell 64-bit, as Windows has it.
- **Background jobs.** pi-phone's own background work (machine-tool installs and removals, Stop of what was left
  running, site learning runs, video making, CI watches) shows in Running now under Background jobs while it runs: what
  it does, its kind, how long it has run, its status and its last lines, live as they come (a tap shows all it kept, up
  to 200 lines). One a restart cut off stays there for a day, marked "Cut off by a restart" with when and its last
  lines, unless the work carries on in a new job (a CI watch). Pi has `jobs` (found with `tool_search`): the newest
  jobs, or one with its last lines.
- **Other sessions.** Pi can list, read, start, message, wait for, and stop the app's other sessions, as the person it
  works for. When a session's run failed, what Pi reads there says why (the provider's error, such as a spent weekly
  limit). It can also get a stuck session going again, each time after you say yes on a card: fork it before the
  message that stopped it (`session_fork`), start a new context there (`session_new_context`), or compact it
  (`session_compact`). Never its own session, except a fork: Pi can branch off its own work and hand the fork its
  task. Without a message, `session_fork` keeps the whole history to its end, last answer included, and it also makes
  a subagent a session of its own: listed, in the subagent's folder (its worktree too), on its model, thinking level
  and tools, with its skills, reporting to nobody; the subagent stays under its session. A subagent's menu has the same
  as **Make it a session**, on a sheet where you name it. Not while it works: wait, or stop it first. A session Pi starts is linked to the one that started it: it shows under that one in the list (a pill with
  how many folds them away, with a dot when one waits for you or failed), "Started from" and "Linked session" links
  above the transcripts lead from one to the other, and its spend counts toward the starter's limit. What a session
  sends one it started, or a task session whose task it ran, gets its answer back by itself: the answer of the run that
  message joins comes back once as a message ("[reply from #N …]") and wakes the sender if it is idle, so it need not
  wait or poll; a later run's answers do not, nor one for a message taken back (`session_unsend`). To other sessions
  it asks for that with `replies`. A session may send other sessions up to 30 messages an hour by
  default; the session menu's **Other sessions** row sets that session's own limit, 1 to 10,000 or none
  (`sessions.sendLimit`, `sessions.ownSendLimit`). While a linked
  session works (at any depth), the one that started it shows as working too: it waits for the report. A message from
  another session shows as an agent's card, not as yours: that session's name, **Open**, its text as Markdown, and a
  long one folded to **Show all**.
- **Searching old sessions.** Pi can find what was said in any session you may see, archived ones and retired
  subagents too: your messages, its answers, the commands and paths it used, and the start of what tools gave back
  (`session_search`, by words, with filters for a session, a folder, a time, who said it and what kind). It reads any
  part of a long session (`session_entries`: around a hit, its whole turn, a page, or each place an exact text is),
  sketches one in a few lines (`session_sketch`), and gives its facts (`session_facts`: models and cost, counts of
  messages and tool calls, forks and subagents). It uses a word index kept beside the app's database, built a little at a
  time while the phone is idle; until it is done, a search also scans the newest messages it has not reached. A guest
  finds only the sessions shared with them, and secrets stay hidden in what Pi reads.

### The Grid
- **The Grid** (a drop-in that comes with pi-phone: Settings › Extensions, turn on Grid; then its rail button, or
  `?page=grid:main`): the sessions you put on it as cards on an endless plane, with their subagents, after
  [Kurowire](https://github.com/pasevin/kurowire). One grid per board and one for the sessions in no board, chosen at the
  top; a session is on one grid at most. Nothing is on a grid until you put it there: **+** (or the empty grid's
  welcome) lists the sessions you have, its own board's first, with search and **Tick all**; one Undo takes back a
  whole add. A card's ⋯ takes it off the grid (the session stays as it is), after a question, with an Undo.
- **On a phone** (as Kurowire 0.18's): a finger's tap on a card opens it over the whole screen, growing out of the card,
  at any zoom: a bar with Back, its name and how it does, and Open the session; its live conversation with Answer while
  Pi asks and its message box. Swipe left or right for the next or previous card in the grid's order (by rows, each from
  the left; a cell's subagents or sessions in its place; the notes last, their words); the names in the bar go along with
  the finger, and a swipe puts the keyboard away. The phone's back (or Back) leads to the map where it was, the card going
  back into its place (the map comes to it first if a swipe went to a card out of sight). What you typed and did not send
  stays with each card, in the open card and on the map. A mouse in a narrow window keeps the map's way.
- **N for you, at the thumb's foot** (PP-741, as Kurowire 0.18's): on a phone it stands at the foot on the left and counts
  who asks you something, who failed, and the answers you have not seen. A press opens the first of them over the whole
  screen (who asks first, then who failed, then the answers, each in the grid's order); over its message box **Next:
  <name> asks you something / failed / is done ›** goes to the next one you have not been to, until you have been to them
  all. While the card open asks you something, nothing is next: answer it first. Back on the map, the round ends.
- **Sheets from below** (PP-741, as Kurowire 0.18's): on a phone every box of the grid (Add sessions, New session,
  Guardrails and Freeze, a new sector or cell, a message, a question before a stop, a line, the Activity, linked and
  hidden cards) comes up from below as wide as the screen. Its title and handle are at the top, what it holds scrolls,
  and what it is for is at its foot, in reach of the thumb and above the keyboard, rows and buttons a thumb high. The
  phone's back closes it (the one on top only; then the card open, then the grid), and so do a drag down on its handle
  or title, a tap beside it, and Close. In a wider window it is the box it was.
- **Kuro**, Kurowire's face, says how each does: ready, at work (reading along a line), waiting for another agent (its
  subagents or the sessions it started at work), needs you (an approval or Pi's questions: it hops), an answer you have
  not seen (glad), asleep (settled; a subagent done) and failed.
- **Large cards**, as Kurowire's (about 400 by 500 at 100 %): a head with Kuro, the session's title and the mark of
  who makes its model, its part on a board (PP · Lead, PP · Task), its model in short (Opus 4.5), its state in a pill
  (Ready, Working, Waiting, Needs you, New answer, Done, Failed), its subagents' count (a press folds their cell), the
  collapse button and ⋯; below, the session's **live conversation**: what you and Pi wrote with their times, Pi's steps
  between them, what Pi writes now, "Start of conversation" at its start, a copy button on Pi's words, scrolling inside
  the card; and a **message box** (+ for more: a subagent, a line, a fork, the session itself for files and voice; the
  mic when Menu › Dictation shows it; Send), sending as your own words. Only the cards in sight show their conversation,
  the newest 30 items each, 12 cards at most; the rest show their last line. **Zoomed out** (under 60 %, 80 % on a
  phone), every card is the compact card in letters as large as at 100 %: its state, model, time and last line; a tap
  brings it near. **Collapsed** (its own button, the button by the zoom or C for all, kept on each device) a card is the
  compact card at any zoom: the job, not the words, the step a subagent is at, and that step's time in amber once it has
  gone on past a minute. Far out, each card shows Kuro and its title, large. A board's main session is tinted magenta. A green
  chip counts what the session's commands left running, with its first port, and opens Running now. Writing in a card
  on a phone keeps it in view above the keyboard.
- **Cells**: a session's subagents are one card beside it, "N agents · led by …", with what its session was last
  asked, a row for each (Kuro, name, model, what it does or was asked, its state and time; a press opens its menu), and
  New subagent, Message the lead and Fold.
- **Plans** (PP-742, as Kurowire 0.17's): Pi gives its plan once with `plan_steps` (in a session or a subagent), then
  how many steps are done; for now the tool waits for `tool_search`, so Pi gives one when asked to show its plan
  (calling it by itself is PP-752). Under the card's head: the step it is at, a bar in as many parts
  as there are steps, and "3 of 7"; a press shows every step (ticked, the one under way, to come). Only what Pi said:
  once it stops with steps left the plan goes grey with how long ago, and its pill says Answered, not Done; all done it
  turns green and goes a few seconds after. The bar shows on the compact card, far out, in a cell's rows and on the
  open card on a phone; a sector's bar counts its sessions' plans before their tasks' checklists.
- **Files in answers** (PP-742): a path in a card's conversation (`notes.md`, a file link) opens that card's session's
  file in the viewer over the grid, whichever session the app has open; Esc, back or a tap beside it closes it, and the
  grid is as it was, what you typed included.
- **Lines** run at right angles between a subagent and its session, a fork and its origin, a task session and its
  board's main session, a session and the one that started it, and two sessions that messaged each other in the last
  half hour; a line with work on it flows, slowly, and a message passing (`session_send`, `session_start`) travels it as
  a dot of light; a dot marks where each line meets a card. Subagents fold behind their session (the count on its
  head), with marks for those at work, calling or failed. **Dots** on the edges of the selected card (or the one a mouse
  points at): drag from one to another card to draw a line that carries messages; tap one for Connect to….
- **On top**: "N for you" (a press flies to the next card that needs you; `.`), "N running" (Running now), and Find
  (`/`). **The toolbar** below, as Kurowire's: Select (V) and Move around (H: a drag anywhere, on a card too, moves the
  grid), **+ Agent** (a new session in the middle of the view; its ▾: New session…, Add sessions you have…, New
  subagent of and Fork the selected card), a note, a line from the selected card, Tidy (Shift+T, with an Undo), and ⋯
  (collapse or open every card, Show every card, Find, Add). At the lower right: the small map (not on a phone, where
  the cards need the room), the zoom with its percentage, Fit (Shift+1), and collapsed cards.
- **Gestures:** one finger pans, two pinch to zoom, a finger held on a card lifts it (a short vibration) to drag, and it
  aligns with its neighbours as it goes; a tap selects it (and brings it near when it is too small to read), a second
  opens it in the app. A finger up and down in a conversation scrolls it. With a mouse, drag the background to pan and a
  card's head to move it (the conversation selects its words, and the wheel scrolls it);
  the wheel pans, Ctrl with the wheel (or a touchpad's pinch) zooms; the arrows pan, + and - zoom, 0 is 100%, Ctrl+Z undoes.
- **See on the grid** in a session's menu (and on its row in Running now, and on a desktop's session rows) opens the grid
  it is on and flies to its card; one on no grid offers to add it.
- Where cards stand is kept per grid for you on the server (on every device); the view, collapsed cards and folded
  subagents on each device. Guests see only the sessions they may; viewers move the view but not the cards.
- **Light on the phone**: the plane moves by one transform without drawing the cards again, and what moves on its own
  goes on the app's clock: only in view, not on a hidden page, never with reduced motion; a grid at rest moves nothing.
- **Acting on the grid**: hold a finger on the empty grid (or right-click it) for **New session here…** (its first
  message, a title, a folder; its card goes where you held) or **Note here**. On an empty grid, write what you want done
  and press **Start**: a session starts on it with that as its first message. A card's ⋯: Open, Answer Pi's questions,
  Send a message… (your own words), Connect to…, New subagent…, Fork (a subagent: Make a session of it), Stop, Archive,
  Take off the grid. Stop, Archive and Take off ask first, naming what ends (the run at work, subagents at work, messages
  whose answers will not come, lines that stay), with Cancel as the default; Archive and Take off have an Undo.
- **Lines that carry messages**: Connect to…, then tap the other session (a light buzz). From then on what one sends the
  other with `session_send` goes along the line, and with **Answers come back** (on at first) each message waits for a
  run of its own there and its answer is sent back to the sender once, as a message. The line shows its newest message:
  blue on its way, green "Answered: …" once answered, amber when its run stopped or failed (the sender is told). Tap the
  words for the line's history, to turn answers off, to take back a message still out, and to **Cut the line**, with an
  Undo; Pi never draws a line you cut again. A stopped session keeps what waits for it until it runs again, or you press
  Go on. "N stopped, messages wait" on top goes to it.
- **Activity** (on top): **Tasks**, each message that waited for an answer, who sent it to whom and how it ended, with
  Take back; **Everything**, those with the other messages along lines and what was done on the grid. A tap goes to the
  card.
- **Notes**: amber cards, each a page in Documents (a board's grid keeps them in the board's documents, the other grid in
  yours), written in place and saved as you pause. Who is told of a note (its ⋯): the sessions joined to it (Join to a
  session…, a dotted line; tap the line's dot to part them, with an Undo), every session on its grid, or every session on
  your grids; Pi there is told the note's name once, and again when it changes. Delete the note asks first; Take off the
  grid keeps its page.
- A card shows its session's next schedule ("Next in 1h 59m", and how many), and **Answer** when Pi waits on your
  questions: the app's form opens over the grid; answers are saved as you go, and Submit takes them with some left out.
  Pi withdraws questions it no longer needs (`interview_withdraw`), and the form says why.
- Pi has `grid_view` and `grid_place` (found with `tool_search` while the Grid is on): the grids, one grid's cards and
  lines (those you drew named so), and putting cards on a grid or taking them off.
- **Pi arranges the grid** (PP-705, after Kurowire's agent tools), with `grid_view`, `grid_place`, `grid_arrange`,
  `grid_line` and `grid_undo`, also found with `tool_search`:
  - `grid_view` tells Pi each card's place, the lines (with their ids), the lines you cut, what lies over what, and the
    changes Pi made there that can still be taken back.
  - `grid_place` puts or moves cards at x and y, beside another card (right, left, below or above, past what is in the
    way), or where there is room. With `family`, it also puts a session's family by it in the same call (its forks,
    the sessions it started or was started by, its board's task sessions or main session), and its subagents' cell, so
    their lines show. One of them on another grid stays there, and Pi is told so.
  - `grid_arrange` tidies the whole grid (what lines join in columns, the rest in rows) or lines up the cards Pi names
    as a row, a column or a block.
- **Tidy** (PP-737, Kurowire's `tidied`): it goes by the lines that stay (one drawn by hand or by Pi, a fork, a session
  started from another, a board's task, a task run, a session's subagents), not by a message of the last minutes or a
  note's line. A group starts from the main card, then from a board's main session, else from the card with the most
  lines; each column is centred on the tallest, and within a column the cards keep the order they stood in from the top.
  Cards no line joins go in rows below, at least 1600 wide. Each sector is tidied on its own, with only the lines
  within it, inside its frame; the sectors stand side by side as they stood from the left, then the cards in no sector,
  in rows as wide as the grid was, so no frame lies over another and the grid keeps about its shape. A second tidy leaves them where they are.
- **Where a new card goes** (PP-737, Kurowire's `crewSpot`): a card put by another (a session that joins by the card it
  came from, a subagents' cell, "+N linked", Pi's `family`) stands three to its right (level with it, below, above),
  then three to its left, centred on it, then in a column farther out on each side; never right above or below it, so
  its line has no card to go round.
  - `grid_line` draws a line that carries the two sessions' messages (with answers back, or not) or cuts one. A line
    you cut, only you draw again; one Pi cut, it may draw again.
  - Each change moves the cards on your page: they glide to where they go, and new ones come in (not with reduced
    motion). A toast says what Pi did ("Pi (Fix the slow start) tidied up the grid") with Undo, and the Activity lists
    it. Undo puts every card it touched back where it stood, or takes the line back; taking back a line Pi drew cuts it
    for Pi. The newest 20 of Pi's changes are kept; `grid_undo` takes one back too.
- **Sessions join by themselves** (PP-718, as Kurowire's spawned agents): a session made from a card on a grid (its
  fork, a session it starts with `session_start`, a task session it ran with `task_run`, or a task session of the board
  whose main session is there) is put on that grid by that card, clear of the rest, with its line. A task session and
  the session that ran its task (the one its reports go to, from the board's run) have a line of their own, dash and
  dot, and are each other's family. A toast says so ("“Helper” joined the grid, from Lead")
  with Undo, and the Activity lists it; `grid_undo` in the session it came from takes it back too. Turn it off for a
  grid with More › **New sessions join** (on at first; Pi's `grid_hide` with `join`). A subagent stays in
  its session's cell. With the Grid off nothing listens; a session whose card is on no grid costs no reading.
- **+N linked**: a card says how many sessions linked to it are not on this grid (its forks and origin, the sessions it
  started and its starter, the task sessions it ran and the session that ran its task, its board's task sessions or
  main session, those it messaged lately; none archived). Press
  it (or the card's Linked sessions…) for the list, each saying why and where it is now, ticked (Tick all): **Put on
  the grid** puts them by the card, where their lines show, with Undo. Zoomed out, the card shows the number only.
- **Ways to linked cards out of sight** (PP-745, Kurowire 0.18's stubs): under a card, a dashed chip for each card on
  the grid it is linked to (a line you drew, its fork, one it started or ran, its board's, its subagents) that is in
  another sector (or in none while it is in one), hidden, or far off (more than 1600 grid units away, edge to edge):
  the link's mark, its name, where it is. Four are named, **+N** shows the rest over what is below until you press
  elsewhere. A press flies there and picks it; a hidden one shows first, with Undo. Solid in the accent while a message
  goes between the two. Drawn from 40 % up; a pan draws none again.
- **Hide** (a card's ⋯): the card stays on its grid where it stood, but neither it nor its lines (nor its subagents'
  cell) show; yours, per grid, also as a viewer. "N hidden" on top lists them, with Show and Show all, and a dot when
  one needs you (it asks, or failed); hidden cards are not counted in "N for you" or "N running". More › **Show hidden
  cards** shows them faded where they stand (on this device). Taking a card off the grid ends its hiding. Pi's
  `grid_hide` hides and shows cards too, with Undo, and `grid_view` says which are hidden.
- **The main card** (PP-719): one card of a grid stands out, half as large again, in an accent ring with a **Main**
  badge that still reads at 16 %: the one you made main (a card's ⋯ › **Make main**; **Not the main card** lets the
  grid choose again), else the board's main session, else the card most others hang from (forks, sessions it
  started, tasks it ran; two at least). A tidy puts it in the middle, what hangs from it in columns either side. Its
  conversation shows from farther out than the other cards'. Pi's `grid_view` names it.
- **Finished cards step back**: a settled session's card (Kuro asleep) is fainter, without colour, with a smaller
  face, and so are its lines unless work goes along one; at work, needing you, with a new answer or failed, a card
  keeps its strength, and the main card always does. More › **Dim finished cards** turns it off per grid.
- **Far out**, a card says its short ref large (the ticket in its title, PP-712 or RV-1, else its number, #993) with
  the first words of the rest of its title under it, two lines at most; its face and ref still read at 16 %, in an
  outline of its state's colour.
- **Hundreds of cards** (PP-739, ported from Kurowire 0.18's code): what a card holds goes by how large it is on the
  screen, decided as the view rests (or moves slowly) and filled from the middle outwards: near, all of it; far out,
  its face, state and name; furthest out (10 %, the least zoom) and out of sight, nothing but its colour, those
  needing you amber and failed red, at work faintly cyan and a new answer faintly green, so among hundreds you see
  where to go. A pan or a pinch only moves the plane: it looks at the cards in sight, never at all of them. Near, the
  3 cards nearest the middle (on a phone 1) show their conversation, each anew once a second; the others what they
  did last. Looking from afar reads no session: a card's last line is read only near, once, and kept across a
  restart. Measured with 300 cards (`test/grid-300-ui.test.ts`).
- **Colours of a state** (PP-738, ported from Kurowire 0.18's code and its Neon theme): a card's edge, light and the
  sights on two corners say how it does (at work and waiting cyan, needing you amber, failed red, a new answer green,
  at rest quiet); its head has Kuro, its name, a role tag (Main, Lead, Task, Subagent, Agent) and its model or whom it
  waits on ("Waiting on Cy and Dee", "Waiting on 3 agents"), and a pill beside them (Ready, Running with a turning
  ring, Waiting, Needs you, Failed, Done with a dot while the answer is new) whose word steps aside before the name is
  cut. The main card and a board's lead are on magenta paper with magenta sights. A line carrying work (a subagent,
  fork, task or started session at work, a message on its way) lights up, glows and flows toward who does the work,
  with the work's name on it; a message runs along it as a pulse; once answered it calms down and says "Answered: …" on
  green for 2.6 s. Far out a card keeps a ring in its colour and its pill's sign by its face. "N running" and the small
  map use the same colours, and a light theme has its own.
- **Many at once**: More › **Hide finished sessions** hides every finished card but the main one, saying how many,
  with Undo (Pi: `grid_hide` with `finished`). More › **Pick several…** (or a card's ⋯ › Pick several, or Shift
  and a mouse) picks cards with a tap, or a drag from the empty grid boxes them; the bar says how many and offers
  **Hide N**, **Take N off** (with Undo) and the finished ones. A card's "+N" list ticks only the sessions not
  finished at first; Tick all takes the rest.
- **Sectors** (PP-723, Kurowire's): a card's ⋯ › **Make a sector with it…** (or Pick several › ⋯ › Make a sector of
  them…) asks a name, and whether it is **its own git worktree** (`.worktrees/sector-<name>` of the project, on the
  branch `sector/<name>`, as a task run's) or the project's own folder. Its cards stand in a frame with its name and
  branch on top; its sessions work in its folder from their next step, and **New session in it…** (its label's menu)
  starts one there. Into or out of it from a card's ⋯ (out: back to the project's folder). **Close the sector**: its
  worktree's folder goes and its branch stays, with what was committed on it; one with uncommitted changes stays open,
  naming them. Worktrees are the owner's. PP-724: a new worktree gets the project's git-ignored files the box lists
  (**Copy what git ignores**, `.env*` at first, kept per grid) and, with **Copy uncommitted changes too**, what the
  project changed and did not commit. A card dropped into another sector's frame moves into it; one at work is asked
  about first, and goes on in its folder from its next step.
- **The sectors' list** (PP-724, Kurowire 0.18's rail): a column at a desktop's left (folded to icons by its button),
  a row of chips on a phone (a chip opens the sector's sheet). Each sector a card: its icon with one mark (what needs
  you first), its name and a dot for each session, then what goes on: who needs you or failed, a task **Blocked**,
  **Ready to review** (a task in Review, until somebody there works again), who works on what (a ring), whom they wait
  on, a new answer, else **Last:** what was said last; how far, as a bar and a %, from its sessions' open tasks'
  checklists (only what was counted); and its branch: ↑ commits to merge (red when they would conflict), ↓ commits of
  the project's branch it has not, ✎ files not committed; **Merged into main** with a tick once git has its work
  (merged here, by hand, or squashed). Git is read as the grid opens, a moment after one of its sessions stops, and
  every 20 s. Its bar has **Merge…**: what it would bring (commits, lines, files, conflicts and uncommitted files by
  name), **As a single commit**, a message, **Close the sector after** and **Archive its sessions** (those at work are
  stopped first); refused while either side has uncommitted work or it would conflict, naming the files, and the
  button is off until git was read since the sheet opened. Nothing is pushed. Pi: `grid_sector` merge (asks you on a
  card; the grid's Merge guardrail refuses it).
- **Cells of sessions**: Pick several › ⋯ › **Make a cell of them…**: one goal (400 characters at most) and who leads.
  They show as one card, a row each (Kuro, title, model, what it does, its state and time; the lead marked), with
  **Tell everyone** (one message to each, as your own words); their lines go to it. Nobody in a cell starts sessions or
  subagents. A row's ⋯ takes one out; the cell's ⋯ breaks it up.
- **Guardrails** (More › Guardrails…, per grid): whether its sessions start sessions and subagents, the most sessions
  on it, whether they merge (task_merge), the most messages and starts an hour each (all refused past them, with why),
  and whether they push (said in their prompt only: advice, not enforced). A table on the sheet says which is enforced
  and which only said; the sessions on the grid are told theirs, and their sector and cell, as it changes.
- **Freeze and the kill switch**: "N running" (or More › Freeze or stop…) opens them. **Freeze**: no new run starts on
  the grid; what runs goes on to its end, and what the sessions send each other, a task run's report, a line's message
  and their schedules wait, held, until **Unfreeze** (the toast's Undo); you can still write to every session. The
  **kill switch** names, by session, each run it stops, each task run that ends without its answer and who is told,
  each message withdrawn or left without an answer, what waits in a queue, and (a switch) what their commands left
  running; then stops them all and leaves the grid frozen. Pi: `grid_sector`, `grid_cell`, `grid_settings` (its kill
  switch asks you on a card that names the same).

### Projects
- **Projects** (an extension, off until you turn it on in Settings › Extensions): boards of tasks that keep work from
  being forgotten. Pi asks once before it tracks a session's work on a board ("Track this on the board?"), then keeps
  its tasks current with `task_create`, `task_update`, and `task_comment`. Boards (and the app's SSH keys) are kept in
  the data folder's `app.sqlite`, apart from the sessions' database, so a board change never waits on Pi's work there
  (with Pi 1.5 several at once failed with "database is locked"); a tool's database error goes to the server's log. Epics, Stories, Tasks, Bugs, and Sub-tasks;
  Inbox → Planning → Assigned → In Progress → Testing → Review → Done, and Blocked. Only a person approves a task that
  needs it, and Pi never approves its own work. Shared with the people you choose. The Projects page (rail) shows a
  board in ACS's look: drag cards between states on a desktop; on a phone, swipe between states and long-press a card to
  move it. **List** groups tasks by state, assignee, priority, or label (a table on a desktop, rows on a phone);
  **Timeline** shows open tasks with dates as bars from start to due (dashed without a start), by week or month, with
  today marked; **Calendar** shows tasks by due date in a month (the month's days as a list on a phone), with the
  unscheduled beside it, and on a desktop you drag a task to another day. A card opens its task: its state in a pill, a run card that says what to do (review and merge with the
  diff size, open the working session, run it), quiet property rows, the checklist with its progress, relations, the
  sessions that led or worked on it, comments (or all activity, a run in one line), and a comment box at the foot. A
  merge is kept on the run (who, when, the commit), so a merged branch is not offered again.
  The session menu's "Board for this session" turns board mode on or off, and sets who moves tasks to Done there (you on the
  board, Pi once you approve in chat, or Pi once it verified the work itself: live and measured) and its board rules (the project's, Full, or Light; each project has Full or
  Light too; `board_settings` and `project_update` for Pi). Subagents of a session on a board work on that board with
  its settings. `#task:PP-3` links open a task anywhere.
  **An agent team per project:** its main session leads (plans, asks before a task runs, reviews, never writes code);
  a task given to Pi runs in a task session of its own, in a git worktree on `task/PP-12`, at the place (the phone or a
  machine) with room, as many at once as each place allows. Its end is reported to the main session, and to the session
  that ran it when that is another (a project worked from one session hears its tasks finish); you see the
  branch's diff and merge it from the task. Task and main sessions do not notify the phone when they finish; approvals
  and failures do. The team checks on its task sessions each minute: an end it missed (a restart) is still reported,
  a task whose session was deleted fails, and one working over 30 minutes is flagged to the main session.
  **Review in Review** (a switch in the project's settings, off by default; `project_update` reviews for Pi): when a
  task session sets its task to Review, a reviewer session reads the branch against where it started, in plan mode
  (it reads and reports, and changes nothing), with `/review`'s rubric, and comments its verdict and findings on the
  task. P0 or P1 findings go back to the task session to fix, then it reviews again, 2 rounds at most; the main
  session hears once the review is clean, or, with P0 or P1 still left after the second round, that you decide.
  Pi has a tool for every action (`project_create`, `project_update`, `project_share`, `project_team`, `task_create`,
  `task_update`, `task_comment`, `task_run`, `task_diff`, `task_link_session`, …); making a board (from any session),
  deleting, and merging ask you on a card.

  <img src="images/desktop-board.png" width="760" alt="A project board: Inbox, Planning, Assigned, and In progress columns with epics, stories, tasks, and a bug">

## Web, documents and answers

### Pi's browser

#### Reading and acting on pages
Pi opens pages in a browser of its own (a WebView of the app, driven over its DevTools socket) and
  reads them as numbered controls and visible text (icons named by their tooltip, sprite, picture, or where they go;
  things clickable only by their look, like a pop-up's buttons, too, and a list's rows that hold buttons of their own,
  like Confluence's view switcher, by their names); it clicks, types, chooses, hovers, scrolls, presses
  keys, goes back, reads a whole page, or looks at it (`browser_open`, `browser_click`, …). Several browser calls in
  one of Pi's messages run in its order, each with the numbers of the page Pi read before it: when an earlier one
  changed what a number names (typing that shows a link above Approve), the call is refused and nothing is done.
  Controls inside frames (a
  payment form's card fields, an embedded sign-in, a consent banner in a frame, another site's frames too) and inside
  web components' shadow roots, closed ones too (Cloudflare's "Verify you are human" checkbox), are read and used as
  the page's own, each named with its frame, and their text is in the page's; sign-in cards and saved secrets work there, and what you type on a card stays hidden there too.
  `browser_drag` drags a control onto another or by an offset (a slider, a kanban card, a sortable list, a map), with
  the pointer moving in steps and a page's own drag and drop getting its drag events and data; the read marks what can
  be dragged, and `browser_run` drags too. `browser_press` presses chords as well (Ctrl+A, Ctrl+Enter, Shift+Tab,
  Ctrl+K, Meta+K for a macOS page), and never a character into a password field. `browser_focus` puts the focus on a
  control without clicking it, and the read marks the control that has the focus (in a frame too). `browser_click`
  double-clicks, right-clicks (a page's own context menu) and long-presses for as long as asked (a finger's while
  pages are laid out as a phone's, the mouse's at desktop size). `browser_select_text` selects a text on the page (in
  frames too) or in a control, everything in a field, or a field's characters by position, for an editor's formatting
  or a page that acts on a selection; no clipboard, and never in a password field or what you typed on a card.
  Lists a page draws itself
  (a select with its own scroll area) work too: every option is listed, a click scrolls it into view, `browser_select`
  opens the list, waits for options a page renders a moment later (in a portal at the end of the page), and picks by
  name, or says the list did not open, `browser_scroll` scrolls the list, and a letter jumps by type-ahead.

#### Pictures, uploads, downloads and tabs
  `browser_screenshot` can save its picture as a PNG or JPEG in the session's folder (for `doc_image` or a report),
  and picture only the dialog, menu or list a control is in, or the whole page past the view (`full_page`, its first
  4,000 CSS pixels; on a machine's browser or an attached one, as the phone's pictures come from its screen a view at
  a time). It marks pictures up for runbooks: a box, a numbered
  badge, a label and an arrow on a control or a text, the rest dimmed, and secrets hidden (a solid box for keys and
  passwords, a heavy blur for names); `image_markup` does the same on any picture file, and `screenshot` saves its
  pictures with `save`. It uploads files from where
  the session works (`browser_upload`, to a file field or its Upload button), saves a page as a PDF there
  (`browser_save_pdf`). A file a page downloads on a machine's browser (or the server edition's) is saved in the
  session's `downloads/` folder (on its machine, for a session working there; 25 MB at most, a bigger one is cancelled)
  and the answer names it; the phone's browser keeps no downloads (Pi says so: browse on a machine for them), and a
  browser Pi attached to saves them as it does itself. It keeps up to six tabs (`browser_new_tab`, `browser_tabs`; the panel shows them as a strip).

#### Windows and permissions
  A window a page opens (a sign-in popup such as Microsoft's on Teams, a link to a new window) becomes a tab in front
  that still talks to its page, and Pi is told; when it closes itself, the page comes back to the front. **Settings ›
  Pi's browser › Windows pages open** (`browser.popups`): *Allow*, *Ask* (a card first) or *Off* (pages get none).
  A page that asks for your location, the camera, the microphone, notifications or reading the clipboard is denied,
  and Pi is told; Pi can ask you on a card to allow one for that site (`browser_permission`, until the browser closes).
  **Settings › Pi's browser › Permissions** (`browser.permissions`): *Deny* (the default) or *Ask* (a card as a page
  asks). On a machine's browser or an attached one; the phone's browser allows none.
  A machine's Chrome opens a window a click opens, as Chrome does.

#### Scripts that read the page
  **`browser_eval`** runs a JavaScript expression that reads the page and gives its value as JSON (computed colours,
  fonts and spacing for a brand, DOM queries; about 50 KB at most, 10 seconds at most). It runs in an isolated world
  that shares the page's DOM but not its scripts, and only reads: no cookies, storage, network, timers, listeners,
  workers or windows there, nothing it sets or calls changes the page, and the page's own scripts pause while it runs.
  What a page could do can still be detected: `typeof CanvasRenderingContext2D.prototype.drawElementImage`,
  `typeof MediaRecorder` and `MediaRecorder.isTypeSupported("video/webm")` answer, while making a recorder,
  `captureStream()` and a context's drawing are refused. Password fields and what you typed on a card read as empty, and your card values are taken out of its answer.
  **Settings › Pi's browser › Scripts** (`browser.eval`): *On* (the default) or *Off*.

#### The network recorder
  **The network recorder** (`browser_network`, off by default): each tab keeps a log of the requests its page makes,
  so Pi answers which API a page calls from what it called. `list` gives a compact table (seq, method, path, status,
  ms, size, mime; `api` for the page's own XHR and fetch calls), `get` one request (header names, and with `body` its
  response body, 64 KB at most), `clear` empties it; the panel's **Network** view shows the same log, newest first.
  Addresses keep their path; values of tokens, keys, codes and sessions are masked, and header values, cookies and
  request bodies are never kept, nor your secrets or what you typed on a card. 500 requests a tab, gone when it closes.
  It turns on DevTools' Network domain in the tab, which a site's bot check may notice, so it is off until you turn it
  on, and a tab unread for 10 minutes stops recording until the next read. **Settings › Pi's browser › Network**
  (`browser.network`): *Off* (the default) or *On*. On the phone, on machines and in an attached browser.

#### Tabs, sizes and clicks
  **Each session has its own tabs**, and its panel shows only those; sign-ins are shared by every session on the phone
  (or on a machine). pi-phone never sends a browser a DevTools command that deletes its cookies or a site's data
  (clear cookies, clear a site's storage, cache or databases): it is refused, nothing sent. A script run outside
  pi-phone that talks to the browser's DevTools port itself is not stopped by this. A session's tabs close after 30 minutes unused (not while you watch or have taken over), and at once
  when it is archived or deleted; the sign-ins stay. Pages are laid out as a phone's on the phone, and as a desktop's
  (1280 px, a desktop Chrome, no touch) on a machine; switch with **Phone / Desktop** in the panel or `browser_size`. With stealth on, Chrome on a
  machine stays the computer's own Chrome at both sizes (the phone size a narrow window, no touch); a browser of
  yours Pi attached to keeps its own window, and `browser_size` is refused there.
  Each click is checked first: the element as read, still in view, nothing over it; and where the page hears it, so a
  layout that shifts just before (data that comes in steps) never clicks something else: Pi points at the element
  again, or says it kept moving and clicks nothing. `browser_open` always loads the page anew, also when only the
  address's #part differs (a single-page app's route), so it never shows the app's old state.

#### Watching and taking over
You watch it live in the Browser panel (beside the conversation on wide screens, where
  it opens by itself when Pi starts browsing; on a phone, a small live preview above the message box opens it), and can
  **Take over** and **Hand back**: taken over, tap the page and type on your keyboard, and your keys go straight to it;
  swipe (or use the wheel) to scroll what is under your finger, an open list's own scroll area included.
  Nothing you type stays in the panel, and over a password field the keyboard is in password mode, so it does not
  learn what you type. It never opens this phone or its local network,
  keeps its cookies and sign-ins in a WebView profile of its own (apart from the app's), and only works for what the owner asks.

#### Browser runs
  **`browser_run`** carries out a whole goal on its own, a step at a time: each step is decided by the run model you
  pick in Settings › Pi's browser (the session's own model, or Jev, TypeSafe's decision model through OpenRouter:
  about a second and $0.00003 a step), for every session or one; Pi may pick either for one run (`model`: `jev` or
  `session`), and the run's answer says which decided and who chose it. On a real site that choice is yours: a card
  names the site, the setting's model and Pi's, and **Approve once** runs with Pi's, **Deny** with the setting's (no
  answer in 5 minutes is Deny). Test sites need no card: localhost, private addresses, hosts under `.test`, `.local`,
  `.localhost`, `.example`, `.invalid` or `.internal`, `file:` pages, and the hosts you list in Settings › Pi's browser ›
  Test sites (`*.ts.net`, `staging.example.com`; Pi changes it with `setting_change browser.testSites`, after your
  card). `computer_run` with Pi's model always asks: an app's window has no address to judge. Each step sends the run model the goal, the values Pi
  gave (a secret by its name only), the page's address, title and visible text, and its controls with their values:
  with Jev, to OpenRouter with your OpenRouter key; with the session's model, to its provider. A run clicks and types
  without asking, on pages you may be signed in to. After each click it waits for the page to settle (up to 3 s, or
  until a list it opened shows its options), so what comes late is not judged a failed click, and it never clicks an
  open drop-down again while its options are still coming. It types only values Pi supplies, stops with
  a reason Pi can act on (a value it needs, blocked, stuck, not visibly done), and Jev's cost counts in Spend. A live card in the
  conversation shows its goal, each step as it happens, the time and cost, and Watch.

#### Ask before paying, sending, booking or deleting
  **Ask before paying, sending, booking or deleting:** before Pi's click (`browser_click`), Enter or Space
  (`browser_press`, `browser_type` with submit) or run step on a control that may pay, send, book or delete (its
  name, or its form's button, says pay, buy, checkout, place order, send, book, delete, transfer and the like, in
  English, Vietnamese or Chinese, or its form goes to a pay, checkout, order or transfer address), you answer a card:
  **Approve once** lets that one action go ahead, **Deny** stops it (a run stops, blocked). Only you approve; no
  answer in 5 minutes is Deny. It is always on (Menu › Hooks lists it), in computer control too.

#### Sign-ins and passwords
  **Passwords from Secrets:** a sign-in you saved in Secrets (and allowed in that folder), Pi types by name
  (`browser_type` with `secret`, or `browser_run` values `{ secret }`): the value goes into the page, never to Pi or the run
  model, and an "ask first" secret still asks you on a card. **Otherwise signing in stays yours:** Pi never types a password
  or a code as text. `browser_sign_in` puts a card in the
  conversation where you type the username and password (or use one kept in Secrets with Remember), and they go
  straight into the page (the card names the fields in its own words, never the page's); `browser_ask_code` does the same for a one-time code.
  What you type there never reaches Pi: its reads of the page show it as `[typed by the person]`, its pictures have
  those fields (and anywhere the value shows) blacked out, and a value too short to hide (one or two characters) gives
  Pi no page at all until it is submitted. `browser_ask_user` hands you the page
  for a CAPTCHA or an approval on your phone, and Pi goes on when you say Done. Passkeys are not possible there
  (Android allows them only in allowlisted browsers): Pi takes the site's other way, or asks you.

### Site tools
- **A site you use often becomes tools Pi calls again (off by default).** With `sites.enabled` on, Pi learns a
  task on a site once and then replays it without a model and without reading the page. A general feature: no site
  comes with the app, and Pi learns only the sites you add.
- **A pack per site, your own data.** Pi adds a site as a pack with `site_pack_save` after you approve a card with its
  origins, home page, sign-in and how it answers; no site is added by itself. Each change to a pack is a new version
  on your card, with undo and restore (`site_pack_save undo`, `restore`). `site_list whole=true` gives a pack and its
  tools back whole, to keep in a file; `site_pack_save` with `tools` brings them in again on one card, each tool off.
- **Signers are scripts of the pack.** When a site signs its requests, the pack carries a signer: a small script,
  shown whole on the card, that writes the signature's names at each call. It runs only in the site's own page, within
  its time limit (3 s by default, 15 s at most), never in the app, and may set only the names it declares or the ones
  the request has. When a request Pi learns from looks signed (a hash and a time in its query) and the pack has no
  signer for it, Pi finds where the page's own code computes it (`site_learn op=code`) and writes the pack a signer,
  on your card.
- **A Chrome and profile per site.** Each site runs in a Chrome with a profile of its own, apart from Pi's browser, set
  by its own settings: `sites.<id>.machine` (none by default, and its tools cannot run until one is set),
  `sites.<id>.proxy` (socks5, socks4, http or https; none by default), `sites.<id>.mode` (headless, the default, or a
  window on the machine's desktop) and `sites.<id>.stealth` (on by default). The site's sign-in page opens in the
  Browser panel for you, or its QR code shows on a card for the site's app to scan, when the site has one
  (`site_sign_in`).
- **Learnt once.** Pi does the task in that Chrome with the network recorder on (`site_learn`), then writes a tool
  from the site's own request (API mode, the first choice) or from its steps on the page (UI mode) (`site_tool_save`).
  The card shows the whole tool and what it asks the site, and can try it once. A new tool is installed off; each change
  is a new version, with undo and restore (`site_tool_set`).
- **Replayed without a model.** A tool turned on is `site_<site>_<name>`. Calls to one site go one at a time, at least
  `sites.<id>.minSeconds` apart (3 by default) and at most `sites.<id>.perHour` an hour (120 by default). A tool marked
  as one that sends, pays, books or deletes asks you on a card at each call. The site's own refusals come back word for
  word, and a signer that fails says how to fix it in the pack. When a step no longer matches the site, the
  call says which, and Pi repairs it as a new version on your card. A site's terms may forbid automated use: turning it
  on is your choice.

### Web access, X search and documents
- **Web access.** `web_search` through the provider you pick (37 of them), and `fetch_content` for pages, PDFs and
  Office files, GitHub repositories, issues, and pull requests. DeepSeek's Search API uses the DeepSeek API key you
  give in Settings › Providers › DeepSeek (a key from [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys),
  about $0.75 per 1,000 searches); DuckDuckGo and SearXNG need no key; the others take theirs in Web access or Secrets.
- **X search.** Signed in to xAI in Settings › Providers, Pi has `x_search` in every session, on any model: posts,
  people and threads on X through xAI's X Search, with Grok's answer and the x.com posts it cites. It keeps to handles
  or leaves them out, takes a date range, and can look at the posts' images and videos. Not signed in, Pi does not
  have it. xAI's web search (Web access) runs on the newest Grok your sign-in lists.
- **Documents.** `file_to_markdown` reads PDF, Word, PowerPoint, Excel, EPUB, notebooks, and more
  ([markit](https://github.com/picassio/markit)).
- **Office files.** [OfficeCLI](https://github.com/iOfficeAI/OfficeCLI) is built in: Pi creates and edits `.docx`,
  `.xlsx`, and `.pptx` from bash, with skills for decks, dashboards, financial models, papers, and forms, and the Files
  viewer previews them.

### Replies, artifacts and design
- **Rich replies.** Math (KaTeX), Mermaid diagrams and charts, HTML artifacts in a sandbox (with
  [effective-html](https://github.com/plannotator/effective-html)'s design skills), and **interactive answers**: a
  trip with a map, a calculator, a checklist, drawn as a working UI that keeps its state. **Inline artifacts**: a small
  HTML page (a chart, a comparison, a mockup) shows right in the chat above Pi's reply, in the app's theme (every
  theme, light and dark, live), as tall as its page, with zoom, full screen and Open in the viewer; its links open in
  the browser, local pictures are embedded when Pi publishes it, and Pi gets its height and errors back. The bin in the artifact
  viewer, or on an artifact's newest card in Artifacts, deletes it with all its versions and its page on anyone's rail
  (after a confirm; viewers cannot); a new artifact with that id starts after its last version. Pi deletes one with
  `app_action artifacts.delete`, on a card.
- **Design systems.** 152 looks from [OpenDesign](https://github.com/nexu-io/open-design) (brands' public styles such
  as Stripe or Linear, and styles such as editorial or brutalist), each a DESIGN.md and its CSS tokens: name one, or
  pick a default in **Menu › Design system**, and Pi uses its colours, fonts, and spacing in pages, artifacts, and
  Office decks and documents. **Your own from a website:** give Pi a site's address ("make a design system from
  coral.example") and it opens the site in Pi's browser, measures its colours, fonts, type scale, spacing, radii and
  shadows with `browser_eval`, writes the system into your own (listed first), shows a sample page, and says which
  values it chose rather than measured.
- **Design directions.** For a new landing page, site, app or deck, or whenever you ask for options, Pi can build
  three real drafts from three different sources (the best designer for the brief, a real work in the same medium it
  looked at, a randomly picked style), each borrowing one mechanism and none of the looks, and lets you pick on a card;
  it derives colours and type from the subject, gets real or generated images instead of emoji or grey blocks, and keeps
  a look ledger in the wiki so the next design doesn't repeat the last. The random pick comes from a catalogue of 92
  styles in six media (web, slides, infographics, app, East Asian, carousel), each with what it is known for, its one
  mechanism, and what plain HTML can and cannot carry, with an overview sheet per medium that Pi looks at. Ideas from
  [huashu-design](https://github.com/alchaincyf/huashu-design).
- **Deck templates and motion.** Five HTML slide deck templates and GSAP's animation skills from
  [OpenDesign](https://github.com/nexu-io/open-design), each under its own MIT licence: Pi starts a deck from one and
  publishes it as an artifact.
- **Business motion films.** [Motion Video Kit](https://github.com/echris6/motion-video-kit)'s skill for short
  launch-style commercials in code-built motion (HTML, GSAP, Three.js), judged by fresh critic subagents; Pi renders
  them on one of your machines with the HyperFrames machine tool (with ffmpeg, numpy and scipy there). Before each
  render Pi runs `hyperframes check` and draws the same moments twice in two shuffled orders, so a frame that depends
  on what was drawn before it is caught before anyone watches the film.
- **Unslop.** [heydamir's unslop](https://github.com/heydamir/unslop) skill (by Damir Sokolovsky, CC BY 4.0): ask Pi
  to unslop, polish or clean up a screen and it audits it against a list of AI-UI tells (glows, gradient text, emoji
  labels, uneven spacing, shouting copy), proposes a direction on a card and waits for your answer, then fixes spacing,
  colour, icons, copy, type, layout, details, visuals and motion, and checks the result with `screenshot`. Its floor
  includes selection, scrollbars and focus rings in the page's own colours, real shadows and more space above
  headings than below. Pi also goes
  through its sign list before calling an HTML page or artifact done.
- **Design & video.** The four above are one extension, on by default: turn it off in **Extensions** (or ask Pi), and
  sessions carry none of its skills and Menu › Design system goes away until it is on again.
- **Formal checks.** pstack's [statechart](https://github.com/cursor/plugins/tree/main/pstack/skills/statechart)
  skill: Pi writes a TLA+ model of something that moves between states (a checkout, a protocol, a service), TLC
  checks every rule in it, and the reply shows it as a Mermaid statechart in your words, with the shortest path to each
  broken rule highlighted (exit 1 is a broken rule, reported with its numbered path); a model that does not parse is
  reported at its line and column. It runs where Java is: a machine
  with the **TLC** machine tool, or the server edition. On the phone Pi only sketches an unchecked chart, says so, and
  offers to check it on a machine. Four worked examples (statechart-art's boba shop) come with it. Its own extension,
  on by default: turn it off in **Extensions** (or ask Pi), and no session lists the skill.
- **pstack commands.** Thirteen of pstack's skills, as slash commands that run only when you type them, so they add
  nothing to Pi's prompt:
  - `/skill:interrogate`: adversaries on the models you tick on a card try to break a change, each in its own git
    worktree. Only findings whose command fails again when Pi reruns it are kept.
  - `/skill:blast-radius`: what a change could break elsewhere.
  - `/skill:ketchup`: a catch-up since your last message, with the calls waiting on you on a card.
  - `/skill:ketchup-video`: the same catch-up as a short narrated video of slides with subtitles. It is rendered with
    HyperFrames on one of your machines, and voiced with `audio_speak`. It says what that costs and how long it takes,
    and makes nothing until you pick Render on its card. The video plays in the chat.
  - `/skill:reflect`: lessons from the chat, as edits to your library skills (on your card) or wiki pages.
  - `/skill:correct`: make a repeated mistake impossible in a repo.
  - `/skill:why` and `/skill:how`: why something is so (from commits, the wiki and the board) and how it works.
  - `/skill:teach`, `/skill:bro`, `/skill:in-your-own-words`, `/skill:unslop-writing`, and
    `/skill:create-formal-verification-skill`.

  Its own extension, **on by default**: turn it off in **Extensions** (or ask Pi), and no session lists them.
- **Videos in replies.** A video file of the session that Pi embeds in a reply the way it embeds a picture
  (`![what it shows](videos/clip.mp4)`: mp4, webm or mov) plays in the chat, with its description under it.

### Screenshots and UI checks
- **Pi sees its work.** `screenshot` renders an artifact, an HTML or Office file, or a web page in the phone's own
  WebView, at a phone's, a desktop's and a large screen's width (390, 1280 and 1920 px), even with the screen off,
  so Pi checks a page before calling it done. An HTML file loads its stylesheets, scripts and pictures from its own folder, so a page linking the app's CSS shows styled.
  Its `localStorage` and `sessionStorage` work, in memory and empty at each shot, so a single-file app that reads them
  draws instead of showing a blank page, and the errors a page throws are listed under its pictures. The whole page of
  an app that scrolls in its main area, not the body, is pictured whole (up to 4000 px), or the check says how much the
  picture leaves out. A first screen sized by the screen's height (100vh, 100svh) keeps that height in the whole page's
  picture, so what follows it is pictured too. With a modal dialog open, the screen is pictured instead of the whole page, the dialog where the
  person sees it, and the answer says so. In a session on a machine, `screenshot` and `redline` take that machine's files, and a `localhost`
  or `127.0.0.1` address there is the machine's: the app opens that port to the phone for the shot and closes it after.
- **Screenshots behind a sign-in.** A site the session signed in to in Pi's browser (on the phone, a machine, or the
  server) is shot and redlined signed in: the page renders with that browser's sign-in, out of sight (a tab of its own
  on a machine, closed after; the phone's off-screen renderer with Pi's browser's cookies), at every width with the
  layout check, and the session's own tabs stay as they are; it still does after those tabs closed unused (30 minutes
  idle) and after the server restarted (an app update), as the sign-in stays. A page shot without a sign-in that shows a password field says so, and how to see it
  signed in.
- **Measured screenshots.** Every `screenshot` width comes with a layout check the page runs before it is drawn: what spills
  out of its box or its parent (an empty `::after` that only widens a touch area spills nothing), and whether the page is
  wider than the screen, with sizes. It also finds what makes a
  page look unfinished: text cut by its box (an ellipsis, a clipped line), an element covering another's text or
  control, tap targets under 40 px on a phone (a hit area laid past a small control counts, and a stretched link takes its whole card, whose words under it are
  not covered; a phone page wider than the
  screen still counts as a phone's; a link or chip in a sentence is WCAG 2.5.8's inline exception, and a chip there under 24 px
  tall with no hit area is a finding of its own), padding, gaps, corners and control heights off the 4 px grid or not
  whole pixels (under Android's font scale, control heights as at 100 %, a button laid over a title with that title's
  lines; a control as tall as its one picture at the picture's own shape is the picture's height and passes; what a zoomed
  canvas such as React Flow's draws is measured at its own scale, and is no card inside the card that frames it), text under WCAG AA contrast (over a gradient too, measured where the words sit) or under 12 px, emoji and symbols used as icons, gradient text, uppercase
  labels, tight tracking and long lines, and nine tells adapted from Impeccable's detector (broken images, skipped
  heading levels, cards inside cards, side-tab stripes, glows, pulsing dots, narrow justified text, tight leading and
  the same words repeated in one card; a spinner is no pulsing dot), and the rules auton-ui proved: corners of a
  surface nested in another that are not concentric or that poke out of a rounded parent that does not clip them (a
  progress fill in a rounded bar), numbers in cells, timers and live regions without tabular figures,
  gradient surfaces (`data-allow-gradient` marks one the design asks for), side stripes drawn as an inset shadow or a
  `::before`/`::after` bar, and static CSS tells (`transition: all`, line height 1 on wrapping text, a field under 16 px
  on a phone, a scrolling dialog without `overscroll-behavior: contain`, a viewport that blocks zoom, `tnum` instead of
  `tabular-nums`), grouped with their numbers, and says when a page uses too many font sizes,
  text colours or icon sizes. From [huashu-design](https://github.com/alchaincyf/huashu-design)'s design lint it also
  finds template decoration (labels of parts joined by " · ", trailing arrows on links and buttons, one accent word in a
  headline, 01/02/03 numbering, small monospace labels), a UI face such as Inter as display type, pictures by a
  relative address in a single-file page, and what a file page logs as errors; a designed page gets a Look line (its
  ground, faces and look families: warm paper with a serif, dark with one accent, hairline newspaper, a card kit), and
  a draft whose first screen has the same skeleton as another shot in the session is named as its reskin. Words left at opacity 0 in view (an entrance an observer or a script never started) are a
  finding, and a render finishes the animations still running after its wait before the picture, so a page drawn with
  no animation clock is pictured where they end, and the report says how many. Content hidden for screen readers (a chart's data table in a 1 px box) is left out. With a
  modal dialog open (a `<dialog>` shown modal, one marked `aria-modal`, or one whose page around it is hidden, inert,
  out of a pointer's reach or under an overlay, as Radix, Headless UI and React Aria do), only the dialog is measured,
  and the report says so. Pi's browser gives the same check with `browser_screenshot`, and alone with
  `browser_layout_check`. Pi goes by the numbers.
- **Steps before the shot.** `screenshot` and `redline` take `steps` that run in the page before each width's picture
  and layout check (tap an element, type into a field, press a key, wait for a time or an element), so a menu, a picker
  or a dialog that shows only after a tap is pictured and measured open. A tap or typing waits up to 5 s for its element,
  for a page that draws once its data came; a step that cannot be done fails the call, naming the step and why (nothing
  matches, not visible), and says when the page was rendered without your sign-in. A step can type a saved secret into a password field by its
  name, never shown, and a step that sends a form goes on on the page it loads, so a sign-in form can be filled in the
  shot itself.
- **Pixel compare.** For pixel-perfect work, `image_compare` compares a new screenshot with a reference picture (a
  mockup, or a screenshot Pi kept once it was right): the share of changed pixels, the changed areas with their
  positions and sizes, and a diff picture saved beside it with the changes in red and the areas framed and numbered.
  Anti-aliased edges are left out unless asked; pictures of different sizes are compared only when asked, scaled to the
  reference's size.
- **Redlines.** `redline` measures a page from its DOM (an artifact, an HTML file, a web page or the live app, rendered
  as `screenshot` renders it) and draws the numbers on its picture, as a designer's redlines: padding as green strips
  and gaps between blocks as magenta ones with their pixels, corner radii as blue tags, control sizes (tap targets
  under 40 px on a phone in red), type (size, line height, weight, colour) in purple, and a legend of the values used
  under the picture. It measures the main blocks (with a modal sheet or dialog open, found as the layout check finds it, Radix's
  too, only that top layer), or the elements a
  selector finds; given a spec (a design system's
  tokens.css, or a plain list such as "padding 16, radius 24/12/20, font 22/13/12") it marks what is off it in red with
  the spec's value ("gap 23, spec 24") and lists it. `browser_redline` does the same on the page in front of Pi's
  browser (a phone page wider than its screen still counts as a phone's). A picture file has no DOM: compare it with `image_compare`.
- **UI checked before it is done.** The built-in `ui-verify` skill has Pi verify every artifact, HTML page and app
  screen with numbers before calling it done: the layout check at 390, 1280 and 1920 px, redlines against the design
  system's tokens, the mockup or the 4 px rules, `image_compare` against a reference, fixing until there is no cut
  text, overlap, low contrast, text under 12 px, emoji icon, small tap target, broken image, skipped heading or card
  inside a card left, and a report with the counts
  before and after and the redline or diff picture. The HTML, design-system and unslop skills end with it. A designed
  page then gets a look pass by eye (eight questions, the worst three fixed each round, the first and last rounds shown
  side by side), and asked whether a design is good, Pi scores it concept first. Brand work starts from the brand's
  logo, product pictures or interface before its colours, and app prototypes from eight paradigms of the App Store
  Awards finalists, shown on a composed board. Ideas from [huashu-design](https://github.com/alchaincyf/huashu-design).
- **Hooks.** **Menu › Hooks** lists the checks pi-phone runs around Pi's work by itself, so they happen even when Pi
  forgets them, each with a switch (Pi turns one on or off with `setting_change hooks.<id>`, after your card, and opens the page for you with
  `show_screen hooks`). **Check
  artifacts on publish**: when Pi publishes an HTML, SVG or interactive artifact, the app renders it at 390, 1280 and
  1920 px and the artifact tool's own result carries the layout check's findings (cut text, overlaps, small tap
  targets, low contrast), so Pi sees them in the same call; a width the phone could not render says why, and the
  artifact is published all the same. **Remind to check UI before finishing**: when Pi ends a turn having changed UI
  files (HTML, CSS, SVG, components, a `web/` folder's scripts) after its last screenshot or redline, the app sends it
  one follow-up naming them and asking it to check them at 390, 1280 and 1920 px, or say why not; once a turn, in
  subagents too, and the session shows it as sent by the hook. Throwaway files do not count: those under a temp folder
  (`/tmp`, `~/tmp`, and on the phone `$TMPDIR`; on a machine, its own) or a `fixtures`, `__fixtures__` or
  `test-fixtures` folder. **Remind to compact while waiting**: when a turn ends while the session waits on work and its
  context is past the share set in Compact context, Pi gets one follow-up a wait with what it waits on, the context's
  size, and a cold wake-up's cost against compacting now (`compact_self`); never right after a compaction. Beside them,
  the automatic behaviours that keep settings of their own (capturing idle sessions into the wiki, compacting a full
  context, compacting before the prompt cache expires) show their value now.

### Images, video and audio
- **Images.** `image_generate` makes and edits images (up to five to edit at once; 1 to 4 at a time; 1:1, 16:9, 9:16,
  4:3 or 3:4) with the model you pick in **Menu › Images** (`image.model`): *ChatGPT Images* on your ChatGPT sign-in
  (`openai-codex/gpt-image-2.5`, where ChatGPT picks the model and the quality itself; on the plan, counted in Spend as
  images), an OpenRouter image model such as Nano Banana (`google/gemini-*-image`; its
  price per million image tokens shown, its cost in the session's spend), Google Antigravity's image model when you are
  signed in to it (Nano Banana 3 or Gemini 3.1 Flash Image, as its plan lists them, asked as agy asks; on its plan;
  edits take three images at most), or a model
  of your own provider marked **Makes images** in Providers. *Automatic* is ChatGPT's when you are signed in, else
  OpenRouter's first, else Antigravity's first (Nano Banana 3). Pi may name
  another model for one image. The pictures are saved where the session works (on a machine too) in `images/`, named
  from the prompt, the first also as `images/latest.png`, and show in the chat; Pi gets their paths and the cost, not the
  pictures, so they cost no context. A picture of a real person (a photo of someone, a named person's likeness) asks
  you on a card first. When the session's own model can write images, Pi is told that the chat shows only a model's
  text, so it still makes them with `image_generate` (naming its own model if you like).
- **Images, videos and speech on your xAI sign-in.** Signed in to xAI in Settings › Providers, `image_generate` can
  use `xai/grok-imagine-image-2.0` (edits up to five images), `video_generate` `xai/grok-imagine-video-1.5` (1 to 15
  s, 480p to 1080p, with sound, from a prompt or the frames it starts and ends on) and `audio_speak` the model `xai`
  (xAI's voices: eve, ara, leo, rex, sal and more, in Settings › Voice's language). They draw on your plan's weekly
  usage, not API credit (tried 2026-12-20: about $0.04 an image and $0.40 for a 5 s video at xAI's price). Each
  answer says xAI's price in dollars and the weekly usage before and after; xAI's refusal comes back word for word.
  *Automatic* never picks them: name them for one call, or pick them in Menu › Images, Videos or Audio.
- **Images, videos and speech on your Muse account, at your own risk (off by default).** With `muse.enabled` on,
  `image_generate` gets `muse/muse-image`, `video_generate` `muse/muse-video` (4 to 30 s, 720p with sound, from a
  prompt or a first frame) and `audio_speak` the model `muse` (the voice as `style` describes it). Each asks your own
  Muse account (muse.ai, Meta) in a new chat, in a headless Chrome of its own on one of your machines (`muse.machine`),
  one request at a time, and saves the file Muse makes (tried 2026-12-20: a 2048×1152 image in 27 s, a 5 s 1280×720
  video in 59 s, a line of speech in 24 s). Muse refuses video from some countries: `muse.proxy` sends its Chrome
  through a relay elsewhere, and `muse.relay` starts that Google Cloud VM by gcloud on `muse.relayMachine` before a
  request and stops it after `muse.relayIdleMinutes` (15) unused. `app_action muse.signIn` signs in with
  `muse.email` and the code from your OTP inbox (`muse.otpSecret`), or opens the sign-in in a Browser panel for you.
  Muse's words when it makes nothing (a refusal, its 24-hour video limit) come back word for word. *Automatic* never
  picks Muse. Muse's terms do not allow automated use and Meta may lock the account: on is your choice.
- **Media.** Pi's `media` tool works on images and video with ffmpeg where the session runs. On the phone it uses the
  slim build the app carries; in the server edition, the image's; on a machine, its ffmpeg tool (Menu › Machines ›
  Install tools) or its own. It can say what a file is (size, length, width and height, codecs); fit, crop, turn, flip,
  convert (JPEG, PNG, WebP) and compress an image; take a video's frames (at given seconds, every few seconds, or spread
  over it) or one contact sheet; and cut an mp4 clip, trimmed, shrunk to 720p and muted if you like. What it makes goes
  in `media/` where the session works. `ffmpeg` and `ffprobe` are on the PATH of the phone's sessions too.
- **Making videos.** `video_generate` makes a video through OpenRouter on your key, from a prompt or from images it
  starts and ends on, with the length, shape, resolution and sound the model takes (checked before anything is paid). It
  takes a minute or two; the video is saved in `videos/` where the session works and plays in the chat, with its length
  and cost. Menu › Videos picks the model (`video.model`), each with its price a second; signed in to xAI, its
  `xai/grok-imagine-video-1.5` is there too.
- **Transcribing audio.** `audio_transcribe` turns speech in an audio or video file where the session works (a
  meeting recording, a voice note, a video) into text, SRT or VTT subtitles, or JSON with each utterance's times, on
  your ChatGPT (Codex) sign-in with no API key (gpt-4o-transcribe by default). Long files go in ten-minute parts; the
  transcript is saved in `transcripts/`. Settings › Voice's language and words to listen for help it. Signed in to
  Google Antigravity, Menu › Audio offers its transcription too (*Google Antigravity*: agy's dictation model, each
  stretch of speech sent as agy sends dictation); it hears the language itself and takes no language or words.
- **Reading aloud.** `audio_speak` reads a text into an audio file (m4a or wav) in any language, Vietnamese included,
  on the same sign-in: voice-overs, read-aloud reports, audio summaries, with a voice (marin, cedar and eight more) and
  a style (calm, cheerful, slow...). Long text is read in parts, and each part is checked against what the voice says
  it said; one read wrong is read again. Saved in `audio/`, it plays in the chat with its waveform; a transcript shows
  its first lines with their times, Copy and Open file. Menu › Audio picks the transcription model, the reading model
  and the default voice (each a dropdown; the voice with a sample in your language).
- **Watching videos.** `video_ask` asks a model that watches video about a video file where the session works, or a
  YouTube address, through OpenRouter on your key (Gemini 3.5 Flash-Lite by default, about a cent a minute): what
  happens, with times, what is said. A large or tall video is shrunk to a 720p mp4 first. Menu › Videos picks the model
  (`video.askModel`); the cost is in Spend.

## Secrets, extensions, the wiki and documents
- **Secrets.** API keys and tokens in Settings › Secrets, used by name (`$NPM_TOKEN`) and never shown: output that
  contains one shows `[secret NAME]`. A provider's key no one saved shows `[hidden <kind>]` by its shape (`ghp_…`,
  `sk-ant-…`, a JWT, a private key). One you paste into a message goes to Pi hidden at once, and a card under your
  message offers to keep it: **Save** stores it in Secrets under the name on the card (`GITHUB_TOKEN`, or the next free
  one) and tells Pi that name, never the value; **Dismiss**, or a restart of the app, loses it. The owner's messages
  only, as secrets are the owner's. Pi asks for a missing one through a hidden field. To keep a value a command
  makes (`gh auth token`), Pi shows you the whole command on a card first (**Run and save**); it runs where the
  session's bash runs (the phone, or its machine) with the secrets it names, and a failed command shows only its
  error output, with secrets and token-like words hidden. Pi's browser gives Pi a page's text fenced as the page's, not instructions, and a sign-in you
  type hides your username in what Pi reads afterwards, as it does the password.
  **Settings › Secrets › Hide secret values in output** (on by default, `secrets.redact`) can be turned off, and a
  session's menu (**Hide secrets in output**) chooses for that session and its subagents (`sessions.redactSecrets`).
  Off hides no saved value; keys found by their shape stay hidden, and every other guard stays. A value under 12
  characters, an address (URL, host, email) or plain words is kept and used but not hidden, as it would replace
  ordinary text; Settings › Secrets says so for each one.
- **Drop-in extensions.** Your own extension modules, added with **Add drop-in…** in Settings › Extensions (a `.ts`
  file, or a `.zip` holding one) or by Pi with `extension_install` once you approve its card (files and first lines
  shown), each off until you turn it on. They can use pi-pocket 0.22's `host.ask` (a card whose values reach only the extension; what you typed and did not send comes back after a switch, a reload or a restart, a password never), `host.hide`
  and `host.commandEnv`, pi-pocket 0.27's `host.roleOf` (a person's role by id), and pi-pocket 0.28's `host.sessions.start` (a new ordinary session for the person Pi works
  for, with their checks, once for a key), not `host.browser` yet; one whose tool has a built-in tool's name is refused, with why. Tool
  schemas are built with `@earendil-works/pi-schema` (`obj`, `str`, `opt`, …); one built with TypeBox's `Type` (from
  `@earendil-works/pi-ai` before Pi 1.5, or `typebox`) is refused, saying so.
  **Remove** takes one away (Settings › Extensions, after a confirm in its row, or ask Pi: `app_action
  extensions.remove` on your card): it is switched off and its files go (`<name>.ts`, `<name>.js`, `<name>/`); its
  data in `extension-data/<name>/` stays unless you ask for that to go too.
  Besides rail buttons, menu rows, launcher actions, pages and sheets, a drop-in can show a one-line strip right above
  the message box (in every session or the ones it picks; two drop-ins' at most, the newest), a small floating panel you
  drag anywhere and close with × (kept where you put it; on a phone, clear of the message box and the keyboard), a tab
  in the side panel beside Pi's browser and computer (full screen on a phone), a row in a session's menu, and its own
  colours over the app's while it is on (the newest drop-in's win where two set one). Safe mode (`?noext=1`) and
  turning it off take all of them away.
  Drop-ins can also list the sessions and subagents you may see with their state and what joins them, hear them
  change, keep their own data for each person (`host.sessions.list`, `.on`, `.relations`, `.lastLines`,
  `host.data`), draw a page edge to edge, put a button on each session in Running now, and move things on the app's
  own clock (never a looping animation; still with reduced motion). A drop-in's work for a person can run only while
  one of their tabs shows its page (`web.follow`), stopping as the last closes it or its link drops; the page reads
  again when its link comes back (`pocket.onConnect`). An event can go only to the tabs that show one of its pages or
  sheets (`web.send(…, { shown: true })`), as the Projects board's changes do, a burst of them told once.
- **Drop-ins that come with pi-phone.** Listed in Settings › Extensions as "comes with pi-phone": written as drop-ins,
  off until you turn them on, updated with the app, and never removed.
- **Extension builder.** Ask Pi for a new page, panel, tracker or tool in pi-phone itself and it makes a drop-in for
  you: a small first version from one of four templates (a tool; a rail button with a page; a menu row with a sheet; a
  tool and a page that share data, so what you do on the page Pi can do too), checked by the skill's own script,
  installed once you approve its card, switched on by you, then looked at in the live app at phone and desktop widths
  and fixed in place. It keeps your UI rules: the app's line icons and dropdowns, states as a word and a dot, no emoji,
  whole pixels, every word in your language. Drop-ins' pages can use the app's multi-select list too
  (`pocket.MultiChoice`). Pi checks its work with `extension_inspect`, which only reads (plan mode too): the names
  the drop-in API has (what a page can add, `pocket`'s members, icons, the theme's colours) and those a drop-in may not
  take, and for one drop-in whether it loaded, why it was refused or failed, what it added, the pages and sheets your
  tab saw it add, and its newest error in a tab (each tab tells the server when an extension's page fails), never a
  file's contents. Adapted in part from DeepSeek Harness's plugin skill (MIT). Its own extension, on by default: turn
  it off in **Extensions** (or ask Pi), and no session lists the skill or the tool.
- **Pi makes the drop-in for you (the Creator).** Ask for something in the app ("make me a pomodoro timer on the
  rail") and Pi first shows a card, **Make a drop-in: Pomodoro**, with what it will be and where it shows: **Make it**
  or **Not now**. On Make it, a subagent of the session (on your subagents' model) writes it as `made-pomodoro` and
  says when it is ready; pi-phone checks it without running it (one module, nothing outside its folder, no built-in
  tool names, 1 MB and 200 files at most, the skill's own check), then you install it on the usual card. One card in
  the chat follows it: written, checks, installed switched off, waiting for you to switch it on (**Switch it on**),
  checked in the app at phone and desktop widths, with **Open the subagent**. Each fix is a new version on the same
  card; at the end **Keep**, **Undo** (back one version, or removed if it was the first) or **Restore…** any version
  kept. Settings › Extensions lists the drop-ins Pi made with their versions, Undo and Restore…. A made drop-in has
  the same rights as any drop-in: what keeps you safe is that you approve each card, it installs switched off, and
  only you switch it on. Names starting with `made-` are the Creator's. Part of the Extension builder: off with it.
  **`/make <what>`** starts it from the message box (`/make a pomodoro timer in the side rail`): the same card, subagent,
  checks and Keep/Undo/Restore; `/make` alone stays in the box with an example. Offered to the owner while the
  Extension builder is on.
- **A PARA wiki** ([pi-para](https://github.com/picassio/pi-para)): Pi consults and writes it as it works, with qmd's
  search, tracks its open questions until they are answered, and captures idle sessions into it. A capture that fails
  (its model at a limit, say) is told to you with the model's error, and the Wiki page shows it with a way to Wiki
  settings; nothing counts as captured, so the same messages go with the session's next capture. The capture session
  grows with every capture: Menu › Wiki › New capture session starts a fresh one and removes the old one for good, as
  Storage removes an archived session (a fork of it keeps it archived, and you are told why). With OpenRouter signed
  in, **Jev ranks the search** (Menu › Wiki › Rank with Jev): it reads each page the search found (by keyword, by
  meaning, and pages holding the message's words, Vietnamese syllables too) and keeps those that help with your message
  or Pi's `wiki_query`, best first; about 0.5 s and $0.0001 a search, counted in Spend. Off, the search keeps its own
  order; when Jev fails, the search's order is kept and the log and `wiki_query`'s answer say why. For `wiki_query`,
  Jev also reads a long page's later lines that hold the question's words, so a section added at its end counts; a
  query in a session's scope also names the good pages in other scopes ("Also in other scopes").
- **Documents** (rail › Documents): your documents in folders, as markdown pages rendered like the wiki.
  - **The page:** the place (Mine, Team, a board) is its header, with **+ Page** and a ⋯ for a new folder, deleted
    pages and the settings; search has a row of its own. Folders are sections with their page count, each with a ⋯
    (a page or folder in it, rename, delete). On a wide screen the folders and the open page sit side by side.
  - **Pages:** `[[links]]` between pages, the pages that link back, every saved version to look at and restore,
    deleted pages to bring back, and search across all of them.
  - **Where:** Mine, and each board's (a board's **Docs** opens them). On the team server there are Team documents
    too, edited by roles with "Edit team documents".
  - **Search by meaning:** pages are found by what they say, not only their words, merged with keyword matches.
    Yours use the wiki's embedding model with your OpenRouter sign-in; the team's use a model and an OpenRouter key
    the owner sets on the gateway's Server page. Its cost shows in Spend (or on the Server page).
  - **Images:** add PNG, JPEG, WebP or GIF (10 MB at most) with the editor's **Image** button or by pasting. Location,
    camera and other metadata are removed (a photo keeps its orientation). A vision model you choose in Menu › Settings ›
    Documents describes each image once, so search finds pages by what their pictures show; on the team server the owner
    sets the team's on the Server page.
  - **Pi** searches, reads, writes, edits and moves documents for you, adds images from files, and deletes or restores them on a card.

## Other machines
- **Work on other machines.** Add an SSH key and a machine (Settings › SSH keys, Machines). A session on a machine
  runs its tools there through [pi-env](https://github.com/earendil-works/pi/tree/main/packages/env)'s small daemon;
  the conversation and your logins stay on the phone. The Files panel, viewer, Changes, and the terminal follow the
  session there. Linux, macOS, Termux, and **Windows** (through its OpenSSH Server and Git Bash; the app gives you a
  PowerShell script that sets it up). The app's skills that work there (html-plan and the other HTML skills, ui-verify,
  and Design & video's but design-system and brand-extract) are copied to `~/.pi/mobile/skills` on the session's first
  request and listed at that place, so Pi reads them, and runs their scripts, there. Removing a machine (or a team
  machine no longer shared with you) keeps its sessions: the list marks them **machine removed**, and removing says
  first how many work there.
- **Machine tools.** OfficeCLI, ripgrep, fd and Chrome (headless, for Pi's browser where a machine has no Chrome)
  installed on a machine from the app (Windows included), checked by their SHA-256. They are listed, ticked, when you add a machine, in
  **Install tools**, and on the `machine_add` card. Two more are listed unticked, as they are big: **ffmpeg** (with
  ffprobe; static GPL builds, about 350 MB) and **HyperFrames** (Linux and macOS), which renders HTML and GSAP
  compositions to MP4 there and installs Chrome (headless) and ffmpeg with it (about 920 MB in all). Pi renders with
  `hyperframes render <folder> -o film.mp4` and checks the file with ffprobe; HyperFrames' telemetry, update checks and
  self-installs are always off. **TLC** (Linux, macOS, Windows x64; unticked, about 165 MB): Temurin's Java 21 and the
  TLA+ model checker, for Formal checks; sessions on that machine get `TLA2TOOLS` and `JAVA`, and the statechart skill
  goes with it. **Computer use driver** (`cu-driver`; Windows x64, macOS, and Linux x64 and arm64 with an X11 or
  virtual desktop; unticked, about 2 MB), for Pi to operate desktop apps there: badlogic's computer-use drivers (MIT)
  and pi-phone's own Linux one, built and released by pi-phone's fork, pinned by tag and SHA-256 for each system. On
  Linux it finds your desktop by itself when started over SSH (a virtual desktop may need its setup line, Menu ›
  Computer control). Its wrapper checks the SHA-256 again before every start and starts nothing if the file changed; on Windows, started over
  SSH, the driver brings itself into your signed-in desktop by a task of its own that runs once and is deleted, so no
  task or bridge stays. The install ends by starting it, and shows the hello it says (protocol and version). The
  Windows build still reads apps, elements and window pictures while the screen is locked, and does nothing there.
  The old Computer use (ocu) is retired: `machine_tools` remove takes it off a machine that still has it (on Windows
  with pi-phone's old computer-control task and its folder), on a card. Pi does it too with `machine_tools`: it shows each machine's tools (installed version, current version,
  size), and installs, updates or removes them after you approve one card with the machine and each tool's version from
  and to and its size, the same install as Install tools; it says each tool's version line, or the step that failed,
  and offers an update when a tool is behind (those behind when the session started: a later install does not rewrite
  an open session's prompt, so it keeps its prompt cache).

### Pi's browser on a machine
- **Pi's browser on a machine.** A session on a machine browses in a headless Chrome there (its own Chrome, Chromium or
  Edge, else the machine tool), watched in the same panel ("Pi's browser on <machine>"). It opens the machine's own
  addresses, so Pi can try the web app you run there (`localhost:3000`), and uploads and PDFs use the machine's files.
  Its sign-ins stay in `~/.pi/mobile/browser` there.
  - **As a window on the machine's screen**: **Settings › Machines › Pi's browser here** (`browser.machineMode`:
    *Headless*, the default, or *A window on its screen*) starts the machine's own Chrome, Chromium or Edge with a
    window, on the same profile, so you can watch it and use it at the machine too; it keeps drawing when covered or
    minimised. On Linux it opens in the desktop the desktop setup line names (Menu › Computer control, which sets
    `DISPLAY`), and is refused without one; on Windows it opens in your signed-in, unlocked desktop through a one-shot
    scheduled task as you (no password, not elevated, removed once Chrome runs), and says so when nobody is signed in
    or the screen is locked. The headless machine tool has no window; macOS comes later. When someone clicks, types or
    scrolls in that window (not Pi, not the panel), the panel says the window is in use on the machine, and Pi is told.
  - **As your Chrome**: *Your Chrome (a copy)* in the same place (`browser.machineMode` `user`) opens
    the machine's Google Chrome as a window on a copy of the Chrome profile you choose there (**Chrome profile** under
    it, read from the machine, or `browser.chromeProfile`: its name as Chrome shows it, such as "Tuấn", or its
    folder; with none chosen, a name no profile has or one two share, Pi's browser refuses and lists the profiles,
    never picking one itself; a change restarts it on the new one's copy), so Pi browses with
    your sign-ins in a real Chrome that pages cannot tell from yours: its command line has DevTools' port (a free fixed
    one) and the copy's folder, nothing else (no headless, no automation flag). The copy leaves out caches, the last
    session's tabs and lock files, is made again at each start and removed when Pi's browser there stops; your own
    profile is only read. On Windows close Chrome there first (it locks its cookies while it runs); it needs Google
    Chrome itself, a display on Linux, and curl.
  - **Chrome features**: **Settings › Pi's browser › Chrome on machines** (`browser.chromeFeatures`) gives every
    Chrome Pi's browser starts on a machine feature names as `--enable-features` (at most 10, separated by commas);
    `CanvasDrawElement` turns on HTML-in-Canvas in Chrome 155 and 156. A change stops that Chrome; it starts with them
    at its next use (open tabs there close, sign-ins stay). The phone's browser and the `screenshot` tool use the
    phone's WebView, which takes no flags: a screenshot of a page that uses HTML-in-Canvas says so.
  - **Stealth**: **Settings › Pi's browser › Stealth** (`browser.stealth`: *On*, the default, or *Off*). On the
    phone, Pi's browser is Chrome on Android: Chrome's user agent and Client Hints for the phone (no `; wv`, no
    "Android WebView" brand), an X-Requested-With header that names Chrome (`com.android.chrome`), not pi-phone
    (Android's WebView sends it on every request, for the whole app), `window.chrome` as Chrome has it, no local address over
    WebRTC (mDNS names, as Chrome gives them), nothing of Pi's in the page, a finger's taps and swipes, and dialogs
    answered by the app; its tabs close when the setting changes. The Chrome Pi's browser starts on a machine (or the
    server edition's) shows pages the computer's own
    Chrome, as a person's: no automation flags (`navigator.webdriver` false), its real user agent and Client Hints
    without HeadlessChrome (in workers too), a GPU name where WebGL is in software, nothing of Pi's in the page (it reads
    from a world of its own), and mouse paths, clicks, scrolls and typing (Vietnamese through an input method's
    composition) as a hand gives them; no input goes to a tab in the background. The phone size is then a narrow
    window, not an emulated phone. A browser of yours Pi attached to keeps its identity and window (Pi's sizes do not
    apply there). A change stops each machine's Chrome. Results: [stealth/](stealth/).
  - **Stealth for one session**: the session menu's **Pi's browser stealth** row (`browser.sessionStealth`, target the
    session: *inherit*, the default, follows the setting above; *on*; *off*). For a trusted internal site where a
    hand's mouse path makes each click slow over a slow link: off gives direct input (one mouse move to a click, a
    scroll at once, typing at once), no preload, no identity override and Pi's reads in the page's own world, for that
    session's tabs only; its subagents and `browser_run` follow it. A tap loads its open tabs again (sign-ins stay);
    other sessions' tabs, also in the same Chrome, keep theirs. What a machine's Chrome was started with stays as the
    setting for all made it (its automation flags, a headless user agent, its workers' cover): a session cannot change
    those. On the phone each tab is made with its session's stealth.
  - **From a session on the phone**: `browser_open` and `browser_new_tab` with `machine` (or **Browse on** in the
    panel) move a session's browsing to one of your machines, or back to the phone; its tabs stay its own.
  - **Attach to a browser running there**: `browser_attach` (a port, or the path of a DevToolsActivePort file) drives
    a browser already running on a machine with its DevTools on that machine's 127.0.0.1: Playwright's,
    agent-browser's, a Chrome Pi started with `--remote-debugging-port`, or your own Chrome, through the app's ssh (no
    other host). For your own, turn remote debugging on at `chrome://inspect/#remote-debugging` (Chrome, Edge, Brave),
    and Pi finds it in its profile with no port named; allow it there if Chrome asks. Unless it is pi-phone's own Chrome
    there, you approve it first on a card with the machine, the port, the browser's version, its profile (it carries
    that profile's sign-ins) and which tabs Pi gets. Pi gets only the tabs it opens there (in the background, so your
    tab stays in front; a screenshot brings Pi's forward) and windows their pages open; your tabs are left alone,
    unless Pi asks for the open ones too (`tabs: "all"`, for a browser it started). Which tabs are Pi's is kept while
    that browser runs. Those tabs show in the panel, and every browser tool, Take over, the sign-in and code cards and
    windows its pages open work there; Close closes only the tabs Pi opened; `browser_detach` (or **Detach** in the
    panel) lets go and leaves it running. An attachment lasts until the server restarts.
  - **Your own Chrome, no flag: the Chrome relay** (`browser_relay`, off by default: **Pi's browser › Chrome relay**):
    Pi uses a tab of your everyday Chrome on a laptop or VM without remote debugging. Tick **Chrome relay** under the
    machine's Install tools (Node of its own, the relay host and pi-phone's extension), then load the extension once in
    that Chrome (**Settings › Machines › Chrome relay** shows its folder, opens it there, and the steps:
    `chrome://extensions`, Developer mode, Load unpacked) and **Check connection**. Each use asks you on a card that
    names the tab in front there; only that tab and the tabs Pi opens are Pi's, your others stay yours. Chrome shows its
    debugging bar on a tab only while Pi uses it (it detaches after two idle minutes); Cancel on the bar, or **Stop** in
    the extension's popup, takes the tabs back. Cookies and storage are never read through it, every command is noted
    (who, which profile, which tab, which method, when: the popup, the row and `browser_relay status`), and the relay
    runs only while Pi uses it (`browser_detach` or **Disconnect** stops it). With the extension in several Chrome
    profiles, name each in its popup (**Profile name**): all stay connected, the card asks which one Pi may use (each
    with its tab in front), or Pi names one (`browser_relay` `profile`); the popup says whether Pi uses that profile.
    Chrome on Android has no extensions: the phone keeps its WebView.

### Machines from any session
- **From any session.** `machine_run` and `machine_copy` run a command or copy a file on a machine (with **Pi asks
  before each command** ticked for a machine in Settings › Machines, each `machine_run` there waits for you to allow it
  on a card that shows the command; off by default, as bash on the phone), and `pi-ssh`
  gives bash ssh, rsync, scp, and tunnels with the app's keys, which nothing can read out. Pi adds a machine itself with
  `machine_add` (a VM it just made, say): one card shows the address, the SSH key and the host key, checked against the
  one Pi read on the machine when it could, and the tools to install (ticked, but for ffmpeg, HyperFrames and TLC); **Approve and connect** adds it,
  installs pi-env, connects, and installs the ticked tools; Deny saves nothing.
- **A changed host key** (a VM reinstalled, or moved to another host and given new keys by cloud-init): the machine's
  row says **Host key changed**; **Check the new key** shows the key accepted before and the one it presents now, with a
  warning to compare it with the machine's own (its console or a guest agent), and **Replace key** puts the new one in
  its place. When pi-env is there with this app's hash, the machine stays connected: no Install and connect, nothing
  uploaded. Its connection starts afresh, and the error clears at once on every tab, the row and a session's dock
  alike. Pi does it with `machine_rekey`, giving the key it read on the machine itself: another key is refused before
  any card, and you approve one card with the old key and the new.
- **Ports** of a machine (a dev server there) open in the phone's browser.
- **Continue Pi sessions.** Pick up a session from Pi on this phone, a `.jsonl` file, or a machine's
  `~/.pi/agent/sessions`, with its history, at any size (hundreds of megabytes: it is read a part at a time, and the
  preview reads only its end); or send a session to `pi` on a machine and bring back what was done there. Claude
  Code's sessions (`~/.claude/projects`, on this phone or a machine) are listed too, marked Claude Code: one continues
  converted into a Pi session (text, thinking, tool calls and results, images), from its last compaction, or its last
  turns with a summary when it is too long, and the card says what continues; its file is only read. It starts with
  this app's default model (the card names Claude Code's and lets you pick another), the values of your saved secrets
  are masked in it, and the card warns that the rest of the history goes to the model as it is. A Claude Code session
  without a request is listed by its folder and start.
  Pi can do both itself (`pi_sessions`, `pi_session_import`, `continue_in_pi`, `pi_bring_back`).

## This phone's apps
- **Pi uses your apps.** In a control session you approve on one card (the apps it names, and the home screen to open
  them, for 15 minutes or what the card says, 5 to 60), Pi reads the screen as numbered elements and taps, types,
  swipes, scrolls, presses back or home, opens the apps and takes screenshots (`phone_control`, `phone_screen`,
  `phone_act`, `phone_screenshot`), through pi-phone's own accessibility service: no developer mode, no adb. A banner
  and a notification on the phone say Pi is using it, with **Stop**, as does a line in the session; it ends at its
  time too, and soon after Pi's turn ends, so the banner going means Pi is done. Another app needs a new card, unless the card follows along: then an app the named ones open (on a
  Samsung, Settings' Battery is Device care, an app of its own) joins as it comes, one step only, and the card says so.
  Password fields read as hidden and Pi never types into them: a password or
  code is yours to type on the phone. pi-phone itself, banking and payment apps, password managers and the apps on
  your Never list are never read or touched. Set it up in Menu › Phone control (Allow restricted settings on Android
  13+, turn on pi-phone in Accessibility, let it run in the background), where you also keep the Never list. The owner's
  alone; not on the team server.

## Your machines' apps
- **Pi uses desktop apps on your machines** (Linux, Windows and macOS). In a control session you approve on one card
  (the machine, the apps it names by their windows, for the minutes Pi asks for, 5 to 60; for more it asks again), Pi
  reads a window as numbered elements and presses, types, presses keys and scrolls, and takes pictures of it
  (`computer_control`, `computer_screen`, `computer_act`, `computer_screenshot`, `computer_sign_in`), through the
  machine's Computer use driver (badlogic's pi-roam-computer-use drivers on Windows and macOS, pi-phone's own on Linux,
  all from pi-phone's fork), which acts in the background, never in the app in front (someone uses it), and says after each action whether the app in front, the keyboard, the pointer or the windows' order
  changed (the panel says so too). Pi names an element by its number or by its label and role ("Save", Button); when
  several fit, nothing is done and Pi gets them numbered. Pi also presses a menu by its path ("File > Save") and takes
  an item of a menu it opens. Clicks (they may bring a window up in front of yours) need the real-mouse mode, which Pi asks for on the card (`real_mouse`) and you allow by approving it. A
  locked screen is still read, but Pi acts only once you unlock it (on Windows, Chrome Remote Desktop, below), and apps
  that run as an administrator (or as root, or another user, on Linux) are left alone. For one concrete goal in an app ("turn on
  Dark mode in Settings") Pi can hand the steps to `computer_run`, which decides each with the same run model as
  `browser_run` (Settings › Pi's browser) and stops with a reason when it cannot go on. A press, a click, or
  Enter or Space on an element (or a menu item) that may pay, send, book or delete (`computer_act`, `computer_run`'s
  steps) waits for your card first, as in Pi's browser. A small window on the machine says Pi is using it, with **Stop**;
  the session ends at its time, soon after Pi's turn ends, or on Stop. Following along (when Pi asks) lets an app the
  named ones open join. Password fields are marked in what Pi reads, and Pi never types a password as text: it fills one
  with a saved secret by name (`computer_act` with `secret`, the same folder and ask-first rules as everywhere; the value
  goes into the field, Pi reads `[secret NAME]`), or it asks you to sign in (`computer_sign_in`): a card with the app
  and the machine and fixed fields (Username, Password, Code), where you type them (or use a sign-in you kept), each
  straight into the field Pi named; **Not now** fills nothing, and **Remember in Secrets** keeps the sign-in (asking
  before each use). Pi never sees what you type: it reads `[username for <app>]`, `[password for <app>]` and so on,
  the field is blacked out of the pictures Pi gets, and a value too short to hide keeps the window from Pi while it
  shows. You can also type it yourself on Take over.
  Pi reads each element's state too (checked, focused, disabled…), and acts on elements by their number, which names
  the same element for the whole session; an element that went away is refused, and Pi reads the window again. The
  driver pictures a window also while others cover it.
  pi-phone itself, banking and payment apps, password managers and authenticators, and the apps on your Never list are
  never read or touched.
- **Pi's computer**, a panel like Pi's browser: the top bar's monitor button opens it beside the conversation (on a
  phone it covers the screen, and a small live preview sits above the message box while Pi acts). The session's windows
  are its tabs; the picture is the window as the driver pictures it, after each of Pi's actions and every few seconds,
  with a box on what Pi acted on (a line says when Pi's last action changed what is around it); the foot has the minutes left and Stop. **Take over**: Pi waits; tap the picture to click there, and
  your keys go to the field in focus, a password field too (the keyboard is in password mode there, and what you type
  is never shown to Pi, kept in the panel, or logged), until you **Hand back**.
- **Setting a machine up.** Install the Computer use driver on the machine (Settings › Machines › Install tools; it is
  checked against its sha256 before every start). **Linux:** a signed-in X11 desktop, or a virtual one (Xvfb with a
  session bus); Wayland is refused with the driver's reason. If the desktop needs its environment set first (DISPLAY,
  the session bus), give that one shell line in Menu › Computer control (or Pi asks with `computer_control setup`, on a
  card): it runs before the driver and the window that says Pi is using the computer (GTK 3, python3-gi) start.
  **Windows:** its ssh has no desktop, so the driver starts itself in your signed-in desktop with a scheduled task that
  runs once and is deleted; nothing stays there. The window that says Pi is using the computer, with **Stop**, starts
  the same way (a small window on top, never taking the focus). Someone must be signed in at the screen. **macOS** is
  not tried yet (no Mac among the owner's machines).
- **Chrome Remote Desktop: unlock and see a Windows machine from your phone** (Windows x64 for now; Linux and macOS
  later). Pi's computer use cannot pass the Windows lock screen; Google's Chrome Remote Desktop host, a service, can.
  Tick it under Settings › Machines › Install tools (or on the `machine_add` card; it is not ticked by default): the
  machine downloads Google's installer itself (pi-phone does not pass it on), checks it is signed by Google (its address
  always gives the newest build, so the signature is the check instead of a pinned sha256), and installs it silently
  with msiexec (pi-phone's account there must be an administrator), its log in `~/.pi/mobile/crd`. The machine's row then
  shows it as not installed, installed but not connected, or connected. **Connect to your Google account**: open
  remotedesktop.google.com/headless on your phone (a link with **Copy link**), tap Begin, Next, Authorize, paste the
  "Windows (PowerShell)" command into the card's hidden field and choose a PIN of 6+ digits twice. Only the code and the
  redirect (on remotedesktop.google.com alone) are taken from it; they and the PIN go to the machine, are not kept or
  logged, and Pi never sees them. An expired code says to get a new one. Then unlock the machine from the Chrome Remote
  Desktop app with your PIN. **Remove** stops and uninstalls it. Pi asks with `computer_control setup` (`crd: install`,
  `connect` or `remove`), each on a card; when Pi finds a Windows screen locked, it asks you to unlock it this way, or
  offers to set it up.
- **Menu › Computer control**: each machine and where it stands (the driver's version, or what to install), a line run
  before the driver starts for a Linux machine whose desktop needs its environment set, **Check** (what the driver reads
  there, the app in front and those Pi never touches marked), the Never list, and how cards work. The
  owner's alone; not on the team server.

## People, devices and voice
- **Other devices and people** over your Tailscale network (Settings › Access): your laptop's browser signs in as you
  (People › Sign in as me), and invited people steer or watch sessions, all of them or one. Who may allow a risky
  call: anyone who can steer the session (the default), or only someone other than the person who asked
  (`approvals.rule`).
- **Who else is here.** A session's people button shows who else has it open now, and when you have it open on more
  than one of your own devices (your phone and your laptop) it shows a small device with how many; People says "here ·
  you, on 2 devices". A device that closes the session counts as gone at once on the server, and shows gone about 3
  seconds later, so a reload or a phone changing networks does not blink in and out.
- **Profile pictures.** Tap your avatar (the rail, or Menu › your name) › **Add photo**: the picture is cropped to a
  square and shrunk on your device, then shows instead of your initials on your messages, in People, the chat and the
  rail, for everyone who can see you; **Remove photo** brings the initials back. Each person has their own (on the team
  server too: each account). Pi sets or removes one from a file on the phone on a card (`people.photo`). From pi-pocket.
- **Settings by tool.** Pi lists the app's settings with their values (`settings`), changes one (`setting_change`), or takes a
  one-off action (`app_action`), each after you approve the usual card showing the value now and the new one, through the
  same code as the app's screens: models, approvals, Pi's browser, web search, the wiki, spend limits, themes, extensions,
  secrets (their flags; deleting one), machines (names, tools, ports, removing), SSH keys, provider accounts, GitHub
  sign-out, a backup, a restart, invited people (role, sessions, removing), Tailscale, the Claude Code billing patch, favorite
  folders, and one session's model, instructions, trust, and limits. A command that reaches into the app instead (its API,
  your token in its config, its WebView's DevTools) is refused, naming the tools.
- **Devices.** Each sign-in is a device of its own, so People lists every signed-in device (open now or not, where it
  was last seen) and signs any one out; invited people see and sign out their own. **Sign out every device** signs out
  all your others at once. A **recovery code** (break glass), made in People in the phone's app only and kept off the phone, signs a
  browser in as you once if no device can; the phone notifies you when it is used. Pi lists devices too (`devices`), and signs one or
  all out (`device_sign_out`, `sign_out_everywhere`) after you say yes on a card.
- **Dictation** with Android's speech recognizer, in the language you choose. The mic beside Send is off by default
  (your keyboard's own voice input works too, and the box's buttons keep the room): turn on **Mic button in the message
  box** in Menu › Dictation, for you on every device. Alt+V dictates either way. Pi can turn it on or off
  (`dictation.micButton`).
- **Voice calls with Pi** on your ChatGPT (Codex) sign-in: the waveform button beside Send starts a call in the
  session, full screen on a phone and a panel at the right on a wide screen. In "Pi works" (the default) the voice
  talks and hands real work to the session's Pi, then tells you Pi's answer; "Chat only" just chats; "Pi thinks" sends
  what you say to Pi as it is and reads Pi's words out as written, with the live model's voice or your device's own
  (Android's text-to-speech in the app, the browser's elsewhere; Settings › Voice's reader). Set it in the call or in the model chip's menu. Talk any time
  (talking over the voice stops it), tap to talk (a tap opens the mic for one turn, and it closes itself when you stop
  talking, so people near you are not heard), or hold to talk; a big Mute that says "Mic off" in red while off; end.
  The mic can also mute itself after a quiet spell once the voice has answered (hands-free), turn off and on with a
  headset's button or the volume keys, and stay off unless the phone is at your ear (Settings › Voice).
  What you say to Pi shows as your message marked voice,
  and the rest of the talk as quiet voice rows. Approvals stay a tap in the chat. In the app the call goes on with the
  screen off or another app in front, with a call notification (Mute, End; a tap shows the call); music pauses, and a
  connected headset is used, else the speaker. pi asks Android for the microphone the first time.
- **Settings › Voice.** The live models your ChatGPT (Codex) sign-in has, as checked with OpenAI (**Check again**),
  each with how its calls are set up: a short-lived key, through pi-phone, or Codex's own `gpt-live` (ChatGPT's private
  endpoint, only when you pick it). Also the voice and the language (checked when picked), noise reduction on the mic
  (phone at your face, speaker or table, or off), turn detection (smart, by what you say, with how soon your turn counts
  as ended, waits longer helping in a noisy room; or by loudness, with how loud you must be and the pause before it
  answers, so people talking further away do not start a turn), words to listen for (a hint the dictation model reads:
  the language you speak, words you mix in, names; empty until you write it, with the session's names added), who thinks and turn-taking (hands-free, tap to talk, hold to talk)
  for new sessions, the mic in a call (mute after so many quiet seconds, off by default; a headset's button, the
  volume keys, both or neither as a mute key, the headset's by default; mute unless the phone is at your ear, off by
  default as it would mute a speakerphone call), what the voice says while Pi works (Pi's words as they come, or only the answer, and a short cue on
  what Pi runs at most every 20 s), who reads Pi's answers in "Pi thinks", the dictation engine and model, and an
  optional daily limit. Minutes of voice show in Spend, counted on your ChatGPT plan. The sign-in's token stays on the
  server.
- **Codex dictation**: Settings › Dictation can let Codex (`gpt-4o-transcribe` on your ChatGPT sign-in) listen to the
  mic instead of Android's recognizer; words still show in the box as they are heard, and nothing is sent by itself.
  Its language is Settings › Voice's, one setting for Voice and dictation: Auto (Codex hears the language you speak;
  Android's recognizer picks among the phone's languages, Android 14 and later) or a language. Signed in to Google
  Antigravity, **Antigravity** can listen instead: agy's dictation model, the mic's sound streamed through the server
  to Google as agy's `/voice` streams it (the token stays on the server); it hears the language you speak by itself.
- **The phone's assistant.** Pick pi as the digital assistant (Menu › Assistant walks you through it), then hold the
  side key in any app: a pi sheet comes up over it, already listening. Your words show as you speak, then wait for
  Send, or go by themselves after 3 seconds. They go to the last session you were in, a new session, or one session
  you pick (for this time from the sheet, or for good in Menu › Assistant), with the app you were in noted ("From
  Chrome", a chip you can drop) so Pi can offer phone control for it (approve it in the sheet, which then steps aside
  while Pi uses the app). The reply streams in the sheet and approvals are answered there; **Open** takes you to the session. While pi is the assistant, apps that ask the phone's default
  speech recognizer still reach the phone's own: pi only passes it on. Not from the lock screen. The sheet can also
  start a **voice call** with the session's Pi (its waveform button, or by itself when Menu › Assistant says "Start a
  voice call"); when you leave the sheet the call goes on in pi-phone, with its notification.
- **Voice beside New** in the session list (and on the desktop's home): a new session named Voice, opened talking.

## The app
- **A terminal.** A real shell inside the app, on the phone or on a machine, with Esc, Tab, Ctrl, and arrow keys
  above the keyboard.
- **Changes** of the session's folder (only its own, even inside a bigger repository), with diffs and undo. Opening a
  file that the viewer already shows (a path in a reply, Open on a call) reads it again, so you see what it says now.
- **Notifications** when a session finishes, fails, or asks for approval: from the app on the phone, and as push
  notifications in a browser at an HTTPS address (the team server, a desktop, an iPhone with pi-phone on its Home Screen),
  even with no tab open. Menu › **Notifications** turns them on for that browser, lists the others, and sends a test;
  a browser with pi-phone open in front gets none. **Downloads** of any file Pi made or
  named (tap its path, then Download), and of any image in a conversation (tap it, then Download): to the phone's Downloads in the app, or as the browser's download elsewhere; **backup and
  restore** of everything. A restore takes a backup as large as your data (gigabytes): it is sent as it is read, with
  its progress on the button, and refused with the sizes when the phone has no room for it or for what it unpacks to. Scheduled messages and CI watches sleep durably: they hold nothing while they wait, and a
  restart keeps their time. Work due while the device slept (Android in Doze, a laptop or server that suspends) goes
  out when it wakes, not hours later, and the rest at its own time.
- **A safety copy before a one-way upgrade.** Pi 1.8 moved the database to a new format (schema 3) that older builds
  cannot open, as Pi 1.4 did (schema 2); Pi 1.10 keeps the format but stores each session's state in a newer form
  (`pi.live` 4) the next time it writes it, which a build on Pi 1.8 cannot read. On the first start of a build with a
  new Pi, pi-phone first copies the database whole to `pocket.sqlite.before-pi-1.10` in its data folder and checks the
  copy, then lets Pi upgrade it; with a large
  database this takes minutes, and the app's starting screen shows each step (the copy with a bar, then the check and
  the upgrade with the time so far), so it never looks hung. Without a good copy (not enough space: the copy and as
  much again; a write that fails), it does not start and says why, with your data unchanged. The copy is removed after
  14 days (sooner with Menu › Storage › **Remove this copy now…**) and left out of backups; going back to an older build means putting that copy back (see Back up and
  restore). Pi 1.5 was one way too, without a copy: a pi-phone on Pi 1.4 no longer opens data a session ran on with
  1.5 ("has newer version 3 than 1"). A drop-in whose tool schemas use TypeBox's `Type` is refused since Pi 1.5: ask
  Pi to rewrite it with pi-schema (the Extension builder does it).
- **Storage: remove archived sessions for good, slim old images, compact.** Menu › **Storage** (the owner's) shows
  how big the database is, how much the phone has free, and, on **Measure**, how much the images in tools' results the
  model no longer reads take. **Remove for good…** (there, on an archived session's long press, or for several
  selected in the archive) lists the archived sessions with their sizes and why one stays (a fork reads its history,
  Pi works in it, its worktree has uncommitted changes or an env file, the Wiki capture session); removing takes a
  session out of the app at once, with its artifacts, folder groups, pages on the rail, files uploaded to it on the
  phone and its own clean worktree (its branch stays; files on a machine stay), and cancels its schedules. Its rows
  leave the database at the **cleanup** you schedule for the next start: first a copy of the whole database
  (`pocket.sqlite.before-cleanup`, kept 14 days, left out of backups), then the removed sessions' rows, then (Slim old
  images, on by default) each image in a tool's result from before the session's last compaction becomes a line naming
  the tool, the file and the size (the images you sent stay, and so does every session a fork reads), then the
  database is compacted into a new file that takes the old one's place. It runs before pi-phone opens, its steps on
  the starting screen; no room for the copy and the compacted database, or a database older than the plan (restored
  from a copy), and nothing changes; a stop halfway leaves the database whole and the next start says so. **Go back to
  this copy…** puts the copy back at the next start. **Remove this copy now…** removes it (with SQLite's `-wal` and
  `-shm` beside it) before its 14 days, after a confirm that says you can no longer go back to the database before the
  cleanup and how much room comes back; it is off while the copy is to go back in, or while a cleanup runs. The copy
  from before a Pi upgrade, when there is one, has the same button. Pi removes sessions with `session_remove`,
  schedules a cleanup with `app_action storage.cleanup` and removes a copy with `app_action storage.removeCopy`, each on
  a card you answer.
- **CI in the loop.** The agent's `watch_ci` tool watches GitHub Actions runs in the background and reports when
  they finish, so it pushes, ends its turn, and is woken by the result. In a session on a machine it finds the
  repository and its HEAD there. A run rerun just before it is watched reports when the new attempt ends, not the old
  one's result. A result that comes while Pi is still working joins its turn at the next step; Menu › Reports while Pi
  works sets results to wait until the run ends instead (for Pi: `ciWatch.delivery`, steer or queue). Above the message
  box each watched run has a row with ×; more than two fold to one line (how many, the newest), and so does a queue of
  more than two messages: a tap opens the rows in a list that scrolls, with Stop watching all for the runs, and the
  session remembers it open or folded.
- **In English, Chinese or Vietnamese.** Appearance › Language: *Auto* follows the phone or browser, or pick English,
  简体中文 (Simplified Chinese) or Tiếng Việt (Vietnamese). The choice is kept with you, so every device of yours follows
  it, and Pi, told your app's language, answers in it until you write in another language. Pi also writes to the
  sessions it starts or messages and to its subagents in your language, and asks them to answer in it, so a session Pi
  worked in reads in your language when you open it. The whole app is translated: the session list,
  conversation, menus, launcher, every sheet, the Projects, Wiki, Documents and Sharing pages (extensions get
  `pocket.t` for theirs), the team server's sign-in and admin pages, the server's errors and notices, and the phone's
  notifications (with Auto, in the phone's language). The README is in Chinese and Vietnamese too: [README.zh-CN.md](../README.zh-CN.md),
  [README.vi.md](../README.vi.md).
- **Reply to a passage.** Select words in one of Pi's replies, and a **Reply** button shows: by the selection with a
  mouse; on a phone, docked at the bottom or top edge of the conversation, clear of the selection, its handles, and
  Android's selection toolbar. It puts the passage in a quote strip above the message box (× drops it); Reply again
  stacks another strip, so one message can answer several passages (the same one twice is quoted once; with more
  than one, **Clear quotes** drops them all; a reload keeps them, as it keeps the draft). Your next message goes to
  Pi with each passage first as a Markdown quote of its own, in order (up to 1,500 characters each), and shows with a
  quote block for each above your words. On by default; Appearance › Conversation › Reply to a passage turns it off, on all your devices,
  and Pi changes it on a card (`appearance.quoteReply`). From pi-pocket.
- **Code in your messages.** What you write in backticks (`` `npm test` ``) shows as code in the conversation, and a block
  fenced with three backticks as a code block, colored when it names its language; the rest of your message stays as you typed it.
  From pi-pocket.
- **Says why it did not start.** When a file of the app does not load (a content blocker in a browser, the network) or
  fails as it runs, the start screen stops and says "could not start" and why, in your language, instead of staying on
  "starting". Before that, the phone app's own screen says when the server is unpacking, starting, or failed; its
  failure screen shows the newest start's last error and has **Restart pi-phone**, which stops the service and starts
  it again.
- **Quick on a phone.** A streaming answer redraws only its last block, and only what changed in it crosses the wire;
  text and the event stream go compressed, and web files are cached (ETag, 304) and fetched at once (modulepreload).
  A picture you attach is made ready for the model as it uploads, one at a time, so the message goes at once; an
  iPhone's HEIC or HEIF photo reaches Pi as a JPEG, and its line in your message says so.
- **Updates from GitHub.** Every passing build on `master` is a release, with release notes. The app checks it (at
  start, or Settings › Check for app updates): server and UI changes swap in within seconds; a new Android shell is a
  one-tap install.
- **It builds itself.** The agent works on a clone of this repository inside the app, pushes, and CI ships the release
  the app then installs.

## Server and team edition

The same app runs on a Linux server in Docker behind Caddy (HTTPS), with Pi's browser and `screenshot` on a
headless Chrome inside it, built on the machine itself; see [deploy/README.md](../deploy/README.md). There are two ways to run it:
- **For one owner.**
- **For a team** (6 to 15 people). It has:
  - **Accounts:** by invite, with passkeys and two-factor.
  - **A pi-phone per person**, each in its own container.
  - **Custom roles**, which set features, models, monthly spend, memory and CPU.
  - **An audit log**, failed and blocked sign-ins included.
  - **People & account in the app:** the rail's People & account opens the team pages (Account, Shared with me, People,
    Roles, Audit log, Server) in the main panel, in the app's theme; a new invite's link shows in place, copied.
  - **Idle pi-phones stop**, with **Always on** per person.
  - **Rolling updates**, with data kept.
  - **Downloads:** each person's data, and a whole-server backup.
  - **Sharing sessions** (⋯ › Share this session): a teammate opens one of your sessions from Shared with me, in
    their browser, and either watches or writes (on your providers; they read its files, never use the terminal or
    allow calls, and Pi uses your machines and secrets for them only if you say so). Unsharing ends it at once.
    **Continue in mine** copies a shared session into their own pi-phone. Pi shares on a card, too.
  - **Team accounts** (Providers › Add team account, with "Add, sign in and remove the team's provider accounts" in
    one's role): a provider's key or subscription sign-in, set up once for the team. It sits under its provider in
    everyone's Providers sheet, marked TEAM; the key or sign-in stays on the team server, never in anyone's pi-phone.
    Roles say which team accounts their people may use; their models show in the model menu ("openrouter · Team Work
    account"), and each answer comes through the team server, checked against the person's role at every call.
    What each person spends on them is counted per account and month: a role can have a team spend limit apart from its
    own (empty for none), and the Server page lists this month's spend by person. A team Claude, Codex or Copilot
    subscription shows its plan's usage bars to everyone who can use it, and Claude requests get the Claude Code
    billing patch on the team server, as each person's setting says. Pi lists them, and adds one, says which roles
    use it or removes it on a card; signing in stays a person's, on the account's row.
  - **Team machines** (Machines › Add team machine, with "Add, change and remove the team's machines" in one's role):
    a computer added once for the team, reached from the server's own network. Its SSH key is made and kept on the team
    server, never in anyone's pi-phone; you put its public half in the machine's `authorized_keys` and accept its host
    key. Roles say who may use it (Roles › Team machines they may use). It shows under Team machines in their Machines
    sheet and in the folder picker, with everything a machine has: sessions, the terminal, ports, `machine_run`. Each
    person starts in a folder of their own there (`~/team/<name>`), on the machine's one account. Taking a machine off
    a role closes its people's connections at once. Pi lists them, and adds one (giving you its public half), says
    which roles use it or removes it on a card; accepting its host key stays yours, on its row.
  - **Hardened:** only ports 80 and 443 open, sign-in limits that people's containers can't get around, no
    cross-site changes, and security headers. See [deploy/README.md](../deploy/README.md) › Security.

## The first time
A new pi-phone opens with a short welcome, three steps you can each skip: the app's language, signing in to a model
(Claude, ChatGPT, GitHub Copilot, OpenRouter, or an API key; on a team server, the models your team gives you), and the
phone's permissions (notifications, running with the screen off, the microphone, the side key), or in a browser,
notifications and installing the app. It needs no model. Pi can show it again: ask it, or set `onboarding.welcome`.
Then **Getting started** (the welcome's last step, or Menu › Getting started any time): a session where Pi asks what
you want to cover (the basics, the app's look and language, voice, Pi's browser, machines, phone control, secrets and
backup, boards and the wiki), shows you only those, changes settings on cards you approve, and ticks a checklist under
the session's header as it goes. Where you must act yourself (Android's Accessibility, the microphone, a sign-in), Pi
puts a card with an **Open** button in the chat; nothing opens until you tap it. After a big update, a **What's new**
card on the session list (and the home screen on a wide screen) offers a tour of it in the same session.

## Every day
- **Start a session:** **+ New** in the session list, then pick a folder on the phone or on a machine; inside a
  session the picker opens in that session's folder, and the launcher's **New session here** starts one there at once.
  The model menu under the message box picks the model and how hard it thinks. **Own git worktree** (a folder on the
  phone) starts it in a worktree of its own, with the folder's uncommitted changes and new files. A new file never
  lands outside the worktree: one under a symbolic link committed in the last commit stays out, named in a warning.
- **Talk to Pi** by typing or with the microphone (dictation: its button is off until you turn it on in Menu ›
  Dictation). Enter sends and Shift+Enter makes a new line on a computer,
  and on a phone or tablet with a physical keyboard (Bluetooth), where Ctrl+Enter or Alt+Enter make a new line too (for
  input methods such as Sogou, which keep Shift); the on-screen keyboard's Enter makes a new line, and the send button
  sends. Attach files and photos with the paperclip. The **⋯** button left of it opens a small menu: **Commands** (the
  command list without typing `/`: type to filter it, and a pick goes into the box with the caret after it, ready for its
  arguments or Send; a draft already there stays after it), then the session's places as rows (Files, Changes,
  Artifacts, Find and the rest the Places sheet has) and the session menu, one tap each. Arrow keys move in it and Escape
  closes it; a swipe up from the message box still opens the Places sheet. **Plan**
  makes Pi read and plan first, changing nothing until you approve. While Pi works, a message can **Steer** (read between steps),
  **Queue** (after the run), or **Interrupt** (stop the run now, its tool call too, then send). A message of yours that
  waits in the queue has **Edit**: it takes it back into the message box with its files, to change and send again
  (tapped while a message of yours is on its way, it waits for that send to end). Pi takes back one it sent another
  session with `session_unsend`. **A message goes once**: while it is on its way the box holds it, read only, also
  when you come back to the session meanwhile; and when its answer is lost (a phone network that drops, a reload), the
  words stay in the box, and Send again finds the message that went instead of sending a second. The same holds for a
  `!` command and an extension's command. Changed words are a new message.
- **Approve or deny** the cards Pi puts in the conversation: risky commands, settings changes, sign-ins, questions.
- **The session menu** (⋯ in the session's top bar) has the session's own things: rename, folder, terminal, context,
  instructions, schedules, board. Below them, under **App**, are the app's settings, listed in the next part.
- **The rail** (left edge on a wide screen) opens Sessions, Projects, and the Wiki. A session's **Places** open its Files,
  Changes, Artifacts, Find, and Branch. With more tools, extensions and kept pages than fit its height, the rest are
  behind **More** (⋯) at its foot, its badge adding up theirs: it opens them as a grid of icons with their names.

### Skills and slash commands
- **Your own skills and slash commands.** The app keeps a library of your skills (Agent Skills folders: SKILL.md and
  its files) and commands (prompt templates with `description`, `argument-hint`, `$ARGUMENTS`, `$1`…). Each is seen only
  where you pin it: one session (its subagents too), a board (every session in board mode on it), or every session of
  yours. A pinned skill joins the session's skills from its next message (a skill of yours in `~/.agents/skills`, Pi's
  folder or the project with the same name wins; a library one wins over the app's own), and is copied to a machine
  for a session there. A pinned command shows in the "/" list with its description; `/ssp-review PP-12` and Enter put
  its text, filled in, into the message box to read before you send it. Every save keeps a version, and undo goes back
  one. **Menu › Skills & commands** is the library's page (Keep on the rail puts it there): Skills and Commands tabs
  with search; each item's description, pins and versions; editing SKILL.md and its files or a command's template;
  version history with Undo and Restore; Delete on a card; an Every session switch, and pins to sessions and boards. A
  session's menu has **Skills & commands** too: a switch per item for that session, with what its board or every
  session gives it shown as a state. A board's settings list the items pinned to it, each with a switch. Ask Pi to
  make one ("make a skill for SSP reviews from what we did", "make a /ssp-review command"): it follows its
  skill-creator skill and drafts it, and nothing is saved until you approve its card, which shows the whole content,
  and the diff for an edit. Pi also lists them, pins them ("pin it to session 42"), takes one back a version and
  deletes one, each on your card.

### Pages kept from artifacts
- **Keep an artifact as a page.** **`/page <what>`** (`/page a currency converter VND/USD`) has Pi build it as an
  artifact, check it, and offer to keep it as a page on a card; `/page` alone opens Settings › Pages. A prompt template
  named `make` or `page` wins over the app's command, as with `/review`.
  **Keep as a page** on an artifact's card in the chat (or in the artifact viewer) puts
  it on your rail (in the drawer on a phone) as a page of your own: it opens in the conversation's place, in the same
  sandbox artifacts run in (no app data, no cookies), and follows the artifact's newest version. The one thing a page
  can do in the app is put text into the message box of the session you are in, for you to send
  (`parent.postMessage({ type: "pi-compose", text }, "*")`; an artifact in the viewer can too). **Settings › Pages**
  lists your pages, orders them, and removes them from the rail. Each person's pages are their own, and a page whose
  session you cannot see is not shown to you. **All artifacts** (the rail's grid, or the launcher) lists every artifact
  in every session you can see, by session, with its current version: a tap opens that version in its session, and
  Keep as a page works from its row; Pi lists them with `artifacts_list`. The **Browser panel** opens when Pi browses: beside the chat on a wide screen, or
  from the small preview above the message box on a phone.

## Settings, and asking Pi instead
Every setting below is in the session menu (⋯) under **App**. You can also just tell Pi, for example "use Jev for browser
runs": it changes the setting with its `setting_change` tool after you tap **Allow** on a card that shows the value now
and the new one. Ask "what can you change?" and Pi lists every setting with its value (`settings`).

| What | Where | Ask Pi? |
|---|---|---|
| Model providers (Claude, Codex, Copilot, OpenRouter, …) | **Providers**: sign in, or **API key**; **Add account** for a second one | No for signing in, which is yours. Yes for removing an extra account or signing out |
| An OpenAI-compatible server (LM Studio, Ollama, vLLM, a proxy) | **Providers › Add an OpenAI-compatible provider**: name, base URL, key (kept in Secrets) or none, headers, **Find models** | "Add my LM Studio at http://192.168.1.20:1234/v1 with qwen3-coder". Pi asks you to type the key on a secret card |
| Google Antigravity (your own risk: Google may suspend the account) | **Providers › Google Antigravity › Sign in with Google**: paste the code its page shows; **Log out** | No for signing in, which is yours. Yes for signing out |
| Default model for new sessions | **Default model** | "Set the default model to anthropic/claude-opus-… high" |
| Waiting for a provider's limit | **Providers › Wait for a limit**: the longest wait, and the notice of a long one; a waiting session's **Retry now**, **Stop**, and its account card | "Wait at most 12 hours for limits", "Retry session 12 now", "Move session 12 to the Work account" |
| GitHub for Pi's `git` and `gh` | **GitHub**: a device code | No for signing in. Yes for signing out |
| **OpenRouter** (needed for Jev, the wiki's and documents' search by meaning, and OpenRouter web search) | **Providers › OpenRouter**: sign in, or **API key** | No, signing in is yours |
| **Jev** as the model for `browser_run` | **Pi's browser › Run model**: pick a Jev model OpenRouter offers (such as *TypeSafe: Jev 1.14*) from the list, for every session or only this one (*The session's own model* uses each session's own model); *Test* asks it one decision | "Use Jev for browser runs" (or "…in this session only") |
| Scripts that read the page in Pi's browser (`browser_eval`) | **Pi's browser › Scripts**: *On* (the default) or *Off* | "Turn off browser scripts" |
| The network recorder in Pi's browser (`browser_network`, the panel's Network view) | **Pi's browser › Network**: *Off* (the default) or *On* | "Turn on the network recorder" |
| The Chrome relay: Pi's browser in your own Chrome on a machine (`browser_relay`) | **Pi's browser › Chrome relay**: *Off* (the default) or *On*; then **Machines › Chrome relay**: its folder, *Open folder*, *Check connection*, *Disconnect* | "Turn on the Chrome relay", "Use my Chrome on the laptop" |
| Chrome features for Pi's browser on machines (`--enable-features`) | **Pi's browser › Chrome on machines**: names separated by commas, then *Save* | "Turn on CanvasDrawElement in Pi's browser on machines" |
| Artifacts kept as pages on the rail | **Pages**: your pages (order, *Remove from the rail*); the owner turns pages *On* (the default) or *Off* for everyone | "Keep the paper reader as a page", "Put the budget page first", "Turn off pages" |
| Permissions pages ask for in Pi's browser (location, camera, microphone, notifications, clipboard) | **Pi's browser › Permissions**: *Deny* (the default; Pi is told and may ask you) or *Ask* (a card as a page asks) | "Ask me when a page wants my location" |
| Windows pages open in Pi's browser on the phone (sign-in popups) | **Pi's browser › Windows pages open**: *Allow* (a tab in front, the default), *Ask* (a card first), *Off* | "Ask me before a page opens a window" |
| **Wiki** search by meaning | **Wiki** (or *Wiki settings* from the search launcher) **› Search by meaning**: pick an OpenRouter embedding model, such as `openai/text-embedding-3-small`. Off means keyword search only | "Set the wiki embedding model to openai/text-embedding-3-small" |
| **Wiki** search ranked by Jev | **Wiki › Rank with Jev**: a Jev model OpenRouter offers (`typesafe/jev-1.14` by default when OpenRouter is signed in), or *Off* for the search's own order | "Rank the wiki search with jev-1.13", "turn off Jev ranking for the wiki" |
| Wiki capture and prompt context | **Wiki**: minutes idle before a session is captured, the model that writes captures (picked as a session's model is: every account with its plan figures, so one at its limit shows before you pick it, and *The default model for new sessions*), tokens of wiki in each prompt, lint options | "Capture idle sessions after 30 minutes", "use claude-haiku for wiki captures" |
| Web search | **Web access**: a provider, and its key (typed there or kept in Secrets; DeepSeek's is the DeepSeek API key in **Providers › DeepSeek**) | "Switch web search to exa". The key itself is yours to type |
| The design system Pi designs with | **Design system**: search, pick one, or *None* | "Design in the Stripe style from now on", "No default design system" |
| The model `image_generate` makes images with | **Images**: *Automatic*, *ChatGPT Images* (ChatGPT picks the model and quality), an OpenRouter image model (with its price), or your provider's model marked *Makes images* | "Make images with Nano Banana from now on", "Use ChatGPT Images for this one" |
| API keys and tokens | **Secrets**. Pi asks for a missing one with a hidden field on a card, never in the chat | Pi can ask for one, change a secret's flags, or delete one. You type the value |
| Other computers | **SSH keys**, then **Machines** (**Install tools** there adds OfficeCLI, ripgrep, fd, Chrome, Computer use, Computer use driver, ffmpeg, HyperFrames, TLC) | Yes for renaming, installing tools, ports, or removing; replacing a changed host key on a card (`machine_rekey`). Accepting a new machine's host key is yours |
| Extensions (Projects, Wiki, Pi's browser, Design & video, Formal checks, Extension builder, …) | **Extensions** | "Turn on Projects", "Turn off Design & video" |
| Spend and limits | **Spend** | "Limit this session to $5" |
| When sessions compact by themselves | **Menu › Compact context**, for this session or every session | "Compact this session at 60%" |
| Compacting while a session waits (`compact_self`, the reminder's share, before the cache expires, a cold subagent before new work) | **Menu › Compact context** | "Compact waiting sessions before their cache expires" |
| Total Recall after a compaction, and recall across providers | **Menu › Compact context** › After compacting | "Turn off recall across providers" |
| How long the prompt cache lasts (5 minutes or 1 hour) | **Menu › Compact context**, for this session or every session | "Give this session the 1-hour prompt cache" |
| Keeping the 5-minute cache warm while a tool runs, and for subscription accounts | **Menu › Compact context** | "Turn off the cache keeper", "Don't warm subscription accounts" |
| What of the wiki, secrets and skills goes into the prompt | **Menu › Compact context** | "Put the wiki's index back in this session's prompt" |
| Other devices and people | **Access** (Tailscale), **People** (devices, invites, recovery code) | Yes for listing devices, signing one or all out, or changing a person's role. The recovery code is yours |
| Push notifications in a browser | **Notifications**: Turn on, Send a test, Remove another browser's | No: a browser asks you itself, on that device |
| Notifications, screen off, backup | **This phone** | Yes for making a backup. Restoring one is yours |
| The app's language (Auto, English, 简体中文, Tiếng Việt) | **Appearance › Language**, kept with you on every device | "Switch my app to Chinese", "Switch my app to Vietnamese" |
| Appearance, dictation language | **Appearance** and **Dictation**, per browser tab | Only the theme new browsers start with ("make lantern the default theme") |
| The mic button in the message box (off by default) | **Dictation**, kept with you on every device | "Show the mic button in my message box" |
| The side key's assistant | **Assistant**: where your words go, whether they wait for Send, whether the app you were in is noted | "Make the assistant send by itself". Picking pi as the phone's assistant is yours, in Android's settings |
| Voice calls and Codex dictation | **Voice** (and **Dictation**'s engine): live and dictation model, voice, language, noise reduction, how soon hands-free answers, who thinks, turn-taking, progress, reader, daily minutes; a session's voice mode in its model menu | "Use gpt-realtime-mini for voice", "Let Codex listen to the mic", "Check the voice models", "I'm on speakerphone in a noisy room", "Let me tap to talk", "Mute the mic after 10 quiet seconds", "Only hear me when I talk loud and close". Models, voice and language are checked with OpenAI first |
| App updates | **Check for app updates**. New builds also offer themselves in an update sheet. Tap **Install** | No |

What stays yours: typing secrets and passwords, signing in to providers and GitHub, the recovery code, accepting a
machine's host key, restoring a backup, and turning on plan mode. Pi says so and tells you where to do it.

<p align="center"><img src="images/phone-menu.png" width="250" alt="The session menu's App group: Appearance, Default model, Providers, GitHub, Machines, Web access, Pi's browser, …"></p>

