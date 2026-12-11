// The Chrome relay with several Chrome profiles (PP-642) in a real browser at 390, 1280 and 1920 px: browser_relay's
// card that asks the owner which profile Pi may use (each named, with its Chrome and its tab in front; Use this
// profile only once one is chosen, and its answer names it), and Settings › Machines › Chrome relay listing the profiles
// connected, with a host on loopback and two profiles' extensions (fake Chromes behind them). Nothing in them runs past
// the screen; their text keeps its contrast and size, their controls a 40 px tap on a phone. With PHONE_SHOTS,
// screenshots and the layout check's report go there.
import { type App, cleanUp, cleanUpAll, context, newSession, openApp, owner, root, scriptedModel } from "./helpers.ts";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as netServer } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import WebSocket from "ws";
import { createRelay } from "../native/chrome-relay/relay.js";
import { EXTENSION_ID, startHost } from "../native/chrome-relay-host/relay-host.mjs";
import type { ApprovalAnswer, RelayProfileForm } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";
import { describeLayout, layoutCheck, parseLayout } from "../src/server/layout-check.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
const LARGE = { width: 1920, height: 1080, scale: 1, mobile: false };
const WIDTHS = [
    [VIEWPORTS.mobile, "390"],
    [VIEWPORTS.desktop, "1280"],
    [LARGE, "1920"],
] as const;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;
let laptop = "";
let host: Awaited<ReturnType<typeof startHost>> | undefined;
let cards = 0;
const relays: { stop(): Promise<void>; resume(): Promise<void> }[] = [];

/** A Chrome profile's APIs as the extension uses them, in memory: its tabs (one in front), storage, badge, debugger. */
function fakeChrome(tabs: { id: number; url: string; title: string; active: boolean; windowId: number }[]) {
    const area = (store: Record<string, unknown>) => ({
        get: async (keys: string[]) => Object.fromEntries(keys.filter((key) => key in store).map((key) => [key, structuredClone(store[key])])),
        set: async (values: Record<string, unknown>) => void Object.assign(store, structuredClone(values)),
    });

    return {
        storage: { session: area({}), local: area({}) },
        tabs: {
            query: async (filter: { active?: boolean }) => tabs.filter((tab) => filter.active !== true || tab.active),
            get: async (id: number) => tabs.find((each) => each.id === id)!,
        },
        action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
        debugger: { attach: async () => {}, detach: async () => {}, sendCommand: async () => ({}) },
    };
}

