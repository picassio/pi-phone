// What the drop-in API gained for the Grid (PP-706), in a real browser: a bare page opened with props (`pocket.openPage`
// with props, `bare: true`), a session menu row that is also on each session of Running now (`running: true`), what moves
// on the app's clock (`pocket.tick`: only in view, never with reduced motion), the server's clock and a session's
// unseen mark (`pocket.serverNow`, `pocket.unseen`), and Running now opened from a drop-in (`pocket.showRunning`). On the
// server, the same drop-in lists sessions, hears them change and keeps data for each person.
import { type App, cleanUp, cleanUpAll, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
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
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("work a while")) {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 30" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("done")]);
};

/** The server part: its sessions for whoever asks, each person's own data, and changes sent on as they come. */
const LANES_TS = `/** Lanes: a test drop-in for the Grid's API. */
export const pocketApi = 2;
export default (host, web) => {
    web.client("lanes.js");
    web.route("GET", "sessions", (request) => ({ sessions: host.sessions.list({ person: request.user.id }, {}) }));
    web.route("POST", "keep", (request) => { host.data.set(request.user.id, "kept", request.body.value); return { ok: true }; });
    web.route("GET", "kept", (request) => ({ value: host.data.get(request.user.id, "kept") ?? null }));
    // Each person who opens it hears the changes among their own sessions, once.
    const watching = new Map();
    web.route("POST", "watch", (request) => {
        const person = request.user.id;
        if (!watching.has(person)) {
            watching.set(person, host.sessions.on({ person }, "changed", (entry) => web.send("changed", { id: entry.id, state: entry.state }, { to: person })));
        }
        return { ok: true };
    });
    web.onDispose(() => { for (const stop of watching.values()) stop(); });
};
`;

/** The browser part: a bare page that shows its props, moving dots, and a row on Running now's sessions. */
const LANES_JS = `export const pocketApi = 2;
export default (pocket) => {
    const { html, useState, useEffect } = pocket;
    function Lanes({ focus, close }) {
        const [sessions, setSessions] = useState([]);
        useEffect(() => { pocket.api("sessions").then((answer) => setSessions(answer.sessions)); pocket.api("watch", {}); }, []);
        useEffect(() => pocket.on("changed", (change) => (globalThis.lanesChanges = [...(globalThis.lanesChanges ?? []), change])), []);
        return html\`<div class="lanes" data-focus=\${String(focus ?? "")}>
            <button class="lanes-close" onClick=\${close}>Close</button>
            \${sessions.map((each) => html\`<span key=\${each.id} class="lane-dot" data-id=\${each.id} data-unseen=\${String(pocket.unseen(each.id))}>\${each.title} \${each.state}</span>\`)}
        </div>\`;
    }
    pocket.page({ id: "main", title: "Lanes", component: Lanes, bare: true, swipe: false });
    pocket.sessionMenu({ id: "see", label: "See on the lanes", icon: "grid", running: true, run: (id) => pocket.openPage("main", { focus: id }) });
    pocket.tick({ selector: ".lane-dot", variables: ["--lane-x"], set: (seconds) => ({ "--lane-x": (seconds * 10) % 100, "--not-mine": 1 }) });
    globalThis.lanesPocket = pocket;
};
`;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let busy: ConversationId;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);

before(async () => {
    if (real.skip) {
        return;
    }

    const dropIns = join(root, "data", "extensions");

    mkdirSync(dropIns, { recursive: true });
    writeFileSync(join(dropIns, "lanes.ts"), LANES_TS);
    writeFileSync(join(dropIns, "lanes.js"), LANES_JS);
    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "lanes.ts", true);
    busy = await newSession(app);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "drop-in-api-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify(globalThis.lanesPocket !== undefined)`, "the drop-in loaded", 20_000);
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

test("a session at work in Running now has the drop-in's button, which opens its bare page with props", real, async () => {
    await app.commands.submit(busy, owner(app), { text: "work a while", requestId: "work" });
    await until(() => app.isBusy(busy), "at work");
    await page.evaluate(`globalThis.lanesPocket.showRunning(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-part="running-session"][data-session="${busy}"] [data-part="running-ext-action"]') !== null)`, "the button on its row", 20_000);
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="running-ext-action"]').getAttribute("aria-label"))`), `See on the lanes: ${app.sessionMeta(busy)?.title ?? "New session"}`);
    await page.evaluate(`document.querySelector('[data-part="running-ext-action"]').click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector(".lanes")?.dataset.focus === "${busy}")`, "the page, with its props");
    // Bare: no app header over it, its own close.
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="extension-page"] .board-head') === null && document.querySelector('[data-part="extension-page"]').classList.contains("bare"))`), true);
    await see(`return JSON.stringify(document.querySelectorAll(".lane-dot").length > 0)`, "its sessions, from host.sessions.list");
    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector('.lane-dot[data-id="${busy}"]').textContent)`), /working/);
});

test("what moves goes on the app's clock: its own variables only, and none with reduced motion", real, async () => {
    await see(`return JSON.stringify(document.querySelector(".lane-dot").style.getPropertyValue("--lane-x") !== "")`, "a dot moves");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector(".lane-dot").style.getPropertyValue("--not-mine"))`), "", "a variable it did not name is not set");
    assert.ok((await inPage<string[]>(`return JSON.stringify(window.piTicker().inView)`)).some((name) => name.startsWith("lanes:")));
    await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await see(`return JSON.stringify(document.querySelector(".lane-dot").style.getPropertyValue("--lane-x") === "")`, "still with reduced motion");
    await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    assert.match(await inPage<string>(`try { globalThis.lanesPocket.tick({ selector: "", variables: [], set: 1 }); return JSON.stringify("no error"); } catch (error) { return JSON.stringify(error.message); }`), /pocket\.tick: give it/);
});

test("the server's clock and a session's unseen mark; changes heard on the server; data kept for each person", real, async () => {
    const offset = await inPage<number>(`return JSON.stringify(Math.abs(globalThis.lanesPocket.serverNow() - Date.now()))`);

    assert.ok(offset < 5_000);
    assert.equal(await inPage<boolean>(`return JSON.stringify(typeof globalThis.lanesPocket.unseen(${busy}) === "boolean")`), true);
    await see(`return JSON.stringify((globalThis.lanesChanges ?? []).some((change) => change.id === ${busy}))`, "a change heard", 40_000);
    await page.evaluate(`await globalThis.lanesPocket.api("keep", { value: { s1: { x: 20, y: 40 } } }); return "true";`);
    assert.deepEqual(await inPage<unknown>(`return JSON.stringify((await globalThis.lanesPocket.api("kept")).value)`), { s1: { x: 20, y: 40 } });
});
