# Upstreams

- pi-pocket: https://github.com/TannerMidd/pi-pocket at `e5456a832d47e7154faf04320dd7602ae5051bf7` (MIT, see
  `LICENSE-pi-pocket`). `src/server/`, `web/`, `test/`, `types/` started from this commit, then cut down
  (DESIGN.md section 3).
- pi-termux-mobile: https://github.com/badlogic/pi-termux-mobile at `a36765b88081d0b2728315311f918756283475ba`.
  `android/`, `scripts/package-rootfs.ts` (ported from `package-rootfs.py`) and the APK workflow started from it.
- T3 Code: https://github.com/pingdotgg/t3code at `4b9f2a628` (MIT, Copyright (c) Ping). Inline artifacts (PP-255)
  follow its visual replies (`packages/shared/src/htmlRender.ts`, `apps/server/src/mcp/toolkits/html/tools.ts`,
  `apps/web/src/components/chat/HtmlRenderFrame.tsx`, `files/BrowserDocumentFrame.tsx`): the bootstrap's shape (theme
  in a `#pi-theme=` fragment (T3's `#t3-theme=`) then in messages, a default dark and light sheet, a base sheet with an 8 px gutter, height
  by ResizeObserver from the html element, links posted to the host), shadcn/ui's variable names, local images by
  absolute path embedded and checked by their bytes, the 512 KB limit, zoom and full screen. Rewritten, not copied:
  `src/server/inline-artifact.ts`, `web/page-theme.js`, `web/inline-artifact.js`. Not taken: `html_preview`'s own
  headless Chrome (the phone's renderer checks it), the measured `heights` table and the agent's height (the frame fits
  the live page), MCP Apps' bridge names, keyboard shortcut forwarding, `scrollIntoView` containment, the image viewer.

## Taken from pi-pocket since (PP-63)

The base stays `e5456a8`: later commits are taken one by one, by the owner's choice (2026-10-21), and listed here. The
rest of 0.15.0–0.19.0 (extensions hub, MCP, gallery, billing, LANCET, iPhone, nix, panels and slots, Simplified
Technical English, memory rules, linked-session limits, corners, the providers' columns, the base prompt's commit rule)
is skipped on purpose.

- Fixes (PP-64): b24d44c (`!` output without escape codes), 24f488f, 32b28cd, 3acdbce (a held session row), 29a1953 (New
  session here; the picker opens in the session's folder), 6856e07 (a message sent again takes the session's model).
- Interrupt (PP-65): 1923035, c40be26, ead0b3d, 9b68685, and the composer part of 2af63f9 (Queue stays chosen; not its
  slots). Model names (cab7322, fc705ad) are PiP's only: nothing to take.
- Subagent tiles (PP-66): 638e8f5, 242bbbf, with upstream's test/peeks.test.ts back (it was cut at the fork and runs).
- Speed (PP-68): 11d7e9f, 120a4ec, a82ed70, f3af788 (live Markdown, block by block; the session list and rail not drawn
  again for a view-only change), f1fdb02, 0ae752c (the message Pi writes sent as what changed), 4dc9a43 (the session list
  only when it changed), 9bff1b9, c1095e0, b2af3bd (compression, ETag and 304, modulepreload links: relative here, for a
  shared space's <base>), cfe0ddc (a new document base every 64 changes: done by hand for pi-phone's documents, those in
  docs.ts and its own in para-capture.ts, interviews.ts and openui.ts), e4bc3a4 (Changes reads only new entries; editFacts
  keeps pi-phone codemode's `args` path).
- Web speed from 0.21.0 (PP-133, by nohj). #139 (merge 52c7eb8), opening a session: 2e9b153, 8e1bba3 (with pi-pocket's
  `jumping` guard, which pi-phone lacked, so a jump is not pulled back down), d137e2e, 53f0379, 669a7a1, bda7809, 7dfab21,
  4bb8e21, 1e38d48 (the app's own DOMPurify; `rich.js` keeps the global one), 417bff6, 6e87d03, 930853b, 1988f67,
  2a485d3, 8012abb (History keyed on the history alone: pi-phone's has no `loadEarlier`), 94b87b3, test/open-fast-ui.
  Skipped: 0222db3 (pi-phone has no wide code blocks), 532e538 (no `slots.js`), ceb1881 and d492ce5 (PiP and font tests
  pi-phone does not have). #138 (merge ac7332f), Back to the list: 5794030 (hello's `former`, `sessionGroups` and `usage`
  kept too), 47b35fc, 6c89ea1, 55b01d5 (no badge in pi-phone), 3c6fa73, f957a3d and d782be6 (pi-phone's rows: folder
  groups, settled, a second tick while one works), 216fcf7, 8dbc20f, cfe9932 for the session list only (the rail keeps
  `apartFromViews`: its extension and peek buttons read keys of their own), 848bf3e and c6c9662's tests. Skipped: b68f775
  (PiP), the session-list-extensions test (pi-phone has no session chips). `scripts/bench-open.ts` measures both.
- Wait out provider limits from 0.21.0 (PP-135): a5909b7 (feat/rate-limit-wait), 2795c40 (gate review), cd69115 (the
  named Claude and ChatGPT windows, #128 by @piromagnus), 01a6381 and the limit parts of 83acd94, 4314fee (the vital
  tests, ported), 45982fb (ChatGPT Business admin caps fail fast). Rewritten by hand into `limits.ts`, `limit-gate.ts`
  and pi-phone's views; pi-phone adds the usage bars as a source of the reset, the account card (Wait or Move), the
  team server's pass-through, and the notice as a phone event and web push. Not taken: pi-pocket's push kinds and
  `alerts.ts` (pi-phone's phone events instead), PiP's summaries, the theme surface docs.
- Extension points for people's values from 0.22.0 (PP-167): 46d7353 and 8fe0121, with the hidden-value parts of the
  review fixes cdef41e and c5d649f (a message's `@` files, subagents, the `!` refusal, the provider's 5 s and its
  abort listener). Ported: `hidden.ts` (`HiddenValues`, `CommandEnvs`, the stream), `ask` and `checkValues` from
  `extension-points.ts`, `host.hide`, `host.commandEnv`, `host.ask` with their types, the ask card (`AskCard`, its
  CSS with pi-phone's `--hair`), `decided`, the live line's "Waiting for your answer", and tests adapted from
  `test/extension-points.test.ts`. Differs: hidden values go through pi-phone's own Secrets redaction
  (`Secrets.redact/guard` given a session, the secrets extension's `afterTool`), not a core hook and `wrapEnv`, which
  pi-phone keeps beside its native Secrets and Pi's browser sign-in cards; the ask is approval form `{ type: "ask" }`
  answered by `POST /api/asks/<id>` (pi-pocket: any `form`, through `POST /api/approvals/<id>` with `values`); the
  phone hears "Pi asks you: …" as a phone event, not `alerts.ts`; what the caller sets in a command's env wins over a
  provider. Not taken: `host.browser` (pi-phone's browser is its own), `types/pocket.d.ts` and the docs
  (`docs/extensions/people-values.md`, `reference/host.md`: pi-phone has neither), the peek tile change (pi-phone's
  tiles already open any card with a form).
- Drop-ins (PP-171): pi-pocket's drop-in folder is wired again (`prepareDropInFolder`, as its `app.ts` does; not
  `linkTypes`, as pi-phone has no `types/pocket.d.ts`). Differs: pi-phone refuses a drop-in that adds nothing, saying
  which host members it looked for that pi-phone lacks, and lists refusals and file-name clashes in the Extensions
  sheet; its built-in tool list is pi-phone's own. The gallery stays out. Test fixtures: picassio's
  pi-pocket-secrets (f69dce8), pi-pocket-browser-sign-in (82b838b) and pi-pocket-browser-runs (ee9fcdf), unchanged,
  with their licenses (`test/fixtures/gallery/`); since Pi 1.5 (PP-378) their tool schemas use pi-schema.
- Pi 1.5 from 0.28.0 (PP-378, pi-pocket's release/0.28.0 of 2026-11-02): 8d9193a (packages to 1.5.0, pi-schema
  added; pi-phone pins `ws` to 8.21.0, chord 1.5's peer), 714b247 (tool schemas with pi-schema, `tool-schema.ts`'s
  `literal` and `record`; ported by a codemod over pi-phone's own tools, with `literal` for numbers too), 25bd905
  (`onReport` gets a report, `interrupted` runs fail, a compaction's `trigger`; pi-phone's codemode needed no hook
  change), 27ab7ce (one-call watch listeners, `observeCommits`, `watchTaskGraph`), 0b85e98 and ca9fe5a (a room keeps
  the active transcript from `Conversation.context()`; the voice call follows the view's window), 297d024 (a big image
  may go as JPEG), f0c9222 and 0aeb95b (the data is one way: README and DESIGN.md). Not taken: bd03d97 and 21a0bc2
  (drop-ins get TypeBox's `Type` and `StringEnum` on pi-ai through a compat module): the owner's decision of
  2026-11-03 keeps one way, so pi-phone refuses a TypeBox drop-in instead (`typeBoxUse` in `reload.ts`); 977a1e7
  (PiP's artifact schema): pi-phone has no PiP.
- Codemode's Only mode and the prompt budget from 0.27/0.28 (PP-379): f6fd8e8 (the mode, the `wraps` getter,
  `host.toolNames`, a subagent given a script-only tool gets codemode), da646ed (Only hides every tool but the declared
  few, the waiting ones too), c9eb90c (the tools whose cards read their call stay declared: pi-phone's list, as it has
  no ask or memory), 9181570 (the guide: a tool the prompt names is called from a script), eec05c5 (its test), 47a9e57
  (plan mode reads `agent.callable` too), 838f43a and de6d0c1 (what Only covers: pi-phone has no tool search of its own,
  so in Only mode tool_search is hidden with its note and scripts use `searchTools()`), ca33f6b (a section looks in
  `callable` too: pi-phone has no section that checks for a tool, so only the Extension builder's reference says it);
  c3ad1d7 and d623bff (the budget test: pi-phone's measured part, 95,269 characters, became 83,695 once its codemode
  section stopped repeating every tool, and the limit is 85,000). Differs: the mode is a pi-phone setting
  (`codemode.mode`, Menu › Compact context), not an extension setting, and the codemode extension is Pi Durable's tool
  with pi-phone's section. Not taken: adeb991 (a guard for a live reload before the host has `toolNames`: pi-phone's
  built-in modules do not reload live), 35ac7c8 and the texts of d623bff (pocket's own sections and tools; pi-phone's
  differ).
- A stopped call does nothing (PP-649, from pi-pocket 0.34.0 by Tanner Middleton: #580 f73899f7, #584 9190d77a and
  478b5afd): the lost-access Stop aborts at once (pi-phone: `#cancelRevoked` starts the run stops before its scan,
  `stopFor` asks for the abort right after the queue's keep), and a check for a stop right before a tool writes outside
  its call's commit, as upstream's `throwIfAborted()` (pi-phone: `stopped.ts` in `schedule` and the session and group
  tools; upstream's tools there, memory, watch_pr, Antigravity, Gondolin, have no counterpart, and pi-phone's
  `watch_ci` and `artifact` write through the call's own commit). Tests after upstream's `access-revoke-window` and
  `tool-abort`.
- Sessions an extension starts from 0.28.0 (PP-380): 4886743, 0abf34e, a4ef5cf, 51ca85a, 7e11259, 65030c7, 794133a,
  18f31e0, 7ce5424 and a962d17 as `extension-sessions.ts` (one key one session, keys apart, a repeat for the first
  call's person, a refused first message makes nothing, thinking lowered, records pruned, the race's message sent
  once) and the tests of `test/extension-sessions.test.ts`. Differs: pi-phone has no pi-pocket `linkedSessions` or its
  calls document, so the records are in `ExtensionSessionCallsDoc`; `Commands.createSession` gained `model`,
  `thinkingLevel` and `init`; `host.sessions` was pi-phone's session tools, so their `start` (Pi's session_start) is
  now `startLinked`; the docs are the Extension builder's `server-part.md`. Not taken: 7fb3337 (PiP's test: pi-phone
  has no PiP), 0cef8d4 (pocket's version marks and docs site), the `types/pocket.d.ts` and docs-site parts.
- Agents in their person's language from 0.28.0 (PP-354): merge 6709a10 (d01a97b) as three lines of pi-phone's prompt
  (the subagents and sessions guides, and the guidelines for a `[via session …]` message): pi-phone never had pocket's
  ASD-STE100 rules for agent messages, so nothing is replaced; agent-teams and linked sessions are pocket's, not here.
  Not taken: merge 36d33c7 (2628427d, `pip.md`'s language: PiP), and the PiP parts of d01a97b.
- `host.roleOf` from 0.27 (PP-343): merge 1023cf5 (d2454d6), its `roleOf` and test (as a drop-in's route). Not taken:
  `snapshot().scroll` of `host.browser`, which pi-phone does not have; `types/pocket.d.ts` and the docs (the Extension
  builder's `server-part.md` instead).
- A session waiting on its linked sessions from 0.28.0 (PP-337): merge 040e2fc (7141664), `atWork` and `linkedAtWork`
  for the row's square and `data-state`, with a test in `linked-sessions-ui.test.ts`. The Priority tab's Working group
  came with Priority (PP-346): a session waiting on its linked sessions at work is in Working.
- A linked session's message as an agent's card from 0.28.0 (PP-352): merge 35fc9eb (1030306), as `LinkedMessage` for
  pi-phone's `[via session #N “title”]` marker, on the app's report card with three small rules (no new theme parts),
  the name from the session list, and its row deps. Not taken: `LinkedSessionPeersDoc` and `linkedPeers` (pi-phone's
  marker has the session's id; the list says whether this person can see it), pocket's own card styles.
- A subagent's own spend from 0.28.0 (PP-339): merge 5fa8872 (5655371), `conversationSpent` and its test, as it was.
- Reply to a passage (PP-345): #204 (merge 9f6c06fc: 50ee710), #209 (merge 7c064d81: cb1b142), and from
  release/0.28.0 da1b81a and 64e5abe (the button's look, inside the scrolling area). Differs: the switch is kept with
  the person (`User.appearance`, setting `appearance.quoteReply`), not per browser, so Pi can change it; on a touch
  screen the button docks at the conversation's edge, clear of Android's selection toolbar, not under the selection;
  sizes on the 4 px grid. Not taken: f36e6b5 (math quoted as TeX): pi-phone's math has no `data-tex`.
- Several quotes in one message (PP-576): #306 by @vitalNohj (merge 741eb7ae: 5d3fe18, ee2c8ac), with Tanner
  Middleton's follow-ups 54ab5bb and 82acdf3. Taken: its Separate look as pi-phone's only one (a strip per Reply over
  the box, × on each, Clear quotes with more than one, kept over a reload with the draft, every passage quoted first in
  order) and `withQuotes`. Differs: the same passage twice is quoted once; a send drops only the quotes that went;
  the stack is one line a strip and scrolls past three (a phone's height); the conversation shows the leading quotes
  (`splitQuotes`), not quotes anywhere in the words. Not taken: quotes as pieces in the textarea (`quote-box.js`,
  `insertQuote`, `messageText`, the Fade, Tint and Ghost looks and Appearance's choice of look), and so 54ab5bb and
  82acdf3, which fix those pieces.
- A read's picture once (PP-341): #191 (merge c57e0d24: 975d9fc), with its UI test widened to 390 px and to a call
  that brings a new picture (`fetch_content`); pi-phone's screenshot tools (`screenshot`, `browser_screenshot`,
  `phone_screenshot`, `computer_screenshot`) bring new pictures, so they stay under the line.
- Code in people's messages (PP-351): #201 (merge 9a1be60e) and #200's commits on release/0.28.0: 19d1aba, 96731d5
  (its UI test, widened to 390 px and a quoted reply). Differs: sizes as pi-phone's `.md code` and `.md pre` (13 px, on
  the 4 px grid), not em.
- Edit a queued message (PP-344): #194 (merge 47814d25: 9a2ac92), its server test in `test/edit-queued.test.ts`.
  Differs: pi-phone's queue row has only Withdraw (no move to Steer, Queue or Interrupt), so Edit is a word before it;
  the sender comes from the submission's request id, not `attribution.submitter`; files map to the session's uploads
  by name (on a machine too); and Pi gets `session_unsend` for what `session_send` queued.
- A shown file read again, a subagent's model in the top bar (PP-340): merge 61af2c78 (bbb9dfe, #187 and #185), its
  tests with screenshots; padding on the 4 px grid.
- The boot screen's failure (PP-342): merge 8b68d1d0 (35c340c, #249): `index.html`'s watcher (for `app.js`, relative
  as pi-phone's page names it), the `.boot.failed` CSS, and its UI test (a blocked and a throwing module, at 390 and
  1280 px). Differs: the words in the person's language. Not taken: the `fingerprint.js` to `text-hash.js` rename
  (pi-phone has neither).
- Archiving with repeating schedules (PP-338): merge 07e8a77d (46d4c91, #215), its tests. Differs: the sheet's mark is
  a StateTag; `session_archive` (pi-phone's own tool) says it too.
- Profile pictures (PP-353): #205 (merge 7ab0c4bf: a44168e, fc5cdb2) and cf0bd65 (the app's data folder), with
  `avatars.test.ts` and a UI test at 390 and 1280 px. Differs: the picture's address is relative (`api/avatar/…`, for a
  shared space's <base>); the server checks the size itself too; Pi gets `people.photo`; the words through `t()`;
  spacing on the 4 px grid. Not taken: `docs/map.md` (pi-phone has none).
- Skipped by the owner (2026-11-03): #199, fast session switching (merge fe51bac and its fixes 70f629a, e4d6626):
  ported and measured with `scripts/bench-open.ts` (PP-356), it made no measurable gain on the phone, where the
  server is the app's own; and #206, session tabs (merge df7f5a2): the list, the launcher and the rail's 1-9 already
  switch sessions.
- Priority from 0.27 (PP-346): merge 89a377f (e45df85, 931d6c8, 3602a3a, 5dc87dd, 5cb3fa0), the session list's
  `approval`, `failure` and `failedAgents`, `seenSnapshot`/`restoreSeen`, `setChatReadAt`; and from 910f8ae/576dd8a
  only that a call with a card (pocket's `form`) is declined or opened, not allowed, in the row. Differs: Priority is a
  scope of pi-phone's picker, not a tab; the call's row uses pi-phone's `PeekApproval`; a person's
  `sessions.listOpens` picks what the list opens on. Not taken: the Show N more cut, opening a call in place with focus
  and keyboard order, the theme-surface parts and docs, pocket's tabs and their sliding marker (pi-phone has none), and
  the ask extension of 910f8ae (pi-phone's `host.ask` came with PP-167).
- All artifacts from 0.28 (PP-349): 4a8dbaa (merge b16699b, #237 by @Haichiu) and 537580d (from 8370618's fixes; the
  b4 web fixes of 5510f8c hold nothing for it). Differs: no `kind` or `group` (pi-phone's artifacts have neither), Keep
  as a page in each row, a grid icon on the rail (kept pages use the artifact icon), `artifacts_list` for Pi, and an
  unreadable session fails the list rather than being skipped (no fallbacks).
- Favorite models from 0.28 (PP-350): merge be25a47 (#169 by @piromagnus: 67b1618, 293b293, cbf06e8), the picker's
  Favorites filter and the star's sort. Differs: stars are kept per person on the server (not per browser), with a
  setting and the models tool; Providers lists every model with a star (pi-phone's subagent models live in Menu ›
  Subagents, PP-281). Not taken: the full-height model library pane, its Allowed filter and legend (the subagent
  models list is not in Providers here), and sign-in-ui.test.ts's library parts.
- Running now board from 0.28 (PP-355): the server of merge 9ede945 (#232 by @vitalNohj: 0ad8052's `runningBoard`,
  `since`, `Schedules.held`, `when.ts`'s formatter per zone; a15227c's schedule tasks out of Now; 3479406's kept times),
  and from 5510f8c 6b8a476 (elapsed times and countdowns tick between answers) and 3f2e9b2 (a held schedule is
  cancelled at its time). The web part is rewritten into pi-phone's Running now sheet: sessions at work, then a
  timeline of the schedules and their list. Not taken: `running-board.js` as a board in the conversation's place, its
  session matrix, phone filters, zone names, run bars with their message on hover (the message is a row here), Stop
  pills, and the theme-surface parts.
- Faster image sends from 0.28 (PP-347): the server part of merge 6698f16 (#236 by @vitalNohj: a02496d's
  `model-images.ts` and the upload route, 5309a1c's test), with images made one at a time (as pocket's HEIC fix 84c1b8b
  does for its photos, and pi-phone's image guard for requests). Not taken here: a02496d's composer (attachments kept
  across reloads, the box dimmed while sending), to stay out of the composer work done beside this port.
- HEIC from 0.28 (PP-348): merge 6f14fc3 (6d63c68, 800ef9a, 84c1b8b, 85de3e0, 391a4b6, a0ea49d, 3d98a48) with its
  fixture `test/fixtures/photo.heic`: `heic.ts`, `heic-worker.ts`, the note on the attachment's line, `uploadMime`,
  the chip's fallback and the transcript's attachment pattern. heic-convert pinned to 2.1.0 (libheif-js 1.23.5).
  Differs: 50 million pixels at most (pocket 64), images made one at a time (pocket two), no file stamps (an upload's
  path is unique); pocket's `pip.js` part (no PiP here).
- 0.28's small fixes (PP-381): 27b3456 and c837893 (a watch reloads tabs and modules only for a real change: a
  file's inode, size and time), cd013d5 (a folder the server cannot read is a 403). Not taken: pocket's
  OpenAI-compatible endpoints (703df0d, 6c01dcb, 4c0a3e7, 13249dc..b00536d, 57460c1, 96fd426): pi-phone's own custom
  providers (PP-248, `custom-providers.ts`) already do it, and better here (the key in Secrets, never in a file;
  headers, per-model context, output, images and reasoning; a tool for Pi): one way, pi-phone's. ef24777 (Home's menu
  button): pi-phone's rail has the menu on every screen, a session open or not. ca9fe5a, 0b85e98, 27ab7ce: ported
  with Pi 1.5 (PP-378). 0457d2f (Tailscale Serve's launcher): pi-phone has no launcher or serve mode.
- Big Pi sessions from 0.28 (PP-486): merge 3e8e77cd (#261 by @vitalNohj: 3b776227, continue big ones whole, preview
  from the end of the file), with its two tests. Taken: no 32 MB limit, `linesFromEnd` and the preview from the file's
  end (`readPiTail`), the preview's facts from the list. Differs: the phone never holds a session whole (pocket reads
  every entry into memory, then writes one commit): a first read keeps only numbers for each entry (`PiIndexer`), a
  second reads the branch again and writes commits of 8 MB; the list is pi-phone's own (Pi's `listAll` keeps every
  session's whole text; here a search looks through a session's first megabyte of text); uploads and a machine's copy
  are written as they come; continuing checks the file's folder instead of reading the list.
- Pi 1.5.2 (PP-510): 85ed5da3 (packages to 1.5.2, pi-ai reports Claude Code 2.1.322; chord's `Context` and `copyJson`
  from its subpaths) and e8d2b314 (a shaped call sends its whole request, as Pi 1.5.1 continues Anthropic conversations
  as threads). Differs: pi-phone has no `anthropic-shape.ts` or request shapers (its cache keeper came later, PP-209); its billing patch
  (`claude-billing.ts`, the team server's `team-accounts.ts`) sets `disableContinuation`, and its version is the phone
  setting, raised to 2.1.322 when older. React and react-dom go to 19.3.0, chord 1.5.2's peer.
- Pi 1.8.0 (PP-562, from pi-pocket 0.30.0 and 0.31.0, Tanner Middleton): fbad1090 (packages to 1.6.0; a tool slot's
  `waiting` and `sleeping` statuses, `projection.ts`), 9f6c413e and fc482f10 (1.7.0: tagged hook answers, wraps and
  parks; `submit(tx)` became `admit(tx)`), 10c60bcc (provider usage kept across restarts, `provider-usage.json`; drops
  old and reset figures, forgets on sign-out). Differs: pi-phone goes on to 1.8.0 (the owner's decision of 2026-12-04),
  whose schema-3 migration gets the safety copy `pocket.sqlite.before-pi-1.8` and a starting screen with each step
  (`startup-step.ts`); a restore takes archives as large as the data (streamed, room checked). pi-phone calls no
  `submit(tx)`, so nothing was renamed; its scripts call tools through Pi Durable's own codemode, whose nested calls
  park as tasks, so upstream's `parked()` guard (their codemode runs tools in process) is not needed; the alias
  `runEndTask` for drop-ins is not kept (the owner has none; one way, as with TypeBox). The usage port applies to
  pi-phone's `UsageLimits` (`usage-limits.ts`: the plan figures each provider's endpoint gives), not pocket's
  header-based `UsageStore`; its `REFRESHABLE_SUBSCRIPTIONS` change has no counterpart here. Antigravity keeps
  pi-ai 1.5's finish-reason mapping as `stopReasonOf`.
- Pi 1.10.0 (PP-645, from pi-pocket 0.34.0's #589 eca0978f, Tanner Middleton): packages to 1.10.0 (pi-env too), and
  the Google AI Ultra plan out of Pi's model runtime (`pi-only-providers.ts`: its sign-in and log-out refused, an
  OpenAI-compatible provider cannot take its id, the Providers sheet says why with no button). Differs: the runtime of
  the team server's accounts (`team-accounts.ts`) leaves it out too, and the sheet's words are in `t()`. Pi 1.10 keeps
  schema 3 but stores `pi.live` at version 4 as it writes it, which Pi 1.8 cannot read: upstream only tells people to
  back up; pi-phone makes its safety copy `pocket.sqlite.before-pi-1.10` when every `pi.live` is older
  (`storage-upgrade.ts`). Pi 1.9's codemode budget of 0 would list no tool in Only mode's section: pi-phone keeps its
  own 3,000 tokens (`extensions/codemode.ts`). Not taken: the CE-01 test (pi-phone has no `context-integrity` test).
- Pi 1.11.0 (PP-684, Pi's own release of 2026-12-21, before pi-pocket took it): packages to 1.11.0 (pi-env too). Taken:
  Claude Opus 5.6 and Sonnet 5.6 (pi-ai's catalog), `directCallError`'s words for a tool only scripts reach (in
  `extensions/codemode.ts`'s `afterTool`, as Pi Durable's `scriptOnlyHint`: pi-phone builds codemode from
  `createCodemodeTool`, not `createCodemodeExtension`), `models.json`'s decision and image entries (Settings › Providers;
  image_generate through `ModelRuntime.generateImages`), `ModelRuntime.dispose` (the app's runtime at close, the team
  server's at its stop, the check runtimes at once). Differs: a rarer tool not loaded keeps pi-phone's tool_search answer
  in On mode (`deferred-tools.ts`); the wiki's schemas lose TypeBox 1's `"~optional"`. Not taken: Radius as the default
  model and its `(sub)`/`(payg)` label (Pi's terminal footer), the TUI's rendering, editor and Markdown link changes,
  Jev on Pi's decision models (pi-phone's Jev is OpenRouter's decisions route with `noul` questions, which Pi's
  `classify` does not have: the owner's to decide).
- Compaction keeps the end of long tool results (PP-650, from pi-pocket 0.33.1's #524 by Tanner Middleton, its
  `session-compact.ts`): the summarize call found by its telemetry span (`pi.durable.phase`, `pi.compaction`,
  `summarize`) and the range read again at the checkpoint's `tail`, as upstream; a long result keeps its start and end
  (2,400 characters, an error 3,000 with two thirds for the end), upstream's first pass. Differs: Pi Durable's prompt,
  lifecycle and serializer stay, only the `<conversation>` block's long tool results change (`compaction-tail.ts`),
  checked against Pi Durable's own serialization first. Not taken: upstream's serializer and prompt (budget passes,
  bounded fences and arguments, tool names and status), citations and Total Recall.
- Total Recall (PP-651, from pi-pocket 0.34.0's #547 (2b0319b9, 0c02d5ba, dc9df79b, aaebc1cd, dad7f88b, f343d940, 52d5c648),
  #550 (8cfcad78: 6fa9efb9 on by default, 728381f3), #551 (3dbb9174: 2087ddf6 an empty page that stopped early names
  the next call, f5cc51d6 a hit far in says where to read and the neighbors give way, e5a6611e, a7d7c1f4, 9af08495),
  #570 (4bfc70f7: with citations off none are kept, nor read from the earlier summary) and #573 (4f614363, 771d9902: a
  small read keeps its footer), by Tanner Middleton): `transcript_search`, `transcript_read`, their limits (12 hits,
  8000 characters, 6 calls and 28 000 characters a run), the citation rules and their check (`compaction-citations.ts`
  from `compaction-evidence.ts`), on by default with recall across providers allowed (the owner's choice, 2026-12-13).
  Differs: words come from pi-phone's FTS5 index (PP-588), a substring scans as upstream; the range is Pi Durable's
  lineage and head markers, not upstream's recall index of controls; citations are checked in compaction-tail's wrapper
  of Pi Durable's request; the tools wait for tool_search until the first compaction offers them; subagents recall their
  own history; a far e#id opens a sheet of the messages around it. Not taken: the per-point anchors and History index
  footer, clipped marks in the summary, PiP, the extension settings sheet (pi-phone's switches are in Menu › Compact
  context), 8280fe39 and ec23a41d (read-only history controls shared with worktree sessions).
- Sleeping work wakes after a suspend (PP-647, from pi-pocket 0.34.0's #561 by Tanner Middleton: 55df9a52, 7c2bfabf,
  5fd8fcaf): `onWake`, `#armWake`, `#resumeHarness`, `#watchClock` and `clockCheckMs` as upstream's, and its
  `test/schedules-clock.test.ts`. Differs: the start-up test delays pi-phone's own start work (`upgradeModels`), as
  pi-phone has no PiP to tune; a jump is logged.
- The app's own secrets (PP-563, from pi-pocket 0.29): #308 e79a61f4 by @0xSamman (the owner token, the push private
  key and the keys in Pi's `auth.json` hidden in every session; Pi's tools kept from their files), ecc77ef8 by
  @0xSamman and 944f5e2c by Tanner Middleton (a stream holds back only what could start a value, found by its first
  characters: `Starts` and `safeCut` as upstream's). `authSecrets`, the labels and the 200 old values kept are
  upstream's; `core-secrets.ts` is a smaller `CoreSecrets`. Differs: the files are pi-phone's (`config.json`,
  `web-push.json`, `~/.pi/agent/auth.json`), and each is read whole at each sync (small; a token refreshed at the same
  length in the same tick passes a size-and-time check). The guard is pi-phone's key-store guard (`keyStoreRefusal`,
  PP-218) with those files added, `$HOME` spellings, and a file named in a command that names its folder; not
  upstream's shell reader (5f2a0e22, e9ad4635, 1a1036fc: globs, links, a folder searched), nor its `.env` rule (a
  project's `.env` is the owner's to show Pi), nor settings marked secret (92bdb11a: pi-phone has no module settings
  of that kind).
- Keys found by their shape (PP-578, T11, from pi-pocket 0.32: `src/server/secret-scan.ts`, f97a4816 and d7c28656 by
  Tanner Middleton). Taken: the rules (GitHub, Anthropic, OpenAI, Stripe live, Slack, AWS, Google, SendGrid, npm,
  PyPI, GitLab, Hugging Face, Discord, DigitalOcean, Linear, PEM private keys) and the placeholder checks (example
  words, masks, AWS's example key, one character over and over). Differs: upstream holds a relay's outbound reply
  when one matches (`findLikelySecret` gives a kind); pi-phone hides each match where it is (`findSecrets`,
  `hideSecrets`), in `Secrets.redact` and the stream, so people's messages, tool results, bash's output, phone events
  and push. Stricter for that: a match's random part needs letters and digits, a shape inside a longer word is not
  one, a PEM header counts only with a body (and the whole key is hidden, to its END or its last base64 line).
  pi-phone adds Claude's sign-in tokens (`oat`, `ort`), OpenAI's admin and legacy keys, OpenRouter, Google OAuth,
  Telegram bots, signed JWTs, the stream's hold-back (`secretTail`), and a `!` command holding one run as typed but stored and shown hidden. Not
  taken: upstream's NFKC and zero-width pass (it finds a key; a match in the cleaned text has no place to hide in
  the original), nor a card to save a found key in Secrets (upstream has none). Test: `test/secret-scan.test.ts`.
- Nothing vanishes around a Stop (PP-646, from pi-pocket 0.34.0 by Tanner Middleton: #556 2bb86a03, cf8387c7,
  02660202; #564 bf9582a3; #569 225ecdd1): the gate idea (`StopUnderway`, `afterStops`, a check in each admission's
  commit, a Stop's end when its run ended, the run's abort mark) and the tests' scenarios. Differs: pi-phone keeps the
  held queue in place (PP-567), so the gate is `stop-gate.ts` used by `Commands` (not upstream's `RunQueue`), and an
  Interrupt's own message goes through `#firstAhead`, not upstream's handoff task (`InterruptsDoc`). Not taken, as
  pi-phone has no counterpart: #565 (PiP), #566 (Agent Teams' stall warning), #557, #558 (Agent Teams' linked
  sessions), #578 (pi-phone's subagent courier already holds a report a spend limit's stop withdrew, PP-597), #563 and
  #567 (pi-pocket's background jobs), #568 ("Suggest lessons"; pi-phone's turn notes ask no
  annotator while a Stop holds a message back).
- New files stay inside a worktree (PP-599, S2, from pi-pocket 0.33: #521 8b463e71 by Tanner Middleton). Taken: each
  folder on the way is looked at without following links and made one at a time, a symbolic link (one that dangles
  too), a file or anything already in the place refuses the file, `..`, absolute paths and `.git` never pass, and the
  copy is `COPYFILE_EXCL`. Differs: pi-phone has no `.worktreeinclude`, so only `copyNewFiles` changed; one walk with
  `lstat` (`newFileDestination`) instead of upstream's probe and `realpath` per folder; a backslash is a name here
  (Linux), not refused; the files left out are not dropped silently: `createWorktree` returns them (`refused`), a
  warning notice names them and a fork's activity line counts them. `task_run`'s worktrees (`project-runs.ts`) copy
  no files and were not affected. F9 (git of worktrees behind a per-repository gate, #523 and #514) not taken: 4
  `task_run`s at once make their worktrees one at a time (one queue pump), and neither they (20 adds) nor 4 session
  worktrees at once (160 adds, 4 at a time) failed; the runs are in PP-599's comment. Test: `test/worktree-escape.test.ts` (links out by absolute path, by `..`,
  one level down, to a file outside, dangling; the guard's refusals).
- Push bound to its device (PP-564, from pi-pocket 0.31): the push part of 3c74dadb and ea1e2444 (Tanner Middleton):
  each subscription belongs to the sign-in that made it, a sign-out ends it, each push names its device, and the
  service worker's `currentDevice` check before it shows one. Differs: pi-phone binds to its own signed-in devices
  (`StoredDevice`, 6c305077) instead of pocket's push cookie and credential, so `WebPush.list()` drops a subscription
  whose device is gone, and no 409 retry (ea1e2444's re-binding) is needed; pi-phone's push is the owner's only. The
  requester checks and fork uploads of 3c74dadb are PP-577; its relay part is not taken (pi-phone has no relay).
- A custom provider's key only to its address (PP-482, from pi-pocket 0.28: the review fixes by Tanner Middleton to
  #255, OpenAI-compatible endpoints by @vitalNohj):
  13249dc8 (Find models sends the saved key only to the saved address), b00536de (a save with a new address needs
  the key again), a2c3a08e (a sign-in Pi keeps in `auth.json` counts), f44708ed and e8294733 (the old key goes before
  a move is saved, and comes back only for the address the file names), d95eeddd (a refused save keeps the key),
  eeb14210 (a models.json that is a link stays one).
  Rewritten for pi-phone's keys (Secrets, given to Pi as runtime keys): the move holds the provider out of
  `CustomProviders.sync` instead of moving `auth.json` entries, and a move with no key is refused while `auth.json`
  has one for the id; 3858eb9a as a check that the file did not change while the key went. Not needed: e7279b95
  (pi-phone serializes its writes and reads the file at each save), 89f99b02
  (pi-phone refuses to rewrite a models.json with comments, and says so only on a save).
- Linked sessions and inherited folders (PP-483, pi-pocket 9f892caa and 24d91712, Tanner Middleton; a follow-up to
  #173 by @piromagnus): checked, nothing to port. pi-phone never gives a new session the folder of the one it starts
  from (`session_start` needs a folder; a drop-in's `host.sessions.start` without one gets the app's default), and
  `createSession` refuses anyone invited to one session (teammates too) before any place is looked at; stop and
  archive go through `requireSee`. Upstream's tests are taken as `test/session-start-scope.test.ts`, which passes on
  the code before.
- Room for a summary (PP-566, F1, from pi-pocket 0.29: #307 a58fde47 and be7d9853 by John Ross, @jnyross):
  `summaryReserve` and its tests as upstream's; the "Run failed" line in the transcript as upstream's, with pi-phone's
  `Run failed: {why}` words. Differs: pi-phone read only Pi's general compaction values, so `compactionSettings` makes
  each model's entry from Pi's own resolution for that model, not from upstream's `compactionReader`; the push part
  (alerts.ts) is not needed, as pi-phone's failed runs (`FAILED_RUN`, a failed compaction is a `model_error`) already
  send the phone's `failed` event and web push; be7d9853 is PiP's only.
- Compaction settings worked out once (PP-596, F1, from pi-pocket 0.33: the compaction part of c09e0d31, #510 by
  Tanner Middleton): `compactionReader` gives the same result back while Pi's general values, its `compaction`
  settings and the model list stay the same, and the app keeps the model list 5 seconds (`#knownModels`), read again
  when the providers change or `Providers.#changed` says their models did, as upstream's `#modelCache`. Differs:
  pi-phone keeps `compactionSettings` (its own per-model resolution) under the reader. Measured on the devbox (1,669
  models, 3 turns of 40 tool rounds, 2,688 reads): models walked 4,486,272 times before, 1,669 after; CPU 89 to 131
  ms a tool round before, 33 to 46 after. Not taken: the linked-session sweep and `#readRunStart` of the same commit
  (pi-phone has neither).
- Interrupt and Stop keep the queue (PP-567, F2 and F2b, from pi-pocket 0.28.1–0.29: #299 a60b9594 by nohj,
  @vitalNohj, and 5da1c7e1, 53f1a942 by Tanner Middleton; #348 7db54865 by nohj). The behaviour is upstream's (the
  Interrupt answered first, the queue after it in order, reports kept; Stop holds people's messages until Send, Edit
  or ×; reports still go on Stop), done another way: pi-phone uses Pi Durable 1.8's `onAbort: "keep"` and leaves each
  message its own submission, instead of upstream's handoff task, `InterruptsDoc`, `HeldDoc` and copies sent again;
  so 5da1c7e1 (a handoff that sent nothing) and 7db54865 (a held message withdrawn while Send runs) have nothing to
  fix here: Send is one `continue` submission, and × is the queue's own withdraw. Not taken: PiP's Stop, which
  withdraws upstream (pi-phone has no PiP).
- A command quiet too long is stopped (PP-569, F6, from pi-pocket 0.30: #329 10961c67, 8845510a, d38f782f, fd3271a6
  by Tanner Middleton): `deadline.ts` (`withQuietLimit`, `quietMessage`, the monotonic clock) and its test, as
  upstream's. Differs: pi-phone has no Background tasks extension, so the limit is a setting of its own
  (`commandQuietMinutes`, Menu › Machines, `machines.commandQuiet`; choices 0, 5, 15, 30, 60, 120), not the
  extension's (d38f782f's "kept while the extension is off" has nothing to do here), and no background task's limit;
  the message names `timeout` only, as pi-phone has no background tool.
- Whose a provider failure is (PP-568, F3–F5, from pi-pocket 0.29–0.31): #347 8da38fdd and 1c55ab50 by nohj
  (@vitalNohj): a 5xx that is the conversation's own waits in its own request (`conversationFailure`, as upstream's
  `serverErrorHint` "request", and its tests' shapes); #370 ea549298 and fa2265f9 by @meydjer, 3709b4fa and
  1584cf20 by Tanner Middleton: a Fable limit is the model's, and an old account gate is dropped once on update;
  #405 4e4035c3 by Cong Hu: gateway and `vendor/model` usage limits are the model's (also for an old gateway gate,
  pi-phone's addition). Differs: no copy of a small 5xx body is read (the error text carries it here), the private
  wait is a backoff in the stream (`Waiter.own`), not a private gate with its own view; since PP-583 its live line
  and peek say it retries after a server error, and when (upstream shows it as a limit, 1c55ab50's part), and
  pi-phone's fixed wordings for restart and server errors are not taken.
- A subagent stuck at work (PP-570, F7, from pi-pocket 0.30: #329 e3aa23d1, eb847968, 0b86ac49, 1d788305, 9e815432
  by Tanner Middleton; #320 e683fb7c by Julian Rath, @julian-r): the stall watch task, `stall-facts.ts`
  (`progressOf`, `waitingOn`, `clock`), its messages and limits (30 min, 60 min, 2 stops), and status's activity part.
  Differs: pi-phone's status keeps its own short list (PP-515) and figures (PP-511) and adds the activity after them;
  the two times are the owner's settings since PP-583 (`subagents.stallNotice`, `subagents.stallStop`, as upstream's
  extension settings; maxStops stays 2), the owner hears through a
  session notice, not pocket's owner alert push; no classifier (0.31's 7c7a9b50), by time only, as the digest chose.
  Not taken: 512abf78 (Agent Teams' linked sessions: pi-phone has none), d8cfe2bd (queued messages in status),
  9e815432's cards in the warning color, and a person's Stop said as no failure (e3aa23d1's part).
- A repeat does not pile up (PP-571, F8, from pi-pocket 0.29: the schedules part of a58fde47 by John Ross, @jnyross;
  9983ea0f by Tanner Middleton): `#queued`, `#skip`, `sayWhatWasSkipped`, `sendingRequest` and the test, as upstream's;
  shown in the Schedules sheet, the Running now board and the tool's list. 81ca1479's task hand-off came with PP-574's
  pause.
- A repeat survives a spend limit (PP-596, F2, from pi-pocket 0.33: the schedules part of c7ed30fb, #513 by Tanner
  Middleton): a spend limit is told apart in `#stopped`, and a repeat it holds back skips that time instead of being
  cancelled, as upstream's; its test, adapted. Differs: the skip has its own count (`spendSkipped`, not upstream's
  `skipped`, which pi-phone shows as "its last message still waited") and goes through `sayWhatWasSkipped`'s counted
  line; the Running now board's held line says such a repeat is skipped, not cancelled.
- Schedules pause, run in a time window, and compact first (PP-574, T4, from pi-pocket 0.29–0.30: #303 2cca5517 and
  7546264c by nohj, @vitalNohj; 81ca1479; #324 64b30ca8, 5b1478d1, f23f6240 by Tanner Middleton; #342 0352a97d by
  @zahradil, with a0f2e896 and 65e1a5b6; 3ba2feaa's send in the commit that reads the schedule). Taken as upstream's:
  `Schedules.pause` with `#handOff` (a new task keeps the request id of the message the old one sent last),
  `ownedBy`/`own`, the paused task's long recheck sleep, cancel in one commit; windows in `when.ts` (`windowOn`,
  `nextInWindow`, `outsideWindow`, `every 30m between 9:00 and 17:00 on weekdays`); `#startCompaction` and `#compact`
  (the conversation's `keepRecentTokens` set to the last run's estimate, restored after, and by the abort), with
  their tests (`test/schedules-pause.test.ts`, `test/schedules-compact.test.ts`, the hand-off in
  `test/schedules-queue.test.ts`, the sheet in `test/schedules-ui.test.ts`). Differs: Pi's `schedule` tool also
  pauses and resumes (the owner asked), recorded as `paused.by: "pi"`, and resumes a person's pause only after that person or
  the owner allows it on an approval card (`allowedBy`; upstream lets only people pause); the Schedules sheet keeps its quick add and gains a Pause/Resume icon per row and a
  "compacts first" box, not upstream's editor; the Running now board shows a paused one without times. Not taken: the
  editor and `updateSchedule` (#303's edit, `checkRepeat`, `checkMoment`), the owner's schedule limits settings,
  PiP's hold. Only a repeat may compact first (pi-phone refuses it for one that goes out once).
  The tool's prompt text was made shorter to keep the prompt budget.
- The requester's rights and a fork's uploads (PP-577, S4 and S5, from pi-pocket 0.31: the attribution, approval,
  ask and file parts of 3c74dadb by Tanner Middleton, "Revalidate session access and bind deliveries and files to
  their recorded scope"). Taken: work for someone whose access ends stops with it (`#cancelRevoked`, as upstream's
  `#accessChanged`, with `canSteer` as its `steeringUser`): their queued messages, held ones too, are withdrawn,
  Pi's run for them stops (others' waiting messages stay held, as a Stop holds them), and a call they asked for is
  declined and can no longer be allowed (`cannotAllow`). pi-phone's own counterpart of upstream's ask rule: an
  interview, whose answers Pi takes as its person's words, is sent or cancelled only by that person or the owner
  (a guest could send the owner's, and Pi went on with the owner's rights). Rewritten for pi-phone: one scan of
  Pi Durable's queued submissions instead of upstream's `pruneQueued` over its `HeldDoc`; schedules already cancel
  on a person who can no longer steer (`Schedules.#stopped`). For a fork's uploads, pi-phone keeps its folders and
  random names instead of upstream's issued-upload records, `managed-storage.ts` and SHA-256 checks (so #476,
  34433088 and 657f4810, which fix those for Android's birth times and refused hard links, has nothing to fix
  here), and closes the gap a name could not: a folder a fork came from gives a fork's guest only the files at its
  top, never its listing or a folder in it, here and on a machine; and a session whose folder holds the uploads (a
  home folder) gives its guest no other session's (upstream's protected roots). Not taken: a message from nobody (a CI report,
  an async interview's answers, a subagent's report) dropping who Pi works for, and a subagent no longer falling
  back to its root's person: in pi-phone these are the follow-ups of that person's own work, and each way a
  person's words reach Pi carries them (`commands.submit`, `session_send` via `requestFor`, schedules, subagents);
  without them Pi could not go on after `watch_ci` with the owner's tools. Tests: `test/requester-rights.test.ts`,
  `test/fork-uploads-scope.test.ts`, and the machine case in `test/remote-session.test.ts`; each fails before.
- Removing archived sessions for good, the database's purge and compaction, and deleting artifacts (PP-573, T1 and T2,
  from pi-pocket #367 8b5f6197, 87252bef, 907fe632, cf4f84ce, 6e1ba440, a602728b; #396 c2453a56, cb35f499, c7fccff1,
  7e347bda, b7ef387a, 8aaa78a1; #365 359c8a2e, 46d0e4c0, 5ba92ca3, 6f801b0d; by Tanner Middleton, and "Pi Sandbox" for
  cb35f499, c7fccff1 and 7e347bda). Taken: `pocket.deleted` and removal in one commit (out of the catalogue, groups,
  rails, its artifacts retired), then its schedules and unfinished tasks, its clean worktree (kept with uncommitted
  changes or an env file git ignores, a602728b's walk), and its uploads, each step again at a start; the purge before
  the storage opens, with upstream's fixed-point retention (a surviving fork's parent, a subagent's owner) and busy
  groups kept, `record_ids` and task documents with it, `durable_metadata` untouched; the plan's `next_seq` against a
  restored database (8aaa78a1); room checked first (7e347bda); artifact delete with `ended` so a number never names
  two pages, owners and steerers only. Rewritten for pi-phone: synchronous `node:sqlite` in a worker, each step on the
  starting screen (PP-562's machinery); a copy first (`pocket.sqlite.before-cleanup`, 14 days, out of backups, and a
  way back to it); compaction by `VACUUM INTO` and a rename instead of `VACUUM` in place (the owner's decision: one
  write, room for one copy); ownership through a task (pi-phone's subagents and helpers are owned by a task of the
  session's, not by the conversation); a session a live fork reads stays in the app too, instead of upstream's upload
  retention records (pi-phone has no `managed-storage.ts`); uploads on a machine stay there (the owner's decision);
  no background job with progress (pi-phone's removals are sequential and short; the cleanup itself runs at a start).
  pi-phone adds slimming old images (the owner's decision, 2026-12-05: on the phone's data, images were 6.2 of
  9.6 GB and archived sessions 0.03 GB): an image in a tool's result before the conversation's newest head becomes a
  line naming the tool, the file and the size; the owner's own images and every conversation a fork reads stay.
  Not taken: the asset sweep (pi-phone keeps no artifact assets), share links and design comments (pi-phone has
  neither), upstream's bulk "clean up worktrees only". Tests: `test/db-maintenance.test.ts`,
  `test/storage-cleanup.test.ts`.
- Back to main session goes up (PP-572, F9, from pi-pocket 0.28.1: #302 13a69ee2 by nohj, @vitalNohj): the route's
  `from`, `navigateUp` and the test, as upstream's. Differs: pi-phone's back.js has no `popRoute`, so going back is
  `upTo` (a traversal of `depth() + 1` that the app follows), and with a layer open the parent takes the route's place.
- New extension APIs from 0.29–0.32 (PP-579, T10): only what a drop-in uses, put into pi-phone's own screens; the
  upstream UI rework (Places, the new rail, the Pocket theme, the new Extensions library) is skipped by the owner's
  choice. `subagents: "always"` on a tool (0.29: #296 by @vitalNohj, merge c92e1769, with Tanner Middleton's
  f5d3b4de): a subagent spawned with a tool list gets the parent's marked tools, of the extensions a subagent keeps.
  Differs: pi-phone's spawn keeps its `extensions: { remove }` (cd737ebd's inherited list is for upstream's fixed
  lists of remote sessions) and gives no `modelTools` (its deferred tools load through `tool_search`). Test:
  `test/subagent-tools.test.ts`, adapted. A route's Web `Response`, streamed (0.32: c33f8fad and 2a465121 by Tanner
  Middleton): the safe headers only, no 3xx, cancelled when the browser goes; as upstream's, in
  `http/extension-routes.ts`. Test: `test/extension-stream.test.ts`, from upstream's `extension-web` case.
  `host.pendingApprovals` (0.30: #351 by nohj, @vitalNohj, merge 447130fe): `pending-approvals.ts` and
  `Approvals.observe`, as upstream's. Differs: pi-phone's cards are tools' own (no guard, so no `created-at` memo),
  and an `ask` or `interview` form is a question, any other form a tool. Test: `test/pending-approvals.test.ts`,
  shorter than upstream's. `host.annotateTurns` (0.30: #366 34ebebb6 and #368 f544c68d by Tanner Middleton):
  `turn-notes.ts`, `pocket.turn-note` entries, the transcript's row, as upstream's. Differs: notes go through
  pi-phone's `Commands.submit` (no admission leases, so no `checkAdmission`); a retry is found by its request id
  before the annotators are asked; notes are redacted as a message is (`secrets.redact`, secrets and `host.hide`'s
  values). Tests: `test/turn-notes.test.ts` (upstream's, with the time-gap example as a drop-in) and
  `test/turn-notes-ui.test.ts`. `host.inbox.deliver` (0.29: 977d0caf; `mode` from 0.32's #433, merge a77fea90, by
  Tanner Middleton): `inbox.ts` as upstream's, through `Commands.submit` with `via`. Differs: pi-phone has no webhooks
  or relay, so drop-ins are its only callers; a PiP target is a 410 (pi-phone has no PiP to turn on, so no 503); no
  `checkCurrent` (no admission leases). Test: `test/inbox.test.ts`. `pocket.formatAgo` and `formatDuration` (0.32:
  #457, f5713c98 by Tanner Middleton): pi-phone's own words in the person's language (`agoText`, "5m ago"; a
  `formatDuration` in `i18n.js` that `subagents.js` now uses), not upstream's English "5 minutes ago". Buttons on
  session rows and opening a session to dictate (0.32: 4548d73c by Tanner Middleton, #435): `row: true` (with `icon` or
  `iconPath`) on pi-phone's `pocket.sessionMenu`, as pi-phone has no `sessionAction`: a button after the row's own
  hover buttons, the first 2, none on a touch screen; and `pocket.openConversation(id, { artifact?, version?, dictate?
  })`, which pi-phone lacked (its `artifact` option is 0.29's), with `dictateInSession` in `voice.js` as upstream's.
  Test: `test/session-row-actions-ui.test.ts` (390 and 1280 px), from upstream's session-list and voice cases.
  Skipped, with why: `linkedSessions.reports` (pi-phone gives drop-ins no `host.linkedSessions`: its linked sessions
  are Pi's session tools); `pocket.dictation` and `pocket.speech` (engines for Hush and Pippen, skipped by the
  digest; pi-phone's dictation is the browser's, Android's, Codex's or Antigravity's); the classifier
  (`host.classify`, ONNX); `surfaceComponent` (no Surfaces); isolated workspace providers (pi-phone has no
  `registerWorkspaceProvider`); `sessionAction`, `sessionChips` and the rest of 0.20's session-list points, and the
  upstream UI rework they sit in (the owner's choice).
- The cache keeper from 0.26.0 (PP-209; #180 by @Haichiu): 53d6a31, 41fab59, ff817c4, 2c7cb55, fe38b39, 90b4e3d (not
  its PiP part), 2c1fdf6, c4feffe, 04da353, 2b4cb9e, and e8d2b314's `disableContinuation` for warms. Taken:
  `cache-keeper.ts` (warm after a tool call at 90% of the lifetime, the payload observer and its hash, the run's end,
  the 30-minute cap, the spend check, warm usage counted for its captured payer in one commit, `alreadyPaid`).
  Differs: the numbers are pi-ai 1.8's own (`evaluateCacheWarming`, `getCacheWarmingDelayMs`, `getPromptCacheTtlMs`,
  `isCacheWarmingReplayable`, `getCacheWarmingRequestOptions`), with upstream's 0.9 hazard and pi-ai's $0.05 minimum
  saving instead of any saving; at most 6 warms a tool call; `held` stops it while the session compacts
  (self-compaction's ready summary too, PP-472) or a call waits for approval; the off switch is the setting
  `sessions.cacheKeeper` (Menu › Compact context), not `PI_POCKET_CACHE_KEEPER`, and `sessions.cacheKeeperSubscriptions`
  can leave subscription (OAuth) accounts out; Spend shows the warms' count, cost and
  saving (`SpendDoc.cacheWarms`), and a team account's part counts in `team`. Tests: `test/cache-keeper.test.ts` (from
  upstream's, with the long cache, a quick tool, the warm cap, held and payload cases) and
  `test/cache-keeper-spend.test.ts` (from upstream's, with accounts, the setting and a ready self-compaction); the
  races and payload test files are folded into these.
- Back after a sign-out (PP-489, from pi-pocket 0.28.0: 36f94b47 by Tanner Middleton, a follow-up to #266 by
  @vitalNohj): the page kept for Back loads again. Differs: pi-phone has no account cover (#266), so the mark is its
  own `signedOut`, set by `signOut` as it leaves (for the gateway's sign-out too), and `pageshow` reloads a page it
  restores. Test: `test/port-028-ui.test.ts`.
- A resize drag let go outside the page ends (PP-488, from pi-pocket 0.28.0: 71f52db6 by Tanner Middleton): a move
  of the same pointer with no button down, or the window's `blur`, ends it. Differs: pi-phone has no `dragWidth`, so
  both of its drags take it, the sidebar's edge (`ResizeHandle`) and the Files tile's (`ResizeEdge`). The list's tabs
  keeping their scroll (1ef62f38) needed no change: pi-phone's list draws all its rows at once (no `firstRows`), so a
  scope keeps `scrollTop`; its test guards that. Not taken: the `.kept` fallback for browsers without
  `content-visibility` (pi-phone keeps no list during a search). Test: `test/port-028-ui.test.ts`.
- Ask cards keep unsent answers (PP-487, from pi-pocket 0.28.0: merge a5aa30c9, #282 by @vitalNohj, b009fe46; Tanner
  Middleton's d8b7de21, e4f60668, cf44ec00, f8b1fd22): kept by person, session and ask (`id@callId`, or the time it
  asked), a secret field never, gone on Send or Decline, its call answered or declined (the session's decisions) or
  ended (its result in the transcript), at sign-out, or unseen for a day. Differs: a view that no longer lists the ask
  drops nothing, as a restart's first view comes before the tool asks again (`test/ask-restart-ui.test.ts`); pi-phone has no `person-storage.js`, so `web/ask-answers.js` keeps them under
  `pocket.ask.<person>.<session>` and `signOut` removes them; pi-phone keeps no view of a session it left (no
  `viewSynced`), so the view shown is the server's; its ask cards have text fields only, so the choice fields' parts
  and the card's new spacing (for options) are not taken. An interview's draft was already saved on the server as
  the person goes (`web/sheets/interview.js`, `test/interview.test.ts`). Tests: `test/port-028-ui.test.ts`,
  `test/ask-restart-ui.test.ts`, `test/ask-answers.test.ts`.
- An ask's time kept across a restart (PP-596, F6, from pi-pocket 0.33: the `host.ask` part of c7ed30fb, #513 by
  Tanner Middleton): the time a task first asks is kept in a task document and used as the card's `createdAt` when it
  asks again. Differs: pi-phone has no `AskRequester` (its asker is fixed by `Approvals`), so the document holds only
  the times, one per ask id (`AskTimes`, `askedAt`), and a task not live in the session is refused with an error
  rather than answered as not answered. Not taken: the antigravity and subagent parts of the same commit (pi-phone's
  are its own). Test: `test/ask-time.test.ts`.
- Each session remembers its panel (PP-493, from pi-pocket 0.28.0: merge dba6c364, #274 by @vitalNohj, f2f3e3c4;
  Tanner Middleton's b1cadb8a, 9f9488ab, c45fdcd0): `panel-layout.js` and the store's part as upstream's, per person.
  Differs: pi-phone's panels are Files, Pi's browser, Pi's computer, an extension's tab (`extensionPanel`) and People;
  the device's layouts are in `localStorage` under the person's id (no `person-storage.js`); PiP's part (97195cd5,
  7f3842e2, 46c60c21) is not taken (pi-phone has no PiP); the top bar's extension button opens the tab this page
  opened last. Tests: `test/panel-layout.test.ts` (shorter than upstream's) and `test/port-028-ui.test.ts`.
- Subagents show their model (PP-492, from pi-pocket 0.28.0: merge a3783634, #273 by @vitalNohj, d5a71aeb; Tanner
  Middleton's 86ef7bfd): `SubagentModel` in `room.ts`, `app.subagentModel`, the parent's room rescheduled on a
  subagent's `pi.agent`, `shortModelName` in `ui.js`, the bar's pill, the board's detail and bar, the sub-tile's state,
  as upstream's. Differs: the "↗" text glyph is the `external` line icon (pi-phone's rule: line icons only), with
  words for screen readers and the full name in the title; the level is in the person's language (`levelName`).
  Tests: upstream's lines in `test/subagent-models.test.ts` and `test/subagents-ui.test.ts`, with the sub-tile and the
  detail too.
- Message times after a late hello (PP-208, from pi-pocket 0.24: #162, a419b2d0 and 78f3644c by @bketelsen):
  `web/clock.js` (`fitClock`, `moment`) and the `helloAsked` wiring in `store.js` (the first hello of a new stream,
  a new poll session and `GET /api/me` bound the offset from above) as upstream's. Tests: `test/clock.test.ts` and
  `test/clock-ui.test.ts`, upstream's with pi-phone's test browser.
- Memory across switches and a switch through a restart (PP-485, from pi-pocket 0.28, Tanner Middleton): checked,
  nothing to port. e82d5fef fixes the session list's `drawnRows` closures, which pi-phone's list never had; 583bfd26's
  `this[0] = 3` in `html` stops a tree kept through those rows' memo bail-outs, which pi-phone's do not make (no
  detached transcript alive after 50 switches from a session or from the list). 895fccb2 fixes the in-place switch of
  fast switching (#199), which pi-phone skipped: each switch here opens a new stream or poll that names its session.
  Tests kept as guards: `test/session-list-leak-ui.test.ts` (upstream's, each step its own evaluation, heap printed
  with `LEAK_LOG`) and `test/switch-restart-ui.test.ts` (a switch while the server restarts, stream and poll).
- A message goes once (PP-484, from pi-pocket 0.28, Tanner Middleton): f5d693ee (a send on its way lives outside the
  box), 6043bfd0 (sent words leave with their end spaces; a command sent again runs once), de882e72, f4bc61b7 and
  f1782983 (one request id per message, kept with the draft until known sent, ended by changed words, kept through a
  refusal), 923676c8 and be91dbbb (the box holds only what goes), a6053e8c and 48b4404d (a queued message taken back
  during a send waits, and is kept until a box takes it). Rewritten for pi-phone's composer: its several quote strips
  (`replyQuotes`, in the request's words), its storage (`localStorage`, as its drafts; files are not kept across a
  reload), its `/make` fill and library commands. Not taken: 8cee0c29 (another tab's take-back during a send; one app
  per phone), b474df54 (pi-phone's `uploadDirectory` refuses no machine session, so the edit of a queued message in a
  remote session already works), the PiP board's box (no PiP). Test: `test/send-once-ui.test.ts`.
- A fast session list with hundreds of sessions (PP-491, from pi-pocket 0.28, Tanner Middleton): 28aecb15 (a screenful
  first, the rest 40 a frame, `firstRows`; a search's matches past it after a typing pause; matches marked by the CSS
  Custom Highlight API; the search's text kept per session; one `memo` component per row), d932290f (rows out of sight
  not drawn, `content-visibility: auto`, the 2px between rows their own padding; only the first 30 rows rise in; rows
  drawn again only as their time words change; no `:root.holding *` or `:root.selecting *`, which restyled every
  element at each press), and the search part of 1ef62f38 (the highlight's style). Rewritten for pi-phone's list
  (scopes, folder groups, Priority, three-line rows: `three-lines` sets their usual height). Not taken: `drawnRows` and
  `Kept` (memoized rows already pass over; `drawnRows` is what e82d5fef then had to free), the sidebar drag's
  `dragWidth` and the row's own pressing state (a desktop drag, and one row's redraw: not measured here), Window
  Controls Overlay (none here), session chips' cache (no chips). pi-phone's own: a new stream names the list it holds and gets none again when it is the same
  (`listHash`), and `people` is in the list only while two people are connected. Measured with `scripts/bench-list.ts`;
  tests `test/session-list-fast-ui.test.ts` and `test/list-hash.test.ts`.
- Subagent records bounded (PP-597, from pi-pocket 0.33 #513, Tanner Middleton: c7ed30fb, 5e456394): a subagent's
  `reported` keeps the newest 200 answers and the parent's `reporters` the newest 64 (`SUBAGENT_RECORDS`). Not taken:
  the `taskId:callId` key, as `api.taskId` is the call's own tool task in Pi Durable (two spawns in one run keep two
  reporters on the old code too). Test: `test/subagent-records.test.ts`.
- Subagent `stop` stops only what it aimed at, and the `subagent` tool runs again after a restart (PP-597, from
  pi-pocket 0.33 #513, Tanner Middleton: c7ed30fb, 5e456394, 2a98c698, 922ff7b8): the target run (its task id, not
  upstream's `subagentRunKey`, as pi-phone's Pi Durable `LiveDoc.run` has no `first`) and queued messages read in one
  commit and kept, `stopHits`, `replay: "safe"` with memos for spawn and send. pi-phone's own: "X had no work to
  stop." for a stop that found nothing, the model card's answer and a `/better` brief's task kept. Not taken:
  `stoppedBy`. Tests: `test/subagent-records.test.ts`.
- Subagent spawn and send check the spend limit (PP-597, from pi-pocket 0.33 #513, Tanner Middleton: c7ed30fb,
  5e456394): `spawn` and `send` refuse with `heldBack`'s reason; a reporter submits no new work past a limit and
  still follows one already submitted. pi-phone's own: the check before the commit (and before a `/better` check or a
  model's card), and a reporter held back fails with why instead of ending silently aborted, so its report reaches Pi
  once the limit is raised. Tests: `test/subagent-records.test.ts`.
- The date with the messages, out of the system prompt (PP-598 with PP-216, from pi-pocket 0.33.0's #518 ff2b9145 by
  Tanner Middleton, and 0.26.0's #179 b12f55a, c5e547c, 3c41a62 by @Haichiu): `Today:` leaves the environment section,
  as upstream's date and runtime facts left its prompt, so a new day rewrites no prompt and open sessions keep their
  prompt cache. Rewritten for pi-phone: Pi still gets the date, as a note before the first message and before the first
  message of each day (`message-dates.ts`, from each message's own time, in the app's time zone, with the weekday),
  not behind `PI_POCKET_PROMPT_DATE`; pi-phone's prompt had no runtime facts, so `background` `runtime` is not taken.
  Test: `test/prompt-prefix.test.ts`, after upstream's (each request starts with the one before, across days). The
  same commit's idea for pi-phone's own volatile line: the machine tools' updates (PP-325) stay as the session first
  had them (`frozenUpdates`), so an install elsewhere rewrites no open session's prompt.
- Codemode limits (PP-648, from pi-pocket 0.34.0's #583 by Tanner Middleton: 25d5bb58, 919bfe92, c730b79a): 200 tool
  calls and 20 approvals per script with upstream's messages, `Approvals.gate` as upstream's. Differs: pi-phone's
  codemode is Pi Durable's tool, so the call cap is a `beforeTool` hook on the script's call number (`/c<n>` in the
  nested call's id), and the gate is set in a wrap of the tool's `execute`. #579 (c7273b66: no call after its script
  ended, hooks see nested call ids) checked by tests and not needed: Pi Durable's nested calls are owned tasks with ids
  of their own (`call.id`; Pi Durable's hook api has no call id). Not checked: upstream's refusal of a hook that sleeps
  a nested call.
- Ideas from Agent Teams (PP-600, from pi-pocket 0.33.0's `extensions/agent-teams.ts`, `linked-sessions.ts` and
  `web/team-bar.js`, Tanner Middleton): ideas only, written anew for pi-phone's subagents, no code taken and Agent
  Teams not ported. `team step` (one line and the minutes left) became `subagent_step`, a tool only subagents get, its
  step in their record and the stall watch's progress; the same-file note (`sameFile` after `edit`/`write`) became a
  wrap of those tools that warns the parent once and the subagents bar; `team start`'s `worktree: true` became a
  spawn's, made as `task_run` makes a task's worktree. The startup sweep of recent runs for lost reports was checked
  and not taken: a run shows subagents' reports survive a restart already (DESIGN.md).
