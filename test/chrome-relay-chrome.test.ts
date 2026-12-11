// The Chrome relay in a real Chrome (PP-636): Chromium with a profile of its own and pi-phone's extension loaded from
// `native/chrome-relay/` (`--load-extension`, as a person's Load unpacked), the relay host started as the machine tool's
// wrapper starts it (`~/.pi/mobile/tools/bin/pi-relay-host` in the test's own home), and pi-phone's app as Pi uses it:
// browser_relay after the owner's card for the tab in front, browser_snapshot and browser_screenshot there, a tab render
// (`renderInTabs`) over the relay, and browser_detach, after which no debugger is left on any tab.
//
// Branded Chrome no longer loads an extension from the command line (Chrome 137 and later), so this needs a Chromium:
// PI_RELAY_CHROMIUM, or Playwright's (`chromium-*` under PLAYWRIGHT_BROWSERS_PATH, else `~/.cache/ms-playwright` of HOME
// and of the user's own home: a run with a temporary HOME still finds it). Its DevTools port is the test's observer only
// (which tabs a debugger is attached to); the relay never uses it. Port 47913 (the extension's) must be free here.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createServer as netServer } from "node:net";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Cdp } from "../src/server/browser/cdp.ts";
import { RelayEngine, RelayHost } from "../src/server/browser/relay-engine.ts";
import { EXTENSION_ID } from "../native/chrome-relay-host/relay-host.mjs";
import { renderRequest } from "../src/server/screenshots.ts";
import { renderInTabs } from "../src/server/tab-render.ts";

const REPO = new URL("..", import.meta.url).pathname;

/** A Chromium that loads an extension from the command line. */
const chromium = (() => {
    if (process.env.PI_RELAY_CHROMIUM !== undefined) {
        return process.env.PI_RELAY_CHROMIUM;
    }

    // The tests run with a temporary HOME: the user's own home (from the system, not HOME) is looked in too.
    const caches = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), ".cache/ms-playwright"), join(userInfo().homedir, ".cache/ms-playwright")];

    for (const cache of caches) {
        if (cache === undefined || !existsSync(cache)) {
            continue;
        }

        for (const dir of readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort().reverse()) {
            for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
                if (existsSync(join(cache, dir, sub))) {
                    return join(cache, dir, sub);
                }
            }
        }
    }

    return undefined;
})();

const portFree = await new Promise<boolean>((resolve) => {
    const probe = netServer();

    probe.once("error", () => resolve(false));
    probe.listen(47913, "127.0.0.1", () => probe.close(() => resolve(true)));
});
const skip = chromium === undefined ? "no Chromium that loads an extension (Playwright's, or PI_RELAY_CHROMIUM)" : !portFree ? "port 47913 is in use here" : false;

const PAGES: Record<string, string> = {
    "/shop": `<!doctype html><title>Shop</title><h1>Your cart</h1><p>2 items, 39 euros</p><button>Check out</button>`,
    "/page": `<!doctype html><title>Pi's page</title><main><h1>Opened by Pi</h1><p>Rendered over the relay.</p></main>`,
};

const calls: Record<string, [string, Record<string, unknown>]> = {};
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    for (const [ask, [tool, args]] of Object.entries(calls)) {
        if (role === "user" && text.endsWith(ask)) {
            return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
        }
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `told: ${text}` : "ok")]);
};

let app: App | undefined;
let server: Server | undefined;
let browser: ChildProcess | undefined;
let devtools = 0;
const home = mkdtempSync(join(tmpdir(), "pi-relay-home-"));
const profile = join(home, "person-chrome");
let pageBase = "";

/** The machine's side: its scripts run here with the test's home, and the relay host as its wrapper starts it. */
const access = {
    name: "devbox",
    home,
    run: (script: string) =>
        new Promise<{ code: number; out: string }>((resolve) => {
            const child = spawn("sh", ["-c", script], { env: { ...process.env, HOME: home } });
            let out = "";

            child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
            child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
            child.on("close", (code) => resolve({ code: code ?? 1, out }));
        }),
    writeFile: async () => {},
    forward: async (remote: number) => ({ port: remote, close: () => {} }),
    launch: (command: string, onOutput: (text: string) => void) => {
        const child = spawn("sh", ["-c", command], { env: { ...process.env, HOME: home } });
        let out = "";

        child.stdout.on("data", (chunk: Buffer) => {
            out += chunk.toString();
            onOutput(chunk.toString());
        });
        child.stderr.on("data", (chunk: Buffer) => {
            out += chunk.toString();
            onOutput(chunk.toString());
        });

        return { ended: new Promise<{ code: number; out: string }>((resolve) => child.on("close", (code) => resolve({ code: code ?? 1, out }))), stop: () => child.kill() };
    },
};

