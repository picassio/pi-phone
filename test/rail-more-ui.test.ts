// The rail with many tools (PP-756), in a real browser: nine extension buttons and three kept pages join the app's tools
// in one flow. At a phone's 390×844 and 390×560, on its side (844×390), and beside the session list at 1280 and 1920 px
// (folded too): nothing inside the rail scrolls, every icon is drawn in the same 20 px box, and what does not fit is
// behind one More button, whose badge adds up theirs and whose grid of the hidden tools opens each as its button would.
// With PHONE_SHOTS, screenshots go there.
import { type App, cleanUp, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import type { Viewport } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
const PAGES = ["page-1", "page-2", "page-3"];

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText("Published.")]);
    }

    if (text.includes("make the pages")) {
        return fauxAssistantMessage(
            PAGES.map((id, index) => fauxToolCall("artifact", { id, title: `Kept page ${index + 1}`, content: `<!doctype html><p>${id}</p>` })),
            { stopReason: "toolUse" },
        );
    }

    return fauxAssistantMessage([fauxText("ok")]);
};

const TOOLS_TS = `/** Tools: nine rail buttons, each with a page. */
export const pocketApi = 2;
export default (host, web) => {
    web.client("tools.js");
};
`;

/** Nine rail buttons with pages: line icons by name, one of its own path (a big one), two with badges. */
const TOOLS_JS = `export const pocketApi = 2;
const NAMES = ["globe", "monitor", "key", "sparkle", "tiles", "pulse", "artifact", "terminal"];
export default (pocket) => {
    const { html } = pocket;
    for (let n = 1; n <= 9; n += 1) {
        pocket.page({ id: "p" + n, title: "Tool " + n, component: () => html\`<div class="tool-page" data-tool=\${String(n)}>Tool \${n}</div>\` });
        pocket.rail({
            id: "r" + n,
            title: "Tool " + n,
            page: "p" + n,
            ...(n === 9 ? { iconPath: "M1 1h22v22H1z" } : { icon: NAMES[n - 1] }),
            ...(n === 8 ? { badge: 3 } : n === 9 ? { badge: 2 } : {}),
        });
    }
    globalThis.railTools = true;
};
`;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs = 20_000) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);

async function shot(name: string): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
}

