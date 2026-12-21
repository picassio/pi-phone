// A run waiting for a provider's limit, in a real browser (PP-135): the live line says whose limit and when it tries
// again, with Retry now and Stop; the session's row has the limited square; the account card offers the other account
// and Move sends the request there; the Providers sheet has the longest wait and the notice switch. On a phone the line
// and the card stay inside the column. With LIMITS_SHOTS set to a folder, screenshots at 390 and 1280 px go there.
import { type App, cleanUp, cleanUpAll, home, owner, pastWelcome, root, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { accountProvider } from "../src/server/accounts.ts";
import { createHandler } from "../src/server/http.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { type FakeReply, fakeAnthropic, fiveHourLimit, localAnthropic, MODEL_ID, signIns } from "./support/fake-anthropic.ts";

const { PocketApp } = await import("../src/server/app.ts");

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.LIMITS_SHOTS;

let behave: (token: string, call: number) => FakeReply = () => ({ text: "answered" });
let provider: Awaited<ReturnType<typeof fakeAnthropic>>;
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
const reset = Date.now() + 2 * 3_600_000 + 15 * 60_000;

/** Claude's usage endpoint: the default account's 5-hour window is full; Work, Home and the team's have room. */
const USED: Record<string, number> = { "tok-default": 100, "tok-work": 18, "tok-home": 42, "tok-team": 7 };
const usageFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const token = String(new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
    const five = USED[token] ?? 0;

    return Response.json({
        five_hour: { utilization: five, resets_at: new Date(reset).toISOString() },
        seven_day: { utilization: 31, resets_at: new Date(Date.now() + 4 * 86_400_000).toISOString() },
    });
}) as typeof fetch;

before(async () => {
    if (real.skip) {
        return;
    }

    provider = await fakeAnthropic((token, call) => behave(token, call));

    const agent = join(root, "agent");

    mkdirSync(agent, { recursive: true });
    writeFileSync(join(agent, "auth.json"), signIns({ anthropic: "tok-default", "anthropic~work": "tok-work", "anthropic~home": "tok-home", "anthropic~team-x": "tok-team" }));
    app = await PocketApp.open({
        dataDir: join(root, "limit-ui-data"),
        defaultCwd: work,
        supervised: false,
        log: () => {},
        home,
        configureModels: (models) => models.registerNativeProvider(localAnthropic(provider.url)),
        accountProviders: { anthropic: () => localAnthropic(provider.url) },
        usageFetch,
        limits: { minWaitMs: 50, resetJitterMs: [0, 0] },
        officecli: { runs: false },
    });
    pastWelcome(app);
    app.accounts.add("anthropic", "Work");
    app.accounts.add("anthropic", "Home");
    // As the API does after adding an account: the tabs' model lists get them.
    app.providers.modelsChanged();
    // A team account's provider, as the team server's sync registers one here.
    app.models.registerNativeProvider(accountProvider(localAnthropic(provider.url), "anthropic~team-x", "Team X"));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "limit-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => provider?.close(),
        () => cleanUp(),
    ),
);

