// Saved system prompts (PP-661): the owner's library of system prompts (Settings › System prompts) and a session's copy
// of one. (1) The library: add, edit, rename, duplicate, delete, versions and restore, per person, the API the owner's
// alone, no length limit. (2) Choosing a saved prompt copies it into the session, which remembers where it came from; a
// later edit of the saved one does not reach the session. (3) A session switches between Pi's own prompt and its copy
// any time, from its next message, and going to Pi's own and back keeps the copy as edited. (4) Pi saves a prompt only
// on the owner's card (the whole text, and the diff for an edit), and sets a session from the library with the
// sessions.systemPrompt card (`saved:<name>`); both tools wait for tool_search. (5) A new session has no prompt of its
// own; a subagent runs on its session's copy; a fork runs as its source.
import { type App, cleanUp, context, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getCurrentSystemPrompt, type Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { DEFERRED_TOOLS } from "../src/server/deferred-tools.ts";
import type { ApprovalRequest } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";
import { SavedPrompts } from "../src/server/saved-prompts.ts";
import { appSettings } from "../src/server/settings-registry.ts";
import { SystemPromptDoc, type SystemPromptForm } from "../src/server/system-prompt.ts";

/** Every request: the newest message's text and the system text as the provider reads it. */
const requests: { text: string; system: string; tools: string[] }[] = [];
const calls: Record<string, [string, Record<string, unknown>]> = {
    "save the poet": ["system_prompt_save", { name: "Poet", mode: "full", text: "Answer only in rhymes.", note: "first" }],
    "edit the poet": ["system_prompt_save", { name: "poet", text: "Answer only in rhymes.\nFour lines at most.", note: "shorter" }],
    "rename the poet": ["system_prompt_save", { name: "Poet", rename: "Rhymer" }],
    "list the prompts": ["system_prompt_list", {}],
    "show the rhymer": ["system_prompt_list", { name: "Rhymer" }],
};

const faux = scriptedModel(
    ((request: { messages: Message[] }) => {
        const { role, text } = lastText(request as never);
        const toolResults = request.messages.slice(request.messages.findLastIndex((message) => message.role === "user") + 1).filter((message) => message.role === "toolResult");

        // The tools offered: those the system messages add, less those they take away.
        const tools = new Set<string>();

        for (const message of request.messages as { role: string; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] }[]) {
            // A message's removals first: a tool declared again is in both.
            message.toolsRemoved?.forEach((tool) => tools.delete(tool.name));
            message.toolsAdded?.forEach((tool) => tools.add(tool.name));
        }

        requests.push({ text, system: getCurrentSystemPrompt(request.messages), tools: [...tools] });

        if (role === "user") {
            for (const [ask, [tool, args]] of Object.entries(calls)) {
                if (text.replace(/^\[from: [^\]]+\] /, "") === ask) {
                    return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
                }
            }
        }

        if (text.endsWith("start a helper") && toolResults.length === 0) {
            return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "helper", message: "look around" })], { stopReason: "toolUse" });
        }

        return fauxAssistantMessage([fauxText(role === "toolResult" ? `told: ${text}` : "ok")]);
    }) as never,
    { contextWindow: 2_000_000 },
);

let app: App;

before(async () => {
    app = await openApp(faux);
});

after(async () => {
    await app.close();
    cleanUp();
});

/** The newest request whose message ends with `text`. */
const sent = (text: string) => {
    const found = requests.findLast((each) => each.text.endsWith(text));

    assert.ok(found !== undefined, `a request for “${text}”`);

    return found;
};
const doc = (id: ConversationId) => app.harness.snapshot(SystemPromptDoc, id, context);
const me = () => owner(app);
const setting = () => appSettings(app).settings.find((each) => each.id === "sessions.systemPrompt")!;

