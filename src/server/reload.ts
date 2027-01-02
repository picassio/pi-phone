/**
 * Live editing. Extension modules are imported again when they change and installed under the same names, which
 * replaces them in one step: a tool call already running finishes on the old code, the next one uses the new code.
 * Web files only need the browsers to reload.
 *
 * Modules come from three folders: Pi Pocket's own (`src/server/extensions/`), the drop-ins that come with pi-phone
 * (`src/extensions-bundled/`, PP-706: written against the drop-in API alone, loaded and checked as drop-ins, updated
 * with the app, never removed), and the owner's drop-ins (`extensions/` in the data folder). Both kinds of drop-in load
 * after the built-in modules and stay off until the owner turns them on. The owner
 * can turn modules off and on from the app. A module that is off is not loaded, and turning one off uninstalls what
 * it installed; a tool call already running still finishes. What a module adds to the app (routes, a browser module,
 * commands) is kept by `ExtensionWebs` and goes in and out with its extensions.
 */
import {
    accessSync,
    constants,
    existsSync,
    type FSWatcher,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    watch,
    writeFileSync,
} from "node:fs";
import { basename, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";
import type { Extension, Registry } from "@earendil-works/pi-durable";
import { describe } from "./errors.ts";
import { ExtensionWebs, OLDEST_POCKET_API, POCKET_API } from "./extension-web.ts";
import type { ExtensionModule, PocketHost, WebAccess } from "./host.ts";
import { EXTRA_USAGE_REASON, extraUsageNames } from "./tool-names.ts";

/**
 * How long a module may take to load (its import, and an async default export) before its load fails. At the server's
 * start the modules share it: once it is spent, each module after has a fifteenth of it (2 s).
 */
const LOAD_LIMIT_MS = 30_000;
/** Loads so far in this process: each import of a module gets an address of its own. */
let imports = 0;

/** Built-in extension modules, in install order. Other `.ts` files in the directory load after them, by name. */
const ORDER = [
    "prompt.ts",
    "artifacts.ts",
    "screenshot.ts",
    "images.ts",
    "media.ts",
    "browser.ts",
    "subagents.ts",
    "agent-teams.ts",
    "schedules.ts",
    "goals.ts",
    "self-compact.ts",
    "total-recall.ts",
    "plan.ts",
    "guard.ts",
    "codemode.ts",
    "ci-watch.ts",
    "sessions.ts",
    "pi-sessions.ts",
    "secrets.ts",
    "interview.ts",
    "web.ts",
    "openui.ts",
    "design.ts",
    "formal.ts",
    "extension-builder.ts",
    "pstack.ts",
    "machines.ts",
    "phone.ts",
    "computer.ts",
    "team.ts",
    "para.ts",
    "docs.ts",
    "sharing.ts",
    "projects.ts",
    "library.ts",
    "memory.ts",
    "pip.ts",
    "triggers.ts",
    "gallery.ts",
    "onboarding.ts",
];

/** The built-in modules' names (their files' without `.ts`): a drop-in with one of them is never loaded. */
export const BUILT_IN_MODULES: ReadonlySet<string> = new Set(
    ORDER.map((file) => file.replace(/\.ts$/, "")),
);
/**
 * Modules the app cannot work without: always on. Secrets too: bash gets their values from the app itself, and without
 * this module their redaction from other tools' results, and ask-first approvals, would stop.
 */
const REQUIRED = new Set(["prompt.ts", "secrets.ts", "policy.ts"]);
/** Built-in modules that stay off until the owner turns them on. Drop-ins all do. */
const OFF_BY_DEFAULT = new Set(["guard.ts", "agent-teams.ts", "projects.ts"]);
const TITLES: Record<string, string> = {
    "prompt.ts": "System prompt",
    "artifacts.ts": "Artifacts",
    "images.ts": "Images",
    "media.ts": "Media",
    "browser.ts": "Browser",
    "subagents.ts": "Subagents",
    "agent-teams.ts": "Agent Teams",
    "schedules.ts": "Scheduled messages",
    "goals.ts": "Done when",
    "self-compact.ts": "Compact while waiting",
    "total-recall.ts": "Total Recall",
    "plan.ts": "Plan mode",
    "guard.ts": "Lancet Guard",
    "codemode.ts": "Codemode",
    "ci-watch.ts": "CI watch",
    "sessions.ts": "Other sessions",
    "secrets.ts": "Secrets",
    "policy.ts": "Role policy",
    "team.ts": "Team",
    "docs.ts": "Documents",
    "sharing.ts": "Sharing sessions",
    "interview.ts": "Interview",
    "web.ts": "Web access",
    "openui.ts": "Interactive answers",
    "design.ts": "Design & video",
    "formal.ts": "Formal checks",
    "extension-builder.ts": "Extension builder",
    "pstack.ts": "pstack commands",
    "machines.ts": "Machine tools",
    "phone.ts": "Phone control",
    "computer.ts": "Computer control",
    "para.ts": "Wiki (PARA)",
    "projects.ts": "Projects",
    "library.ts": "Skills & commands",
    "memory.ts": "Memory",
    "pip.ts": "PiP",
    "triggers.ts": "Triggers",
    "gallery.ts": "Extension gallery",
    "onboarding.ts": "Getting started",
    // A drop-in that comes with pi-phone (PP-701).
    "grid.ts": "Grid",
};

/**
 * Names Pi Pocket keeps for itself, whether the module that uses them is on or off. Installing an extension, or a tool,
 * with a name already taken replaces it in place, so a drop-in that used one would quietly replace a built-in (or be
 * replaced by it when the built-in is turned on), and turning the drop-in off would remove the built-in too.
 */
export const RESERVED_EXTENSIONS = /^(pocket-.*|coding-tools)$/;

/**
 * The tools of Pi Durable's coding tools and of the built-in modules, kept in step with what they install by hand: a
 * module that is off cannot be asked without running it. test/drop-ins.test.ts turns every built-in module on and fails
 * when one installs a tool this lacks. Tools installed now count as built-in too (`#checkNames`).
 */
export const BUILT_IN_TOOLS: ReadonlySet<string> = new Set([
    "read",
    "write",
    "edit",
    "bash",
    "artifact",
    "browser",
    "subagent",
    // A subagent's step (PP-600): offered only to subagents, from their spawn on.
    "subagent_step",
    "plan_steps",
    "models",
    "review",
    "team",
    "schedule",
    "codemode",
    "memory",
    "sessions",
    "session_read",
    "session_search",
    "session_entries",
    "session_sketch",
    "session_facts",
    "session_start",
    "session_send",
    "session_unsend",
    "session_follow",
    "session_wait",
    "wiki_query",
    "wiki_read",
    "wiki_edit",
    "wiki_write",
    "wiki_move",
    "wiki_ingest",
    "wiki_lint",
    "wiki_summarize",
    "wiki_migrate",
    "secrets_list",
    // The app's own MCP extension (`mcp/admin.ts`, PP-527); its servers' tools are mcp__<server>__<tool>.
    "list_mcp_servers",
    "set_mcp_server",
    // The app's own site tools extension (`sites/tools.ts`, PP-670); a site's tools are site_<site>_<name>.
    "site_list",
    "site_pack_save",
    "site_learn",
    "site_tool_save",
    "site_tool_set",
    "site_sign_in",
    "secret_request",
    "secret_save",
    "interview",
    "interview_withdraw",
    "web_search",
    // Offered only while xAI is signed in (PP-659).
    "x_search",
    "fetch_content",
    "file_to_markdown",
    "openui_guide",
    "machine_run",
    "machine_copy",
    "machine_add",
    "machine_tools",
    "machine_rekey",
    "phone_control",
    "phone_screen",
    "phone_act",
    "phone_screenshot",
    "computer_control",
    "computer_screen",
    "computer_act",
    "computer_run",
    "computer_screenshot",
    "computer_sign_in",
    "guide",
    "show_screen",
    "session_stop",
    "session_archive",
    "session_remove",
    "session_fork",
    "session_new_context",
    "session_compact",
    "compact_self",
    // Total Recall (PP-651): this session's own history after a compaction.
    "transcript_search",
    "transcript_read",
    "session_schedule",
    "approvals",
    "watch_pr",
    "repo_watch",
    "session_watch_pr",
    "pi_sessions",
    "pi_session_import",
    "continue_in_pi",
    "pi_bring_back",
    "project_list",
    "project_create",
    "task_list",
    "task_get",
    "task_create",
    "task_update",
    "task_comment",
    "task_run",
    "project_update",
    "project_team",
    "task_link_session",
    "project_share",
    "project_delete",
    "task_delete",
    "task_cancel_run",
    "task_diff",
    "task_merge",
    "board_mode",
    "project_wiki_search",
    "project_wiki_read",
    "project_wiki_write",
    "project_wiki_edit",
    "team_people",
    "team_invite",
    "team_person",
    "team_roles",
    "team_role_save",
    "team_role_delete",
    "team_audit",
    "team_server",
    "session_groups",
    "session_group_create",
    "session_group_rename",
    "session_group_pin",
    "session_group_fold",
    "session_group_order",
    "session_group_move",
    "session_group_delete",
    "background_processes",
    "jobs",
    "artifacts_list",
    "team_providers",
    "team_provider_add",
    "team_provider_access",
    "team_provider_remove",
    "team_machines",
    "team_machine_add",
    "team_machine_access",
    "team_machine_remove",
    "doc_search",
    "doc_list",
    "doc_read",
    "doc_history",
    "doc_write",
    "doc_edit",
    "doc_move",
    "doc_delete",
    "doc_restore",
    "doc_image",
    "sessions_shared",
    "session_share",
    "session_unshare",
    "screenshot",
    "image_markup",
    "image_compare",
    "image_generate",
    "media",
    "video_ask",
    "video_generate",
    "audio_transcribe",
    "audio_speak",
    "browser_open",
    "browser_snapshot",
    "browser_click",
    "browser_type",
    "browser_select",
    "browser_hover",
    "browser_drag",
    "browser_focus",
    "browser_select_text",
    "browser_permission",
    "browser_upload",
    "browser_save_pdf",
    "browser_new_tab",
    "browser_tabs",
    "browser_size",
    "browser_scroll",
    "browser_press",
    "browser_back",
    "browser_forward",
    "browser_text",
    "browser_eval",
    "browser_network",
    "browser_relay",
    "browser_layout_check",
    "browser_redline",
    "redline",
    "browser_screenshot",
    "browser_wait",
    "browser_run",
    "browser_sign_in",
    "browser_ask_code",
    "browser_ask_user",
    "browser_attach",
    "browser_detach",
    "browser_close",
    "watch_ci",
    "session_settle",
    "board_settings",
    "devices",
    "device_sign_out",
    "sign_out_everywhere",
    "settings",
    "setting_change",
    "app_action",
    "extension_install",
    "extension_inspect",
    "extension_create",
    "extension_made",
    "skill_save",
    "command_save",
    "library_pin",
    "library_list",
    "library_undo",
    "library_delete",
    "system_prompt_save",
    "system_prompt_list",
]);

/**
 * Pi Pocket's own modules, the drop-ins that come with pi-phone (`bundled`: drop-ins in every way, but in the app's own
 * folder, updated with it and never removed), or the owner's from the drop-in folder.
 */
export type ModuleSource = "built-in" | "bundled" | "drop-in";

export interface ExtensionInfo {
    file: string;
    title: string;
    source: ModuleSource;
    /** Where a drop-in's file is. */
    path?: string;
    /** The first sentence of the module's doc comment. */
    summary: string;
    enabled: boolean;
    required: boolean;
    /**
     * What the module installed: each extension's tools (and which of them say they only read), the hooks' handlers,
     * prompt sections, and the tools and sections it wraps (`tool bash`).
     */
    extensions: {
        name: string;
        tools: string[];
        readOnlyTools: string[];
        hooks: string[];
        sections: string[];
        wraps: string[];
    }[];
    /**
     * What it adds to the app: its routes (`GET status`), who loads its browser module, when it has one, the widest
     * access of the two, and its commands (`conversation /name`, `global /name`).
     */
    web?: { routes: string[]; client?: WebAccess; access?: WebAccess; commands?: string[] };
    /** Why the module is not loaded, when it failed. */
    error?: string;
    /** When the app refused the module (a drop-in), why, for the Extensions sheet to say in its own words. */
    refused?: Refusal;
}

/**
 * Why the app refused a drop-in rather than load it:
 * - `tool-names`: its tools have built-in tools' names (the built-in ones win, so the whole module is refused);
 * - `extra-usage`: its tools are named `mcp_` and anything but a second `_`, which Anthropic bills as extra usage
 *   (PP-533, `tool-names.ts`): offered once, they would fail every request of a session on a Claude subscription;
 * - `nothing`: it returned no extensions and added nothing, and `missing` are the host members it looked for that
 *   pi-phone does not have (pi-pocket's `host.browser`, say); empty when it is not known why;
 * - `typebox`: it builds its tool schemas with TypeBox, which drop-ins no longer get since Pi 1.5 (`typeBoxUse`), and
 *   `uses` says how.
 */
export type Refusal =
    | { kind: "tool-names"; names: string[] }
    | { kind: "extra-usage"; names: string[] }
    | { kind: "nothing"; missing: string[] }
    | { kind: "typebox"; uses: string };

/** The start of a `typebox` refusal's reason; the extension-builder skill's `check.mjs` says the same. */
export const TYPEBOX_REFUSAL = "build its tool schemas with @earendil-works/pi-schema (obj, str, opt, arr, union, …)";

/**
 * How a drop-in's source uses TypeBox, or undefined. Pi 1.5's pi-ai no longer exports TypeBox's `Type`, and pi-phone
 * keeps one way to build tool schemas, pi-schema, for drop-ins too (the owner's decision, 2026-11-03): no TypeBox shim.
 * The extension-builder skill's `check.mjs` looks for the same.
 */
export function typeBoxUse(source: string): string | undefined {
    for (const match of source.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']@earendil-works\/pi-ai["']/g)) {
        const names = (match[1] ?? "").split(",").map((name) => name.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]);

        if (names.includes("Type")) {
            return "it imports Type from @earendil-works/pi-ai, TypeBox's, which Pi 1.5 no longer has";
        }
    }

    if (/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](?:typebox|@sinclair\/typebox)(?:\/[^"']*)?["']/.test(source)) {
        return "it imports TypeBox (typebox), which drop-ins do not use since Pi 1.5";
    }

    return undefined;
}

