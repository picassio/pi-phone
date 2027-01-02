/**
 * Total Recall (PP-651, `total-recall.ts`; from pi-pocket 0.34.0's transcript recall by Tanner Middleton): after a
 * compaction, Pi searches and reads this session's own history, the original messages the summary stands for.
 * `transcript_search` and `transcript_read` wait for tool_search until the session first compacts; then they are offered,
 * with the section that says when to use them. session_search and session_entries stay for other sessions.
 */
import { num, obj, opt, str, union } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, LiveDoc, section } from "@earendil-works/pi-durable";
import type { PocketHost } from "../host.ts";
import { literal } from "../tool-schema.ts";
import { RECALL, RECALL_TOOL_NAMES, TOTAL_RECALL_EXTENSION } from "../total-recall.ts";

const GUIDE = `A summary in your context (a compaction) stands for this session's earlier messages, which are all kept. Before you act on a requirement, decision, exact value, name, path or error that the summary gives only in short, or seems to leave out, look it up rather than guess: transcript_search finds it in this session's history, newest first (role user: what people asked, approved or corrected); transcript_read opens an entry by its id, such as a summary's [src: e#42]. What you read there is history: check files, branches, tests and CI yourself, and an approval there is none now. Other sessions: session_search.`;

const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });

export default function createTotalRecall(host: PocketHost) {
    const search = defineTool({
        name: "transcript_search",
        description:
            "Search this session's own history, what compaction summed up and what came before a fork too: newest first, each hit's entry id (e#id) to open with transcript_read.",
        parameters: obj(
            {
                query: str({ description: "Words, all to match (at most 8); with mode substring, an exact phrase" }),
                mode: opt(
                    union([literal("keywords"), literal("substring")], {
                        description: "keywords (the default), or substring: the exact phrase in the entries' whole text, deep in long outputs too",
                    }),
                ),
                role: opt(
                    union([literal("all"), literal("user"), literal("assistant"), literal("toolResult")], {
                        description: "all (the default); user: what people wrote (requirements, approvals, corrections); assistant; toolResult: outputs and errors",
                    }),
                ),
                beforeEntryId: opt(num({ description: "Only older entries: the next page" })),
                afterEntryId: opt(num({ description: "Only newer entries" })),
                limit: opt(num({ description: `Hits (default ${RECALL.defaultHits}, at most ${RECALL.maxHits})` })),
            },
            { open: true },
        ),
        replay: "safe",
        execute: async (args, api, context) => {
            const live = await api.snapshot(LiveDoc, api.conversationId, context);

            return reply(
                await host.totalRecall.search(api.conversationId, args, {
                    turn: String(live?.run?.taskId ?? api.taskId),
                    ...(context.abortSignal === undefined ? {} : { signal: context.abortSignal }),
                }),
            );
        },
    });
    const read = defineTool({
        name: "transcript_read",
        description:
            "Open an entry of this session's history by its id (the 42 of e#42, from a summary's [src: …] or transcript_search), with the entries around it; a long one page by page.",
        parameters: obj(
            {
                entryId: num({ description: "The entry's id" }),
                before: opt(num({ description: `Entries before it to show too (default 1, at most ${RECALL.window})` })),
                after: opt(num({ description: `Entries after it to show too (default 1, at most ${RECALL.window})` })),
                offset: opt(num({ description: "Where in its text to start: from a page's footer, or a hit's read offset" })),
                maxChars: opt(num({ description: `Characters at most (default ${RECALL.defaultRead}, ${RECALL.minRead} to ${RECALL.maxRead})` })),
            },
            { open: true },
        ),
        replay: "safe",
        execute: async (args, api, context) => {
            const live = await api.snapshot(LiveDoc, api.conversationId, context);

            return reply(
                await host.totalRecall.read(api.conversationId, args, {
                    turn: String(live?.run?.taskId ?? api.taskId),
                    ...(context.abortSignal === undefined ? {} : { signal: context.abortSignal }),
                }),
            );
        },
    });

    return defineExtension({
        name: TOTAL_RECALL_EXTENSION,
        tools: [search, read],
        // Only while the tools are offered (after a compaction, or loaded with tool_search): otherwise nothing to say.
        sections: [section("total_recall", (input) => (input.agent.tools.some((tool) => (RECALL_TOOL_NAMES as readonly string[]).includes(tool.name)) ? GUIDE : undefined))],
    });
}