/** One turn in `id`; with `answer`, its card is read (and `meanwhile` run) before the owner answers it so. */
async function turn(id: ConversationId, text: string, answer?: boolean, meanwhile?: () => void): Promise<{ said: string; card?: ApprovalRequest & { form: SystemPromptForm } }> {
    const { submissionId } = await app.commands.submit(id, me(), { text, requestId: crypto.randomUUID() });
    let card: (ApprovalRequest & { form: SystemPromptForm }) | undefined;

    if (answer !== undefined) {
        await until(() => app.approvals.forConversation(id).length > 0, "the card");
        card = app.approvals.forConversation(id)[0] as ApprovalRequest & { form: SystemPromptForm };
        meanwhile?.();
        await app.answerApproval(card.id, answer, me());
    }

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    const view = await (await app.harness.conversation(id, context))!.context(context);
    const said = view.messages.filter((message) => message.role === "toolResult").at(-1);

    return { said: JSON.stringify(said?.content ?? ""), ...(card === undefined ? {} : { card }) };
}

test("1. the library: add, edit, rename, duplicate, delete, versions and restore, each person's own, no length limit", () => {
    let clock = 1000;
    const store = new SavedPrompts(mkdtempSync(join(root, "saved-prompts-")), { now: () => clock++ });

    try {
        const first = store.create("tuan", { name: "Reviewer", mode: "base", text: "You review code.", note: "made" });

        assert.deepEqual([first.name, first.mode, first.version, first.versions, first.text], ["Reviewer", "base", 1, 1, "You review code."]);
        assert.throws(() => store.create("tuan", { name: "reviewer", mode: "base", text: "x" }), { status: 409 }, "names are one per person, in any case");
        assert.throws(() => store.create("tuan", { name: "", mode: "base", text: "x" }), { status: 400 });
        assert.throws(() => store.create("tuan", { name: "Empty", mode: "base", text: "  " }), { status: 400 });
        assert.throws(() => store.create("tuan", { name: "Odd", mode: "half", text: "x" }), { status: 400 });

        // Another person's library is their own: the same name is free there, and neither sees the other's.
        const theirs = store.create("gina", { name: "Reviewer", mode: "full", text: "Gina's reviewer." });

        assert.deepEqual(store.list("tuan").map((each) => each.name), ["Reviewer"]);
        assert.equal(store.find("tuan", theirs.id), undefined);
        assert.throws(() => store.update("tuan", theirs.id, { text: "mine now" }), { status: 404 });

        // An edit of the text or mode keeps a version; a rename keeps none, and the id stays.
        const edited = store.update("tuan", first.id, { text: "You review code. Be brief.", note: "brief", expect: 1 });

        assert.deepEqual([edited.version, edited.versions], [2, 2]);
        assert.throws(() => store.update("tuan", first.id, { text: "stale", expect: 1 }), { status: 409 }, "a change made from an old version is refused");
        const renamed = store.update("tuan", first.id, { name: "Code reviewer" });

        assert.deepEqual([renamed.id, renamed.name, renamed.version, renamed.versions], [first.id, "Code reviewer", 2, 2]);
        assert.equal(store.update("tuan", first.id, { mode: "full" }).version, 3);

        // Duplicate: a new prompt of the same text, at version 1; names count up.
        const copy = store.duplicate("tuan", first.id);
        const again = store.duplicate("tuan", first.id);

        assert.deepEqual([copy.name, copy.version, copy.text, copy.mode], ["Code reviewer (copy)", 1, "You review code. Be brief.", "full"]);
        assert.equal(again.name, "Code reviewer (copy 2)");
        assert.notEqual(copy.id, first.id);

        // Versions, newest first, and restore as a new version.
        assert.deepEqual(store.versions("tuan", first.id).map((each) => [each.n, each.mode, each.note]), [
            [3, "full", ""],
            [2, "base", "brief"],
            [1, "base", "made"],
        ]);
        const restored = store.restore("tuan", first.id, 1);

        assert.deepEqual([restored.version, restored.mode, restored.text], [4, "base", "You review code."]);
        assert.equal(store.versions("tuan", first.id)[0]!.note, "Restored version 1");

        // No length limit.
        const long = "Rule. ".repeat(40_000);

        assert.equal(store.update("tuan", copy.id, { text: long }).chars, long.length);
        assert.equal(store.get("tuan", copy.id).text, long);

        // Delete: it and its versions go.
        store.remove("tuan", again.id);
        assert.deepEqual(store.list("tuan").map((each) => each.name), ["Code reviewer", "Code reviewer (copy)"]);
        assert.throws(() => store.versions("tuan", again.id), { status: 404 });
    } finally {
        store.close();
    }
});

