// Step checks (PP-730, after Chord's design §6 "Step checks"): a right and the write it permits are one decision. Each
// test takes a right away between a route's first check and its write, with a hook on what the route waits for in
// between (as the owner changes someone's access while the route reads or waits), and the write is refused, with
// nothing of it written. One test per kind of right: seeing a session (a guest's sessions), steering (made a viewer),
// the wheel (take turns), starting sessions (invited to one session); and two kinds of write: one outside the store
// (a file) and a tool's (the person Pi works for).
import { type App, cleanUpAll, lastText, newSession, openApp, owner, root, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ChatDoc, ScheduleDoc, TurnsDoc } from "../src/server/docs.ts";
import { HttpError } from "../src/server/errors.ts";

const dataDir = join(root, "step-check");
/** What reached the model, so a refused message is seen not to. */
const asked: string[] = [];
const model = scriptedModel((request) => {
    asked.push(lastText(request as never).text);

    return fauxAssistantMessage([fauxText("ok")]);
});

let app: App;

before(async () => {
    app = await openApp(model, dataDir);
});

after(() => cleanUpAll(() => app?.close(), () => rmSync(dataDir, { recursive: true, force: true })));

/**
 * The next call of `object[method]` runs `revoke` first, then itself: the access change lands after the route's first
 * check and before its write. Gives a function that takes the hook away.
 */
function meanwhile<T extends object>(object: T, method: keyof T & string, revoke: () => unknown): () => void {
    const own = object as unknown as Record<string, unknown>;
    const original = own[method] as (...args: unknown[]) => unknown;
    let armed = true;

    own[method] = async (...args: unknown[]) => {
        if (armed) {
            armed = false;
            await revoke();
        }

        return original.apply(object, args);
    };

    return () => {
        Reflect.deleteProperty(object, method);
    };
}

/** A guest invited to session `id` (or to every session), who steers. */
function guest(name: string, sessions?: string[]) {
    return app.config.addUser(name, "guest", sessions).user;
}

/** Run `write` with the hook, then wait for the revocation's own clean-up (`#cancelRevoked`). */
async function refused(hook: () => void, write: () => Promise<unknown>, status: number): Promise<void> {
    try {
        await assert.rejects(write(), (error: unknown) => error instanceof HttpError && error.status === status);
    } finally {
        hook();
        await app.revoking;
    }
}

test("see: a guest whose session is taken away meanwhile posts no chat message", async () => {
    const id = await newSession(app);
    const other = await newSession(app);
    const bea = guest("Bea", [String(id)]);
    const hook = meanwhile(app, "conversation", () => app.setAccess(owner(app), bea.id, { sessions: [String(other)] }));

    await refused(hook, () => app.collab.postChat(id, bea, { text: "hello there", requestId: crypto.randomUUID() }), 404);

    const chat = await app.harness.snapshot(ChatDoc, id, BACKGROUND_CONTEXT);

    assert.equal(chat?.messages.some((each) => each.userId === bea.id) ?? false, false, "Bea's message was written after she lost the session");
});

test("steer: a guest made a viewer meanwhile renames nothing", async () => {
    const id = await newSession(app);
    const cy = guest("Cy");
    const hook = meanwhile(app.harness, "commit", () => app.setAccess(owner(app), cy.id, { role: "viewer" }));

    await refused(hook, () => app.commands.updateSession(id, cy, { title: "Cy's title" }), 403);
    assert.notEqual(app.sessionMeta(id)?.title, "Cy's title", "the rename went through after Cy became a viewer");
});

test("steer: a guest made a viewer meanwhile sends Pi nothing", async () => {
    const id = await newSession(app);
    const dee = guest("Dee");
    const hook = meanwhile(app, "agentState", () => app.setAccess(owner(app), dee.id, { role: "viewer" }));

    await refused(hook, () => app.commands.submit(id, dee, { text: "message from Dee", requestId: crypto.randomUUID() }), 403);

    const inspection = await app.harness.inspect(BACKGROUND_CONTEXT);

    assert.equal(inspection.submissions.some((each) => each.conversationId === id), false, "Dee's message waits in the queue");
    assert.equal(asked.includes("message from Dee"), false, "Dee's message reached Pi");
});

test("drive: a guest whose wheel is taken meanwhile changes no instructions", async () => {
    const id = await newSession(app);
    const eve = guest("Eve");
    // The owner turns take turns on and drives, in a commit of their own, just before Eve's write.
    const hook = meanwhile(app, "agentState", () =>
        app.harness.commit(async (tx) => {
            Object.assign(await tx.doc(TurnsDoc, id), { on: true, driver: owner(app).id, asks: [] });
        }, BACKGROUND_CONTEXT),
    );

    try {
        await refused(hook, () => app.commands.setInstructions(id, eve, "Answer in rhymes."), 409);
        assert.equal((await app.agentState(id))?.instructions, undefined, "Eve's instructions went in after the owner took the wheel");
    } finally {
        await app.harness.commit(async (tx) => {
            Object.assign(await tx.doc(TurnsDoc, id), { on: false, asks: [] });
        }, BACKGROUND_CONTEXT);
    }
});

test("start: a guest invited to one session meanwhile starts none", async () => {
    const id = await newSession(app);
    const fay = guest("Fay");
    const hook = meanwhile(app.workspace, "checkPlace", () => app.setAccess(owner(app), fay.id, { sessions: [String(id)] }));

    await refused(hook, () => app.commands.createSession(fay, { cwd: work, title: "Fay's own" }), 403);
    assert.equal(app.sessions().some((each) => each.title === "Fay's own"), false, "Fay's session was made after she was limited to one");
});

test("a write outside the store: a guest made a viewer meanwhile adds no file", async () => {
    const id = await newSession(app);
    const gil = guest("Gil");
    const hook = meanwhile(app, "conversation", () => app.setAccess(owner(app), gil.id, { role: "viewer" }));

    await refused(hook, () => app.workspace.putFile(id, gil, ".", "gil.txt", Buffer.from("x")), 403);
    assert.equal(existsSync(join(work, "gil.txt")), false, "Gil's file was written after he became a viewer");
});

test("a tool's write: once the person Pi works for is a viewer, Pi's schedule is not set", async () => {
    const id = await newSession(app);
    const hal = guest("Hal");
    const { submissionId } = await app.commands.submit(id, hal, { text: "work for Hal", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, BACKGROUND_CONTEXT))!.wait(BACKGROUND_CONTEXT);
    assert.equal(app.attribution.requesterOf(id), hal.id, "Pi works for Hal here");

    const hook = meanwhile(app.harness, "commit", () => app.setAccess(owner(app), hal.id, { role: "viewer" }));

    await refused(hook, () => app.schedules.add(id, { when: "in 2h", text: "check the build" }, app.runCheck(id, {})), 403);

    const schedules = await app.harness.snapshot(ScheduleDoc, id, BACKGROUND_CONTEXT);

    assert.equal(Object.keys(schedules?.items ?? {}).length, 0, "Pi's schedule was set after Hal became a viewer");
});
