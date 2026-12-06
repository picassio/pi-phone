// An ask's time through a restart (PP-596, from pi-pocket 0.33's c7ed30fb, #513 by Tanner Middleton): a drop-in's tool
// asks with host.ask and no call id, the server restarts, and the tool, run again, asks again: the card has the time it
// was first asked, which the browser keeps unsent answers of an ask with no call under (`web/ask-answers.js`).
import { type App, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { TaskId } from "@earendil-works/pi-durable";
import { askedAt } from "../src/server/extension-points.ts";

const dataDir = join(root, "ask-time-data");
const dropIns = join(dataDir, "extensions");

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(`ok: ${text}`)]);
    }

    if (text.endsWith("ask me")) {
        return fauxAssistantMessage([fauxToolCall("drop_ask_time", {} as never)], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};
const model = scriptedModel(route);

let app: App;

before(async () => {
    mkdirSync(dropIns, { recursive: true });
    // Replay-safe: run again after a restart, it asks again, with the same id and no call.
    writeFileSync(
        join(dropIns, "ask-time.ts"),
        `/** Ask with no call: a drop-in whose tool asks the person with host.ask, run again after a restart. */
import { obj } from "@earendil-works/pi-schema";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";

export const pocketApi = 2;

export default (host) => {
    const tool = defineTool({
        name: "drop_ask_time",
        description: "Ask the person for a word.",
        parameters: obj({}),
        replay: "safe",
        execute: async (_args, api, context) => {
            const answer = await host.ask(
                { conversationId: api.conversationId, id: api.taskId + ":word", taskId: api.taskId, title: "A word, please", fields: [{ name: "word", label: "Word" }] },
                context,
            );

            return { output: [{ type: "text", text: answer.answered ? "answered " + answer.values.word : "declined" }] };
        },
    });

    return defineExtension({ name: "ask-time", tools: [tool] });
};
`,
    );
    app = await openApp(model, dataDir);
    await app.setExtensionEnabled(owner(app), "ask-time.ts", true);
});

after(() => cleanUpAll(() => app?.close(), () => rmSync(dataDir, { recursive: true, force: true })));

test("an ask with no call, asked again after a restart, keeps the time it was first asked", async () => {
    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "please ask me", requestId: crypto.randomUUID() });
    await until(() => app.approvals.forConversation(id).length === 1, "the tool asks");
    const [asked] = app.approvals.forConversation(id);

    assert.equal(asked!.callId, undefined, "an ask with no call");
    await new Promise((resolve) => setTimeout(resolve, 50));

    await app.close();
    app = await openApp(model, dataDir);
    await until(() => app.approvals.forConversation(id).length === 1, "the tool asks again", 20_000);
    const [again] = app.approvals.forConversation(id);

    assert.equal(again!.id, asked!.id);
    assert.equal(again!.createdAt, asked!.createdAt, "the same ask, the same time");

    assert.equal(await app.answerAsk(again!.id, { word: "pear" }, owner(app)), true);
    await until(() => !app.isBusy(id), "the run's end", 20_000);
});

test("a task that is not running in the session has no ask time", async () => {
    const id = await newSession(app);

    await assert.rejects(
        askedAt(app.harness, { conversationId: id, id: "999999:word", taskId: 999_999 as unknown as TaskId, title: "x" }, context),
        /task 999999 is not running in session/,
    );
});
