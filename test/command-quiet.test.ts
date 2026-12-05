// The quiet limit of commands (PP-569, from pi-pocket #329, `deadline.ts`): a bash call that prints nothing for too long
// ends as timed out with what it printed, and its processes go; one that keeps printing, or gives its own timeout, runs
// on. The owner sets the limit, 15 minutes by default, 0 for never: in Menu › Machines and as machines.commandQuiet.
import { cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText("done")]);
    }

    const args = /run (\{.*\})$/s.exec(text)?.[1];

    return args === undefined
        ? fauxAssistantMessage([fauxText("noted")])
        : fauxAssistantMessage([fauxToolCall("bash", JSON.parse(args) as Parameters<typeof fauxToolCall>[1])], { stopReason: "toolUse" });
};

let app: App;
let id: ConversationId;

before(async () => {
    app = await openApp(scriptedModel(route), join(root, "command-quiet"));
    id = await newSession(app);
});

after(() => cleanUpAll(() => app?.close()));

/** Run a bash call through Pi: its result's text, and how long it took. */
async function run(args: object): Promise<{ text: string; ms: number }> {
    const started = Date.now();
    const { submissionId } = await app.commands.submit(id, owner(app), { text: `run ${JSON.stringify(args)}`, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    const results = (await (await app.harness.conversation(id, context))!.context(context)).messages
        .filter((message) => message.role === "toolResult")
        .map((message) => (message.content as { text?: string }[]).map((part) => part.text ?? "").join(""));

    return { text: results.at(-1) ?? "", ms: Date.now() - started };
}

test("the limit is 15 minutes by default, and the owner sets it in the settings, 0 for never", async () => {
    const { appSettings } = await import("../src/server/settings-registry.ts");
    const setting = appSettings(app).settings.find((each) => each.id === "machines.commandQuiet");

    assert.ok(setting !== undefined, "the setting machines.commandQuiet");
    assert.equal(await setting.read(undefined), "15 minutes");
    await setting.apply(owner(app), "30", undefined);
    assert.equal(app.config.commandQuietMinutes, 30);
    await setting.apply(owner(app), "off", undefined);
    assert.equal(await setting.read(undefined), "off");
    await assert.rejects(Promise.resolve(setting.apply(owner(app), "7", undefined)), /must be one of 0, 5, 15, 30, 60, 120/);
    await setting.apply(owner(app), "15", undefined);
    assert.equal(app.config.commandQuietMinutes, 15);
});

test("a bash call that prints nothing for the quiet limit times out with what it printed, and its processes go", async () => {
    app.config.commandQuietMinutes = 400 / 60_000;
    const marker = `quiet-${process.pid}-${Date.now()}`;
    const { text, ms } = await run({ command: `echo begun; sleep 30 # ${marker}` });

    assert.ok(ms < 10_000, `ended at the limit, not after the command: ${ms} ms`);
    assert.match(text, /begun/);
    assert.match(text, /Command timed out: it printed nothing/);
    // The sleep it started is gone too.
    const { execFileSync } = await import("node:child_process");

    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.doesNotMatch(execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }), new RegExp(marker));
});

test("a call that keeps printing, or gives its own timeout, runs past the quiet limit; 0 turns it off", async () => {
    app.config.commandQuietMinutes = 400 / 60_000;
    const busy = await run({ command: "for i in 1 2 3 4 5 6; do echo tick$i; sleep 0.2; done" });

    assert.match(busy.text, /tick6/);
    assert.doesNotMatch(busy.text, /timed out/);

    const own = await run({ command: "sleep 0.8; echo late", timeout: 5 });

    assert.match(own.text, /late/);

    app.config.commandQuietMinutes = 0;
    const off = await run({ command: "sleep 0.8; echo after" });

    assert.match(off.text, /after/);
});
