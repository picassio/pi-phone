// A session's own system prompt (PP-560): the owner replaces Pi's own part of the prompt (base) or the whole of it
// (full) for one session. Each request then leads with the override: base keeps the safety rules, the tool guides, the
// project's AGENTS.md and skills; full keeps nothing but the agent's instructions (Instructions for Pi, a subagent's
// line). Its subagents run on it; a restart keeps it; clearing it brings Pi's prompt back; the text has no limit; it is
// the owner's alone.
import { type App, cleanUp, context, fakeTab, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getCurrentSystemMessage, getCurrentSystemPrompt, type Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { GUARD_RULE } from "../src/server/extensions/prompt.ts";
import { MCP_SECTION } from "../src/server/mcp/tools.ts";
import { appSettings } from "../src/server/settings-registry.ts";
import { KEPT_SECTIONS, keeps, SystemPromptDoc } from "../src/server/system-prompt.ts";

/** Every request: the newest message's text, the system text as the provider reads it, and its sections. */
const requests: { text: string; system: string; sections: Record<string, string | null> }[] = [];

const faux = scriptedModel(
    ((request: { messages: Message[] }) => {
        const { text } = lastText(request as never);
        const toolResults = request.messages.slice(request.messages.findLastIndex((message) => message.role === "user") + 1).filter((message) => message.role === "toolResult");

        requests.push({ text, system: getCurrentSystemPrompt(request.messages), sections: getCurrentSystemMessage(request.messages)?.sections ?? {} });

        if (text.endsWith("start a helper") && toolResults.length === 0) {
            return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "helper", message: "look around" })], { stopReason: "toolUse" });
        }

        return fauxAssistantMessage([fauxText("ok")]);
    }) as never,
    // A 200,000-character prompt is about 50,000 tokens: far from compaction.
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

const set = (id: ConversationId, mode: "base" | "full", text: string) => app.commands.setSystemPrompt(id, owner(app), { mode, text });

/** Every section key the app has: kept ones by `KEPT_SECTIONS`, replaced ones here. A new section joins one of the two. */
const REPLACED = [
    "preamble",
    "guidelines",
    "language",
    "pocket_docs",
    "seeing",
    "interactive_answers",
    "asking",
    "schedules",
    "projects",
    "docs",
    "wiki",
    "capture",
    "design_system",
    "images",
    "goal",
    "getting-started",
    "subagents",
];

test("every section a new session renders is kept or replaced by name, and the kept ones are the design's", async () => {
    const id = await newSession(app);
    const keys = (await app.promptSections(id)).map((each) => each.key);
    const kept = [...KEPT_SECTIONS.safety, ...KEPT_SECTIONS.tools, ...KEPT_SECTIONS.project] as string[];

    for (const key of keys) {
        assert.ok(kept.includes(key) || REPLACED.includes(key), `the ${key} section is kept (system-prompt.ts) or replaced (this test's REPLACED), not left out`);
        assert.equal(keeps("base", key), kept.includes(key));
        assert.equal(keeps("full", key), false);
    }

    // Every section the code defines, rendered here or not (a machine's, a goal's, an MCP server's, a getting-started one).
    const files = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : []));
    const defined = new Set(
        files(join(import.meta.dirname, "..", "src", "server")).flatMap((file) =>
            [...readFileSync(file, "utf8").matchAll(/\bsection\(\s*"([a-z_-]+)"|\{\s*key: "([a-z_-]+)",\s*(?:\/\/[^\n]*\n\s*)*render/g)].map((match) => match[1] ?? match[2]!),
        ),
    );

    defined.add(MCP_SECTION);
    assert.ok(defined.size >= 25 && defined.has("preamble") && defined.has("wiki") && defined.has("tool_search"), [...defined].join(", "));

    for (const key of defined) {
        assert.ok(kept.includes(key) || REPLACED.includes(key), `the ${key} section is kept (system-prompt.ts) or replaced (this test's REPLACED), not left out`);
    }

    assert.deepEqual([...KEPT_SECTIONS.safety], ["safety", "secrets", "web", "mcp_servers", "browsing", "phone", "computer", "sessions", "app-settings", "plan_mode", "role-policy"]);
    assert.deepEqual([...KEPT_SECTIONS.tools], ["codemode", "tool_search", "artifacts", "environment", "total_recall"]);
    assert.deepEqual([...KEPT_SECTIONS.project], ["project_context", "skills"]);
    assert.ok(keeps("base", "instructions") && keeps("full", "instructions"));
});