async function until(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> {
    const started = Date.now();

    while (!(await check())) {
        if (Date.now() - started > timeoutMs) {
            throw new Error(`Timed out waiting for ${what}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
/** The card's dropdown and Move: the account picked, what the dropdown shows, and Move's name for a screen reader. */
const picked = () =>
    inPage<{ to: string; shown: string; label: string } | null>(`
        const move = document.querySelector(".limit-card-move");

        return JSON.stringify(move === null ? null : {
            to: move.dataset.to,
            shown: move.querySelector(".choice").innerText.trim().split(/\\s*\\n\\s*/).join("\\n"),
            label: move.querySelector(".button")?.getAttribute("aria-label") ?? "",
        });
    `);

/**
 * A real tap on what `selector` finds once nothing moves around it: no animation runs on it, inside it, or on what holds
 * it. The account card rises in with a transform (`pop`, 0.35 s), and while it runs the card, not the screen, is what
 * the dropdown's fixed list is placed in: the list shows about 170 px lower until the card stops, and a tap measured
 * then lands on the chat under it, which closes the list (PP-373, "Home picked" on CI).
 */
async function tapStill(selector: string): Promise<void> {
    await until(
        async () =>
            await inPage<boolean>(`
                const box = document.querySelector(${JSON.stringify(selector)});

                return JSON.stringify(box !== null && document.getAnimations().every((each) => {
                    const target = each.effect?.target;

                    return each.playState !== "running" || !(target instanceof Element) || !(target.contains(box) || box.contains(target));
                }));
            `),
        `${selector} still`,
    );
    await page.click({ selector });
}

/** The dropdown's list, opened: each account's name and its window's use, in order. */
async function choices(): Promise<string[][]> {
    await tapStill(".limit-card-move .choice");
    await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelector(".choice-menu .pop-menu-row") !== null)`), "the dropdown's list");

    return await inPage<string[][]>(`
        return JSON.stringify([...document.querySelectorAll(".choice-menu .pop-menu-row")].map((row) => [
            row.querySelector(".pop-menu-row-name").innerText.trim(),
            row.querySelector(".pop-menu-row-sub")?.innerText.trim() ?? "",
        ]));
    `);
}

/** The older usage banner over the composer (`usage.js`, UsageWarning) is on screen. */
const banner = () => inPage<boolean>(`return JSON.stringify(document.querySelector(".usage-warning") !== null)`);
const text = (selector: string) => inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.innerText ?? "")`);

async function shot(name: string): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
}

async function session(title: string): Promise<ConversationId> {
    app.config.lastModel ??= { provider: "anthropic", modelId: MODEL_ID, thinkingLevel: "off" };
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    await app.commands.configure(id, owner(app), { model: { provider: "anthropic", modelId: MODEL_ID }, thinkingLevel: "off" });
    await app.commands.submit(id, owner(app), { text: title, requestId: crypto.randomUUID() });
    await until(() => app.limits.waitFor(Number(id)) !== undefined, "the wait");

    return id;
}

/** Nothing is wider than the screen, and these stay inside it. */
const fits = (selectors: string[]) =>
    inPage<boolean>(`
        const scroller = document.querySelector("main.scroller");
        const inside = ${JSON.stringify(selectors)}.every((selector) => {
            const box = document.querySelector(selector)?.getBoundingClientRect();

            return box !== undefined && box.left >= 0 && box.right <= innerWidth + 0.5;
        });

        return JSON.stringify(inside && scroller.scrollWidth <= scroller.clientWidth);
    `);

test("the live line, the limited square, the account card with every account, and Move on the one chosen, at 1280 and 390 px", real, async () => {
    behave = (token) => (token === "tok-default" ? fiveHourLimit(reset) : { text: `Answered with ${token}.` });

    const id = await session("refactor the parser");

    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => /Waiting for Anthropic's 5-hour limit.*next try in.*resets.*Retry now.*Stop/s.test(await text(".live-line")), "the live line");
    await until(async () => (await picked()) !== null, "the account card");
    assert.match(await text(".limit-card"), /Anthropic hit its 5-hour limit\. It resets at .+\(in 2h 1\dm\)\./);
    // The first listed is picked: the person's own emptiest.
    assert.deepEqual(await picked(), { to: "anthropic~work", shown: "Anthropic · Work\n18% of 5-hour used", label: "Move to Anthropic · Work" });
    assert.match(await text(".limit-card-actions"), /^Wait until .+$/);
    assert.ok(await inPage<boolean>(`return JSON.stringify(document.querySelector('.sidebar .session-row[data-id="${id}"] .status-limit') !== null)`), "the row's limited square");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('.sidebar .session-row[data-id="${id}"]').dataset.state)`), "limited");
    assert.equal(await banner(), false, "the usage banner over the composer is hidden while the card is up");
    await shot("limit-wait-1280");

    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => /Retry now/.test(await text(".live-line")) && (await picked()) !== null, "the phone's view");
    assert.equal(await fits([".live-retry", ".live-line .stop", ".limit-card", ".limit-card-move .choice", ".limit-card-move .button", ".limit-card-actions .button"]), true, "inside the column, no sideways scroll");
    // The dropdown and Move are touch-sized, and Wait is as wide as the card: measured at rest, past the card's pop
    // (scale 0.98, 350 ms), as PP-682's row.
    await page.still(".limit-card");
    const heights = await inPage<number[]>(`return JSON.stringify([".limit-card-move .choice", ".limit-card-move .button"].map((selector) => Math.round(document.querySelector(selector).getBoundingClientRect().height)))`);

    assert.ok(heights.every((height) => height >= 44), JSON.stringify(heights));
    const answers = await inPage<{ widths: number[]; row: number; flex: string }>(`
        const row = document.querySelector(".limit-card-actions");
        const buttons = [...row.querySelectorAll(".button")];

        return JSON.stringify({ widths: buttons.map((each) => Math.round(each.getBoundingClientRect().width)), row: Math.round(row.getBoundingClientRect().width), flex: getComputedStyle(buttons[0]).flex });
    `);

    assert.ok(answers.widths.every((width) => width === answers.row), JSON.stringify(answers));
    assert.equal(await banner(), false);
    await shot("limit-wait-390");

    // The dropdown lists every account: the person's own first, then the team's, marked, each the emptiest first.
    assert.deepEqual(await choices(), [
        ["Anthropic · Work", "18% of 5-hour used"],
        ["Anthropic · Home", "42% of 5-hour used"],
        ["Anthropic · Team X (team)", "7% of 5-hour used"],
    ]);
    await shot("limit-wait-390-open");

    // The person picks the second, not the emptiest, and moves: the request goes through Home, and the session answers.
    await tapStill(".choice-menu .pop-menu-row:nth-child(2)");
    await until(async () => (await picked())?.to === "anthropic~home", "Home picked").catch(async (error: Error) => {
        throw new Error(`${error.message}; the card: ${JSON.stringify(await picked())}; the list open: ${await page.evaluate(`return JSON.stringify(document.querySelector(".choice-menu") !== null)`)}`);
    });
    assert.equal((await picked())?.label, "Move to Anthropic · Home");
    await tapStill(".limit-card-move .button");
    await until(async () => (await app.agentState(id))?.model?.provider === "anthropic~home" && !app.isBusy(id), "the move and the answer");
    await until(async () => (await text(".limit-card")) === "", "the card to go");
});

