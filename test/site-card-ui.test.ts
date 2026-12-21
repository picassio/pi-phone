// Site tools' cards (PP-670, PP-679) in a real browser at 390, 1280 and 1920 px: a pack's card shows its signers and
// each one's script whole (the owner's own pack, of a made-up site: none comes with the app), and Add answers it; a new
// tool's card shows what it asks the site, its effect, a try's sample and the tool whole, and Save answers it; the QR
// card shows the site's code to scan, and Cancel declines it. Nothing in them runs past the screen, their text keeps its contrast and size, and their controls
// take a 40 px tap on a phone. With PHONE_SHOTS, screenshots and the layout check's report go there.
import { type App, cleanUp, cleanUpAll, context, newSession, openApp, owner, root, scriptedModel } from "./helpers.ts";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import QRCode from "qrcode";
import type { ApprovalAnswer, SiteForm } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";
import { describeLayout, layoutCheck, parseLayout } from "../src/server/layout-check.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
const LARGE = { width: 1920, height: 1080, scale: 1, mobile: false };
const TOOL = {
    site: "vidhub",
    name: "search",
    description: "Search Vidhub's videos by words: id, title, uploader, plays.",
    params: { keyword: { type: "string", description: "Words to search" } },
    required: ["keyword"],
    effect: "read",
    mode: "api",
    request: { method: "GET", url: "https://api.vidhub.example/x/search?type=video&keyword={keyword}&page=1", signer: "vh-sig" },
    output: { path: "data.result", fields: { id: "id", title: "title", up: "author", plays: "play" }, limit: 10, text: "plain" },
};
const SCRIPT = [
    "if (!request.state.salt) {",
    '    const keys = await site.json("https://api.vidhub.example/x/keys");',
    "    request.state.salt = keys.data.salt;",
    "}",
    "const ts = String(Math.round(request.now / 1000));",
    "const all = { ...request.params, ts };",
    'const query = Object.keys(all).sort().map((name) => encodeURIComponent(name) + "=" + encodeURIComponent(all[name])).join("&");',
    "return { ts, sig: site.md5(query + request.state.salt) };",
].join("\n");

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;
let cards = 0;
let qr = "";

before(async () => {
    if (real.skip) {
        return;
    }

    qr = await QRCode.toDataURL("https://passport.vidhub.example/scan?navhide=1&qrcode_key=0123456789abcdef0123456789abcdef", { margin: 1, width: 320 });
    app = await openApp(scriptedModel(() => fauxAssistantMessage([fauxText("ok")])));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "site-ui-")), load: async () => undefined, save: () => {} });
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

function ask(form: SiteForm, subject: string): Promise<ApprovalAnswer> {
    cards += 1;

    return app.approvals.request(
        { id: `site-ui-${cards}`, conversationId: session, taskId: cards as never, callId: `call-${cards}`, tool: form.tool ?? "site_sign_in", subject, reason: subject, form, createdAt: Date.now() },
        context,
    );
}

async function measure(name: string, width: number) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const report = parseLayout(JSON.parse(await page.evaluate(`return JSON.stringify(${layoutCheck(width)})`)), width);

    assert.ok(report !== undefined, "the layout check answered");

    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        writeFileSync(join(SHOTS, `${name}.layout.txt`), `${describeLayout(report)}\nRAW ${JSON.stringify(report.found)}\n`);
    }

    return report;
}

/** The kinds the ui-verify skill must bring to zero, of what is in the card. */
async function mustFix(report: Awaited<ReturnType<typeof measure>>) {
    const kinds = report.found.filter((each) => ["cut", "covered", "contrast", "small-text", "emoji", "small-target", "nested-cards", "spill"].includes(each.kind));
    const inCard = await inPage<boolean[]>(
        `return JSON.stringify(${JSON.stringify(kinds.map((each) => each.what.split(" ")[0]))}.map((selector) => { try { return document.querySelector("[data-site]").querySelector(selector) !== null; } catch { return true; } }))`,
    );

    return kinds.filter((_, index) => inCard[index]);
}

const text = () => inPage<string>(`return JSON.stringify(document.querySelector("[data-site]").innerText.trim().replace(/\\s+/g, " "))`);
const click = (label: string) => page.evaluate(`[...document.querySelectorAll("[data-site] button")].find((each) => each.innerText.trim() === ${JSON.stringify(label)}).click(); return "true";`);
const gone = () => until(async () => !(await inPage<boolean>(`return JSON.stringify(document.querySelector("[data-site]") !== null)`)), "the card to go");

