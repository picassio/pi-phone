// A grid's tidy and where new cards go, in a real browser (PP-737, after Kurowire's `tidied` and `crewSpot`): seven
// sessions started from the main card join the grid three to its right, three to its left, centred on it, the seventh a
// column farther out, the first moved by it once it is the main card and larger; two sectors of three with a line across
// tidy each inside its own frame, the frames clear of each other, and a second tidy moves none of theirs. The frames are measured as drawn (`[data-sector]`).
// With `GRID_SHOTS=<folder>`, a picture before and after the tidy at 390, 1280 and 1920 px for the ticket; with
// `GRID_HOLD=<port>`, the server stays up on that port after the tidy (for the layout check), until `GRID_HOLD_S` seconds.
import { type App, cleanUp, cleanUpAll, GRID_FILLED, lastText, newSession, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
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
const hold = process.env.GRID_HOLD === undefined ? undefined : Number(process.env.GRID_HOLD);
const WIDTHS = [VIEWPORTS.mobile, VIEWPORTS.desktop, { ...VIEWPORTS.desktop, width: 1920, height: 1080 }];

const route: FauxResponseStep = (request) => {
    const { text } = lastText(request as never);

    return fauxAssistantMessage([fauxText(`On it: ${text.slice(0, 40)}`)]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let nova = 0;
const crew: number[] = [];
const login: number[] = [];
const checkout: number[] = [];

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Spot = { x: number; y: number };
const spotsNow = () => ((app.dataFor("grid").get(owner(app).id, "spots") ?? {}) as Record<string, Record<string, Spot>>).loose ?? {};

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

before(async () => {
    if (chromium === undefined) {
        return;
    }

    const repo = join(root, "shop");
    const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "README.md"), "# shop\n");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env });
    execFileSync("git", ["add", "."], { cwd: repo, env });
    execFileSync("git", ["commit", "-q", "-m", "first"], { cwd: repo, env });

    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: hold ?? 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(hold ?? 0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // Two sectors of three, side by side, as the repro has them; the main card below.
    for (const [list, titles] of [
        [login, ["Login builder", "Login reviewer", "Login tests"]],
        [checkout, ["Checkout cart", "Checkout totals", "Checkout pay"]],
    ] as const) {
        for (const title of titles) {
            const id = Number(await newSession(app, repo));

            await app.commands.updateSession(id as unknown as ConversationId, owner(app), { title });
            list.push(id);
        }
    }

    // Nova is asked to work first: the sessions it starts act for the owner.
    const asked = await newSession(app);

    nova = Number(asked);
    await app.commands.submit(asked, owner(app), { text: "hello nova", requestId: "hello-nova" });
    await until(() => !app.isBusy(asked), "nova idle", 20_000);
    await app.commands.updateSession(asked, owner(app), { title: "Nova" });
    await grid("change", {
        ops: [
            {
                place: "loose",
                put: [
                    ...login.map((id, index) => ({ id: `s${id}`, x: index * 460, y: 0 })),
                    ...checkout.map((id, index) => ({ id: `s${id}`, x: 1800 + index * 460, y: 0 })),
                    { id: `s${nova}`, x: 1200, y: 1400 },
                ],
            },
        ],
    });
    await grid("sector", { place: "loose", action: "make", name: "login", kind: "core", folder: repo, cards: login.map((id) => `s${id}`) });
    await grid("sector", { place: "loose", action: "make", name: "checkout", kind: "core", folder: repo, cards: checkout.map((id) => `s${id}`) });
    // The line across: the login tests to the checkout cart.
    await grid("connect", { a: login[2], b: checkout[0] });

    // Seven sessions Nova starts join the grid by it, one after another.
    for (const name of ["Iris", "Kaito", "Rook", "Dex", "Vera", "Mika", "Juno"]) {
        const id = Number((await app.sessionControl.startLinked(nova as unknown as ConversationId, { cwd: work, message: `go ${name}`, key: name, title: name })).id);

        crew.push(id);
        await until(() => spotsNow()[`s${id}`] !== undefined, `${name} on the grid`, 20_000);
    }

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-tidy-ui-")), load: async () => undefined, save: () => {} });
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

async function openGrid(): Promise<void> {
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); localStorage.setItem("pi-phone.grid.collapsed", "false"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll("[data-sector]").length === 2 && document.querySelectorAll("[data-card]").length === 14)`, "the grid: two sectors and 14 cards", 20_000);
    await showAll();
}

const showAll = async () => {
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(900);
    await see(GRID_FILLED, "the cards in sight filled");
};

async function pictures(name: string): Promise<void> {
    if (shots === undefined) {
        return;
    }

    mkdirSync(shots, { recursive: true });

    for (const viewport of WIDTHS) {
        await page.setViewport(viewport);
        await showAll();
        writeFileSync(join(shots, `grid-tidy-${name}-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
    }

    await page.setViewport(VIEWPORTS.desktop);
    await showAll();
}

