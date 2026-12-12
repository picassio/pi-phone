// Nothing vanishes around a Stop (PP-646, from pi-pocket 0.34.0 #556, #564, #569): a message, or a scheduled message,
// that comes while a Stop ends the run goes in after it, not withdrawn by its abort nor left behind the stopped run; an
// Interrupt's own message still goes first (src/server/stop-gate.ts, `Commands.abort`, `Commands.submit`, schedules).
import { type App, cleanUpAll, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { InboxDoc } from "@earendil-works/pi-durable";
import { ScheduleDoc } from "../src/server/docs.ts";

let app: App | undefined;

after(() => cleanUpAll(() => app?.close()));

// About 5 s of streaming at the scripted model's 2000 tokens a second; everything else is echoed.
const model = () =>
    scriptedModel((request) => {
        const { text } = lastText(request as never);

        return fauxAssistantMessage([fauxText(text.includes("stream a long answer") ? "word ".repeat(8000) : `echo: ${text}`)]);
    });

/** Make the Stop's abort wait `ms` first, as a slow abort would: the window between its hold and its abort. */
function slowAbort(on: App, before: () => Promise<unknown> = () => new Promise((resolve) => setTimeout(resolve, 300))): void {
    const conversation = on.conversation.bind(on);

    on.conversation = async (which) => {
        const handle = await conversation(which);
        const abort = handle.abort.bind(handle);

        handle.abort = async (...args: Parameters<typeof abort>) => {
            await before();

            return abort(...args);
        };

        return handle;
    };
}

test("a message sent in the same moment as Stop is answered after it, not withdrawn by it", async () => {
    app = await openApp(model(), join(root, "stop-1"));
    slowAbort(app);

    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: "sm-1" });
    await until(() => app!.isBusy(id), "the run to start");

    const stopping = app.commands.abort(id, owner(app), { hold: true });
    // Sent while the Stop has held the queue and not yet aborted the run.
    const sent = await app.commands.submit(id, owner(app), { text: "sent with the stop", requestId: "sm-2" });

    await stopping;

    const record = await (await app.harness.submission(sent.submissionId, context))!.wait(context);

    assert.equal(record.status, "done", JSON.stringify(record));
    await until(async () => (await modelTexts(app!, id)).join("\n").includes("echo: sent with the stop"), "its answer");
});

test("a message sent while Stop still winds the run down is answered once the run stopped, not left in the queue", async () => {
    await app?.close();
    app = await openApp(model(), join(root, "stop-2"));

    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: "sw-1" });
    await until(() => app!.isBusy(id), "the run to start");
    await app.commands.abort(id, owner(app), { hold: true });

    for (const [mode, text] of [
        ["followUp", "sent after the stop"],
        ["steer", "steered after the stop"],
    ] as const) {
        await app.commands.submit(id, owner(app), { text, mode, requestId: `sw-${mode}` });
    }

    await until(async () => /echo: steered after the stop/.test((await modelTexts(app!, id)).join("\n")), "the messages sent after the stop to be answered");
    await until(() => !app!.isBusy(id), "their run to end");
    assert.equal((await modelTexts(app, id)).join("\n").match(/echo: sent after the stop/g)?.length, 1);
    assert.equal((await app.harness.snapshot(InboxDoc, id, context))!.items.length, 0);
});

test("a message sent while an Interrupt stops the run waits for it, and goes after the Interrupt's own message", async () => {
    await app?.close();
    app = await openApp(model(), join(root, "stop-3"));
    slowAbort(app);

    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: "si-1" });
    await until(() => app!.isBusy(id), "the run to start");

    const interrupting = app.commands.submit(id, owner(app), { text: "the interrupt", mode: "interrupt", requestId: "si-2" });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const after = await app.commands.submit(id, owner(app), { text: "after the interrupt", requestId: "si-3" });

    await interrupting;
    assert.equal((await (await app.harness.submission(after.submissionId, context))!.wait(context)).status, "done");

    const texts = (await modelTexts(app, id)).join("\n");

    assert.ok(texts.indexOf("echo: the interrupt") >= 0 && texts.indexOf("echo: the interrupt") < texts.indexOf("echo: after the interrupt"), texts.slice(-400));
});

test("a scheduled message due while a Stop ends the run goes out after it, not withdrawn", async () => {
    await app?.close();

    let clock = Date.UTC(2026, 5, 4, 12, 50);

    app = await openApp(model(), join(root, "stop-4"), () => clock);

    const id = await newSession(app);
    const made = await app.commands.schedule(id, owner(app), { when: "in 10m first job", zone: "UTC" });

    await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: "ss-1" });
    await until(() => app!.isBusy(id), "the run to start");
    // The schedule's time comes between the Stop's hold of the queue and its abort.
    slowAbort(app, async () => {
        clock += 10 * 60_000;
        app!.harness.resume();
        await new Promise((resolve) => setTimeout(resolve, 500));
    });
    await app.commands.abort(id, owner(app), { hold: true });
    await until(async () => Object.keys((await app!.harness.snapshot(ScheduleDoc, id, context))?.items ?? {}).length === 0, "the schedule to go out", 5_000);
    await until(async () => (await modelTexts(app!, id)).join("\n").includes("[scheduled] first job"), "the scheduled message answered", 10_000);
    assert.ok(made.id.length > 0);
});
