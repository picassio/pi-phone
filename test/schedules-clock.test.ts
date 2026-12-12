// A clock that jumps ahead, as after the device slept (PP-647, from pi-pocket 0.34.0 #561): a scheduled message due
// meanwhile goes out at once, and one due later at its time, not when the timer on the monotonic clock ends
// (src/server/app.ts, `#watchClock`, `#armWake`).
import { type App, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { PocketApp } from "../src/server/app.ts";
import { ScheduleDoc } from "../src/server/docs.ts";

let app: App | undefined;

after(() => cleanUpAll(() => app?.close()));

/** `clockCheckMs` is new with PP-647: on code without it, the option is ignored and the watch never runs. */
const fast = { clockCheckMs: 50 } as Partial<Parameters<typeof PocketApp.open>[0]>;

const pending = async (id: Parameters<App["commands"]["schedule"]>[0], schedule: string) =>
    (await app!.harness.snapshot(ScheduleDoc, id, context))?.items[schedule] !== undefined;

test("a scheduled message due while the device slept goes out once it wakes, not when the old timer ends", async () => {
    let offset = 0;

    app = await openApp(scriptedModel(), join(root, "clock-1"), () => Date.now() + offset, fast);

    const id = await newSession(app);
    const schedule = await app.commands.schedule(id, owner(app), { when: "in 30m check the build", zone: "UTC" });

    await until(async () => (await app!.harness.getTask(schedule.taskId, context))?.state.status === "sleeping", "the durable sleep");
    // The server's own start-up work is done first: any pass of the scheduler would see the sleep due.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    // A suspend of 31 minutes: the wall clock jumps, and the timer, on the monotonic clock, still has 30 minutes to go.
    offset += 31 * 60_000;
    await until(async () => !(await pending(id, schedule.id)), "the message to go out", 3_000);
    assert.ok(Date.now() + offset >= schedule.next);
});

test("a scheduled message whose time comes after the device woke goes out at its time, not when the old timer ends", async () => {
    await app?.close();

    let offset = 0;

    app = await openApp(scriptedModel(), join(root, "clock-2"), () => Date.now() + offset, fast);

    const id = await newSession(app);
    const schedule = await app.commands.schedule(id, owner(app), { when: "in 30m check the build", zone: "UTC" });

    await until(async () => (await app!.harness.getTask(schedule.taskId, context))?.state.status === "sleeping", "the durable sleep");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    // A suspend that ends 2 seconds before the time: the timer, on the monotonic clock, still has 30 minutes to go.
    offset += schedule.next - (Date.now() + offset) - 2_000;
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.ok(await pending(id, schedule.id), "not before its time");
    await until(async () => !(await pending(id, schedule.id)), "the message to go out at its time", 4_000);
    assert.ok(Date.now() + offset >= schedule.next);
});

test("a schedule due while the server starts waits for the start's own work, then goes out", async () => {
    await app?.close();

    let answeredAt: number | undefined;
    // Pi's answer to the scheduled message says when it went out.
    const model = scriptedModel((request) => {
        if (lastText(request as never).text.includes("check the build")) {
            answeredAt ??= Date.now();
        }

        return fauxAssistantMessage([fauxText("ok")]);
    });
    const dataDir = join(root, "clock-3");
    let offset = 0;

    app = await openApp(model, dataDir, () => Date.now() + offset, fast);

    const id = await newSession(app);
    const schedule = await app.commands.schedule(id, owner(app), { when: "in 30m check the build", zone: "UTC" });

    await app.close();
    // The server starts again 300 ms before the time, and its start's model upgrade takes a second.
    offset = schedule.next - Date.now() - 300;

    const upgrade = Object.getOwnPropertyDescriptor(PocketApp.prototype, "upgradeModels")!.value as (this: unknown) => Promise<unknown>;
    let upgradedAt: number | undefined;

    PocketApp.prototype.upgradeModels = async function (this: unknown) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const result = await upgrade.apply(this);

        upgradedAt = Date.now();

        return result;
    } as typeof PocketApp.prototype.upgradeModels;

    try {
        app = await openApp(model, dataDir, () => Date.now() + offset, fast);
    } finally {
        PocketApp.prototype.upgradeModels = upgrade as typeof PocketApp.prototype.upgradeModels;
    }

    await until(() => answeredAt !== undefined, "the message to go out once the server started", 3_000);
    assert.ok(answeredAt! >= upgradedAt!, "nothing went out before the start's work was done");
});