/** Evidence for docs/chrome-relay/ when PI_RELAY_EVIDENCE names a folder. */
function evidence(name: string, bytes: Buffer): void {
    if (process.env.PI_RELAY_EVIDENCE !== undefined && bytes.length > 0) {
        mkdirSync(process.env.PI_RELAY_EVIDENCE, { recursive: true });
        writeFileSync(join(process.env.PI_RELAY_EVIDENCE, name), bytes);
    }
}

/** Which of Chrome's pages a debugger is attached to now, as Chrome's own DevTools list says (the observer). */
async function attachedPages(port = devtools): Promise<{ url: string; attached: boolean }[]> {
    const observer = await Cdp.connect({ url: JSON.parse(await (await fetch(`http://127.0.0.1:${port}/json/version`)).text()).webSocketDebuggerUrl as string });

    try {
        const { targetInfos } = await observer.send<{ targetInfos: { type: string; url: string; attached: boolean }[] }>("Target.getTargets");

        // Web pages: the extension's own popup, which the observer reads, is no tab of the person's.
        return targetInfos.filter((each) => each.type === "page" && /^(https?:|about:)/.test(each.url)).map((each) => ({ url: each.url, attached: each.attached }));
    } finally {
        observer.close();
    }
}

before(async () => {
    if (skip !== false) {
        return;
    }

    server = createServer((request, response) => {
        const page = PAGES[request.url ?? "/"];

        response.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
        response.end(page ?? "not here");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    pageBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    // The machine tool's wrapper, as installScript writes it, running the host from this checkout with this Node.
    const bin = join(home, ".pi/mobile/tools/bin");

    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pi-relay-host"), `#!/bin/sh\n# pi-phone-tool relay 1.1.0\nexec '${process.execPath}' '${join(REPO, "native/chrome-relay-host/relay-host.mjs")}' "$@"\n`);
    chmodSync(join(bin, "pi-relay-host"), 0o755);

    // The person's Chrome: a profile of its own, pi-phone's extension loaded unpacked, the shop open in front.
    mkdirSync(profile);
    devtools = await new Promise<number>((resolve) => {
        const probe = netServer();

        probe.listen(0, "127.0.0.1", () => {
            const { port } = probe.address() as { port: number };

            probe.close(() => resolve(port));
        });
    });
    browser = spawn(
        chromium!,
        [
            "--headless=new",
            "--no-sandbox",
            "--no-first-run",
            `--user-data-dir=${profile}`,
            `--load-extension=${join(REPO, "native/chrome-relay")}`,
            `--disable-extensions-except=${join(REPO, "native/chrome-relay")}`,
            // A fixed port: port 0 alone makes navigator.webdriver true (docs/stealth/real-chrome.md).
            `--remote-debugging-port=${devtools}`,
            `${pageBase}/shop`,
        ],
        { stdio: "ignore" },
    );
    await until(async () => (await fetch(`http://127.0.0.1:${devtools}/json/version`).then((answer) => answer.ok).catch(() => false)), "Chrome's DevTools port", 20_000);

    app = await openApp(scriptedModel(route), join(root, "chrome-relay-chrome"), undefined, {
        browserMachines: {
            list: () => [{ id: "m1", name: "devbox", connected: true, platform: "linux", relay: "1.1.0" }],
            access: () => access,
        },
    });
    app.setBrowserRelay(owner(app), true);
});

/** A second Chrome profile (PP-642): a Chromium of its own profile folder, the extension loaded there too. */
let second: ChildProcess | undefined;

after(async () => {
    await app?.close();
    server?.close();
    browser?.kill();
    second?.kill();
    cleanUp();
});

async function turn(id: number, text: string, answer?: (card: ReturnType<App["approvals"]["all"]>[number]) => Promise<unknown>) {
    const { submissionId } = await app!.commands.submit(id as never, owner(app!), { text, requestId: crypto.randomUUID() });
    let card: ReturnType<App["approvals"]["all"]>[number] | undefined;

    if (answer !== undefined) {
        await until(() => app!.approvals.forConversation(id as never).length > 0, "the card", 60_000);
        card = app!.approvals.forConversation(id as never)[0]!;
        await answer(card);
    }

    await (await app!.harness.submission(submissionId, context))!.wait(context);

    return { said: (await modelTexts(app!, id as never)).at(-1)!, card };
}

test("in a real Chrome with the extension loaded: browser_relay after the card for the tab in front, browser_snapshot and browser_screenshot there, and detach leaves no debugger (PP-636)", { skip, timeout: 180_000 }, async () => {
    const id = await newSession(app!);

    // No debugger anywhere before Pi uses a tab: the tabs are announced only.
    assert.ok((await attachedPages()).every((each) => !each.attached));

    calls["use my chrome"] = ["browser_relay", { machine: "devbox" }];
    const used = await turn(id, "use my chrome", (card) => app!.answerApproval(card.id, true, owner(app!)));

    assert.match(used.card?.subject ?? "", new RegExp(`Let Pi's browser use your Chrome on devbox\\nMachine: devbox\\nBrowser: Chrome/[\\d.]+ \\(pi-phone's relay extension\\)\\nProfile: Profile [0-9A-F]{4}\\nTab: Shop — ${pageBase.replace(/[.]/g, "\\.")}/shop, and those Pi opens there`));
    assert.match(used.said, /uses your Chrome on devbox through the relay/);
    assert.ok((await attachedPages()).every((each) => !each.attached), "the card attaches no debugger yet");

    calls["read it"] = ["browser_snapshot", {}];
    const read = (await turn(id, "read it")).said;

    assert.match(read, /Your cart/);
    assert.match(read, /2 items, 39 euros/);
    assert.match(read, /button \\"Check out\\"/);
    assert.deepEqual(
        (await attachedPages()).filter((each) => each.attached).map((each) => each.url),
        [`${pageBase}/shop`],
        "the debugger on the tab given, at its first command, and on no other",
    );

    calls["look"] = ["browser_screenshot", {}];
    const looked = await turn(id, "look");

    assert.match(looked.said, /Shop — http:\/\/127\.0\.0\.1:\d+\/shop[\s\S]*As Pi's browser shows it/);

    const view = await (await app!.harness.conversation(id as never, context))!.context(context);
    // Pictures kept as files come back as the model gets them (PP-587).
    const messages = (await app!.media.hydrate(view.messages)) ?? view.messages;
    const images = messages.flatMap((message) => (Array.isArray(message.content) ? (message.content as { type: string }[]) : [])).filter((part) => part.type === "image");

    assert.ok(images.length > 0, `browser_screenshot gave a picture: ${looked.said}`);
    evidence("relay-screenshot.jpg", Buffer.from((images.at(-1) as unknown as { data: string }).data, "base64"));

    calls["status"] = ["browser_relay", { machine: "devbox", op: "status" }];
    const status = (await turn(id, "status")).said;

    assert.match(status, /Its host runs \(port 47913 on 127\.0\.0\.1 there/);
    assert.match(status, /the extension is connected \(Chrome\/[\d.]+\)/);
    assert.match(status, new RegExp(`Session ${id} uses it`));
    assert.match(status, new RegExp(`\\d\\d:\\d\\d:\\d\\d session ${id} \\\\"Profile [0-9A-F]{4}\\\\" [0-9A-F]{16} Page\\.captureScreenshot`), "the audit: when, who, which profile, which tab, which method");
    evidence("relay-status.txt", Buffer.from(status));

    calls["let go"] = ["browser_detach", {}];
    assert.match((await turn(id, "let go")).said, /every tab there is the person's again, and the relay stopped/);
    await until(async () => (await attachedPages()).every((each) => !each.attached), "no debugger left", 10_000);

    // The person's tab is open still, as it was.
    assert.ok((await attachedPages()).some((each) => each.url === `${pageBase}/shop`));
});

test("a tab render (renderInTabs) over the relay: a tab of Pi's own, drawn and closed, its debugger gone with it (PP-636)", { skip, timeout: 120_000 }, async () => {
    // The host the app stopped has let go of its port.
    await until(
        () =>
            new Promise<boolean>((resolve) => {
                const probe = netServer();

                probe.once("error", () => resolve(false));
                probe.listen(47913, "127.0.0.1", () => probe.close(() => resolve(true)));
            }),
        "port 47913 free again",
        10_000,
    );

    const host = await RelayHost.start({ ...access, windows: false }, () => {});

    try {
        const extension = await host.extensionReady();
        const owners = new Map<string, number | undefined>();
        const engine = new RelayEngine(
            {
                own: false,
                name: "devbox",
                home,
                writeFile: async () => {},
                forward: { port: host.port, close: () => {} },
                endpoint: { cdp: host.cdp, id: extension.instance ?? "x", browser: extension.browser ?? "Chrome", userAgent: "", headless: false },
                remotePort: host.port,
                label: "Your Chrome (relay)",
                session: 1,
                owners: { owner: (_p, tab) => owners.get(tab), set: (_p, tab, session) => void owners.set(tab, session), keepOnly: () => {} },
                ownerKey: "relay:m1:x",
            },
            host,
        );
        const before = (await attachedPages()).length;

        // What a page of Pi's tab there sees: the person's Chrome as it is (no automation flag, no Runtime domain).
        const tab = await engine.newTab();
        const page = await engine.connect(tab);

        await page.send("Page.navigate", { url: `${pageBase}/page` });
        await new Promise((resolve) => setTimeout(resolve, 500));

        const seen = JSON.parse(
            (
                await page.send<{ result: { value: string } }>("Runtime.evaluate", {
                    expression: "JSON.stringify({ webdriver: navigator.webdriver, userAgent: navigator.userAgent, plugins: navigator.plugins.length, languages: navigator.languages, visibility: document.visibilityState })",
                    returnByValue: true,
                })
            ).result.value,
        ) as { webdriver: boolean };

        assert.equal(seen.webdriver, false, "navigator.webdriver stays false while the relay debugs the tab");
        evidence("relay-page-sees.json", Buffer.from(JSON.stringify(seen, null, 2)));
        page.close();
        await engine.closeTab(tab);

        const shots = await renderInTabs(engine, renderRequest(`${pageBase}/page`, { widths: [390], fullPage: false, settleMs: 300 }));

        assert.equal(shots.length, 1);
        assert.ok((shots[0]!.parts[0]?.length ?? 0) > 1000, "a JPEG came back");
        assert.equal(shots[0]!.parts[0]![0], 0xff, "a JPEG");
        assert.equal(shots[0]!.width, 390);
        await until(async () => (await attachedPages()).length === before && (await attachedPages()).every((each) => !each.attached), "its tab closed, no debugger left", 10_000);
        engine.release();
    } finally {
        host.stop("test done");
    }
});

test("Stop in the extension's popup takes the tab back from Pi: the debugger goes, pi-phone hears it, and Pi's next action is refused with why (PP-636)", { skip, timeout: 180_000 }, async () => {
    const id = await newSession(app!);

    calls["use it again"] = ["browser_relay", { machine: "devbox" }];
    assert.match((await turn(id, "use it again", (card) => app!.answerApproval(card.id, true, owner(app!)))).said, /uses your Chrome on devbox/);
    calls["read again"] = ["browser_snapshot", {}];
    assert.match((await turn(id, "read again")).said, /Your cart/);
    assert.ok((await attachedPages()).some((each) => each.attached));

    // The person opens the extension's popup (here as a tab, through the observer) and presses Stop.
    const observer = await Cdp.connect({ url: JSON.parse(await (await fetch(`http://127.0.0.1:${devtools}/json/version`)).text()).webSocketDebuggerUrl as string });

    try {
        const { targetId } = await observer.send<{ targetId: string }>("Target.createTarget", { url: `chrome-extension://${EXTENSION_ID}/popup.html` });
        const popup = await observer.attach(targetId);
        const read = async () => (await popup.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "document.body.innerText", returnByValue: true })).result.value;

        await until(async () => /Connected to pi-phone/.test(await read()), "the popup says connected", 10_000);
        assert.match(await read(), new RegExp(`Connected to pi-phone \\(session ${id}\\)[\\s\\S]*Stop: take every tab back from Pi[\\s\\S]*Pi's tabs\\n● Shop[\\s\\S]*Recent commands`));

        // As its popup shows it: 344 CSS pixels wide (320 and its padding), as tall as it is.
        const picture = async () => {
            await popup.send("Emulation.setDeviceMetricsOverride", { width: 344, height: 640, deviceScaleFactor: 1, mobile: false });
            await new Promise((resolve) => setTimeout(resolve, 300));

            return Buffer.from((await popup.send<{ data: string }>("Page.captureScreenshot", { format: "png" })).data, "base64");
        };

        evidence("popup-connected.png", await picture());
        await popup.send("Runtime.evaluate", { expression: "document.getElementById('stop').click()" });
        await until(async () => /Stopped: Pi has no tab here until you resume/.test(await read()), "the popup says stopped", 10_000);
        evidence("popup-stopped.png", await picture());

        await until(async () => (await attachedPages()).every((each) => !each.attached), "no debugger after Stop", 10_000);
        await until(() => app!.relayStatus("devbox").extension?.stopped === true || !app!.relayStatus("devbox").running, "pi-phone hears Stop", 10_000);

        calls["read once more"] = ["browser_snapshot", {}];
        assert.match((await turn(id, "read once more")).said, /stopped Pi in their Chrome|relay's Stop|no longer uses that Chrome|not Pi's/);

        // Resume: the person's choice again; it connects when pi-phone runs the relay.
        await popup.send("Runtime.evaluate", { expression: "document.getElementById('resume').click()" });
        await until(async () => !/Stopped/.test(await read()), "resumed", 10_000);
        await observer.send("Target.closeTarget", { targetId });
    } finally {
        observer.close();
    }

    calls["let go again"] = ["browser_detach", {}];
    await turn(id, "let go again");
});

/** The extension's popup in a Chrome, opened as a tab through that Chrome's observer: its text, and a script run there. */
async function popupOf(port: number) {
    const observer = await Cdp.connect({ url: JSON.parse(await (await fetch(`http://127.0.0.1:${port}/json/version`)).text()).webSocketDebuggerUrl as string });
    const { targetId } = await observer.send<{ targetId: string }>("Target.createTarget", { url: `chrome-extension://${EXTENSION_ID}/popup.html` });
    const popup = await observer.attach(targetId);
    const run = async (expression: string) => {
        const answer = await popup.send<{ result: { value: string }; exceptionDetails?: { exception?: { description?: string }; text: string } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });

        if (answer.exceptionDetails !== undefined) {
            throw new Error(`The popup's script failed: ${answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text}`);
        }

        return answer.result.value;
    };

    // The tab opens blank, then loads the popup: wait for its state line.
    await until(async () => ((await run("document.getElementById('state')?.textContent ?? '…'").catch(() => "…")) as string) !== "…", "the popup's state", 10_000);

    return {
        text: () => run("document.body.innerText"),
        run,
        close: async () => {
            await observer.send("Target.closeTarget", { targetId });
            observer.close();
        },
    };
}

test("two Chrome profiles with the extension, both connected at once (no 409): named in their popups, the card asks which, and Pi gets the chosen profile's tab, not the other's (PP-642)", { skip, timeout: 180_000 }, async () => {
    // The second profile: a profile folder of its own (as Chrome's profiles are: their own storage), Pi's page in front.
    const devtools2 = await new Promise<number>((resolve) => {
        const probe = netServer();

        probe.listen(0, "127.0.0.1", () => {
            const { port } = probe.address() as { port: number };

            probe.close(() => resolve(port));
        });
    });
    const profile2 = join(home, "person-chrome-2");

    mkdirSync(profile2);
    second = spawn(
        chromium!,
        [
            "--headless=new",
            "--no-sandbox",
            "--no-first-run",
            `--user-data-dir=${profile2}`,
            `--load-extension=${join(REPO, "native/chrome-relay")}`,
            `--disable-extensions-except=${join(REPO, "native/chrome-relay")}`,
            `--remote-debugging-port=${devtools2}`,
            `${pageBase}/page`,
        ],
        { stdio: "ignore" },
    );
    await until(async () => (await fetch(`http://127.0.0.1:${devtools2}/json/version`).then((answer) => answer.ok).catch(() => false)), "the second Chrome's DevTools port", 20_000);

    // The person names each profile in its popup (Profile name, Save): kept in that profile.
    for (const [port, name] of [
        [devtools, "Shopping"],
        [devtools2, "Pi work"],
    ] as const) {
        const popup = await popupOf(port);

        const typed = await popup.run(
            `(() => { const field = document.getElementById('name'); field.value = ${JSON.stringify(name)}; field.dispatchEvent(new Event('input')); document.getElementById('save').click(); return field.value; })()`,
        );

        assert.equal(typed, name);
        let saved = "";

        await until(
            async () => (saved = String(await popup.run("chrome.runtime.sendMessage({ type: 'status' }).then((status) => status.label ?? JSON.stringify(status))").catch((error: unknown) => String(error)))) === name,
            `the name saved (${name})`,
            10_000,
        ).catch((error: Error) => {
            throw new Error(`${error.message}: the popup says ${saved}`);
        });
        await popup.close();
    }

    const id = await newSession(app!);

    calls["use a profile"] = ["browser_relay", { machine: "devbox" }];

    const used = await turn(id, "use a profile", async (card) => {
        const form = card.form as { type: string; profiles: { id: string; label: string; front: { title: string; url: string } | null }[] } | undefined;

        assert.equal(form?.type, "relay-profile", `the card: ${card.subject}`);
        assert.deepEqual(form!.profiles.map((each) => [each.label, each.front?.title, each.front?.url]).sort(), [
            ["Pi work", "Pi's page", `${pageBase}/page`],
            ["Shopping", "Shop", `${pageBase}/shop`],
        ]);
        assert.equal(app!.relayStatus("devbox").extension?.profiles?.length, 2, "both profiles connected at once: none was refused");
        evidence("profiles-card.txt", Buffer.from(card.subject));
        await app!.answerApproval(card.id, true, owner(app!), false, { profile: form!.profiles.find((each) => each.label === "Pi work")!.id });
    });

    assert.match(used.said, /uses your Chrome on devbox through the relay, in the profile \\"Pi work\\"/);

    // Pi reads the chosen profile's tab, and only that Chrome's debugger is on.
    calls["read the page"] = ["browser_snapshot", {}];
    assert.match((await turn(id, "read the page")).said, /Opened by Pi[\s\S]*Rendered over the relay/);
    assert.deepEqual(
        (await attachedPages(devtools2)).filter((each) => each.attached).map((each) => each.url),
        [`${pageBase}/page`],
    );
    assert.ok((await attachedPages()).every((each) => !each.attached), "the other profile's tabs are untouched");

    // Each popup says where it stands.
    const chosenPopup = await popupOf(devtools2);
    const otherPopup = await popupOf(devtools);

    await until(async () => /Pi uses this profile, Pi work/.test(await chosenPopup.text()), "the chosen profile's popup", 10_000);
    await until(async () => /Pi uses another profile, Pi work \(session \d+\), not this one/.test(await otherPopup.text()), "the other profile's popup", 10_000);
    assert.match(await chosenPopup.text(), new RegExp(`Connected to pi-phone \\(session ${id}\\)`));
    evidence("popup-chosen.txt", Buffer.from(await chosenPopup.text()));
    evidence("popup-other.txt", Buffer.from(await otherPopup.text()));
    await chosenPopup.close();
    await otherPopup.close();

    calls["profiles status"] = ["browser_relay", { machine: "devbox", op: "status" }];

    const status = (await turn(id, "profiles status")).said;

    assert.match(status, /Chrome profiles connected \(2\):/);
    assert.match(status, new RegExp(`Session ${id} uses it, in the profile \\\\"Pi work\\\\"`));
    assert.match(status, new RegExp(`session ${id} \\\\"Pi work\\\\" [0-9A-F]{16} \\w+\\.\\w+`), "the audit names the profile");
    evidence("profiles-status.txt", Buffer.from(status));

    calls["let go of it"] = ["browser_detach", {}];
    assert.match((await turn(id, "let go of it")).said, /the relay stopped/);
    await until(async () => (await attachedPages(devtools2)).every((each) => !each.attached), "no debugger left", 10_000);
});