before(async () => {
    if (real.skip) {
        return;
    }

    const dropIns = join(root, "data", "extensions");

    mkdirSync(dropIns, { recursive: true });
    writeFileSync(join(dropIns, "tools.ts"), TOOLS_TS);
    writeFileSync(join(dropIns, "tools.js"), TOOLS_JS);
    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "tools.ts", true);
    session = await newSession(app);
    const { submissionId } = await app.commands.submit(session, owner(app), { text: "make the pages", requestId: "pages" });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    for (const artifact of PAGES) {
        await app.keptPages.set(owner(app), { conversation: session, artifact, kept: true });
    }

    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "rail-more-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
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

/** What the rail in `where` shows: its tools, More's count and badge, what scrolls, and every icon's box. */
type Look = {
    shown: number;
    hidden: number;
    badge: string;
    scrolling: string[];
    cut: boolean;
    icons: string[];
    /** The rail's height and its parts', for a failure's message. */
    parts: string;
};

const look = (where: string) =>
    inPage<Look>(`
        const rail = document.querySelector(${JSON.stringify(`${where} .rail`)});
        const flow = rail.querySelector('[data-part="rail-flow"]');
        const more = rail.querySelector('[data-part="rail-more"]');
        const scrolling = [rail, ...rail.querySelectorAll("*")]
            .filter((each) => each.scrollHeight > each.clientHeight + 1 && getComputedStyle(each).display !== "inline")
            .map((each) => each.className.baseVal ?? each.className);
        const last = [...rail.children].filter((each) => each.getBoundingClientRect().height > 0).at(-1).getBoundingClientRect();
        // Those drawn: a short screen leaves out the Sessions mark (display: none).
        const icons = [...rail.querySelectorAll('.rail-button > svg')].filter((each) => each.getClientRects().length > 0).map((each) => {
            const box = each.getBoundingClientRect();
            return box.width + "x" + box.height;
        });
        return JSON.stringify({
            shown: flow.querySelectorAll(':scope > [data-part="rail-button"]').length,
            hidden: Number(more?.dataset.hidden ?? 0),
            badge: more?.querySelector(".rail-count")?.textContent ?? "",
            scrolling,
            cut: last.bottom > rail.getBoundingClientRect().bottom + 0.5,
            icons: [...new Set(icons)],
            parts: rail.clientHeight + " = " + [...rail.children].map((each) => (each.className || each.tagName) + ":" + Math.round(each.getBoundingClientRect().height)).join(", "),
        });
    `);

/** Open More in `where`: its grid, every cell's badge and icon box, and whether it fits the screen without scrolling. */
const openMore = async (where: string) => {
    await page.evaluate(`document.querySelector(${JSON.stringify(`${where} [data-part="rail-more"]`)}).click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector(${JSON.stringify(`${where} [data-part="rail-more-menu"]`)}) !== null)`, "More's menu");

    return inPage<{ cells: number; names: string[]; badges: number; icons: string[]; scrolls: boolean; inside: boolean }>(`
        const menu = document.querySelector(${JSON.stringify(`${where} [data-part="rail-more-menu"]`)});
        // Measured once it has popped in (it grows from a little smaller).
        await Promise.all(menu.getAnimations().map((each) => each.finished));
        const box = menu.getBoundingClientRect();
        const cells = [...menu.querySelectorAll('[data-part="rail-more-item"]')];
        return JSON.stringify({
            cells: cells.length,
            names: cells.map((each) => each.getAttribute("aria-label")),
            badges: cells.reduce((sum, each) => sum + Number(each.querySelector(".rail-count")?.textContent ?? 0), 0),
            icons: [...new Set(cells.map((each) => { const icon = each.querySelector("svg").getBoundingClientRect(); return icon.width + "x" + icon.height; }))],
            scrolls: menu.scrollHeight > menu.clientHeight + 1 || menu.scrollWidth > menu.clientWidth + 1,
            inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5,
        });
    `);
};

/**
 * The tools on this rail: Running now, Subagents, All artifacts, the extensions' (these 9 and those that come with
 * pi-phone), 3 pages, Devices, Providers, Theme; beside the session list, Peek tiles too when the server has them.
 */
const toolsIn = (where: string) =>
    inPage<number>(`
        const extensions = (await import("/extension-ui.js")).extensionRailItems().length;
        const peeks = ${where === ".sidebar"} && (await import("/store.js")).store.state.server?.peeks === true;
        return JSON.stringify(9 + extensions + (peeks ? 1 : 0));
    `);

const sizes: { name: string; viewport: Viewport; where: string; folded?: boolean }[] = [
    { name: "390x844", viewport: { width: 390, height: 844, scale: 2, mobile: true }, where: ".home-list" },
    { name: "390x560", viewport: { width: 390, height: 560, scale: 2, mobile: true }, where: ".home-list" },
    { name: "844x390", viewport: { width: 844, height: 390, scale: 2, mobile: true }, where: ".home-list" },
    { name: "1280x800", viewport: { width: 1280, height: 800, scale: 1, mobile: false }, where: ".sidebar" },
    { name: "1280x800-folded", viewport: { width: 1280, height: 800, scale: 1, mobile: false }, where: ".sidebar", folded: true },
    { name: "1920x1080", viewport: { width: 1920, height: 1080, scale: 1, mobile: false }, where: ".sidebar" },
];

test("many tools on the rail: nothing in it scrolls, one icon size, the rest behind More, whose grid opens them (PP-756)", real, async () => {
    const counts: Record<string, number> = {};

    for (const size of sizes) {
        await page.setViewport(size.viewport);
        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await see(`return JSON.stringify(globalThis.railTools === true)`, "the drop-in loaded", 30_000);
        await page.evaluate(`(await import("/theme.js")).setPrefs({ sidebar: ${JSON.stringify(size.folded ? "rail" : "open")} }); return "true";`);
        await see(`return JSON.stringify((await import("/extension-ui.js")).extensionRailItems().filter((each) => each.key.startsWith("tools")).length === 9)`, "the nine tools");
        const TOOLS = await toolsIn(size.where);

        // The rail as the person sees it, once its pages are in (before PP-756 too, for the comparison).
        await see(`return JSON.stringify((await import("/store.js")).store.state.keptPages?.pages?.length === 3 && document.querySelector(${JSON.stringify(`${size.where} .rail`)}) !== null)`, `${size.name}: the kept pages`);
        await shot(`rail-more-${size.name}`);
        await see(
            `const flow = document.querySelector(${JSON.stringify(`${size.where} [data-part="rail-flow"]`)});
            return JSON.stringify(flow !== null && flow.querySelectorAll(':scope > [data-part="rail-button"]').length + Number(flow.querySelector('[data-part="rail-more"]')?.dataset.hidden ?? 0) === ${TOOLS})`,
            `${size.name}: the rail with its ${TOOLS} tools`,
        );
        await new Promise((resolve) => setTimeout(resolve, 300));

        const seen = await look(size.where);

        assert.deepEqual(seen.scrolling, [], `${size.name}: nothing inside the rail scrolls (${seen.parts})`);
        assert.equal(seen.cut, false, `${size.name}: the rail's last part is inside it`);
        assert.equal(seen.shown + seen.hidden, TOOLS, `${size.name}: every tool shows or is behind More: ${JSON.stringify(seen)}`);
        assert.deepEqual(seen.icons, ["20x20"], `${size.name}: every rail icon in one box`);
        counts[size.name] = seen.hidden;

        if (seen.hidden === 0) {
            continue;
        }

        const menu = await openMore(size.where);

        assert.equal(menu.cells, seen.hidden, `${size.name}: the menu lists what is hidden`);
        assert.equal(seen.badge, menu.badges > 0 ? String(menu.badges) : "", `${size.name}: More's badge adds up theirs`);
        assert.deepEqual(menu.icons, ["20x20"], `${size.name}: the menu's icons in the same box`);
        assert.equal(menu.scrolls, false, `${size.name}: the menu does not scroll`);
        assert.equal(menu.inside, true, `${size.name}: the menu is on the screen`);
        await shot(`rail-more-${size.name}-open`);

        // A hidden tool opens as its button would: Tool 9's page, or a kept page where it is hidden too. On a big screen
        // only the app's last tools may be hidden: Theme opens its sheet.
        const target = menu.names.includes("Tool 9, 2") ? "tool" : menu.names.some((name) => name.startsWith("Kept page")) ? "kept" : "theme";
        const cell = { tool: '[aria-label="Tool 9, 2"]', kept: ".rail-more-cell[data-page]", theme: '[aria-label="Theme"]' }[target];

        await page.evaluate(`document.querySelector(${JSON.stringify(`${size.where} [data-part="rail-more-item"]${cell}`)}).click(); return "true";`);
        await see(
            {
                tool: `return JSON.stringify(document.querySelector('.tool-page[data-tool="9"]') !== null)`,
                kept: `return JSON.stringify(document.querySelector('[data-part="kept-page"]') !== null)`,
                theme: `return JSON.stringify((await import("/store.js")).store.state.sheet?.type === "appearance")`,
            }[target],
            `${size.name}: the hidden ${target}'s page`,
        );
        assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="rail-more-menu"]') === null)`), true, `${size.name}: the menu closed`);

        if (target === "theme") {
            await page.evaluate(`(await import("/store.js")).closeSheet(); return "true";`);
            continue;
        }

        // On a wide screen, the rail stays beside the page: More is lit for the page behind it.
        if (size.where === ".sidebar") {
            assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('.sidebar [data-part="rail-more"]').dataset.state ?? "")`), "open");
        }

        await page.evaluate(`(await import("/store.js")).store.set({ page: null }); return "true";`);
    }

    // A shorter screen hides more; each phone size hides some, and Tool 8 and 9's badges are behind More at 390×560.
    assert.ok(counts["390x844"]! > 0 && counts["390x560"]! > counts["390x844"]!, JSON.stringify(counts));
    assert.ok(counts["844x390"]! > 0, JSON.stringify(counts));
});

test("the rail measures itself only when its size changes: thirty redraws measure nothing, a new size once or twice (PP-756)", real, async () => {
    const work = () => inPage<Record<string, number>>(`return JSON.stringify(window.piWork())`);
    const frames = () => page.evaluate(`await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); return "true";`);

    await page.setViewport({ width: 1280, height: 800, scale: 1, mobile: false });
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify(globalThis.railTools === true && document.querySelector('.sidebar [data-part="rail-more"]') !== null)`, "the rail with More", 30_000);
    await frames();
    const before = await work();

    for (let each = 0; each < 30; each++) {
        await page.evaluate(`(await import("/store.js")).store.set({}); return "true";`);
        await frames();
    }

    const redrawn = await work();

    assert.ok((redrawn["rail.draw"] ?? 0) - (before["rail.draw"] ?? 0) >= 30, `drawn again: ${JSON.stringify({ before, redrawn })}`);
    assert.equal(redrawn["rail.measure"], before["rail.measure"], "no redraw measures the rail");

    await page.setViewport({ width: 1280, height: 700, scale: 1, mobile: false });
    await see(`return JSON.stringify(window.piWork()["rail.measure"] > ${redrawn["rail.measure"] ?? 0})`, "measured for the new size");
    await frames();
    await frames();
    const resized = await work();
    const rail = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).filter(([name]) => name.startsWith("rail.")));

    console.log(`rail work: loaded ${JSON.stringify(rail(before))}, 30 redraws ${JSON.stringify(rail(redrawn))}, a new size ${JSON.stringify(rail(resized))}`);

    assert.ok(resized["rail.measure"]! - redrawn["rail.measure"]! <= 2, `a new size, measured once or twice: ${JSON.stringify(resized)}`);
});