test("1. the API is the owner's: list, add, edit, duplicate, versions, restore and delete; a teammate is refused", async () => {
    const server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const guest = app.config.addUser("Gil", "guest");
    const call = async (path: string, method = "GET", body?: unknown, token = app.config.ownerToken) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
            method,
            headers: { authorization: `Bearer ${token}`, "x-pocket": "1", "content-type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });

        return { status: response.status, body: (await response.json()) as { prompt?: { id: number; name: string; version: number; text: string }; prompts?: { name: string }[]; versions?: { n: number }[] } };
    };

    try {
        const made = await call("system-prompts", "POST", { name: "API prompt", mode: "base", text: "From the API." });

        assert.equal(made.status, 200, JSON.stringify(made.body));
        const id = made.body.prompt!.id;

        assert.ok((await call("system-prompts")).body.prompts!.some((each) => each.name === "API prompt"));
        assert.equal((await call(`system-prompts/${id}`, "PUT", { text: "From the API, edited.", expect: 1 })).body.prompt!.version, 2);
        assert.equal((await call(`system-prompts/${id}`, "PUT", { text: "Stale.", expect: 1 })).status, 409);
        assert.equal((await call(`system-prompts/${id}/duplicate`, "POST", {})).body.prompt!.name, "API prompt (copy)");
        assert.deepEqual((await call(`system-prompts/${id}/versions`)).body.versions!.map((each) => each.n), [2, 1]);
        assert.equal((await call(`system-prompts/${id}/restore`, "POST", { n: 1 })).body.prompt!.text, "From the API.");

        for (const [path, method, body] of [
            ["system-prompts", "GET", undefined],
            ["system-prompts", "POST", { name: "Mine", mode: "base", text: "x" }],
            [`system-prompts/${id}`, "GET", undefined],
            [`system-prompts/${id}`, "DELETE", undefined],
        ] as const) {
            assert.equal((await call(path, method, body, guest.token)).status, 403, `${method} ${path}`);
        }

        assert.equal((await call(`system-prompts/${id}`, "DELETE")).status, 200);
        assert.equal((await call(`system-prompts/${id}`)).status, 404);
    } finally {
        server.closeAllConnections();
        server.close();
    }
});

test("2. choosing a saved prompt copies it: the session remembers where from, and a later edit of the saved one does not reach it", async () => {
    const id = await newSession(app);
    const saved = app.savedPrompts.create(me().id, { name: "Pirate", mode: "full", text: "Talk like a pirate." });

    await app.commands.useSavedPrompt(id, me(), "pirate");
    assert.deepEqual((await doc(id))?.from, { id: saved.id, name: "Pirate", version: 1 });
    await say(app, id, "ahoy");
    assert.equal(sent("ahoy").system, "Talk like a pirate.");

    app.savedPrompts.update(me().id, saved.id, { text: "Talk like a pirate captain." });
    await say(app, id, "ahoy again");
    assert.equal(sent("ahoy again").system, "Talk like a pirate.", "the session keeps its copy");

    const view = await app.commands.systemPrompt(id, me());

    assert.deepEqual(view.from, { id: saved.id, name: "Pirate", version: 1 });
    assert.deepEqual(view.copy, { mode: "full", text: "Talk like a pirate." });
    assert.ok(view.saved.some((each) => each.id === saved.id && each.version === 2 && !("text" in each)), "the saved prompts, without their texts");

    // The editor's own copy of a saved prompt: { id, version } checked, one of the owner's at a version it has had.
    await assert.rejects(app.commands.setSystemPrompt(id, me(), { mode: "full", text: "x" }, { id: saved.id, version: 9 }), { status: 400 });
    await assert.rejects(app.commands.setSystemPrompt(id, me(), { mode: "full", text: "x" }, { id: 99_999, version: 1 }), { status: 404 });
    await app.commands.setSystemPrompt(id, me(), { mode: "full", text: "Talk like a pirate captain." }, { id: saved.id, version: 2 });
    assert.deepEqual((await doc(id))?.from, { id: saved.id, name: "Pirate", version: 2 });
    // A text of the session's own forgets where it came from.
    await app.commands.setSystemPrompt(id, me(), { mode: "base", text: "Mine." }, null);
    assert.equal((await doc(id))?.from, undefined);
});

