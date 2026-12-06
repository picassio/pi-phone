// Inline artifacts (PP-255, learnt from T3 Code's html_render, MIT): `artifact` with `inline: true` stores an HTML version
// that shows in the chat, embeds the local images it names by absolute path (checked by their bytes), keeps to 512 KB
// without them, stays inline for an edit, and is served with the theme's bootstrap (variables, base sheet, the file
// pages' shim, height and links), which a card never gets. The tab's view and kept pages say which versions are inline.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, say, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createHandler } from "../src/server/http.ts";
import { ArtifactsDoc } from "../src/server/docs.ts";
import { embedLocalImages, inlinePage, isImageBytes, pageBytes } from "../src/server/inline-artifact.ts";

/** A 1×1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PICTURES = join(work, "pictures");
const DOT = join(PICTURES, "dot.png");
const FAKE = join(PICTURES, "secret.png");
const CHART = `<!doctype html><html><head><title>Chart</title></head><body><div style="height:120px;background:var(--chart-1)"></div><img src="${DOT}" alt="dot"><button>Go</button></body></html>`;

const calls: Record<string, Parameters<typeof fauxToolCall>[1]> = {
    "publish inline": { id: "chart", title: "Chart", inline: true, content: CHART },
    "edit inline": { id: "chart", title: "Chart", edits: [{ oldText: "Go", newText: "Run" }] },
    "publish card": { id: "report", title: "Report", content: "<h1>Report</h1>" },
    "inline svg": { id: "logo", title: "Logo", type: "svg", inline: true, content: "<svg xmlns='http://www.w3.org/2000/svg'/>" },
    "inline big": { id: "big", title: "Big", inline: true, content: `<p>${"x".repeat(512_001)}</p>` },
    "inline fake": { id: "fake", title: "Fake", inline: true, content: `<img src="${FAKE}">` },
    "inline missing": { id: "missing", title: "Missing", inline: true, content: `<img src="${join(PICTURES, "none.png")}">` },
};

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    const call = role === "user" ? Object.entries(calls).find(([said]) => text.endsWith(said))?.[1] : undefined;

    if (call !== undefined) {
        return fauxAssistantMessage([fauxToolCall("artifact", call)], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `told: ${text}` : "ok")]);
};

let app: App;
let server: Server;
let port = 0;

before(async () => {
    mkdirSync(PICTURES, { recursive: true });
    writeFileSync(DOT, PNG);
    writeFileSync(FAKE, "OPENAI_API_KEY=sk-not-a-picture\n");
    app = await openApp(scriptedModel(route));
    app.setHook(owner(app), "artifactCheck", false);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
});

after(async () => {
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

/** What Pi was told last in the turn. */
async function told(id: number, text: string): Promise<string> {
    await say(app, id as never, text);
    await app.harness.waitForIdle(context);

    return (await modelTexts(app, id as never)).findLast((each) => each.includes("told: "))!;
}

async function page(id: number, artifact: string, version: number | "latest" = "latest"): Promise<string> {
    const response = await fetch(`http://127.0.0.1:${port}/a/${id}/${artifact}/${version}`, { headers: { authorization: `Bearer ${app.config.ownerToken}` } });

    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts/, "in the artifacts' sandbox");

    return response.text();
}

