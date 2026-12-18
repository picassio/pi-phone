// Stealth per session in a real headless Chrome (PP-665, browser.sessionStealth): two sessions share one Chrome started
// with stealth (the setting for all on), as on a machine. The session with stealth off gets direct input (one mouse move
// to a click, no path) and none of stealth's page setup (no preload, no reads in a world of their own), while the other
// session's tab in the same Chrome keeps all of it; a switch sets the session's tabs up again and loads them again (its
// cookies stay), the other session's tab untouched. Every DevTools command each tab got is recorded.
import { cleanUp } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { AttachedEngine } from "../src/server/browser/attached-engine.ts";
import type { Cdp } from "../src/server/browser/cdp.ts";
import { ChromeEngine, PiBrowser } from "../src/server/browser/pi-browser.ts";
import { SessionEngine, TabOwners } from "../src/server/browser/session-engine.ts";
import { NO_CARD } from "./no-card.ts";

after(cleanUp);

const chrome = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].find((name) => {
    try {
        execFileSync("which", [name], { stdio: "ignore" });

        return true;
    } catch {
        return false;
    }
});
const real = { skip: chrome === undefined ? "no Chrome on this machine (CI runs it)" : false } as const;

/** Pointer moves before the press, where the button was pressed, and what the page's own world sees of its window. */
const INPUT = `(() => {
  // A sign-in's cookie, set at the first load: what the next load finds tells whether it was kept.
  const had = document.cookie;
  if (!had) document.cookie = 'signed=' + Date.now() + '; path=/';
  const r = { moves: 0, downs: 0, frame: null, had, cookie: document.cookie };
  // The window's frame is read at the press, once the page is laid out (at its load it is not yet).
  const write = () => { document.getElementById('out').textContent = JSON.stringify(r); };
  addEventListener('pointermove', () => { if (!r.downs) r.moves++; }, true);
  addEventListener('mousedown', () => { r.downs++; r.frame = outerHeight - innerHeight; write(); }, true);
  write();
})()`;
const PAGE = `<!doctype html><title>Intranet</title><div style="height:200px"></div><button id="go" style="width:200px;height:60px">Go</button><pre id="out">waiting</pre><script>${INPUT}</script>`;

let server: Server;
let port = 0;

before(async () => {
    server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
});

after(() => server?.close());

/** Each DevTools command a tab's connections sent, by tab. */
const sent = new Map<string, { method: string; params: Record<string, unknown> }[]>();

/** A local Chrome whose tabs' connections record what Pi sends them. */
class RecordingChrome extends ChromeEngine {
    override async connect(id: string): Promise<Cdp> {
        const cdp = await super.connect(id);
        const send = cdp.send.bind(cdp);
        const log = sent.get(id) ?? [];

        sent.set(id, log);
        (cdp as unknown as { send: typeof send }).send = ((method: string, params?: Record<string, unknown>, ...rest: unknown[]) => {
            log.push({ method, params: params ?? {} });

            return (send as (...args: unknown[]) => Promise<unknown>)(method, params, ...rest);
        }) as typeof send;

        return cdp;
    }
}

