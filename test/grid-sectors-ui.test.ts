// A grid's sectors, cells, guardrails, Freeze and Kill in a real browser (PP-723, after Kurowire's): two sectors frame
// their sessions' cards with their names and branches, a cell is one card with a row for each of its sessions, and a pan
// over them works out no box, face or card (as PP-715's counters); "N running" opens Freeze and the kill switch, which
// names what it stops; Freeze shows on the chip and Undo takes it back; Tell everyone reaches each of a cell's sessions;
// the guardrails' sheet says what is enforced and what is only said; nothing spills at 390, 1280 and 1920 pixels.
import { type App, cleanUp, cleanUpAll, GRID_FILLED, GRID_STATE, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
/** Where to save the pictures at each width, when asked (`GRID_SHOTS=<folder>`), for the ticket's report. */
const shots = process.env.GRID_SHOTS;

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text === "build for a while") {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 60" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(`On it: ${text.slice(0, 60)}`)]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
const ids: ConversationId[] = [];
let cell = "";

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const click = async (selector: string) => {
    const found = await page.evaluate(`const each = document.querySelector(${JSON.stringify(selector)}); each?.click(); return JSON.stringify(each !== null);`);

    assert.equal(found, "true", `nothing is ${selector}`);
};
const shown = (selector: string) => `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`;

/** One of the Grid's routes, as the owner's browser calls it. */
async function grid<T = Record<string, unknown>>(path: string, body?: unknown): Promise<T & { error?: string }> {
    const response = await fetch(`${base}/api/x/grid/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = (await response.json()) as T & { error?: string };

    assert.equal(response.status, 200, answer.error ?? "");

    return answer;
}

const settingsNow = () => (app.dataFor("grid").get(owner(app).id, "settings") ?? {}) as Record<string, { frozen?: unknown; guard?: { spawn?: boolean } }>;
const userTexts = async (id: ConversationId) => (await app.transcripts.allEntries(id, false)).flatMap((entry) => (entry.kind === "user" ? [entry.text] : []));

async function openGrid(): Promise<void> {
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll("[data-sector]").length === 2 && document.querySelector('[data-card="${cell}"]') !== null)`, "two sectors and a cell", 20_000).catch(async (error: unknown) => {
        console.log("openGrid:", await page.evaluate(GRID_STATE).catch(String), JSON.stringify(page.logs().slice(-12)));
        throw error;
    });
    await see(GRID_FILLED, "the cards in sight filled");
}

/**
 * A click brings card `id` near, as a person does to read it: far out it holds its name alone (PP-739). A mouse's: a
 * finger's tap on a phone opens the card over the whole screen instead (PP-740, `test/grid-inside-ui.test.ts`).
 */
async function near(id: string): Promise<void> {
    await page.evaluate(`
        const card = document.querySelector('[data-card="${id}"]');
        const box = card.getBoundingClientRect();
        const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, pointerId: 73, pointerType: "mouse", button: 0, buttons: 1, bubbles: true, cancelable: true };
        card.dispatchEvent(new PointerEvent("pointerdown", at));
        card.dispatchEvent(new PointerEvent("pointerup", at));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-card="${id}"]')?.dataset.sight === "near")`, `${id} near`);
    await pause(300);
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    // The project, a git repository with one commit: one sector is a worktree of it, the other its own folder.
    const repo = join(root, "shop");
    const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "README.md"), "# shop\n");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env });
    execFileSync("git", ["add", "."], { cwd: repo, env });
    execFileSync("git", ["commit", "-q", "-m", "first"], { cwd: repo, env });

    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const titles = ["Login builder", "Login reviewer", "Login tests", "Checkout cart", "Checkout totals", "Checkout pay", "Docs", "Release notes", "Busy build"];

    for (const title of titles) {
        const id = await newSession(app, repo);

        await app.commands.updateSession(id, owner(app), { title });
        ids.push(id);
    }

    await grid("change", { ops: [{ place: "loose", put: ids.map((id, index) => ({ id: `s${id}`, x: (index % 3) * 480, y: Math.floor(index / 3) * 640 })) }] });
    await grid("sector", { place: "loose", action: "make", name: "login", kind: "worktree", folder: repo, cards: ids.slice(0, 3).map((id) => `s${id}`) });
    await grid("sector", { place: "loose", action: "make", name: "checkout", kind: "core", folder: repo, cards: ids.slice(3, 6).map((id) => `s${id}`) });
    cell = (await grid<{ id: string }>("cell", { place: "loose", action: "make", goal: "Find out why checkout is slow, and fix it.", cards: ids.slice(3, 6).map((id) => `s${id}`), lead: `s${ids[4]}` })).id;

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-sectors-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");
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

