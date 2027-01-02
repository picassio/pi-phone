// The dock's folding lists in a real browser (PP-760, web/dock-fold.js, web/composer.js, web/dock.js): with 8 CI runs
// watched and 8 messages queued, the queue and the CI bar each fold to one line (the count and the newest), at most
// 48 px high; a tap opens all the rows in a list that scrolls inside, 40% of the window at most, and the conversation
// keeps its room; the choice holds after a reload; × still stops a watch and withdraws a message, and Stop watching
// all stops the rest. Two rows show as before, with no line above them. With PHONE_SHOTS set to a folder, screenshots
// and self-contained copies of the page (for the layout check) go there.
import { type App, cleanUp, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type ConversationId, InboxDoc } from "@earendil-works/pi-durable";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { CiWatchesDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
/** "stream a long answer" streams for minutes at the scripted model's 2000 tokens a second; the rest echo. */
const route: FauxResponseStep = (request) => {
    const { text } = lastText(request as never);

    return fauxAssistantMessage([fauxText(text.includes("stream a long answer") ? "word ".repeat(400_000) : `echo: ${text}`)]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;

/** The page as a picture, and as one file with its styles inlined and no scripts, for the layout check. */
async function shot(name: string): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
    const copy = await inPage<string>(`return JSON.stringify((() => {
        // The app's style.css comes by @import in a layer: its rules go in whole, in that layer.
        const text = (sheet) => [...sheet.cssRules].map((rule) => rule instanceof CSSImportRule && rule.styleSheet ? (rule.layerName ? "@layer " + rule.layerName + " {" + text(rule.styleSheet) + "}" : text(rule.styleSheet)) : rule.cssText).join("\\n");
        const css = [...document.styleSheets].map(text).join("\\n");
        const doc = document.documentElement.cloneNode(true);
        doc.querySelectorAll("script, style, link[rel=stylesheet], link[rel=preload], link[rel=modulepreload], link[rel=manifest]").forEach((each) => each.remove());
        const style = document.createElement("style");
        style.textContent = css;
        doc.querySelector("head").append(style);
        return "<!doctype html>" + doc.outerHTML;
    })())`);
    writeFileSync(join(SHOTS, `${name}.html`), copy);
}

const watch = (number: number, branch: string, minutesAgo: number) => ({
    taskId: 0,
    repo: "o/r",
    runId: 1000 + number,
    label: `CI #${number} on ${branch}`,
    workflow: "CI",
    number,
    branch,
    url: `https://github.com/o/r/actions/runs/${1000 + number}`,
    startedAt: Date.now() - minutesAgo * 60_000,
});
const EIGHT = [
    watch(95, "bql-21-offline", 99),
    watch(96, "bql-21-offline", 82),
    watch(97, "main", 54),
    watch(98, "bql-148-requests", 53),
    watch(103, "bql-149-parcels", 28),
    watch(102, "main", 28),
    watch(108, "bql-17-works", 8),
    watch(107, "main", 9),
];

async function setWatches(id: ConversationId, watches: ReturnType<typeof watch>[]): Promise<void> {
    await app.harness.commit(async (tx) => {
        const doc = await tx.doc(CiWatchesDoc, id);

        for (const each of watches) {
            doc.items[`${each.repo}#${each.runId}`] = each;
        }
    }, context);
}

const watchedCount = async (id: ConversationId) => Object.keys((await app.harness.snapshot(CiWatchesDoc, id, context))?.items ?? {}).length;
const queuedCount = async (id: ConversationId) => ((await app.harness.snapshot(InboxDoc, id, context))?.items ?? []).length;

type Bars = {
    queue: { height: number; head: string; expanded: string | null } | null;
    ci: { height: number; head: string; expanded: string | null } | null;
    ciRows: number;
    queueRows: number;
    lists: { part: string; client: number; scroll: number }[];
    inner: number;
    conversation: number;
    legacyQueue: boolean;
};

const bars = () =>
    inPage<Bars>(`return JSON.stringify((() => {
        const bar = (part) => {
            const element = document.querySelector('[data-part="' + part + '"]');
            const head = element?.querySelector(".fold-head");

            return element ? { height: element.getBoundingClientRect().height, head: head?.textContent.replace(/\\s+/g, " ").trim() ?? "", expanded: head?.getAttribute("aria-expanded") ?? null } : null;
        };

        return {
            queue: bar("queue-bar"),
            ci: bar("ci-watch-bar"),
            ciRows: document.querySelectorAll('[data-part="ci-watch-bar"] .ci-row').length,
            queueRows: document.querySelectorAll('[data-part="queue-list"] .queued').length,
            lists: [...document.querySelectorAll(".fold-list")].map((list) => ({ part: list.dataset.part, client: list.clientHeight, scroll: list.scrollHeight })),
            inner: innerHeight,
            conversation: document.querySelector(".scroller")?.getBoundingClientRect().height ?? 0,
            legacyQueue: document.querySelector('[data-part="dock"] > .inbox') !== null,
        };
    })())`);

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel(route));
    const handler = createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} });

    server = createServer((request, response) => {
        void handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "dock-fold-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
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

const SIZES = [
    ["390", VIEWPORTS.mobile],
    ["1280", VIEWPORTS.desktop],
    ["1920", { width: 1920, height: 1080, scale: 1, mobile: false }],
] as const;

for (const [size, viewport] of SIZES) {
    test(`at ${size} px, 8 CI runs and 8 queued messages fold to one line each, open in lists that scroll, and stay so after a reload`, real, async () => {
        const id = await newSession(app);
        const url = `${base}/s/${id}`;
        const shown = async () => await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="composer"] textarea') !== null)`);

        try {
            await page.setViewport(viewport);
            await setWatches(id, EIGHT);
            await page.navigate(url);
            await until(shown, "the session", 20_000);
            await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: `long-${size}` });
            await until(() => app.isBusy(id), "the run to start");

            for (let index = 1; index <= 8; index++) {
                await app.commands.submit(id, owner(app), { text: `queued message ${index} about the build`, mode: "followUp", requestId: `q-${size}-${index}` });
            }

            await until(async () => (await queuedCount(id)) === 8, "8 in the queue");
            await until(
                async () => (await inPage<number>(`return JSON.stringify(document.querySelectorAll('[data-part="dock"] .queued').length)`)) === 8 || (await bars()).queue !== null,
                "the queue drawn",
                20_000,
            );
            await shot(`dock-folded-${size}`);

            // Folded by default: one line each, the count and the newest.
            const folded = await bars();

            assert.ok(folded.queue, "the queue has its bar");
            assert.ok(folded.ci, "the CI bar shows");
            assert.equal(folded.legacyQueue, false, "no queue of cards above it");
            assert.ok(folded.queue.height <= 48, `the queue's bar is ${folded.queue.height} px`);
            assert.ok(folded.ci.height <= 48, `the CI bar is ${folded.ci.height} px`);
            assert.equal(folded.queue.expanded, "false");
            assert.equal(folded.ci.expanded, "false");
            assert.equal(folded.ciRows, 0, "no CI rows while folded");
            assert.match(folded.ci.head, /CI · 8 runs watched/);
            assert.match(folded.ci.head, /newest #108 bql-17-works/);
            assert.match(folded.queue.head, /8 messages waiting for Pi/);
            assert.match(folded.queue.head, /newest: Queue queued message 8 about the build/);

            // Open: every row, in lists of 40% of the window at most, that scroll inside.
            await page.click({ selector: '[data-part="ci-fold"]' });
            await page.click({ selector: '[data-part="queue-fold"]' });
            await until(async () => (await bars()).lists.length === 2, "both lists open");
            await shot(`dock-open-${size}`);
            const open = await bars();

            assert.equal(open.ciRows, 8, "all 8 CI rows");
            assert.equal(open.queueRows, 8, "all 8 queued messages");

            for (const list of open.lists) {
                assert.ok(list.client <= open.inner * 0.4 + 1, `${list.part}: ${list.client} px of ${open.inner}`);
            }

            assert.ok(open.lists.reduce((sum, list) => sum + list.client, 0) <= open.inner * 0.4 + 2, "the open lists share 40% of the window");
            assert.ok(open.lists.some((list) => list.scroll > list.client + 1), "a list scrolls inside");
            assert.ok(open.conversation >= open.inner * 0.2, `the conversation keeps ${open.conversation} px of ${open.inner}`);

            // Remembered after a reload.
            await page.navigate(url);
            await until(shown, "the session again", 20_000);
            await until(async () => (await bars()).lists.length === 2, "both lists open after the reload", 20_000);

            // × stops a watch and withdraws a message; Stop watching all stops the rest.
            await page.click({ selector: '[data-part="ci-list"] .ci-row .ci-stop' });
            await until(async () => (await watchedCount(id)) === 7, "one watch stopped");
            await page.click({ selector: '[data-part="queue-list"] .queued .queued-remove' });
            await until(async () => (await queuedCount(id)) === 7, "one message withdrawn");
            await until(async () => (await bars()).ciRows === 7, "7 CI rows");
            await page.click({ selector: '[data-part="ci-stop-all"]' });
            await until(async () => (await watchedCount(id)) === 0, "every watch stopped");
            await until(async () => (await bars()).ci === null, "the CI bar gone");

            // Two rows: as before, no line above them.
            await setWatches(id, EIGHT.slice(-2));
            await until(async () => (await bars()).ciRows === 2, "two CI rows");
            const two = await bars();

            assert.ok(two.ci);
            assert.equal(two.ci.head, "", "no fold line for two runs");
            assert.equal(two.ci.expanded, null);
        } finally {
            await app.commands.abort(id, owner(app));
        }
    });
}
