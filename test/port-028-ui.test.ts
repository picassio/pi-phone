// Small fixes of the web app from pi-pocket 0.28.0, in a real Chromium: Back after a sign-out (PP-489); a resize drag
// let go outside the page, and the list's scopes keeping its scroll (PP-488); the list's folder scope (PP-593).
import { type App, cleanUp, cleanUpAll, newSession, openApp, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

const see = (script: string, what: string, timeoutMs?: number) =>
    until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);

/** Signed in as the owner, at phone size, on `path`. */
async function signedIn(path = "/"): Promise<void> {
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");

    if (path !== "/") {
        await page.navigate(`${base}${path}`);
        await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, `${path} signed in`);
    }
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(), join(root, "port-028-ui-data"));
    session = await newSession(app);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "port-028-ui-browser-")),
        load: async () => undefined,
        save: () => {},
    });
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

test("Back after a sign-out loads the page again, signed out, not the conversation kept from before (PP-489)", real, async () => {
    await signedIn(`/s/${session}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.conversationId === ${session})`, "the session open");
    // What only the page kept for Back still has: a page loaded again has none.
    await page.evaluate(`window.keptForBack = true; return "null";`);
    await page.evaluate(`(await import("/store.js")).signOut(); return "null";`);
    await see(
        `return JSON.stringify(location.pathname === "/" && (await import("/store.js")).store.state.me === null)`,
        "signed out, on the sign-in page",
    );
    await page.go(-1);
    await see(
        `return JSON.stringify(location.pathname === "/s/${session}" && window.keptForBack !== true && (await import("/store.js")).store.state.me === null && document.querySelector(".signin") !== null)`,
        "the session's address loaded again, signed out, with the sign-in page",
    );
});

/** Where a handle is, to press it: its middle, once it stands still and nothing covers it there. */
async function handleAt(selector: string): Promise<{ x: number; y: number }> {
    const read = () =>
        inPage<{ x: number; y: number; top: boolean }>(`
            const handle = document.querySelector(${JSON.stringify(selector)});
            const box = handle.getBoundingClientRect();
            const x = Math.round(box.left + box.width / 2);
            const y = Math.round(box.top + box.height / 2);
            return JSON.stringify({ x, y, top: document.elementFromPoint(x, y) === handle });
        `);
    let last = await read();

    await until(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const now = await read();
        const still = now.top && now.x === last.x && now.y === last.y;

        last = now;

        return still;
    }, `${selector} still and in reach`);

    return { x: last.x, y: last.y };
}
const resizing = () => inPage<boolean>(`return JSON.stringify(document.documentElement.classList.contains("resizing"))`);

test("a resize drag let go outside the page ends at the next move with no button down (PP-488)", real, async () => {
    await signedIn(`/s/${session}`);
    await page.setViewport(VIEWPORTS.desktop);
    await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(true); return "null";`);
    await see(`return JSON.stringify(document.querySelector(".sidebar .resize-handle") !== null && document.querySelector(".files-resize")?.offsetWidth > 0)`, "both handles");

    for (const selector of [".sidebar .resize-handle", ".files-resize"]) {
        const at = await handleAt(selector);
        const toward = selector === ".files-resize" ? -30 : 30;

        await page.input([
            { type: "mouse", action: "down", ...at },
            { type: "mouse", action: "move", x: at.x + toward, y: at.y, pressed: true },
        ]);
        assert.equal(await resizing(), true, `${selector}: dragging`);
        // The button came up in another window: this page hears a move with none down.
        await page.input([{ type: "mouse", action: "move", x: at.x + toward * 2, y: at.y }]);
        assert.equal(await resizing(), false, `${selector}: the drag ended`);
        // And a later move does not resize: nothing follows the mouse.
        const width = await inPage<string>(`return JSON.stringify(document.documentElement.style.cssText)`);

        await page.input([{ type: "mouse", action: "move", x: at.x + toward * 3, y: at.y }]);
        assert.equal(await inPage<string>(`return JSON.stringify(document.documentElement.style.cssText)`), width, `${selector}: no width change after`);
        await page.input([{ type: "mouse", action: "up", x: at.x + toward * 3, y: at.y }]);
    }

    await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(false); return "null";`);
});