before(async () => {
    if (real.skip) {
        return;
    }

    const port = await new Promise<number>((resolve) => {
        const probe = netServer();

        probe.listen(0, "127.0.0.1", () => {
            const { port: free } = probe.address() as { port: number };

            probe.close(() => resolve(free));
        });
    });
    const socket = class extends WebSocket {
        constructor(url: string) {
            super(url, { origin: `chrome-extension://${EXTENSION_ID}` });
        }
    };
    const profile = (label: string, title: string, url: string) => {
        const relay = createRelay({ chrome: fakeChrome([{ id: 1, url, title, active: true, windowId: 1 }]), WebSocket: socket, fetch: (to: string, init: RequestInit) => fetch(to, init), userAgent: "Chrome/158.0.7339.81", port });

        relays.push(relay);
        void relay.setLabel(label);

        return relay;
    };
    const work = profile("Work (Dataweavers)", "Sprint board · Azure DevOps", "https://dev.azure.com/dataweavers/_sprints/taskboard/Team/2026-12");
    const personal = profile("Personal", "tinhte.vn", "https://tinhte.vn/");
    const access = {
        name: "laptop-01",
        home: "/home/me",
        run: async () => ({ code: 0, out: "" }),
        writeFile: async () => {},
        forward: async (remote: number) => ({ port: remote, close: () => {} }),
        launch: (_command: string, onOutput: (text: string) => void) => {
            let end: (value: { code: number; out: string }) => void = () => {};
            const ended = new Promise<{ code: number; out: string }>((resolve) => (end = resolve));

            void startHost({ port, log: () => {} }).then((started) => {
                host = started;
                onOutput(`${JSON.stringify({ port: started.port, token: started.token })}\n`);
                void started.closed.then(() => end({ code: 0, out: "" }));
                void work.connect().then(() => personal.connect());
            });

            return { ended, stop: () => host?.stop() };
        },
    };

    app = await openApp(scriptedModel(() => fauxAssistantMessage([fauxText("ok")])), join(root, "relay-profiles-ui"), undefined, {
        browserMachines: {
            list: () => [{ id: laptop, name: "laptop-01", connected: true, platform: "linux", relay: "1.1.0" }],
            access: () => access as never,
        },
    });

    // The machine in Settings › Machines: connected, the relay tool installed.
    const key = await app.sshKeys.generate("relay-profiles-ui");

    laptop = app.machines.add({ name: "laptop-01", address: "me@laptop", keyId: key.id }).id;
    Object.assign(app.machines.get(laptop), {
        hostKey: "SHA256:test (ED25519)",
        remote: { platform: "linux", arch: "x64", home: "/home/me" },
        daemon: "1.0.0",
        connectedAt: Date.now(),
        tools: { relay: "1.1.0" },
    });
    app.setBrowserRelay(owner(app), true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "relay-profiles-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    session = await newSession(app);
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => host?.stop(),
        () => cleanUp(),
    ),
);

async function until(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> {
    const started = Date.now();

    while (!(await check())) {
        if (Date.now() - started > timeoutMs) {
            throw new Error(`Timed out waiting for ${what}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const present = (selector: string, what: string) => until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`), what);

const FORM: RelayProfileForm = {
    type: "relay-profile",
    machine: "m1",
    machineName: "laptop-01",
    tab: "active",
    profiles: [
        { id: "AAAA111122223333", label: "Work (Dataweavers)", browser: "Chrome/158.0.7339.81", stopped: false, legacy: false, front: { title: "Sprint board · Azure DevOps", url: "https://dev.azure.com/dataweavers/_sprints/taskboard/Team/2026-12" } },
        { id: "BBBB111122223333", label: "Personal", browser: "Chrome/158.0.7339.81", stopped: false, legacy: false, front: { title: "tinhte.vn", url: "https://tinhte.vn/" } },
        { id: "CCCC111122223333", label: "Profile CCCC", browser: "Chrome/158.0.7339.81", stopped: true, legacy: true, front: null },
    ],
};

/** browser_relay's card with three profiles, waiting in the session; the promise is its answer. */
function ask(): Promise<ApprovalAnswer> {
    cards += 1;

    return app.approvals.request(
        {
            id: `relay-profile-ui-${cards}`,
            conversationId: session,
            taskId: cards as never,
            callId: `call-${cards}`,
            tool: "browser_relay",
            subject: "Let Pi's browser use your Chrome on laptop-01: choose the profile",
            reason: "This is your own Chrome with your sign-ins: Pi acts as you on the tab it gets. Chrome shows its debugging bar on a tab while Pi uses it; Cancel there, or Stop in the extension, takes it back.",
            form: FORM,
            createdAt: Date.now(),
        },
        context,
    );
}

/** The layout check's report now; with PHONE_SHOTS, a picture and the report saved too. */
async function measure(name: string, width: number) {
    await new Promise((resolve) => setTimeout(resolve, 600));

    const report = parseLayout(JSON.parse(await page.evaluate(`return JSON.stringify(${layoutCheck(width)})`)), width);

    assert.ok(report !== undefined, "the layout check answered");

    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        writeFileSync(join(SHOTS, `${name}.layout.txt`), `${describeLayout(report)}\nRAW ${JSON.stringify(report.found)}\n`);
    }

    console.log(`layout ${name}: ${report.issues.length} issues; ${JSON.stringify(report.totals)}`);

    return report;
}

/** The kinds the ui-verify skill must bring to zero, of what is in `within`. */
async function mustFix(report: Awaited<ReturnType<typeof measure>>, within: string) {
    const kinds = report.found.filter((each) => ["cut", "covered", "contrast", "small-text", "emoji", "small-target", "spill"].includes(each.kind));
    const inside = await inPage<boolean[]>(
        `return JSON.stringify(${JSON.stringify(kinds.map((each) => each.what.split(" ")[0]))}.map((selector) => { try { return document.querySelector(${JSON.stringify(within)}).querySelector(selector) !== null; } catch { return true; } }))`,
    );

    return kinds.filter((_, index) => inside[index]);
}

for (const [viewport, label] of WIDTHS) {
    test(`at ${label} px: browser_relay's card names each Chrome profile with its tab in front; Use this profile waits for a choice and answers with it (PP-642)`, real, async () => {
        await page.setViewport(viewport);

        const answered = ask();

        await page.navigate(`${base}/s/${Number(session)}`);
        await present("[data-relay-profile]", "the card");

        const text = await inPage<string>(`return JSON.stringify(document.querySelector("[data-relay-profile]").innerText.trim().replace(/\\s+/g, " "))`);

        assert.match(text, /^Which Chrome profile on laptop-01 may Pi use\? This is your own Chrome/);
        assert.match(text, /Work \(Dataweavers\) · Chrome\/158\.0\.7339\.81 Tab in front: Sprint board · Azure DevOps — https:\/\/dev\.azure\.com\/dataweavers\/_sprints\/taskboard\/Team\/2026-12/);
        assert.match(text, /Personal · Chrome\/158\.0\.7339\.81 Tab in front: tinhte\.vn — https:\/\/tinhte\.vn\//);
        assert.match(text, /Profile CCCC · Chrome\/158\.0\.7339\.81 · stopped in its popup · an older extension No web page in front/);
        assert.match(text, /Deny Use this profile$/);

        const use = `[...document.querySelectorAll("[data-relay-profile] button")].find((each) => each.innerText.trim() === "Use this profile")`;

        assert.equal(await inPage<boolean>(`return JSON.stringify(${use}.disabled)`), true, "nothing chosen yet");
        assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelectorAll("[data-relay-profile] input[type=radio]")[2].disabled)`), true, "a stopped profile cannot be chosen");

        const report = await measure(`relay-profile-card-${label}`, viewport.width);

        assert.deepEqual(await mustFix(report, "[data-relay-profile]"), [], describeLayout(report));

        // The person taps Personal's row (its label), then Use this profile.
        await page.evaluate(`[...document.querySelectorAll("[data-relay-profile] label")][1].click(); return "true";`);
        await until(() => inPage<boolean>(`return JSON.stringify(!${use}.disabled)`), "Use this profile enabled");
        await page.evaluate(`${use}.click(); return "true";`);
        assert.deepEqual(await answered, { allow: true, by: owner(app).name, values: { profile: "BBBB111122223333" } });
    });

    test(`at ${label} px: Settings › Machines › Chrome relay lists the Chrome profiles connected (PP-642)`, real, async () => {
        await page.setViewport(viewport);

        if (app.relayStatus("laptop-01").extension?.profiles?.length !== 2) {
            await app.relayConnect("laptop-01");
            await until(() => app.relayStatus("laptop-01").extension?.profiles?.length === 2, "both profiles connected", 10_000);
        }

        await page.navigate(`${base}/?sheet=machines`);
        await present("[data-part=machine-relay-profiles]", "the profiles in the relay's row");
        await page.evaluate(`document.querySelector('[data-part=machine-relay]').scrollIntoView({ block: "center" }); return "true";`);

        const row = await inPage<string>(`return JSON.stringify(document.querySelector("[data-part=machine-relay]").innerText.replace(/\\s+/g, " "))`);

        assert.match(row, /Chrome relay · connected 2 Chrome profiles connected Work \(Dataweavers\) · Chrome\/158\.0\.7339\.81 Personal · Chrome\/158\.0\.7339\.81/);

        const report = await measure(`machines-relay-profiles-${label}`, viewport.width);

        assert.deepEqual(await mustFix(report, "[data-part=machine-relay]"), [], describeLayout(report));
    });
}