/** Whether a tool's schema, or a part of it, was built with TypeBox: TypeBox 1 marks each with `~kind`. */
function builtWithTypeBox(schema: unknown): boolean {
    if (Array.isArray(schema)) {
        return schema.some(builtWithTypeBox);
    }

    if (typeof schema !== "object" || schema === null) {
        return false;
    }

    return "~kind" in schema || Object.values(schema).some(builtWithTypeBox);
}

/** A drop-in the app refuses to load, with why (`ExtensionInfo.refused`). */
export class Refused extends Error {
    readonly refusal: Refusal;

    constructor(refusal: Refusal) {
        super(
            refusal.kind === "tool-names"
                ? `its tools ${refusal.names.join(", ")} have built-in tools' names, and the built-in ones win: rename them in the module`
                : refusal.kind === "extra-usage"
                  ? `its tools ${refusal.names.join(", ")} are named mcp_ and one underscore: ${EXTRA_USAGE_REASON}. Rename them in the module, not starting with mcp_`
                  : refusal.kind === "typebox"
                    ? `${TYPEBOX_REFUSAL}: ${refusal.uses}`
                    : refusal.missing.length > 0
                      ? `it added nothing: it needs ${refusal.missing.map((name) => `host.${name}`).join(", ")}, which pi-phone does not have yet`
                      : "it added nothing (it may need host.browser, which pi-phone does not have yet)",
        );
        this.refusal = refusal;
    }
}