/** Pick a scope in the list's picker: by the words of its option, or `folder`, the first folder's. Gives its words. */
async function chooseScope(label: string): Promise<string> {
    const label0 = `document.querySelector('.sidebar [data-part="session-scope"] .session-scope-button .scope-label').textContent.trim()`;
    const before = await inPage<string>(`return JSON.stringify(${label0})`);

    await page.evaluate(`document.querySelector('.sidebar [data-part="session-scope"] .session-scope-button').click(); return "null";`);
    await see(`return JSON.stringify(document.querySelector('.sidebar [data-part="session-scope"] [role="option"]') !== null)`, "the scope menu");
    const words = await inPage<string>(`
        const items = [...document.querySelectorAll('.sidebar .session-scope-menu > *')];
        const option = ${JSON.stringify(label)} === "folder"
            ? items.slice(items.findIndex((item) => item.matches(".scope-sec") && item.textContent.trim() === "Folders") + 1)[0]
            : items.find((item) => item.querySelector(".scope-label")?.textContent.trim() === ${JSON.stringify(label)});
        option.click();
        return JSON.stringify(option.querySelector(".scope-label").textContent.trim());
    `);

    await see(`return JSON.stringify(${label0} !== ${JSON.stringify(before)} && document.querySelector('.sidebar .session-scope-menu') === null)`, words);

    return words;
}

test("another scope of the list opens where the list was scrolled (PP-488)", real, async () => {
    for (let count = 0; count < 30; count++) {
        await newSession(app);
    }

    await signedIn();
    // A short window: a screenful is a few rows, and the list scrolls past them.
    await page.setViewport({ ...VIEWPORTS.desktop, height: 420 });
    await see(`return JSON.stringify(document.querySelectorAll(".sidebar .session-row").length > 30)`, "the rows");
    const scrolled = (to = "") =>
        inPage<number>(`const list = document.querySelector(".sidebar .session-items"); ${to} return JSON.stringify(list.scrollTop)`);

    await until(async () => (await scrolled("list.scrollTop = 600;")) === 600, "the list scrolled");
    // The same rows under another scope: a folder's (Priority would fold them all under Quiet, too short to scroll).
    const folder = await chooseScope("folder");

    assert.equal(await scrolled(), 600, folder);
    await chooseScope("All");
    assert.equal(await scrolled(), 600, "All");
});

test("a folder picked in the list's scope picker shows that folder's sessions, with no page error (PP-593)", real, async () => {
    await signedIn();
    await page.setViewport(VIEWPORTS.desktop);
    const scope = `.sidebar [data-part="session-scope"]`;
    const errors = () => page.logs().filter((entry) => entry.level === "error" && entry.text.includes("Uncaught")).length;
    const before = errors();

    await page.evaluate(`document.querySelector('${scope} .session-scope-button').click(); return "null";`);
    await see(`return JSON.stringify(document.querySelector('${scope} [role="option"]') !== null)`, "the scope menu");
    // The first folder under Folders.
    await page.evaluate(`
        const items = [...document.querySelectorAll('${scope} .session-scope-menu > *')];
        items[items.findIndex((item) => item.matches(".scope-sec") && item.textContent.trim() === "Folders") + 1].click();
        return "null";
    `);
    await see(
        `return JSON.stringify(document.querySelector('${scope} .session-scope-menu') === null && document.querySelector('${scope} .scope-label').textContent.trim().endsWith("work") && document.querySelectorAll(".sidebar .session-row").length > 0)`,
        "the folder's scope, its sessions listed",
    );
    assert.equal(errors(), before, "no page error");
    await page.evaluate(`localStorage.removeItem("pocket.sessionScope"); return "null";`);
});