test("two sectors frame their cards with name and branch, a cell is one card of rows; a pan over them works out no box, face or card", real, async () => {
    await openGrid();
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(1500);
    // Far out the cell holds its name alone (PP-739): a tap brings it near, as a person reads it.
    await near(cell);

    const looks = await inPage<{ labels: string[]; rows: number; goal: string; memberCards: number }>(`
        return JSON.stringify({
            labels: [...document.querySelectorAll("[data-sector] .grid-sector-label")].map((label) => [...label.children].map((part) => part.textContent.trim()).join(" ")),
            rows: document.querySelectorAll('[data-card="${cell}"] [data-part="grid-group-row"]').length,
            goal: document.querySelector('[data-card="${cell}"] [data-part="grid-group-goal"]')?.textContent ?? "",
            memberCards: ${JSON.stringify(ids.slice(3, 6).map((id) => `s${id}`))}.filter((card) => document.querySelector('[data-card="' + card + '"]') !== null).length,
        });
    `);

    assert.deepEqual(looks.labels.toSorted(), ["checkout project folder", "login sector/login"]);
    assert.equal(looks.rows, 3, "a row for each of its sessions");
    assert.equal(looks.goal, "Find out why checkout is slow, and fix it.");
    assert.equal(looks.memberCards, 0, "its sessions are its rows, not cards of their own");

    // Every card in sight again, at rest: the pan starts there.
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(1500);
    await see(GRID_FILLED, "the cards in sight filled");

    type Work = Record<string, number>;
    const work = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
    const before = await work();
    const frames = await inPage<number>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const [cx, cy] = [box.width / 2, box.height / 2];
        const fire = (type, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: 81, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        let frame = 0;
        fire("pointerdown", cx, cy);
        await new Promise((done) => {
            const step = () => {
                frame += 1;
                fire("pointermove", cx + 80 * Math.sin((frame / 30) * Math.PI), cy + frame);
                if (frame < 30) requestAnimationFrame(step); else (fire("pointerup", cx, cy + frame), done());
            };
            requestAnimationFrame(step);
        });
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return JSON.stringify(frame);
    `);
    const after = await work();
    const pan = Object.fromEntries(Object.keys({ ...before, ...after }).flatMap((name) => ((after[name] ?? 0) === (before[name] ?? 0) ? [] : [[name, (after[name] ?? 0) - (before[name] ?? 0)]])));

    console.log(`grid work, a pan of ${frames} frames over 2 sectors and a cell: ${JSON.stringify(pan)}`);
    assert.equal(pan.box ?? 0, 0, `a pan works out no card's box: ${JSON.stringify(pan)}`);
    assert.equal(pan.face ?? 0, 0, `nor a face: ${JSON.stringify(pan)}`);
    assert.equal(pan.card ?? 0, 0, `nor draws a card: ${JSON.stringify(pan)}`);
    assert.equal(pan.model ?? 0, 0, `nor works out the model again: ${JSON.stringify(pan)}`);
    assert.ok((pan.cull ?? 0) >= 1 && (pan.cull ?? 0) <= frames + 2, `it looks for the cards in sight at most once a frame: ${JSON.stringify(pan)}`);
});

test("Freeze from the grid's menu: the chip says frozen, and Undo unfreezes it", real, async () => {
    await openGrid();
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-running-open"]');
    await see(shown('[data-part="grid-running-sheet"] [data-part="grid-kill-items"]'), "the sheet, with what the kill switch ends");
    await click('[data-part="grid-freeze"]');
    await see(shown('[data-part="grid-frozen"]'), "the chip says it is frozen");
    assert.ok(settingsNow().loose?.frozen !== undefined, "kept on the server");
    await click('[data-part="grid-toast"] [data-part="grid-undo"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-frozen"]') === null)`, "unfrozen");
    await until(() => settingsNow().loose?.frozen === undefined, "unfrozen on the server");
});

test("N running opens the kill switch, which names what it stops; it stops the run and leaves the grid frozen", real, async () => {
    const busy = ids[8]!;

    await openGrid();
    await app.commands.submit(busy, owner(app), { text: "build for a while", requestId: "build" });
    await until(() => app.isBusy(busy), "at work", 10_000);
    await see(shown('[data-part="grid-running"]'), "1 running", 10_000);
    await click('[data-part="grid-running"]');
    await see(`return JSON.stringify([...document.querySelectorAll('[data-part="grid-kill-items"] li')].some((item) => item.textContent.includes('"Busy build" stops in the middle of what it does.')))`, "the run named", 10_000);
    await click('[data-part="grid-kill"]');
    await until(() => !app.isBusy(busy), "stopped", 10_000);
    await see(shown('[data-part="grid-frozen"]'), "left frozen");
    await grid("freeze", { place: "loose", frozen: false });
});

test("Tell everyone on a cell sends each of its sessions one message, as the person's words", real, async () => {
    await openGrid();
    await near(cell);
    await click(`[data-card="${cell}"] [data-part="grid-group-tell"]`);
    await see(shown('[data-part="grid-send"] textarea'), "the box");
    await page.evaluate(`
        const field = document.querySelector('[data-part="grid-send"] textarea');
        field.value = "Say where you are, in one line.";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return "true";
    `);
    await click('[data-part="grid-send"] [data-part="grid-composer-send"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-send"]') === null)`, "sent");

    for (const id of ids.slice(3, 6)) {
        await until(async () => (await userTexts(id)).includes("Say where you are, in one line."), `#${id} told`, 10_000);
        assert.equal((await userTexts(id)).filter((text) => text === "Say where you are, in one line.").length, 1, `#${id} told once`);
    }
});