test("Retry now sends the request; the phone's list shows the square; Providers has the wait and the notice switch", real, async () => {
    behave = () => fiveHourLimit(reset);

    const id = await session("check the logs");

    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/`);
    await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelector('.home-list .session-row[data-id="${id}"] .status-limit') !== null)`), "the phone list's square");
    await shot("limit-list-390");

    await page.setViewport(VIEWPORTS.desktop);
    await inPage(`const { openSheet } = await import("/store.js"); openSheet({ type: "providers" }); return "1"`);
    await until(async () => /Wait for a limit.*Off.*1 h.*6 h.*12 h.*24 h.*Tell me when a run waits 10 minutes or more/s.test(await text(".limit-wait")), "the setting");
    assert.equal(await inPage<string>(`return JSON.stringify([...document.querySelectorAll(".limit-wait .segmented button")].find((each) => each.classList.contains("on"))?.innerText.trim())`), "6 h");
    await shot("limit-providers-1280");
    await page.setViewport(VIEWPORTS.mobile);
    await shot("limit-providers-390");

    // The notice switch, as the owner turns it off and on. On a loaded machine the sheet may still slide in when the first
    // tap lands: tap again until it takes.
    // The sheet may also draw again as its models load (CI #392: the switch was gone for the moment of a tap): wait for it.
    const flip = async (on: boolean) => {
        const misses: string[] = [];

        for (let tries = 0; tries < 5 && app.config.limitNotice !== on; tries++) {
            await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelector(".limit-wait .switch") !== null)`), "the switch", 5000).catch(() => undefined);
            // A tap by coordinates landed on the Subagents row as the sheet's lists loaded and moved it down (CI #395:
            // the page was on the subagent-settings sheet): click the switch itself.
            await page
                .evaluate(`const s = document.querySelector(".limit-wait .switch"); if (!s) throw new Error("no switch"); s.click(); return "1";`)
                .catch((error: Error) => misses.push(error.message));
            await until(() => app.config.limitNotice === on, `the notice ${on ? "on" : "off"}`, 3000).catch(() => undefined);
        }

        const seen = await page.evaluate(`const { store } = await import("/store.js"); return JSON.stringify({ sheet: store.state.sheet?.type ?? null, hours: store.state.server?.limitWaitHours ?? "absent", serverKeys: Object.keys(store.state.server ?? {}).length, sheetText: (document.querySelector(".sheet")?.innerText ?? "(no sheet)").slice(0, 300), width: innerWidth });`);

        assert.equal(app.config.limitNotice, on, `taps that missed: ${misses.join("; ") || "none"}; the page: ${seen}`);
    };

    await flip(false);
    await flip(true);

    await page.press("Escape");
    await page.navigate(`${base}/s/${id}`);
    await until(async () => /Retry now/.test(await text(".live-line")) && (await text(".limit-card")) !== "", "the live line and the card");
    assert.equal(await banner(), false, "no banner while the card is up");

    // Wait puts the card away: the banner of the full window shows again.
    await tapStill(".limit-card-actions .button");
    await until(async () => (await text(".limit-card")) === "" && (await banner()), "the card gone, the banner back");
    assert.match(await text(".usage-warning"), /Default: 5-hour limit at 100%/);
    behave = () => ({ text: "answered" });
    await page.click({ selector: ".live-retry" });
    await until(() => !app.isBusy(id), "the answer after Retry now");
});

test("with two or more other accounts, the usage warning offers them in a dropdown, emptiest first, and Switch moves the session", real, async () => {
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    await app.commands.configure(id, owner(app), { model: { provider: "anthropic", modelId: MODEL_ID }, thinkingLevel: "off" });
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(banner, "the usage warning");
    const offered = () =>
        inPage<{ links: string[]; choice: string | null; to: string | null }>(`
            const bar = document.querySelector(".usage-warning");

            return JSON.stringify({
                links: [...bar.querySelectorAll(":scope > .link")].map((each) => each.innerText.trim()),
                choice: bar.querySelector(".usage-warning-switch .choice")?.innerText.trim().split(/\\s*\\n\\s*/).join(" | ") ?? null,
                to: bar.querySelector(".usage-warning-switch .button")?.getAttribute("aria-label") ?? null,
            });
        `);

    await until(async () => (await offered()).choice !== null, "the dropdown");
    const shown = await offered();

    // No row of Switch links: the dropdown and Close. Emptiest first: Work, whose fullest window is the week's 31%.
    assert.deepEqual(shown.links, ["Close"], JSON.stringify(shown));
    assert.match(shown.choice ?? "", /\| 31% used$/, JSON.stringify(shown));
    await shot("usage-warning-choice-390");
    const to = /^Switch to (.+)$/.exec(shown.to ?? "")?.[1];

    assert.ok(to !== undefined, JSON.stringify(shown));
    await page.evaluate(`document.querySelector(".usage-warning-switch .button").click()`);
    await until(async () => (await app.agentState(id))?.model?.provider !== "anthropic", "the session moved");
    assert.ok(shown.choice?.startsWith(to!), `${to} is the one shown`);
});

test("with none of the person's own accounts left, the card lists the team's, marked team, and Move goes there", real, async () => {
    await app.accounts.remove("anthropic~work");
    await app.accounts.remove("anthropic~home");
    behave = (token) => (token === "tok-team" ? { text: "Answered on the team's account." } : fiveHourLimit(reset));

    const id = await session("tidy the docs");

    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => (await picked()) !== null, "the team account's card");
    assert.deepEqual(await picked(), { to: "anthropic~team-x", shown: "Anthropic · Team X (team)\n7% of 5-hour used", label: "Move to Anthropic · Team X (team)" });
    assert.deepEqual(await choices(), [["Anthropic · Team X (team)", "7% of 5-hour used"]]);
    await page.press("Escape");
    await shot("limit-team-1280");
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => (await text(".limit-card")) !== "", "the phone's card");
    await shot("limit-team-390");
    await tapStill(".limit-card-move .button");
    await until(async () => (await app.agentState(id))?.model?.provider === "anthropic~team-x" && !app.isBusy(id), "the move and the answer");
});

test("the top bar's usage meter opens as a pop-up: a tap outside or Escape closes it, and another session starts with it closed", real, async () => {
    const make = async () => {
        const { id } = await app.commands.createSession(owner(app), { cwd: work });

        await app.commands.configure(id, owner(app), { model: { provider: "anthropic", modelId: MODEL_ID }, thinkingLevel: "off" });

        return id;
    };
    const first = await make();
    const second = await make();
    const panel = () => inPage<boolean>(`return JSON.stringify(document.querySelector(".usage-meter-panel") !== null)`);
    const openIt = async () => {
        await page.evaluate(`document.querySelector(".usage-meter").click()`);
        await until(panel, "the panel open");
    };

    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/s/${first}`);
    await until(async () => inPage<boolean>(`return JSON.stringify(document.querySelector(".usage-meter") !== null)`), "the meter");
    await openIt();
    // A tap anywhere outside it.
    await page.evaluate(`document.querySelector("main").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);
    await until(async () => !(await panel()), "closed by a tap outside");
    await openIt();
    await page.press("Escape");
    await until(async () => !(await panel()), "closed by Escape");
    // Open, then another session: it starts closed (it was kept open on the device, and so open in every session).
    await openIt();
    await page.navigate(`${base}/s/${second}`);
    await until(async () => inPage<boolean>(`return JSON.stringify(document.querySelector(".usage-meter") !== null)`), "its meter");
    assert.equal(await panel(), false, "another session starts with it closed");

    // The warning over the composer (the default account's 5-hour window is full here): on a phone its words keep the
    // bar's width, and Switch and Close go under them, not beside them in a narrow column of words.
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${second}`);
    await until(banner, "the usage warning");
    const widths = await inPage<{ bar: number; words: number }>(`
        const bar = document.querySelector(".usage-warning");

        return JSON.stringify({ bar: bar.clientWidth, words: bar.querySelector(".grow").getBoundingClientRect().width });
    `);

    assert.ok(widths.words >= widths.bar * 0.75, JSON.stringify(widths));
    await shot("usage-warning-390");
});

