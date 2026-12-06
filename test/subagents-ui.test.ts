// The subagents bar in a real browser at phone size where this machine has Chromium: it says what works, Stop stops
// one, and a person's message that looks like a report stays theirs.
import { type App, cleanUp, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { SubagentsDoc } from "../src/server/docs.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;

/** "quick" answers at once; "slow" runs a long `sleep` first. The parent sleeps for `parentSleep` after starting them. */
let parentSleep = 0;

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify((request as { messages: unknown[] }).messages);
    const { role, text } = lastText(request as never);
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    // A subagent that says its step first (PP-600), then works on.
    if (subagent === "stepping") {
        return role === "toolResult" && text.startsWith("Step noted")
            ? fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 30" })], { stopReason: "toolUse" })
            : role === "user"
              ? fauxAssistantMessage([fauxToolCall("subagent_step", { message: "running the tests", eta: 10 })], { stopReason: "toolUse" })
              : fauxAssistantMessage([fauxText("stepping: all good")]);
    }

    if (text === "orchestrate steps") {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "stepping", message: "Run the tests." })], { stopReason: "toolUse" });
    }

    if (subagent?.startsWith("slow") && role !== "toolResult") {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 30" })], {
            stopReason: "toolUse",
        });
    }

    if (subagent !== undefined) {
        return fauxAssistantMessage([fauxText(`${subagent}: all good`)]);
    }

    if (text === "orchestrate") {
        return fauxAssistantMessage(
            ["quick", "slow"].map((name) =>
                fauxToolCall("subagent", {
                    action: "spawn",
                    name,
                    message: `Check ${name}, please.`,
                }),
            ),
            { stopReason: "toolUse" },
        );
    }

    if (role === "toolResult" && text.includes("Started") && parentSleep > 0) {
        return fauxAssistantMessage([fauxToolCall("bash", { command: `sleep ${parentSleep}` })], {
            stopReason: "toolUse",
        });
    }

    return fauxAssistantMessage([fauxText("noted")]);
};

let app: App;
let model: ReturnType<typeof scriptedModel>;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

const see = (script: string, what: string, timeoutMs?: number) =>
    until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);

/** The text of the first element `selector` finds, or null. */
const textOf = (selector: string) =>
    inPage<string | null>(
        `return JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.textContent.replace(/\\s+/g, " ").trim() ?? null)`,
    );

/** Wait until the first `selector` says something that `pattern` matches. */
const says = (selector: string, pattern: RegExp, timeoutMs?: number) =>
    until(
        async () => pattern.test((await textOf(selector)) ?? ""),
        `${selector} to say ${pattern}`,
        timeoutMs,
    );

/** Past what slides in, as a person's next tap is (`back.js` lets go of a tap that lands on something just moved). */
const settled = () => new Promise((resolve) => setTimeout(resolve, 450));

/**
 * A page of its own, signed in, for each test (PP-470): the last test's page is closed first. Its scripts may still be
 * stepping through history (back.js takes a closed layer's entry back off with `history.go`, as after the board's double
 * click), and a history step or reload in the page while Page.navigate loads the next session aborts that load
 * (net::ERR_ABORTED): the last test's session stayed on screen, and the next test waited on it.
 */
