/**
 * Codemode: Pi Durable's own (1.2.0 and later). The agent writes short JavaScript that calls its tools as nested calls
 * (`tools.<name>(args)`), batching, chaining, and filtering before output reaches the model. Scripts run in a QuickJS
 * sandbox without Node, files, network, or timers; every call they make goes through the same checks and hooks as a
 * direct call. A script survives a restart: it is replayed from a journal of the results it got. `store()` and `load()`
 * keep values per conversation.
 *
 * Its mode is the owner's, for every session (PP-379, from pi-pocket 0.28.0; setting `codemode.mode`):
 * - `on`: Pi calls its tools directly, or from a script. The `codemode` section is one line: the model sees the tools
 *   it may call already (Pi Durable's own section listed them all again, about 11,700 characters in each new session).
 * - `only`: Pi calls them only from scripts. Every tool but `DECLARED` is wrapped to `callers: ["tools"]` (not offered
 *   to the model, callable by scripts), tool_search with them; the section lists them for scripts, smallest first within
 *   Pi's default inline budget, then the names of the rest. The names come at each resolve (`wraps` is a getter), so a
 *   module turned on later is covered too, and no session keeps any state of it.
 *
 * Limits per script (PP-648, from pi-pocket 0.34.0 #583): at most `MAX_SCRIPT_CALLS` tool calls, and at most
 * `MAX_SCRIPT_APPROVALS` approvals asked by its calls. Past either, the next call is refused with why, and the script
 * goes on (it gets the error, as any failed call). The calls are counted by their number in the script (Pi Durable names a
 * script's nested call `<the codemode call's id>/c<n>`), so a script replayed after a restart counts the same; the
 * approvals as each asks, while the script runs (`Approvals.gate`).
 */
import type { Context } from "@earendil-works/chord/context";
import { CodemodeSandbox, toCodemodeIdentifier } from "@earendil-works/pi-codemode";
import {
    defineExtension,
    hook,
    type HookApi,
    type PromptSection,
    section,
    type ToolExecutionResult,
    type ToolHookCall,
    type ToolRegistration,
    ToolTask,
    type Wrap,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME, createCodemodeTool } from "@earendil-works/pi-durable/codemode";
import { TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";
import type { PocketHost } from "../host.ts";

export const CODEMODE_TOOL = CODEMODE_TOOL_NAME;

/** The most tool calls one script makes: one more is refused, and the script goes on. */
export const MAX_SCRIPT_CALLS = 200;
/** The most approvals (cards for a person) one script's calls ask for: after that, a call that asks is refused. */
export const MAX_SCRIPT_APPROVALS = 20;

export const TOO_MANY_CALLS = `This script made ${String(MAX_SCRIPT_CALLS)} tool calls, the most one script can make. Split the work into more scripts.`;
export const TOO_MANY_APPROVALS = `This script's calls asked for ${String(MAX_SCRIPT_APPROVALS)} approvals, the most one script can ask for. Split the work into more scripts.`;

/** A script's call number from its nested call's id (`<parent call id>/c<n>`), or undefined for any other call. */
export function scriptCallNumber(callId: string, parentCallId: string | undefined): number | undefined {
    if (parentCallId === undefined || !callId.startsWith(`${parentCallId}/c`)) {
        return undefined;
    }

    const rest = callId.slice(parentCallId.length + 2);

    return /^\d+$/.test(rest) ? Number(rest) : undefined;
}

/**
 * Declared to the model in Only mode too: codemode, and the tools whose card in the transcript reads their call's details
 * (a script's nested call keeps its details to itself): the artifact viewer, a subagent's Open, the pictures, video and
 * audio a tool made, a browser run's and a screen's card, and the Creator's progress card.
 */
export const DECLARED: ReadonlySet<string> = new Set([
    CODEMODE_TOOL,
    "artifact",
    "subagent",
    "image_generate",
    "video_generate",
    "audio_speak",
    "audio_transcribe",
    "browser_run",
    "show_screen",
    "extension_create",
]);

/**
 * How much of the request the Only listing may take: 3,000 tokens at 4 characters a token, Pi's default inline budget up to
 * 1.8. Pi 1.9 made its default 0 (scripts look tools up with `api()`), which would list no tool's parameters here; pi-phone
 * keeps its own (PP-645).
 */
export const INLINE_TOKENS = 3000;
const INLINE_CHARS = INLINE_TOKENS * 4;

/**
 * What a script's `tools.bash` gives (PP-442): Pi Durable's declaration, an object, not text as most tools'; a script
 * that printed it read `[object Object]`. Said in both modes' sections, since neither shows a tool's return type.
 */
export const BASH_RESULT = "tools.bash gives { output, exitCode, truncated }, not text; a failed command does not throw.";

export const ONLY_GUIDE =
    `Your other tools are not declared: call them only from a codemode script, \`await tools.<name>({ ...args })\`. Where this prompt says to use one of them (read, bash, edit, write, the rest), call it from a script. One script batches independent calls (Promise.allSettled), chains them, or filters large output. ${BASH_RESULT} The rarer tools are callable too: find them with \`searchTools(query)\` and read one's parameters with \`describeTool(name)\`.`;

/** The section in On mode: the model sees its tools already. */
export const ON_GUIDE = `Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output. ${BASH_RESULT}`;

/** What a direct call of a tool only scripts reach answers (Pi 1.11's `directCallError` of its codemode tool). */
export const scriptOnly = (name: string) =>
    `Tool ${name} is not available as a direct tool call: call it from a ${CODEMODE_TOOL} script, as \`await tools.${toCodemodeIdentifier(name)}(args)\``;

/**
 * The model called a tool it is not offered, which its scripts may call (PP-684, as Pi 1.11's `directCallError` and Pi
 * Durable's `scriptOnlyHint`, whose extension pi-phone does not use): its result says to call it from a script, where
 * Pi Durable said only "Tool X is not available" and the model tried again blind. In Only mode every tool but the
 * declared ones, the rarer ones too, as tool_search is not the model's there. A rarer tool not loaded while tool_search
 * is offered is left as it is: `deferred-tools.ts` says to load it, the way the prompt's note gives. In both cases the
 * model is offered codemode and not the tool, which a script may call.
 */
export async function directCallError(call: ToolHookCall, result: ToolExecutionResult, api: HookApi, context: Context): Promise<ToolExecutionResult | undefined> {
    if (call.parent !== undefined) {
        return undefined;
    }

    const diagnostics = result.diagnostics ?? [];
    const at = diagnostics.findLastIndex((diagnostic) => diagnostic.code === "tool_unavailable");

    if (at === -1) {
        return undefined;
    }

    // In an abort's hooks the agent may not resolve: the result stays as it is.
    const agent = await api.agent(context).catch(() => undefined);
    const offered = (name: string) => agent?.tools.some((tool) => tool.name === name) === true;
    const callable = agent?.callable.find((tool) => tool.name === call.name);

    if (agent === undefined || callable === undefined || !offered(CODEMODE_TOOL) || offered(call.name) || (callable.deferred === true && offered(TOOL_SEARCH_TOOL_NAME))) {
        return undefined;
    }

    return { ...result, diagnostics: diagnostics.with(at, { ...diagnostics[at]!, message: scriptOnly(call.name) }) };
}

/** The Only section: each tool for scripts with its parameters, smallest first within the budget, then the names. */
export function onlyListing(tools: readonly ToolRegistration[]): string {
    const entries = tools.map((tool) => `## ${tool.name}\n${tool.description}\nParameters (JSON Schema): ${JSON.stringify(tool.parameters)}`);
    const shown = new Set<string>();
    let left = INLINE_CHARS;

    for (const entry of [...entries].sort((a, b) => a.length - b.length)) {
        if (entry.length > left) {
            break;
        }

        left -= entry.length;
        shown.add(entry);
    }

    const rest = tools.filter((_, at) => !shown.has(entries[at]!)).map((tool) => tool.name);

    return [ONLY_GUIDE, ...entries.filter((entry) => shown.has(entry)), ...(rest.length === 0 ? [] : [`Also callable, not listed (describeTool for their parameters): ${rest.join(", ")}`])].join("\n\n");
}

export default function createCodemode(host: PocketHost) {
    /** Only mode's wraps: every installed tool but `DECLARED` for scripts alone; the declared ones never wait. */
    const hide = (): Wrap[] => [
        ...host
            .toolNames()
            .filter((name) => !DECLARED.has(name))
            .map(
                (name): Wrap => ({
                    kind: "tool",
                    tool: name,
                    // Not the model's: scripts keep what they could call (a tool for the model alone, tool_search, for nobody).
                    wrap: (tool: ToolRegistration): ToolRegistration => ({ ...tool, callers: (tool.callers ?? ["model", "tools"]).filter((caller) => caller !== "model") }),
                }),
            ),
        // A declared tool that would wait for tool_search (extension_create) is offered: tool_search is for scripts too.
        ...[...DECLARED].map(
            (name): Wrap => ({
                kind: "tool",
                tool: name,
                wrap: (tool: ToolRegistration) => {
                    const { deferred: _waits, ...offered } = tool;

                    return offered as ToolRegistration;
                },
            }),
        ),
        // tool_search's note says to load tools with it: in Only mode scripts call every tool, and searchTools() finds them.
        { kind: "section", section: TOOL_SEARCH_TOOL_NAME, wrap: (shown: PromptSection): PromptSection => ({ ...shown, render: () => undefined }) },
    ];

    // No models.* for scripts: a script that generates images or classifies text spends the owner's money unasked.
    const codemode = createCodemodeTool({ sandbox: new CodemodeSandbox(), models: false });
    /** While a script runs, its calls' approvals are counted as each asks: past the cap, the request is refused. */
    const counted: typeof codemode = {
        ...codemode,
        execute: async (args, api, context) => {
            let asked = 0;
            const stop = host.approvals.gate((request) => {
                if (api.callId === undefined || request.conversationId !== api.conversationId || request.callId?.startsWith(`${api.callId}/`) !== true) {
                    return undefined;
                }

                if (asked >= MAX_SCRIPT_APPROVALS) {
                    return TOO_MANY_APPROVALS;
                }

                asked += 1;

                return undefined;
            });

            try {
                return await codemode.execute(args, api, context);
            } finally {
                stop();
            }
        },
    };

    return defineExtension({
        name: "codemode",
        tools: [counted],
        hooks: [
            hook(ToolTask, {
                // A script's call past its cap is refused before it runs: the script gets the error and goes on.
                beforeTool: async (call) => {
                    const n = scriptCallNumber(call.id, call.parent?.callId);

                    return n !== undefined && n > MAX_SCRIPT_CALLS ? { block: TOO_MANY_CALLS } : undefined;
                },
                afterTool: directCallError,
            }),
        ],
        get wraps(): Wrap[] {
            return host.codemodeOnly() ? hide() : [];
        },
        sections: [
            section("codemode", ({ agent }) => {
                if (!agent.tools.some((tool) => tool.name === CODEMODE_TOOL)) {
                    return undefined;
                }

                if (!host.codemodeOnly()) {
                    return ON_GUIDE;
                }

                return onlyListing(agent.callable.filter((tool) => tool.name !== CODEMODE_TOOL && tool.callers?.includes("model") === false && tool.deferred !== true));
            }),
        ],
    });
}
