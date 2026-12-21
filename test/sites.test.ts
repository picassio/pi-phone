// Site tools (PP-669, PP-670): a fake Bilibili played in a fake work tab (linkedom pages, scripts run in a vm as the
// tab's own world would, its requests heard by the network recorder over a fake DevTools connection), so a tool is
// learnt from a run, saved in versions, replayed without the page, signed again, refused in the site's own words, and
// repaired from the step that broke. No network, no Chrome.
import { type App, cleanUp, openApp, owner, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import vm from "node:vm";
import { parseHTML } from "linkedom";
import { BILIBILI } from "../src/server/sites/presets.ts";
import { makeSigners, wbiMixinKey, wbiQuery } from "../src/server/sites/signers.ts";
import { Sites } from "../src/server/sites/sites.ts";
import { parsePack, parseTool, plain, project, readPath } from "../src/server/sites/spec.ts";
import { SiteStore } from "../src/server/sites/store.ts";
import { sitesExtension } from "../src/server/sites/tools.ts";
import { SiteError, type SiteTab } from "../src/server/sites/types.ts";
import { inputsIn, templateOf } from "../src/server/sites/learn.ts";
import { appSettings } from "../src/server/settings-registry.ts";

const IMG = "7cd084941338484aae1ad9425b84077c";
const SUB = "4932caff0ff746eab6f01bf08b70ac45";
const MIXIN = wbiMixinKey(IMG, SUB);

type Answer = { status: number; body: unknown; type?: string };
type Route = { html: string; load?: (page: FakeTab) => Promise<void> };

/** The fake site's state: what it answers, and what it saw. */
class FakeBilibili {
    signedIn = false;
    risk = false;
    /** The view endpoint moved (a site change a tool must be repaired for). */
    moved = false;
    /** The UI page's button was renamed. */
    renamed = false;
    qrPolls = 0;
    readonly apiCalls: string[] = [];
    readonly clock: { now: number };

    constructor(clock: { now: number }) {
        this.clock = clock;
    }

    /** Bilibili's API as measured: `{code, message, data}`; WBI endpoints check wts and w_rid. */
    api(url: URL): Answer {
        this.apiCalls.push(url.pathname + url.search);

        const ok = (data: unknown): Answer => ({ status: 200, body: { code: 0, message: "0", ttl: 1, data } });

        if (url.pathname === "/x/web-interface/nav") {
            return { status: 200, body: { code: this.signedIn ? 0 : -101, message: this.signedIn ? "0" : "账号未登录", data: { isLogin: this.signedIn, wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${IMG}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB}.png` } } } };
        }

        if (this.risk) {
            return { status: 412, body: { code: -352, message: "风控校验失败", ttl: 1, data: { v_voucher: "voucher_x" } } };
        }

        if (url.pathname.startsWith("/x/web-interface/wbi/")) {
            const params = [...url.searchParams];
            const wts = Number(url.searchParams.get("wts"));
            const expected = wbiQuery(params.filter(([name]) => name !== "w_rid"), MIXIN, wts).split("&w_rid=")[1];

            if (url.searchParams.get("w_rid") !== expected || Math.abs(this.clock.now / 1000 - wts) > 300) {
                return { status: 200, body: { code: -403, message: "访问权限不足" } };
            }
        }

        if (url.pathname === "/x/web-interface/wbi/search/type") {
            const keyword = url.searchParams.get("keyword") ?? "";

            return ok({
                page: Number(url.searchParams.get("page") ?? 1),
                result: [1, 2, 3].map((n) => ({ bvid: `BV${n}${keyword.length}`, title: `<em class="keyword">${keyword}</em> 第${n}集 &amp; 更多`, author: `up${n}`, play: n * 1000, duration: "3:21" })),
            });
        }

        if (url.pathname === "/x/web-interface/view" && !this.moved) {
            return ok({ bvid: url.searchParams.get("bvid"), title: "视频标题", owner: { name: "UP主" }, stat: { view: 12345, like: 99 }, pages: [{ part: "P1" }, { part: "P2" }] });
        }

        if (url.pathname === "/x/web-interface/wbi/view" && this.moved) {
            return ok({ bvid: url.searchParams.get("bvid"), title: "视频标题", owner: { name: "UP主" }, stat: { view: 12345, like: 99 }, pages: [{ part: "P1" }, { part: "P2" }] });
        }

        if (url.pathname === "/x/web-interface/history/cursor") {
            return this.signedIn ? ok({ list: [{ title: "看过的", history: { bvid: "BVh" } }] }) : { status: 200, body: { code: -101, message: "账号未登录", ttl: 1 } };
        }

        if (url.pathname === "/x/passport-login/web/qrcode/generate") {
            return ok({ url: "https://passport.bilibili.com/h5-app/passport/login/scan?navhide=1&qrcode_key=k1", qrcode_key: "k1" });
        }

        if (url.pathname === "/x/passport-login/web/qrcode/poll") {
            this.qrPolls++;

            if (this.qrPolls >= 2) {
                this.signedIn = true;

                return ok({ code: 0, message: "" });
            }

            return ok({ code: 86101, message: "未扫码" });
        }

        return { status: 404, body: "<html>404</html>", type: "text/html" };
    }

    /** The site's pages, and what each one's own script asks the API when it loads (signed, as the page signs). */
    route(url: URL): Route {
        const signed = (path: string, params: [string, string][]) => `https://api.bilibili.com${path}?${wbiQuery(params, MIXIN, Math.round(this.clock.now / 1000))}`;

        if (url.hostname === "search.bilibili.com") {
            const keyword = url.searchParams.get("keyword") ?? "";

            return {
                html: `<html><head><title>${keyword}-哔哩哔哩_bilibili</title></head><body><input placeholder="搜索" value="${keyword}"></body></html>`,
                load: async (page) => {
                    await page.pageFetch(`https://api.bilibili.com/x/web-interface/nav`);
                    await page.pageFetch(signed("/x/web-interface/wbi/search/type", [["search_type", "video"], ["keyword", keyword], ["page", "1"], ["web_location", "1430654"]]));
                    await page.pageFetch("https://data.bilibili.com/log/web?track=1", "Image");
                },
            };
        }

        if (url.pathname.startsWith("/video/")) {
            const bvid = url.pathname.split("/")[2]!;

            return {
                html: `<html><head><title>视频</title></head><body><h1>视频标题</h1></body></html>`,
                load: async (page) => {
                    await page.pageFetch(this.moved ? signed("/x/web-interface/wbi/view", [["bvid", bvid]]) : `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`);
                },
            };
        }

        if (url.pathname === "/ui-search") {
            const button = this.renamed ? "查找视频" : "搜索";

            return {
                html: `<html><head><title>UI</title></head><body><form><input placeholder="输入关键字"><button type="button">${button}</button></form><ul id="results"></ul></body></html>`,
                load: async (page) => {
                    const doc = page.document!;
                    const input = doc.querySelector("input")!;

                    doc.querySelector("button")!.addEventListener("click", () => {
                        const word = (input as unknown as { value: string }).value;

                        doc.querySelector("#results")!.innerHTML = [1, 2].map((n) => `<li class="video-card"><a href="/video/BVui${n}" class="title">${word} 结果${n}</a><span class="up">up${n}</span></li>`).join("");
                    });
                },
            };
        }

        return { html: `<html><head><title>哔哩哔哩 (゜-゜)つロ 干杯~-bilibili</title></head><body><a href="/v/popular/all">热门</a></body></html>` };
    }
}

/** The site's work tab: its page in linkedom, the world's scripts in a vm, its requests heard as DevTools tells them. */
class FakeTab implements SiteTab {
    href = "about:blank";
    document: Document | undefined;
    window: Record<string, unknown> | undefined;
    navigations = 0;
    readonly scripts: string[] = [];
    readonly #listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
    readonly #bodies = new Map<string, string>();
    #id = 0;
    #enabled = false;
    readonly site: FakeBilibili;

    constructor(site: FakeBilibili) {
        this.site = site;
    }

    readonly network = {
        send: async <T extends Record<string, unknown> = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
            if (method === "Network.enable") {
                this.#enabled = true;
            }

            if (method === "Network.disable") {
                this.#enabled = false;
            }

            if (method === "Network.getResponseBody") {
                return { body: this.#bodies.get(String(params.requestId)) ?? "", base64Encoded: false } as unknown as T;
            }

            return {} as T;
        },
        on: (method: string, listener: (params: Record<string, unknown>) => void) => {
            const set = this.#listeners.get(method) ?? new Set();

            set.add(listener);
            this.#listeners.set(method, set);

            return () => set.delete(listener);
        },
    };

    #emit(method: string, params: Record<string, unknown>): void {
        if (this.#enabled) {
            for (const listener of this.#listeners.get(method) ?? []) {
                listener(params);
            }
        }
    }

    /** A request of the page (its scripts, or the world's fetch): to the fake API, heard by the recorder. */
    async pageFetch(raw: string, type = "Fetch", method = "GET"): Promise<{ status: number; type: string; text: string }> {
        const url = new URL(raw);
        const requestId = `r${++this.#id}`;
        const at = this.site.clock.now / 1000;

        this.#emit("Network.requestWillBeSent", { requestId, request: { url: raw, method, headers: { accept: "*/*" } }, type, timestamp: at, wallTime: at });

        const answer: Answer = url.hostname === "api.bilibili.com" || url.hostname === "passport.bilibili.com" ? this.site.api(url) : { status: 200, body: "", type: "image/gif" };
        const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
        const mime = answer.type ?? "application/json";

        this.#bodies.set(requestId, text);
        this.#emit("Network.responseReceived", { requestId, type, response: { url: raw, status: answer.status, mimeType: mime, headers: { "content-type": mime } } });
        this.#emit("Network.loadingFinished", { requestId, encodedDataLength: text.length, timestamp: at + 0.05 });

        return { status: answer.status, type: mime, text };
    }

    async url(): Promise<string> {
        return this.href;
    }

    async navigate(url: string): Promise<void> {
        this.navigations++;
        this.href = url;

        const route = this.site.route(new URL(url));
        const { document, window } = parseHTML(route.html);

        this.document = document as unknown as Document;
        this.window = window as unknown as Record<string, unknown>;
        await route.load?.(this);
    }

    async evaluate<T>(expression: string): Promise<T> {
        this.scripts.push(expression);

        const tab = this;
        const location = { get href() { return tab.href; } };
        const context = vm.createContext({
            document: this.document,
            location,
            URL,
            getComputedStyle: () => ({ visibility: "visible", display: "block" }),
            fetch: async (url: string, init: { method?: string } = {}) => {
                const got = await tab.pageFetch(url, "Fetch", init.method ?? "GET");

                return { status: got.status, headers: { get: () => got.type }, text: async () => got.text };
            },
        });
        const value = await vm.runInContext(expression, context);

        return (value === undefined ? undefined : JSON.parse(JSON.stringify(value))) as T;
    }

    #target(): (Element & { value?: string }) | null {
        return (this.document?.querySelector("[data-pi-site-target]") ?? null) as (Element & { value?: string }) | null;
    }

    async click(): Promise<void> {
        const target = this.#target();

        target?.dispatchEvent(new (this.window!.Event as typeof Event)("click", { bubbles: true }));
    }

    async insertText(text: string): Promise<void> {
        const target = this.#target();

        if (target !== null) {
            target.value = text;
        }
    }

    async press(): Promise<void> {}
}

type Rig = { clock: { now: number }; site: FakeBilibili; tab: FakeTab; store: SiteStore; sites: Sites; slept: number[]; logs: string[] };

function rig(limits = { minSeconds: 3, perHour: 120 }): Rig {
    const clock = { now: 1_766_000_000_000 };
    const site = new FakeBilibili(clock);
    const tab = new FakeTab(site);
    const signers = makeSigners();
    const store = new SiteStore(mkdtempSync(join(tmpdir(), "sites-")), () => [...signers.keys()], () => clock.now);
    const slept: number[] = [];
    const logs: string[] = [];
    const sites = new Sites({
        store,
        signers,
        engine: () => {
            throw new Error("no Chrome in tests");
        },
        limits: () => limits,
        machineName: () => "devbox",
        show: () => ({ open: async () => "opened", close: async () => {} }),
        placesChanged: () => {},
        log: (line) => logs.push(line),
        now: () => clock.now,
        sleep: async (ms) => {
            slept.push(ms);
            clock.now += ms;
        },
        tab: async () => tab,
        waitMs: 1000,
        quietMs: 500,
        settleMs: 3000,
    });

    store.savePack(BILIBILI);

    return { clock, site, tab, store, sites, slept, logs };
}

/** Learn the search tool from a run on its page, and save it on. */
async function learnSearch(r: Rig): Promise<void> {
    const words = await r.sites.learnStart("bilibili", { url: "https://search.bilibili.com/all?keyword=%E5%8E%9F%E7%A5%9E" }, { keyword: "原神" });
    const seq = Number(/\[(\d+)\] GET https:\/\/api\.bilibili\.com\/x\/web-interface\/wbi\/search\/type/.exec(words)?.[1]);

    assert.ok(seq > 0, words);

    const tool = r.sites.draft("bilibili", {
        name: "search",
        description: "Search Bilibili's videos",
        params: { keyword: { type: "string", description: "Words to search" } },
        required: ["keyword"],
        effect: "read",
        mode: "api",
        from: seq,
        output: { path: "data.result", fields: { bvid: "bvid", title: "title", up: "author", plays: "play" }, text: "plain" },
    });

    r.store.saveTool(tool, "learnt");
    r.store.setEnabled("bilibili", "search", true);
    r.sites.saved("bilibili");
}

test("WBI signing gives Bilibili's own example: the mixin key and w_rid", () => {
    assert.equal(MIXIN, "ea1db124af3c7062474693fa704f4ff8");
    assert.equal(
        wbiQuery([["foo", "114"], ["bar", "514"], ["zab", "1919810"]], MIXIN, 1702204169),
        "bar=514&foo=114&wts=1702204169&zab=1919810&w_rid=8f6f2b5b3d485fe1886cec6a0be8c5d4",
    );
    // Its filter: !'()* go from values; an old w_rid and wts are written again.
    assert.match(wbiQuery([["q", "a!b'c(d)e*"], ["wts", "1"], ["w_rid", "old"]], MIXIN, 5), /^q=abcde&wts=5&w_rid=[0-9a-f]{32}$/);
});

test("packs and tools are checked whole: origins, parameters, signers, and effects that fit what they do", () => {
    const pack = parsePack(BILIBILI, ["bilibili-wbi"]);

    assert.throws(() => parsePack({ ...BILIBILI, signers: ["nope"] }, ["bilibili-wbi"]), /No signer nope/);
    assert.throws(() => parsePack({ ...BILIBILI, home: "https://evil.example/" }, ["bilibili-wbi"]), /not on Bilibili's origins/);
    assert.throws(() => parsePack({ ...BILIBILI, id: "Bili Bili" }, ["bilibili-wbi"]), /lower case/);

    const base = { name: "x", description: "d", params: { q: { type: "string", description: "q" } }, required: ["q"], mode: "api" };

    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.example.com/?q={q}" } }, pack), /not on Bilibili's origins/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.bilibili.com/x?q={nope}" } }, pack), /\{nope\}, which are not parameters/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "POST", url: "https://api.bilibili.com/x?q={q}" } }, pack), /give its effect/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.bilibili.com/checkout?q={q}" } }, pack), /checkout: its effect is not read/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.bilibili.com/x?q={q}", signer: "other" } }, pack), /not one of Bilibili's signers/);
    assert.throws(
        () => parseTool({ ...base, mode: "ui", effect: "read", steps: [{ do: "open", url: "https://www.bilibili.com/" }, { do: "click", name: "删除" }], read: { list: "li", fields: { t: "" } } }, pack),
        /Step 2 clicks "删除" \(删除\): its effect is not read/,
    );
    assert.equal(parseTool({ ...base, effect: "send", request: { method: "POST", url: "https://api.bilibili.com/x/v2/reply/add?q={q}" } }, pack).effect, "send");
    assert.throws(() => parseTool({ ...base, effect: "read", mode: "magic" }, pack), /mode is "api"/);
});

