// Room for a summary (PP-566, from pi-pocket #307): with no reserve in Pi's settings, each model keeps enough free
// context that Pi Durable's summary budget (0.8 × reserveTokens) holds a long session's summary (src/server/compaction.ts).
// A run whose compaction fails says so: the session's failure, and the phone's "failed" event, not "done". Pi Durable's
// many reads of these settings a commit reuse one result (PP-596).
import { cleanUpAll, lastText, newSession, openApp, owner, root, say, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";

type App = Awaited<ReturnType<typeof openApp>>;

let app: App | undefined;

after(() => cleanUpAll(() => app?.close()));

const model = (id: string, contextWindow: number, maxTokens: number) => ({ provider: "cliproxy", id, contextWindow, maxTokens });

/** A scripted model whose summary needs `needed` tokens of output: with less room it stops at the limit. */
function summarizer(needed: () => number, budgets: number[]) {
    const faux = fauxProvider({ tokensPerSecond: 100_000, models: [{ id: "faux-1", contextWindow: 100_000, maxTokens: 32_768 }] });

    faux.setResponses(
        Array.from({ length: 80 }, () => (context, options) => {
            const system = JSON.stringify(context.messages.filter((each) => each.role === "system"));

            if (system.includes("context summarization assistant")) {
                budgets.push(options?.maxTokens ?? 0);

                return (options?.maxTokens ?? 0) < needed()
                    ? fauxAssistantMessage([fauxText("## Goal\n(cut off)")], { stopReason: "length" })
                    : fauxAssistantMessage([fauxText("## Goal\nThe whole summary.")]);
            }

            return fauxAssistantMessage([fauxText(`ok: ${lastText(context as never).text.length}`)]);
        }),
    );

    return faux;
}

test("each model keeps room for its summary, within a quarter of its window and 32,768", async () => {
    const { summaryReserve } = await import("../src/server/compaction.ts");

    assert.equal(summaryReserve(model("claude-opus", 200_000, 32_768)), 32_768);
    assert.equal(summaryReserve(model("claude-sonnet", 128_000, 16_384)), 20_480);
    assert.equal(summaryReserve(model("gpt-big", 272_000, 128_000)), 32_768);
    // A small window keeps most of itself for the conversation, and never less than Pi Durable's default.
    assert.equal(summaryReserve(model("small", 80_000, 32_768)), 20_000);
    assert.equal(summaryReserve(model("tiny", 32_000, 8_192)), DEFAULT_COMPACTION_POLICY.reserveTokens);
    assert.equal(summaryReserve(model("unknown", 0, 0)), DEFAULT_COMPACTION_POLICY.reserveTokens);
});

test("a reserve the owner set in Pi's settings wins over the room for a summary", async () => {
    const { compactionSettings } = await import("../src/server/compaction.ts");
    const models = () => [model("a", 200_000, 32_768), model("b", 200_000, 32_768)];
    const none = compactionSettings(SettingsManager.inMemory({}), models);

    assert.equal(none.reserveTokens, 16_384);
    assert.equal(none.modelOverrides?.["cliproxy/a"]?.reserveTokens, 32_768);
    assert.equal(none.modelOverrides?.["cliproxy/b"]?.reserveTokens, 32_768);

    // A model's own reserve stays; one with only its own keepRecentTokens still gets the room.
    const own = compactionSettings(
        SettingsManager.inMemory({ compaction: { modelOverrides: { "cliproxy/a": { reserveTokens: 50_000 }, "cliproxy/b": { keepRecentTokens: 9_000 } } } }),
        models,
    );

    assert.deepEqual(own.modelOverrides?.["cliproxy/a"], { reserveTokens: 50_000, keepRecentTokens: 20_000 });
    assert.deepEqual(own.modelOverrides?.["cliproxy/b"], { reserveTokens: 32_768, keepRecentTokens: 9_000 });

    // A general reserve is the owner's choice for every model.
    const general = compactionSettings(SettingsManager.inMemory({ compaction: { reserveTokens: 16_384 } }), models);

    assert.equal(general.reserveTokens, 16_384);
    assert.equal(general.modelOverrides, undefined);
});

test("a session whose summary needs more than 13,107 tokens still compacts", async () => {
    const budgets: number[] = [];

    app = await openApp(summarizer(() => 15_000, budgets) as never, join(root, "reserve-compacts"));

    const id = await newSession(app);

    await say(app, id, "first message ".repeat(4_000));
    await say(app, id, "second message ".repeat(4_000));
    await app.commands.compact(id, owner(app), undefined);
    await until(async () => (await app!.transcripts.allEntries(id, true)).some((entry) => entry.kind === "compaction"), `a compaction (summary budgets ${budgets.join(", ")})`, 20_000);
    assert.ok(budgets.length > 0 && budgets.every((budget) => budget >= 15_000), budgets.join(", "));
});

test("a run whose compaction fails says so: the session's failure, and the phone hears it failed", async () => {
    await app?.close();

    const budgets: number[] = [];
    let needed = Infinity;

    app = await openApp(summarizer(() => needed, budgets) as never, join(root, "reserve-fails"));
    app.settings.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 50 } });

    const id = await newSession(app);
    const events: { kind: string; session?: number }[] = [];
    const failure = () => app!.sessions().find((each) => each.id === Number(id))?.failure;

    app.phoneEvents.subscribe((event) => events.push(event as never));

    // Past the threshold: the summary is cut off at its limit, so the compaction fails, and with it the run.
    for (let turn = 0; turn < 8 && failure() === undefined; turn++) {
        await say(app, id, `turn ${turn} `.repeat(6_000));
    }

    assert.match(failure() ?? "", /ompaction|ummariz/, `failure: ${failure()}; budgets ${budgets.join(", ")}`);
    await until(() => events.some((each) => each.kind === "failed" && each.session === Number(id)), "the phone's failed event");

    // A run that compacts clears it.
    needed = 0;
    await say(app, id, "again");
    await until(() => failure() === undefined, "the failure to clear");
});