type Rect = { id: string; x: number; y: number; w: number; h: number };
/** Each sector's frame and each card as drawn, in the world's units (the stage's transform taken out). */
const drawn = () =>
    inPage<{ frames: Rect[]; cards: Rect[] }>(`
        const world = document.querySelector(".grid-world").getBoundingClientRect();
        const zoom = new DOMMatrix(getComputedStyle(document.querySelector(".grid-world")).transform).a;
        const rect = (id, element) => { const box = element.getBoundingClientRect(); return { id, x: (box.left - world.left) / zoom, y: (box.top - world.top) / zoom, w: box.width / zoom, h: box.height / zoom }; };
        return JSON.stringify({
            frames: [...document.querySelectorAll("[data-sector]")].map((frame) => rect(frame.dataset.sector, frame)),
            cards: [...document.querySelectorAll("[data-card]")].map((card) => rect(card.dataset.card, card)),
        });
    `);
const over = (a: Rect, b: Rect) => a.x < b.x + b.w - 1 && a.x + a.w - 1 > b.x && a.y < b.y + b.h - 1 && a.y + a.h - 1 > b.y;
const within = (a: Rect, b: Rect) => a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.w <= b.x + b.w + 1 && a.y + a.h <= b.y + b.h + 1;

test("seven sessions started from the main card stand three right, three left, centred on it, then a column farther out (PP-737)", real, async () => {
    const spots = spotsNow();
    const lead = spots[`s${nova}`]!;
    const at = (id: number): Spot => spots[`s${id}`]!;
    const right = crew.slice(0, 3).map(at);
    const left = crew.slice(3, 6).map(at);
    const seventh = at(crew[6]!);
    const step = Math.ceil((500 + 50) / 20) * 20;
    const top = right[0]!.y;

    assert.ok(right.every((spot) => spot.x === right[0]!.x && spot.x > lead.x), `three to its right: ${JSON.stringify(right)}`);
    assert.ok(left.every((spot) => spot.x + 400 + 100 === lead.x), `three to its left, a gap of 100: ${JSON.stringify(left)}`);
    assert.deepEqual(right.map((spot) => spot.y), [top, top + step, top - step], "level with it, below, above");
    assert.deepEqual(left.map((spot) => spot.y), right.map((spot) => spot.y));
    // Nova started seven: the grid's main card from the second on, half as large again (600 by 750), the rows centred on it;
    // the first, beside it while it was smaller, put by it again then.
    assert.deepEqual([right[0]!.x - lead.x, top - lead.y], [600 + 100, 120], "centred on the main card");
    assert.deepEqual(seventh, { x: right[0]!.x + 400 + 100, y: top }, "the seventh a column farther out, level with it");
});

test("a tidy of two sectors with a line across keeps each in its frame, the frames clear of each other; again, nothing moves (PP-737)", real, async () => {
    await openGrid();
    await pictures("before");

    await page.evaluate(`document.querySelector('[data-part="grid-tidy"]').click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"]')?.textContent.includes("Tidied up the grid") === true)`, "tidied");
    await pause(1200);
    await until(() => JSON.stringify(spotsNow()) !== "{}", "kept");
    await pictures("after");
    await showAll();

    if (hold !== undefined) {
        console.log(`grid tidy: held at ${base}/login?token=${encodeURIComponent(app.config.ownerToken)}&next=${encodeURIComponent("/?page=grid:main")}`);
        await pause(Number(process.env.GRID_HOLD_S ?? 600) * 1000);
    }

    const { frames, cards } = await drawn();
    const sectorOf = new Map<string, string>([...login.map((id) => [`s${id}`, "login"] as const), ...checkout.map((id) => [`s${id}`, "checkout"] as const)]);
    const named = await inPage<Record<string, string>>(
        `return JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-sector]")].map((frame) => [frame.dataset.sector, frame.querySelector(".grid-sector-label")?.textContent ?? ""])))`,
    );
    const frameOf = (name: string) => frames.find((frame) => named[frame.id]!.includes(name))!;

    console.log(`grid tidy: frames ${JSON.stringify(frames.map((frame) => [named[frame.id], Math.round(frame.x), Math.round(frame.y), Math.round(frame.w), Math.round(frame.h)]))}`);
    assert.equal(frames.length, 2);
    assert.equal(over(frames[0]!, frames[1]!), false, `the frames clear of each other: ${JSON.stringify(frames)}`);

    for (const card of cards) {
        const own = sectorOf.get(card.id);

        for (const name of ["login", "checkout"]) {
            if (own === name) {
                assert.ok(within(card, frameOf(name)), `${card.id} inside ${name}'s frame`);
            } else {
                assert.equal(over(card, frameOf(name)), false, `${card.id} clear of ${name}'s frame`);
            }
        }
    }

    for (const [index, card] of cards.entries()) {
        for (const other of cards.slice(index + 1)) {
            assert.equal(over(card, other), false, `${card.id} over ${other.id}`);
        }
    }

    // A second tidy leaves the sectors' cards where they are.
    const sectorSpots = () => Object.fromEntries([...sectorOf.keys()].map((id) => [id, spotsNow()[id]]));
    const once = sectorSpots();

    await page.evaluate(`document.querySelector('[data-part="grid-tidy"]').click(); return "true";`);
    await pause(1200);
    assert.deepEqual(sectorSpots(), once);
});