/**
 * The host as a drop-in gets it, noting the members it looks for that the host does not have: a module that checks for
 * one (pi-pocket's `host.browser`) and returns nothing is refused saying which.
 */
function noticingMissing(host: PocketHost, missing: Set<string>, module: string): PocketHost {
    // Its own data, kept for each person (PP-706): `host.data`, the drop-in's alone.
    let data: ReturnType<PocketHost["dataFor"]> | undefined;

    return new Proxy(host, {
        get(target, property) {
            if (property === "data") {
                data ??= target.dataFor(module);

                return data;
            }

            if (typeof property === "string" && !(property in target)) {
                missing.add(property);
            }

            return Reflect.get(target, property, target) as unknown;
        },
    });
}

type Module = { file: string; directory: string; source: ModuleSource };

/** A drop-in, the owner's or one that comes with pi-phone: loaded with the drop-in API only, and checked as such. */
const isDropIn = (module: Module) => module.source !== "built-in";

/** Extension modules in a folder: `.ts` files, except tests and files starting with `_`. A missing folder has none. */
function moduleFiles(directory: string): string[] {
    try {
        return readdirSync(directory).filter(
            (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.startsWith("_"),
        );
    } catch {
        return [];
    }
}

/**
 * Make the drop-in folder, with a `node_modules` link to Pi Pocket's own packages. Drop-ins then import
 * `@earendil-works/pi-durable` and the rest as built-in modules do, and get the very modules the server runs. A
 * `node_modules` folder the owner made there stays as it is; a link to another place is replaced.
 */
export function prepareDropInFolder(directory: string, appModules: string): void {
    mkdirSync(directory, { recursive: true });
    // A junction on Windows: no administrator rights needed.
    keepLink(
        join(directory, "node_modules"),
        appModules,
        process.platform === "win32" ? "junction" : "dir",
    );
}

/** The first line of a copy of the types that Pi Pocket made where it cannot link: it refreshes only such a copy. */
const TYPES_COPY =
    "// A copy of Pi Pocket's types/pocket.d.ts: Pi Pocket refreshes it at each start. Edits here are lost.\n";

/**
 * Link `_pocket.d.ts` in the drop-in folder to Pi Pocket's public types (`types/pocket.d.ts`), so a drop-in imports them
 * from beside it on any machine. Its leading `_` keeps it from loading as a module. A link that leads to a file that can
 * be read stays as it is, wherever it leads (the owner's own checkout, say); a link to nowhere is made again. A file the
 * owner made stays as it is. Where links cannot be made (Windows, or a file system that refuses them with `EPERM`), it
 * is a copy instead, refreshed when the types change.
 */
export function linkTypes(directory: string, types: string): void {
    const link = join(directory, "_pocket.d.ts");
    let found: ReturnType<typeof lstatSync> | undefined;

    try {
        found = lstatSync(link);
    } catch {
        // Missing: made below.
    }

    if (found?.isSymbolicLink() === true) {
        try {
            accessSync(link, constants.R_OK);

            if (statSync(link).isFile()) {
                return;
            }
        } catch {
            // A link to nowhere, or to something unreadable: made again below.
        }

        rmSync(link, { force: true });
    } else if (found !== undefined) {
        if (found.isFile() && readFileSync(link, "utf8").startsWith(TYPES_COPY)) {
            copyTypes(link, types);
        }

        return;
    }

    if (process.platform !== "win32") {
        try {
            symlinkSync(types, link, "file");

            return;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EPERM") {
                throw error;
            }
        }
    }

    copyTypes(link, types);
}