test("3. switching to Pi's own prompt keeps the session's edited copy; choosing it again brings it back, from the next message", async () => {
    const id = await newSession(app);
    const saved = app.savedPrompts.create(me().id, { name: "Haiku", mode: "full", text: "Answer in haiku." });

    await say(app, id, "with Pi's own");
    const pis = sent("with Pi's own").system;

    await app.commands.useSavedPrompt(id, me(), saved.id);
    // Edited in the session: its copy only.
    await app.commands.setSystemPrompt(id, me(), { mode: "full", text: "Answer in haiku. Seasons only." });
    await say(app, id, "edited copy");
    assert.equal(sent("edited copy").system, "Answer in haiku. Seasons only.");
    assert.equal(app.savedPrompts.get(me().id, saved.id).text, "Answer in haiku.", "the saved one is unchanged");

    // Pi's own prompt: the next message has it, and the copy is kept.
    await app.commands.setSystemPrompt(id, me(), null);
    await say(app, id, "back to Pi");
    assert.equal(sent("back to Pi").system, pis);
    const off = await app.commands.systemPrompt(id, me());

    assert.equal(off.mode, null);
    assert.deepEqual(off.copy, { mode: "full", text: "Answer in haiku. Seasons only." });
    assert.deepEqual(off.from, { id: saved.id, name: "Haiku", version: 1 });
    assert.equal(await setting().read(String(id)), "none");

    // Chosen again: the edited copy, from the next message.
    await app.commands.setSystemPrompt(id, me(), off.copy);
    await say(app, id, "haiku again");
    assert.equal(sent("haiku again").system, "Answer in haiku. Seasons only.");
    assert.deepEqual((await doc(id))?.from, { id: saved.id, name: "Haiku", version: 1 }, "still a copy of Haiku");
});

test("4. Pi saves a prompt only on the owner's card: the whole text, the diff for an edit, a rename; Deny saves nothing", async () => {
    const id = await newSession(app);
    let waiting = -1;
    const denied = await turn(id, "save the poet", false, () => {
        waiting = app.savedPrompts.list(me().id).filter((each) => each.name === "Poet").length;
    });

    assert.equal(waiting, 0, "nothing saved while the card waits");
    assert.equal(denied.card?.tool, "system_prompt_save");
    assert.deepEqual(denied.card?.form.saved, { name: "Poet", note: "first" });
    assert.equal(denied.card?.form.session, undefined);
    assert.equal(denied.card?.form.before, null);
    assert.deepEqual(denied.card?.form.after, { mode: "full", text: "Answer only in rhymes." });
    assert.equal(denied.card?.form.diff, "");
    assert.match(denied.said, /declined: nothing was saved/);
    assert.equal(app.savedPrompts.find(me().id, "Poet"), undefined);

    const made = await turn(id, "save the poet", true);

    assert.match(made.said, /Saved the system prompt Poet as version 1 \(full, 22 characters\)/);
    assert.equal(app.savedPrompts.get(me().id, "Poet").text, "Answer only in rhymes.");

    const edit = await turn(id, "edit the poet", true);

    assert.equal(edit.card?.subject, "Save the system prompt Poet: version 1 → a new version, full, 42 characters");
    assert.deepEqual(edit.card?.form.saved, { name: "Poet", from: 1, note: "shorter" });
    assert.match(edit.card!.form.diff, /^ full:\n Answer only in rhymes\.\n\+Four lines at most\.$/m);
    assert.equal(app.savedPrompts.get(me().id, "Poet").version, 2);

    const rename = await turn(id, "rename the poet", true);

    assert.deepEqual(rename.card?.form.saved, { name: "Poet", from: 2, rename: "Rhymer" });
    assert.equal(app.savedPrompts.get(me().id, "Rhymer").version, 2, "a rename keeps no version");
    assert.match((await turn(id, "list the prompts")).said, /- Rhymer: full, 42 characters, version 2 \(2 kept\)/);
    assert.match((await turn(id, "show the rhymer")).said, /Version 2, full:\\nAnswer only in rhymes\.\\nFour lines at most\./);

    // A teammate cannot approve it.
    const guest = app.config.addUser("Card watcher", "guest", [String(id)]).user;
    const card = app.approvals.request({ id: "saved-prompt-card", conversationId: id, taskId: 1 as never, tool: "system_prompt_save", subject: "x", reason: "a test", form: edit.card!.form, createdAt: Date.now() }, context);

    await assert.rejects(app.answerApproval("saved-prompt-card", true, guest), { status: 403 });
    await app.answerApproval("saved-prompt-card", false, me());
    assert.equal((await card).allow, false);
});

