/**
 * The owner's secrets for Pi (`secrets.ts`): which it may use here, said in its prompt; `secrets_list`; asking a person
 * for one (`secret_request`, a hidden field on the call's card, never the chat); saving a command's output as one
 * (`secret_save`). The hooks keep values out: a `bash` command that names a secret it may not use here is refused, one
 * that uses an ask-first secret waits for a person, and every tool's result has values replaced by `[secret NAME]`, and
 * the values extensions hide in its session (`host.hide`, `hidden.ts`) by their `[label]`.
 * The values themselves reach commands as environment variables, set by the app's `bash` (`app.ts`).
 */
import { obj, opt, str } from "@earendil-works/pi-schema";
import {
    defineExtension,
    defineTool,
    hook,
    section,
    type ToolExecutionResult,
    ToolTask,
} from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { coreSecretFiles } from "../core-secrets.ts";
import type { PocketHost } from "../host.ts";
import { diffPathOf } from "../image-compare.ts";
import { MCP_FOLDER } from "../mcp/config.ts";

/** A redline spec that names a file (a tokens.css), not a plain list (PP-398, `redline.ts`'s `specFrom`). */
const isSpecFile = (spec: string) => /\.css$/i.test(spec.trim()) && !/[\n,;]/.test(spec);
import { namesIn, SECRET_NAME } from "../secrets.ts";
import { SEARCH_FOLDER } from "../session-index.ts";
import { mayUseMachines, NOT_FOR_TEAMMATES } from "./sharing.ts";

const reply = (text: string, isError = false) => ({
    output: [{ type: "text" as const, text }],
    ...(isError ? { isError: true } : {}),
});

/** The longest command secret_save asks about: the card shows it whole. */
export const MAX_SAVE_COMMAND = 1500;

/** How much of a failed secret_save command's standard error is shown: its end. */
const MAX_SAVE_STDERR = 2000;

/** A word shaped like a token: 20 or more characters of a key's alphabet, with a letter and a digit. */
const TOKEN_SHAPED = /[A-Za-z0-9+/=_-]{20,}/g;

/**
 * A failed secret_save command's standard error, safe to show: its end, with the value it may have half-written to
 * stdout, the owner's secrets (`redact`) and every token-shaped word hidden. Standard output itself is never shown.
 */
export function failedSaveStderr(stderr: string, stdout: string, redact: (text: string) => string): string {
    const pieces = [stdout.trim(), ...stdout.split(/\s+/)].filter((piece) => piece.length >= 8).sort((a, b) => b.length - a.length);
    const unvalued = pieces.reduce((text, piece) => text.split(piece).join("[hidden]"), stderr);
    const tail = redact(unvalued).replace(TOKEN_SHAPED, (word) => (/[A-Za-z]/.test(word) && /\d/.test(word) ? "[hidden]" : word)).trim();

    return tail.length > MAX_SAVE_STDERR ? `…${tail.slice(-MAX_SAVE_STDERR)}` : tail;
}

const RULES = `Secrets: the person keeps API keys and tokens in Settings > Secrets, and you use them without seeing them.
- In bash, use a secret as an environment variable by its name: curl -H "Authorization: Bearer $DEEPSEEK_API_KEY" ..., NODE_AUTH_TOKEN=$NPM_TOKEN npm publish, printf '%s' "$NPM_TOKEN" | gh secret set NPM_TOKEN. Only the secrets a command names are set for it.
- Never print, echo, or log a value, and never write one into a file you read back or into the wiki. Output that holds a value shows [secret NAME] instead.
- When you need a secret that is not listed, call secret_request with a name and what it is for: the person types it into a hidden field on the call's card. Never ask anyone to paste a key, token, or password into the chat.
- To keep a value a command makes (gh auth token), use secret_save: the owner sees the whole command on a card first; its output is kept unseen.`;

/** With secrets as a tool (PP-276): how Pi finds the secrets it may use, instead of a list in the prompt. */
const FIND_THEM =
    "Which secrets you may use here: secrets_list (their names, what each is for, and whether a person allows each use; query finds them by words, such as azure devops). Look before you ask the person for one with secret_request.";

