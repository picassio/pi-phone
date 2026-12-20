// Small fixes of the web app from pi-pocket 0.28.0, in a real Chromium: Back after a sign-out (PP-489); a resize drag
// let go outside the page, and the list's scopes keeping its scroll (PP-488); the list's folder scope (PP-593); an ask
// card's unsent answers (PP-487); each session's panel (PP-493).
import { type App, cleanUp, cleanUpAll, context, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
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

/**
 * Sign out, as the menu's Sign out does, and wait for the sign-in page it loads: a read of the page while it swaps its
 * document has no answer ("Inspected target navigated or closed", PP-668).
 */
async function signOut(store: string): Promise<void> {
    await page.loads(() => page.evaluate(`${store}.signOut(); return "null";`));
}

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
    await signOut(`(await import("/store.js"))`);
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

test("an ask card keeps its unsent answers through a switch, a reload and the same call asking again, never a secret (PP-487)", real, async () => {
    const id = await newSession(app);
    const other = await newSession(app);
    const store = `(await import("/store.js"))`;
    const card = `document.querySelector("form.approval.ask")`;
    const form = {
        type: "ask" as const,
        title: "Sign in to example.com",
        fields: [
            { name: "user", label: "User" },
            { name: "password", label: "Password", secret: true },
        ],
        submit: "Send",
    };
    let at = Date.now();
    const ask = (callId: string) =>
        void app.approvals
            .request({ id: `ask-${id}`, conversationId: id, taskId: 1 as never, callId, tool: "ask", subject: form.title, reason: "", createdAt: ++at, form }, context)
            .catch(() => undefined);
    const shown = () => inPage<string[]>(`return JSON.stringify([...(${card}?.querySelectorAll("input") ?? [])].map((each) => each.value))`);
    const saved = () => inPage<string | null>(`return JSON.stringify(localStorage.getItem("pocket.ask." + ${store}.store.state.me.id + ".${id}"))`);
    const go = (to: ConversationId) => page.evaluate(`${store}.navigate(${to}); return "null";`);
    const cardIs = (there: boolean) => see(`return JSON.stringify((${card} !== null) === ${there})`, there ? "the card" : "no card");
    // Past the card's rise: typed into once it stands still.
    const still = () =>
        see(`return JSON.stringify(${card} !== null && ${card}.closest(".waiting-slot").getAnimations({ subtree: true }).every((each) => each.playState !== "running"))`, "the card still");

    ask("call-1");
    await signedIn(`/s/${id}`);
    await cardIs(true);
    await still();
    await page.type({ selector: "form.approval.ask input[name=user]" }, "ann");
    await page.type({ selector: "form.approval.ask input[name=password]" }, "hunter2");
    assert.match((await saved()) ?? "", /ann/);
    assert.doesNotMatch((await saved()) ?? "", /hunter2/, "a secret is never kept");

    // Another session, and back: the card left, its answers stayed.
    await go(other);
    await cardIs(false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.notEqual(await saved(), null);
    await go(id);
    await cardIs(true);
    assert.deepEqual(await shown(), ["ann", ""]);
    await page.reload();
    await cardIs(true);
    assert.deepEqual(await shown(), ["ann", ""], "after a reload");
    // The same call asks again, as after a restart: the same ask.
    ask("call-1");
    await see(`return JSON.stringify(${store}.store.state.view.approvals[0]?.createdAt === ${at})`, "asked again");
    assert.deepEqual(await shown(), ["ann", ""], "the same call asked again");

    // The card gone with no sign that its ask ended (a restart's first view, before the tool asks again): its answers
    // stay, and are on it when the same call asks again.
    app.approvals.answer(`ask-${id}`, { allow: false, by: "test" });
    await cardIs(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.match((await saved()) ?? "", /ann/, "a view with no card says nothing");
    ask("call-1");
    await cardIs(true);
    assert.deepEqual(await shown(), ["ann", ""], "back on the card");

    // Answered elsewhere (declined by someone, written in the session's decisions): its answers go.
    await app.answerApproval(`ask-${id}`, false, owner(app));
    await cardIs(false);
    await until(async () => (await saved()) === null, "the answers gone with the decision");

    // Another call's ask, with the same id, starts empty; one that ends while another session shows loses its answers once
    // the session shows again.
    ask("call-2");
    await cardIs(true);
    await still();
    assert.deepEqual(await shown(), ["", ""]);
    await page.type({ selector: "form.approval.ask input[name=user]" }, "bob");
    await go(other);
    await cardIs(false);
    await app.answerApproval(`ask-${id}`, false, owner(app));
    ask("call-3");
    await go(id);
    await cardIs(true);
    assert.deepEqual(await shown(), ["", ""], "a later ask with the same id");
    await until(async () => (await saved()) === null, "the ended ask's answers gone");

    // Decline: what was typed goes.
    await still();
    await page.type({ selector: "form.approval.ask input[name=user]" }, "cy");
    assert.notEqual(await saved(), null);
    await page.click({ selector: "form.approval.ask .button.deny" });
    await cardIs(false);
    assert.equal(await saved(), null, "declined");

    // Answers nobody saw for a day go when the app starts: no sign of their ask's end came.
    const person = await inPage<string>(`return JSON.stringify(${store}.store.state.me.id)`);
    const old = (at: number) => JSON.stringify({ "ask-x@call-x": { values: { user: "old" }, call: "call-x", asked: at, at } });

    await page.evaluate(`
        localStorage.setItem("pocket.ask.${person}.${other}", ${JSON.stringify(old(Date.now() - 25 * 60 * 60 * 1000))});
        localStorage.setItem("pocket.ask.${person}.${id}", ${JSON.stringify(old(Date.now() - 60 * 60 * 1000))});
        return "null";
    `);
    await page.reload();
    await see(`return JSON.stringify(${store}.store.state.me?.role === "owner")`, "loaded again");
    assert.equal(await inPage<string | null>(`return JSON.stringify(localStorage.getItem("pocket.ask.${person}.${other}"))`), null, "a day unseen");
    assert.match((await saved()) ?? "", /old/, "an hour unseen stays");
    await page.evaluate(`localStorage.removeItem("pocket.ask.${person}.${id}"); return "null";`);

    // Sign-out: the person's answers go from this browser.
    ask("call-4");
    await cardIs(true);
    await still();
    await page.type({ selector: "form.approval.ask input[name=user]" }, "dee");
    assert.notEqual(await saved(), null);
    const key = `pocket.ask.${String(app.config.users.find((user) => user.role === "owner")!.id)}.${String(id)}`;

    await signOut(store);
    await see(`return JSON.stringify(localStorage.getItem(${JSON.stringify(key)}) === null && (await import("/store.js")).store.state.me === null)`, "signed out, the answers gone");
    app.approvals.answer(`ask-${id}`, { allow: false, by: "test" });
});

test("each session shows again the panel it showed, after a reload and in a new tab too, until sign-out (PP-493)", real, async () => {
    const a = await newSession(app);
    const b = await newSession(app);
    const c = await newSession(app);
    const store = `(await import("/store.js"))`;
    const panels = () =>
        inPage<{ files: boolean; tab: string; browser: boolean; ext: unknown }>(`
            const { filesOpen: files, filesTab: tab, browserOpen: browser, extensionPanel: ext } = ${store}.store.state;
            return JSON.stringify({ files, tab, browser, ext });
        `);
    const go = async (to: ConversationId) => {
        await page.evaluate(`${store}.navigate(${to}); return "null";`);
        await see(`return JSON.stringify(${store}.store.state.conversationId === ${to})`, `session ${to}`);
    };

    await signedIn(`/s/${a}`);
    await page.setViewport(VIEWPORTS.desktop);
    await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(true, "changes"); return "null";`);
    await see(`return JSON.stringify(document.querySelector(".files-tile") !== null)`, "the Files tile on its Changes tab");
    // Another session, never seen: no panel. It opens Pi's browser.
    await go(b);
    assert.deepEqual(await panels(), { files: false, tab: "files", browser: false, ext: null }, "a session never seen");
    await page.evaluate(`(await import("/browser-panel.js")).setBrowserOpen(true); return "null";`);
    await go(a);
    assert.deepEqual(await panels(), { files: true, tab: "changes", browser: false, ext: null }, "back to the first: Files on Changes");
    await go(b);
    assert.deepEqual(await panels(), { files: false, tab: "files", browser: true, ext: null }, "the second: Pi's browser");

    // A reload shows the session's own; so does a tab that never showed it (the device's).
    await page.reload();
    await see(`return JSON.stringify(${store}.store.state.me !== null && ${store}.store.state.browserOpen === true)`, "Pi's browser after a reload");
    await page.evaluate(`sessionStorage.clear(); return "null";`);
    await page.navigate(`${base}/s/${a}`);
    await see(`return JSON.stringify(${store}.store.state.me !== null && ${store}.store.state.filesOpen === true && ${store}.store.state.filesTab === "changes")`, "Files in a new tab");

    // Closed, it stays closed.
    await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(false); return "null";`);
    await go(b);
    await go(a);
    assert.deepEqual(await panels(), { files: false, tab: "changes", browser: false, ext: null }, "closed stays closed");

    // An extension's tab whose module the server no longer lists does not come back.
    assert.equal(await inPage<boolean>(`return JSON.stringify(Array.isArray(${store}.store.state.server.ui))`), true, "the server lists its modules");
    await go(c);
    await page.evaluate(`${store}.store.set({ extensionPanel: { module: "gone-module", id: "tab" } }); return "null";`);
    await go(a);
    await go(c);
    assert.deepEqual((await panels()).ext, null, "no panel of a module turned off");

    // Sign-out: this person's layouts go, the tab's and the device's.
    const person = String(app.config.users.find((user) => user.role === "owner")!.id);

    await go(b);
    assert.notEqual(await inPage<string | null>(`return JSON.stringify(localStorage.getItem("pocket.layouts.${person}"))`), null);
    await signOut(store);
    await see(
        `return JSON.stringify(${store}.store.state.me === null && sessionStorage.getItem("pocket.layouts") === null && localStorage.getItem("pocket.layouts.${person}") === null)`,
        "signed out, the layouts gone",
    );
});
