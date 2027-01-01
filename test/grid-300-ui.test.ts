// 300 cards on the Grid (PP-739, after Kurowire 0.18's "smooth with 300 agents" and its `verify speed`): a phone's and a
// laptop's page pan and pinch far out, fly near and pan there. Counted in the page (`window.piGridWork()`, `grid/work.js`)
// and on the server (`src/server/work.ts`), which do not depend on the machine: a pan frame's work grows with the cards in
// sight, not with the cards on the grid; far out a card is its face, state and name, furthest out its colour; looking at
// the grid reads no session's conversation from afar, and opens at most 3 (a phone 1) near. Frame times are reported,
// never gated (PP-721): `GRID_300_SHOTS=<folder>` saves a picture of each view for the ticket, `GRID_300_CPU=<rate>` runs it
// on a processor that many times slower.
import { type App, cleanUp, cleanUpAll, lastText, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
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
import { VIEWPORTS, type Viewport } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { resetWork, workCounts } from "../src/server/work.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const shots = process.env.GRID_300_SHOTS;
const cpu = process.env.GRID_300_CPU;
/** How many cards, in how many columns, how far apart (grid units). */
const CARDS = 300;
const COLUMNS = 20;
const STEP = { x: 460, y: 560 };

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    // Pi's questions: the card needs its person (Kurowire's "needs you", bright far out).
    if (role === "user" && text.endsWith("ask me")) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: JSON.stringify({ title: "Plan", questions: [{ id: "go", type: "single", question: "Go?", options: ["Yes", "No"] }] }) })], {
            stopReason: "toolUse",
        });
    }

    return fauxAssistantMessage([fauxText(`An answer to "${text}": ${"words ".repeat(30)}`)]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
const ids: number[] = [];

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Work = Record<string, number>;
const pageWork = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
const since = (from: Work, to: Work): Work =>
    Object.fromEntries(Object.keys({ ...from, ...to }).flatMap((name) => ((to[name] ?? 0) === (from[name] ?? 0) ? [] : [[name, (to[name] ?? 0) - (from[name] ?? 0)]])));

before(async () => {
    if (chromium === undefined) {
        return;
    }

    const model = scriptedModel(route);

    model.setResponses(Array.from({ length: 400 }, () => route));
    app = await openApp(model);
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const spots: Record<string, { x: number; y: number }> = {};
    const asking = new Set<number>();

    // New sessions start with the model the owner picked last.
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };

    for (let index = 0; index < CARDS; index++) {
        const { id } = await app.commands.createSession(owner(app), { cwd: work, title: `Agent ${index + 1}` });

        ids.push(id);
        spots[`s${id}`] = { x: (index % COLUMNS) * STEP.x, y: Math.floor(index / COLUMNS) * STEP.y };

        // A tenth say something, three of those wait on their person's answer; the rest rest, never run.
        if (index % 10 === 0) {
            const ask = index === 40 || index === 150 || index === 260;

            if (ask) {
                asking.add(id);
            }

            await app.commands.submit(id, owner(app), { text: ask ? `agent ${index + 1}, ask me` : `agent ${index + 1}, say something`, requestId: `agent-${index}` });
        }
    }

    await until(() => ids.every((id) => asking.has(id) || !app.isBusy(id as unknown as ConversationId)), "answered", 60_000);
    app.dataFor("grid").set(owner(app).id, "spots", { loose: spots });

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-300-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);

    // A slower processor, as a busy CI runner's (`GRID_300_CPU=4`: 4 times slower), where the grid opened with
    // conversations (PP-749).
    if (cpu !== undefined) {
        await page.cdp("Emulation.setCPUThrottlingRate", { rate: Number(cpu) });
    }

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

/** A run of `frames` frames on the stage, each moving one or two fingers (`each(t)`, t from 0 to 1): its frame times, and the most cards in sight. */
const gesture = (kind: "pan" | "pinch" | "pan-near", frames: number) =>
    inPage<{ count: number; p50: number; p95: number; worst: number; seen: number; around: number }>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const [cx, cy] = [box.width / 2, box.height / 2];
        const fire = (type, id, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        const world = document.querySelector(".grid-world");
        // The cards in sight, and those within a quarter screen of it, from the world's transform and each card's box as drawn.
        const sight = () => {
            const [zoom, x, y] = world.style.transform.match(/-?[\\d.]+(e-?\\d+)?/g).map(Number);
            const view = { x: -x, y: -y, w: box.width / zoom, h: box.height / zoom };
            const near = (card, by) => {
                const left = parseFloat(card.style.transform.match(/translate\\((-?[\\d.]+)px/)[1]);
                const top = parseFloat(card.style.transform.match(/,\\s*(-?[\\d.]+)px\\)/)[1]);
                const w = parseFloat(card.style.width);
                const h = parseFloat(card.style.height);
                return left + w > view.x - by && left < view.x + view.w + by && top + h > view.y - by && top < view.y + view.h + by;
            };
            const cards = [...world.querySelectorAll(":scope > [data-card]")];
            return [cards.filter((card) => near(card, 0)).length, cards.filter((card) => near(card, view.w / 4)).length];
        };
        const times = [];
        let seen = 0;
        let around = 0;
        const run = (frames, each) => new Promise((done) => {
            let frame = 0;
            let last = performance.now();
            const step = (now) => {
                times.push(now - last);
                last = now;
                each(++frame / frames);
                if (frame % 20 === 0) { const [one, two] = sight(); seen = Math.max(seen, one); around = Math.max(around, two); }
                if (frame < frames) requestAnimationFrame(step); else done();
            };
            requestAnimationFrame(step);
        });
        if (${JSON.stringify(kind)} === "pinch") {
            fire("pointerdown", 42, cx - 60, cy);
            fire("pointerdown", 43, cx + 60, cy);
            await run(${frames}, (t) => {
                const apart = 60 * (1 + 0.6 * (1 - Math.cos(t * Math.PI * 2)) / 2);
                fire("pointermove", 42, cx - apart, cy);
                fire("pointermove", 43, cx + apart, cy);
            });
            fire("pointerup", 42, cx, cy);
            fire("pointerup", 43, cx, cy);
        } else if (${JSON.stringify(kind)} === "pan") {
            fire("pointerdown", 41, cx + 100, cy);
            await run(${frames}, (t) => fire("pointermove", 41, cx + 100 * Math.cos(t * Math.PI * 2), cy + 100 * Math.sin(t * Math.PI * 2)));
            fire("pointerup", 41, cx + 100, cy);
        } else {
            // Near: across three cards and back, from a point of the empty grid at the left between the cards' rows.
            let y = 64;
            while (y < box.height - 64 && document.elementFromPoint(box.left + 12, box.top + y)?.closest("[data-card], .grid-top, .grid-tools, .grid-toolbar, .grid-toast") !== null) y += 8;
            fire("pointerdown", 51, 12, y);
            await run(${frames}, (t) => fire("pointermove", 51, 12 - 900 * Math.sin(t * Math.PI), y));
            fire("pointerup", 51, 12, y);
        }
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const sorted = times.slice(1).sort((a, b) => a - b);
        const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
        const [one, two] = sight();
        return JSON.stringify({ count: sorted.length, p50: at(0.5), p95: at(0.95), worst: sorted.at(-1), seen: Math.max(seen, one), around: Math.max(around, two) });
    `);

/** What the page holds: its elements in the world, and its cards by what they show. */
const held = () =>
    inPage<{ elements: number; cards: number; byLook: Record<string, number> }>(`
        const cards = [...document.querySelectorAll(".grid-world > [data-card]")];
        const byLook = {};
        for (const card of cards) { const look = card.dataset.sight ?? "all"; byLook[look] = (byLook[look] ?? 0) + 1; }
        return JSON.stringify({ elements: document.querySelectorAll(".grid-world *").length, cards: cards.length, byLook });
    `);

type Phase = { name: string; frames?: Awaited<ReturnType<typeof gesture>>; work: Work; server: Work; held?: Awaited<ReturnType<typeof held>>; zoom?: string };
const report: Phase[] = [];

/** Each phase of one width: far (every card shown), a pan and a pinch there; near a card in the middle, a pan there. */
async function measure(viewport: Viewport, label: string): Promise<Phase[]> {
    const phases: Phase[] = [];
    const phase = async (name: string, run: () => Promise<Phase["frames"] | void>, settle = 1500, loads = false) => {
        // A page loaded anew counts from nothing.
        const from = loads ? {} : await pageWork();

        resetWork();
        const frames = (await run()) ?? undefined;

        await pause(settle);
        const done: Phase = { name: `${label} ${name}`, frames, work: since(from, await pageWork()), server: workCounts() as Work, held: await held(), zoom: await inPage<string>(`return JSON.stringify(document.querySelector(".grid-zoom-words")?.textContent ?? "")`) };

        phases.push(done);
        console.log(`grid 300, ${done.name}: ${JSON.stringify(done)}`);

        if (shots !== undefined) {
            mkdirSync(shots, { recursive: true });
            writeFileSync(join(shots, `grid-300-${label}-${name.replaceAll(" ", "-")}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }

        return done;
    };

    // The page before (the other width's, near a card) is left before the view changes, and the counting starts once the
    // server has let it go: made wider, its view brings more cards near, and it opens their conversations (a laptop 3 for a
    // phone's 1: CI's "talk.open 2" in "1280 open", PP-749), as it is to; that is not the grid opening far out.
    await page.evaluate(`localStorage.removeItem("pi-phone.grid.camera.loose"); localStorage.setItem("pi-phone.grid.place", "loose"); return "true";`);
    await page.navigate("about:blank");
    await until(() => !app.people(owner(app)).some((each) => each.id === owner(app).id && each.online), "the page before let go");
    await page.setViewport(viewport);
    resetWork();
    await phase("open, every card far out", async () => {
        await page.navigate(`${base}/?page=grid:main`);
        await see(`return JSON.stringify(document.querySelectorAll(".grid-world > [data-card]").length >= ${CARDS})`, `${CARDS} cards`, 30_000);
    }, 2500, true);
    await phase("far pan", () => gesture("pan", 60));
    await phase("far pinch", () => gesture("pinch", 60));

    // Near a card in the middle: found and flown to, its conversation and its neighbours'.
    await phase("near a card", async () => {
        await page.evaluate(`document.querySelector('[data-part="grid-find-open"]').click(); return "true";`);
        await page.evaluate(`
            const input = document.querySelector('[data-part="grid-find"] input');
            input.value = "Agent 151";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            return "true";
        `);
        await see(`return JSON.stringify(document.querySelector('[data-part="grid-find"] .grid-find-title')?.textContent === "Agent 151")`, "found");
        await page.evaluate(`document.querySelector('[data-part="grid-find"] .grid-find-row').click(); return "true";`);
        await see(`return JSON.stringify(document.querySelector('[data-card="s${ids[150]}"] [data-part="grid-talk"]') !== null)`, "near, its conversation", 15_000);
    }, 2500);
    await phase("near pan", () => gesture("pan-near", 120), 2500);

    return phases;
}

