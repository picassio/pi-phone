// A grid's sectors as a list in a real browser (PP-724, after Kurowire 0.18's rail, sector bar and merge): a column of
// cards on a desktop, each sector's name, who works on what (a ring), and how its branch stands (↑ to merge); a pan
// draws none of it again (the work counters); on a phone a row of chips whose sheet says the rest, with Merge…; the merge
// sheet shows what it would bring, refuses while the sector has uncommitted work (naming the file), then merges, closes
// the sector and archives its sessions; a card at work dropped into another sector's frame is asked about, then moves
// there and works in its folder; nothing spills at 390, 1280 and 1920 pixels.
import { type App, cleanUp, cleanUpAll, GRID_FILLED, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** Whether the person's words since Pi's last turn say `words`: the Grid's note for a sector's session may come after them. */
const asked = (request: unknown, words: string) => {
    for (const message of [...(request as { messages: { role: string; content: unknown }[] }).messages].reverse()) {
        if (message.role === "assistant" || message.role === "toolResult") {
            return false;
        }

        if (JSON.stringify(message.content).includes(words)) {
            return true;
        }
    }

    return false;
};

const route: FauxResponseStep = (request) => {
    const { text } = lastText(request as never);

    if (asked(request, "build for a while")) {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 60" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(`On it: ${text.slice(0, 60)}`)]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
const repo = join(root, "shop");
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
const ids: ConversationId[] = [];
const sectors: Record<string, string> = {};

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const click = async (selector: string) => {
    const found = await page.evaluate(`const each = document.querySelector(${JSON.stringify(selector)}); each?.click(); return JSON.stringify(each !== null);`);

    assert.equal(found, "true", `nothing is ${selector}`);
};
const shown = (selector: string) => `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`;
const textOf = (selector: string) => inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.textContent ?? "")`);
const sectorsNow = () => (app.dataFor("grid").get(owner(app).id, "sectors") as { items: Record<string, { name: string; members: number[]; folder: string }> } | undefined)?.items ?? {};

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

async function openGrid(rows = 2): Promise<void> {
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); localStorage.removeItem("pi-phone.grid.rail-folded"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll("[data-rail-sector]").length === ${rows})`, `${rows} sectors in the list`, 20_000);
    await see(GRID_FILLED, "the cards in sight filled");
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "README.md"), "# shop\n");
    writeFileSync(join(repo, ".gitignore"), ".env*\n");
    writeFileSync(join(repo, ".env"), "TOKEN=abc\n");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "first");
    // The app's own merge commits, as the person's git has it.
    git(repo, "config", "user.name", "t");
    git(repo, "config", "user.email", "t@t");

    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    for (const title of ["Login builder", "Login tests", "Docs writer", "Loose one"]) {
        const id = await newSession(app, repo);

        await app.commands.updateSession(id, owner(app), { title });
        ids.push(id);
    }

    await grid("change", {
        ops: [
            {
                place: "loose",
                put: [
                    { id: `s${ids[0]}`, x: 0, y: 0 },
                    { id: `s${ids[1]}`, x: 480, y: 0 },
                    { id: `s${ids[2]}`, x: 0, y: 760 },
                    { id: `s${ids[3]}`, x: 1100, y: 760 },
                ],
            },
        ],
    });
    sectors.login = (await grid<{ id: string }>("sector", { place: "loose", action: "make", name: "login", kind: "worktree", folder: repo, cards: [`s${ids[0]}`, `s${ids[1]}`] })).id;
    sectors.docs = (await grid<{ id: string }>("sector", { place: "loose", action: "make", name: "docs", kind: "worktree", folder: repo, cards: [`s${ids[2]}`] })).id;

    // The login sector's work: a commit on its branch.
    const folder = join(repo, ".worktrees", "sector-login");

    writeFileSync(join(folder, "login.txt"), "sign in\n");
    git(folder, "add", "login.txt");
    git(folder, "commit", "-q", "-m", "login");

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-rail-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.desktop);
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

test("a new sector's worktree has the project's .env (git ignores it), as the grid's copy list says", real, () => {
    assert.equal(execFileSync("cat", [join(repo, ".worktrees", "sector-docs", ".env")], { encoding: "utf8" }), "TOKEN=abc\n");
});

