/**
 * Pi's tools for the owner's saved system prompts (PP-661, `saved-prompts.ts`): `system_prompt_save` makes one or edits
 * one (its text, mode or name) after the owner approves a card with the whole text and, for an edit, the diff, as
 * `skill_save` does; `system_prompt_list` only reads. Setting a session's prompt from them is the `sessions.systemPrompt`
 * setting's card (`saved:<name>`). Both wait for tool_search (`deferred-tools.ts`), and are the System prompt module's
 * (`extensions/prompt.ts`).
 */
import { int, obj, opt, str, union } from "@earendil-works/pi-schema";
import { defineTool } from "@earendil-works/pi-durable";
import { generateUnifiedPatch } from "@earendil-works/pi-coding-agent";
import type { User } from "./config.ts";
import type { PocketHost } from "./host.ts";
import { savedPromptBody, savedPromptName, type SavedPrompt } from "./saved-prompts.ts";
import { overrideSummary, type SystemPromptForm, type SystemPromptMode, type SystemPromptOverride } from "./system-prompt.ts";
import { literal } from "./tool-schema.ts";

export const SYSTEM_PROMPT_TOOLS = ["system_prompt_save", "system_prompt_list"] as const;

const reply = (text: string, isError = false) => ({ output: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const shown = (override: SystemPromptOverride | null) => (override === null ? "" : `${override.mode}:\n${override.text}\n`);
const day = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");

export function systemPromptTools(host: PocketHost) {
    /** The owner, when Pi works for them here; else why not. Asked before any card. */
    const ownerOf = (conversationId: unknown): User => {
        const id = host.requesterOf(Number(conversationId) as never);

        if (id === undefined) {
            throw new Error("No one Pi works for here is signed in to pi-phone.");
        }

        const person = host.person(id);

        if (person.role !== "owner") {
            throw new Error("Saved system prompts are the owner's: only they change them, and Pi only when it works for them.");
        }

        return person;
    };

    return [
        defineTool({
            name: "system_prompt_save",
            description:
                "Save one of the owner's system prompts (Settings › System prompts), new or an edit (the same name; rename to change its name), after the owner approves a card with the whole text and the diff for an edit. Every save keeps a version. Sessions using it keep their copies: set one with setting_change sessions.systemPrompt saved:<name>.",
            parameters: obj(
                {
                    name: str({ description: "Its name; an existing one's name edits it" }),
                    mode: opt(union([literal("base"), literal("full")], { description: "base: replaces Pi's own part (safety rules, tool guides, AGENTS.md and skills stay); full: the whole prompt. Default: as it is, or base" })),
                    text: opt(str({ description: "The whole prompt; an edit may leave it out to only rename it or change its mode" })),
                    rename: opt(str({ description: "An edit: its new name" })),
                    note: opt(str({ description: "What changed, in a few words: kept with the version" })),
                },
                { open: true },
            ),
            execute: async (args, api, context) => {
                try {
                    const user = ownerOf(api.conversationId);
                    const name = savedPromptName(args.name);
                    const item: SavedPrompt | undefined = host.savedPrompts.find(user.id, name);
                    const rename = args.rename === undefined || args.rename.trim() === "" || args.rename.trim() === item?.name ? undefined : savedPromptName(args.rename);

                    if (item === undefined && rename !== undefined) {
                        throw new Error(`There is no saved prompt named ${name} to rename. See them with system_prompt_list.`);
                    }

                    if (item === undefined && args.text === undefined) {
                        throw new Error("A new saved prompt needs its text.");
                    }

                    if (rename !== undefined && host.savedPrompts.find(user.id, rename) !== undefined) {
                        throw new Error(`A saved prompt is already named ${rename}.`);
                    }

                    const mode: SystemPromptMode = args.mode ?? item?.mode ?? "base";
                    const after = savedPromptBody(mode, args.text ?? item!.text);
                    const before = item === undefined ? null : { mode: item.mode, text: item.text };
                    const same = before !== null && before.mode === after.mode && before.text === after.text;

                    if (same && rename === undefined) {
                        throw new Error(`${item!.name} is already like this: nothing to save.`);
                    }

                    const note = args.note?.trim();
                    const form: SystemPromptForm = {
                        type: "system-prompt",
                        saved: {
                            name: item?.name ?? name,
                            ...(item === undefined ? {} : { from: item.version }),
                            ...(rename === undefined ? {} : { rename }),
                            ...(note === undefined || note === "" ? {} : { note }),
                        },
                        before,
                        after,
                        diff: before === null || same ? "" : generateUnifiedPatch(item!.name, shown(before), shown(after), 3),
                    };
                    const subject =
                        item === undefined
                            ? `Save the new system prompt ${name}: ${overrideSummary(after)}`
                            : `Save the system prompt ${item.name}${rename === undefined ? "" : ` as ${rename}`}: ${same ? "renamed only" : `version ${item.version} → a new version, ${overrideSummary(after)}`}`;
                    const answer = await host.approvals.request(
                        {
                            id: `system-prompt-${String(api.taskId)}-${String(api.callId)}`,
                            conversationId: Number(api.conversationId) as never,
                            taskId: api.taskId as never,
                            ...(api.callId === undefined ? {} : { callId: api.callId }),
                            tool: "system_prompt_save",
                            subject,
                            reason: item === undefined ? "A new saved prompt; no session uses it until one is set to it." : "Sessions that use it keep their copies; the old version is kept.",
                            form,
                            createdAt: Date.now(),
                        },
                        context as never,
                    );

                    if (!answer.allow) {
                        return reply(`${answer.by === "superseded" ? "The request was replaced" : `${answer.by} declined`}: nothing was saved. The draft is only in this call: change it as they say and save again.`, true);
                    }

                    // Changed on the page while the card waited: nothing is done over it.
                    const now = host.savedPrompts.find(user.id, item?.id ?? name);

                    if (item === undefined ? now !== undefined : now === undefined || now.version !== item.version) {
                        throw new Error(`${name} changed while the card waited: nothing was saved. Read it again with system_prompt_list.`);
                    }

                    const saved =
                        item === undefined
                            ? host.savedPrompts.create(user.id, { name, ...after, note })
                            : host.savedPrompts.update(user.id, item.id, { ...(rename === undefined ? {} : { name: rename }), ...after, note, expect: item.version });

                    return reply(`Saved the system prompt ${saved.name} as version ${saved.version} (${overrideSummary(saved)}). Give a session a copy with setting_change sessions.systemPrompt saved:${saved.name}.`);
                } catch (error) {
                    return reply(message(error), true);
                }
            },
        }),
        defineTool({
            name: "system_prompt_list",
            description: "The owner's saved system prompts: each one's name, mode, size and version. With a name, its whole text (or a kept version's) and its versions. Only reads.",
            parameters: obj(
                {
                    name: opt(str({ description: "One prompt: its text and versions" })),
                    version: opt(int({ description: "With name: a kept version's text instead of the current one" })),
                },
                { open: true },
            ),
            replay: "safe",
            execute: async (args, api) => {
                try {
                    const user = ownerOf(api.conversationId);

                    if (args.name === undefined) {
                        const prompts = host.savedPrompts.list(user.id);

                        return reply(
                            prompts.length === 0
                                ? "The owner has no saved system prompts yet. Make one with system_prompt_save."
                                : prompts.map((each) => `- ${each.name}: ${each.mode}, ${each.chars.toLocaleString("en-US")} characters, version ${each.version} (${each.versions} kept)`).join("\n"),
                        );
                    }

                    const item = host.savedPrompts.get(user.id, args.name);
                    const versions = host.savedPrompts.versions(user.id, item.id);
                    const shownVersion = args.version ?? item.version;
                    const body = host.savedPrompts.version(user.id, item.id, shownVersion);

                    return reply(
                        [
                            `${item.name}, at version ${item.version}.`,
                            `Versions (newest first): ${versions.map((each) => `${each.n}${each.n === item.version ? " (current)" : ""} ${day(each.at)} ${each.mode}${each.note === "" ? "" : ` ${each.note}`}`).join("; ")}`,
                            "",
                            `Version ${shownVersion}, ${body.mode}:`,
                            body.text,
                        ].join("\n"),
                    );
                } catch (error) {
                    return reply(message(error), true);
                }
            },
        }),
    ];
}
