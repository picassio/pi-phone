// Site tools (PP-669, PP-670, PP-679, PP-683): a made-up site, Vidhub, played in a fake work tab (linkedom pages, scripts run in
// a vm as the tab's own world would, its requests heard by the network recorder over a fake DevTools connection). No
// site comes with the app: the pack is the test's own, and its signer (a made-up signature: an MD5 of the sorted query
// and a salt the site gives) is a script the pack carries, run only in the tab. A tool is learnt from a run, saved in
// versions, replayed without the page, signed again, refused in the site's own words, and repaired from the step that
// broke; Pi writes the pack's signer from the page's own code when a request looks signed. The tools are also called as
// the model calls them (repaired, checked against their schema, then run), with objects or JSON text. No network, no Chrome.
import { type App, cleanUp, openApp, owner, scriptedModel } from "./helpers.ts";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import vm from "node:vm";
import { parseHTML } from "linkedom";
import { looksSigned } from "../src/server/sites/learn.ts";
import { MD5_SOURCE } from "../src/server/sites/signers.ts";
import { Sites } from "../src/server/sites/sites.ts";
import { Jobs } from "../src/server/jobs.ts";
import { packText, parsePack, parseTool, plain, project, readPath } from "../src/server/sites/spec.ts";
import { SiteStore } from "../src/server/sites/store.ts";
import { sitesExtension } from "../src/server/sites/tools.ts";
import { type PackSigner, SiteError, type SitePack, type SiteTab } from "../src/server/sites/types.ts";
import { inputsIn, templateOf } from "../src/server/sites/learn.ts";
import { appSettings } from "../src/server/settings-registry.ts";

const SALT = "s4lt0f7h3d4y";
const md5 = (text: string) => createHash("md5").update(text).digest("hex");

/** The made-up signature, as Vidhub's page computes it: `ts` (seconds) and `sig`, an MD5 of the sorted query and the salt. */
function vhQuery(params: readonly [string, string][], seconds: number): string {
    const all = [...params.filter(([name]) => name !== "sig" && name !== "ts"), ["ts", String(seconds)] as [string, string]].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const query = all.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join("&");

    return `${query}&sig=${md5(query + SALT)}`;
}

/** The pack's signer, as Pi writes it from the page's code: run in the site's page, never in Node. */
const VH_SIGNER: PackSigner = {
    id: "vh-sig",
    adds: ["sig", "ts"],
    script: [
        "globalThis.__vhSignerRan = (globalThis.__vhSignerRan || 0) + 1;",
        "if (!request.state.salt) {",
        '    const keys = await site.json("https://api.vidhub.example/x/keys");',
        '    if (!keys.data || !keys.data.salt) throw new Error("no salt in " + JSON.stringify(keys).slice(0, 200));',
        "    request.state.salt = keys.data.salt;",
        "}",
        "const ts = String(Math.round(request.now / 1000));",
        "const all = { ...request.params, ts };",
        'const query = Object.keys(all).sort().map((name) => encodeURIComponent(name) + "=" + encodeURIComponent(all[name])).join("&");',
        "return { ts, sig: site.md5(query + request.state.salt) };",
    ].join("\n"),
};

/** The owner's pack of the made-up site, without a signer (Pi writes it in a test) and with one. */
const BARE: SitePack = {
    id: "vidhub",
    name: "Vidhub",
    origins: ["vidhub.example"],
    home: "https://www.vidhub.example/",
    signIn: {
        page: "https://passport.vidhub.example/login",
        qr: {
            generate: "https://passport.vidhub.example/x/qr/generate",
            link: "data.url",
            key: "data.qrcode_key",
            poll: "https://passport.vidhub.example/x/qr/poll?qrcode_key={key}",
            status: "data.code",
            done: [0],
            waiting: [86101, 86090],
            message: "data.message",
            seconds: 180,
        },
    },
    signedIn: { url: "https://api.vidhub.example/x/keys", path: "data.isLogin", equals: true },
    answer: { code: "code", message: "message", ok: [0], signedOut: [-101] },
};
const VIDHUB: SitePack = { ...BARE, signers: [VH_SIGNER] };

type Answer = { status: number; body: unknown; type?: string };
type Route = { html: string; scripts?: { url: string; source: string }[]; load?: (page: FakeTab) => Promise<void> };

/** The page's own code, as a site ships it: where `sig` is computed. */
const APP_JS = `!function(){var n=window.__vh={};n.sign=function(q,salt){q.ts=Math.round(Date.now()/1e3);var k=Object.keys(q).sort().map(function(e){return encodeURIComponent(e)+"="+encodeURIComponent(q[e])}).join("&");return k+"&sig="+md5(k+salt)};}();`;

/** The fake site's state: what it answers, and what it saw. */
class FakeVidhub {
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

    /** Vidhub's API: `{code, message, data}`; signed endpoints (`/x/s/`) check ts and sig. */
    api(url: URL): Answer {
        this.apiCalls.push(url.pathname + url.search);

        const ok = (data: unknown): Answer => ({ status: 200, body: { code: 0, message: "0", data } });

        if (url.pathname === "/x/keys") {
            // Signed out, it says so and still gives the salt (a signer reads it without the pack's code check).
            return { status: 200, body: { code: this.signedIn ? 0 : -101, message: this.signedIn ? "0" : "账号未登录", data: { isLogin: this.signedIn, salt: SALT } } };
        }

        if (this.risk) {
            return { status: 412, body: { code: -352, message: "风控校验失败", data: { v_voucher: "voucher_x" } } };
        }

        if (url.pathname.startsWith("/x/s/")) {
            const params = [...url.searchParams];
            const ts = Number(url.searchParams.get("ts"));
            const expected = vhQuery(params, ts).split("&sig=")[1];

            if (url.searchParams.get("sig") !== expected || Math.abs(this.clock.now / 1000 - ts) > 300) {
                return { status: 200, body: { code: -403, message: "签名错误" } };
            }
        }

        if (url.pathname === "/x/s/search") {
            const keyword = url.searchParams.get("keyword") ?? "";

            return ok({
                page: Number(url.searchParams.get("page") ?? 1),
                result: [1, 2, 3].map((n) => ({ id: `VH${n}${keyword.length}`, title: `<em class="keyword">${keyword}</em> 第${n}集 &amp; 更多`, author: `up${n}`, play: n * 1000 })),
            });
        }

        if ((url.pathname === "/x/view" && !this.moved) || (url.pathname === "/x/s/view" && this.moved)) {
            return ok({ id: url.searchParams.get("id"), title: "视频标题", owner: { name: "UP主" }, stat: { view: 12345, like: 99 }, pages: [{ part: "P1" }, { part: "P2" }] });
        }

        if (url.pathname === "/x/history") {
            return this.signedIn ? ok({ list: [{ title: "看过的", id: "VHh" }] }) : { status: 200, body: { code: -101, message: "账号未登录" } };
        }

        if (url.pathname === "/x/qr/generate") {
            return ok({ url: "https://passport.vidhub.example/scan?qrcode_key=k1", qrcode_key: "k1" });
        }

        if (url.pathname === "/x/qr/poll") {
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
        const signed = (path: string, params: [string, string][]) => `https://api.vidhub.example${path}?${vhQuery(params, Math.round(this.clock.now / 1000))}`;
        const scripts = [{ url: "https://s1.vidhub.example/app.js", source: APP_JS }];

        if (url.hostname === "search.vidhub.example") {
            const keyword = url.searchParams.get("keyword") ?? "";

            return {
                html: `<html><head><title>${keyword}-Vidhub</title></head><body><input placeholder="搜索" value="${keyword}"></body></html>`,
                scripts,
                load: async (page) => {
                    await page.pageFetch("https://api.vidhub.example/x/keys");
                    await page.pageFetch(signed("/x/s/search", [["type", "video"], ["keyword", keyword], ["page", "1"], ["web_location", "1430654"]]));
                    await page.pageFetch("https://data.vidhub.example/log/web?track=1", "Image");
                },
            };
        }

        if (url.pathname.startsWith("/video/")) {
            const id = url.pathname.split("/")[2]!;

            return {
                html: `<html><head><title>视频</title></head><body><h1>视频标题</h1></body></html>`,
                scripts,
                load: async (page) => {
                    await page.pageFetch(this.moved ? signed("/x/s/view", [["id", id]]) : `https://api.vidhub.example/x/view?id=${id}`);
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

                        doc.querySelector("#results")!.innerHTML = [1, 2].map((n) => `<li class="video-card"><a href="/video/VHui${n}" class="title">${word} 结果${n}</a><span class="up">up${n}</span></li>`).join("");
                    });
                },
            };
        }

