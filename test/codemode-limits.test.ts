// Codemode limits (PP-648, from pi-pocket 0.34.0 #583 and #579): one script makes at most 200 tool calls and its calls
// ask for at most 20 approvals, past which the next call is refused and the script goes on; a call still in its hooks
// when its script ended never runs; hooks see each nested call's own id (src/server/extensions/codemode.ts,
// src/server/host.ts `Approvals.gate`).
import { type App, cleanUpAll, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

const dataDir = join(root, "codemode-limits");
const marks = join(root, "codemode-marks");
const seenFile = join(root, "codemode-seen.json");

/** Each test's script, by the word the person says. */
const SCRIPTS: Record<string, string> = {
    "many calls": `const out = [];
for (let i = 0; i < 202; i++) {
    try { await tools.tick({ n: i }); out.push("ok"); } catch (e) { out.push(e.message); }
}
return JSON.stringify([out.filter((x) => x === "ok").length, out[200], out[201]]);`,
    "many asks": `const out = [];
for (let i = 0; i < 22; i++) {
    try { await tools.ask_me({ n: i }); out.push("ok"); } catch (e) { out.push(e.message); }
}
return JSON.stringify([out.filter((x) => x === "ok").length, out[20], out[21]]);`,
    "late call": `tools.mark({ name: "late" }); return "early";`,
    "two calls": `await Promise.all([tools.tick({ n: 1 }), tools.tick({ n: 2 })]); return "two";`,
};

/** The script's result as the model read it, by script; the codemode call's id, by script. */
const results: Record<string, string> = {};
const callIds: Record<string, string> = {};

const model = scriptedModel((request) => {
    const { role, text } = lastText(request as never);
    const last = request.messages.at(-1) as { toolCallId?: string } | undefined;

    if (role === "toolResult") {
        const name = Object.keys(callIds).find((each) => callIds[each] === last?.toolCallId);

        if (name !== undefined) {
            results[name] = text;
        }

        return fauxAssistantMessage([fauxText("done")]);
    }

    const name = Object.keys(SCRIPTS).find((each) => text.includes(`run ${each}`));

    if (name === undefined) {
        return fauxAssistantMessage([fauxText("ok")]);
    }

    const call = fauxToolCall("codemode", { code: SCRIPTS[name]! });

    callIds[name] = call.id;

    return fauxAssistantMessage([call], { stopReason: "toolUse" });
});

let app: App;

before(async () => {
    mkdirSync(join(dataDir, "extensions"), { recursive: true });
    mkdirSync(marks, { recursive: true });
    writeFileSync(
        join(dataDir, "extensions", "limits.ts"),
        `/** Test: a quick tool, a tool that asks the person, a tool that writes a mark, and a slow hook on it. */
import { obj, num, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, hook, ToolTask } from "@earendil-works/pi-durable";
import { writeFileSync } from "node:fs";

export const pocketApi = 2;

export default (host) => {
    const seen = [];

    return defineExtension({
        name: "limits",
        tools: [
            defineTool({ name: "tick", description: "Tick.", parameters: obj({ n: num() }), annotations: { readOnlyHint: true },
                execute: async (args) => ({ output: [{ type: "text", text: "tick " + args.n }] }) }),
            defineTool({ name: "ask_me", description: "Ask.", parameters: obj({ n: num() }), replay: "safe",
                execute: async (args, api, context) => {
                    const answer = await host.ask({ conversationId: api.conversationId, id: api.taskId + ":" + api.callId, taskId: api.taskId, callId: api.callId, title: "Ask " + args.n }, context);

                    return { output: [{ type: "text", text: answer.answered ? "yes" : "no" }] };
                } }),
            defineTool({ name: "mark", description: "Mark.", parameters: obj({ name: str() }),
                execute: async (args) => {
                    writeFileSync(${JSON.stringify(marks)} + "/" + args.name, "x");

                    return { output: [{ type: "text", text: "marked" }] };
                } }),
        ],
        hooks: [
            hook(ToolTask, {
                beforeTool: async (call, api) => {
                    if (call.name === "tick" && call.parent !== undefined) {
                        seen.push({ call: call.id, api: api.callId ?? null, parent: call.parent.callId });
                        writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify(seen));
                    }

                    // A slow verdict: the script has ended before it comes.
                    if (call.name === "mark") {
                        await new Promise((resolve) => setTimeout(resolve, 400));
                    }

                    return undefined;
                },
            }),
        ],
    });
};
`,
    );
    app = await openApp(model, dataDir);
    await app.setExtensionEnabled(owner(app), "limits.ts", true);
});

after(() => cleanUpAll(() => app?.close(), () => rmSync(dataDir, { recursive: true, force: true })));

test("a script makes at most 200 tool calls: the 201st is refused with why, and the script goes on", async () => {
    const id = await newSession(app);

    await say(app, id, "run many calls");
    await until(() => results["many calls"] !== undefined && !app.isBusy(id), "the script's result", 120_000);

    const [ok, refused, again] = JSON.parse(results["many calls"]!.split("Output:\n")[1]!.trim()) as [number, string, string];

    assert.equal(ok, 200);
    assert.match(refused, /This script made 200 tool calls, the most one script can make\. Split the work into more scripts\./);
    assert.equal(again, refused);
});

test("a script's calls ask for at most 20 approvals: no 21st card shows, the next calls are refused, and the script goes on", async () => {
    const id = await newSession(app);
    let cards = 0;
    let done = false;
    // The person answers each card as it shows.
    const answering = (async () => {
        while (!done) {
            for (const request of app.approvals.forConversation(id)) {
                cards += 1;
                await app.answerAsk(request.id, {}, owner(app));
            }

            await new Promise((resolve) => setTimeout(resolve, 5));
        }
    })();

    try {
        await say(app, id, "run many asks");
        await until(() => results["many asks"] !== undefined && !app.isBusy(id), "the script's result", 120_000);
    } finally {
        done = true;
        await answering;
    }

    const [ok, refused, again] = JSON.parse(results["many asks"]!.split("Output:\n")[1]!.trim()) as [number, string, string];

    assert.equal(ok, 20);
    assert.equal(cards, 20, "no 21st card");
    assert.match(refused, /This script's calls asked for 20 approvals, the most one script can ask for\. Split the work into more scripts\./);
    assert.match(again, /asked for 20 approvals/);
});

// #579: in pi-phone a script's calls are Pi Durable's nested tool tasks, owned by the codemode call.
test("a call still in its hooks when its script ends does not run after it", async () => {
    const id = await newSession(app);

    await say(app, id, "run late call");
    await until(() => results["late call"] !== undefined && !app.isBusy(id), "the script's result", 20_000);
    assert.match(results["late call"]!, /early/);
    // The hook's verdict comes 400 ms after the call started: what would run after it runs at once.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(existsSync(join(marks, "late")), false, "the call ran after its script ended");
});

test("a hook sees each nested call's own id, under its script's call", async () => {
    const id = await newSession(app);

    await say(app, id, "run two calls");
    await until(() => results["two calls"] !== undefined && !app.isBusy(id), "the script's result", 20_000);

    const parent = callIds["two calls"]!;
    const seen = (JSON.parse(readFileSync(seenFile, "utf8")) as { call: string; api: string | null; parent: string }[]).filter((each) => each.parent === parent);

    // pi-phone's hooks key on the call they see (`call.id`, as `extensions/secrets.ts` does): Pi Durable's hook api has no
    // call id of its own, for a model's call or a script's, so none can name the script's call instead.
    assert.deepEqual(seen.map((each) => each.call).sort(), [`${parent}/c1`, `${parent}/c2`]);
    assert.deepEqual(seen.map((each) => each.api), [null, null]);
});
