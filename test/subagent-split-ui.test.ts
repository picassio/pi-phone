// "Make it a session" in a subagent's menu (PP-697): only on a subagent's page, a sheet first with its title to change,
// then the new session opens, saying which subagent it came from. Nothing runs past the screen, on a phone or a desktop.
import { type App, cleanUp, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { SubagentsDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify(request);
    const { role, text } = lastText(request as never);
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    if (subagent !== undefined) {
        return fauxAssistantMessage([fauxText(`${subagent}: the research is done`)]);
    }

    if (role === "user" && text.endsWith("spawn scout")) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "scout", message: "Look around." })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("noted")]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const menuHas = () => inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="split-subagent"]') !== null)`);

/** What runs past the screen's right edge in the sheet, or makes the page scroll sideways. */
const outside = () =>
    inPage<string[]>(`
        const out = [...document.querySelectorAll(".sheet *")].filter((each) => {
            const box = each.getBoundingClientRect();

            return box.width > 0 && box.right > innerWidth + 0.5;
        }).map((each) => each.className || each.tagName);

        return JSON.stringify(document.documentElement.scrollWidth > innerWidth + 1 ? [...out, "page scrolls sideways"] : out);
    `);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(route));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "subagent-split-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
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

async function openMenu(): Promise<void> {
    await page.evaluate(`(await import("/store.js")).openSheet({ type: "menu" }); return "true";`);
    await see(`return JSON.stringify(document.querySelector(".sheet") !== null)`, "the menu");
}

test("a subagent's menu makes it a session: a sheet first, then the new session, which says where it came from", real, async () => {
    const session = await newSession(app);

    await app.commands.submit(session, owner(app), { text: "spawn scout", requestId: "spawn-scout" });
    await until(async () => (await app.harness.snapshot(SubagentsDoc, session, context))?.agents.scout?.answeredAt !== undefined, "its answer", 20_000);
    const sub = (await app.harness.snapshot(SubagentsDoc, session, context))!.agents.scout!.conversationId;

    await until(() => !app.isBusy(sub) && !app.isBusy(session), "idle", 20_000);

    // Not in a session's own menu.
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${session}`);
    await see(`return JSON.stringify(document.querySelector(".composer textarea") !== null)`, "the session");
    await openMenu();
    assert.equal(await menuHas(), false);

    // In the subagent's.
    await page.navigate(`${base}/s/${sub}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.view.conversation?.kind === "subagent")`, "the subagent's page");
    await openMenu();
    await see(`return JSON.stringify(document.querySelector('[data-part="split-subagent"]') !== null)`, "Make it a session");
    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="split-subagent"]').textContent.replace(/\\s+/g, " ").trim())`), /^Make it a session\s*with its whole history$/);
    assert.deepEqual(await outside(), []);

    // The sheet first: nothing is made until its button.
    const count = app.sessions(owner(app)).length;

    await page.evaluate(`document.querySelector('[data-part="split-subagent"]').click(); return "true";`);
    await see(`return JSON.stringify([...document.querySelectorAll(".sheet .button.primary")].some((each) => each.textContent.trim() === "Make it a session"))`, "the sheet");
    const title = await inPage<string>(`return JSON.stringify(document.querySelector('.sheet input[aria-label="Title"]').value)`);

    assert.match(title, / · scout$/);
    assert.equal(app.sessions(owner(app)).length, count);
    assert.deepEqual(await outside(), []);
    await page.setViewport(VIEWPORTS.desktop);
    assert.deepEqual(await outside(), []);
    await page.setViewport(VIEWPORTS.mobile);

    await page.evaluate(`
        const input = document.querySelector('.sheet input[aria-label="Title"]');
        input.value = "Scout on its own";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return "true";
    `);
    await page.evaluate(`[...document.querySelectorAll(".sheet .button.primary")].find((each) => each.textContent.trim() === "Make it a session").click(); return "true";`);
    await until(() => app.sessions(owner(app)).length === count + 1, "the new session");
    const made = app.sessions(owner(app)).find((each) => each.title === "Scout on its own")!;

    assert.equal(app.sessionMeta(made.id as unknown as ConversationId)?.forkedFrom?.id, Number(sub));
    await see(`return JSON.stringify(location.pathname.endsWith("/s/${made.id}"))`, "the new session opened");
    await see(`return JSON.stringify(document.querySelector('[data-part="split-from"]')?.textContent.trim().startsWith("From the subagent scout of ") === true)`, "where it came from");
    assert.deepEqual(await outside(), []);
});
