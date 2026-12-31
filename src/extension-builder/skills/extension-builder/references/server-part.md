# The server part

## Files

Drop-ins that come with pi-phone are in `src/extensions-bundled/` of its repository, written the same way: off until
the owner turns them on, updated with the app, never removed (Settings › Extensions says "comes with pi-phone").

A drop-in in the owner's drop-in folder (`<data>/extensions/`, which you never write: `extension_install` puts it
there):

- `<name>.ts`: the module, loaded by the server. `<name>` is letters, digits, `_` and `-` (no dots), and not a built-in
  module's name.
- `<name>.js` (or `.mjs`), or a folder `<name>/` with `index.js` and the files it loads: the browser part, named by
  `web.client`. The folder is served as is (`.js`, `.css`, `.json`, `.svg`, images, `.woff2`), never `.ts`.
- Anything else under `<name>/` belongs to it too. A package is at most 5 MB and 1000 files. Install the folder you
  wrote it in (`<cwd>/<name>/`, its top holding `<name>.ts`): files there not named `<name>.*` or `<name>/` are left out.

The module imports the packages the server runs (`@earendil-works/pi-schema`, `@earendil-works/pi-durable`,
`@earendil-works/pi-ai`, `node:*`); nothing is installed with npm. Node runs it with type stripping: erasable TypeScript only, imports at the top.

## The module

```ts
/** One sentence: what it does. (The Extensions sheet shows the doc comment's first sentence.) */
import { obj, num, opt, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";

export const pocketApi = 2;

export default function create(host: Host, web: Web) {
    web.client("<name>.js");            // only with a browser part
    return defineExtension({ name: "<name>", tools: [...], sections: [...] });
}
```

- The default export gets `host` and `web` and returns its extension(s); it may be async. A module that only adds a
  browser part returns nothing. One that returns nothing and adds nothing is refused.
- Type `host` and `web` with small local types of the parts it uses, as the templates do (`type Web = { client(entry:
  string): void }`): pi-phone ships no type file for drop-ins.
- An extension's `name` is the drop-in's own: never `pocket-…` or `coding-tools`.

## Tools

```ts
const tool = defineTool({
    name: "<name>_<verb>",                 // never a built-in tool's name (extension_inspect lists them)
    description: "What it does, for Pi.",
    parameters: obj({ text: str({ description: "…" }), count: opt(num()) }),
    replay: "safe",                        // only when running it twice is harmless (it only reads)
    execute: async (args, api, context) => ({ output: [{ type: "text", text: "…" }] }),
});
const readOnly = Object.assign(tool, { annotations: { readOnlyHint: true } }); // plan mode lets it run
```

- An error is `{ output: [{ type: "text", text: "what is wrong and how to put it right" }], isError: true }`.
- `api.conversationId`, `api.taskId`, `api.callId` say where it runs (for `host.ask`).
- Build `parameters` with `@earendil-works/pi-schema`: `obj`, `str`, `num`, `int`, `bool`, `arr`, `union`, `lit`, and
  `opt(...)` for a property that may be left out. `obj` is closed (no other properties); `obj(props, { open: true })`
  lets others through. Pi Durable checks the arguments against it before `execute` runs.
