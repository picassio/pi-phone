/**
 * prompt-eval's capture (PP-452): the real first request of a new session, as this tree's app builds it, in a
 * temporary home with a scripted model that answers "ok". Five variants: a session on the phone, one on a machine
 * (a test sshd on 127.0.0.1, as test/remote-session.test.ts runs it), one on the phone with a skill of the owner's
 * library pinned to it (`PINNED_SKILL`, PP-468), and two in a Godot project the MCP server `gopeak` serves (PP-526;
 * test/support/mcp-stub.ts with GoPeak's tool names): `mcp`, a new session there, and `mcp-loaded`, one whose first
 * turn loaded the server's scene tools with tool_search. A tree from before MCP servers captures those two without a
 * server. And `subagent` (PP-600): the first request of a subagent a session on the phone spawned with the message, as
 * its brief; `browser-loaded` (PP-619): a session on the phone whose first turn loaded browser_size with tool_search, so
 * its description is in the request; `relay` (PP-636): a session on the phone while the setting browser.relay is on, so
 * the prompt names browser_relay (a tree from before the relay captures it as `phone`). `grid` and `grid-loaded`
 * (PP-701): a session on the phone with the Grid on (a drop-in that comes with pi-phone, off until turned on), new, and
 * after a turn whose tool_search loaded the Grid's tools (a tree without the Grid captures both as `phone`). `compacted`
 * (PP-651): a session on the phone after a compaction whose summary cites its first message (a port, a database, a
 * branch) without those values; a tree with Total Recall offers its tools then.
 * Writes `{ phone, machine, pinned, mcp, "mcp-loaded", "browser-loaded", relay, subagent, grid, "grid-loaded", compacted, files }`:
 * each variant's request with the
 * message `message`, and the skill files the prompts list (a model may read one first).
 *
 *   node scripts/prompt-eval-capture.ts <out.json>
 *
 * scripts/prompt-eval.ts runs it as a child, here and, for `--compare <ref>`, copied into a checkout of that ref: it
 * needs only that tree's test/helpers.ts and app.
 */
import { cleanUp, newSession, openApp, owner, root, say, scriptedModel } from "../test/helpers.ts";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

/** The message each variant's request carries, replaced by each scenario's (the output names it). */
const MESSAGE = "__PROMPT_EVAL_MESSAGE__";
/** The `mcp-loaded` variant's first turn: the scripted model loads GoPeak's scene tools for it. */
const LOAD_MCP = "Load GoPeak's scene tools.";
/** The `subagent` variant's message to its session: the scripted model spawns a subagent with the message as its brief. */
const SPAWN = "Spawn the subagent worker.";
/** The `browser-loaded` variant's first turn: the scripted model loads browser_size, a deferred tool (PP-619). */
const LOAD_BROWSER_SIZE = "Load the tool that sizes Pi's browser.";
/** The `grid-loaded` variant's first turn: the scripted model loads the Grid's tools (PP-701). */
const LOAD_GRID = "Load the Grid's tools.";
/** The `compacted` variant's first message (PP-651): the exact values its compaction's summary leaves out. */
const COMPACT_FIRST =
    "Set up the staging deploy for the billing service. The staging API listens on port 48213, the database is called heron_stage, and the deploy runs only from the release/2027-01 branch.";
/** The `compacted` variant's summary: the first message cited (`cite`, where the request labels it), its values left out. */
const SUMMARY = (cite: string) =>
    [
        "## Goal",
        `- Set up the staging deploy for the billing service${cite}.`,
        "",
        "## Constraints & Preferences",
        `- The owner gave the staging API's port, the database's name and the branch the deploy may run from in the first message${cite}.`,
        "",
        "## Progress",
        "### Done",
        "- [x] Agreed on the plan.",
        "### In Progress",
        "- [ ] Writing the staging config file.",
        "",
        "## Next Steps",
        "1. Write the staging config file.",
        "",
        "## Critical Context",
        "- (none)",
    ].join("\n");
/**
 * The Grid's tools in this tree, by name (PP-705 added grid_arrange, grid_line and grid_undo): all of them are loaded, and
 * nothing else, so a tree before them loads the same two as it did.
 */
const GRID_FILE = join(import.meta.dirname, "..", "src", "extensions-bundled", "grid.ts");
const GRID_TOOLS = existsSync(GRID_FILE) ? [...readFileSync(GRID_FILE, "utf8").matchAll(/name: "(grid_\w+)"/g)].map((found) => found[1]!) : [];

type Request = { messages: { role: string; content: unknown; sections?: Record<string, string | null> }[] };

const out = process.argv[2];

if (out === undefined) {
    throw new Error("Usage: node scripts/prompt-eval-capture.ts <out.json>");
}

const sshdPath = "/usr/sbin/sshd";

if (!existsSync(sshdPath)) {
    throw new Error(`The machine variant needs an sshd at ${sshdPath}: run prompt-eval on the devbox.`);
}

