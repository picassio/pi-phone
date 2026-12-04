// Push notifications bound to the device that turned them on (PP-564; pi-pocket 3c74dadb and ea1e2444 by Tanner
// Middleton): a browser signed out (one device, or every other device) gets no more pushes, a subscription from before
// devices gets none, each push names its device, and the service worker shows one only while its browser is still
// signed in as that device.
import { type App, cleanUp, openApp, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHmac } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { after, before, test } from "node:test";
import { createHandler } from "../src/server/http.ts";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";
const EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0";
const dataDir = join(root, "push-devices");

let app: App;
let server: Server;
let base = "";
let service: Server;
let pushBase = "";
/** What the push service here got, per path. */
const got: { path: string; body: Buffer }[] = [];

before(async () => {
    service = createServer((request, response) => {
        const chunks: Buffer[] = [];

        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            got.push({ path: request.url ?? "", body: Buffer.concat(chunks) });
            response.writeHead(201);
            response.end();
        });
    });
    await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
    pushBase = `http://127.0.0.1:${(service.address() as { port: number }).port}`;

    // A browser that turned notifications on before devices: its subscription names none.
    const legacy = browser("/send/legacy");

    mkdirSync(dataDir, { recursive: true });
    const keys = createECDH("prime256v1");

    keys.generateKeys();
    writeFileSync(
        join(dataDir, "web-push.json"),
        JSON.stringify({
            publicKey: keys.getPublicKey().toString("base64url"),
            privateKey: keys.getPrivateKey().toString("base64url"),
            subscriptions: [{ id: "legacy0000000000", endpoint: legacy.subscription.endpoint, p256dh: legacy.subscription.keys.p256dh, auth: legacy.subscription.keys.auth, name: "Old Chrome", origin: "https://old.example.test", createdAt: 1 }],
        }),
        { mode: 0o600 },
    );

    app = await openApp(scriptedModel(), dataDir);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
    server?.closeAllConnections();
    server?.close();
    service?.close();
    await app?.close();
    cleanUp();
});

/** A browser's subscription: its own key pair and secret, at a path of the push service here. */
function browser(path: string) {
    const ua = createECDH("prime256v1");

    ua.generateKeys();

    const auth = Buffer.from("0123456789abcdef");

    return { ua, auth, subscription: { endpoint: `${pushBase}${path}`, keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } } };
}

/** A push's body as the browser reads it (RFC 8291). */
function decrypt(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer): Record<string, unknown> {
    const salt = body.subarray(0, 16);
    const idLength = body.readUInt8(20);
    const asPublic = body.subarray(21, 21 + idLength);
    const sealed = body.subarray(21 + idLength);
    const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();
    const prkKey = hmac(auth, ua.computeSecret(asPublic));
    const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic, Buffer.from([1])]));
    const prk = hmac(salt, ikm);
    const decipher = createDecipheriv("aes-128-gcm", hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16), hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12));

    decipher.setAuthTag(sealed.subarray(sealed.length - 16));

    const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);

    return JSON.parse(plain.subarray(0, plain.length - 1).toString()) as Record<string, unknown>;
}

const cookieOf = (response: Response) => decodeURIComponent(/pocket_auth=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1] ?? "");