// PP-596 (pi-pocket c09e0d31, #510): Pi Durable reads the compaction settings many times a commit.
test("compactionReader gives the same result back while settings and models stay the same, and a new one when either changes", async () => {
    const { compactionReader } = await import("../src/server/compaction.ts");
    const settings = SettingsManager.inMemory({});
    let list = [model("a", 200_000, 32_768)];
    const read = compactionReader(settings, () => list);
    const first = read();

    assert.equal(read(), first, "the same settings and model list give the same object");

    list = [model("a", 200_000, 32_768), model("b", 128_000, 16_384)];
    const withModel = read();

    assert.notEqual(withModel, first);
    assert.deepEqual(withModel.modelOverrides, {
        "cliproxy/a": { keepRecentTokens: 20_000, reserveTokens: 32_768 },
        "cliproxy/b": { keepRecentTokens: 20_000, reserveTokens: 20_480 },
    });

    // A model added to the same array is seen too.
    list.push(model("c", 80_000, 32_768));
    assert.equal(read().modelOverrides?.["cliproxy/c"]?.reserveTokens, 20_000);

    settings.applyOverrides({ compaction: { reserveTokens: 12_000 } });
    const general = read();

    assert.equal(general.reserveTokens, 12_000);
    assert.equal(general.modelOverrides, undefined);

    settings.applyOverrides({ compaction: { reserveTokens: 12_000, keepRecentTokens: 50 } });
    assert.equal(read().keepRecentTokens, 50);
});

test("a run of tool rounds walks the models Pi knows a few times, not at every settings read", async () => {
    await app?.close();

    const rounds = 6;
    const faux = fauxProvider({ tokensPerSecond: 100_000, models: [{ id: "faux-1" }] });

    faux.setResponses(
        Array.from({ length: rounds + 1 }, (_, index) => () =>
            index < rounds
                ? fauxAssistantMessage([fauxToolCall("bash", { command: "true" } as never)], { stopReason: "toolUse" })
                : fauxAssistantMessage([fauxText("done")]),
        ),
    );
    app = await openApp(faux as never, join(root, "reserve-reads"));

    const id = await newSession(app);
    const known = app.models.getModels().length;
    const original = SettingsManager.prototype.getCompactionSettings;
    let walked = 0;

    // Each model's own values: one call per model each time the models are walked.
    SettingsManager.prototype.getCompactionSettings = function (this: SettingsManager, ...args: Parameters<typeof original>) {
        if (args[0] !== undefined) {
            walked += 1;
        }

        return original.apply(this, args);
    };

    try {
        await say(app, id, "run true a few times");
    } finally {
        SettingsManager.prototype.getCompactionSettings = original;
    }

    assert.ok(known > 0);
    // Once, and again each 5 seconds the run takes; before PP-596 about 22 walks a tool round.
    assert.ok(walked <= known * 3, `${walked} model reads for ${known} models over ${rounds} tool rounds`);
});
