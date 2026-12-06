// An ask card's unsent answers through a real server restart (PP-487): a drop-in's tool asks with host.ask, the person
// types half of it, the server restarts, and the page hears the new server's view of the session, with no card in it,
// before the tool, run again, asks again. What was typed is on the card when it shows again; a secret is not.
import { type App, cleanUp, cleanUpAll, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const dataDir = join(root, "ask-restart-data");
const dropIns = join(dataDir, "extensions");
/** While this file is there, the tool waits before it asks: the page hears the server first. */
const hold = join(root, "ask-restart-hold");

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(`ok: ${text}`)]);
    }

    if (text.endsWith("ask me")) {
        return fauxAssistantMessage([fauxToolCall("drop_ask", {} as never)], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};
const model = scriptedModel(route);

let app: App;
let server: Server;
let handler: (request: IncomingMessage, response: ServerResponse) => void;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const serve = () => {
    handler = createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} });
};

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

const see = (script: string, what: string, timeoutMs?: number) =>
    until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    mkdirSync(dropIns, { recursive: true });
    // Replay-safe: run again after a restart, it asks again, with the same id and call.
    writeFileSync(
        join(dropIns, "ask-again.ts"),
        `/** Ask again: a drop-in whose tool asks the person with host.ask, run again after a restart. */
import { existsSync } from "node:fs";
import { obj } from "@earendil-works/pi-schema";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";

export const pocketApi = 2;

export default (host) => {
    const tool = defineTool({
        name: "drop_ask",
        description: "Ask the person to sign in.",
        parameters: obj({}),
        replay: "safe",
        execute: async (_args, api, context) => {
            while (existsSync(${JSON.stringify(hold)})) {
                await new Promise((resolve) => setTimeout(resolve, 50));
            }

            const answer = await host.ask(
                {
                    conversationId: api.conversationId,
                    id: api.taskId + ":" + api.callId,
                    taskId: api.taskId,
                    callId: api.callId,
                    title: "Sign in to drop.test",
                    fields: [
                        { name: "user", label: "User" },
                        { name: "password", label: "Password", secret: true },
                    ],
                },
                context,
            );

            return { output: [{ type: "text", text: answer.answered ? "answered " + answer.values.user : "declined" }] };
        },
    });

    return defineExtension({ name: "ask-again", tools: [tool] });
};
`,
    );
    app = await openApp(model, dataDir);
    await app.setExtensionEnabled(owner(app), "ask-again.ts", true);
    serve();
    server = createServer((request, response) => handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "ask-restart-browser-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
});

after(() =>
    cleanUpAll(
        () => rmSync(hold, { force: true }),
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

test("an ask card's unsent answers come back after a server restart whose first view has no card (PP-487)", real, async () => {
    const id = await newSession(app);
    const store = `(await import("/store.js"))`;
    const card = `document.querySelector("form.approval.ask")`;
    const shown = () => inPage<string[]>(`return JSON.stringify([...(${card}?.querySelectorAll("input") ?? [])].map((each) => each.value))`);
    const saved = () => inPage<string | null>(`return JSON.stringify(localStorage.getItem("pocket.ask." + ${store}.store.state.me.id + ".${id}"))`);

    await app.commands.submit(id, owner(app), { text: "please ask me", requestId: crypto.randomUUID() });
    await until(() => app.approvals.forConversation(id).length === 1, "the tool asks");
    const [asked] = app.approvals.forConversation(id);

    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify(${store}.store.state.me?.role === "owner")`, "signed in");
    await page.navigate(`${base}/s/${id}`);
    await see(`return JSON.stringify(${card} !== null && ${card}.closest(".waiting-slot").getAnimations({ subtree: true }).every((each) => each.playState !== "running"))`, "the card, still");
    await page.type({ selector: "form.approval.ask input[name=user]" }, "ann");
    await page.type({ selector: "form.approval.ask input[name=password]" }, "hunter2");
    await until(async () => /ann/.test((await saved()) ?? ""), "half of it kept");

    // Each view the page hears from here on: how many cards it lists.
    await page.evaluate(`
        const { store } = ${store};
        let last = store.state.view;
        window.heard = [];
        store.subscribe((state) => {
            if (state.view !== last) {
                last = state.view;
                window.heard.push((state.view.approvals ?? []).length);
            }
        });
        return "null";
    `);

    // The restart: the tool, run again, waits before it asks.
    writeFileSync(hold, "");
    await app.close();
    handler = (_request, response) => {
        response.writeHead(503).end();
    };
    server.closeAllConnections();
    await see(`return JSON.stringify(${store}.store.state.connection === "closed")`, "the page lost the server");
    app = await openApp(model, dataDir);
    serve();

    // The new server's first view of the session: no card in it, the tool not asking yet.
    await see(
        `return JSON.stringify(${store}.store.state.connection !== "closed" && window.heard.length > 0 && ${store}.store.state.view.conversation?.id === ${id} && (${store}.store.state.view.approvals ?? []).length === 0 && ${card} === null)`,
        "the new server's view, with no card",
        20_000,
    );
    assert.equal(app.approvals.forConversation(id).length, 0, "the tool has not asked again yet");
    // A while with that view, as a slow tool would take.
    await new Promise((resolve) => setTimeout(resolve, 500));

    // The tool asks again: the same ask.
    rmSync(hold);
    await until(() => app.approvals.forConversation(id).length === 1, "the tool asks again", 20_000);
    const [again] = app.approvals.forConversation(id);

    assert.equal(again!.id, asked!.id);
    assert.equal(again!.callId, asked!.callId);
    await see(`return JSON.stringify(${card} !== null)`, "the card again");
    assert.deepEqual(await shown(), ["ann", ""], "what was typed is back, the secret is not");

    // Sent: the tool has its answer, and what was kept goes.
    await page.type({ selector: "form.approval.ask input[name=password]" }, "hunter2");
    await page.click({ selector: "form.approval.ask button[type=submit]" });
    await see(`return JSON.stringify(${card} === null)`, "the card gone once sent");
    assert.equal(await saved(), null, "sent: nothing kept");
    assert.ok(!existsSync(hold));
});