/** Every string in a result's JSON, object keys too (pi-pocket 0.22.0's `host.hide` does keys), with values replaced. */
function redactJson(value: JsonValue, redact: (text: string) => string): JsonValue {
    if (typeof value === "string") {
        return redact(value);
    }

    if (Array.isArray(value)) {
        return value.map((item) => redactJson(item, redact));
    }

    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), redactJson(item as JsonValue, redact)]));
    }

    return value;
}

/**
 * The secrets a browser call (PP-32) or a computer call (`computer_act`'s type, PP-178, PP-692; computer_run's values) types by
 * name, or a screenshot's or redline's steps (PP-500), and a line saying so for an approval card; undefined for any other call, or one
 * that names none.
 */
export function browserSecretNames(tool: string, args: Record<string, unknown>): { names: string[]; subject: string } | undefined {
    if (tool === "browser_type" && typeof args.secret === "string") {
        return { names: [args.secret], subject: `Type [secret ${args.secret}] into [${String(args.index)}]` };
    }

    if (tool === "computer_act" && typeof args.secret === "string") {
        const where = args.index !== undefined ? `[${String(args.index)}]` : typeof args.label === "string" ? JSON.stringify(args.label) : "the field in focus";

        return { names: [args.secret], subject: `Fill [secret ${args.secret}] into ${where}${typeof args.app === "string" ? ` of ${args.app}` : ""} on the computer` };
    }

    if ((tool === "browser_run" || tool === "computer_run") && typeof args.values === "object" && args.values !== null) {
        const names = Object.values(args.values as Record<string, unknown>).flatMap((value) =>
            typeof value === "object" && value !== null && typeof (value as { secret?: unknown }).secret === "string" ? [(value as { secret: string }).secret] : [],
        );
        const run = tool === "browser_run" ? "Browser run" : "Computer run";

        return names.length === 0 ? undefined : { names, subject: `${run} "${String(args.goal ?? "").slice(0, 80)}" types ${names.map((name) => `[secret ${name}]`).join(", ")}` };
    }

    // A screenshot's or a redline's steps type a saved secret into a page's password field (PP-500).
    if ((tool === "screenshot" || tool === "redline") && Array.isArray(args.steps)) {
        const names = args.steps.flatMap((step: unknown) =>
            typeof step === "object" && step !== null && typeof (step as { secret?: unknown }).secret === "string" ? [(step as { secret: string }).secret] : [],
        );
        const page = String(args.url ?? args.artifact ?? args.path ?? "").slice(0, 120);

        return names.length === 0 ? undefined : { names, subject: `${tool === "screenshot" ? "Screenshot" : "Redline"} of ${page} types ${names.map((name) => `[secret ${name}]`).join(", ")}` };
    }

    return undefined;
}