test("paths, plain text and output: lists, a[].b, and a missing path is broken", () => {
    const json = { data: { result: [{ t: "<em>a</em> &amp; b", pages: [{ part: "P1" }, { part: "P2" }] }] } };

    assert.deepEqual(readPath(json, "data.result.0.pages[].part"), ["P1", "P2"]);
    assert.equal(plain("<em class=\"keyword\">原神</em> &amp; &#39;x&#39;"), "原神 & 'x'");
    assert.deepEqual(project(json, { path: "data.result", fields: { title: "t", parts: "pages[].part" }, text: "plain" }, 2), [{ title: "a & b", parts: ["P1", "P2"] }]);
    assert.throws(() => project(json, { path: "data.list" }, 2), (error: unknown) => error instanceof SiteError && error.kind === "broken" && /no data\.list/.test(error.message));
    assert.throws(() => project(json, { path: "data.result", fields: { gone: "nope" } }, 2), /No item of data\.result has gone \(nope\)/);
});

test("a recorded address becomes a template: inputs as parameters, a signer's names out, masked values refused by name", () => {
    const url = "https://api.bilibili.com/x/web-interface/wbi/search/type?search_type=video&keyword=%E5%8E%9F%E7%A5%9E&page=1&wts=1766000000&w_rid=[masked]";
    const wbi = makeSigners().get("bilibili-wbi")!;

    assert.deepEqual(inputsIn(url, { keyword: "原神", page: "1" }), ["keyword", "page"]);
    assert.equal(templateOf(url, { keyword: "原神" }, { signer: wbi }), "https://api.bilibili.com/x/web-interface/wbi/search/type?search_type=video&keyword={keyword}&page=1");
    assert.equal(templateOf(url, { keyword: "原神" }, { signer: wbi, set: { page: "{page}" } }), "https://api.bilibili.com/x/web-interface/wbi/search/type?search_type=video&keyword={keyword}&page={page}");
    assert.throws(() => templateOf(url, { keyword: "原神" }), /w_rid is masked or cut/);
    assert.equal(templateOf("https://www.bilibili.com/video/BV1xx", { bvid: "BV1xx" }), "https://www.bilibili.com/video/{bvid}");
});