test("More's badge: numbers add up, past 99 is 99+, and a worded badge or a dot shows as a dot (PP-756)", real, async () => {
    const badge = (items: unknown) => inPage<{ count: string; dot: string | null }>(`return JSON.stringify((await import("/rail.js")).hiddenBadge(${JSON.stringify(items)}))`);

    assert.deepEqual(await badge([{ badge: "3" }, { badge: "2" }, { badge: "" }]), { count: "5", dot: null });
    assert.deepEqual(await badge([{ badge: "99+" }, { badge: "1" }]), { count: "99+", dot: null });
    assert.deepEqual(await badge([{ badge: "60" }, { badge: "40" }]), { count: "99+", dot: null });
    assert.deepEqual(await badge([{ badge: "new" }]), { count: "", dot: "news" });
    assert.deepEqual(await badge([{ badge: "2", dot: "trouble" }]), { count: "2", dot: "trouble" });

    const columns = (count: number, width: number, height: number) => inPage<number>(`return JSON.stringify((await import("/rail.js")).menuColumns(${count}, { width: ${width}, height: ${height} }))`);

    assert.equal(await columns(2, 300, 400), 2, "two tools, two columns");
    assert.equal(await columns(14, 330, 440), 3, "three columns while the rows fit");
    assert.equal(await columns(14, 760, 280), 5, "more columns where the rows would not fit");
    assert.equal(await columns(30, 250, 200), 2, "no wider than the screen");
});