        return { html: `<html><head><title>Vidhub</title></head><body><a href="/popular">热门</a></body></html>`, scripts };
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
    #route: Route | undefined;
    #id = 0;
    #enabled = false;
    readonly site: FakeVidhub;

    constructor(site: FakeVidhub) {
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

            const scripts = this.#route?.scripts ?? [];

            if (method === "Debugger.enable") {
                scripts.forEach((each, index) => this.#tell("Debugger.scriptParsed", { scriptId: String(index + 1), url: each.url }));
            }

            if (method === "Debugger.searchInContent") {
                const source = scripts[Number(params.scriptId) - 1]?.source ?? "";

                return { result: source.includes(String(params.query)) ? [{ lineNumber: 0, lineContent: source }] : [] } as unknown as T;
            }

            if (method === "Debugger.getScriptSource") {
                return { scriptSource: scripts[Number(params.scriptId) - 1]?.source ?? "" } as unknown as T;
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

    #tell(method: string, params: Record<string, unknown>): void {
        for (const listener of this.#listeners.get(method) ?? []) {
            listener(params);
        }
    }

    #emit(method: string, params: Record<string, unknown>): void {
        if (this.#enabled) {
            this.#tell(method, params);
        }
    }

    /** A request of the page (its scripts, or the world's fetch): to the fake API, heard by the recorder. */
    async pageFetch(raw: string, type = "Fetch", method = "GET"): Promise<{ status: number; type: string; text: string }> {
        const url = new URL(raw);
        const requestId = `r${++this.#id}`;
        const at = this.site.clock.now / 1000;

        this.#emit("Network.requestWillBeSent", { requestId, request: { url: raw, method, headers: { accept: "*/*" } }, type, timestamp: at, wallTime: at });

        const answer: Answer = url.hostname === "api.vidhub.example" || url.hostname === "passport.vidhub.example" ? this.site.api(url) : { status: 200, body: "", type: "image/gif" };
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

        this.#route = route;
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
            TextEncoder,
            crypto: globalThis.crypto,
            setTimeout,
            clearTimeout,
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

type Rig = { clock: { now: number }; site: FakeVidhub; tab: FakeTab; store: SiteStore; sites: Sites; slept: number[]; logs: string[]; dir: string; jobs: Jobs };

function rig(limits = { minSeconds: 3, perHour: 120 }, pack: SitePack = VIDHUB): Rig {
    const clock = { now: 1_766_000_000_000 };
    const site = new FakeVidhub(clock);
    const tab = new FakeTab(site);
    const dir = mkdtempSync(join(tmpdir(), "sites-"));
    const store = new SiteStore(dir, () => clock.now);
    const slept: number[] = [];
    const logs: string[] = [];
    const jobs = new Jobs({ dataDir: dir });
    const sites = new Sites({
        store,
        jobs,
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

    store.savePack(pack, "the owner's own pack");

    return { clock, site, tab, store, sites, slept, logs, dir, jobs };
}

const SEARCH_PAGE = "https://search.vidhub.example/all?keyword=%E5%8E%9F%E7%A5%9E";
const searchSeq = (words: string) => Number(/\[(\d+)\] GET https:\/\/api\.vidhub\.example\/x\/s\/search/.exec(words)?.[1]);
const keyCalls = (r: Rig) => r.site.apiCalls.filter((each) => each.startsWith("/x/keys")).length;

/** Learn the search tool from a run on its page, and save it on. */
async function learnSearch(r: Rig): Promise<void> {
    const words = await r.sites.learnStart("vidhub", { url: SEARCH_PAGE }, { keyword: "原神" });
    const seq = searchSeq(words);

    assert.ok(seq > 0, words);

    const tool = r.sites.draft("vidhub", {
        name: "search",
        description: "Search Vidhub's videos",
        params: { keyword: { type: "string", description: "Words to search" } },
        required: ["keyword"],
        effect: "read",
        mode: "api",
        from: seq,
        output: { path: "data.result", fields: { id: "id", title: "title", up: "author", plays: "play" }, text: "plain" },
    });

    r.store.saveTool(tool, "learnt");
    r.store.setEnabled("vidhub", "search", true);
    r.sites.saved("vidhub");
}

test("site_pack_save takes only the owner's own pack: no preset (PP-679)", async () => {
    const r = rig();
    const { host } = fakeHost();
    const save = (sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "" }).tools ?? []).find((each) => each.name === "site_pack_save")!;

    assert.ok(!Object.keys((save.parameters as { properties: Record<string, unknown> }).properties).includes("preset"));
    assert.match(text(await save.execute({ preset: "vidhub" } as never, call as never, {} as never)), /Give a pack \(with tools, to bring them too\), or remove, undo, restore or versions/);
});

test("a signer's md5 in the page is MD5: UTF-8, every block boundary", () => {
    const hash = vm.runInContext(`(${MD5_SOURCE})`, vm.createContext({ TextEncoder })) as (text: string) => string;

    for (const each of ["", "a", "abc", "原神 黑神话", "x".repeat(55), "y".repeat(56), "z".repeat(63), "w".repeat(64), "v".repeat(200), "keyword=%E5%8E%9F&ts=1702204169s4lt"]) {
        assert.equal(hash(each), md5(each), JSON.stringify(each));
    }
});

test("packs and tools are checked whole: origins, parameters, signers as scripts of the pack, and effects that fit", () => {
    const pack = parsePack(VIDHUB);

    assert.deepEqual(pack.signers, [VH_SIGNER]);
    assert.throws(() => parsePack({ ...VIDHUB, signers: ["vh-sig"] }), /signers\[0\] is \{id, adds, script, ms\?\}/);
    assert.throws(() => parsePack({ ...VIDHUB, signers: [{ ...VH_SIGNER, script: " " }] }), /signers\[0\]\.script is missing/);
    assert.throws(() => parsePack({ ...VIDHUB, signers: [{ ...VH_SIGNER, adds: [] }] }), /signers\[0\]\.adds is a list/);
    assert.throws(() => parsePack({ ...VIDHUB, signers: [{ ...VH_SIGNER, ms: 60_000 }] }), /from 100 to 15000/);
    assert.throws(() => parsePack({ ...VIDHUB, signers: [VH_SIGNER, VH_SIGNER] }), /Two signers are called vh-sig/);
    assert.throws(() => parsePack({ ...VIDHUB, home: "https://evil.example/" }), /not on Vidhub's origins/);
    assert.throws(() => parsePack({ ...VIDHUB, id: "Vid Hub" }), /lower case/);

    const base = { name: "x", description: "d", params: { q: { type: "string", description: "q" } }, required: ["q"], mode: "api" };

    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.other.example/?q={q}" } }, pack), /not on Vidhub's origins/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.vidhub.example/x?q={nope}" } }, pack), /\{nope\}, which are not parameters/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "POST", url: "https://api.vidhub.example/x?q={q}" } }, pack), /give its effect/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.vidhub.example/checkout?q={q}" } }, pack), /checkout: its effect is not read/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.vidhub.example/x?q={q}", signer: "other" } }, pack), /not one of Vidhub's signers \(vh-sig\)/);
    assert.throws(() => parseTool({ ...base, effect: "read", request: { method: "GET", url: "https://api.vidhub.example/x?q={q}", signer: "vh-sig" } }, parsePack(BARE)), /none: add one to the pack with site_pack_save/);
    assert.throws(
        () => parseTool({ ...base, mode: "ui", effect: "read", steps: [{ do: "open", url: "https://www.vidhub.example/" }, { do: "click", name: "删除" }], read: { list: "li", fields: { t: "" } } }, pack),
        /Step 2 clicks "删除" \(删除\): its effect is not read/,
    );
    assert.equal(parseTool({ ...base, effect: "send", request: { method: "POST", url: "https://api.vidhub.example/x/v2/reply/add?q={q}" } }, pack).effect, "send");
    assert.throws(() => parseTool({ ...base, effect: "read", mode: "magic" }, pack), /mode is "api"/);
    // The owner reads the script as code, not as one line of JSON.
    assert.match(packText(pack), /"script": "\(below\)"[^]*\/\/ signer vh-sig: writes sig, ts; runs in Vidhub's page\nglobalThis\.__vhSignerRan/);
});

