// Stealth per session in the app (PP-665, the setting browser.sessionStealth): inherit (the default) follows
// browser.stealth, on and off are the session's own and its subagents'; each tab the session's browser makes and connects
// to is asked for with the session's stealth; a switch sets up again and reloads that session's tabs only (its
// subagents' too), never another session's; the owner's alone. The engine is a stand-in that records what it was asked
// (`browser-session-stealth.test.ts` tests what a real Chrome's page gets).
import { type App, cleanUp, context, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Cdp } from "../src/server/browser/cdp.ts";
import type { BrowserEngine } from "../src/server/browser/pi-browser.ts";
import { appSettings } from "../src/server/settings-registry.ts";
import { FakeCdp } from "./support/fake-cdp.ts";

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("start a stealth helper")) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "stealth-helper", message: "helper opens a page" } as never)], { stopReason: "toolUse" });
    }

    if (role === "user" && text.endsWith("helper opens a page")) {
        return fauxAssistantMessage([fauxToolCall("browser_open", { url: "https://helper.test/" } as never)], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `told: ${text}` : "ok")]);
};

/** The phone's browser, standing in: each tab made and each stealth asked for, with the session's stealth it came with. */
class RecordingEngine implements BrowserEngine {
    readonly label = "the fake phone";
    readonly popups = false;
    readonly asksWindows = false;
    readonly local = false;
    readonly actAsPhone = false;
    readonly reopensToResize = false;
    readonly cdp = new FakeCdp();
    readonly asked: { tab: string; on: boolean | undefined }[] = [];
    readonly made: { tab: string; stealth: boolean | undefined }[] = [];
    watchWindows = () => () => {};
    tabs = async () => [];
    newTab = async (_size?: { width: number; height: number }, options?: { stealth?: boolean }) => {
        const tab = this.cdp.add("about:blank", "");

        this.made.push({ tab, stealth: options?.stealth });

        return tab;
    };
    // What the session's browser asked for is kept; the stand-in's pages are set up without stealth either way.
    stealth = async (tab: string, on?: boolean) => {
        this.asked.push({ tab, on });

        return undefined;
    };
    connect = (id: string) => Cdp.connect({ url: `ws://127.0.0.1:${this.cdp.port}/devtools/page/${id}` });
    closeTab = async (id: string) => this.cdp.gone(id);
    close = async () => {};
    pdf = async () => Buffer.alloc(0);
    picture = async () => "";
    stage = async (name: string) => name;
}

const engine = new RecordingEngine();
let app: App;

before(async () => {
    await engine.cdp.listen();
    app = await openApp(scriptedModel(route), join(root, "browser-session-stealth-app"), undefined, { browserEngine: engine });
    app.config.browserStealth = true;
});

after(async () => {
    await app?.close();
    await engine.cdp.close();
    cleanUp();
});

const setting = () => appSettings(app).settings.find((each) => each.id === "browser.sessionStealth")!;
/** Open a page in `session`'s browser on the phone: the tab it made. */
async function open(session: number, url: string): Promise<string> {
    const before = engine.made.length;

    await app.browserAt("phone", session).open(session, url);

    return engine.made[before]!.tab;
}
const askedFor = (tab: string) => engine.asked.filter((each) => each.tab === tab).map((each) => each.on);
const reloads = (tab: string) => engine.cdp.commands.filter((each) => each.target === tab && each.method === "Page.reload").length;

test("a session's stealth: inherit follows browser.stealth; off and on are its own, asked for with each tab it makes and connects to; a switch reloads its tabs only (PP-665)", async () => {
    const quiet = Number(await newSession(app));
    const other = Number(await newSession(app));

    assert.equal(await setting().read(String(quiet)), "inherit (on)");
    await setting().apply(owner(app), "off", String(quiet));
    assert.equal(await setting().read(String(quiet)), "off");
    assert.equal(await setting().read(String(other)), "inherit (on)");

    const mine = await open(quiet, "https://intranet.test/");
    const theirs = await open(other, "https://shop.test/");

    assert.deepEqual(engine.made.find((each) => each.tab === mine)?.stealth, false, "its tab is made without stealth");
    assert.deepEqual(engine.made.find((each) => each.tab === theirs)?.stealth, true, "the other session's, with the setting for all");
    assert.deepEqual(askedFor(mine), [false]);
    assert.deepEqual(askedFor(theirs), [true]);

    // On again: its tab is set up again with stealth and loads again; the other session's is not touched.
    const note = String(await setting().apply(owner(app), "on", String(quiet)));

    assert.match(note, /Stealth in this session's browser: on\. 1 of its tabs loaded again so \(sign-ins stay\)/);
    assert.deepEqual(askedFor(mine), [false, true]);
    assert.equal(reloads(mine), 1);
    assert.ok(engine.cdp.targets.has(mine), "the same tab, not a new one");
    assert.deepEqual(askedFor(theirs), [true], "the other session's tab is not connected to again");
    assert.equal(reloads(theirs), 0, "nor loaded again");
    assert.equal(app.browserAt("phone", quiet).state().url, "https://intranet.test/");

    // The same again: nothing reloads.
    assert.match(String(await setting().apply(owner(app), "on", String(quiet))), /unchanged, no tab loaded again/);
    assert.equal(reloads(mine), 1);

    // inherit follows the setting for all, as it changes.
    app.config.browserStealth = false;

    try {
        assert.equal(await setting().read(String(other)), "inherit (off)");
        assert.equal(app.browserStealthOf(other as never), false);
        assert.equal(app.browserStealthOf(quiet as never), true, "its own stays");
        assert.match(String(await setting().apply(owner(app), "inherit", String(quiet))), /as Settings › Pi's browser \(off\)\. 1 of its tabs loaded again/);
        assert.deepEqual(askedFor(mine), [false, true, false]);
        assert.deepEqual(askedFor(theirs), [true]);
    } finally {
        app.config.browserStealth = true;
    }

    // The owner's alone.
    await assert.rejects(app.setSessionBrowserStealth(quiet as never, { ...owner(app), role: "member" } as never, false), /Only the owner/);
    await assert.rejects(app.setSessionBrowserStealth(quiet as never, owner(app), "maybe"), /true \(on\), false \(off\), or inherit/);
});

test("a subagent's browser and browser_run follow its session's stealth, and its session's switch reloads its tabs too (PP-665)", async () => {
    const id = Number(await newSession(app));

    await setting().apply(owner(app), "off", String(id));

    const { submissionId } = await app.commands.submit(id as never, owner(app), { text: "start a stealth helper", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await until(() => app.subagents().some((each) => each.name === "stealth-helper" && !each.busy), "the helper, done", 20_000);

    const helper = Number(app.subagents().find((each) => each.name === "stealth-helper")!.conversationId);
    const made = engine.made.find((each) => engine.cdp.targets.get(each.tab)?.url === "https://helper.test/");

    assert.ok(made !== undefined, "the helper opened its page");
    assert.equal(app.browserStealthOf(helper as never), false);
    assert.equal(made.stealth, false, "the helper's tab is made with its session's stealth");
    assert.deepEqual(askedFor(made.tab), [false]);

    await setting().apply(owner(app), "inherit", String(id));
    assert.deepEqual(askedFor(made.tab), [false, true], "its session's switch set the helper's tab up again");
    assert.equal(reloads(made.tab), 1);
});
