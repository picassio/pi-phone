# pi-phone rules

- Never fall back. No "try A, if it fails do B" paths, no silent degradation, no defaulting to a weaker behaviour
  when a requirement is missing. A missing requirement fails with a clear error naming what is missing. A documented
  configuration default is not a fallback.
- Keep answers short and technical. No emojis, no filler.
- Server and scripts: TypeScript only, erasable syntax (Node strip-only): no `enum`, `namespace`, parameter
  properties. No `any`. The web app (`web/`) is plain JavaScript modules without a build step, as pi-pocket wrote it.
- Top-level imports only in our own code; no `await import()`. (pi-pocket's `main.ts` loads the app lazily on
  purpose, after taking the port; `para.ts` loads pi-para when the wiki opens, as its modules use top-level await,
  which in the app's module graph let `app.ts` be read half-loaded.)
- Never a local model: no node-llama-cpp, GGUF, or other model run on the phone (battery, memory, heat), and nothing
  that downloads or installs one. Embeddings, reranking, and every other model call go to a remote API provider, or
  do not happen; there is no local fallback. qmd runs with `QMD_NO_LOCAL_MODELS=1` (`para-env.ts`), and the runtime
  package refuses to build with node-llama-cpp in `node_modules`.
- The wiki (`~/.pi/wiki`) changes only through pi-para's tools, the Wiki page, and capture: never write its files
  directly, in code or as the agent. Its index, search, prompt context, and log follow only those.
- People never edit files to configure pi-phone: every setting a person may change has a place in the app (a sheet,
  the menu). That includes the settings of what pi-phone embeds, such as pi-para's `~/.pi/para/config.jsonc`: the app
  reads and writes those files, people do not. Errors and hints name the app's setting, never a file to edit.
- A tool for everything (the owner's rule): whatever a person can do in the app, Pi can do with a tool too, so any
  session (and the agent building pi-phone) can do the work. A new screen or button ships with its tool in the same
  commit. Where the person must decide (deleting, merging, spending), the tool asks on a card (an approval) rather than
  being left out.
- Pin direct dependencies to exact versions. Install with `npm install --ignore-scripts`.
- Don't migrate what we don't need: features removed from pi-pocket (DESIGN.md section 3) stay removed unless the
  user asks for them.
- Heavy work runs on a machine (the owner's devbox), not on the phone: it heats the phone and drains its battery (the
  owner's rule, 2026-11-02), and parallel test processes (about 300 MB each) run it out of memory until Android kills
  pi-phone's server (exit 137, 2026-11-01). On the devbox: type checks (`npx tsc`, `npm run check`), the test files you
  touched and the full `npm test`, UI tests (they need a Chromium), ffmpeg or Java tests, evaluations and sweeps
  (`scripts/wiki-eval.ts`), builds and drawing or rendering experiments. Send the working tree there as a patch
  against `origin/master` and run it in a clean checkout. On the phone only what is light: reading, editing, git, and
  one small test file when the change touches the phone itself. CI runs everything on each push.
- The devbox is shared (32 cores, many sessions and other projects): a test run there stays small (the owner's rule,
  2026-12-04, after a full run of about 31 files at once took its load to about 400). Run `nice -n 10 node --test
  --test-concurrency=2` on the files that matter; `npm test` runs 4 files at once. Look at `uptime` first and wait while
  the load is above 24. For the full suite, when the devbox is quiet (load under 10), run it with 8 to 12 files at once
  (`nice -n 10 node --test --test-concurrency=8 --test-timeout=180000 --test-force-exit test/*.test.ts`, 12 when the load
  is under 5; the owner's rule, 2026-12-05); otherwise `npm test`. Run the full suite at most once per change, never twice
  to compare: rerun only the files that failed.
- Every release has notes (the owner's rule): the release job writes them from the commits since the previous release
  (`scripts/release-notes.ts`). So write each commit's subject for people, with its kind and scope: `feat(machines): …`
  is listed as new, `fix(…): …` as a fix, anything else under other changes.
- Every UI change shows the layout check's counts before and after (`screenshot` at 390, 1280 and 1920 px of the live app or
  the test page, by kind: cut text, overlaps, contrast, small text, emoji, tap targets) in its report and its ticket;
  follow the `ui-verify` skill (`src/skills/ui-verify/`).
- Evals (`scripts/prompt-eval.ts` and every script that calls a real model) run only on a Claude subscription account
  (named on each run, `--account anthropic~<account>` or `EVAL_ACCOUNT`: the owner's, never written in the repo), never on OpenRouter: it is too expensive (the owner's
  rule, PP-476; the scripts refuse it). Before each run, ask the owner, with the request count `--dry-run` prints
  (`EVAL_DEVBOX=<machine> scripts/eval-on-devbox.sh scripts/prompt-eval.ts --account anthropic~<account> … --dry-run`, the devbox's machine name
  from Settings › Machines). Once they agree, save the account's short-lived
  OAuth token as the secret `EVAL_ANTHROPIC_TOKEN` with `secret_save` (the owner approves the command on its card), and
  run `EVAL_DEVBOX=<machine> EVAL_ANTHROPIC_TOKEN="$EVAL_ANTHROPIC_TOKEN" scripts/eval-on-devbox.sh scripts/prompt-eval.ts --account anthropic~<account> …`: it takes the
  token to the devbox for that run only and removes it after. `scripts/wiki-eval.ts` runs its words-only way (A), which
  calls no model.
- Every commit that changes prompt text (sections, tool descriptions, parameter descriptions, skills' descriptions)
  runs `scripts/prompt-eval.ts --compare origin/master` on the devbox (as above), and its report
  goes in the ticket: no scenario may drop (PP-452); a drop of a run or two is confirmed or cleared with
  `--only <those> --runs 10`. `test/prompt-budget.test.ts` holds the prompt's size; this holds
  what Pi does with it. A change about a behaviour no scenario covers adds one to `scripts/prompt-eval-scenarios.ts`.
- README.md lists every feature people can use: a new one, or one changed or removed, changes it in the same commit.
- Design lives in DESIGN.md; update it when a decision changes. Upstream commits are in UPSTREAM.md. Current state
  and next steps: HANDOVER.md.
- For running, testing, and driving the app on the phone, load and follow
  [.pi/skills/pi-phone-dev.md](.pi/skills/pi-phone-dev.md).
- Never commit unless asked. Stage explicit paths.
