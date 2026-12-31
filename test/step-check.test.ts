// Step checks (PP-730, after Chord's design §6 "Step checks"): a right and the write it permits are one decision. Each
// test takes a right away between a route's first check and its write, with a hook on what the route waits for in
// between (as the owner changes someone's access while the route reads or waits), and the write is refused, with
// nothing of it written. One test per kind of right: seeing a session (a guest's sessions), steering (made a viewer),
// the wheel (take turns), starting sessions (invited to one session); and two kinds of write: one outside the store
// (a file) and a tool's (the person Pi works for). Then the writes that came with PP-723, PP-729 and PP-732: the Grid's
// Kill, a vote on a card for several people, and the pages a tab holds; and PP-737's tidy by Pi (grid_arrange).
import { type App, cleanUpAll, context, fakeTab, lastText, newSession, openApp, owner, root, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ChatDoc, ScheduleDoc, TurnsDoc } from "../src/server/docs.ts";
import { HttpError } from "../src/server/errors.ts";
import type { ApprovalRequest } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";

const dataDir = join(root, "step-check");
/** What reached the model, so a refused message is seen not to. */
const asked: string[] = [];
const model = scriptedModel((request) => {
    const { role, text } = lastText(request as never);

    asked.push(text);

    // PP-737's tidy, asked by a person's message.
    if (role === "user" && text.endsWith("TIDY-STEP")) {
        return fauxAssistantMessage([fauxToolCall("grid_arrange", { place: "loose", as: "tidy" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("ok")]);
});

let app: App;
let server: Server;
let base = "";

before(async () => {
    mkdirSync(join(dataDir, "extensions"), { recursive: true });
    writeFileSync(
        join(dataDir, "extensions", "revoke-hook.ts"),
        `/** Test: the owner changes someone's access just as a grid_arrange call passes its hooks. */
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";

export default () => defineExtension({
    name: "revoke-hook",
    hooks: [hook(ToolTask, {
        beforeTool: async (call) => {
            if (call.name === "grid_arrange") {
                globalThis.__revoke?.();
            }

            return undefined;
        },
    })],
});
`,
    );
    app = await openApp(model, dataDir);
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    await app.setExtensionEnabled(owner(app), "revoke-hook.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() =>
    cleanUpAll(
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => rmSync(dataDir, { recursive: true, force: true }),
    ),
);

/** One of the Grid's routes, as a person's browser calls it with their token. */
async function grid(token: string, path: string, body: unknown): Promise<{ status: number; error?: string }> {
    const response = await fetch(`${base}/api/x/grid/${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "x-pocket": "1", "content-type": "application/json" },
        body: JSON.stringify(body),
    });

    return { status: response.status, error: ((await response.json()) as { error?: string }).error };
}

/** The next call of `object[method]` runs as it does, then `revoke`: for a check and a write with nothing awaited between. */
function rightAfter<T extends object>(object: T, method: keyof T & string, revoke: () => unknown): () => void {
    const own = object as unknown as Record<string, unknown>;
    const original = own[method] as (...args: unknown[]) => unknown;
    let armed = true;

    own[method] = (...args: unknown[]) => {
        const result = original.apply(object, args);

        if (armed) {
            armed = false;
            revoke();
        }

        return result;
    };

    return () => {
        Reflect.deleteProperty(object, method);
    };
}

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

test("the Grid's Kill (PP-723): a guest made a viewer while it looks at what runs freezes and stops nothing", async () => {
    const id = await newSession(app);
    const { user: kai, token } = app.config.addUser("Kai", "guest");

    assert.equal((await grid(token, "change", { ops: [{ place: "loose", put: [{ id: `s${id}`, x: 0, y: 0 }] }] })).status, 200);

    // The Kill names what it stops first (it looks at what sessions left running), then freezes the grid and stops it.
    const hook = meanwhile(app.background, "lookAll", () => app.setAccess(owner(app), kai.id, { role: "viewer" }));

    try {
        const killed = await grid(token, "kill", { place: "loose" });

        assert.equal(killed.status, 403, killed.error ?? "");
    } finally {
        hook();
        await app.revoking;
    }

    const settings = app.dataFor("grid").get(kai.id, "settings") as Record<string, { frozen?: unknown }> | undefined;

    assert.equal(app.freeze.isFrozen(id), false, "the session was frozen after Kai became a viewer");
    assert.equal(settings?.loose?.frozen, undefined, "Kai's grid says it is frozen");
});

test("a card for several people (PP-729): the vote of a guest made a viewer meanwhile is not counted", async () => {
    const id = await newSession(app);
    const mia = guest("Mia");
    const ned = guest("Ned");
    const request: ApprovalRequest = {
        id: "step-check-quorum",
        conversationId: id,
        taskId: 1 as never,
        callId: "call-quorum",
        tool: "bash",
        subject: "rm -rf build",
        reason: "risky",
        createdAt: Date.now(),
        audience: { people: [mia.id, ned.id], policy: "quorum", quorum: 2 },
    };
    const answered = app.approvals.request(request, context);
    const step = app.approvals.waiting(request.id)?.step;
    // Who may answer is decided; the vote is counted right after, with nothing awaited between.
    const hook = rightAfter(app, "cannotAllow", () => app.setAccess(owner(app), mia.id, { role: "viewer" }));

    await refused(hook, () => app.answerApproval(request.id, true, mia, false, undefined, { step }), 403);
    assert.deepEqual(app.approvals.waiting(request.id)?.votes ?? [], [], "Mia's yes was counted after she became a viewer");

    // Ned's no ends it: two yes can no longer come.
    assert.equal(await app.answerApproval(request.id, false, ned, false, undefined, { step }), true);
    assert.deepEqual(await answered, { allow: false, by: "Ned" });
});

test("the pages a tab holds (PP-732): a guest invited to one session meanwhile holds no Grid page", async () => {
    const id = await newSession(app);
    const ola = guest("Ola");
    const tab = fakeTab(id, ola);

    await app.attach(tab.client);

    try {
        // The route checked Ola as the request came in; the owner limits her to this session while its body is read.
        app.setAccess(owner(app), ola.id, { sessions: [String(id)] });
        await app.revoking;
        assert.throws(() => app.setReferences(ola, tab.client.connection, ["page:grid:loose"]), (error: unknown) => error instanceof HttpError && error.status === 403);
        assert.deepEqual(app.references.holders("page:grid:loose"), [], "Ola holds the Grid's page she may no longer open");
    } finally {
        app.detach(tab.client);
    }
});

test("the Grid's tidy (PP-737): once the person Pi works for is a viewer, grid_arrange moves no card", async () => {
    const a = await newSession(app);
    const b = await newSession(app);
    const { user: pia, token } = app.config.addUser("Pia", "guest");

    assert.equal((await grid(token, "change", { ops: [{ place: "loose", put: [{ id: `s${a}`, x: 0, y: 0 }, { id: `s${b}`, x: 900, y: 700 }] }] })).status, 200);

    const spots = () => JSON.stringify((app.dataFor("grid").get(pia.id, "spots") as Record<string, unknown> | undefined)?.loose);
    const before = spots();
    let revoked = false;

    (globalThis as { __revoke?: () => void }).__revoke = () => {
        revoked = true;
        app.setAccess(owner(app), pia.id, { role: "viewer" });
    };

    try {
        const { submissionId } = await app.commands.submit(a, pia, { text: "please TIDY-STEP", requestId: crypto.randomUUID() });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        await app.revoking;
        await app.harness.waitForIdle(context);
        assert.equal(revoked, true, "the call came to its hooks");
        assert.equal(spots(), before, "Pia's cards moved after she became a viewer");
    } finally {
        delete (globalThis as { __revoke?: () => void }).__revoke;
    }
});