/** Write a copy of the types at `link`, unless it is the same already. */
function copyTypes(link: string, types: string): void {
    const content = TYPES_COPY + readFileSync(types, "utf8");

    try {
        if (readFileSync(link, "utf8") === content) {
            return;
        }
    } catch {
        // Missing: written below.
    }

    writeFileSync(link, content);
}

/** Make `link` lead to `target`, unless it does already, or is a file or folder of its own. */
function keepLink(link: string, target: string, type: "dir" | "file" | "junction"): void {
    let current: string | undefined;

    try {
        if (!lstatSync(link).isSymbolicLink()) {
            return;
        }

        current = realpathSync(link);
    } catch {
        // Missing, or a link to nowhere: made below.
    }

    if (current === realpathSync(target)) {
        return;
    }

    rmSync(link, { force: true });
    symlinkSync(target, link, type);
}

export class ExtensionLoader {
    readonly #registry: Registry;
    readonly #host: PocketHost;
    readonly #builtIn: string;
    readonly #bundled: string | undefined;
    readonly #dropIn: string | undefined;
    readonly #choice: (file: string) => boolean | undefined;
    readonly #webs: ExtensionWebs;
    /** Extension names each file installed, to uninstall the ones a new version no longer provides. */
    readonly #installed = new Map<string, Extension[]>();
    readonly #errors = new Map<string, string>();
    /** Why each refused drop-in was refused (its error is in `#errors` too). */
    readonly #refusals = new Map<string, Refusal>();
    readonly #timers = new Map<string, NodeJS.Timeout>();
    /** Drop-ins already reported for having a built-in module's name, so each is reported once. */
    readonly #clashes = new Set<string>();
    readonly #watchers: FSWatcher[] = [];
    readonly #notify: (level: "info" | "warning" | "error", message: string) => void;
    /**
     * Each file's latest load, counted. A load counts only while it is the latest: one that finishes after a newer load
     * started, or after the module was turned off or removed, or after the server began to stop, installs nothing.
     */
    readonly #generations = new Map<string, number>();
    readonly #loadLimitMs: number;
    /** The folder of each file's latest load: its removal from that folder takes that version away. */
    readonly #sources = new Map<string, string>();
    /** Each module file's stamp at its latest load (`stampOf`): an event that leaves the file so loads nothing (PP-381). */
    readonly #stamps = new Map<string, string | undefined>();
    /** How to end each load still waiting for its module: the server stopping ends them. */
    readonly #waiting = new Set<() => void>();
    #closed = false;

    /**
     * `folders` are where the built-in modules and the owner's drop-ins are. `choice` says whether the owner turned a
     * module on (true) or off (false), or never chose (undefined, so the module's default applies). It is read again
     * on every load. `webs` keeps what modules add to the app. `notify` tells about modules (loaded, failed, removed):
     * the owner's, as a module's errors can name the server's folders or quote what a provider said.
     */
    constructor(
        registry: Registry,
        host: PocketHost,
        folders: { builtIn: string; bundled?: string; dropIn?: string },
        choice: (file: string) => boolean | undefined = () => undefined,
        options: {
            webs?: ExtensionWebs;
            notify?: (level: "info" | "warning" | "error", message: string) => void;
            /** How long a load may take; tests make it short. */
            loadLimitMs?: number;
        } = {},
    ) {
        this.#registry = registry;
        this.#host = host;
        this.#builtIn = folders.builtIn;
        this.#bundled = folders.bundled;
        this.#dropIn = folders.dropIn;
        this.#choice = choice;
        this.#webs = options.webs ?? new ExtensionWebs();
        this.#notify = options.notify ?? ((level, message) => host.notice(level, message));
        this.#loadLimitMs = options.loadLimitMs ?? LOAD_LIMIT_MS;
    }