for (const [viewport, label] of [[VIEWPORTS.mobile, "390"], [VIEWPORTS.desktop, "1280"], [LARGE, "1920"]] as const) {
    test(`at ${label} px: a pack's card shows its signer's script whole; a new site tool's card shows what it asks the site, its effect, a sample and the tool whole; Save answers it; the QR card's Cancel declines (PP-670, PP-679)`, real, async () => {
        await page.setViewport(viewport);
        await page.navigate(`${base}/s/${Number(session)}`);
        await measure(`site-before-${label}`, viewport.width);

        const where = "its Chrome on tuanlh-devbox-01 (headless, stealth on, no proxy), profile ~/.pi/mobile/sites/vidhub/profile there, at most one call every 3 s and 120 an hour";
        const pack = { id: "vidhub", name: "Vidhub", origins: ["vidhub.example"], home: "https://www.vidhub.example/", signers: [{ id: "vh-sig", adds: ["sig", "ts"], script: "(below)" }] };
        const adding = ask(
            {
                type: "site",
                action: "pack",
                site: "vidhub",
                siteName: "Vidhub",
                text: `${JSON.stringify(pack, null, 2)}\n\n// signer vh-sig: writes sig, ts; runs in Vidhub's page\n${SCRIPT}`,
                signers: ["vh-sig: writes sig, ts at each call, in Vidhub's page, 3000 ms at most"],
                where,
            },
            "Add the site Vidhub",
        );

        await page.navigate(`${base}/s/${Number(session)}`);
        await present("[data-site]", "the pack's card");
        assert.match(
            await text(),
            /^Add the site Vidhub\?[^]*Signers vh-sig: writes sig, ts at each call, in Vidhub's page, 3000 ms at most Each is a script of the pack's, shown whole below\. It runs in the site's page at each call, never in the app\.[^]*\/\/ signer vh-sig: writes sig, ts; runs in Vidhub's page if \(!request\.state\.salt\)[^]*return \{ ts, sig: site\.md5\(query \+ request\.state\.salt\) \};[^]*Deny Add$/,
        );

        const packReport = await measure(`site-pack-${label}`, viewport.width);

        assert.deepEqual(await mustFix(packReport), [], describeLayout(packReport));
        await click("Add");
        assert.deepEqual(await adding, { allow: true, by: owner(app).name });
        await gone();

        const saving = ask(
            {
                type: "site",
                action: "tool",
                site: "vidhub",
                siteName: "Vidhub",
                tool: "site_vidhub_search",
                text: JSON.stringify(TOOL, null, 2),
                requests: ["GET https://api.vidhub.example/x/search?type=video&keyword={keyword}&page=1 (signed again by the pack's signer vh-sig at each call)"],
                effect: "read",
                sample: '[{"id":"VH1g1C6Y2Ef3","title":"【4K】黑神话悟空全成就保姆级攻略【已完结】","up":"爱玩的Kaka","plays":8350793}]',
                where,
            },
            "Add the site tool site_vidhub_search",
        );

        await page.navigate(`${base}/s/${Number(session)}`);
        await present("[data-site]", "the card");
        assert.match(await text(), /^Add the site tool site_vidhub_search\? It replays these requests without a model\. It is installed off\. Runs its Chrome on tuanlh-devbox-01[^]*Effect Reads only Asks the site GET https:\/\/api\.vidhub\.example[^]*Tried once, it gave:[^]*"mode": "api"[^]*Deny Save$/);

        const report = await measure(`site-tool-${label}`, viewport.width);

        assert.deepEqual(await mustFix(report), [], describeLayout(report));
        await click("Save");
        assert.deepEqual(await saving, { allow: true, by: owner(app).name });
        await gone();

        const scanning = ask({ type: "site", action: "qr", site: "vidhub", siteName: "Vidhub", image: qr, seconds: 180, where: "its Chrome on tuanlh-devbox-01" }, "Sign Vidhub in: scan the code with its app");

        await page.navigate(`${base}/s/${Number(session)}`);
        await present("[data-site] img.site-qr-image", "the QR code");
        assert.match(await text(), /^Sign in to Vidhub: scan this code with its app Confirm in the app\. This card closes by itself once Vidhub says you are signed in \(the code lasts 180 s\)\.[^]*Cancel$/);
        // Its size as it stays: the window's popin (from 87%) and the card's pop (98%) still scale it a moment after it
        // shows (build #629: 226.7 px of 240 on a busy runner).
        await page.still("[data-site] img.site-qr-image");
        const size = await inPage<{ css: string; shown: number }>(`const img = document.querySelector("[data-site] img.site-qr-image"); return JSON.stringify({ css: getComputedStyle(img).width, shown: img.getBoundingClientRect().width })`);

        assert.equal(size.css, "240px", "a size a phone's camera reads");
        assert.ok(size.shown >= 230, `shown ${size.shown} px wide`);

        const qrReport = await measure(`site-qr-${label}`, viewport.width);

        assert.deepEqual(await mustFix(qrReport), [], describeLayout(qrReport));
        await click("Cancel");
        assert.equal((await scanning).allow, false);
        await gone();
    });
}