test("4. both tools wait for tool_search: a new session's first request offers neither", async () => {
    for (const name of ["system_prompt_save", "system_prompt_list"]) {
        assert.ok(DEFERRED_TOOLS.includes(name), name);
    }

    // The app's own default: the rarer tools wait for tool_search.
    app.config.setContextPart("tools", "load");

    const id = await newSession(app);

    try {
        await say(app, id, "which tools");
    } finally {
        app.config.setContextPart("tools", "all");
    }

    const offered = sent("which tools").tools;

    assert.ok(offered.includes("tool_search"), offered.join(", "));
    assert.ok(!offered.includes("system_prompt_save") && !offered.includes("system_prompt_list"));
});

test("4. Pi sets a session from the library on the sessions.systemPrompt card: saved:<name> shows the text and copies it", async () => {
    const id = await newSession(app);
    const saved = app.savedPrompts.create(me().id, { name: "Formal", mode: "base", text: "Be formal." });
    const card = await setting().card!("saved:formal", String(id));

    assert.deepEqual(card.form.after, { mode: "base", text: "Be formal." });
    assert.deepEqual(card.form.saved, { name: "Formal", version: 1 });
    assert.equal(card.form.session, Number(id));
    assert.match(card.subject, /none → base, 10 characters \(saved prompt Formal, version 1\)$/);
    await assert.rejects(Promise.resolve().then(() => setting().card!("saved:nobody", String(id))), { status: 404 });

    await setting().apply(me(), "saved:Formal", String(id));
    assert.deepEqual((await doc(id))?.from, { id: saved.id, name: "Formal", version: 1 });
    assert.equal(await setting().read(String(id)), "base, 10 characters");
    await say(app, id, "formal now");
    assert.ok(sent("formal now").system.startsWith("Be formal.\n\n<safety>"));

    // A text written on the card is the session's own.
    await setting().apply(me(), "full: Plain.", String(id));
    assert.equal((await doc(id))?.from, undefined);
});

test("5. a new session has no prompt of its own; a subagent runs on its session's copy; a fork runs as its source", async () => {
    app.savedPrompts.create(me().id, { name: "Owl", mode: "full", text: "Hoot before every answer." });

    const fresh = await newSession(app);

    assert.equal((await app.commands.systemPrompt(fresh, me())).mode, null, "no default prompt for a new session");
    await say(app, fresh, "fresh session");
    assert.match(sent("fresh session").system, /^You are Pi, a coding agent/);

    const id = await newSession(app);

    await app.commands.useSavedPrompt(id, me(), "Owl");
    await say(app, id, "start a helper");
    await until(() => requests.some((each) => each.text.endsWith("look around")), "the helper's request");
    assert.ok(sent("look around").system.startsWith("Hoot before every answer.\n\n<instructions>\nYou are the subagent \"helper\"."));

    // A fork: its source's prompt, copy and all, whichever is chosen.
    const source = await newSession(app);

    await app.commands.useSavedPrompt(source, me(), "Owl");
    await say(app, source, "before the fork");
    const { id: fork } = await app.commands.fork(source, me(), { entryId: (await app.transcripts.allEntries(source, false)).at(-1)!.id });

    assert.deepEqual(await doc(fork), await doc(source));
    await say(app, fork, "in the fork");
    assert.equal(sent("in the fork").system, "Hoot before every answer.");

    await app.commands.setSystemPrompt(source, me(), null);
    await say(app, source, "source on Pi's own");
    const { id: second } = await app.commands.fork(source, me(), { entryId: (await app.transcripts.allEntries(source, false)).at(-1)!.id });

    assert.deepEqual(await doc(second), await doc(source));
    await say(app, second, "in the second fork");
    assert.match(sent("in the second fork").system, /^You are Pi, a coding agent/);
    assert.equal((await app.commands.systemPrompt(second, me())).copy?.text, "Hoot before every answer.", "the copy kept there too");
});