    /**
     * Every module, built-in ones first in install order, then those that come with pi-phone, then the owner's. A drop-in
     * with the name of a module of the app's (built-in or bundled) is left out.
     */
    #modules(): Module[] {
        const present = moduleFiles(this.#builtIn);
        const builtIn = [
            ...ORDER.filter((file) => present.includes(file)),
            ...present.filter((file) => !ORDER.includes(file)).sort(),
        ];
        const bundled = this.#bundled === undefined ? [] : moduleFiles(this.#bundled).filter((file) => !builtIn.includes(file)).sort();
        const dropIns = this.#dropIn === undefined ? [] : moduleFiles(this.#dropIn).sort();

        return [
            ...builtIn.map((file) => ({
                file,
                directory: this.#builtIn,
                source: "built-in" as const,
            })),
            ...bundled.map((file) => ({ file, directory: this.#bundled!, source: "bundled" as const })),
            ...dropIns
                .filter((file) => !builtIn.includes(file) && !bundled.includes(file))
                .map((file) => ({ file, directory: this.#dropIn!, source: "drop-in" as const })),
        ];
    }

    #module(file: string): Module | undefined {
        return this.#modules().find((module) => module.file === file);
    }

    /**
     * The app's own modules' files, built-in and those that come with pi-phone: a drop-in of one of these names is never
     * loaded, nor installed.
     */
    builtInFiles(): string[] {
        return [...moduleFiles(this.#builtIn), ...(this.#bundled === undefined ? [] : moduleFiles(this.#bundled))];
    }

    /** The drop-in folder, when there is one. */
    get dropInFolder(): string | undefined {
        return this.#dropIn;
    }

    /** The folder of the drop-ins that come with pi-phone, when there is one. */
    get bundledFolder(): string | undefined {
        return this.#bundled;
    }

    /** Drop-ins with the file name of a module of the app's: never loaded, and listed apart (`nameClashes`). */
    nameClashes(): { file: string; path: string }[] {
        if (this.#dropIn === undefined) {
            return [];
        }

        const builtIn = this.builtInFiles();

        return moduleFiles(this.#dropIn)
            .filter((file) => builtIn.includes(file))
            .sort()
            .map((file) => ({ file, path: join(this.#dropIn!, file) }));
    }

    /** Tell the owner about drop-ins that have a built-in module's name, each once: they are never loaded. */
    #reportClashes(): void {
        if (this.#dropIn === undefined) {
            return;
        }

        const builtIn = this.builtInFiles();

        for (const file of moduleFiles(this.#dropIn)) {
            if (!builtIn.includes(file) || this.#clashes.has(file)) {
                continue;
            }

            this.#clashes.add(file);
            this.#notify(
                "warning",
                `The drop-in extension ${file} has the name of one that comes with pi-phone and is not loaded. Rename it.`,
            );
        }
    }

    #isOn(module: Module): boolean {
        return (
            REQUIRED.has(module.file) ||
            (this.#choice(module.file) ??
                (module.source === "built-in" && !OFF_BY_DEFAULT.has(module.file)))
        );
    }

    enabled(file: string): boolean {
        const module = this.#module(file);

        return module !== undefined && this.#isOn(module);
    }

    files(): string[] {
        return this.#modules().map((module) => module.file);
    }

    /** Load every module that is on. A module that fails to load at startup is reported and skipped. */
    async loadAll(): Promise<void> {
        this.#reportClashes();

        // One limit for them all: modules that hang cannot each hold up the start by the whole of it.
        const spent = Date.now() + this.#loadLimitMs;

        for (const module of this.#modules()) {
            // The server stopping during its start: the modules not loaded yet stay so.
            if (this.#closed) {
                return;
            }

            if (!this.#isOn(module)) {
                continue;
            }

            try {
                await this.#load(
                    module.file,
                    false,
                    Math.max(spent, Date.now() + this.#loadLimitMs / 15),
                );
            } catch (error) {
                if (error instanceof Overtaken) {
                    continue;
                }

                this.#failed(module.file, error);
                this.#notify(
                    "error",
                    error instanceof Refused
                        ? `The drop-in extension ${module.file} is refused: ${describe(error)}`
                        : `Extension ${module.file} failed to load: ${describe(error)}`,
                );
            }
        }
    }

    /**
     * Install a module that was turned on, or uninstall one that was turned off (after `choice` already says so).
     * Throws when a module that was turned on fails to load; it stays on, and the error shows in `list()`.
     */
    async apply(file: string): Promise<void> {
        if (!this.files().includes(file)) {
            throw new Error(`There is no extension module ${file}`);
        }

        if (this.enabled(file)) {
            await this.reload(file);

            return;
        }

        this.#uninstall(file);
    }

    #uninstall(file: string): void {
        // A load still running for it installs nothing.
        this.#generation(file);
        this.#sources.delete(file);

        for (const extension of this.#installed.get(file) ?? []) {
            try {
                this.#registry.uninstall(extension);
            } catch (error) {
                // A listener that threw: the registry changed all the same. What the module added to the app goes too.
                this.#notify(
                    "warning",
                    `Uninstalling the extension ${extension.name} reported: ${describe(error)}`,
                );
            }
        }

        this.#webs.remove(file);
        this.#installed.delete(file);
        this.#errors.delete(file);
        this.#refusals.delete(file);
        this.#stamps.delete(file);
    }

    /** Keep why a load failed, and whether it was a refusal. */
    #failed(file: string, error: unknown): void {
        this.#errors.set(file, describe(error));

        if (error instanceof Refused) {
            this.#refusals.set(file, error.refusal);
        } else {
            this.#refusals.delete(file);
        }
    }

    /**
     * Import a module again and install what it builds. When a newer load (or turning the module off) overtakes this
     * one, it installs nothing and answers what is installed: the newer one reports for itself.
     */
    async reload(file: string): Promise<Extension[]> {
        return (await this.#reload(file)) ?? this.#installed.get(file) ?? [];
    }

    /** `reload`, answering nothing when a newer load overtook this one. */
    async #reload(file: string): Promise<Extension[] | undefined> {
        try {
            return await this.#load(file, true);
        } catch (error) {
            if (error instanceof Overtaken) {
                return undefined;
            }

            this.#failed(file, error);

            throw error;
        }
    }

    /** Start a file's next load, or end the one running: the number of the load that counts from now. */
    #generation(file: string): number {
        const next = (this.#generations.get(file) ?? 0) + 1;

        this.#generations.set(file, next);

        return next;
    }

    /** Whether a load still counts: no newer load started, the module was not turned off or removed, the server runs. */
    #isLatest(file: string, generation: number): boolean {
        return !this.#closed && this.#generations.get(file) === generation;
    }

    /** Throw when a load no longer counts. */
    #stillLatest(file: string, generation: number): void {
        if (!this.#isLatest(file, generation)) {
            throw new Overtaken(file);
        }
    }

    list(): ExtensionInfo[] {
        return this.#modules().map((module) => {
            const { file } = module;
            const error = this.#errors.get(file);
            const refused = this.#refusals.get(file);
            const web = this.#webs.describe(file);

            return {
                file,
                title: titleOf(file),
                source: module.source,
                ...(isDropIn(module) ? { path: join(module.directory, file) } : {}),
                summary: summary(join(module.directory, file)),
                enabled: this.#isOn(module),
                required: REQUIRED.has(file),
                extensions: (this.#installed.get(file) ?? []).map(declared),
                ...(web === undefined ? {} : { web }),
                ...(error === undefined ? {} : { error }),
                ...(error === undefined || refused === undefined ? {} : { refused }),
            };
        });
    }

    extensionNames(): string[] {
        return [...this.#installed.values()].flat().map((extension) => extension.name);
    }

    async #load(file: string, cacheBust: boolean, until?: number): Promise<Extension[]> {
        const module = this.#module(file);

        if (module === undefined) {
            throw new Error(`There is no extension module ${file}`);
        }

        // Nothing loads once the server stops, and a module that is off never runs: the name may lead to the other
        // folder's module by now (a built-in removed while the server starts leaves its drop-in), whose choice counts.
        if (this.#closed || !this.#isOn(module)) {
            throw new Overtaken(file);
        }

        const generation = this.#generation(file);
        // Its own limit, or less when the server's start has spent the shared one.
        const deadline = Math.min(Date.now() + this.#loadLimitMs, until ?? Infinity);

        this.#sources.set(file, module.directory);
        this.#stamps.set(file, stampOf(join(module.directory, file)));

        try {
            return await this.#build(module, generation, cacheBust, deadline);
        } catch (error) {
            // A load that no longer counts fails quietly too: the newer load, or the module turned off, says what holds.
            if (!(error instanceof Overtaken) && !this.#isLatest(file, generation)) {
                throw new Overtaken(file);
            }

            // A failed load is tried again at the next event about its file, even one that leaves the file as it was.
            if (!(error instanceof Overtaken)) {
                this.#stamps.delete(file);
            }

            throw error;
        }
    }

    async #build(
        module: Module,
        generation: number,
        cacheBust: boolean,
        deadline: number,
    ): Promise<Extension[]> {
        const { file } = module;
        // A load waits for the module (its import, and an async default export), but not forever: one that never settles
        // would hold up the server's start, and every load after it.
        const url =
            pathToFileURL(join(module.directory, file)).href +
            // Each load its own address, or a second load in the same millisecond would get the first one's module.
            (cacheBust ? `?v=${Date.now()}-${++imports}` : "");

        // Before it runs: a drop-in that imports TypeBox's Type from pi-ai would only fail to link, saying less.
        if (isDropIn(module)) {
            const uses = typeBoxUse(readFileSync(join(module.directory, file), "utf8"));

            if (uses !== undefined) {
                throw new Refused({ kind: "typebox", uses });
            }
        }

        const loaded = (await this.#within(import(url), deadline, file)) as ExtensionModule;

        // The import can take a while (a module may wait at its top level): the module may be off by now, or edited.
        this.#stillLatest(file, generation);

        if (typeof loaded.default !== "function") {
            throw new Error("the module has no default export function");
        }

        const needs = loaded.pocketApi;

        if (typeof needs === "number" && Number.isInteger(needs) && needs < OLDEST_POCKET_API) {
            throw new Error(
                `the module was written for version ${String(needs)} of pi-phone's extension API, and this pi-phone loads ${OLDEST_POCKET_API} to ${POCKET_API}: update the module`,
            );
        }

        if (needs !== undefined && (typeof needs !== "number" || !Number.isInteger(needs) || !(needs <= POCKET_API))) {
            throw new Error(
                `the module needs version ${String(needs)} of pi-phone's extension API, and this pi-phone has ${POCKET_API}: update pi-phone`,
            );
        }

        // What it adds to the app counts only once it installed; a version that fails leaves the one before in place,
        // and what it set up (its cleanups) goes. The new version starts before the old one's cleanups run.
        const { part, web } = this.#webs.stage(file, module.directory, titleOf(file));
        let committed = false;
        /** The host members a drop-in looked for that pi-phone does not have. */
        const missing = new Set<string>();

        try {
            const returned = loaded.default(
                isDropIn(module) ? noticingMissing(this.#host, missing, file.replace(/\.ts$/, "")) : this.#host,
                web,
            ) as unknown;
            // An async default export: it may register until it settles.
            const built = isThenable(returned)
                ? await this.#within(Promise.resolve(returned), deadline, file)
                : returned;

            this.#stillLatest(file, generation);

            const extensions = (
                built === undefined || built === null ? [] : Array.isArray(built) ? built : [built]
            ) as Extension[];

            // A default export that forgot to return its extensions would load as nothing at all.
            if (
                (built === undefined || built === null) &&
                part.empty &&
                part.disposers.length === 0
            ) {
                // A drop-in written for pi-pocket that finds a member missing (`host.browser`) returns nothing.
                if (isDropIn(module)) {
                    throw new Refused({ kind: "nothing", missing: [...missing].sort() });
                }

                throw new Error(
                    "the module returned no extensions and added nothing to the app: return its extensions",
                );
            }

            const names = extensions.map((extension) => extension?.name);

            if (names.some((name) => typeof name !== "string" || name === "")) {
                throw new Error("the module returns an extension without a name");
            }

            const twice = names.find((name, index) => names.indexOf(name) !== index);

            if (twice !== undefined) {
                throw new Error(`the module returns two extensions named ${twice}`);
            }

            if (isDropIn(module)) {
                // TypeBox from a file of its own, or a package: its schemas carry TypeBox's marks.
                const typed = extensions
                    .flatMap((extension) => extension.tools ?? [])
                    .find((tool) => builtWithTypeBox(tool.parameters));

                if (typed !== undefined) {
                    throw new Refused({ kind: "typebox", uses: `the tool ${typed.name} has a TypeBox schema` });
                }

                this.#checkNames(file, extensions);
            }

            this.#webs.check(part);
            this.#replace(extensions, this.#installed.get(file) ?? []);
            this.#installed.set(file, extensions);
            this.#errors.delete(file);
            this.#webs.commit(
                part,
                extensions.flatMap((extension) => declared(extension).tools),
            );
            committed = true;

            return extensions;
        } finally {
            if (!committed) {
                this.#webs.discard(part);
            }
        }
    }

    /**
     * `promise`, or a failure once `deadline` passed. The load then has failed, whatever the module does later: what it
     * staged is discarded, and what it would return is never installed.
     */
    async #within<T>(promise: Promise<T>, deadline: number, file: string): Promise<T> {
        let timer: NodeJS.Timeout | undefined;

        let stop = () => {};

        const late = new Promise<never>((_resolve, reject) => {
            // The server stopping: the load ends now, as one that no longer counts.
            stop = () => reject(new Overtaken(file));
            timer = setTimeout(
                () => {
                    reject(
                        new Error(
                            `it did not finish loading in time (${this.#loadLimitMs / 1000} s at most, less at the server's start): a module must not wait for long while it loads`,
                        ),
                    );
                },
                Math.max(0, deadline - Date.now()),
            );
        });

        this.#waiting.add(stop);

        // The server stopped before this load began to wait: it ends now too.
        if (this.#closed) {
            stop();
        }

        try {
            return await Promise.race([promise, late]);
        } finally {
            clearTimeout(timer);
            this.#waiting.delete(stop);
        }
    }

    /**
     * Put a version's extensions in place of the previous version's, all or none: when the registry refuses one, or a
     * listener of it throws, the registry is put back as it was before, every extension in its place.
     */
    #replace(extensions: readonly Extension[], previous: readonly Extension[]): void {
        const before = this.#registry.snapshot().installed();

        try {
            for (const extension of extensions) {
                this.#registry.install(extension);
            }

            for (const old of previous) {
                if (!extensions.some((extension) => extension.name === old.name)) {
                    this.#registry.uninstall(old);
                }
            }
        } catch (error) {
            this.#restore(before);

            throw error;
        }
    }

    /**
     * Make the registry hold `before` again, in its order: from the first place it differs, take out what is there
     * (last first), then put back what was (in order). Taking out first frees what the extensions own (a task's name),
     * so putting them back meets no clash.
     */
    #restore(before: readonly Extension[]): void {
        const now = () => this.#registry.snapshot().installed();

        // A listener that throws once the registry changed: what counts is what it holds after.
        const quietly = (change: () => void) => {
            try {
                change();
            } catch {
                // Checked below.
            }
        };

        const current = now();
        let from = 0;

        while (from < before.length && current[from] === before[from]) {
            from++;
        }

        for (const extension of current.slice(from).reverse()) {
            quietly(() => this.#registry.uninstall(extension));
        }

        for (const extension of before.slice(from)) {
            quietly(() => this.#registry.install(extension));
        }

        const after = now();

        if (after.length !== before.length || after.some((each, at) => each !== before[at])) {
            this.#notify(
                "error",
                "Could not put the extensions back as they were: restart the server to load them again",
            );
        }
    }

    /**
     * Refuse a drop-in that would take a name Pi Pocket keeps, or one another module installed: installing it would
     * replace that one. Throws before anything is installed, so a version that loaded before keeps running.
     */
    /**
     * The tool names a drop-in may not take: the list (for modules that are off), and every tool installed now but by a
     * drop-in: the built-in modules' and the app's own (its coding tools). `extension_inspect` lists them.
     */
    builtInToolNames(): Set<string> {
        const fromDropIns = new Set(
            [...this.#installed].filter(([other]) => this.#sources.get(other) !== this.#builtIn).flatMap(([, installed]) => installed),
        );

        return new Set([
            ...BUILT_IN_TOOLS,
            ...this.#registry
                .snapshot()
                .installed()
                .filter((extension) => !fromDropIns.has(extension))
                .flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)),
        ]);
    }

    #checkNames(file: string, extensions: readonly Extension[]): void {
        const owners = new Map<string, string>();
        const tools = new Map<string, string>();
        const builtIn = this.builtInToolNames();
        const clashing = extensions.flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)).filter((name) => builtIn.has(name));

        // The built-in tool wins, and the whole module is refused (the owner's choice, 2026-10-26): its other tools may
        // need the one that clashes.
        if (clashing.length > 0) {
            throw new Refused({ kind: "tool-names", names: [...new Set(clashing)] });
        }

        // Offered once, such a tool fails every request of the session on a Claude subscription (PP-533).
        const billed = extraUsageNames(extensions.flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)));

        if (billed.length > 0) {
            throw new Refused({ kind: "extra-usage", names: billed });
        }

        for (const [other, installed] of this.#installed) {
            if (other === file) {
                continue;
            }

            for (const extension of installed) {
                owners.set(extension.name, other);

                for (const tool of extension.tools ?? []) {
                    tools.set(tool.name, other);
                }
            }
        }

        for (const extension of extensions) {
            if (RESERVED_EXTENSIONS.test(extension.name)) {
                throw new Error(
                    `the extension name ${extension.name} is pi-phone's own: give it a name of your own`,
                );
            }

            if (owners.has(extension.name)) {
                throw new Error(
                    `${owners.get(extension.name)} already installs an extension named ${extension.name}: give it a name of your own`,
                );
            }

            for (const tool of extension.tools ?? []) {
                if (tools.has(tool.name)) {
                    throw new Error(
                        `${tools.get(tool.name)} already has a tool named ${tool.name}: give it a name of your own`,
                    );
                }
            }
        }
    }

    /** Watch both folders and reload a module shortly after it changes. Keeps the old code when the new one fails. */
    watch(): void {
        this.#webs.watch();

        for (const directory of [this.#builtIn, this.#bundled, this.#dropIn]) {
            if (directory === undefined) {
                continue;
            }

            try {
                this.#watchers.push(
                    watch(
                        directory,
                        (_event, name) =>
                            name !== null && this.#changed(basename(name.toString()), directory),
                    ),
                );
            } catch (error) {
                this.#notify(
                    "warning",
                    `Extensions in ${directory} are not reloaded when edited: ${describe(error)}`,
                );
            }
        }
    }

    #changed(file: string, directory: string): void {
        // A browser module's file, or its folder: tabs load the new version.
        this.#webs.touched(directory, file);

        if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file.startsWith("_")) {
            return;
        }

        if (directory === this.#dropIn) {
            this.#reportClashes();
        }

        // A moment later, for an edit and a removal alike: an editor that saves by writing a new file and renaming it
        // over the old one removes the file for an instant, and that is no removal. One wait for each file in each
        // folder: a built-in's edit and a drop-in's of the same name do not share one.
        const key = `${directory}\0${file}`;

        clearTimeout(this.#timers.get(key));
        this.#timers.set(
            key,
            setTimeout(() => {
                this.#timers.delete(key);
                this.#settle(file, directory);
            }, 300),
        );
    }

    /** After a module's file changed: take away a drop-in that is gone, or load the new version of one that is on. */
    #settle(file: string, directory: string): void {
        const module = this.#module(file);

        // Gone from the folder its version came from (or from both folders): that version goes, and a load of it still
        // running (its first, say) installs nothing. A module of that name in the other folder is not loaded by this.
        if (
            !existsSync(join(directory, file)) &&
            (module === undefined || this.#sources.get(file) === directory)
        ) {
            const installed = this.#installed.has(file);

            this.#uninstall(file);

            if (installed) {
                this.#notify(
                    "info",
                    directory === this.#dropIn
                        ? `Removed the drop-in extension ${file}.`
                        : `Removed the extension module ${file}.`,
                );
            }

            return;
        }

        // A module that is off stays off when its file is edited; turning it on loads the new code.
        if (module?.directory !== directory || !this.enabled(file)) {
            return;
        }

        // The file as it was loaded: a watch reports a read or a new attribute too (the Extensions sheet reads each file).
        if (this.#stamps.has(file) && this.#stamps.get(file) === stampOf(join(directory, file))) {
            return;
        }

        const loaded = this.#installed.has(file);

        this.#reload(file).then(
            (extensions) => {
                if (extensions !== undefined) {
                    this.#notify(
                        "info",
                        `Reloaded ${file}: ${extensions.map((extension) => extension.name).join(", ") || "it adds to the app"}`,
                    );
                }
            },
            (error: unknown) =>
                this.#notify(
                    "error",
                    loaded
                        ? `Kept the previous ${file}; the edited one failed to load: ${describe(error)}`
                        : `${file} failed to load: ${describe(error)}`,
                ),
        );
    }

    /** Stop watching, and run every module's cleanups: settles once they finished, the ones that wait included. */
    close(): Promise<void> {
        // Loads still running install nothing, and those waiting for their module end now.
        this.#closed = true;

        for (const stop of this.#waiting) {
            stop();
        }

        for (const watcher of this.#watchers) {
            watcher.close();
        }

        for (const timer of this.#timers.values()) {
            clearTimeout(timer);
        }

        return this.#webs.close();
    }
}