- `oneOf(["add", "remove"])` for an action; related actions may share one tool.
- `subagents: "always"` beside `name`: a subagent spawned with a tool list gets the tool too, as long as the parent
  session has it (a tool every helper needs, such as a drop-in's lookup). Without it, a list leaves the tool out.
- Never TypeBox: no `Type` from `@earendil-works/pi-ai` (Pi 1.5 no longer has it) and no `typebox` import. pi-phone
  refuses such a drop-in on load, and `scripts/check.mjs` says so first.

## Prompt sections

`section("<key>", (input) => "text" | undefined)` in `sections: [...]` adds text to every session's system prompt
while the drop-in is on. Each costs every request: keep it to a sentence or two, and only when Pi must know it
without a tool description saying it. A section about one of its tools looks for it in `input.agent.tools` and
`input.agent.callable` both: in codemode's Only mode a tool is for scripts alone.

## Routes, the browser part, events, commands (`web`)

- `web.route(method, path, handler, { access?, maxBytes? })`: answers `/api/x/<name>/<path>` (`GET`, `POST`, `PUT`,
  `PATCH`, `DELETE`; a part `:id` matches one part, in `request.params.id`). The handler gets `{ method, params,
  query, body, user, signal }` (`body` is the JSON object sent) and returns a value sent as JSON. `throw
  web.error(400, "words")` answers with that status and words; any other throw is a 500.
- A handler may return a Web `Response` instead (a file, audio, a long answer): `new Response(stream, { headers: {
  "content-type": "audio/mpeg" } })` streams as it comes. Only `content-type` (octets without it),
  `content-disposition`, `cache-control` (`no-store` without it) and `x-*` headers go through; a 3xx is refused as a
  500; the browser going away cancels the body (`request.signal` aborts). The browser part reads it with `fetch`
  and the `X-Pocket: 1` header (`pocket.api` reads JSON only).
- `web.client(entry, { access? })`: the browser part, a `.js` beside the module or a folder with `index.js`.
- `access`: `"owner"` (the default), `"steer"` (people who can drive a session) or `"view"`. Keep the default unless
  others must use it.
- `web.send(event, data, { to?, shown? })`: an event to the browser part (`pocket.on(event, …)` there), to everyone it
  loads for or one person (`to`: their id). `shown: true`: only the tabs that show one of its pages or sheets now, for
  what only they listen to (a board that reads itself again; a page that opens later reads as it opens). Gather a
  burst of changes into one event (a short timer). It never throws.
- `web.command(name, { description, args?, scope, handler })`: a `/name` command in the message box (`name` has a
  `-`, like `zone-now`); `scope: "conversation"` for whoever drives the session, `"global"` for the owner. The handler
  gets `(args, { user, conversationId, cwd, signal })` and returns `{ type: "toast", level, message }` or
  `{ type: "card", output }`.
- `web.onDispose(fn)`: runs when this version goes (an edit, turned off, the server stopping): stop timers there.
- `web.follow(person => [stop, …])`: work for a person only while one of their tabs shows one of the drop-in's pages
  (listeners that feed the page, say): it starts with the first such tab and the stops run as the last closes the
  page or its link drops. No pings or leases; register it while the module loads. In the page, read again on
  `pocket.onConnect`.
- Register routes, the client and commands while the module loads, not later.

## The host

- `host.dataDir`: the app's data folder. Keep the drop-in's data in `join(host.dataDir, "extension-data", "<name>")`.
- `host.ask({ conversationId, id, taskId, callId?, title, text?, fields?, submit? }, context)`: a card in the session
  for the person Pi works for; up to 6 fields `{ name, label, secret?, placeholder?, autocomplete? }`. The answer is
  `{ answered: true, by, values }` or `{ answered: false, by }`, and the values go only to the drop-in, never to Pi or
  the transcript. `id` is `${api.taskId}:${api.callId}`. Never keep the values in a document or a memo.
- `host.hide({ value, label, conversationId? })`: hides a value (4 to 4096 characters) from what Pi and people read; it
  shows as `[label]`. Returns how to stop: pass it to `web.onDispose`.
- `host.commandEnv((run) => ({ NAME: "value" }) | undefined)`: adds variables to the commands sessions run (`run`:
  `{ conversationId, command, cwd }`). Returns how to stop: pass it to `web.onDispose`.
- `host.annotateTurns(name, (turn) => text | undefined)`: a note for Pi right after a person's message, stored as an
  entry of its own (the transcript shows "Note for Pi from <name>") and read by the model as `Note from extension
  <name>:` and the text, on that turn and later ones. `turn` is `{ conversationId, by, via?, text, at,
  previousActivityAt?, signal }`. Only a message placed at once (Pi idle there, nothing queued) gets notes, never a
  queued one or an Interrupt. All annotators have 2 s together; a late one, a throw or over 4,000 characters adds
  nothing. A note is made once, never again, so keep it short and say it for the model (a time gap, the person's
  local hour). `name` is 1 to 60 of letters, digits, `. _ : -`. Returns how to stop: pass it to `web.onDispose`.
- `host.notice(level, message, conversationId?)`: a notice to the log and the open tabs.
- `host.requesterOf(conversationId)`: the id of the person Pi works for there now; `host.roleOf(personId)`: their role
  (`owner`, `guest` or `viewer`), or undefined for an id that is no person here. A route gets its caller as
  `request.user`.
- `host.sessions.start(source, { title?, cwd?, model?, thinking?, message? }, key)`: a new ordinary session, like New
  session, for the person Pi works for in session `source` (usually `api.conversationId`); answers `{ session }`, its
  id. `model` is `provider/modelId`; `thinking` a level, lowered to one the model has; `message` its first message, as
  that person's own words. Their checks come first and a refusal makes nothing: an invited person, a source past its
  spend limit, a folder that is not there, a model that cannot be used, a blank message or one with no model to take
  it. The same `key` again (use `${api.taskId}:${api.callId}` in a tool) returns the first session, for the first
  call's person, and sends the message once.
- `host.sessions.list(source, { scope? })`: every session and subagent a person may see, each `{ id, kind ("session" |
  "subagent"), title, parent? (a subagent's session), folder, machine?, model?, board? ({ key, title, role: "lead" |
  "task" }), forkOf?, startedFrom?, ranBy? (a task session's: the session that ran its task and hears its reports), state, waitingFor?, failure?, step? ({ text, at, eta? }), lastLine?, createdAt?,
  startedAt?, endedAt?, lastActivityAt, subagents? ({ working, waiting, failed, done }), asked?, answeredAt?,
  reporting?, interview? ({ conversationId, callId }: Pi's questions it waits on, for `pocket.openInterview`) }`. `state` is `idle`, `working`, `limited` (waiting for a provider's limit), `waiting-approval`,
  `waiting-interview`, `failed`, `settled`, `archived` (only when named by id), and for subagents `stopped` or `done`.
  `source` is whose eyes: a session (the person Pi works for there, usually `api.conversationId`) or `{ person:
  request.user.id }` in a route. `scope`: a board's key (`"PP"`), `"none"` (sessions in no board), session ids, or
  none for all. Times are the server's (`pocket.serverNow()` in the browser).
- `host.sessions.on(source, "changed" | "removed" | "sent" | "routes" | "created", fn, { scope? })`: as they happen, only what that
  person may see: `changed` gives an entry as `list` does (a new one too), `removed` `{ id }` (gone, archived, or no
  longer theirs), `sent` `{ from, to, at }` (a session sent another a message, or started it), `routes` the lines that
  carry messages (`{ kind: "lines", lines, cuts, held }`) or one message along them (`{ kind: "message", message }`),
  `created` the sessions just made from another, once a beat as a list (`[{ id, forkOf?, startedFrom?, ranBy?, board? ({ key,
  role }), lead? }]`: a fork, one a session started, a task session put in its board, with its main session): a
  look through the list the app read anyway, so it costs a listener nothing while nothing is made.
  Answers how to stop: pass it to `web.onDispose`. To tell a person's browser part, keep one listener for each person while a page of theirs is open
  (`web.send(event, data, { to: person })`), and stop it as the page closes: each listener reads every session at
  each change of the session list. The page says it watches as it opens and every half minute, and unwatches as it
  closes; let a tab go that said nothing for a while (the Grid's `grid/watches.js`).
- `host.sessions.relations(source)`: `{ links, sends }`: what joins the sessions that person sees (`{ kind: "subagent" |
  "fork" | "task" | "run" | "started", from, to }`; `task` joins a task session to its board's main session, `run` to
  the session that ran its task) and the messages
  between them in the last half hour.
- `host.sessions.lastLines(source, ids)`: the end of each one's last answer (160 characters, secrets hidden), by id; up
  to 12 at a time, as each is read from its context the first time. Ask for those in sight only.
- Lines between two sessions that carry their messages (PP-702): `host.sessions.routes(source, limit?)` answers `{
  lines: [{ id, a, b, replies, by, at }], cuts: [{ a, b, session? }], messages, held }` (each message `{ id, line, from, to, text,
  state, wants, answer?, why?, at }`; `state` waiting, delivering, delivered, answered, failed, stopped, withdrawn or
  sent; `held`: stopped sessions whose messages wait). `connect(source, a, b, replies)` draws one (or turns answers on
  or off): from then on a session's `session_send` to the other goes along it, and with `replies` each message waits for
  a run of its own there and its answer comes back to the sender once. `cut(source, lineId)` (a session never draws a
  line a person cut again; a cut a session made keeps its `session` and holds nobody back), `withdraw(source, messageId)`, `release(source, sessionId)`. A person's source is `{ person:
  request.user.id }`.
- Acting for a person (`{ person: request.user.id }`, with their rights, as their own pressing): `host.sessions.create(
  source, { cwd?, title?, message?, key })` a new session (answers `{ id }`), `send(source, id, text, now, key)` their
  own words, `stop(source, id)`, `fork(source, id, undefined)` (to its end; a subagent becomes a session), `update(
  source, id, { archived })` (answers `{ repeating }`, the repeating schedules that go on). Refusals carry `status`
  (403, 409).
- `host.documents.scopes(person)`, `host.documents.call(person, scope, method, args)`: the person's documents (this
  pi-phone's person only), as the Documents page reaches them: `mine`, `team`, `project:<KEY>`; methods `tree`,
  `page`, `byTitle`, `write` (`{ id?, title, body }`), `edit`, `remove`, `restore`, `history`.
- `host.schedules.list(conversationId)`: a session's schedules, soonest first (`{ id, text, next, every?, paused? }`).
- `host.data`: the drop-in's own data for each person, JSON by key: `get(person, key)`, `set(person, key, value)`,
  `remove(person, key)`, `keys(person)`. Kept in its data folder (`extension-data/<name>/people/`), so removing the
  drop-in with its data takes it too; a key is 1 to 128 of letters, digits and `. _ : -`, a value at most 256 KB, at
  most 1000 keys and 2 MB for each person. A person is `request.user.id` in a route, or
  `host.requesterOf(api.conversationId)` in a tool.
- `host.inbox.deliver(target, { by, via, payload, key, instructions?, tag?, attributes?, sender?, limit?, mode? })`:
  text from outside (a chat message, a feed's item, a service's event) to session `target` as a message for person
  `by` (who must steer there; the owner or whoever set the source up, never an id from outside). Pi reads
  `instructions` (yours, never the source's words), whether `sender.id` is one the owner trusts, then `payload` between
  `<tag>` tags (default `outside-data`, cut to 8,000 characters, the sender's name and id as attributes inside), then a
  line saying it is data; the transcript shows `[via <via>]`. `key` delivers once, after a restart too (use the
  source's own event id); a second delivery answers `{ sent: false }`. `limit: { bucket, perHour }` caps a source (600
  at most, kept in memory). `mode`: `"followUp"` (default, after the run) or `"steer"` (at its next tool boundary).
  It throws with `status` 400 (fix the call), 410 (the session is gone or its person cannot steer), 429 (the bucket is
  full), 409 (not now: try again later with the same key). Check a route's `target` is a session its caller may use.
- `host.pendingApprovals.list(source)` and `.on(source, "created" | "resolved", fn)`: the approval cards and
  questions that wait now, read-only, for a badge or a notice. `source` is a session (usually `api.conversationId`);
  only cards the person Pi works for there and everyone who sees it may see. Each is `{ id, conversationId, session,
  createdAt, tool: "bash" | "write" | "edit" | "ask" | "tool", summary, state }`, a resolved one with `outcome`
  (`allowed`, `denied`, `cancelled`, `superseded`): never its words, arguments or answer. Events are live, not kept:
  listen first, then list, and match by `id`. `on` answers how to stop: pass it to `web.onDispose`. Nothing here
  answers a card.
- `host.browser` is pi-pocket's and pi-phone does not have it: a drop-in that needs it is refused.

## Why a drop-in is refused or fails

- A tool with a built-in tool's name: refused whole, naming the tools. Rename them.
- A tool named `mcp_` and one underscore (`mcp_notes`): refused whole, as Anthropic bills a request offering such a
  tool as extra usage. Use `<name>_<verb>`.
- It returned nothing and added nothing (or looked for a host member pi-phone lacks): refused, naming it.
- A file with a built-in module's name: never loaded.
- A syntax error, `enum`, a missing import, a throw while it loads, or a load longer than the limit: it fails, with the
  error, and stays off until fixed and turned on again.
