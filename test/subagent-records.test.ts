// What a parent keeps of its subagents, and the subagent tool across restarts and limits (PP-597, from pi-pocket #513
// by Tanner Middleton): the reported answers and the reporters are bounded, each call of a run keeps its own reporter.
import { cleanUpAll, context, lastText, newSession, openApp, root, say, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { SubagentsDoc } from "../src/server/docs.ts";
import { SUBAGENT_RECORDS } from "../src/server/extensions/subagents.ts";

const route: FauxResponseStep = async (request) => {
    const all = JSON.stringify(request);
    const { role, text: said } = lastText(request as never);
    const text = said.replace(/^\[from: [^\]]+\] /, "");
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    if (subagent !== undefined) {
        return fauxAssistantMessage([fauxText(`result of ${subagent}`)]);
    }

    const spawn = /^spawn (.+)$/.exec(text);

    if (spawn !== null) {
        return fauxAssistantMessage(
            spawn[1]!.split(" ").map((name) => fauxToolCall("subagent", { action: "spawn", name, message: `Check ${name}.` })),
            { stopReason: "toolUse" },
        );
    }

    const send = /^send (\S+)$/.exec(text);

    if (send !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "send", name: send[1]!, message: "One more thing." })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : "noted")]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route, { contextWindow: 1_000_000 }), join(root, "subagent-records"));
});

after(() => cleanUpAll(() => app?.close()));

const doc = async (id: ConversationId) => (await app.harness.snapshot(SubagentsDoc, id, context))!;
const answered = async (id: ConversationId, name: string) => (await doc(id)).agents[name]?.answeredAt;

test("two spawns in one run each keep their own reporter", async () => {
    const id = await newSession(app);

    await say(app, id, "spawn pair-a pair-b");
    await until(async () => (await answered(id, "pair-a")) !== undefined && (await answered(id, "pair-b")) !== undefined, "both answers");
    const reporters = Object.values((await doc(id)).reporters);

    assert.equal(reporters.length, 2);
    assert.equal(new Set(reporters).size, 2);
});

test("a parent keeps only the newest reported answers and reporters", async () => {
    const id = await newSession(app);
    const was = { ...SUBAGENT_RECORDS };

    SUBAGENT_RECORDS.reported = 2;
    SUBAGENT_RECORDS.reporters = 3;

    try {
        await say(app, id, "spawn rec-a");
        await until(async () => (await answered(id, "rec-a")) !== undefined, "its first answer");
        const answers = [...(await doc(id)).agents["rec-a"]!.reported];
        const reporters = Object.values((await doc(id)).reporters);

        for (let round = 0; round < 4; round++) {
            const before = await answered(id, "rec-a");

            await say(app, id, "send rec-a");
            await until(async () => (await answered(id, "rec-a")) !== before, `answer ${round + 2}`);
            const state = await doc(id);

            answers.push(state.agents["rec-a"]!.reported.at(-1)!);
            reporters.push(...Object.values(state.reporters).filter((each) => !reporters.includes(each)));
        }

        const state = await doc(id);

        // Of five answers and five reporters: the newest two answers, and the newest three reporters.
        assert.equal(reporters.length, 5);
        assert.deepEqual(state.agents["rec-a"]!.reported, answers.slice(-2));
        assert.deepEqual(Object.values(state.reporters), reporters.slice(-3));
    } finally {
        Object.assign(SUBAGENT_RECORDS, was);
    }
});
