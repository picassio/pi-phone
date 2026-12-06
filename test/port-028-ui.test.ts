// Small fixes of the web app from pi-pocket 0.28.0, in a real Chromium: Back after a sign-out (PP-489); and the
// list's folder scope (PP-593).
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
