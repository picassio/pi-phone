// An ask card's kept answers (PP-487, web/ask-answers.js): they go only on a sure sign that the ask ended, its call
// answered or declined since it asked, or its result in the transcript; or after a day nobody saw them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { askEntry, keptAsks, keptValues, ORPHAN_MS, settleAsks, sweepAsks, toKeep } from "../web/ask-answers.js";

function memory() {
    const items = new Map<string, string>();

    return {
        get length() {
            return items.size;
        },
        key: (index: number) => [...items.keys()][index] ?? null,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
        removeItem: (key: string) => void items.delete(key),
    };
}

const form = { fields: [{ name: "user", label: "User" }, { name: "password", label: "Password", secret: true }] };
const approval = { id: "7:call-1", conversationId: 4, callId: "call-1", createdAt: 1_000 };

test("kept answers stay through views that do not list the ask, and go on a sure sign of its end", () => {
    const storage = memory();
    const now = 10_000;

    keptAsks("u1", approval, toKeep(form, { user: "ann", password: "hunter2" }), storage, now);
    assert.doesNotMatch(storage.getItem("pocket.ask.u1.4")!, /hunter2/, "a secret is never kept");

    // Nothing says it ended: a restart's first view, a decision of another call, a decision from before it asked.
    settleAsks("u1", 4, { decisions: {}, ended: () => false }, storage, now);
    settleAsks("u1", 4, { decisions: { other: { ask: true, at: 5_000 } }, ended: (call) => call === "other" }, storage, now);
    settleAsks("u1", 4, { decisions: { "call-1": { ask: true, at: 999 } } }, storage, now);
    assert.deepEqual(keptValues(form, keptAsks("u1", approval, undefined, storage, now)[askEntry(approval)]), { user: "ann", password: "" });

    // Answered or declined since it asked.
    settleAsks("u1", 4, { decisions: { "call-1": { ask: true, at: 1_000 } } }, storage, now);
    assert.equal(storage.getItem("pocket.ask.u1.4"), null);

    // Its call ended (answered, stopped or interrupted): its result is in the transcript.
    keptAsks("u1", approval, toKeep(form, { user: "ann" }), storage, now);
    settleAsks("u1", 4, { decisions: {}, ended: (call) => call === "call-1" }, storage, now);
    assert.equal(storage.getItem("pocket.ask.u1.4"), null);
});

test("answers nobody saw for a day go; a card showing them again marks them seen", () => {
    const storage = memory();
    const noCall = { id: "plain", conversationId: 5, createdAt: 2_000 };

    keptAsks("u1", approval, toKeep(form, { user: "ann" }), storage, 0);
    keptAsks("u2", noCall, toKeep(form, { user: "bob" }), storage, 0);
    // Seen again an hour later, on its card.
    keptAsks("u1", approval, undefined, storage, 60 * 60 * 1000);
    sweepAsks(storage, ORPHAN_MS + 1);
    assert.notEqual(storage.getItem("pocket.ask.u1.4"), null, "seen within the day");
    assert.equal(storage.getItem("pocket.ask.u2.5"), null, "no call, unseen for a day");
    settleAsks("u1", 4, { decisions: {} }, storage, 60 * 60 * 1000 + ORPHAN_MS + 1);
    assert.equal(storage.getItem("pocket.ask.u1.4"), null, "and settling counts the day too");
});

test("what does not fit an entry's shape is not answers", () => {
    const storage = memory();

    storage.setItem("pocket.ask.u1.4", JSON.stringify({ [askEntry(approval)]: { user: "old shape" } }));
    assert.equal(keptValues(form, keptAsks("u1", approval, undefined, storage)[askEntry(approval)]), null);
    settleAsks("u1", 4, { decisions: {} }, storage);
    assert.equal(storage.getItem("pocket.ask.u1.4"), null);
});