test("learn once from a run with the recorder, then replay without the page: signed again, the answer cut to its fields", async () => {
    const r = rig();

    await learnSearch(r);

    const stored = r.store.needTool("bilibili", "search");

    assert.equal(stored.tool.mode, "api");
    // In the order the page sent it (WBI sorts the names).
    assert.equal(stored.tool.request.url, "https://api.bilibili.com/x/web-interface/wbi/search/type?keyword={keyword}&page=1&search_type=video&web_location=1430654");
    assert.equal(stored.tool.request.signer, "bilibili-wbi");
    assert.equal(stored.tool.page, "https://search.bilibili.com/all?keyword={keyword}");

    // Ten minutes on: the learnt address's wts is stale, so only a request signed again is taken.
    r.clock.now += 10 * 60_000;

    const navigations = r.tab.navigations;
    const scripts = r.tab.scripts.length;
    const called = await r.sites.call("bilibili", "search", { keyword: "黑神话" });

    assert.deepEqual(called.value, [1, 2, 3].map((n) => ({ bvid: `BV${n}3`, title: `黑神话 第${n}集 & 更多`, up: `up${n}`, plays: n * 1000 })));
    assert.equal(r.tab.navigations, navigations, "no page loaded: the tab stands on the site");
    assert.ok(r.tab.scripts.slice(scripts).every((script) => script.includes('credentials: "include"')), "only the site's own requests ran in the page: no page read");

    const last = new URL(`https://api.bilibili.com${r.site.apiCalls.at(-1)}`);

    assert.equal(last.searchParams.get("keyword"), "黑神话");
    assert.equal(last.searchParams.get("wts"), String(Math.round(r.clock.now / 1000)));
    assert.match(called.text, /黑神话 第1集/);
});