/** The page's own record, once it says `until`. */
async function out(browser: PiBrowser, session: number, until: (value: Record<string, number | string>) => boolean = () => true): Promise<Record<string, number | string>> {
    for (const end = Date.now() + 30_000; Date.now() < end; ) {
        const answer = await browser.evaluate(session, "document.getElementById('out').textContent", false);

        if ("json" in answer) {
            const text = JSON.parse(answer.json) as string;

            if (text !== "waiting") {
                const value = JSON.parse(text) as Record<string, number | string>;

                if (until(value)) {
                    return value;
                }
            }
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return assert.fail("the page did not write its record");
}

const indexOf = (page: string) => Number(/\[(\d+)\] button "Go"/.exec(page)?.[1] ?? assert.fail(`no Go button in:\n${page}`));
/** What one tab got since `from`: its mouse moves before the press, and whether stealth's page setup came. */
function got(tab: string, from = 0) {
    const log = (sent.get(tab) ?? []).slice(from);
    const pressed = log.findIndex((each) => each.method === "Input.dispatchMouseEvent" && each.params.type === "mousePressed");

    return {
        moves: log.slice(0, pressed < 0 ? log.length : pressed).filter((each) => each.method === "Input.dispatchMouseEvent" && each.params.type === "mouseMoved").length,
        preload: log.some((each) => each.method === "Page.addScriptToEvaluateOnNewDocument" && /"secret":"x[0-9a-f]{32}"/.test(String(each.params.source))),
        isolated: log.some((each) => each.method === "Page.createIsolatedWorld"),
        reloaded: log.some((each) => each.method === "Page.reload"),
        commands: log.length,
    };
}

test("one Chrome with stealth, two sessions: the one with stealth off gets direct input and no preload, the other's tab keeps stealth; a switch sets up and reloads only its tabs, cookies kept (PP-665)", real, async () => {
    const flags = [`--host-resolver-rules=MAP intranet.test 127.0.0.1:${port}`, "--no-sandbox"];
    const engine = new RecordingChrome(chrome!, flags, { stealth: () => true });
    const owners = new TabOwners(undefined);
    let quietOwn: boolean | undefined = false;
    const browserOf = (session: number, own: () => boolean | undefined) =>
        new PiBrowser({
            engine: new SessionEngine(engine, "machine:here", session, owners),
            place: "machine:here",
            session,
            size: "desktop",
            stealth: () => own() ?? true,
            changed: () => {},
            frame: () => {},
            log: () => {},
        });
    const quiet = browserOf(1, () => quietOwn);
    const other = browserOf(2, () => undefined);

    /** Click Go in `browser`'s tab `tab`: the mouse moves DevTools sent before the press, what the page saw, and how long it took. */
    const press = async (browser: PiBrowser, session: number, tab: string) => {
        const from = (sent.get(tab) ?? []).length;
        const started = Date.now();

        await browser.click(session, indexOf(await browser.snapshot(session)), NO_CARD);

        const ms = Date.now() - started;

        return { sent: got(tab, from).moves, page: await out(browser, session, (value) => Number(value.downs) > 0), ms };
    };

    try {
        await quiet.open(1, "http://intranet.test/a");
        const quietTab = [...sent.keys()][0]!;

        await other.open(2, "http://intranet.test/b");

        const otherTab = [...sent.keys()].find((each) => each !== quietTab)!;

        // The session with stealth off: no preload, no reads in a world of their own; its click is one mouse move to
        // the point, then the press; the page's own world sees the headless window as it is (not the preload's 87 px
        // frame around the page).
        assert.deepEqual([got(quietTab).preload, got(quietTab).isolated], [false, false], "no stealth setup in the quiet session's tab");

        const quick = await press(quiet, 1, quietTab);

        assert.equal(quick.sent, 1, "one mouseMoved, no path");
        assert.equal(quick.page.moves, 1, "the page saw one pointer move before the press");
        assert.notEqual(quick.page.frame, 87, "no preload in the page's world");

        // The other session's tab on the same Chrome keeps stealth: the preload, its isolated world, a hand's path.
        assert.deepEqual([got(otherTab).preload, got(otherTab).isolated], [true, true]);

        const slow = await press(other, 2, otherTab);

        assert.ok(slow.sent >= 14, `${slow.sent} mouse moves along a path`);
        assert.ok(Number(slow.page.moves) >= 14);
        assert.equal(slow.page.frame, 87, "the preload draws a window frame around the headless page");
        console.log(`a click: stealth off ${quick.ms} ms, on ${slow.ms} ms`);

        // The cookie the site set, to see that sign-ins stay through the switch.
        const cookie = quick.page.cookie;

        assert.match(String(cookie), /^signed=\d+$/);

        // Switch the quiet session on: its tab is set up again with stealth and loads again; the other's is untouched.
        const otherCommands = (sent.get(otherTab) ?? []).length;
        const quietCommands = (sent.get(quietTab) ?? []).length;

        quietOwn = true;
        assert.equal(await quiet.stealthChanged(), 1);

        const after = got(quietTab, quietCommands);

        assert.deepEqual([after.preload, after.isolated, after.reloaded], [true, true, true]);
        assert.equal((await out(quiet, 1)).had, cookie, "its cookie is kept");
        assert.equal((sent.get(otherTab) ?? []).length, otherCommands, "the other session's tab got nothing");

        const stealthy = await press(quiet, 1, quietTab);

        assert.ok(stealthy.sent >= 14, "with stealth now, a hand's path");
        assert.equal(stealthy.page.frame, 87);

        // And off again: what stealth set in the page ends with its old connection; the page loads without it.
        quietOwn = false;
        const offFrom = (sent.get(quietTab) ?? []).length;

        assert.equal(await quiet.stealthChanged(), 1);
        assert.deepEqual([got(quietTab, offFrom).preload, got(quietTab, offFrom).isolated, got(quietTab, offFrom).reloaded], [false, false, true]);

        const plain = await press(quiet, 1, quietTab);

        assert.equal(plain.sent, 1);
        assert.equal(plain.page.frame, quick.page.frame, "the preload is gone from the page's world after the reload");
        assert.equal((sent.get(otherTab) ?? []).length, otherCommands, "the other session's tab still got nothing");
        assert.equal(other.state().url, "http://intranet.test/b");
    } finally {
        await quiet.close();
        await other.close();
        await engine.close();
    }
});

test("a person's own Chrome (browser_attach, the relay): a session with stealth off gets Pi's direct ways there, on its quiet ways, whatever the setting for all (PP-665)", async () => {
    let global = true;
    const engine = new AttachedEngine({
        own: false,
        stealth: { on: () => global },
        name: "laptop",
        endpoint: { cdp: {}, id: "p", browser: "Chrome", userAgent: "", headless: false },
        label: "Your Chrome",
        owners: { owner: () => undefined, set: () => {} },
    } as unknown as ConstructorParameters<typeof AttachedEngine>[0]);

    assert.deepEqual(await engine.stealth("t"), { asIs: true }, "inherit: the setting, on");
    assert.equal(await engine.stealth("t", false), undefined, "off for the session: no hand's input there");
    global = false;
    assert.equal(await engine.stealth("t"), undefined);
    assert.deepEqual(await engine.stealth("t", true), { asIs: true });
});

test("ChromeEngine: a session's stealth comes before the setting for all, either way; without the setting, none (PP-665)", real, async () => {
    const off = new ChromeEngine(chrome!, ["--no-sandbox"], { stealth: () => false });
    const none = new ChromeEngine(chrome!, ["--no-sandbox"]);

    try {
        assert.equal(await off.stealth("t", undefined), undefined, "inherit: the setting, off");
        assert.equal(await off.stealth("t", false), undefined);

        // On for the session on a Chrome started without stealth: its pages get the identity Chrome was read for.
        const on = await off.stealth("t", true);

        assert.ok(on !== undefined && "facts" in on, "facts read at its start, though started without stealth");
        assert.equal(await none.stealth("t", true), undefined, "an engine that does not take the setting has none");
    } finally {
        await off.close();
        await none.close();
    }
});