async function logIn(agent: string): Promise<string> {
    const response = await fetch(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`, { redirect: "manual", headers: { "user-agent": agent } });

    assert.equal(response.status, 303);

    return cookieOf(response);
}

const asCookie = (cookie: string, path: string, body?: unknown, agent = CHROME) =>
    fetch(`${base}/api/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { cookie: `pocket_auth=${cookie}`, "x-pocket": "1", "content-type": "application/json", origin: base, "user-agent": agent },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

/** Tell the phone something: each browser with notifications on gets a push. Waits until `expected` paths got it. */
async function notify(expected: string[]): Promise<string[]> {
    const from = got.length;

    app.phoneEvents.add({ kind: "security", session: 0, title: "Signed in", text: "A recovery code was used." });
    await until(() => expected.every((path) => got.slice(from).some((each) => each.path === path)), `pushes to ${expected.join(", ")}`);
    // Pushes go one at a time, in the order the browsers turned them on: a later one has arrived, so have those before.
    await new Promise((resolve) => setTimeout(resolve, 100));

    return got.slice(from).map((each) => each.path);
}

test("a signed-out device gets no more pushes; signing out everywhere ends the other devices' too; one from before devices gets none", async () => {
    const laptop = await logIn(CHROME);
    const desktop = await logIn(FIREFOX);
    const tablet = await logIn(EDGE);
    const browsers = { laptop: browser("/send/laptop"), desktop: browser("/send/desktop"), tablet: browser("/send/tablet") };

    for (const [cookie, which, agent] of [[laptop, "laptop", CHROME], [desktop, "desktop", FIREFOX], [tablet, "tablet", EDGE]] as const) {
        const answer = await asCookie(cookie, "push", { subscription: browsers[which].subscription, language: "en" }, agent);

        assert.equal(answer.status, 200, which);
    }

    const listed = async (cookie: string) => ((await (await asCookie(cookie, "push")).json()) as { subscriptions: { name: string }[] }).subscriptions.map((each) => each.name).sort();
    const first = await notify(["/send/laptop", "/send/desktop", "/send/tablet"]);

    // The laptop is signed out from the desktop: no more pushes there, and it is gone from the list and the file.
    const laptopId = app.config.deviceByToken(laptop)!.id;

    assert.equal((await asCookie(desktop, `devices/${laptopId}/sign-out`, {})).status, 200);
    assert.ok(!(await notify(["/send/desktop", "/send/tablet"])).includes("/send/laptop"), "the signed-out laptop gets no push");
    assert.deepEqual(await listed(desktop), ["Edge on Windows", "Firefox on Linux"]);
    assert.ok(!readFileSync(join(dataDir, "web-push.json"), "utf8").includes("/send/laptop"));

    // Sign out every other device, from the desktop: the tablet's pushes end, the desktop's go on.
    assert.equal((await asCookie(desktop, "sign-out-everywhere", {})).status, 200);
    assert.deepEqual(await notify(["/send/desktop"]), ["/send/desktop"], "only the desktop's");
    assert.deepEqual(await listed(desktop), ["Firefox on Linux"]);

    // A browser that turned them on before devices got none, from the first: it turns them on again.
    assert.deepEqual([...first].sort(), ["/send/desktop", "/send/laptop", "/send/tablet"]);

    // The push names its device; this browser's sign-in says which device it is; a signed-out one's is refused.
    const desktopId = app.config.deviceByToken(desktop)!.id;
    const sent = got.find((each) => each.path === "/send/desktop")!;

    assert.equal(decrypt(sent.body, browsers.desktop.ua, browsers.desktop.auth).device, desktopId);
    assert.deepEqual(await (await asCookie(desktop, "push/device")).json(), { device: desktopId });
    assert.equal((await asCookie(laptop, "push/device")).status, 401, "its browser is signed out");
});

/** Run web/sw.js with a stand-in service worker, its sign-in answering `signedInAs`; what it showed for a push. */
async function swShows(push: Record<string, unknown>, signedInAs: string | null | "offline"): Promise<string[]> {
    const listeners: Record<string, (event: unknown) => void> = {};
    const shown: string[] = [];
    const asked: string[] = [];
    const self = {
        addEventListener: (type: string, listener: (event: unknown) => void) => (listeners[type] = listener),
        skipWaiting: () => {},
        clients: { claim: async () => {} },
        registration: { scope: "https://pi.example.test/", showNotification: async (title: string) => void shown.push(title) },
    };
    const fetch = async (url: string) => {
        asked.push(url);

        if (signedInAs === "offline") {
            throw new TypeError("Failed to fetch");
        }

        return { ok: true, json: async () => ({ device: signedInAs }) };
    };

    runInNewContext(readFileSync(join(import.meta.dirname, "../web/sw.js"), "utf8"), { self, fetch, URL });

    let waited: Promise<unknown> = Promise.resolve();

    listeners.push!({ data: { json: () => push, text: () => JSON.stringify(push) }, waitUntil: (promise: Promise<unknown>) => (waited = promise) });
    await waited;

    if (signedInAs !== "offline" && push.device !== undefined) {
        assert.deepEqual(asked, ["https://pi.example.test/api/push/device"]);
    }

    return shown;
}

test("the service worker shows a push only while its browser is signed in as the device it names", async () => {
    const push = { title: "Done: Build", body: "All tests pass.", url: "/s/3", tag: "pi-phone-s3", device: "device-1" };

    assert.deepEqual(await swShows(push, "device-1"), ["Done: Build"]);
    assert.deepEqual(await swShows(push, null), [], "signed out here");
    assert.deepEqual(await swShows(push, "device-2"), [], "another sign-in here");
    assert.deepEqual(await swShows(push, "offline"), [], "unknown");
    assert.deepEqual(await swShows({ title: "Old", body: "x" }, "device-1"), [], "a push naming no device");
});