test("the site's refusals come back verbatim: -352 from its bot check, -101 signed out as a sign-in", async () => {
    const r = rig();

    await learnSearch(r);
    r.site.risk = true;
    await assert.rejects(
        r.sites.call("bilibili", "search", { keyword: "x" }),
        (error: unknown) => error instanceof SiteError && error.kind === "said" && /Bilibili answered code -352: "风控校验失败" \(HTTP 412; its answer: \{"code":-352/.test(error.message),
    );
    r.site.risk = false;

    r.store.saveTool(
        parseTool({ name: "history", description: "My watch history", params: {}, required: [], effect: "read", mode: "api", request: { method: "GET", url: "https://api.bilibili.com/x/web-interface/history/cursor?ps=20" }, output: { path: "data.list" } }, BILIBILI),
        "",
    );
    r.store.setEnabled("bilibili", "history", true);
    await assert.rejects(
        r.sites.call("bilibili", "history", {}),
        (error: unknown) => error instanceof SiteError && error.kind === "signin" && /code -101: "账号未登录".*site_sign_in site=bilibili/.test(error.message),
    );
    await assert.rejects(r.sites.call("bilibili", "history", { nope: 1 }), /nope: not parameters/);
});

test("a tool is installed off, versioned, and undone; an off tool is not called", async () => {
    const r = rig();
    const tool = parseTool({ name: "popular", description: "Popular now", params: { pn: { type: "integer", description: "Page", default: 1 } }, required: [], effect: "read", mode: "api", request: { method: "GET", url: "https://api.bilibili.com/x/web-interface/popular?ps=20&pn={pn}" } }, BILIBILI);

    assert.equal(r.store.saveTool(tool, "first").enabled, false);
    await assert.rejects(r.sites.call("bilibili", "popular", {}), /is off: the owner turns it on/);
    r.store.setEnabled("bilibili", "popular", true);

    const second = r.store.saveTool({ ...tool, description: "Popular now, page by page" }, "second");

    assert.equal(second.current, 2);
    assert.equal(second.enabled, true, "an edit keeps it on");
    assert.equal(r.store.undo("bilibili", "popular").tool.description, "Popular now");
    assert.equal(r.store.restore("bilibili", "popular", 2).current, 2);
    assert.deepEqual(r.store.versions("bilibili", "popular").versions.map((each) => each.note), ["first", "second"]);
});

test("repair, API: the site moved its endpoint; the call says where it broke and how to learn it again; version 2 works, undo goes back", async () => {
    const r = rig();
    const words = await r.sites.learnStart("bilibili", { url: "https://www.bilibili.com/video/BV1ab" }, { bvid: "BV1ab" });
    const seq = Number(/\[(\d+)\] GET https:\/\/api\.bilibili\.com\/x\/web-interface\/view/.exec(words)?.[1]);
    const draft = { name: "video", description: "A video's info", params: { bvid: { type: "string" as const, description: "Its BV id" } }, required: ["bvid"], effect: "read" as const, mode: "api" as const, output: { path: "data", fields: { title: "title", up: "owner.name", views: "stat.view", parts: "pages[].part" } } };

    r.store.saveTool(r.sites.draft("bilibili", { ...draft, from: seq }), "v1");
    r.store.setEnabled("bilibili", "video", true);
    r.sites.saved("bilibili");
    assert.deepEqual((await r.sites.call("bilibili", "video", { bvid: "BV9" })).value, { title: "视频标题", up: "UP主", views: 12345, parts: ["P1", "P2"] });

    r.site.moved = true;
    await assert.rejects(r.sites.call("bilibili", "video", { bvid: "BV9" }), (error: unknown) => {
        assert.ok(error instanceof SiteError && error.kind === "broken" && error.step === 1, String(error));
        assert.match(error.message, /Step 1 \(GET https:\/\/api\.bilibili\.com\/x\/web-interface\/view\): HTTP 404/);
        assert.match(error.message, /Repair: learn it again from https:\/\/www\.bilibili\.com\/video\/BV9: site_learn site=bilibili op=open url=https:\/\/www\.bilibili\.com\/video\/BV9 inputs=\{"bvid":"BV9"\}.*site_tool_save site=bilibili name=video \(version 2/);

        return true;
    });

    // The model does as the error says: learns again from the page, saves version 2.
    const again = await r.sites.learnStart("bilibili", { url: "https://www.bilibili.com/video/BV9" }, { bvid: "BV9" });
    const moved = Number(/\[(\d+)\] GET https:\/\/api\.bilibili\.com\/x\/web-interface\/wbi\/view/.exec(again)?.[1]);

    assert.match(again, /inputs: bvid; signed by bilibili-wbi/);
    r.store.saveTool(r.sites.draft("bilibili", { ...draft, from: moved }), "repaired: wbi/view");
    r.sites.saved("bilibili");
    assert.deepEqual((await r.sites.call("bilibili", "video", { bvid: "BV7" })).value, { title: "视频标题", up: "UP主", views: 12345, parts: ["P1", "P2"] });
    assert.equal(r.store.needTool("bilibili", "video").current, 2);
    assert.equal(r.store.undo("bilibili", "video").tool.mode === "api" && r.store.needTool("bilibili", "video").tool.mode === "api" ? (r.store.needTool("bilibili", "video").tool as { request: { url: string } }).request.url : "", "https://api.bilibili.com/x/web-interface/view?bvid={bvid}");
});

test("UI mode from a run's steps; a renamed button breaks it at that step, and the model goes on from there", async () => {
    const r = rig();

    await r.sites.learnStart("bilibili", { url: "https://www.bilibili.com/ui-search" }, { word: "原神" });
    await r.sites.learnAct("bilibili", { do: "type", role: "textbox", name: "输入关键字", text: "原神" });

    const view = await r.sites.learnAct("bilibili", { do: "click", role: "button", name: "搜索" });

    assert.match(view, /API requests: none yet/);
    assert.match(view, /link "原神 结果1"/);

    const read = { list: "li.video-card", fields: { title: "a.title", url: "a.title@href", up: ".up" } };

    r.store.saveTool(r.sites.draft("bilibili", { name: "ui_search", description: "Search by the page", params: { word: { type: "string", description: "Words" } }, required: ["word"], effect: "read", mode: "ui", read }), "v1");
    r.sites.saved("bilibili");
    r.store.setEnabled("bilibili", "ui_search", true);

    const tool = r.store.needTool("bilibili", "ui_search").tool;

    assert.deepEqual(tool.mode === "ui" ? tool.steps : [], [
        { do: "open", url: "https://www.bilibili.com/ui-search" },
        { do: "type", role: "textbox", name: "输入关键字", text: "{word}" },
        { do: "click", role: "button", name: "搜索" },
    ]);
    assert.deepEqual((await r.sites.call("bilibili", "ui_search", { word: "黑神话" })).value, [
        { title: "黑神话 结果1", url: "https://www.bilibili.com/video/BVui1", up: "up1" },
        { title: "黑神话 结果2", url: "https://www.bilibili.com/video/BVui2", up: "up2" },
    ]);

    r.site.renamed = true;
    await assert.rejects(r.sites.call("bilibili", "ui_search", { word: "黑神话" }), (error: unknown) => {
        assert.ok(error instanceof SiteError && error.kind === "broken" && error.step === 3, String(error));
        assert.match(error.message, /Step 3: no button named "搜索"/);
        assert.match(error.message, /tab stays where step 3 broke, steps 1 to 2 done/);

        return true;
    });
    assert.equal(r.sites.learning("bilibili"), true, "a run starts where it broke");
    await r.sites.learnAct("bilibili", { do: "click", role: "button", name: "查找视频" });
    r.store.saveTool(r.sites.draft("bilibili", { name: "ui_search", description: "Search by the page", params: { word: { type: "string", description: "Words" } }, required: ["word"], effect: "read", mode: "ui", read }), "repaired: button renamed");
    r.sites.saved("bilibili");

    const repaired = r.store.needTool("bilibili", "ui_search");

    assert.equal(repaired.current, 2);
    assert.deepEqual(repaired.tool.mode === "ui" ? repaired.tool.steps.map((each) => (each.do === "type" ? each.text : each.do === "click" ? each.name : each.do)) : [], ["open", "{word}", "查找视频"]);
    assert.equal(((await r.sites.call("bilibili", "ui_search", { word: "x" })).value as unknown[]).length, 2);
});

test("one request at a time per site, the gap between calls, and the hour's count", async () => {
    const r = rig({ minSeconds: 5, perHour: 3 });

    await learnSearch(r);

    let first!: () => void;
    const hold = new Promise<void>((resolve) => (first = resolve));
    const order: string[] = [];
    const evaluate = r.tab.evaluate.bind(r.tab);

    r.tab.evaluate = async <T>(expression: string): Promise<T> => {
        if (order.length === 0) {
            order.push("a starts");
            await hold;
            order.push("a ends");
        } else {
            order.push("b starts");
        }

        return evaluate<T>(expression);
    };

    const a = r.sites.call("bilibili", "search", { keyword: "a" });
    const b = r.sites.call("bilibili", "search", { keyword: "b" });

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(order, ["a starts"], "b waits for a's turn");
    first();
    await Promise.all([a, b]);
    assert.deepEqual(order.slice(0, 3), ["a starts", "a ends", "b starts"]);
    assert.ok(r.slept.includes(5000), `b waited for the gap: ${r.slept.join(", ")}`);
    r.tab.evaluate = evaluate;

    await r.sites.call("bilibili", "search", { keyword: "c" });
    await assert.rejects(r.sites.call("bilibili", "search", { keyword: "d" }), (error: unknown) => error instanceof SiteError && error.kind === "limit" && /3 calls in the last hour, the most sites\.bilibili\.perHour allows/.test(error.message));

    const stop = new AbortController();

    stop.abort(new Error("Stopped by the person."));
    await assert.rejects(r.sites.call("bilibili", "search", { keyword: "e" }, stop.signal), /Stopped by the person/);
});

type Card = { id: string; form?: { type: string; action?: string; image?: string; word?: string }; resolve: (answer: { allow: boolean; by: string }) => void };

function fakeHost(role: "owner" | "guest" = "owner") {
    const cards: Card[] = [];
    const approvals = {
        request: (request: { id: string; form?: Card["form"] }) =>
            new Promise<{ allow: boolean; by: string }>((resolve) => {
                cards.push({ id: request.id, ...(request.form === undefined ? {} : { form: request.form }), resolve });
            }),
        answer: (id: string, answer: { allow: boolean; by: string }) => {
            const card = cards.find((each) => each.id === id);

            card?.resolve(answer);

            return card !== undefined;
        },
    };

    return { cards, host: { approvals: approvals as never, requesterOf: () => "me", people: () => [{ id: "me", name: "Tuan", role }] } };
}

const call = { conversationId: 7, taskId: "t1", callId: "c1" };
const text = (result: unknown) => (result as { output: { text: string }[] }).output.map((each) => each.text).join("\n");

test("Pi's tools: only tools that are on are offered (deferred); one that sends asks the owner each call; guests are refused", async () => {
    const r = rig();
    const { cards, host } = fakeHost();
    let on = true;
    const make = () => sitesExtension({ host, on: () => on, sites: () => r.sites, where: () => "its Chrome on devbox", signerIds: () => ["bilibili-wbi"], sleep: async () => {} });

    await learnSearch(r);
    r.store.saveTool(parseTool({ name: "comment", description: "Post a comment", params: { text: { type: "string", description: "Text" } }, required: ["text"], effect: "send", mode: "api", request: { method: "POST", url: "https://api.bilibili.com/x/v2/reply/add", body: "message={text}" } }, BILIBILI), "");
    r.store.setEnabled("bilibili", "comment", true);
    r.store.saveTool(parseTool({ name: "off_one", description: "Off", params: {}, required: [], effect: "read", mode: "api", request: { method: "GET", url: "https://api.bilibili.com/x/web-interface/popular" } }, BILIBILI), "");

    const tools = make().tools ?? [];
    const names = tools.map((each) => each.name);

    assert.ok(["site_list", "site_pack_save", "site_learn", "site_tool_save", "site_tool_set", "site_sign_in", "site_bilibili_search", "site_bilibili_comment"].every((name) => names.includes(name)), names.join(", "));
    assert.ok(!names.includes("site_bilibili_off_one"), "an off tool is not offered");

    const search = tools.find((each) => each.name === "site_bilibili_search")!;

    assert.equal(search.deferred, true);
    assert.deepEqual((search.parameters as { required: string[] }).required, ["keyword"]);
    assert.match(text(await search.execute({ keyword: "原神" }, call as never, {} as never)), /原神 第1集[\s\S]*replayed in \d+ ms, no model, no page read/);

    const comment = tools.find((each) => each.name === "site_bilibili_comment")!;
    const pending = comment.execute({ text: "hi" }, call as never, {} as never);

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(cards.at(-1)?.form?.type, "risky");
    assert.equal(cards.at(-1)?.form?.word, "send");

    const calls = r.site.apiCalls.length;

    cards.at(-1)!.resolve({ allow: false, by: "Tuan" });
    assert.match(text(await pending), /Tuan denied it on the card: nothing was sent to Bilibili/);
    assert.equal(r.site.apiCalls.length, calls, "nothing reached the site");

    on = false;
    assert.ok(!(make().tools ?? []).some((each) => each.name.startsWith("site_bilibili_")), "off: no site tool");
    assert.match(text(await (make().tools ?? []).find((each) => each.name === "site_list")!.execute({}, call as never, {} as never)), /Site tools are off: the owner turns them on with the setting sites\.enabled/);

    on = true;

    const guest = fakeHost("guest");
    const guestSearch = (sitesExtension({ host: guest.host, on: () => true, sites: () => r.sites, where: () => "", signerIds: () => [] }).tools ?? []).find((each) => each.name === "site_bilibili_search")!;

    assert.match(text(await guestSearch.execute({ keyword: "x" }, call as never, {} as never)), /only the owner's sessions use them/);
});

test("site_tool_save shows the whole tool on a card, tried once; Approve saves it off; site_tool_set on asks too", async () => {
    const r = rig();
    const { cards, host } = fakeHost();
    const tools = sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "its Chrome on devbox", signerIds: () => ["bilibili-wbi"] }).tools ?? [];
    const run = (name: string, args: Record<string, unknown>) => tools.find((each) => each.name === name)!.execute(args, call as never, {} as never);
    const learnt = text(await run("site_learn", { site: "bilibili", op: "open", url: "https://search.bilibili.com/all?keyword=%E5%8E%9F%E7%A5%9E", inputs: { keyword: "原神" } }));
    const seq = Number(/\[(\d+)\] GET https:\/\/api\.bilibili\.com\/x\/web-interface\/wbi\/search\/type/.exec(learnt)?.[1]);
    const saving = run("site_tool_save", {
        site: "bilibili",
        name: "search",
        description: "Search videos",
        params: { keyword: { type: "string", description: "Words" } },
        required: ["keyword"],
        effect: "read",
        mode: "api",
        from: seq,
        output: { path: "data.result", fields: { title: "title" }, text: "plain" },
        try: { keyword: "试" },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    const card = cards.at(-1)! as Card & { form: { text?: string; requests?: string[]; sample?: string } };

    assert.equal(card.form.type, "site");
    assert.equal(card.form.action, "tool");
    assert.match(card.form.requests![0]!, /^GET https:\/\/api\.bilibili\.com\/x\/web-interface\/wbi\/search\/type\?keyword=\{keyword\}&page=1&search_type=video.* \(signed again by bilibili-wbi at each call\)$/);
    assert.match(card.form.sample!, /试 第1集/);
    assert.match(card.form.text!, /"mode": "api"/);
    assert.equal(r.store.tool("bilibili", "search"), undefined, "nothing saved before Approve");
    card.resolve({ allow: true, by: "Tuan" });
    assert.match(text(await saving), /Saved site_bilibili_search as version 1, off/);

    const turning = run("site_tool_set", { site: "bilibili", name: "search", action: "on" });

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(cards.at(-1)!.form?.action, "on");
    cards.at(-1)!.resolve({ allow: true, by: "Tuan" });
    assert.match(text(await turning), /is on/);
    assert.equal(r.store.needTool("bilibili", "search").enabled, true);
});

test("site_sign_in qr: the site's code on a card as a picture, polled until the site says signed in, then checked", async () => {
    const r = rig();
    const { cards, host } = fakeHost();
    const tools = sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "", signerIds: () => ["bilibili-wbi"], sleep: async () => new Promise((resolve) => setTimeout(resolve, 5)) }).tools ?? [];
    const result = await tools.find((each) => each.name === "site_sign_in")!.execute({ site: "bilibili", way: "qr" }, call as never, {} as never);

    assert.equal(cards[0]?.form?.action, "qr");
    assert.match(cards[0]!.form!.image!, /^data:image\/png;base64,/);
    assert.equal(r.site.qrPolls, 2);
    assert.match(text(result), /Bilibili is signed in in its profile \(by its QR code\)/);
});

let app: App;

before(async () => {
    app = await openApp(scriptedModel());
});

after(async () => {
    await app.close();
    cleanUp();
});

test("the settings sites.*: off by default; each added site's settings, checked; nothing about where it runs is in the pack", async () => {
    const me = owner(app);
    const read = async (id: string) => appSettings(app).settings.find((each) => each.id === id)!.read(undefined);

    assert.equal(await read("sites.enabled"), "off");
    assert.ok(!appSettings(app).settings.some((each) => each.id.startsWith("sites.bilibili.")));
    assert.throws(() => app.sitesNow(), /Site tools are off: turn on the setting sites\.enabled/);
    assert.match(await app.setSitesEnabled(me, true), /Site tools are on\. Add a site with site_pack_save/);

    app.siteStore.savePack(BILIBILI);

    const ids = appSettings(app).settings.map((each) => each.id);

    assert.ok(["machine", "proxy", "mode", "stealth", "minSeconds", "perHour"].every((key) => ids.includes(`sites.bilibili.${key}`)));
    assert.equal(await read("sites.bilibili.machine"), "none");
    assert.equal(await read("sites.bilibili.mode"), "headless");
    await assert.rejects(app.setSiteSetting(me, "bilibili", "proxy", "socks5://relay; rm -rf ~"), /Not a proxy Chrome takes/);
    assert.match(await app.setSiteSetting(me, "bilibili", "proxy", "socks5://100.64.0.10:1080"), /sites\.bilibili\.proxy is socks5:\/\/100\.64\.0\.10:1080; no machine chosen yet/);
    await assert.rejects(app.setSiteSetting(me, "bilibili", "mode", "fast"), /headless or as a window/);
    await assert.rejects(app.setSiteSetting(me, "bilibili", "perHour", "0"), /1 to 10000/);
    assert.match(await app.setSiteSetting(me, "bilibili", "minSeconds", "10"), /one call every 10 s/);
    assert.throws(() => app.sitesNow().store.need("nope"), /There is no site nope/);
    await assert.rejects(app.setSitesEnabled({ ...me, role: "guest" }, false), /Only the owner/);
    assert.match(await app.setSitesEnabled(me, false), /Site tools are off/);
    assert.equal(app.config.site("bilibili").minSeconds, 10, "its settings stay");
});