test("on a desktop a column of the sectors: who works on what with a ring, ↑ to merge and Merge…; a pan draws none of it again", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await openGrid();
    await see(`return JSON.stringify(document.querySelector('[data-rail-sector="${sectors.login}"] [data-git="ahead"]')?.textContent === "1")`, "login: one commit to merge", 20_000);
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('[data-rail-sector="${sectors.login}"] [data-git="ahead"]').getAttribute("aria-label"))`), "1 commit to merge into main");
    assert.ok(await inPage<boolean>(shown(`[data-rail-sector="${sectors.login}"] [data-part="grid-merge-open"]`)), "Merge… on login's bar");
    assert.match(await textOf(`[data-rail-sector="${sectors.docs}"] [data-part="grid-sector-bar"]`), /sector\/docs\s*Nothing to merge yet/);
    assert.match(await textOf(`[data-rail-sector="${sectors.login}"] [data-part="grid-rail-now"]`), /Nobody at work|Last:/);

    // One at work: a ring, and its name.
    await app.commands.submit(ids[0]!, owner(app), { text: "build for a while", requestId: "login-build" });
    await until(() => app.isBusy(ids[0]!), "at work", 10_000);
    await see(shown(`[data-rail-sector="${sectors.login}"] [data-part="grid-rail-ring"]`), "the ring of one at work", 10_000);
    assert.match(await textOf(`[data-rail-sector="${sectors.login}"] [data-part="grid-rail-now"]`), /Login builder/);
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('[data-rail-sector="${sectors.login}"]').dataset.mark)`), "working");

    // A pan with one at work: nothing of the list is drawn again, nor a card.
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(1500);
    await see(GRID_FILLED, "the cards in sight filled");

    type Work = Record<string, number>;
    const work = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
    const was = await work();
    const frames = await inPage<number>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const [cx, cy] = [box.width / 2 + 100, box.height / 2];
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
    const now = await work();
    const pan = Object.fromEntries(Object.keys({ ...was, ...now }).flatMap((name) => ((now[name] ?? 0) === (was[name] ?? 0) ? [] : [[name, (now[name] ?? 0) - (was[name] ?? 0)]])));

    console.log(`grid work, a pan of ${frames} frames with the sectors' list: ${JSON.stringify(pan)}`);
    assert.equal(pan.rail ?? 0, 0, `a pan draws the list of sectors not again: ${JSON.stringify(pan)}`);
    assert.equal(pan.box ?? 0, 0, `nor works out a card's box: ${JSON.stringify(pan)}`);
    assert.equal(pan.face ?? 0, 0, `nor a face: ${JSON.stringify(pan)}`);
    assert.equal(pan.card ?? 0, 0, `nor draws a card: ${JSON.stringify(pan)}`);
    assert.equal(pan.model ?? 0, 0, `nor works out the model again: ${JSON.stringify(pan)}`);

    await app.commands.abort(ids[0]!, owner(app));
    await until(() => !app.isBusy(ids[0]!), "stopped", 10_000);
    await see(`return JSON.stringify(document.querySelector('[data-rail-sector="${sectors.login}"] [data-part="grid-rail-ring"]') === null)`, "the ring gone");
});

test("a card at work dropped into another sector's frame is asked about, then moves there and works in its folder", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await openGrid();
    await app.commands.submit(ids[3]!, owner(app), { text: "build for a while", requestId: "loose-build" });
    await until(() => app.isBusy(ids[3]!), "at work", 10_000);
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(1200);

    // From its head to the middle of the docs sector's frame.
    const way = await inPage<{ from: { x: number; y: number }; to: { x: number; y: number } }>(`
        const card = document.querySelector('[data-card="s${ids[3]}"]');
        const head = card.querySelector("[data-grip]");
        const grip = (head !== null && head.getClientRects().length > 0 ? head : card).getBoundingClientRect();
        const box = card.getBoundingClientRect();
        const frame = document.querySelector('[data-sector="${sectors.docs}"]').getBoundingClientRect();
        const from = { x: grip.left + 24, y: grip.top + grip.height / 2 };
        const by = { x: frame.left + frame.width / 2 - (box.left + box.width / 2), y: frame.top + frame.height / 2 - (box.top + box.height / 2) };
        return JSON.stringify({ from, to: { x: from.x + by.x, y: from.y + by.y } });
    `);

    await page.input([
        { type: "mouse", action: "move", x: way.from.x, y: way.from.y },
        { type: "mouse", action: "down", x: way.from.x, y: way.from.y },
        { type: "mouse", action: "move", x: way.from.x + (way.to.x - way.from.x) / 2, y: way.from.y + (way.to.y - way.from.y) / 2, pressed: true },
        { type: "mouse", action: "move", x: way.to.x, y: way.to.y, pressed: true },
        { type: "mouse", action: "up", x: way.to.x, y: way.to.y },
    ]);
    await see(shown('[data-part="grid-confirm"]'), "asked first, as it works");
    assert.match(await textOf('[data-part="grid-confirm"]'), /Move Loose one into the sector docs\?[\s\S]*It is at work: it goes on in the sector's folder/);
    await click('[data-part="grid-confirm-yes"]');
    await until(() => sectorsNow()[sectors.docs!]?.members.includes(Number(ids[3])) === true, "a member of docs");
    assert.equal(app.cwdOf(ids[3]!), join(repo, ".worktrees", "sector-docs"), "it works in the sector's folder from its next step");
    await app.commands.abort(ids[3]!, owner(app));
    await until(() => !app.isBusy(ids[3]!), "stopped", 10_000);
});