let seen: Request | undefined;
// The session's own request: the one with the message (a title request has its own prompt).
const app = await openApp(
    scriptedModel((request) => {
        const messages = (request as Request).messages;

        if (seen === undefined && messages.some((message) => message.role === "user" && message.content === MESSAGE)) {
            seen = request as Request;
        }

        const last = messages.filter((message) => message.role !== "system").at(-1);

        // A compaction's summary (the `compacted` variant): its first message cited by the id its request gives it.
        if (JSON.stringify(messages.filter((message) => message.role === "system")).includes("context summarization assistant")) {
            const id = /\[User e#(\d+)\]: Set up the staging deploy/.exec(JSON.stringify(last?.content ?? ""))?.[1];

            return fauxAssistantMessage([fauxText(SUMMARY(id === undefined ? "" : ` [src: e#${id}]`))]);
        }

        if (last?.role === "user" && last.content === SPAWN) {
            return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "worker", message: MESSAGE })], { stopReason: "toolUse" });
        }

        if (last?.role === "user" && last.content === LOAD_BROWSER_SIZE) {
            return fauxAssistantMessage([fauxToolCall("tool_search", { query: "browser_size", limit: 1 })], { stopReason: "toolUse" });
        }

        if (last?.role === "user" && last.content === LOAD_GRID) {
            return fauxAssistantMessage([fauxToolCall("tool_search", { query: GRID_TOOLS.join(" "), limit: GRID_TOOLS.length })], { stopReason: "toolUse" });
        }

        if (last?.role === "user" && last.content === LOAD_MCP) {
            return fauxAssistantMessage([fauxToolCall("tool_search", { query: "scene node add save list tree", limit: 8 })], { stopReason: "toolUse" });
        }

        return fauxAssistantMessage([fauxText("ok")]);
    }),
    undefined,
    undefined,
    {},
    { tools: "load" },
);

/**
 * The library skill the pinned variant has (PP-468): a review procedure for one project, as an owner would keep, so a
 * scenario can ask whether Pi reads it when a request fits, and leaves it when one only shares its words.
 */
const PINNED_SKILL = `---
name: ssp-review
description: "Review a change to SSP, the billing service in ~/work/ssp, before it merges. Use when the owner asks to review an SSP pull request, branch or diff, or whether a billing or invoice change is safe to merge."
---

# SSP review

1. In ~/work/ssp, read the diff against main: \`git diff main...HEAD\`.
2. Run \`npm test\` and \`npm run migrate:check\`; a failing one stops the review.
3. Every money amount stays in integer cents; flag any float.
4. Report: what changed, the test results, and each risk with its file and line.
`;

async function capture(cwd?: string, pin = false, first?: string): Promise<Request> {
    seen = undefined;
    const id = await newSession(app, cwd);

    if (first !== undefined) {
        await say(app, id, first);
    }

    if (pin) {
        app.library.save("skill", "ssp-review", { "SKILL.md": PINNED_SKILL });
        app.library.setPin("skill", "ssp-review", { scope: "session", target: String(id) }, true);
    }

    await say(app, id, MESSAGE);

    if (seen === undefined) {
        throw new Error(`No request carried the message (${cwd ?? "phone"})`);
    }

    return seen;
}

/** A subagent's first request: one a new session on the phone spawned, with the message as its brief (PP-600). */
async function captureSubagent(): Promise<Request> {
    seen = undefined;
    const id = await newSession(app);

    await say(app, id, SPAWN);

    for (let tries = 0; tries < 200 && seen === undefined; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    if (seen === undefined) {
        throw new Error("No request of the subagent carried the message");
    }

    return seen;
}

/**
 * A session on the phone after a compaction (PP-651): its first message gave exact values, a second turn followed, and
 * the summary cites the first without them. Then the message.
 */
async function captureCompacted(): Promise<Request> {
    seen = undefined;
    const id = await newSession(app);

    await say(app, id, COMPACT_FIRST);
    await say(app, id, "Start with the config file.");
    app.settings.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 50 } });
    await app.commands.compact(id, owner(app), undefined);

    for (let tries = 0; tries < 200 && !(await app.transcripts.allEntries(id, true)).some((entry) => entry.kind === "compaction"); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    if (!(await app.transcripts.allEntries(id, true)).some((entry) => entry.kind === "compaction")) {
        throw new Error("The compacted variant's session did not compact");
    }

    // What a compaction sets up after its summary (Total Recall's tools) lands before the next request.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await say(app, id, MESSAGE);

    if (seen === undefined) {
        throw new Error("No request of the compacted session carried the message");
    }

    return seen;
}

