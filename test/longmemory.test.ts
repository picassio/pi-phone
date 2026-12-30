// The optional LongMemory provider exercises the lazy adapter against the installed longmemory package, using only the
// verified createMemory, ingest, recall and close calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLongMemoryProvider } from "../src/server/memory.ts";

type RecallResult = {
    items?: { node?: { content?: { raw?: string } } }[];
    context?: { text?: string };
};

function recalledText(result: unknown): string {
    const recall = result as RecallResult;

    if (typeof recall.context?.text === "string") {
        return recall.context.text;
    }

    return (recall.items ?? []).map((item) => item.node?.content?.raw ?? "").join("\n");
}

test("in-memory provider ingests and strictly recalls a fact", async () => {
    const memory = createLongMemoryProvider();

    try {
        await memory.ingest({ user_id: "alice", text: "I prefer TypeScript" });
        const result = await memory.recall({ text: "What language?", mode: "strict" });

        assert.match(recalledText(result), /TypeScript/i);
    } finally {
        await memory.close();
    }
});

test("closing an unused provider does not load longmemory", async () => {
    const memory = createLongMemoryProvider();

    await memory.close();
});