test("on a phone a row of chips; a chip's sheet has Merge…, whose sheet shows what it brings, refuses uncommitted work, then merges, closes and archives", real, async () => {
    await page.setViewport(VIEWPORTS.mobile);
    await openGrid();
    await see(shown(`.grid-rail-chips [data-rail-sector="${sectors.login}"]`), "login's chip");
    await click(`.grid-rail-chips [data-rail-sector="${sectors.login}"]`);
    await see(shown('[data-part="grid-sector-sheet"] [data-part="grid-merge-open"]'), "the sector's sheet, with Merge…", 20_000);
    await click('[data-part="grid-sector-sheet"] [data-part="grid-merge-open"]');
    await see(shown('[data-part="grid-merge"] [data-part="grid-merge-facts"]'), "what it would bring", 10_000);
    assert.match(await textOf('[data-part="grid-merge"] [data-part="grid-merge-facts"]'), /1\s*commit[\s\S]*\+1[\s\S]*1 file[\s\S]*no conflicts/);
    assert.match(await textOf('[data-part="grid-merge"] [data-part="grid-merge-changed"]'), /A\s+login\.txt/);
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="grid-merge-yes"]').disabled)`), false);

    // Something not committed in the sector: named, and the merge is off until it goes.
    const folder = join(repo, ".worktrees", "sector-login");

    writeFileSync(join(folder, "draft.txt"), "wip\n");
    await see(shown('[data-part="grid-merge"] [data-part="grid-merge-dirty"]'), "what is not committed, named", 10_000);
    assert.match(await textOf('[data-part="grid-merge-dirty"]'), /1 file not committed yet[\s\S]*draft\.txt/);
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="grid-merge-yes"]').disabled)`), true);

    // The server refuses it too, naming the file, and nothing changes.
    const refused = await fetch(`${base}/api/x/grid/sector`, {
        method: "POST",
        headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/json" },
        body: JSON.stringify({ place: "loose", action: "merge", sector: sectors.login }),
    });

    assert.equal(refused.status, 400);
    assert.match(((await refused.json()) as { error: string }).error, /The sector has uncommitted changes \(draft\.txt\): commit them first\./);
    rmSync(join(folder, "draft.txt"));
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-merge-dirty"]') === null && document.querySelector('[data-part="grid-merge-yes"]')?.disabled === false)`, "ready again", 10_000);

    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
        writeFileSync(join(shots, "merge-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    await click('[data-part="grid-merge-yes"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-merge"]') === null)`, "merged", 20_000);
    assert.equal(git(repo, "show", "main:login.txt"), "sign in", "its work is on main");
    assert.equal(git(repo, "log", "-1", "--format=%s", "main"), "Merge sector/login");
    await until(() => sectorsNow()[sectors.login!] === undefined, "the sector closed");

    const states = app.sessionFeed.list(owner(app), [Number(ids[0]), Number(ids[1])]).map((entry) => entry.state);

    assert.deepEqual(states, ["archived", "archived"], "its sessions archived");
    await see(`return JSON.stringify(document.querySelectorAll("[data-rail-sector]").length === 1)`, "one sector left in the list");
});

test("nothing spills at 390, 1280 and 1920 pixels; pictures of each when asked", real, async () => {
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { width: 1920, height: 1080, scale: 1, mobile: false }]) {
        await page.setViewport(viewport);
        await openGrid(1);
        await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
        await pause(800);

        const out = await inPage<string[]>(`
            const out = [...document.querySelectorAll(".grid-head *, .grid-tools *, .grid-toolbar *, .grid-top *, .grid-rail *")].filter((each) => {
                const box = each.getBoundingClientRect();
                return box.width > 0 && box.right > innerWidth + 0.5 && each.closest(".grid-rail-chips") === null;
            }).map((each) => each.className || each.tagName);
            return JSON.stringify(document.documentElement.scrollWidth > innerWidth + 1 ? [...out, "page scrolls sideways"] : out);
        `);

        assert.deepEqual(out, [], `at ${viewport.width}`);

        if (shots !== undefined) {
            mkdirSync(shots, { recursive: true });
            writeFileSync(join(shots, `rail-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }
    }
});