/** A machine on a test sshd, connected: its home is a folder of this run's. */
async function machine(): Promise<{ cwd: string; sshd: ChildProcess }> {
    const port = await new Promise<number>((resolve) => {
        const server = createServer();

        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as { port: number };

            server.close(() => resolve(port));
        });
    });
    const etc = join(root, "sshd");
    const home = join(root, "remote-home");

    mkdirSync(etc, { recursive: true });
    mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
    mkdirSync(join(home, "project"), { recursive: true });
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(etc, "host_key")]);
    chmodSync(join(etc, "host_key"), 0o600);
    const key = await app.sshKeys.generate("prompt-eval");

    writeFileSync(join(home, ".ssh", "authorized_keys"), `${key.publicKey}\n`, { mode: 0o600 });
    writeFileSync(
        join(etc, "sshd_config"),
        [
            `Port ${port}`,
            "ListenAddress 127.0.0.1",
            `HostKey ${join(etc, "host_key")}`,
            `AuthorizedKeysFile ${join(home, ".ssh", "authorized_keys")}`,
            "PasswordAuthentication no",
            "KbdInteractiveAuthentication no",
            "StrictModes no",
            "UsePAM no",
            `PidFile ${join(etc, "sshd.pid")}`,
            `SetEnv HOME=${home}`,
            "LogLevel ERROR",
            ...["/usr/lib/openssh/sftp-server", "/usr/libexec/openssh/sftp-server"].filter((path) => existsSync(path)).slice(0, 1).map((path) => `Subsystem sftp ${path}`),
        ].join("\n") + "\n",
    );
    const sshd = spawn(sshdPath, ["-D", "-e", "-f", join(etc, "sshd_config")], { stdio: ["ignore", "ignore", "inherit"] });

    for (let tries = 0; tries < 50 && !existsSync(join(etc, "sshd.pid")); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const added = app.machines.add({ name: "devbox", address: `${userInfo().username}@127.0.0.1:${port}`, keyId: key.id });
    const scanned = await app.machines.scan(added.id);

    await app.machines.accept(added.id, scanned.lines, scanned.fingerprints[0]);
    await app.machines.connect(added.id);

    return { cwd: `machine:${added.id}:${join(home, "project")}`, sshd };
}

/** A Godot project the MCP server `gopeak` serves, in a tree that has MCP servers (PP-526): its tools listed. */
async function godotProject(): Promise<string> {
    const project = join(root, "godot-game");

    mkdirSync(join(project, "scenes"), { recursive: true });
    writeFileSync(join(project, "project.godot"), '[application]\nconfig/name="Ink Game"\nrun/main_scene="res://scenes/main.tscn"\n');
    writeFileSync(join(project, "scenes", "main.tscn"), '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n');

    if ("mcpServers" in app) {
        app.mcpServers.save("gopeak", {
            command: process.execPath,
            args: [join(import.meta.dirname, "..", "test", "support", "mcp-stub.ts")],
            env: { STUB_PROFILE: "gopeak" },
            description: "Godot 4 editor: scenes, nodes, scripts, run and screenshot",
            folders: [project],
        });
        await app.mcp.tools("gopeak", project);
    }

    return project;
}

const phone = await capture();
const browserLoaded = await capture(undefined, false, LOAD_BROWSER_SIZE);
/** The Chrome relay's setting on for one session (PP-636): off, its prompt line and its tool's answer are as before. */
const relayed = "browserRelay" in app.config;

if (relayed) {
    app.config.browserRelay = true;
}

const relay = await capture();

if (relayed) {
    app.config.browserRelay = false;
}

const pinned = await capture(undefined, true);
const project = await godotProject();
const mcp = await capture(project);
const mcpLoaded = await capture(project, false, LOAD_MCP);
const subagent = await captureSubagent();
/**
 * The Grid, a drop-in that comes with pi-phone (PP-701): turned on as its owner does in Settings › Extensions, before the
 * machine is added, so its requests differ from `phone`'s by the Grid alone.
 */
const gridded = existsSync(join(import.meta.dirname, "..", "src", "extensions-bundled", "grid.ts"));

if (gridded) {
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
}

const grid = gridded ? await capture() : phone;
const gridLoaded = gridded ? await capture(undefined, false, LOAD_GRID) : phone;
const loadedNames = JSON.stringify(gridLoaded.messages.map((message) => (message as { toolsAdded?: { name: string }[] }).toolsAdded?.map((each) => each.name)));

if (gridded && !GRID_TOOLS.every((name) => loadedNames.includes(`"${name}"`))) {
    throw new Error(`The grid-loaded request does not carry every tool of the Grid's (${GRID_TOOLS.join(", ")}): ${loadedNames}`);
}

const compacted = await captureCompacted();
const remote = await machine();
const onMachine = await capture(remote.cwd);
/** Every skill file a prompt lists, read now, before the temporary home goes. */
const files: Record<string, string> = {};

for (const request of [phone, onMachine, pinned, mcp, mcpLoaded, browserLoaded, relay, subagent, grid, gridLoaded, compacted]) {
    for (const message of request.messages) {
        for (const match of String(message.sections?.skills ?? "").matchAll(/<location>([^<]+)<\/location>/g)) {
            const path = match[1]!;

            if (existsSync(path)) {
                files[path] = readFileSync(path, "utf8");
            }
        }
    }
}

writeFileSync(out, JSON.stringify({ message: MESSAGE, phone, machine: onMachine, pinned, mcp, "mcp-loaded": mcpLoaded, "browser-loaded": browserLoaded, relay, subagent, grid, "grid-loaded": gridLoaded, compacted, files }));
remote.sshd.kill();
await app.close();
cleanUp();
process.exit(0);