/** A load that a newer one, or turning the module off, overtook: it installs nothing, and is no failure. */
class Overtaken extends Error {
    constructor(file: string) {
        super(`a newer load of ${file} replaced this one`);
    }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as { then?: unknown }).then === "function"
    );
}

/** What an extension installs, by name: what the Extensions sheet and the gallery's index say it does. */
function declared(extension: Extension): ExtensionInfo["extensions"][number] {
    const tools = extension.tools ?? [];

    return {
        name: extension.name,
        tools: tools.map((tool) => tool.name),
        readOnlyTools: tools
            .filter(
                (tool) =>
                    (tool as { annotations?: { readOnlyHint?: unknown } }).annotations
                        ?.readOnlyHint === true,
            )
            .map((tool) => tool.name),
        hooks: [...new Set((extension.hooks ?? []).flatMap((each) => Object.keys(each.handlers)))],
        sections: (extension.sections ?? []).map((each) => each.key),
        wraps: (extension.wraps ?? []).map((each) =>
            "tool" in each ? `tool ${each.tool}` : `section ${each.section}`,
        ),
    };
}

/** A module's title in the Extensions sheet: a built-in's own, or a drop-in's file name. */
function titleOf(file: string): string {
    return TITLES[file] ?? file.replace(/\.ts$/, "");
}

