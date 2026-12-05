// A tool marked for every subagent (`subagents: "always"`, PP-579 from pi-pocket 0.29's #296 by @vitalNohj) comes
// along with an explicit tool list, only while its extension runs in the parent session; other tools do not.
import { cleanUp, context, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, type ConversationId } from "@earendil-works/pi-durable";
import { SubagentsDoc } from "../src/server/docs.ts";

let app: Awaited<ReturnType<typeof openApp>>;
let tools: string[] | undefined;

const model = scriptedModel((request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text === "spawn") {
        return fauxAssistantMessage(
            [fauxToolCall("subagent", { action: "spawn", name: "helper", message: "Check it.", ...(tools === undefined ? {} : { tools }) } as never)],
            { stopReason: "toolUse" },
        );
    }

    return fauxAssistantMessage([fauxText("done")]);
});

before(async () => {
    mkdirSync(join(root, "data", "extensions"), { recursive: true });
    writeFileSync(
        join(root, "data", "extensions", "subagent-tools.ts"),
        `/** Tools for subagents: for tests. */
const tool = (name, options = {}) => ({
    name,
    description: "A test tool.",
    parameters: { type: "object", properties: {} },
    replay: "safe",
    ...options,
    execute: async () => ({ output: [{ type: "text", text: "ok" }] }),
});
export default () => [{
    name: "test-subagent-tools",
    tools: [tool("test_always", { subagents: "always" }), tool("test_optional")],
}];
`,
    );
    app = await openApp(model);
    await app.setExtensionEnabled(owner(app), "subagent-tools.ts", true);
});

after(async () => {
    await app?.close();
    cleanUp();
});

async function spawn(list: string[] | undefined, source?: ConversationId) {
    const parent = source ?? (await newSession(app));
    let child: ConversationId | undefined;

    tools = list;
    await say(app, parent, "spawn");
    await until(async () => {
        child = (await app.harness.snapshot(SubagentsDoc, parent, context))?.agents.helper?.conversationId;

        return child !== undefined && !app.isBusy(child);
    }, "the subagent's first answer");

    const agent = await (await app.conversation(child!)).agent(context);

    return { offered: agent.tools.map((tool) => tool.name), state: await app.harness.snapshot(AgentDoc, child!, context) };
}

test("an explicit list also gets the tools marked for every subagent, and no other tool", async () => {
    const { offered, state } = await spawn(["read", "bash"]);

    assert.ok(offered.includes("read") && offered.includes("bash"), offered.join(", "));
    assert.ok(offered.includes("test_always"), offered.join(", "));
    assert.ok(!offered.includes("test_optional"), offered.join(", "));
    assert.ok(Array.isArray(state?.tools) && state.tools.includes("test_always"));
});

test("a marked tool named in the list comes once", async () => {
    const { state } = await spawn(["read", "test_always"]);

    assert.equal((state?.tools as string[]).filter((name) => name === "test_always").length, 1);
});

test("an extension the parent's session removed gives no marked tool", async () => {
    const parent = await newSession(app);
    const agent = await (await app.conversation(parent)).agent(context);

    await (await app.conversation(parent)).configure(
        { extensions: { remove: agent.extensions.filter((extension) => extension.name === "test-subagent-tools") } },
        context,
    );

    const { offered, state } = await spawn(["read"], parent);

    assert.ok(!offered.includes("test_always"), offered.join(", "));
    assert.ok(Array.isArray(state?.tools) && !state.tools.includes("test_always"));
});

test("without a list, the subagent has the session's tools as before", async () => {
    const { offered } = await spawn(undefined);

    assert.ok(offered.includes("test_always") && offered.includes("test_optional"), offered.join(", "));
});