async function freshPage(): Promise<void> {
    await browsers.close(1);
    page = await browsers.open(1, { restore: false });
    assert.equal((await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`)).error, undefined, "the sign-in page loaded");
    await see(
        `return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`,
        "signed in",
    );
}

/** A session at phone size whose parent starts "quick" and "slow". */
async function started(sleep: number): Promise<ConversationId> {
    parentSleep = sleep;
    const id = await newSession(app);

    await freshPage();
    await page.setViewport(VIEWPORTS.mobile);
    assert.equal((await page.navigate(`${base}/s/${id}`)).error, undefined, `the page loaded session ${id}`);
    await see(
        `return JSON.stringify(document.querySelector(".composer textarea") !== null)`,
        "the session",
    );
    await app.commands.submit(id, owner(app), { text: "orchestrate", requestId: `go-${id}` });

    return id;
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    // A wide window: with the app's whole prompt (every tool offered), a background compaction's request must not be the
    // one a test reads (as in para.test.ts).
    model = scriptedModel(route, { contextWindow: 1_000_000 });
    app = await openApp(model);
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "subagents-ui-")),
        load: async () => undefined,
        save: () => {},
    });
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

test("the bar says what works; Stop stops one", real, async () => {
    const id = await started(0);

    await says(".agents-count", /^1 working · 1 done$/);
    // The top bar's count unfolds it: a row each.
    await settled();
    await page.click({ selector: '.topbar [title="Subagents working"]' });
    await see(
        `return JSON.stringify(document.querySelectorAll(".agent-row").length === 2)`,
        "a row each",
    );
    // Each row says the model it runs on (PP-492): the session's own, so with no arrow out.
    const models = await inPage<{ text: string; other: boolean }[]>(
        `return JSON.stringify([...document.querySelectorAll(".agent-row .agent-model")].map((tag) => ({ text: tag.textContent.trim(), other: tag.dataset.other !== undefined })))`,
    );

    assert.equal(models.length, 2, "a model on each row");
    assert.ok(models.every((model) => model.text !== "" && !model.other), `the session's own model: ${JSON.stringify(models)}`);
    await settled();
    await page.click({ label: "Stop slow" });
    await says(".agents-count", /^1 stopped · 1 done$/, 15_000);
    // The subagent itself: its run ended (the parent had not been working since it started them).
    const slow = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.slow!;

    assert.equal(app.isBusy(slow.conversationId), false, "the subagent stopped");
});

// PP-515.
test("Retire idle subagents asks first, retires the idle ones, and lists them under Retired, where a row opens one", real, async () => {
    const id = await started(0);

    await says(".agents-count", /^1 working · 1 done$/);
    await settled();
    await page.click({ selector: ".agents-summary" });
    await see(`return JSON.stringify(document.querySelectorAll(".agents-list .agent-row").length === 2)`, "a row each");
    // Once quick's report has reached Pi: one on its way is not idle yet.
    await see(`return JSON.stringify(document.querySelector('[data-part="retire-idle"]') !== null)`, "Retire idle subagents", 20_000);
    await settled();
    await page.click({ selector: '[data-part="retire-idle"]' });
    // It asks first, with how many; the working one is not counted.
    await says('[data-part="retire-confirm"]', /^Retire 1 idle subagent\? Its conversation is kept\./);
    await page.click({ selector: '[data-part="retire-yes"]' });
    await says('[data-part="retired-toggle"]', /^Retired · 1$/);
    await says(".agents-count", /^1 subagent working$/);
    assert.deepEqual(Object.keys((await app.harness.snapshot(SubagentsDoc, id, context))!.agents), ["slow"]);

    const quick = app.retiredSubagents(owner(app), id)[0]!;

    assert.equal(quick.name, "quick");
    await settled();
    await page.click({ selector: '[data-part="retired-toggle"]' });
    await says('[data-part="retired-agent"] .agent-name', /^quick$/);
    assert.equal(await textOf('[data-part="retired-agent"] .agent-when'), "retired now · idle 1m");
    assert.equal(await textOf('[data-part="retired-agent"] .agent-asked'), "Check quick, please.");

    if (process.env.PHONE_SHOTS !== undefined) {
        mkdirSync(process.env.PHONE_SHOTS, { recursive: true });
        await settled();
        writeFileSync(join(process.env.PHONE_SHOTS, "subagents-retired-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    // Its conversation is kept: the row opens it.
    await settled();
    await page.click({ selector: '[data-part="retired-agent"] .agent-open' });
    await see(`return JSON.stringify(location.pathname === "/s/${quick.conversationId}")`, "the retired subagent's conversation");
    // It keeps its name there.
    await says(".topbar .title-main", /^quick$/);
    await app.commands.abort((await app.harness.snapshot(SubagentsDoc, id, context))!.agents.slow!.conversationId, owner(app));
});

test("the bar shows a working subagent's step with the time left, and a same-file warning (PP-600)", real, async () => {
    const id = await newSession(app);

    await freshPage();
    await page.setViewport(VIEWPORTS.mobile);
    assert.equal((await page.navigate(`${base}/s/${id}`)).error, undefined, `the page loaded session ${id}`);
    await see(`return JSON.stringify(document.querySelector(".composer textarea") !== null)`, "the session");
    await app.commands.submit(id, owner(app), { text: "orchestrate steps", requestId: `steps-${id}` });
    await until(async () => (await app.harness.snapshot(SubagentsDoc, id, context))?.agents.stepping?.step !== undefined, "its step");
    // As the same-file check sets it, for a pair at work (test/subagent-same-file.test.ts runs the check itself).
    await app.harness.commit(async (tx) => {
        (await tx.doc(SubagentsDoc, id)).agents.stepping!.overlap = { file: "src/invoice.ts", with: "renamer", at: Date.now() };
    }, context);
    await says('[data-part="subagents-overlap"]', /^stepping and renamer both changed src\/invoice\.ts\. Pi was told\.$/);
    await settled();
    await page.click({ selector: ".agents-summary" });
    await says('[data-part="subagent-step"]', /^running the tests · about (9|10) min left$/);
    await app.commands.abort((await app.harness.snapshot(SubagentsDoc, id, context))!.agents.stepping!.conversationId, owner(app));
});

test("the board shows a sub-tile for each subagent at work, with what it does", real, async () => {
    await started(0);
    await page.setViewport(VIEWPORTS.desktop);
    await settled();
    await page.click({ selector: ".rail-agents" });
    await see(
        `return JSON.stringify((await import("/store.js")).store.state.board === true)`,
        "the board",
    );
    await see(
        `return JSON.stringify([...document.querySelectorAll(".board-live .agent-tile")].some((tile) =>
            tile.textContent.includes("slow") && tile.textContent.includes("sleep 30")))`,
        "the slow subagent's sub-tile",
        20_000,
    );

    const said = await inPage<string[]>(
        `return JSON.stringify([...document.querySelectorAll(".board-live .agent-tile")].map((tile) => tile.textContent.replace(/\\s+/g, " ").trim()))`,
    );

    assert.ok(
        said.some((text) => text.includes("slow") && text.includes("sleep 30")),
        "the working subagent's sub-tile says what it does",
    );
    // And the model it runs on, in place of "working" (PP-492).
    assert.ok(
        await inPage<boolean>(
            `return JSON.stringify([...document.querySelectorAll(".board-live .agent-tile")].find((tile) => tile.textContent.includes("slow")).querySelector(".agent-tile-state [data-part=subagent-model]")?.textContent.trim().length > 0)`,
        ),
        "the sub-tile names its model",
    );

    // A sub-tile picks the subagent where it is; the board stays open.
    await page.evaluate(`
        [...document.querySelectorAll(".board-live .agent-tile")]
            .find((tile) => tile.textContent.includes("slow"))
            .click();
    `);
    await see(
        `return JSON.stringify(document.querySelector(".board-detail-name")?.textContent === "slow" && (await import("/store.js")).store.state.board === true)`,
        "the selected subagent's detail, on the board",
    );
    assert.ok(
        await inPage<boolean>(`return JSON.stringify(document.querySelector(".board-detail .board-model [data-part=subagent-model]")?.textContent.trim().length > 0)`),
        "the detail names its model",
    );

    const slow = await inPage<number>(
        `return JSON.stringify(Number([...document.querySelectorAll(".board-live .agent-tile")].find((tile) => tile.textContent.includes("slow")).dataset.peek))`,
    );

    // A double click opens it: the first click picks it, the second leaves the board for its conversation.
    await settled();
    await page.evaluate(`
        const tile = [...document.querySelectorAll(".board-live .agent-tile")].find((tile) => tile.textContent.includes("slow"));
        tile.click();
        tile.click();
    `);
    await see(
        `return JSON.stringify(location.pathname === "/s/${slow}" && (await import("/store.js")).store.state.board === false)`,
        "a double click to open the subagent",
    );
});

test(
    "a person's message that looks like a report is theirs: a steer in the queue, a message in the conversation",
    real,
    async () => {
        const id = await started(6);
        const lookalike = "[subagent zed answered, no reply needed] this is my own message";

        await says(".queued-mode", /^Report/);
        await app.commands.submit(id, owner(app), {
            text: lookalike,
            requestId: `own-${id}`,
            mode: "steer",
        });
        await see(
            `return JSON.stringify([...document.querySelectorAll(".queued")].some((row) => row.textContent.includes("this is my own message") && row.querySelector(".queued-mode").textContent.trim().startsWith("Steer")))`,
            "the look-alike as a steer",
        );
        // Once Pi has it, it shows as the person's message, not as a report card.
        await see(
            `return JSON.stringify([...document.querySelectorAll(".prompt")].some((prompt) => prompt.textContent.includes("this is my own message")))`,
            "the look-alike as a message",
            20_000,
        );
        assert.equal(
            await inPage<boolean>(
                `return JSON.stringify([...document.querySelectorAll(".report-name")].some((name) => name.textContent === "zed"))`,
            ),
            false,
        );
    },
);

// PP-340, from pi-pocket #185.
test(
    "a working subagent shows its model in the top bar on a phone, where the composer hides it; a tap opens the model sheet",
    real,
    async () => {
        const id = await started(0);

        await until(async () => (await app.harness.snapshot(SubagentsDoc, id, context))?.agents.slow !== undefined, "the slow subagent");

        const slow = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.slow!;

        // The parent's top bar has no model tag: only a subagent's does.
        assert.equal(await textOf(".topbar .title-model"), null);
        await page.navigate(`${base}/s/${slow.conversationId}`);
        await see(`return JSON.stringify(document.querySelector(".composer.busy textarea") !== null)`, "the working subagent", 20_000);
        // The composer's chip is hidden while it works (a phone), so the top bar has to say the model.
        assert.equal(await inPage<string>(`return JSON.stringify(getComputedStyle(document.querySelector(".composer .model-chip")).display)`), "none");
        await see(
            `const tag = document.querySelector(".topbar .title-model"); return JSON.stringify(tag !== null && tag.getBoundingClientRect().width > 0 && tag.textContent.trim() !== "")`,
            "the model tag in the top bar",
        );
        // It fits in the line under the title, whatever the parent's title is.
        assert.equal(
            await inPage<boolean>(
                `const sub = document.querySelector(".topbar .title-sub"); const tag = document.querySelector(".topbar .title-model"); return JSON.stringify(sub.scrollWidth <= sub.clientWidth + 1 && tag.getBoundingClientRect().right <= sub.getBoundingClientRect().right + 1)`,
            ),
            true,
        );

        if (process.env.PHONE_SHOTS !== undefined) {
            mkdirSync(process.env.PHONE_SHOTS, { recursive: true });
            await settled();
            writeFileSync(join(process.env.PHONE_SHOTS, "subagent-model-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
        }

        await settled();
        await page.click({ selector: ".topbar .title-model" });
        await see(`return JSON.stringify((await import("/store.js")).store.state.sheet?.type === "model")`, "the model sheet");
    },
);

// PP-572, from pi-pocket #302 (nohj): the button pushed a new entry for the parent, so history read main → subagent →
// main, and back from the main session opened the subagent again.
test("Back to main session goes up: back from the main session does not open the subagent again", real, async () => {
    const id = await started(0);
    const other = await newSession(app);

    await until(async () => (await app.harness.snapshot(SubagentsDoc, id, context))?.agents.quick !== undefined, "the quick subagent");

    const quick = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.quick!.conversationId;
    const at = (path: string, what: string) => see(`return JSON.stringify(location.pathname === "${path}" && document.querySelector(".composer textarea, [data-part=composer] textarea") !== null)`, what);
    const go = (to: ConversationId) => page.evaluate(`(await import("/store.js")).navigate(${Number(to)}); return "true"`);
    const up = async () => {
        await see(`return JSON.stringify(document.querySelector(".parent-session") !== null)`, "Back to main session");
        await settled();
        await page.click({ selector: ".parent-session" });
        await at(`/s/${id}`, "the main session");
        await settled();
    };
    const back = () => page.evaluate(`history.back(); return "true"`);

    // Phones and wide screens alike: history is the same on both.
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await page.setViewport(viewport);

        // Back alone: from the subagent to the session it was opened from.
        await page.navigate(`${base}/s/${other}`);
        await at(`/s/${other}`, "another session");
        await go(id);
        await at(`/s/${id}`, "the main session");
        await go(quick);
        await at(`/s/${quick}`, "the subagent");
        await back();
        await at(`/s/${id}`, "back from the subagent, to the main session");
        await back();
        await at(`/s/${other}`, "back again, to the session before");

        // Opened from the main session: up is back to its entry.
        await go(id);
        await at(`/s/${id}`, "the main session");
        await go(quick);
        await at(`/s/${quick}`, "the subagent");
        await up();
        await back();
        await at(`/s/${other}`, "back from the main session, past the subagent");

        // Reached another way: the main session takes the subagent's place.
        await go(quick);
        await at(`/s/${quick}`, "the subagent, from another session");
        await up();
        await back();
        await at(`/s/${other}`, "back from the main session, where the subagent was");
    }
});
