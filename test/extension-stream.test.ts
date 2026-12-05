// A module's route may answer with a Web `Response` (PP-579, from pi-pocket 0.32's c33f8fad and 2a465121): streamed as
// it comes, with only its safe headers, never a redirect; the browser going away cancels the body; JSON stays JSON.
import { type App, cleanUp, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createHandler } from "../src/server/http.ts";

let app: App;
let server: Server;
let base = "";
let guestToken = "";

const shared = globalThis as unknown as { streamCancelled?: number };

before(async () => {
    const dropIns = join(root, "data", "extensions");

    mkdirSync(dropIns, { recursive: true });
    writeFileSync(
        join(dropIns, "streams.ts"),
        `/** Streams: routes that answer with a Response, for tests. */
export const pocketApi = 2;

const enc = new TextEncoder();

export default (_host, web) => {
    web.route("GET", "headers", () => new Response(new ReadableStream({
        start(controller) {
            controller.enqueue(enc.encode("hello "));
            controller.enqueue(enc.encode("stream"));
            controller.close();
        },
    }), {
        status: 201,
        headers: {
            "content-type": "text/plain; charset=utf-8",
            "content-disposition": 'attachment; filename="reply.txt"',
            "cache-control": "private, max-age=60",
            "x-sample-rate": "24000",
            "x-content-type-options": "sniff",
            "www-authenticate": 'Basic realm="pocket"',
            location: "https://evil.example/",
            "content-length": "999999",
            "content-encoding": "gzip",
            "set-cookie": "session=hijacked",
        },
    }), { access: "view" });
    web.route("GET", "bytes", () => new Response(new Uint8Array([0, 1, 2, 255])), { access: "view" });
    web.route("GET", "redirect", () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }), { access: "view" });
    web.route("GET", "endless", () => new Response(new ReadableStream({
        async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            controller.enqueue(enc.encode("tick "));
        },
        cancel() {
            globalThis.streamCancelled = (globalThis.streamCancelled ?? 0) + 1;
        },
    }), { headers: { "content-type": "text/plain" } }));
    web.route("GET", "broken", () => {
        let step = 0;

        return new Response(new ReadableStream({
            async pull(controller) {
                if (step++ === 0) {
                    controller.enqueue(enc.encode("chunk-1"));
                    return;
                }
                await new Promise((resolve) => setTimeout(resolve, 20));
                controller.error(new Error("boom mid-stream"));
            },
        }), { headers: { "content-type": "text/plain" } });
    });
    web.route("GET", "plain", () => ({ ok: true }));
};
`,
    );
    app = await openApp(scriptedModel());
    await app.setExtensionEnabled(owner(app), "streams.ts", true);
    guestToken = app.config.addUser("Gale", "guest").token;
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

const get = (path: string, token = app.config.ownerToken, signal?: AbortSignal) =>
    fetch(`${base}/api/x/streams/${path}`, { redirect: "manual", headers: { authorization: `Bearer ${token}`, "x-pocket": "1" }, ...(signal ? { signal } : {}) });

test("a Response streams with its status and only its safe headers", async () => {
    const answer = await get("headers");

    assert.equal(answer.status, 201);
    assert.equal(await answer.text(), "hello stream");
    assert.equal(answer.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(answer.headers.get("content-disposition"), 'attachment; filename="reply.txt"');
    assert.equal(answer.headers.get("cache-control"), "private, max-age=60");
    assert.equal(answer.headers.get("x-sample-rate"), "24000");
    assert.equal(answer.headers.get("x-content-type-options"), "nosniff");

    for (const blocked of ["www-authenticate", "location", "content-encoding", "set-cookie"]) {
        assert.equal(answer.headers.get(blocked), null, blocked);
    }

    assert.notEqual(answer.headers.get("content-length"), "999999");
});

test("bytes go as they are, as octets unless the module says otherwise", async () => {
    const answer = await get("bytes");

    assert.equal(answer.headers.get("content-type"), "application/octet-stream");
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.deepEqual([...new Uint8Array(await answer.arrayBuffer())], [0, 1, 2, 255]);
});

test("a redirect is refused: the owner reads why, others only that it failed, and nobody gets its address", async () => {
    const mine = await get("redirect");

    assert.equal(mine.status, 500);
    assert.equal(mine.headers.get("location"), null);
    assert.match(((await mine.json()) as { error: string }).error, /streams\.ts failed: .*redirect \(302\)/);

    const theirs = await get("redirect", guestToken);

    assert.equal(theirs.status, 500);
    assert.equal(theirs.headers.get("location"), null);
    assert.deepEqual(await theirs.json(), { error: "The extension failed to answer." });
});

test("the browser going away cancels the stream", async () => {
    const stop = new AbortController();
    const answer = await get("endless", undefined, stop.signal);
    const reader = answer.body!.getReader();

    assert.match(new TextDecoder().decode((await reader.read()).value), /tick/);
    stop.abort();
    await until(() => (shared.streamCancelled ?? 0) === 1, "the stream's cancel");
});

test("a stream that fails part way closes the connection, and the server goes on", async () => {
    const answer = await get("broken");
    const reader = answer.body!.getReader();

    assert.equal(new TextDecoder().decode((await reader.read()).value), "chunk-1");
    await assert.rejects(async () => {
        while (!(await reader.read()).done) {
            // read to the end, or the error
        }
    });

    const plain = await get("plain");

    assert.equal(plain.headers.get("content-type"), "application/json");
    assert.deepEqual(await plain.json(), { ok: true });
});