test("an inline publish stores an inline version with its local image embedded, stays inline for an edit, and is served with the theme's bootstrap", async () => {
    const id = await newSession(app);

    assert.match(await told(id, "publish inline"), /Published \\"Chart\\" inline in the chat as artifact chart, version 1: the user sees it above your reply, so do not restate it\./);
    const first = await app.artifactBody(id, "chart", 1);

    assert.equal(first.inline, true);
    assert.ok(first.content.includes(`<img src="data:image/png;base64,${PNG.toString("base64")}" alt="dot">`), "the picture is in the page");
    assert.ok(!first.content.includes(DOT), "its path is not");

    await told(id, "edit inline");
    const second = await app.artifactBody(id, "chart", 2);

    assert.equal(second.inline, true, "an edit stays inline");
    assert.match(second.content, /<button>Run<\/button>/);

    const served = await page(id, "chart");

    assert.ok(served.startsWith("<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\""), "the bootstrap is first in the head");
    assert.match(served, /<style id="pi-theme">:root\{color-scheme:dark;--background:#1a1b26;[^<]*@media \(prefers-color-scheme:light\)/);
    assert.match(served, /__piPageErrors/, "its errors are kept for the layout check");
    assert.match(served, /pi-size/);
    assert.match(served, /pi-open-link/);
    assert.ok(served.indexOf("pi-theme") < served.indexOf("<title>"), "before the page's own head");

    // The tab's view and a kept page say so.
    const meta = (await app.harness.snapshot(ArtifactsDoc, id, context))!.items.chart!;

    assert.deepEqual(meta.versions.map((each) => each.inline), [true, true]);
});

test("a card is served as it was written", async () => {
    const id = await newSession(app);

    assert.match(await told(id, "publish card"), /Published \\"Report\\" as artifact report, version 1\. The user opens it from the artifact card\./);
    assert.equal(await page(id, "report"), "<h1>Report</h1>");
    assert.equal((await app.artifactBody(id, "report", 1)).inline, false);
});

test("inline is HTML only, 512 KB at most, and embeds only what is an image", async () => {
    const id = await newSession(app);

    assert.match(await told(id, "inline svg"), /Only an HTML artifact shows inline; this one is svg/);
    assert.match(await told(id, "inline big"), /An inline artifact is at most 512000 bytes \(embedded images not counted\); this one is 512008/);
    assert.match(await told(id, "inline fake"), new RegExp(`${FAKE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is not a png image: only images are embedded\\.`));
    assert.match(await told(id, "inline missing"), /Could not embed the image .*none\.png/);
    assert.equal((await app.harness.snapshot(ArtifactsDoc, id, context))?.items.fake, undefined, "nothing was published");
});

test("the bootstrap and the embedding, on their own", async () => {
    // No head: after the doctype; nothing at all: first.
    assert.match(inlinePage("<!doctype html><p>a</p>"), /^<!doctype html><meta charset="utf-8"><meta name="viewport"[^>]*><style id="pi-theme">/);
    assert.match(inlinePage("<p>a</p>"), /^<meta charset="utf-8">/);
    // A page's own charset and viewport stay the only ones.
    const own = inlinePage('<html><head><meta charset="utf-8"><meta name="viewport" content="width=500"></head></html>');

    assert.equal(own.match(/charset/g)?.length, 1);
    assert.equal(own.match(/name="viewport"/g)?.length, 1);

    assert.equal(pageBytes(`<img src="data:image/png;base64,${"A".repeat(10_000)}=">`), '<img src="">'.length);
    assert.ok(isImageBytes(PNG, "image/png"));
    assert.ok(!isImageBytes(PNG, "image/jpeg"));
    assert.ok(isImageBytes(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'), "image/svg+xml"));
    assert.ok(!isImageBytes(Buffer.from("<html><svg/></html>"), "image/svg+xml"));

    // Quoted, unquoted, in url(), as file://; a web address (//host/x.png) and a relative one are left alone.
    const read: string[] = [];
    const env = {
        readBinaryFile: async (path: string) => {
            read.push(path);

            return { ok: true as const, value: new Uint8Array(PNG) };
        },
    };
    const { html, embedded } = await embedLocalImages(
        `<img src='/a/b.png'><img src=/a/b.png><div style="background:url(/c/d.png)"></div><img src="file:///e.png"><img src="//cdn.example.com/x.png"><img src="pic.png">`,
        env as never,
        context as never,
    );

    assert.equal(embedded, 3);
    assert.deepEqual(read, ["/a/b.png", "/c/d.png", "/e.png"]);
    assert.equal(html.match(/data:image\/png;base64,/g)?.length, 4);
    assert.ok(html.includes('src="//cdn.example.com/x.png"') && html.includes('src="pic.png"'));
});
