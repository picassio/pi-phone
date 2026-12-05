// host.pendingApprovals (PP-579, from pi-pocket 0.30's #351 by nohj): a drop-in reads the cards that wait and hears
// them come and go, with the kind of action only, and only those everyone who sees its session may see.
import { type App, cleanUp, context, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { withAbortSignal } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ApprovalRequest, PocketHost } from "../src/server/host.ts";

let app: App;
const shared = globalThis as unknown as { approvalsHost?: PocketHost };

before(async () => {
    const dropIns = join(root, "data", "extensions");

    mkdirSync(dropIns, { recursive: true });
    writeFileSync(
        join(dropIns, "watcher.ts"),
        `/** Watcher: keeps the host, for tests. */
export const pocketApi = 2;

export default (host, web) => {
    globalThis.approvalsHost = host;
    web.route("GET", "ok", () => ({ ok: true }));
};
`,
    );
    app = await openApp(scriptedModel());
    await app.setExtensionEnabled(owner(app), "watcher.ts", true);
    await until(() => shared.approvalsHost !== undefined, "the drop-in's host");
});

after(async () => {
    await app?.close();
    cleanUp();
});

let cards = 0;

/** A card in `conversation`, as a tool asks one: its answer, and how to end its wait. */
function ask(conversation: ConversationId, extra: Partial<ApprovalRequest> = {}) {
    const stop = new AbortController();
    const request: ApprovalRequest = {
        id: `card-${++cards}`,
        conversationId: conversation,
        taskId: 1 as never,
        tool: "secret_use",
        subject: "Use SECRET_TOKEN in curl https://example.com/?key=abc",
        reason: "It reads the private file /home/owner/notes.txt",
        createdAt: 1_700_000_000_000,
        ...extra,
    };
    const answer = app.approvals.request(request, withAbortSignal(stop.signal, context)).catch(() => undefined);

    return { request, answer, stop };
}

async function session() {
    const id = await newSession(app);

    await say(app, id, "hello");

    return id;
}

test("list gives what waits in the session, without any of its words", async () => {
    const id = await session();
    const { request } = ask(id);
    const host = shared.approvalsHost!;
    const listed = host.pendingApprovals.list(id);

    assert.equal(listed.length, 1);
    assert.deepEqual({ ...listed[0] }, { id: request.id, conversationId: id, session: id, createdAt: request.createdAt, tool: "tool", summary: "Run a tool (arguments redacted)", state: "pending" });
    assert.ok(Object.isFrozen(listed[0]));
    assert.doesNotMatch(JSON.stringify(listed), /SECRET_TOKEN|notes\.txt|secret_use/);
    app.approvals.answer(request.id, { allow: false, by: "test" });
    assert.equal(host.pendingApprovals.list(id).length, 0);
});

test("a question is an ask; the events say each card's coming and its end, with no answer or name", async () => {
    const id = await session();
    const host = shared.approvalsHost!;
    const heard: string[] = [];
    const offCreated = host.pendingApprovals.on(id, "created", (each) => void heard.push(`created ${each.tool}`));
    const offResolved = host.pendingApprovals.on(id, "resolved", (each) => {
        assert.deepEqual(Object.keys(each).sort(), ["conversationId", "createdAt", "id", "outcome", "session", "state", "summary", "tool"]);
        heard.push(`resolved ${each.outcome}`);
    });

    const first = ask(id, { form: { type: "ask", title: "Token", fields: [{ name: "t", label: "Token" }], submit: "Send" } });

    app.approvals.answer(first.request.id, { allow: true, by: "Ada", values: { t: "hunter2" } });
    const second = ask(id);

    app.approvals.answer(second.request.id, { allow: false, by: "Ada" });
    // The same card asked again replaces the first.
    ask(id, { id: "again" });
    const again = ask(id, { id: "again" });

    // Its wait ends without an answer.
    again.stop.abort();
    await until(() => heard.length === 8, `eight events, heard ${heard.join(", ")}`);
    assert.deepEqual(heard, ["created ask", "resolved allowed", "created tool", "resolved denied", "created tool", "resolved superseded", "created tool", "resolved cancelled"]);
    offCreated();
    offResolved();
});

test("a card in a session a guest cannot see is not listed to a session the guest shares", async () => {
    const mine = await session();
    const ours = await session();
    const guest = app.config.addUser("Gale", "guest", [String(ours)]).user;

    try {
        const { request } = ask(mine);
        const host = shared.approvalsHost!;

        assert.deepEqual(host.pendingApprovals.list(mine).map((each) => each.id), [request.id]);
        assert.deepEqual(host.pendingApprovals.list(ours), []);
        app.approvals.answer(request.id, { allow: false, by: "test" });
    } finally {
        app.config.removeUser(guest.id);
    }
});

test("a listener that throws stops no card and no other listener; one that stopped hears nothing", async () => {
    const id = await session();
    const host = shared.approvalsHost!;
    const heard: string[] = [];

    host.pendingApprovals.on(id, "created", () => {
        throw new Error("boom with a secret");
    });
    const off = host.pendingApprovals.on(id, "created", () => void heard.push("gone"));

    off();
    host.pendingApprovals.on(id, "created", (each) => void heard.push(each.id));
    const { request } = ask(id);

    await until(() => heard.length === 1, "the listener");
    assert.deepEqual(heard, [request.id]);
    assert.equal(app.approvals.all().some((each) => each.id === request.id), true);
    app.approvals.answer(request.id, { allow: true, by: "test" });
});

test("a session nobody asks in, or an unknown one, is refused", () => {
    assert.throws(() => shared.approvalsHost!.pendingApprovals.list(999_999 as ConversationId), /works for someone/);
});