/** The first sentence of a module's doc comment: its description in the Extensions sheet. */
function summary(path: string): string {
    try {
        const comment = /^\s*\/\*\*([\s\S]*?)\*\//.exec(readFileSync(path, "utf8"))?.[1] ?? "";
        const text = comment
            .replace(/^\s*\* ?/gm, "")
            .replace(/\s+/g, " ")
            .trim();

        return /^(.*?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
    } catch {
        return "";
    }
}

/**
 * A file's inode, size, and time of last change, "folder" for a folder, or undefined when it is gone (PP-381, from
 * pi-pocket 0.28). Reading a file, or changing its attributes, leaves it as it was: a watch reports those too. The inode
 * tells a file saved by a rename from the one before, also when a coarse clock gives both the same time.
 */
function stampOf(path: string): string | undefined {
    try {
        const stats = statSync(path);

        return stats.isDirectory() ? "folder" : `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
    } catch {
        return undefined;
    }
}

/**
 * Calls `onChange` shortly after a file or folder under `directory` is added, removed, or written: not after an event
 * that leaves it as it was (`stampOf`), such as a read. Tabs reload, and modules load again, only for a real change.
 */
export function watchTree(directory: string, onChange: (file: string) => void): () => void {
    const stamps = new Map<string, string>();

    const keep = (name: string, stamp: string | undefined) => (stamp === undefined ? stamps.delete(name) : stamps.set(name, stamp));

    for (const name of readdirSync(directory, { recursive: true }) as string[]) {
        keep(normalize(name), stampOf(join(directory, name)));
    }

    const pending = new Set<string>();
    let timer: NodeJS.Timeout | undefined;

    const settle = () => {
        const changed = [...pending].filter((name) => {
            // An event with no name: something changed, and it does not say what.
            if (name === "") {
                return true;
            }

            const was = stamps.get(name);
            const now = stampOf(join(directory, name));

            keep(name, now);

            return now !== was;
        });

        pending.clear();

        if (changed.length > 0) {
            onChange(changed[0]!);
        }
    };

    const watcher = watch(directory, { recursive: true }, (_event, name) => {
        pending.add(name === null ? "" : normalize(name.toString()));
        clearTimeout(timer);
        timer = setTimeout(settle, 200);
    });

    return () => {
        clearTimeout(timer);
        watcher.close();
    };
}