test("paths, plain text and output: lists, a[].b, and a missing path is broken", () => {
    const json = { data: { result: [{ t: "<em>a</em> &amp; b", pages: [{ part: "P1" }, { part: "P2" }] }] } };

    assert.deepEqual(readPath(json, "data.result.0.pages[].part"), ["P1", "P2"]);
    assert.equal(plain("<em class=\"keyword\">原神</em> &amp; &#39;x&#39;"), "原神 & 'x'");
    assert.deepEqual(project(json, { path: "data.result", fields: { title: "t", parts: "pages[].part" }, text: "plain" }, 2), [{ title: "a & b", parts: ["P1", "P2"] }]);
    assert.throws(() => project(json, { path: "data.list" }, 2), (error: unknown) => error instanceof SiteError && error.kind === "broken" && /no data\.list/.test(error.message));
    assert.throws(() => project(json, { path: "data.result", fields: { gone: "nope" } }, 2), /No item of data\.result has gone \(nope\)/);
});

test("a recorded address becomes a template: inputs as parameters, a signer's names out, masked values refused by name; a signature is seen", () => {
    const url = "https://api.vidhub.example/x/s/search?keyword=%E5%8E%9F%E7%A5%9E&page=1&ts=1766000000&type=video&sig=[masked]";

    assert.deepEqual(inputsIn(url, { keyword: "原神", page: "1" }), ["keyword", "page"]);
    assert.equal(templateOf(url, { keyword: "原神" }, { signer: VH_SIGNER }), "https://api.vidhub.example/x/s/search?keyword={keyword}&page=1&type=video");
    assert.equal(templateOf(url, { keyword: "原神" }, { signer: VH_SIGNER, set: { page: "{page}" } }), "https://api.vidhub.example/x/s/search?keyword={keyword}&page={page}&type=video");
    assert.throws(() => templateOf(url, { keyword: "原神" }), /sig is masked or cut/);
    assert.equal(templateOf("https://www.vidhub.example/video/VH1xx", { id: "VH1xx" }), "https://www.vidhub.example/video/{id}");
    assert.deepEqual(looksSigned(url), ["sig", "ts"]);
    assert.deepEqual(looksSigned("https://api.example.com/x?w_rid=0123456789abcdef0123456789abcdef&wts=1766000000&q=1"), ["w_rid", "wts"]);
    assert.deepEqual(looksSigned("https://api.example.com/x?page=1&ts=1766000000"), [], "a time alone is no signature");
});

test("learn once, then replay without the page: signed again by the pack's own script in the page, its state kept between calls", async () => {
    const r = rig();

    await learnSearch(r);

    const stored = r.store.needTool("vidhub", "search");

    assert.equal(stored.tool.mode, "api");
    assert.equal(stored.tool.request.url, "https://api.vidhub.example/x/s/search?keyword={keyword}&page=1&type=video&web_location=1430654");
    assert.equal(stored.tool.request.signer, "vh-sig");
    assert.equal(stored.tool.page, "https://search.vidhub.example/all?keyword={keyword}");

    // Ten minutes on: the learnt address's ts is stale, so only a request signed again is taken.
    r.clock.now += 10 * 60_000;

    const navigations = r.tab.navigations;
    const scripts = r.tab.scripts.length;
    const keys = keyCalls(r);
    const called = await r.sites.call("vidhub", "search", { keyword: "黑神话" });

    assert.deepEqual(called.value, [1, 2, 3].map((n) => ({ id: `VH${n}3`, title: `黑神话 第${n}集 & 更多`, up: `up${n}`, plays: n * 1000 })));
    assert.equal(r.tab.navigations, navigations, "no page loaded: the tab stands on the site");

    const ran = r.tab.scripts.slice(scripts);

    assert.ok(ran.some((script) => script.includes(VH_SIGNER.script)), "the pack's script ran in the page's world");
    assert.ok(ran.every((script) => script.includes('credentials: "include"')), "only the site's own requests and the signer ran in the page: no page read");
    assert.equal((globalThis as Record<string, unknown>).__vhSignerRan, undefined, "never in Node");

    const last = new URL(`https://api.vidhub.example${r.site.apiCalls.at(-1)}`);

    assert.equal(last.searchParams.get("keyword"), "黑神话");
    assert.equal(last.searchParams.get("ts"), String(Math.round(r.clock.now / 1000)));
    assert.equal(keyCalls(r), keys + 1, "the salt asked of the site once");

    r.clock.now += 60_000;
    await r.sites.call("vidhub", "search", { keyword: "x" });
    assert.equal(keyCalls(r), keys + 1, "kept in the signer's state for the next call");
});