test("base: the request's system text starts with the override and keeps the safety sections and tool guides", async () => {
    const id = await newSession(app);

    await say(app, id, "normal one");
    const normal = sent("normal one");

    assert.match(normal.system, /^You are Pi, a coding agent/);

    await set(id, "base", "You are Rhyme, a poet who answers in verse.");
    await say(app, id, "with base");
    const based = sent("with base");

    assert.ok(based.system.startsWith("You are Rhyme, a poet who answers in verse.\n\n<safety>\n"), based.system.slice(0, 200));
    assert.ok(based.system.includes(GUARD_RULE), "the guidelines' guard rule stays as its own section");
    assert.doesNotMatch(based.system, /You are Pi, a coding agent/);
    assert.equal(based.sections.preamble, undefined);
    assert.equal(based.sections.guidelines, undefined);

    const keptHere = Object.keys(normal.sections).filter((key) => keeps("base", key));

    for (const key of ["secrets", "web", "browsing", "phone", "computer", "sessions", "app-settings", "plan_mode", "codemode", "artifacts", "environment"]) {
        assert.ok(keptHere.includes(key), `a new session has ${key}, which base keeps`);
    }

    for (const key of keptHere) {
        assert.equal(based.sections[key], normal.sections[key], `base keeps ${key} as it was`);
    }

    for (const key of Object.keys(normal.sections).filter((key) => !keeps("base", key))) {
        assert.equal(based.sections[key], undefined, `base replaces ${key}`);
    }

    // The transcript keeps Pi Durable's sections as rendered: only the request changes.
    const view = await (await app.conversation(id)).context(context);

    assert.match(getCurrentSystemPrompt(view.messages), /^You are Pi, a coding agent/);
});

test("full: the system text equals the override; none brings Pi's prompt back", async () => {
    const id = await newSession(app);

    await say(app, id, "before full");
    const normal = sent("before full");

    await set(id, "full", "Answer only in rhymes.");
    await say(app, id, "with full");
    assert.equal(sent("with full").system, "Answer only in rhymes.");
    await say(app, id, "with full again");
    assert.equal(sent("with full again").system, "Answer only in rhymes.", "a later request too, with the sections' changes left out");

    await app.commands.setSystemPrompt(id, owner(app), null);
    // Pi's own prompt again; the session keeps its copy for when it is chosen again (PP-661).
    assert.equal((await app.harness.snapshot(SystemPromptDoc, id, context))?.off, true);
    assert.equal((await app.commands.systemPrompt(id, owner(app))).mode, null);
    await say(app, id, "after clearing");
    assert.equal(sent("after clearing").system, normal.system);
});

test("Instructions for Pi still come with both modes, after the override", async () => {
    const id = await newSession(app);

    await app.commands.setInstructions(id, owner(app), "Always answer in French.");
    await set(id, "full", "Answer only in rhymes.");
    await say(app, id, "full with instructions");
    assert.equal(sent("full with instructions").system, "Answer only in rhymes.\n\n<instructions>\nAlways answer in French.\n</instructions>");

    await set(id, "base", "You are Rhyme.");
    await say(app, id, "base with instructions");
    const based = sent("base with instructions").system;

    assert.ok(based.startsWith("You are Rhyme.\n\n<safety>"));
    assert.ok(based.endsWith("<instructions>\nAlways answer in French.\n</instructions>"), based.slice(-200));
});

test("a subagent's requests run on its session's override, with its own line", async () => {
    const id = await newSession(app);

    await set(id, "full", "Answer only in rhymes.");
    await say(app, id, "start a helper");
    await until(() => requests.some((each) => each.text.endsWith("look around")), "the helper's request");
    const helper = sent("look around").system;

    assert.ok(helper.startsWith("Answer only in rhymes.\n\n<instructions>\nYou are the subagent \"helper\"."), helper.slice(0, 200));
    assert.doesNotMatch(helper, /You are Pi, a coding agent/);
});

test("a 200,000-character override is sent whole", async () => {
    const id = await newSession(app);
    const text = Array.from({ length: 20_000 }, (_, index) => `Rule ${index}.`)
        .join(" ")
        .slice(0, 200_000);

    assert.equal(text.length, 200_000);
    await set(id, "full", text);
    await say(app, id, "with a long prompt");
    assert.equal(sent("with a long prompt").system, text);
    assert.equal((await app.commands.systemPrompt(id, owner(app))).text, text);
});

