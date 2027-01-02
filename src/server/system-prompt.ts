/**
 * A session's own system prompt (PP-560): the owner replaces Pi's own part of the prompt (`base`) or the whole of it
 * (`full`) for one session, its subagents and `/better` helpers included. The text has no length limit of its own.
 *
 * Kept in a document of the session's own (`SystemPromptDoc`), not in the sessions list, which every tab and every
 * commit reads: a long text there would be copied with each of them. Pi Durable still renders and stores every section
 * as before, so the transcript, the prompt cache's normal shape and clearing the override all stay as they were; the
 * override changes only what each request sends (`overrideMessages`, from a `beforeRequest` hook in `prompt.ts`).
 *
 * Saved prompts (PP-661, `saved-prompts.ts`): choosing one copies it into this document, with where it came from
 * (`from`); a later edit of the saved one changes no session. Going back to Pi's own prompt keeps the session's copy
 * (`off`), so choosing it again brings back the copy as the session had it, edits and all.
 */
import type { Message, SystemMessage } from "@earendil-works/pi-ai";
import { defineDoc } from "@earendil-works/pi-durable";
import { rebased } from "./docs.ts";

export type SystemPromptMode = "base" | "full";

export type SystemPromptOverride = { mode: SystemPromptMode; text: string };

/**
 * Pi sets a session's system prompt (`setting_change sessions.systemPrompt`): the card shows the text whole, before and
 * after, and the change as a unified diff (empty for a new one). The owner's to approve.
 */
export type SystemPromptForm = {
    type: "system-prompt";
    /** The session it sets; none for a saved prompt's card (`system_prompt_save`, PP-661). */
    session?: number;
    title?: string;
    /**
     * A saved prompt: on a session's card, the one copied in (`saved:<name>`); on a saved prompt's own card, the one it
     * saves, the version it replaces (`from`, none for a new one), its new name when renamed, and the note.
     */
    saved?: { name: string; version?: number; from?: number; rename?: string; note?: string };
    before: SystemPromptOverride | null;
    after: SystemPromptOverride | null;
    diff: string;
};

/** The saved prompt a session's copy came from (PP-661): its id (which a rename keeps), its name then, and its version. */
export type SystemPromptSource = { id: number; name: string; version: number };

/**
 * The session's own prompt (its copy) and who set it last. `off`: Pi's own prompt is used, the copy kept for when it is
 * chosen again. `from`: the saved prompt it was copied from.
 */
export type SystemPromptState = { mode?: SystemPromptMode; text?: string; off?: boolean; from?: SystemPromptSource; by?: string; at?: number };

export const SystemPromptDoc = defineDoc<SystemPromptState>({
    kind: "pocket.system-prompt",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    // A fork runs as the session it came from.
    fork: "current",
    initial: () => ({}),
});

/** The session's copy, used or not. */
export function copyOf(state: SystemPromptState | undefined): SystemPromptOverride | null {
    return state?.mode === undefined || state.text === undefined ? null : { mode: state.mode, text: state.text };
}

/** What a session's requests send: its copy, unless Pi's own prompt is chosen (`off`). */
export function activeOverride(state: SystemPromptState | undefined): SystemPromptOverride | null {
    return state?.off === true ? null : copyOf(state);
}

/**
 * Sections a `base` override keeps, by why. Every other section is replaced, a drop-in extension's and a new one's
 * too, so a section that carries a rule Pi must keep joins one of these lists (test/system-prompt.test.ts lists every
 * section the app renders, each in one place).
 */
export const KEPT_SECTIONS = {
    /**
     * Safety: secrets; data from outside fenced as data, not instructions (the web, MCP servers, Pi's browser, phone and
     * computer control, other sessions); asking before what pays, sends, books or deletes; the approval cards (app
     * settings, plan mode, the session's role policy); and `safety`, the guidelines' rule on guards, which a base
     * override replaces with the rest of the guidelines.
     */
    safety: ["safety", "secrets", "web", "mcp_servers", "browsing", "phone", "computer", "sessions", "app-settings", "plan_mode", "role-policy"],
    /**
     * What a tool cannot be used right without: its rules beyond its own description, and the facts it works on
     * (total_recall: after a compaction, look the originals up with transcript_search/transcript_read, PP-651).
     */
    tools: ["codemode", "tool_search", "artifacts", "environment", "total_recall"],
    /** Not Pi's own: the project's AGENTS.md files and the skills there. */
    project: ["project_context", "skills"],
} as const;