// PP-583: a session's own server error (its conversation could not go on, `limit-gate.ts` `#retryRequest`) waits in its
// own retry. Its live line and its peek tile say so, with when it tries again, as a limit's wait does; no account card.
test("a session retrying after its own server error says so on its live line and its peek tile, at 1280 and 390 px", real, async () => {
    let down = true;

    behave = () => (down ? { status: 500, type: "api_error", message: "Conversation not found" } : { text: "Answered after the retry." });
    app.config.lastModel ??= { provider: "anthropic", modelId: MODEL_ID, thinkingLevel: "off" };
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    // The default account's 5-hour gate, closed by the tests before, would hold the request first: gone, as on a sign-in.
    app.limits.reset("anthropic");
    await app.commands.configure(id, owner(app), { model: { provider: "anthropic", modelId: MODEL_ID }, thinkingLevel: "off" });
    await app.commands.submit(id, owner(app), { text: "continue the migration", requestId: crypto.randomUUID() });
    await until(() => app.limits.retrying(Number(id)) !== undefined, "its own retry").catch((error: Error) => {
        throw new Error(`${error.message}; the gates: ${JSON.stringify(app.limits.gates().map((gate) => gate.key))}`);
    });
    assert.equal(app.limits.waitFor(Number(id)), undefined, "no limit's wait");
    const { id: other } = await app.commands.createSession(owner(app), { cwd: work });
    const line = /Retrying after Anthropic's server error.*next try in \S+.*Retry now.*Stop/s;
    const tile = (where: string) => text(`${where} [data-peek="${id}"] .peek-line[data-kind="retry"] .peek-text`);

    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => line.test(await text(".live-line")), "the live line");
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector(".live-line").classList.contains("limited"))`), true);
    assert.equal(await text(".limit-card"), "", "no account card");
    await shot("retry-own-1280");
    await page.evaluate(`(await import("/theme.js")).setPrefs({ peeks: true }); return "null";`);
    await page.navigate(`${base}/s/${other}`);
    await until(async () => /^Retrying after Anthropic's server error · next try .+/.test((await tile(".peeks")).trim()), "the peek tile");
    await shot("retry-own-peek-1280");

    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => line.test(await text(".live-line")), "the phone's live line");
    assert.equal(await fits([".live-line", ".live-retry", ".live-line .stop"]), true, "inside the column, no sideways scroll");
    await shot("retry-own-390");
    await page.navigate(`${base}/s/${other}`);
    await until(async () => /^Retrying after Anthropic's server error · next try .+/.test((await tile(".peek-strip")).trim()), "the phone's peek tile");
    assert.equal(await fits([]), true, "no sideways scroll");
    await shot("retry-own-peek-390");
    await page.evaluate(`(await import("/theme.js")).setPrefs({ peeks: false }); return "null";`);

    // The server answers again; Retry now sends the request at once, and the session answers.
    down = false;
    await page.navigate(`${base}/s/${id}`);
    await until(async () => line.test(await text(".live-line")), "the live line again");
    await page.click({ selector: ".live-retry" });
    await until(() => !app.isBusy(id), "the answer after Retry now", 10_000);
    assert.equal(app.limits.retrying(Number(id)), undefined);
});