test("the guardrails' sheet sets what the grid's sessions may do, and says which are enforced and which are only said", real, async () => {
    await openGrid();
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-guard-open"]');
    await see(shown('[data-part="grid-guard-table"]'), "the table");

    const rows = await inPage<string[]>(`return JSON.stringify([...document.querySelectorAll('[data-part="grid-guard-table"] tbody tr')].map((row) => row.textContent))`);

    assert.equal(rows.length, 7);
    assert.ok(rows.some((row) => row.includes("Push") && row.includes("advice, not enforced")));
    await click('[data-part="grid-guard"] .grid-panel-row [role="switch"], [data-part="grid-guard"] .grid-panel-row button');
    await until(() => settingsNow().loose?.guard?.spawn === false, "spawn off, kept");
});

test("nothing spills at 390, 1280 and 1920 pixels; pictures of each when asked", real, async () => {
    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
    }

    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { width: 1920, height: 1080, scale: 1, mobile: false }]) {
        await page.setViewport(viewport);
        await openGrid();
        await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
        await pause(800);

        const out = await inPage<string[]>(`
            const out = [...document.querySelectorAll(".grid-head *, .grid-tools *, .grid-toolbar *, .grid-top *")].filter((each) => {
                const box = each.getBoundingClientRect();
                return box.width > 0 && box.right > innerWidth + 0.5;
            }).map((each) => each.className || each.tagName);
            return JSON.stringify(document.documentElement.scrollWidth > innerWidth + 1 ? [...out, "page scrolls sideways"] : out);
        `);

        assert.deepEqual(out, [], `at ${viewport.width}`);

        if (shots !== undefined) {
            writeFileSync(join(shots, `sectors-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
            await click('[data-part="grid-tool-more"]');
            await click('[data-part="grid-running-open"]');
            await see(shown('[data-part="grid-running-sheet"] [data-part="grid-kill-items"]'), "the sheet");
            writeFileSync(join(shots, `running-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }
    }
});