/** The agent's instructions (Instructions for Pi, a subagent's "You are the subagent …"): kept in both modes, last. */
export const INSTRUCTIONS_SECTION = "instructions";

const KEPT: ReadonlySet<string> = new Set([...KEPT_SECTIONS.safety, ...KEPT_SECTIONS.tools, ...KEPT_SECTIONS.project, INSTRUCTIONS_SECTION]);

/** Whether a section stays in a request with an override of `mode`. */
export function keeps(mode: SystemPromptMode, key: string): boolean {
    return key === INSTRUCTIONS_SECTION || (mode === "base" && KEPT.has(key));
}

const isSystem = (message: Message): message is SystemMessage => message.role === "system";

/** A message's sections that stay, or undefined for none. */
function keptSections(mode: SystemPromptMode, sections: SystemMessage["sections"]): Record<string, string | null> | undefined {
    const kept = Object.entries(sections ?? {}).filter(([key]) => keeps(mode, key));

    return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/** A system message with only `sections`; dropped when it then says nothing (no tools change either). */
function withSections(message: SystemMessage, sections: Record<string, string | null> | undefined, content = message.content): SystemMessage | undefined {
    const { sections: _old, ...rest } = message;
    const changesTools = (message.toolsAdded?.length ?? 0) > 0 || (message.toolsRemoved?.length ?? 0) > 0;
    const empty = typeof content === "string" ? content === "" : content.length === 0;

    if (sections === undefined && empty && !changesTools) {
        return undefined;
    }

    return { ...rest, content, ...(sections === undefined ? {} : { sections }) };
}

/**
 * A request's messages with the override: the first system message (the prompt Pi Durable leads with) starts with the
 * override's text, followed in `base` mode by the kept sections in their order, and the agent's instructions in both;
 * later system messages keep only their changes to those sections and their tool changes. `safety` (the guidelines'
 * guard rule) leads the kept sections in `base` mode, as the guidelines are replaced.
 */
export function overrideMessages(messages: readonly Message[], override: SystemPromptOverride, guard: string): Message[] {
    const first = messages.findIndex(isSystem);

    return messages.flatMap((message, index): Message[] => {
        if (!isSystem(message)) {
            return [message];
        }

        const kept = keptSections(override.mode, message.sections);

        if (index !== first) {
            const later = withSections(message, kept);

            return later === undefined ? [] : [later];
        }

        const sections = override.mode === "base" ? { safety: `<safety>\n${guard}\n</safety>`, ...kept } : kept;

        return [withSections(message, sections, override.text)!];
    });
}

/** The saved prompt a setting's value names (`saved:<name>`, PP-661), or undefined. */
export function savedName(value: string): string | undefined {
    const match = /^\s*saved\s*:\s*(.+?)\s*$/is.exec(value);

    return match === null ? undefined : match[1]!;
}

/** A setting's value as Pi writes it: `base: <text>`, `full: <text>`, or none. */
export function parseOverride(value: string): SystemPromptOverride | null {
    if (/^(none|null|off|-|)$/i.test(value.trim())) {
        return null;
    }

    const match = /^\s*(base|full)\s*:[ \t]*\n?([\s\S]*)$/i.exec(value);

    if (match === null) {
        throw new Error('Give the mode and the text, as "base: <text>" or "full: <text>", a saved prompt as "saved:<name>", or none.');
    }

    return { mode: match[1]!.toLowerCase() as SystemPromptMode, text: match[2]! };
}

/**
 * The override in a line, for a setting's value, its card's subject and its answers: the mode and its length, never its
 * words, which only the owner sees (the editor, the card's form).
 */
export function overrideSummary(override: SystemPromptOverride | null): string {
    return override === null ? "none" : `${override.mode}, ${override.text.length.toLocaleString("en-US")} characters`;
}

/** A card as someone other than the owner gets it: what it changes, without the texts. */
export function withoutTexts(form: SystemPromptForm): SystemPromptForm {
    const hide = (override: SystemPromptOverride | null) => (override === null ? null : { mode: override.mode, text: "" });

    return { ...form, before: hide(form.before), after: hide(form.after), diff: "" };
}