test(`${CARDS} cards at 390 and 1280: far, a pan's and a pinch's work grows with the cards in sight; near, a pan draws what comes; looking wakes nobody far out`, real, async () => {
    const phone = await measure(VIEWPORTS.mobile, "390");
    const laptop = await measure(VIEWPORTS.desktop, "1280");

    report.push(...phone, ...laptop);

    for (const each of report) {
        if (each.frames !== undefined) {
            const line = `frame times (reported, not gating): grid 300, ${each.name}: ${each.frames.count} frames, p50 ${each.frames.p50.toFixed(1)} ms, p95 ${each.frames.p95.toFixed(1)} ms, worst ${each.frames.worst.toFixed(1)} ms; ${each.frames.seen} cards in sight, ${each.frames.around} around`;

            console.log(line);
        }
    }

    for (const phases of [phone, laptop]) {
        const [open, pan, pinch, near, nearPan] = phases as [Phase, Phase, Phase, Phase, Phase];

        assert.equal(open.held!.cards, CARDS, "every card is on the page");
        // Far out: no conversation read for a card's last line, none opened (Kurowire: looking at the grid starts nobody).
        assert.equal(open.server["lines.read"] ?? 0, 0, `${open.name}: no session's context read from afar: ${JSON.stringify(open.server)}`);
        assert.equal(open.server["talk.open"] ?? 0, 0, `${open.name}: no conversation opened from afar: ${JSON.stringify(open.server)}`);
        // Far out each card is its face, state and name, or its colour, never its whole card.
        assert.equal(open.held!.byLook.near ?? 0, 0, `${open.name}: far out no card is drawn whole: ${JSON.stringify(open.held)}`);
        assert.ok(open.held!.elements < CARDS * 12, `${open.name}: a few elements a card far out: ${JSON.stringify(open.held)}`);

        for (const moved of [pan, pinch]) {
            // A pan or a pinch far out draws no card, and looks at no card each frame: what it finds is decided as it rests.
            assert.equal(moved.work.card ?? 0, 0, `${moved.name}: no card drawn while it moves far out: ${JSON.stringify(moved.work)}`);
            assert.equal(moved.work.box ?? 0, 0, `${moved.name}: no box worked out: ${JSON.stringify(moved.work)}`);
            assert.ok((moved.work["cull.cards"] ?? 0) <= 2 * moved.frames!.around + CARDS, `${moved.name}: the cards looked at, at most those around the view once a frame and all once as it rests: ${JSON.stringify(moved.work)}`);
            assert.equal(moved.server["lines.read"] ?? 0, 0, `${moved.name}: nothing read: ${JSON.stringify(moved.server)}`);
        }

        // Near: at most 3 conversations opened (a phone 1), and the last lines of those in sight only.
        const most = phases === phone ? 1 : 3;

        assert.ok((near.server["talk.open"] ?? 0) <= most + 1, `${near.name}: at most ${most} conversations opened: ${JSON.stringify(near.server)}`);
        assert.ok((near.held!.byLook.near ?? 0) <= near.held!.cards / 4, `${near.name}: only the cards around the view drawn whole: ${JSON.stringify(near.held)}`);
        // A pan near: the cards looked at each frame are those around the view, however many are on the grid.
        const perFrame = (nearPan.work["cull.cards"] ?? 0) / nearPan.frames!.count;

        assert.ok(perFrame <= 3 * nearPan.frames!.around + 4, `${nearPan.name}: ${perFrame.toFixed(1)} cards looked at a frame for ${nearPan.frames!.around} around the view: ${JSON.stringify(nearPan.work)}`);
        assert.equal(nearPan.work.box ?? 0, 0, `${nearPan.name}: no box worked out: ${JSON.stringify(nearPan.work)}`);
        assert.ok((nearPan.work.card ?? 0) <= 4 * nearPan.frames!.around, `${nearPan.name}: a card drawn as it comes and goes, not each frame: ${JSON.stringify(nearPan.work)}`);
        assert.ok((nearPan.server["talk.open"] ?? 0) <= 4 * most, `${nearPan.name}: conversations opened only near: ${JSON.stringify(nearPan.server)}`);
    }
});