test("a signer is held to its limits: its time, the names it may set, its errors said with how to fix it in the pack", async () => {
    const tool = { name: "search", description: "Search", params: { keyword: { type: "string", description: "Words" } }, required: ["keyword"], effect: "read", mode: "api", request: { method: "GET", url: "https://api.vidhub.example/x/s/search?keyword={keyword}", signer: "vh-sig" } };
    const withScript = (script: string, ms?: number) => {
        const r = rig(undefined, { ...BARE, signers: [{ ...VH_SIGNER, script, ...(ms === undefined ? {} : { ms }) }] });

        r.store.saveTool(parseTool(tool, r.store.need("vidhub")), "");
        r.store.setEnabled("vidhub", "search", true);

        return r;
    };
    // A signer that fails is the pack's to fix: no repair of the tool is offered.
    const broken = (pattern: RegExp) => (error: unknown) => error instanceof SiteError && error.kind === "setup" && pattern.test(error.message) && /site_learn op=code text=sig[^]*site_pack_save/.test(error.message) && !/Repair:/.test(error.message);

    const started = Date.now();

    await assert.rejects(withScript("await new Promise(() => {});", 150).sites.call("vidhub", "search", { keyword: "x" }), broken(/Vidhub's signer vh-sig failed in its page: it ran longer than 150 ms/));
    assert.ok(Date.now() - started < 3000, "stopped at its time");
    await assert.rejects(withScript('return { sig: "a", page: "2" };').sites.call("vidhub", "search", { keyword: "x" }), broken(/set page, which it does not add \(adds: sig, ts\) and the query does not have/));
    await assert.rejects(withScript('throw new Error("no salt");').sites.call("vidhub", "search", { keyword: "x" }), broken(/failed in its page: no salt/));
    await assert.rejects(withScript("return 5;").sites.call("vidhub", "search", { keyword: "x" }), broken(/it returned number, not the query values to set/));
    await assert.rejects(withScript("return { sig: typeof process + typeof require };").sites.call("vidhub", "search", { keyword: "x" }), /code -403: "签名错误"/, "the page's world has no Node in it: the made-up signature is wrong, as the site says");
});

test("the site's refusals come back verbatim: -352 from its bot check (the signer starts again), -101 signed out as a sign-in", async () => {
    const r = rig();

    await learnSearch(r);
    await r.sites.call("vidhub", "search", { keyword: "a" });

    const keys = keyCalls(r);

    r.site.risk = true;
    await assert.rejects(
        r.sites.call("vidhub", "search", { keyword: "x" }),
        (error: unknown) => error instanceof SiteError && error.kind === "said" && /Vidhub answered code -352: "风控校验失败" \(HTTP 412; its answer: \{"code":-352/.test(error.message),
    );
    r.site.risk = false;
    await r.sites.call("vidhub", "search", { keyword: "y" });
    assert.equal(keyCalls(r), keys + 1, "after a refusal the signer asks for its keys again");

    r.store.saveTool(
        parseTool({ name: "history", description: "My watch history", params: {}, required: [], effect: "read", mode: "api", request: { method: "GET", url: "https://api.vidhub.example/x/history?ps=20" }, output: { path: "data.list" } }, VIDHUB),
        "",
    );
    r.store.setEnabled("vidhub", "history", true);
    await assert.rejects(
        r.sites.call("vidhub", "history", {}),
        (error: unknown) => error instanceof SiteError && error.kind === "signin" && /code -101: "账号未登录".*site_sign_in site=vidhub/.test(error.message),
    );
    await assert.rejects(r.sites.call("vidhub", "history", { nope: 1 }), /nope: not parameters/);
});

test("Pi writes the signer: a request that looks signed is not saved without one; code shows the page's own; the pack's new version signs it; undo goes back", async () => {
    const r = rig(undefined, BARE);
    const words = await r.sites.learnStart("vidhub", { url: SEARCH_PAGE }, { keyword: "原神" });
    const seq = searchSeq(words);

    assert.match(words, /\/x\/s\/search\?[^\n]*; inputs: keyword; looks signed \(sig, ts\) and the pack has no signer for it: write one \(site_learn op=code text=sig\)/);

    const draft = { name: "search", description: "Search", params: { keyword: { type: "string" as const, description: "Words" } }, required: ["keyword"], effect: "read" as const, mode: "api" as const, from: seq, output: { path: "data.result" } };

    assert.throws(() => r.sites.draft("vidhub", draft), /Request \d+ looks signed \(sig, ts\): sent again, its old signature would be refused[^]*site_learn site=vidhub op=code text=sig[^]*signers: \[\{id, adds: \["sig","ts"\], script\}\]/);

    const code = await r.sites.learnCode("vidhub", "sig=");

    assert.match(code, /"sig=" in the page's code \(1 place\):\n\n\[1\] https:\/\/s1\.vidhub\.example\/app\.js at \d+:\n.*md5\(k\+salt\)/);
    assert.match(await r.sites.learnCode("vidhub", "nothing-like-this"), /None of the page's 1 scripts holds/);

    // Pi writes the signer as the page computes it; the owner approves the pack's new version (site_pack_save's card).
    assert.equal(r.store.savePack(VIDHUB, "a signer for sig, ts").current, 2);
    r.sites.packChanged("vidhub");

    const again = await r.sites.learnStart("vidhub", { url: SEARCH_PAGE }, { keyword: "原神" });

    assert.match(again, /inputs: keyword; signed by the pack's signer vh-sig/);
    r.store.saveTool(r.sites.draft("vidhub", { ...draft, from: searchSeq(again) }), "signed");
    r.store.setEnabled("vidhub", "search", true);
    r.sites.saved("vidhub");
    assert.equal(((await r.sites.call("vidhub", "search", { keyword: "黑神话" })).value as unknown[]).length, 3);

    // Undo: the pack without its signer; the tool that needs it is not read, and says why.
    assert.equal(r.store.packBefore("vidhub"), 1);
    r.store.restorePack("vidhub", 1);
    assert.equal(r.store.tool("vidhub", "search"), undefined);
    assert.match(r.store.problems().join("\n"), /sites\/tools\/vidhub\/search\.json: request\.signer vh-sig is not one of Vidhub's signers/);
    r.store.restorePack("vidhub", 2);
    assert.deepEqual(r.store.packVersions("vidhub").versions.map((each) => each.note), ["the owner's own pack", "a signer for sig, ts"]);
    assert.equal(((await r.sites.call("vidhub", "search", { keyword: "x" })).value as unknown[]).length, 3);
});

test("a pack file saved before packs had versions is not read, and says how to add it again", () => {
    const r = rig();

    mkdirSync(join(r.dir, "sites", "packs"), { recursive: true });
    writeFileSync(join(r.dir, "sites", "packs", "old.json"), JSON.stringify({ ...BARE, id: "old" }));
    assert.deepEqual(r.store.packs().map((each) => each.id), ["vidhub"]);
    assert.match(r.store.problems().join("\n"), /sites\/packs\/old\.json: it is no versioned pack \(one saved before PP-679\): add the site again with site_pack_save/);
});

test("a tool is installed off, versioned, and undone; an off tool is not called", async () => {
    const r = rig();
    const tool = parseTool({ name: "popular", description: "Popular now", params: { pn: { type: "integer", description: "Page", default: 1 } }, required: [], effect: "read", mode: "api", request: { method: "GET", url: "https://api.vidhub.example/x/popular?ps=20&pn={pn}" } }, VIDHUB);

    assert.equal(r.store.saveTool(tool, "first").enabled, false);
    await assert.rejects(r.sites.call("vidhub", "popular", {}), /is off: the owner turns it on/);
    r.store.setEnabled("vidhub", "popular", true);

    const second = r.store.saveTool({ ...tool, description: "Popular now, page by page" }, "second");

    assert.equal(second.current, 2);
    assert.equal(second.enabled, true, "an edit keeps it on");
    assert.equal(r.store.undo("vidhub", "popular").tool.description, "Popular now");
    assert.equal(r.store.restore("vidhub", "popular", 2).current, 2);
    assert.deepEqual(r.store.versions("vidhub", "popular").versions.map((each) => each.note), ["first", "second"]);
});

test("repair, API: the site moved its endpoint; the call says where it broke and how to learn it again; version 2 works, undo goes back", async () => {
    const r = rig();
    const words = await r.sites.learnStart("vidhub", { url: "https://www.vidhub.example/video/VH1ab" }, { id: "VH1ab" });
    const seq = Number(/\[(\d+)\] GET https:\/\/api\.vidhub\.example\/x\/view/.exec(words)?.[1]);
    const draft = { name: "video", description: "A video's info", params: { id: { type: "string" as const, description: "Its id" } }, required: ["id"], effect: "read" as const, mode: "api" as const, output: { path: "data", fields: { title: "title", up: "owner.name", views: "stat.view", parts: "pages[].part" } } };

    r.store.saveTool(r.sites.draft("vidhub", { ...draft, from: seq }), "v1");
    r.store.setEnabled("vidhub", "video", true);
    r.sites.saved("vidhub");
    assert.deepEqual((await r.sites.call("vidhub", "video", { id: "VH9" })).value, { title: "视频标题", up: "UP主", views: 12345, parts: ["P1", "P2"] });

    r.site.moved = true;
    await assert.rejects(r.sites.call("vidhub", "video", { id: "VH9" }), (error: unknown) => {
        assert.ok(error instanceof SiteError && error.kind === "broken" && error.step === 1, String(error));
        assert.match(error.message, /Step 1 \(GET https:\/\/api\.vidhub\.example\/x\/view\): HTTP 404/);
        assert.match(error.message, /Repair: learn it again from https:\/\/www\.vidhub\.example\/video\/VH9: site_learn site=vidhub op=open url=https:\/\/www\.vidhub\.example\/video\/VH9 inputs=\{"id":"VH9"\}.*site_tool_save site=vidhub name=video \(version 2/);

        return true;
    });

    // The model does as the error says: learns again from the page, saves version 2.
    const again = await r.sites.learnStart("vidhub", { url: "https://www.vidhub.example/video/VH9" }, { id: "VH9" });
    const moved = Number(/\[(\d+)\] GET https:\/\/api\.vidhub\.example\/x\/s\/view/.exec(again)?.[1]);

    assert.match(again, /inputs: id; signed by the pack's signer vh-sig/);
    r.store.saveTool(r.sites.draft("vidhub", { ...draft, from: moved }), "repaired: s/view");
    r.sites.saved("vidhub");
    assert.deepEqual((await r.sites.call("vidhub", "video", { id: "VH7" })).value, { title: "视频标题", up: "UP主", views: 12345, parts: ["P1", "P2"] });
    assert.equal(r.store.needTool("vidhub", "video").current, 2);

    const undone = r.store.undo("vidhub", "video").tool;

    assert.equal(undone.mode === "api" ? undone.request.url : "", "https://api.vidhub.example/x/view?id={id}");
});

test("UI mode from a run's steps; a renamed button breaks it at that step, and the model goes on from there", async () => {
    const r = rig();

    await r.sites.learnStart("vidhub", { url: "https://www.vidhub.example/ui-search" }, { word: "原神" });
    await r.sites.learnAct("vidhub", { do: "type", role: "textbox", name: "输入关键字", text: "原神" });

    const view = await r.sites.learnAct("vidhub", { do: "click", role: "button", name: "搜索" });

    assert.match(view, /API requests: none yet/);
    assert.match(view, /link "原神 结果1"/);

    const read = { list: "li.video-card", fields: { title: "a.title", url: "a.title@href", up: ".up" } };

    r.store.saveTool(r.sites.draft("vidhub", { name: "ui_search", description: "Search by the page", params: { word: { type: "string", description: "Words" } }, required: ["word"], effect: "read", mode: "ui", read }), "v1");
    r.sites.saved("vidhub");
    r.store.setEnabled("vidhub", "ui_search", true);

    const tool = r.store.needTool("vidhub", "ui_search").tool;

    assert.deepEqual(tool.mode === "ui" ? tool.steps : [], [
        { do: "open", url: "https://www.vidhub.example/ui-search" },
        { do: "type", role: "textbox", name: "输入关键字", text: "{word}" },
        { do: "click", role: "button", name: "搜索" },
    ]);
    assert.deepEqual((await r.sites.call("vidhub", "ui_search", { word: "黑神话" })).value, [
        { title: "黑神话 结果1", url: "https://www.vidhub.example/video/VHui1", up: "up1" },
        { title: "黑神话 结果2", url: "https://www.vidhub.example/video/VHui2", up: "up2" },
    ]);

    r.site.renamed = true;
    await assert.rejects(r.sites.call("vidhub", "ui_search", { word: "黑神话" }), (error: unknown) => {
        assert.ok(error instanceof SiteError && error.kind === "broken" && error.step === 3, String(error));
        assert.match(error.message, /Step 3: no button named "搜索"/);
        assert.match(error.message, /tab stays where step 3 broke, steps 1 to 2 done/);

        return true;
    });
    assert.equal(r.sites.learning("vidhub"), true, "a run starts where it broke");
    await r.sites.learnAct("vidhub", { do: "click", role: "button", name: "查找视频" });
    r.store.saveTool(r.sites.draft("vidhub", { name: "ui_search", description: "Search by the page", params: { word: { type: "string", description: "Words" } }, required: ["word"], effect: "read", mode: "ui", read }), "repaired: button renamed");
    r.sites.saved("vidhub");

    const repaired = r.store.needTool("vidhub", "ui_search");

    assert.equal(repaired.current, 2);
    assert.deepEqual(repaired.tool.mode === "ui" ? repaired.tool.steps.map((each) => (each.do === "type" ? each.text : each.do === "click" ? each.name : each.do)) : [], ["open", "{word}", "查找视频"]);
    assert.equal(((await r.sites.call("vidhub", "ui_search", { word: "x" })).value as unknown[]).length, 2);
});

test("a learning run is a job: a line per move, done when stopped, and one a restart cut off says so once with its moves (PP-731)", async () => {
    const r = rig();

    await r.sites.learnStart("vidhub", { url: "https://www.vidhub.example/ui-search" }, { word: "原神" });
    await r.sites.learnAct("vidhub", { do: "type", role: "textbox", name: "输入关键字", text: "原神" });
    await assert.rejects(r.sites.learnAct("vidhub", { do: "open", url: "https://elsewhere.example/" }));
    r.sites.learnStop("vidhub");
    await r.jobs.flush();

    const [stopped] = r.jobs.list({ kind: "sites.learn" });

    assert.equal(stopped?.phase, "done");
    assert.equal(stopped?.key, "vidhub");
    assert.equal(stopped?.status, "stopped");
    assert.deepEqual(stopped?.result, { steps: 2 });
    assert.match(stopped?.output.text ?? "", /^open https:\/\/www\.vidhub\.example\/ui-search\ntype "原神" into textbox "输入关键字"\nopen https:\/\/elsewhere\.example\/: failed \(.+\)\n$/);

    // A run the server stopped under (a crash: its job still running on disk).
    await r.sites.learnStart("vidhub", { url: "https://www.vidhub.example/ui-search" }, { word: "原神" });
    await r.sites.learnAct("vidhub", { do: "click", role: "button", name: "搜索" });
    await r.jobs.flush();

    const jobs = new Jobs({ dataDir: r.dir });
    const [cut] = jobs.list({ kind: "sites.learn", phase: "interrupted" });

    assert.equal(jobs.interrupted.length, 1);
    assert.match(cut?.output.text ?? "", /open .*ui-search\nclick button "搜索"\n/);

    const after = new Sites({
        store: r.store,
        jobs,
        engine: () => {
            throw new Error("no Chrome in tests");
        },
        limits: () => ({ minSeconds: 3, perHour: 120 }),
        machineName: () => "devbox",
        show: () => ({ open: async () => "opened", close: async () => {} }),
        placesChanged: () => {},
        log: () => {},
        now: () => r.clock.now,
        sleep: async (ms) => {
            r.clock.now += ms;
        },
        tab: async () => r.tab,
        waitMs: 1000,
        quietMs: 500,
        settleMs: 3000,
    });

    await assert.rejects(after.learnView("vidhub"), /cut off when pi-phone restarted; its moves were:\nopen .*ui-search\nclick button "搜索"\n\. Start one again/);
    await assert.rejects(after.learnView("vidhub"), /No learning run of vidhub is open/, "told once");

    // A clean stop of the server interrupts the open run too.
    await after.learnStart("vidhub", { here: true }, { word: "原神" });
    await after.stop({ browsers: false, restarting: true });
    assert.deepEqual(jobs.list({ kind: "sites.learn" }).map((each) => each.phase).sort(), ["done", "interrupted", "interrupted"]);
});

test("one request at a time per site, the gap between calls, and the hour's count", async () => {
    const r = rig({ minSeconds: 5, perHour: 3 });

    await learnSearch(r);

    let first!: () => void;
    const hold = new Promise<void>((resolve) => (first = resolve));
    const order: string[] = [];
    const evaluate = r.tab.evaluate.bind(r.tab);

    // Each call signs (one script in the page) and then asks the site (another): a's first holds until let go.
    r.tab.evaluate = async <T>(expression: string): Promise<T> => {
        const who = expression.includes('"keyword":"a"') || expression.includes("keyword=a") ? "a" : "b";

        if (who === "a" && !order.includes("a starts")) {
            order.push("a starts");
            await hold;
            order.push("a ends");
        } else if (who === "b" && !order.includes("b starts")) {
            order.push("b starts");
        }

        return evaluate<T>(expression);
    };

    const a = r.sites.call("vidhub", "search", { keyword: "a" });
    const b = r.sites.call("vidhub", "search", { keyword: "b" });

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(order, ["a starts"], "b waits for a's turn");
    first();
    await Promise.all([a, b]);
    assert.deepEqual(order, ["a starts", "a ends", "b starts"]);
    assert.ok(r.slept.includes(5000), `b waited for the gap: ${r.slept.join(", ")}`);
    r.tab.evaluate = evaluate;

    await r.sites.call("vidhub", "search", { keyword: "c" });
    await assert.rejects(r.sites.call("vidhub", "search", { keyword: "d" }), (error: unknown) => error instanceof SiteError && error.kind === "limit" && /3 calls in the last hour, the most sites\.vidhub\.perHour allows/.test(error.message));

    const stop = new AbortController();

    stop.abort(new Error("Stopped by the person."));
    await assert.rejects(r.sites.call("vidhub", "search", { keyword: "e" }, stop.signal), /Stopped by the person/);
});

type Card = { id: string; form?: { type: string; action?: string; image?: string; word?: string; text?: string; diff?: string; signers?: string[]; requests?: string[]; from?: number; to?: number }; resolve: (answer: { allow: boolean; by: string }) => void };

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
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("Pi's tools: only tools that are on are offered (deferred); one that sends asks the owner each call; guests are refused", async () => {
    const r = rig();
    const { cards, host } = fakeHost();
    let on = true;
    const make = () => sitesExtension({ host, on: () => on, sites: () => r.sites, where: () => "its Chrome on devbox", sleep: async () => {} });

    await learnSearch(r);
    r.store.saveTool(parseTool({ name: "comment", description: "Post a comment", params: { text: { type: "string", description: "Text" } }, required: ["text"], effect: "send", mode: "api", request: { method: "POST", url: "https://api.vidhub.example/x/v2/reply/add", body: "message={text}" } }, VIDHUB), "");
    r.store.setEnabled("vidhub", "comment", true);
    r.store.saveTool(parseTool({ name: "off_one", description: "Off", params: {}, required: [], effect: "read", mode: "api", request: { method: "GET", url: "https://api.vidhub.example/x/popular" } }, VIDHUB), "");

    const tools = make().tools ?? [];
    const names = tools.map((each) => each.name);

    assert.ok(["site_list", "site_pack_save", "site_learn", "site_tool_save", "site_tool_set", "site_sign_in", "site_vidhub_search", "site_vidhub_comment"].every((name) => names.includes(name)), names.join(", "));
    assert.ok(!names.includes("site_vidhub_off_one"), "an off tool is not offered");

    const search = tools.find((each) => each.name === "site_vidhub_search")!;

    assert.equal(search.deferred, true);
    assert.deepEqual((search.parameters as { required: string[] }).required, ["keyword"]);
    assert.match(text(await search.execute({ keyword: "原神" }, call as never, {} as never)), /原神 第1集[\s\S]*replayed in \d+ ms, no model, no page read/);

    const comment = tools.find((each) => each.name === "site_vidhub_comment")!;
    const pending = comment.execute({ text: "hi" }, call as never, {} as never);

    await settle();
    assert.equal(cards.at(-1)?.form?.type, "risky");
    assert.equal(cards.at(-1)?.form?.word, "send");

    const calls = r.site.apiCalls.length;

    cards.at(-1)!.resolve({ allow: false, by: "Tuan" });
    assert.match(text(await pending), /Tuan denied it on the card: nothing was sent to Vidhub/);
    assert.equal(r.site.apiCalls.length, calls, "nothing reached the site");

    on = false;
    assert.ok(!(make().tools ?? []).some((each) => each.name.startsWith("site_vidhub_")), "off: no site tool");
    assert.match(text(await (make().tools ?? []).find((each) => each.name === "site_list")!.execute({}, call as never, {} as never)), /Site tools are off: the owner turns them on with the setting sites\.enabled/);

    on = true;

    const guest = fakeHost("guest");
    const guestSearch = (sitesExtension({ host: guest.host, on: () => true, sites: () => r.sites, where: () => "" }).tools ?? []).find((each) => each.name === "site_vidhub_search")!;

    assert.match(text(await guestSearch.execute({ keyword: "x" }, call as never, {} as never)), /only the owner's sessions use them/);
});

test("site_pack_save: the owner's pack on a card with its signer's script whole, its tools brought in off; site_list whole gives it back; undo on a card", async () => {
    const r = rig(undefined, BARE);
    const { cards, host } = fakeHost();
    const tools = sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "its Chrome on devbox" }).tools ?? [];
    const run = (name: string, args: Record<string, unknown>) => tools.find((each) => each.name === name)!.execute(args as never, call as never, {} as never);
    const search = { name: "search", description: "Search", params: { keyword: { type: "string", description: "Words" } }, required: ["keyword"], effect: "read", mode: "api", request: { method: "GET", url: "https://api.vidhub.example/x/s/search?keyword={keyword}&type=video", signer: "vh-sig" }, output: { path: "data.result", fields: { title: "title" }, text: "plain" } };
    const saving = run("site_pack_save", { pack: VIDHUB, tools: [search], note: "my Vidhub, with its signer" });

    await settle();

    const card = cards.at(-1)!;

    assert.equal(card.form?.action, "pack");
    assert.deepEqual(card.form?.signers, ["vh-sig: writes sig, ts at each call, in Vidhub's page, 3000 ms at most"]);
    assert.ok(card.form!.text!.includes(`// signer vh-sig: writes sig, ts; runs in Vidhub's page\n${VH_SIGNER.script}`), "the script whole, as code");
    assert.match(card.form!.text!, /\/\/ tools \(a new one installed off\)[^]*"signer": "vh-sig"/);
    assert.match(card.form!.requests![0]!, /^site_vidhub_search \(read\): GET https:\/\/api\.vidhub\.example\/x\/s\/search\?keyword=\{keyword\}&type=video \(signed again by the pack's signer vh-sig at each call\)$/);
    assert.match(card.form!.diff!, /^\+\s+"signers"/m);
    assert.equal(r.store.need("vidhub").signers, undefined, "nothing saved before Approve");
    card.resolve({ allow: true, by: "Tuan" });
    assert.match(text(await saving), /Saved Vidhub \(vidhub\), pack version 2\. its Chrome on devbox\. Tools: site_vidhub_search v1 \(off\)/);
    assert.equal(r.store.needTool("vidhub", "search").enabled, false);
    r.store.setEnabled("vidhub", "search", true);
    assert.equal(((await r.sites.call("vidhub", "search", { keyword: "x" })).value as unknown[]).length, 3);

    assert.match(text(await run("site_pack_save", { pack: VIDHUB })), /Vidhub's pack is already like this/, "no card, no version for the same pack");
    assert.equal(r.store.packVersions("vidhub").current, 2);

    const listed = text(await run("site_list", { whole: true }));

    assert.match(listed, /Vidhub \(vidhub, pack v2\): vidhub\.example; its Chrome on devbox; signers vh-sig \(writes sig, ts\)/);
    assert.ok(listed.includes(`pack whole: ${JSON.stringify(r.store.need("vidhub"))}`));
    assert.match(listed, /site_vidhub_search whole: \{"site":"vidhub","name":"search"/);

    const undoing = run("site_pack_save", { undo: "vidhub" });

    await settle();
    assert.equal(cards.at(-1)!.form?.action, "pack-undo");
    assert.deepEqual([cards.at(-1)!.form?.from, cards.at(-1)!.form?.to], [2, 1]);
    assert.match(cards.at(-1)!.form!.diff!, /^-\/\/ signer vh-sig/m);
    cards.at(-1)!.resolve({ allow: true, by: "Tuan" });
    assert.match(text(await undoing), /Vidhub's pack is at version 1\. Tools it no longer fits are not read: sites\/tools\/vidhub\/search\.json: request\.signer vh-sig/);
    assert.match(text(await run("site_pack_save", { versions: "vidhub" })), /version 1 is current\.\nv1 [^\n]*: the owner's own pack\nv2 [^\n]*: my Vidhub, with its signer/);
});

test("site_tool_save shows the whole tool on a card, tried once; Approve saves it off; site_tool_set on asks too", async () => {
    const r = rig();
    const { cards, host } = fakeHost();
    const tools = sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "its Chrome on devbox" }).tools ?? [];
    const run = (name: string, args: Record<string, unknown>) => tools.find((each) => each.name === name)!.execute(args as never, call as never, {} as never);
    const learnt = text(await run("site_learn", { site: "vidhub", op: "open", url: SEARCH_PAGE, inputs: { keyword: "原神" } }));
    const saving = run("site_tool_save", {
        site: "vidhub",
        name: "search",
        description: "Search videos",
        params: { keyword: { type: "string", description: "Words" } },
        required: ["keyword"],
        effect: "read",
        mode: "api",
        from: searchSeq(learnt),
        output: { path: "data.result", fields: { title: "title" }, text: "plain" },
        try: { keyword: "试" },
    });

    await settle();

    const card = cards.at(-1)! as Card & { form: { text?: string; requests?: string[]; sample?: string } };

    assert.equal(card.form.type, "site");
    assert.equal(card.form.action, "tool");
    assert.match(card.form.requests![0]!, /^GET https:\/\/api\.vidhub\.example\/x\/s\/search\?keyword=\{keyword\}&page=1&type=video.* \(signed again by the pack's signer vh-sig at each call\)$/);
    assert.match(card.form.sample!, /试 第1集/);
    assert.match(card.form.text!, /"mode": "api"/);
    assert.equal(r.store.tool("vidhub", "search"), undefined, "nothing saved before Approve");
    card.resolve({ allow: true, by: "Tuan" });
    assert.match(text(await saving), /Saved site_vidhub_search as version 1, off/);

    const turning = run("site_tool_set", { site: "vidhub", name: "search", action: "on" });

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(cards.at(-1)!.form?.action, "on");
    cards.at(-1)!.resolve({ allow: true, by: "Tuan" });
    assert.match(text(await turning), /is on/);
    assert.equal(r.store.needTool("vidhub", "search").enabled, true);
});

/**
 * A tool called as the model calls it, as pi-durable's harness does: its arguments repaired (`prepareArguments`), then
 * validated and coerced against its schema (pi-ai's `validateToolArguments`), then executed. A call the harness refuses
 * answers its error, as the model reads it.
 */
async function asModel(tool: ToolRegistration, args: Record<string, unknown>): Promise<unknown> {
    let checked: unknown;

    try {
        const prepared = tool.prepareArguments === undefined ? args : tool.prepareArguments(args);

        checked = validateToolArguments(tool as never, { type: "toolCall", id: "c1", name: tool.name, arguments: prepared as never });
    } catch (error) {
        return { output: [{ type: "text", text: `invalid arguments: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
    }

    return tool.execute(checked as never, call as never, {} as never);
}

const propertyOf = (tool: ToolRegistration, name: string) => (tool.parameters as { properties: Record<string, { type?: string; items?: { type?: string } }> }).properties[name]!;

test("site_pack_save as the model calls it: pack and tools as objects or as JSON text both save; text that does not parse or has the wrong shape says what is wrong (PP-683)", async () => {
    const search = { name: "search", description: "Search", params: { keyword: { type: "string", description: "Words" } }, required: ["keyword"], effect: "read", mode: "api", request: { method: "GET", url: "https://api.vidhub.example/x/s/search?keyword={keyword}&type=video", signer: "vh-sig" }, output: { path: "data.result", fields: { title: "title" }, text: "plain" } };
    const forms: [string, Record<string, unknown>][] = [
        ["objects", { pack: VIDHUB, tools: [search] }],
        ["JSON text", { pack: JSON.stringify(VIDHUB), tools: JSON.stringify([search]) }],
        ["JSON text, pretty", { pack: JSON.stringify(VIDHUB, null, 2), tools: `\n${JSON.stringify([search], null, 2)}\n` }],
        ["a list of tools as JSON text each", { pack: VIDHUB, tools: [JSON.stringify(search)] }],
    ];

    for (const [form, args] of forms) {
        const r = rig(undefined, BARE);
        const { cards, host } = fakeHost();
        const save = (sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "its Chrome on devbox" }).tools ?? []).find((each) => each.name === "site_pack_save")!;

        assert.equal(propertyOf(save, "pack").type, "object", "pack is declared an object");
        assert.equal(propertyOf(save, "tools").type, "array", "tools is declared a list");
        assert.equal(propertyOf(save, "tools").items?.type, "object", "of objects");

        const saving = asModel(save, { ...args, note: form });

        await settle();
        assert.equal(cards.at(-1)?.form?.action, "pack", `${form}: ${text(await Promise.race([saving, settle().then(() => ({ output: [{ text: "(no answer yet)" }] }))]))}`);
        cards.at(-1)!.resolve({ allow: true, by: "Tuan" });
        assert.match(text(await saving), /Saved Vidhub \(vidhub\), pack version 2\. its Chrome on devbox\. Tools: site_vidhub_search v1 \(off\)/, form);
        assert.deepEqual(r.store.need("vidhub").signers, VIDHUB.signers, form);
        assert.equal((r.store.needTool("vidhub", "search").tool as { request?: { signer?: string } }).request?.signer, "vh-sig", form);
    }

    const r = rig(undefined, BARE);
    const { cards, host } = fakeHost();
    const save = (sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "" }).tools ?? []).find((each) => each.name === "site_pack_save")!;
    const broken = JSON.stringify(VIDHUB).replace('"name":"Vidhub"', '"name":');

    assert.match(text(await asModel(save, { pack: broken })), /site_pack_save: pack is JSON text that does not parse \(Unexpected token ',', [^\n]*"name":,[^\n]*\): give pack as an object \{…\}, not as text\./);
    assert.match(text(await asModel(save, { pack: "[1, 2]" })), /site_pack_save: pack must be an object \{…\}, not a list/);
    assert.match(text(await asModel(save, { pack: VIDHUB, tools: JSON.stringify(search) })), /site_pack_save: tools must be a list \[…\], not an object/);
    assert.match(text(await asModel(save, { pack: VIDHUB, tools: ["{\"name\": \"search\","] })), /site_pack_save: tools\.0 is JSON text that does not parse/);
    assert.match(text(await asModel(save, { pack: JSON.stringify({ ...VIDHUB, origins: "vidhub.example" }) })), /origins is a list of host names/, "parsed, then checked whole as before");
    assert.equal(cards.length, 0, "no card for a call that is wrong");
    assert.equal(r.store.packVersions("vidhub").current, 1, "nothing saved");
});

test("site_tool_save and site_learn as the model calls them: params, required, set, drop, output, steps, read, try and inputs as objects or as JSON text (PP-683)", async () => {
    const declared: [string, string, string?][] = [
        ["params", "object"],
        ["required", "array", "string"],
        ["set", "object"],
        ["drop", "array", "string"],
        ["output", "object"],
        ["steps", "array", "object"],
        ["read", "object"],
        ["try", "object"],
    ];
    const UI_STEPS = [
        { do: "open", url: "https://www.vidhub.example/ui-search" },
        { do: "type", role: "textbox", name: "输入关键字", text: "{keyword}" },
        { do: "click", role: "button", name: "搜索" },
    ];
    const UI_READ = { list: "li.video-card", fields: { title: "a.title" } };
    const values = {
        params: { keyword: { type: "string", description: "Words" } },
        required: ["keyword"],
        output: { path: "data.result", fields: { title: "title" }, text: "plain" },
        try: { keyword: "试" },
    };

    for (const form of ["objects", "JSON text"]) {
        const r = rig();
        const { cards, host } = fakeHost();
        const tools = sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "its Chrome on devbox" }).tools ?? [];
        const named = (name: string) => tools.find((each) => each.name === name)!;

        for (const [name, type, items] of declared) {
            assert.equal(propertyOf(named("site_tool_save"), name).type, type, `${name} is declared ${type}`);
            assert.equal(propertyOf(named("site_tool_save"), name).items?.type, items, `${name}'s items`);
        }

        assert.equal(propertyOf(named("site_learn"), "inputs").type, "object");

        const encode = (value: unknown) => (form === "objects" ? value : JSON.stringify(value));
        const learnt = text(await asModel(named("site_learn"), { site: "vidhub", op: "open", url: SEARCH_PAGE, inputs: encode({ keyword: "原神" }) }));

        assert.ok(searchSeq(learnt) > 0, `${form}: ${learnt}`);

        const saving = asModel(named("site_tool_save"), {
            site: "vidhub",
            name: "search",
            description: "Search videos",
            effect: "read",
            mode: "api",
            from: searchSeq(learnt),
            drop: encode(["page"]),
            set: encode({ platform: "web" }),
            ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, encode(value)])),
        });

        await settle();

        const card = cards.at(-1) as (Card & { form: { sample?: string } }) | undefined;

        assert.equal(card?.form.action, "tool", `${form}: ${text(await Promise.race([saving, settle().then(() => ({ output: [{ text: "(no answer yet)" }] }))]))}`);
        assert.match(card!.form.sample!, /试 第1集/, `${form}: tried with try`);
        assert.match(card!.form.requests![0]!, /^GET https:\/\/api\.vidhub\.example\/x\/s\/search\?keyword=\{keyword\}&type=video\S*&platform=web /, `${form}: set`);
        assert.doesNotMatch(card!.form.requests![0]!, /page=/, `${form}: drop`);
        card!.resolve({ allow: true, by: "Tuan" });
        assert.match(text(await saving), /Saved site_vidhub_search as version 1, off/, form);
        assert.deepEqual(r.store.needTool("vidhub", "search").tool.required, ["keyword"], form);
        assert.deepEqual((r.store.needTool("vidhub", "search").tool as { output?: unknown }).output, values.output, form);

        // UI mode: steps and read as JSON text too.
        const ui = asModel(named("site_tool_save"), {
            site: "vidhub",
            name: "search_page",
            description: "Search on the page",
            effect: "read",
            mode: "ui",
            params: encode(values.params),
            required: encode(["keyword"]),
            steps: encode(UI_STEPS),
            read: encode(UI_READ),
        });

        await settle();
        assert.equal(cards.at(-1)?.form?.action, "tool", `${form} ui: ${text(await Promise.race([ui, settle().then(() => ({ output: [{ text: "(no answer yet)" }] }))]))}`);
        cards.at(-1)!.resolve({ allow: true, by: "Tuan" });
        assert.match(text(await ui), /Saved site_vidhub_search_page as version 1, off/, `${form} ui`);
        assert.deepEqual((r.store.needTool("vidhub", "search_page").tool as { read?: unknown }).read, UI_READ, `${form} ui`);
        assert.deepEqual((r.store.needTool("vidhub", "search_page").tool as { steps?: unknown }).steps, UI_STEPS, `${form} ui`);
    }

    const r = rig();
    const { cards, host } = fakeHost();
    const save = (sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "" }).tools ?? []).find((each) => each.name === "site_tool_save")!;
    const base = { site: "vidhub", name: "x", description: "X", effect: "read", mode: "api", url: "https://api.vidhub.example/x?q={q}" };

    assert.match(text(await asModel(save, { ...base, output: '{"path": "data.result" "text": "plain"}' })), /site_tool_save: output is JSON text that does not parse \(Expected ',' or '\}' after property value in JSON at position 23 \(line 1 column 24\)\), near «\{"path": "data\.result" "text": "plain"\}»: give output as an object \{…\}, not as text\./);
    assert.match(text(await asModel(save, { ...base, params: '["q"]' })), /site_tool_save: params must be an object \{…\}, not a list/);
    assert.match(text(await asModel(save, { ...base, steps: '{"do": "open"}' })), /site_tool_save: steps must be a list \[…\], not an object/);
    assert.match(text(await asModel(save, { ...base, try: '"q"' })), /site_tool_save: try must be an object \{…\}, not a text/);
    assert.equal(cards.length, 0, "no card for a call that is wrong");
});

test("site_sign_in qr: the site's code on a card as a picture, polled until the site says signed in, then checked", async () => {
    const r = rig();
    const { cards, host } = fakeHost();
    const tools = sitesExtension({ host, on: () => true, sites: () => r.sites, where: () => "", sleep: async () => new Promise((resolve) => setTimeout(resolve, 5)) }).tools ?? [];
    const result = await tools.find((each) => each.name === "site_sign_in")!.execute({ site: "vidhub", way: "qr" }, call as never, {} as never);

    assert.equal(cards[0]?.form?.action, "qr");
    assert.match(cards[0]!.form!.image!, /^data:image\/png;base64,/);
    assert.equal(r.site.qrPolls, 2);
    assert.match(text(result), /Vidhub is signed in in its profile \(by its QR code\)/);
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
    assert.ok(!appSettings(app).settings.some((each) => each.id.startsWith("sites.vidhub.")));
    assert.equal(app.siteStore.packs().length, 0, "no site comes with the app");
    assert.throws(() => app.sitesNow(), /Site tools are off: turn on the setting sites\.enabled/);
    assert.match(await app.setSitesEnabled(me, true), /Site tools are on\. Add a site with site_pack_save \(the owner's own pack: none comes with the app\)/);

    app.siteStore.savePack(VIDHUB);

    const ids = appSettings(app).settings.map((each) => each.id);

    assert.ok(["machine", "proxy", "mode", "stealth", "minSeconds", "perHour"].every((key) => ids.includes(`sites.vidhub.${key}`)));
    assert.equal(await read("sites.vidhub.machine"), "none");
    assert.equal(await read("sites.vidhub.mode"), "headless");
    await assert.rejects(app.setSiteSetting(me, "vidhub", "proxy", "socks5://relay; rm -rf ~"), /Not a proxy Chrome takes/);
    assert.match(await app.setSiteSetting(me, "vidhub", "proxy", "socks5://100.64.0.10:1080"), /sites\.vidhub\.proxy is socks5:\/\/100\.64\.0\.10:1080; no machine chosen yet/);
    await assert.rejects(app.setSiteSetting(me, "vidhub", "mode", "fast"), /headless or as a window/);
    await assert.rejects(app.setSiteSetting(me, "vidhub", "perHour", "0"), /1 to 10000/);
    assert.match(await app.setSiteSetting(me, "vidhub", "minSeconds", "10"), /one call every 10 s/);
    assert.throws(() => app.sitesNow().store.need("nope"), /There is no site nope/);
    await assert.rejects(app.setSitesEnabled({ ...me, role: "guest" }, false), /Only the owner/);
    assert.match(await app.setSitesEnabled(me, false), /Site tools are off/);
    assert.equal(app.config.site("vidhub").minSeconds, 10, "its settings stay");
});