/** A tool's result with secrets' values replaced on every channel: what the model reads, programs get, and UIs show. */
export function redactToolResult(result: ToolExecutionResult, redact: (text: string) => string): ToolExecutionResult {
    return {
        ...result,
        ...(result.output === undefined
            ? {}
            : { output: result.output.map((part) => (part.type === "text" ? { ...part, text: redact(part.text) } : part)) }),
        ...(result.details === undefined ? {} : { details: redactJson(result.details, redact) }),
        ...(result.structuredOutput === undefined ? {} : { structuredOutput: redactJson(result.structuredOutput, redact) }),
        // Diagnostics end the result the model reads, so they are redacted too (PP-92).
        ...(result.diagnostics === undefined
            ? {}
            : { diagnostics: result.diagnostics.map((diagnostic) => ({ ...diagnostic, message: redact(diagnostic.message) })) }),
    };
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a command names a store's file by its name (a word such as `config.json`) and names its folder itself
 * (`cd ~/.pi-pocket`), not a folder in it. Only files with an extension: a folder's name (`ssh`) is an ordinary word.
 */
function namedInItsFolder(command: string, store: string, spell: (path: string) => string[]): boolean {
    const name = basename(store);

    if (!name.includes(".") || !new RegExp(`(?:^|[\\s'"=:;|&<>(/])${escaped(name)}(?=$|[\\s'";|&<>)])`).test(command)) {
        return false;
    }

    return spell(dirname(store)).some((folder) => new RegExp(`${folder}/?(?=$|[\\s'";|&<>)])`).test(command));
}

/** A shell variable as a command spells it: `$H`, `${H}`. */
const VARIABLE = "\\$\\{?[A-Za-z_][A-Za-z0-9_]*\\}?";

/** A phone path in `machine_copy` (`/…` or `~/…`); `<machine>:<path>` is on a machine, out of the app's stores. */
const onPhone = (spec: string) => !(spec.indexOf(":") > 0 && !spec.startsWith("/") && !spec.startsWith("~"));

/**
 * The files a call reads (`read`) and writes (`write`), by the tool's own path arguments: `read`, `write` and `edit`,
 * and every other tool that takes a file on the phone (an upload to a page, a copy to a machine, a document's image, a
 * wiki source, a picture saved). Without them, a misled Pi sent the secrets' file to a page with `browser_upload`, or
 * copied the database (private SSH keys) to a machine, where `read` is refused (PP-204).
 */
export function pathsOf(tool: string, args: Record<string, unknown>): { read: string[]; write: string[] } {
    const one = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? [value] : []);

    switch (tool) {
        case "read":
            return { read: one(args.path), write: [] };
        case "write":
        case "edit":
            return { read: one(args.path), write: one(args.path) };
        case "browser_upload":
            return { read: Array.isArray(args.paths) ? args.paths.flatMap(one) : [], write: [] };
        // Its images to edit go to the image model's provider (PP-275); what it makes goes in `images/` of the session.
        case "image_generate":
            return { read: Array.isArray(args.images) ? args.images.flatMap(one) : [], write: [] };
        case "file_to_markdown":
            // It saves the Markdown beside it, too.
            return { read: one(args.path), write: one(args.path).map((path) => `${path}.md`) };
        case "doc_image":
        case "image_markup":
            return { read: one(args.path), write: one(args.out) };
        // Its diff picture goes beside the picture unless `out` names a place.
        case "image_compare":
            return { read: [...one(args.reference), ...one(args.picture)], write: args.out === undefined ? one(args.picture).map(diffPathOf) : one(args.out) };
        case "wiki_ingest":
            return { read: one(args.source).filter((source) => !/^https?:\/\//i.test(source) && args.sourceType !== "text"), write: [] };
        case "interview":
            return { read: one(args.questions).filter((source) => !source.trim().startsWith("{") && !source.trim().startsWith("`")), write: [] };
        case "machine_copy":
            return { read: one(args.from).filter(onPhone), write: one(args.to).filter(onPhone) };
        case "browser_save_pdf":
        case "browser_screenshot":
        case "phone_screenshot":
        case "computer_screenshot":
            return { read: [], write: one(args.path) };
        case "screenshot":
            return { read: one(args.path), write: one(args.save) };
        // A spec that is a tokens.css file is read (a plain list is not a path).
        case "redline":
            return { read: [...one(args.path), ...one(args.spec).filter(isSpecFile)], write: one(args.save) };
        case "browser_redline":
            return { read: one(args.spec).filter(isSpecFile), write: one(args.save) };
        default:
            return { read: [], write: [] };
    }
}

/**
 * Why a call may not run, if it reaches the app's key stores (its ssh folder, the database with the private SSH keys, the
 * secrets' file, the owner token's `config.json`, the push keys' `web-push.json`, Pi's sign-ins in `auth.json`) or writes
 * into the drop-in extensions' folder: a path tool on one, or a command that names one, by its path (also through `~`
 * and `$HOME`) or by its name in a command that names its folder (`cd ~/.pi-pocket && cat config.json`).
 * `cwd`: the session's folder, for relative paths; `agentDir`: Pi's folder (default `~/.pi/agent`).
 */
export function keyStoreRefusal(tool: string, args: Record<string, unknown>, where: { dataDir: string; home: string; cwd: string; agentDir?: string }): string | undefined {
    // The private SSH keys are in app.sqlite since PP-382; pocket.sqlite (Pi Durable's) held them before.
    // The MCP servers' file (PP-523): its headers may hold tokens, and what runs is the owner's to approve.
    // The owner token, the push private key and Pi's sign-ins (PP-563, pi-pocket #308 by @0xSamman).
    // The session search's index (PP-588): the words of every session, the guests' too; Pi reads it through its tools.
    const stores = [
        join(where.dataDir, SEARCH_FOLDER),
        join(where.dataDir, "ssh"),
        join(where.dataDir, "app.sqlite"),
        join(where.dataDir, "pocket.sqlite"),
        join(where.dataDir, "secrets.json"),
        join(where.dataDir, MCP_FOLDER),
        ...coreSecretFiles(where.dataDir, where.agentDir ?? join(where.home, ".pi", "agent")),
    ];
    // How a command may spell a path, as patterns: as it is, from `~`, or from any variable (`H=$HOME; cd $H/.pi/agent`,
    // PP-582). Only a best effort: a shell spells a path in more ways than any check reads, and hiding the values in
    // what comes back (`replaceAll`, parts of them too) is what holds.
    const spell = (path: string) =>
        path.startsWith(`${where.home}/`)
            ? [escaped(path), ...["~", VARIABLE].map((home) => `${home}${escaped(path.slice(where.home.length))}`)]
            : [escaped(path)];
    const names = (command: string, path: string) => spell(path).some((pattern) => new RegExp(pattern).test(command));
    const STORES =
        "The app keeps its keys (SSH keys, its ssh-agent, the secrets, the MCP servers, the owner token, the push keys, Pi's sign-ins) out of Pi's tools: use machine_run, machine_copy, or a session on a machine for machines, and secrets by name in bash.";
    // The owner's drop-in extensions (PP-171): code that runs in the server with the app's host, secrets included, and
    // loads again when its file changes. Only the owner puts files there; Pi's tools do not write or name it.
    const dropIns = join(where.dataDir, "extensions");
    const DROP_INS = `Drop-in extensions (${dropIns}) are the owner's to put in place: Pi's tools do not write there. Write the module elsewhere and install it with extension_install (the owner approves it on a card); it lands off, and Settings > Extensions turns it on.`;

    if (tool === "bash" && typeof args.command === "string") {
        const command = args.command;

        if (names(command, dropIns)) {
            return DROP_INS;
        }

        return stores.some((store) => names(command, store)) || stores.some((store) => namedInItsFolder(command, store, spell)) || /\bSSH_AUTH_SOCK\b|\bssh-add\b/.test(command)
            ? STORES
            : undefined;
    }

    const { read, write } = pathsOf(tool, args);
    const base = where.cwd.startsWith("/") ? where.cwd : process.cwd();
    const absolute = (path: string) => resolve(base, path.replace(/^~(?=\/|$)/, where.home));

    if (write.map(absolute).some((path) => path === dropIns || path.startsWith(`${dropIns}/`))) {
        return DROP_INS;
    }

    return [...read, ...write].map(absolute).some((path) => stores.some((store) => path === store || path.startsWith(`${store}/`) || path.startsWith(`${store}-`))) ? STORES : undefined;
}

export default function createSecrets(host: PocketHost) {
    const { secrets } = host;
    /** Why a call may not run, if it reaches the app's key stores (`keyStoreRefusal`). */
    const keyStores = (tool: string, args: Record<string, unknown>, cwd: string): string | undefined =>
        keyStoreRefusal(tool, args, { dataDir: host.dataDir, home: homedir(), cwd, agentDir: host.agentDir });
    const cwdOf = async (api: { agent?: (context: never) => Promise<{ cwd?: string }> }, context: unknown) =>
        (await api.agent?.(context as never))?.cwd ?? "";

    const list = defineTool({
        name: "secrets_list",
        description:
            "The secrets you may use in this session's folder: name, what it is for, and whether a call using it waits for a person. Never their values. query: only those whose name or description has all these words.",
        parameters: obj({
            query: opt(str({ description: "Words to find in a secret's name or description, such as azure devops" })),
        }, { open: true }),
        replay: "safe",
        execute: async (args, api, context) => {
            const all = secrets.usableIn(await cwdOf(api, context));
            const words = (args.query ?? "").toLowerCase().split(/[\s,]+/).filter((word) => word !== "");
            const usable = all.filter((secret) => words.every((word) => `${secret.name} ${secret.description}`.toLowerCase().includes(word)));

            return reply(
                usable.length === 0
                    ? all.length === 0
                        ? "No secrets here. Ask for one with secret_request."
                        : `None of the ${all.length} secrets here match "${args.query}". Try other words, or none to list them all; ask for a new one with secret_request.`
                    : usable
                          .map(
                              (secret) =>
                                  `$${secret.name}${secret.description === "" ? "" : ` — ${secret.description}`}${secret.ask ? " (a person allows each use)" : ""}`,
                          )
                          .join("\n"),
            );
        },
    });

    const request = defineTool({
        name: "secret_request",
        description:
            "Ask the person for a secret (an API key, token, or password). They type it into a hidden field on this call's card; it is stored in Settings > Secrets and never enters the chat. Then use it in bash as $NAME.",
        parameters: obj({
            name: str({ description: "An environment variable's name: capitals, digits, _ (DEEPSEEK_API_KEY)" }),
            description: str({ description: "What it is for and where to get it, shown to the person" }),
        }, { open: true }),
        // Waiting for a person: after a restart it asks again.
        replay: "safe",
        execute: async (args, api, context) => {
            if (!SECRET_NAME.test(args.name)) {
                return reply(`${args.name} is not a secret's name: use capitals, digits, and _, such as DEEPSEEK_API_KEY.`, true);
            }

            const before = secrets.get(args.name)?.updatedAt;
            const answer = await host.approvals.request(
                {
                    id: `secret-${String(api.taskId)}-${api.callId}`,
                    conversationId: api.conversationId,
                    taskId: api.taskId,
                    callId: api.callId,
                    tool: "secret_request",
                    subject: args.name,
                    reason: args.description,
                    form: { type: "secret", name: args.name, description: args.description },
                    createdAt: Date.now(),
                },
                context,
            );

            if (!answer.allow) {
                return reply(`${answer.by === "superseded" ? "The request was replaced" : `${answer.by} declined`}: there is no ${args.name}.`, true);
            }

            const after = secrets.get(args.name);

            if (after === undefined || after.updatedAt === before) {
                return reply(`${args.name} was not saved.`, true);
            }

            const cwd = await cwdOf(api, context);

            return reply(
                secrets.allowed(args.name, cwd)
                    ? `Saved ${args.name}. Use it in bash as $${args.name}.`
                    : `Saved ${args.name}, but it may not be used in this folder (Settings > Secrets).`,
            );
        },
    });

    const save = defineTool({
        name: "secret_save",
        description:
            "Run a command where this session's bash runs (the phone, or its machine), with the secrets it names ($NAME), and store its standard output as a secret, without showing it to anyone: for a key a command makes or prints (gh auth token, openssl rand -hex 32). A failed command shows its standard error, secrets hidden.",
        parameters: obj({
            name: str({ description: "An environment variable's name: capitals, digits, _" }),
            command: str({ description: "The command whose standard output is the value" }),
            description: str({ description: "What it is for" }),
        }, { open: true }),
        execute: async (args, api, context) => {
            if (!SECRET_NAME.test(args.name)) {
                return reply(`${args.name} is not a secret's name: use capitals, digits, and _.`, true);
            }

            // It runs a command Pi chose and keeps its output: the owner's, and only after they read the whole command on
            // a card (pi-pocket's review of our port, TannerMidd/pi-pocket-extensions#28; pi-phone has no other guard).
            const asker = host.requesterOf(api.conversationId as never);

            if (asker === undefined || host.person(asker).role !== "owner") {
                return reply("secret_save is the owner's: it runs a command and keeps its output as a secret. Ask the owner, or use secret_request.", true);
            }

            if (args.command.length > MAX_SAVE_COMMAND) {
                return reply(
                    `The command is ${args.command.length} characters; the card that asks the owner shows at most ${MAX_SAVE_COMMAND.toLocaleString("en")}. Use a shorter one (a script it runs, say). Nothing ran.`,
                    true,
                );
            }

            // The secrets it names reach it as bash's do (`$OP_SERVICE_ACCOUNT_TOKEN`), by the same folder and machine rules.
            const cwd = await cwdOf(api, context);
            const named = namesIn(args.command).filter((name) => secrets.get(name) !== undefined);
            const refused = named.filter((name) => !secrets.allowed(name, cwd));

            if (refused.length > 0) {
                return reply(`${refused.map((name) => `$${name}`).join(", ")} may not be used in this folder: the person allows it in Settings > Secrets. Nothing ran.`, true);
            }

            const answer = await host.approvals.request(
                {
                    id: `secret-save-${String(api.taskId)}-${api.callId}`,
                    conversationId: api.conversationId,
                    taskId: api.taskId,
                    callId: api.callId,
                    tool: "secret_save",
                    subject: args.command,
                    reason: `Run this and save its output as $${args.name}: ${args.description}`,
                    createdAt: Date.now(),
                },
                context,
            );

            if (!answer.allow) {
                return reply(`${answer.by === "superseded" ? "The request was replaced" : `${answer.by} declined`}: nothing ran, and nothing was saved.`, true);
            }

            const env = secrets.environment(named, cwd);
            let stdout = "";
            let stderr = "";

            secrets.used(Object.keys(env));

            // Where the session's bash runs: the phone, or its machine (pi-env sends `env` inside the exec request).
            const result = await host.envOf(cwd).exec(
                args.command,
                {
                    timeout: 120,
                    env,
                    // Standard output is the value; standard error is kept only to say why a command failed.
                    onOutput: (text, _context, info) => {
                        if (info.stream === "stdout") {
                            stdout += text;
                        } else {
                            stderr = (stderr + text).slice(-4 * MAX_SAVE_STDERR);
                        }
                    },
                },
                context,
            );

            if (!result.ok) {
                return reply(`The command did not run: ${result.error.message}`, true);
            }

            const value = stdout.trim();
            const hide = (text: string) => secrets.redact(value === "" ? text : text.split(value).join(`[secret ${args.name}]`));

            // Never its standard output, which may be the value half-written (pi-pocket's review of our port, 2026-10-26).
            // Its standard error says why it failed (PP-439): shown with the secrets and anything shaped like a token hidden.
            if (result.value.exitCode !== 0) {
                const said = failedSaveStderr(stderr, stdout, (text) => secrets.redact(text, api.conversationId));

                return reply(
                    `The command failed (exit ${result.value.exitCode}); nothing was saved. Its standard output is not shown, since it may hold the value. ${said === "" ? "It wrote nothing on standard error." : `Its standard error, with secrets and token-shaped words hidden:\n${said}`}`,
                    true,
                );
            }

            try {
                secrets.set(args.name, { value, description: args.description });
            } catch (error) {
                return reply(hide(error instanceof Error ? error.message : String(error)), true);
            }

            return reply(`Saved ${args.name} (${value.length} characters). Use it in bash as $${args.name}.`);
        },
    });

    return defineExtension({
        name: "pocket-secrets",
        tools: [list, request, save],
        sections: [
            section("secrets", async (input) => {
                // With secrets as a tool (PP-276), the section does not change as secrets come and go: the list is
                // secrets_list's, and a new secret is said by the call that asked for it.
                if (host.contextPolicy(input.conversationId).secrets === "tool") {
                    return `${RULES}\n${FIND_THEM}`;
                }

                const usable = secrets.usableIn(input.agent.cwd ?? "");
                const names =
                    usable.length === 0
                        ? "None are set for this folder yet."
                        : `Here you may use: ${usable.map((secret) => `$${secret.name}${secret.description === "" ? "" : ` (${secret.description})`}${secret.ask ? " [a person allows each use]" : ""}`).join("; ")}.`;

                return `${RULES}\n${names}`;
            }),
        ],
        hooks: [
            hook(ToolTask, {
                // A command naming a secret: refused where it may not be used, held for a person where it asks first.
                beforeTool: async (call, api, context) => {
                    // The app's own secrets as they are now (a sign-in refreshed, say): hidden in what this call gives back.
                    host.coreSecrets?.sync();

                    const args = call.arguments as Record<string, unknown>;
                    const paths = pathsOf(call.name, args);
                    // The session's folder only for a call with paths: relative ones are from there.
                    const guarded =
                        call.name === "bash" || paths.read.length + paths.write.length > 0 ? keyStores(call.name, args, paths.read.length + paths.write.length > 0 ? await cwdOf(api as never, context) : "") : undefined;

                    if (guarded !== undefined) {
                        return { block: guarded };
                    }

                    // machine_run runs a command as bash does, on a machine: the same rules for the secrets it names. Pi's browser
                    // types a secret by name (browser_type's secret, browser_run's { secret } values; PP-32), and so does Pi's
                    // computer (computer_act's secret): the same rules too.
                    const browserSecrets = browserSecretNames(call.name, call.arguments as Record<string, unknown>);

                    if (call.name !== "bash" && call.name !== "machine_run" && browserSecrets === undefined) {
                        return undefined;
                    }

                    const command = browserSecrets === undefined ? (call.arguments as { command?: unknown }).command : browserSecrets.subject;

                    if (typeof command !== "string") {
                        return undefined;
                    }

                    const named = (browserSecrets?.names ?? namesIn(command)).filter((name) => secrets.get(name) !== undefined);

                    if (named.length === 0) {
                        return undefined;
                    }

                    // A teammate's message in a shared session (PP-57): the owner's secrets only where the share allows.
                    if (!mayUseMachines(host, Number(api.conversationId))) {
                        return { block: NOT_FOR_TEAMMATES };
                    }

                    const cwd = await cwdOf(api as never, context);
                    const refused = named.filter((name) => !secrets.allowed(name, cwd));

                    if (refused.length > 0) {
                        return {
                            block: `${refused.map((name) => `$${name}`).join(", ")} may not be used in this folder: the person allows it in Settings > Secrets.`,
                        };
                    }

                    const asking = named.filter((name) => secrets.get(name)?.ask === true);

                    if (asking.length > 0) {
                        const answer = await host.approvals.request(
                            {
                                id: `secret-use-${String(api.taskId)}-${call.id}`,
                                conversationId: api.conversationId,
                                taskId: api.taskId,
                                callId: call.id,
                                tool: call.name,
                                subject: command,
                                reason: `Uses ${asking.map((name) => `$${name}`).join(", ")}`,
                                createdAt: Date.now(),
                            },
                            context,
                        );

                        if (!answer.allow) {
                            return { block: `${answer.by} did not allow this use of ${asking.map((name) => `$${name}`).join(", ")}.` };
                        }
                    }

                    return undefined;
                },
                // Every result, with secrets' values, and the values extensions hide in this session (`host.hide`),
                // replaced before it is stored and reaches the model.
                // The app's own secrets are read again first: a sign-in the call itself refreshed is hidden too (PP-563).
                afterTool: (_call, result, api): ToolExecutionResult | undefined => {
                    host.coreSecrets?.sync();

                    // Keys found by their shape too, with no values to replace (PP-578).
                    return redactToolResult(result, (text) => secrets.redact(text, api.conversationId));
                },
            }),
        ],
    });
}
