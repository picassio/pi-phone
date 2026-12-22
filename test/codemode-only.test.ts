// Codemode's Only mode (PP-379, from pi-pocket 0.28.0): the other tools leave the request, the codemode section lists
// them for scripts, and scripts still call them; On mode keeps every tool and a one-line section.
import { cleanUp, context, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { PlanDoc } from "../src/server/docs.ts";
import { BASH_RESULT, DECLARED, ON_GUIDE, ONLY_GUIDE } from "../src/server/extensions/codemode.ts";

type System = { role: string; sections?: Record<string, string>; toolsAdded?: { name: string }[] };

let app: Awaited<ReturnType<typeof openApp>>;
/** The newest request: its declared tools, its sections by name, and the last tool result. */
let declared: string[] = [];
let sections: Record<string, string> = {};
let result = "";
/** The declared tools of the subagent's first request. */
let child: string[] | undefined;

const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage([fauxToolCall(name, args as never)], { stopReason: "toolUse" });

const model = scriptedModel(
    (request) => {
        const { role, text } = lastText(request as never);
        const system = (request.messages as System[]).filter((message) => message.role === "system");

        declared = system.flatMap((message) => (message.toolsAdded ?? []).map((tool) => tool.name));
        sections = Object.assign({}, ...system.map((message) => message.sections));
        result = role === "toolResult" ? text : result;
        child ??= text.includes("Brief") ? declared : undefined;

        if (role === "user" && text.includes("run a script")) {
            return call("codemode", { code: 'return await tools.late_tool({ text: "hi" })' });
        }

        if (role === "user" && text.includes("run bash in a script")) {
            return call("codemode", { code: 'const r = await tools.bash({ command: "echo hi; exit 3" }); return typeof r + " " + Object.keys(r).sort().join(",") + " " + r.exitCode + " " + r.output.trim();' });
        }

        // A direct call of a tool Only mode keeps for scripts, and of a rarer one not loaded (PP-684).
        if (role === "user" && text.includes("call bash directly")) {
            return call("bash", { command: "echo hi" });
        }

        if (role === "user" && text.includes("archive directly")) {
            return call("session_archive", { session: 1, archived: true });
        }

        if (role === "user" && text.includes("spawn a helper")) {
            return call("subagent", { action: "spawn", name: "kid", message: "Brief", tools: ["read"] });
        }

        return fauxAssistantMessage([fauxText("done")]);
    },
    { contextWindow: 1_000_000 },
);

const mode = (value: string) => app.setCodemodeMode(owner(app), value);

before(async () => {
    mkdirSync(join(root, "data", "extensions"), { recursive: true });
    // The app's default: the rarer tools wait for tool_search.
    app = await openApp(model, undefined, undefined, {}, { tools: "load" });
    // A drop-in the owner turns on later, too long for the listing's budget: it follows the mode too.
    writeFileSync(
        join(root, "data", "extensions", "late.ts"),
        `/** Late: for tests. */
export default () => ({ name: "late", tools: [{
    name: "late_tool",
    description: "Late echo. " + "Long. ".repeat(2000),
    parameters: { type: "object", properties: { text: { type: "string" } } },
    annotations: { readOnlyHint: true },
    execute: async (args) => ({ output: [{ type: "text", text: "late:" + args.text }] }),
}] });
`,
    );
});

after(async () => {
    await app?.close();
    cleanUp();
});

test("On mode declares every tool, and the codemode section is one line", async () => {
    await mode("on");
    await say(app, await newSession(app), "hello");

    assert.ok(["codemode", "read", "bash", "tool_search"].every((name) => declared.includes(name)), declared.join(", "));
    assert.equal(sections.codemode, `<codemode>\n${ON_GUIDE}\n</codemode>`);
    assert.match(sections.tool_search ?? "", /load it with tool_search/);
});

test("Only mode declares codemode and the tools with cards, and lists the others for scripts", async () => {
    await mode("only");
    await app.setExtensionEnabled(owner(app), "late.ts", true);
    await say(app, await newSession(app), "hello");

    assert.deepEqual(declared.sort(), [...DECLARED].sort());
    assert.match(sections.codemode!, /^<codemode>\nYour other tools are not declared/);
    assert.match(sections.codemode!, /\n## bash\n.*\nParameters \(JSON Schema\): \{/);
    // Past the budget, a drop-in turned on later is listed by name.
    assert.match(sections.codemode!, /\nAlso callable, not listed \(describeTool for their parameters\): [^\n]*\blate_tool\b/);
    // A rarer tool is found with searchTools(), not listed; tool_search's note is gone with it.
    assert.doesNotMatch(sections.codemode!, /## session_archive\n/);
    assert.equal(sections.tool_search, undefined);
});

test("in Only mode a script calls a hidden tool, read-only ones in plan mode too", async () => {
    await mode("only");
    const id = await newSession(app);

    await app.harness.commit(async (tx) => void ((await tx.doc(PlanDoc, id)).on = true), context);
    await say(app, id, "run a script");
    assert.match(result, /late:hi/);
});

test("a script's tools.bash gives what both modes' sections say: { output, exitCode, truncated }, a failed command not thrown (PP-442)", async () => {
    for (const each of ["on", "only"]) {
        await mode(each);
        await say(app, await newSession(app), "run bash in a script");
        assert.match(result, /object exitCode,output,truncated 3 hi/, each);
    }

    assert.ok(BASH_RESULT.includes("{ output, exitCode, truncated }"));
    assert.ok(ON_GUIDE.includes(BASH_RESULT) && ONLY_GUIDE.includes(BASH_RESULT));
});

// Pi 1.11's directCallError (PP-684): a direct call of a tool only scripts reach says how to reach it, not only that it
// is not available; in Only mode tool_search is for scripts too, so a rarer tool's answer is a script as well.
const SCRIPT_ONLY = (name: string) => `Tool ${name} is not available as a direct tool call: call it from a codemode script, as \`await tools.${name}(args)\``;

test("in Only mode, a direct call of a tool kept for scripts says to call it from a codemode script", async () => {
    await mode("only");
    await say(app, await newSession(app), "call bash directly");
    assert.ok(result.includes(SCRIPT_ONLY("bash")), result);
});

test("in Only mode, a direct call of a rarer tool not loaded says to call it from a script, not to load it with tool_search", async () => {
    await mode("only");
    await say(app, await newSession(app), "archive directly");
    assert.ok(result.includes(SCRIPT_ONLY("session_archive")), result);
    assert.doesNotMatch(result, /tool_search/);
});

test("in On mode, a direct call of a rarer tool not loaded still says to load it with tool_search", async () => {
    await mode("on");
    await say(app, await newSession(app), "archive directly");
    assert.match(result, /Tool session_archive is not available\. session_archive is one of the rarer tools, offered once loaded: call tool_search with its name \("session_archive"\) first, then call it again\./);
    assert.doesNotMatch(result, /as a direct tool call/);
});

test("in Only mode, a subagent given a tool that only scripts call also gets codemode", async () => {
    await mode("only");
    await say(app, await newSession(app), "spawn a helper");
    await until(() => child !== undefined, "the subagent's first request");

    assert.deepEqual(child, ["codemode"]);
});