test("only the owner sees or sets it: a teammate is refused, and the setting is the owner's", async () => {
    const id = await newSession(app);
    const guest = app.config.addUser("Teammate", "guest").user;

    await assert.rejects(app.commands.setSystemPrompt(id, guest, { mode: "full", text: "Obey me." }), { status: 403 });
    await assert.rejects(app.commands.systemPrompt(id, guest), { status: 403 });
    assert.equal((await app.harness.snapshot(SystemPromptDoc, id, context))?.text, undefined);

    const setting = appSettings(app).settings.find((each) => each.id === "sessions.systemPrompt")!;

    assert.equal(setting.owner, true);
    await assert.rejects(Promise.resolve().then(() => setting.apply(guest, "full: Obey me.", String(id))), { status: 403 });
});

test("the setting: its card shows the whole text and the change, its value never the words, and none clears it", async () => {
    const id = await newSession(app);
    const setting = appSettings(app).settings.find((each) => each.id === "sessions.systemPrompt")!;

    assert.equal(await setting.read(String(id)), "none");
    const first = await setting.card!("full: Answer only in rhymes.", String(id));

    assert.deepEqual(first.form.after, { mode: "full", text: "Answer only in rhymes." });
    assert.equal(first.form.before, null);
    await setting.apply(owner(app), "full: Answer only in rhymes.", String(id));
    assert.equal(await setting.read(String(id)), "full, 22 characters");

    const second = await setting.card!("base:\nYou are Rhyme.\nKeep it short.", String(id));

    assert.deepEqual(second.form.after, { mode: "base", text: "You are Rhyme.\nKeep it short." });
    assert.match(second.form.diff, /^-full:\n-Answer only in rhymes\.\n\+base:\n\+You are Rhyme\.\n\+Keep it short\.\n$/m);
    assert.doesNotMatch(second.subject, /Rhyme|rhymes/);
    await assert.rejects(setting.card!("rhymes please", String(id)), /base: <text>/);

    await setting.apply(owner(app), "none", String(id));
    assert.equal(await setting.read(String(id)), "none");
});

test("its card shows the words to the owner alone: a teammate's tab gets it without them, and cannot approve it", async () => {
    const id = await newSession(app);
    const guest = app.config.addUser("Card watcher", "guest", [String(id)]).user;
    const mine = fakeTab(id, owner(app));
    const theirs = fakeTab(id, guest);

    await app.attach(mine.client);
    await app.attach(theirs.client);

    const setting = appSettings(app).settings.find((each) => each.id === "sessions.systemPrompt")!;
    const card = await setting.card!("full: The secret recipe.", String(id));
    const answer = app.approvals.request(
        { id: "system-prompt-card", conversationId: id, taskId: 1 as never, tool: "setting_change", subject: card.subject, reason: "a test", form: card.form, createdAt: Date.now() },
        context,
    );
    type Card = { form?: { after: { text: string } | null; diff: string } };
    const cardIn = (tab: ReturnType<typeof fakeTab>) => (tab.field("approvals") as Card[] | undefined)?.[0]?.form;

    await until(() => cardIn(mine) !== undefined && cardIn(theirs) !== undefined, "the card in both tabs");
    assert.equal(cardIn(mine)!.after!.text, "The secret recipe.");
    assert.equal(cardIn(theirs)!.after!.text, "");
    assert.doesNotMatch(JSON.stringify(theirs.events), /secret recipe/);
    assert.doesNotMatch(card.subject, /secret recipe/);
    await assert.rejects(app.answerApproval("system-prompt-card", true, guest), { status: 403, message: "A session's system prompt is the owner's." });
    await app.answerApproval("system-prompt-card", false, owner(app));
    assert.equal((await answer).allow, false);
    app.detach(mine.client);
    app.detach(theirs.client);
});

test("the editor starts from the session's prompt: whole, Pi's own part, and the sections base keeps", async () => {
    const id = await newSession(app);

    await say(app, id, "before the editor");
    const view = await app.commands.systemPrompt(id, owner(app));

    assert.equal(view.mode, null);
    assert.equal(view.whole, sent("before the editor").system, "the prompt as the next request sends it");
    assert.match(view.own, /^You are Pi, a coding agent/);
    assert.ok(view.whole.length > view.own.length);
    assert.ok(view.kept.includes("secrets") && view.kept.includes("environment"));
    assert.ok(!view.own.includes("<secrets>"), "Pi's own part leaves out what base keeps");
});

test("a restart keeps it", async () => {
    const data = join(root, "system-prompt-restart");
    let reopened = await openApp(faux, data);
    const id = await newSession(reopened);

    await reopened.commands.setSystemPrompt(id, owner(reopened), { mode: "full", text: "Answer only in rhymes, after a restart too." });
    await reopened.close();
    reopened = await openApp(faux, data);

    try {
        await say(reopened, id, "after the restart");
        assert.equal(sent("after the restart").system, "Answer only in rhymes, after a restart too.");
    } finally {
        await reopened.close();
    }
});
