// The computer-use driver client (PP-691): the protocol's frames put back together however they are cut, and a stand-in
// driver (`test/support/fake-driver.ts`) run by pi-env's daemon as a machine's would be: its hello (protocol, version),
// requests by id with pictures as bytes, refusals by code, cancel when the caller gives up or no answer comes, one driver
// per machine, its end after the idle time, pings while kept, a hung driver ended, a dead one started again on the next
// use, and three deaths in five minutes pausing it.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { driverBackend } from "../src/server/computer/backend.ts";
import { DriverClients, type DriverClientsOptions, type DriverEnd, DriverEnded, DriverFailure, DriverTimeout } from "../src/server/computer/driver-client.ts";
import { Decoder, encode, encodeJson, FRAME_MAX, KIND, type Message, PIECE } from "../src/server/computer/protocol.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "driver-client-")));
const FAKE = join(import.meta.dirname, "support", "fake-driver.ts");
const connection = new Connection({ command: [localDaemon()] });
const made: DriverClients[] = [];

after(() => {
    for (const clients of made) {
        clients.close();
    }

    connection.close();
    // The stand-in drivers end after close() returns and may still write in their folder: ENOTEMPTY on a busy CI
    // runner (Build APK #644). rmSync tries again on ENOTEMPTY and EBUSY.
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, what: string, ms = 8000): Promise<void> {
    for (const started = Date.now(); !check(); ) {
        if (Date.now() - started > ms) {
            throw new Error(`timed out waiting for ${what}`);
        }

        await sleep(20);
    }
}

let count = 0;

/** Clients whose every machine runs the fake with `env`, a log file each, and what they logged and heard end. */
function fixture(env: Record<string, string> = {}, options: Partial<DriverClientsOptions> = {}) {
    const log = join(root, `log-${++count}.jsonl`);
    const lines: string[] = [];
    const ends: DriverEnd[] = [];
    let commands = 0;

    writeFileSync(log, "");

    const clients = new DriverClients({
        connection: () => connection,
        command: async () => {
            commands++;

            return { cwd: root, argv: [process.execPath, FAKE], env: { FAKE_DRIVER_LOG: log, ...env } };
        },
        name: (machine) => `${machine}-box`,
        log: (line) => lines.push(line),
        ...options,
    });

    made.push(clients);
    clients.onEnd((end) => ends.push(end));

    const requests = () =>
        readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => JSON.parse(line) as Record<string, unknown> | string);

    return { clients, lines, ends, requests, commands: () => commands };
}

test("frames come back together however they are cut, long messages in pieces of 64 KiB mixed with others", () => {
    const got: Message[] = [];
    const decoder = new Decoder((message) => got.push(message));
    const picture = new Uint8Array(PIECE * 2 + 5).map((_, at) => at % 251);
    const long = encode(KIND.bytes, 7, picture);
    const short = encodeJson(KIND.answer, 8, { did: "x" });

    // Its first piece, then another message, then its rest: pieces of different messages may mix.
    const firstPiece = long.subarray(0, PIECE + 9);
    const stream = new Uint8Array([...firstPiece, ...short, ...long.subarray(PIECE + 9)]);

    // Cut anywhere: single bytes (a head split up) and odd chunks across frames.
    const sizes = [1, 2, 3, 1009];

    for (let at = 0, turn = 0; at < stream.length; turn++) {
        const size = sizes[turn % sizes.length]!;

        decoder.push(stream.slice(at, at + size));
        at += size;
    }

    assert.equal(got.length, 2);
    assert.deepEqual([got[0]!.kind, got[0]!.id], [KIND.answer, 8]);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(got[0]!.body)), { did: "x" });
    assert.deepEqual([got[1]!.kind, got[1]!.id], [KIND.bytes, 7]);
    assert.deepEqual(got[1]!.body, picture);
    assert.equal(long.length, picture.length + 3 * 9, "three pieces, a head each");
});

test("a frame out of bounds or an empty piece that is not the last breaks the protocol", () => {
    const big = new Uint8Array(9);

    new DataView(big.buffer).setUint32(0, FRAME_MAX + 1, true);
    assert.throws(() => new Decoder(() => {}).push(big), /a frame of 1048577 bytes/);

    const empty = new Uint8Array(9);

    new DataView(empty.buffer).setUint32(0, 5, true);
    empty[4] = KIND.bytes | 0x80;
    assert.throws(() => new Decoder(() => {}).push(empty), /a message without end/);
});

test("over pi-env's daemon: hello, status, apps, tree, a picture as bytes, actions and refusals by code", async () => {
    const { clients, requests, lines } = fixture();
    const backend = driverBackend(clients, "w1");
    const hello = await backend.hello();

    assert.equal(hello.protocol, 2);
    assert.equal(hello.version, "fake-driver-v1");
    assert.equal(hello.system, "windows");
    assert.equal(typeof hello.pid, "number");
    assert.match(lines.join("\n"), /the driver on w1-box started in \d+ ms: fake-driver-v1 \(windows, pid \d+\)/);

    const status = await backend.status();

    assert.equal(status.locked, false);
    assert.equal(status.osVersion, "10.0.26100");
    assert.equal(status.fields.session, 1);

    const apps = await backend.apps();

    assert.deepEqual(
        apps.map((each) => [each.app, each.inFront]),
        [
            ["Notepad", false],
            ["Calculator", true],
            ["1Password", false],
            ["Registry Editor", false],
        ],
    );

    const tree = await backend.tree({ app: "Notepad", limit: 3 });

    assert.deepEqual(
        tree.elements.map((each) => each.ref),
        ["e1", "e2", "e3"],
    );
    assert.equal(tree.more, 9);
    assert.deepEqual([tree.window.window, tree.window.title], [1, "Untitled - Notepad"], "the window, as the drivers answer it");

    const shot = await backend.screenshot({ app: "Notepad" });

    assert.equal(shot.bytes.length, 200_000, "the whole picture, put together from its pieces");
    assert.deepEqual([...shot.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.deepEqual([shot.width, shot.height, shot.mimeType, shot.window.window], [800, 600, "image/png", 1]);

    const typed = await backend.act({ do: "type", app: "Notepad", ref: "e1", text: "hello" });

    assert.equal(typed.fields.arrived, "yes");
    assert.equal(typed.element?.value, "hello");
    assert.equal(typed.surroundings?.before.front, "Calculator");

    const pressed = await backend.act({ do: "press", app: "Notepad", label: "save", role: "Button" });

    assert.equal(pressed.element?.ref, "e2", "the same label wins over one that starts with it");

    const ambiguous = await backend.act({ do: "press", app: "Notepad", label: "Sa" }).catch((error: unknown) => error);

    assert.ok(ambiguous instanceof DriverFailure);
    assert.equal(ambiguous.code, "ambiguous");
    assert.deepEqual(
        (ambiguous.fields.candidates as { ref: string }[]).map((each) => each.ref),
        ["e2", "e8"],
    );

    const inUse = await backend.act({ do: "press", app: "Calculator", label: "7" }).catch((error: unknown) => error);

    assert.ok(inUse instanceof DriverFailure);
    assert.equal(inUse.code, "in_use");

    const click = await backend.act({ do: "click", app: "Notepad", ref: "e2" }).catch((error: unknown) => error);

    assert.ok(click instanceof DriverFailure);
    assert.equal(click.code, "may_disturb");

    assert.deepEqual(
        requests()
            .filter((each): each is Record<string, unknown> => typeof each === "object")
            .map((each) => each.do),
        ["status", "apps", "tree", "screenshot", "type", "press", "press", "press", "click"],
    );
    assert.deepEqual(
        requests()
            .filter((each): each is Record<string, unknown> => typeof each === "object")
            .map((each) => each.id),
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "ids rise by one",
    );
});

test("a locked screen, as pi-phone's fork has it (PP-690): status says so, reads answer marked locked, actions are refused with `locked`", async () => {
    const { clients } = fixture({ FAKE_DRIVER_LOCKED: "1" });
    const backend = driverBackend(clients, "w1");

    assert.equal((await backend.status()).locked, true);
    assert.equal((await backend.tree({ app: "Notepad" })).locked, true);

    const press = await backend.act({ do: "press", app: "Notepad", ref: "e2" }).catch((error: unknown) => error);

    assert.ok(press instanceof DriverFailure);
    assert.equal(press.code, "locked");
});

test("a caller giving up sends cancel: the driver stops halfway, and the next request is answered at once", async () => {
    const { clients, requests } = fixture();
    const backend = driverBackend(clients, "w1");

    await backend.hello();

    const controller = new AbortController();
    const slow = backend.act({ do: "press", app: "Notepad", label: "Slow" }, { signal: controller.signal });

    await sleep(200);
    controller.abort(new Error("the owner pressed Stop"));
    await assert.rejects(slow, /the owner pressed Stop/);

    const began = Date.now();

    await backend.tree({ app: "Notepad" });
    assert.ok(Date.now() - began < 1500, `the slow press stopped (${Date.now() - began} ms)`);

    const objects = requests().filter((each): each is Record<string, unknown> => typeof each === "object");
    const press = objects.find((each) => each.do === "press")!;

    assert.deepEqual(
        objects.find((each) => each.do === "cancel"),
        { id: (press.id as number) + 1, do: "cancel", request: press.id },
    );
});

test("no answer in time: the request is taken back with cancel, and the driver goes on", async () => {
    const { clients, requests } = fixture();
    const backend = driverBackend(clients, "w1");
    const hung = await backend.act({ do: "press", app: "Notepad", label: "Hang" }, { timeoutMs: 400 }).catch((error: unknown) => error);

    assert.ok(hung instanceof DriverTimeout);
    assert.match(hung.message, /did not answer press in 0\.4 s: it was told to stop/);
    await until(() => requests().some((each) => typeof each === "object" && each.do === "cancel"), "the cancel reaching the driver");
    assert.equal((await backend.apps()).length, 4, "the same driver answers the next request");
});

test("one driver per machine: concurrent first uses share one start; other machines have their own", async () => {
    const { clients, commands } = fixture();
    const [a, b] = await Promise.all([clients.ask("w1", { do: "status" }), clients.ask("w1", { do: "apps" })]);

    assert.equal(a.fields.system, "windows");
    assert.ok(Array.isArray(b.fields.apps));
    assert.equal(commands(), 1);

    await clients.ask("w2", { do: "status" });
    assert.equal(commands(), 2);
    assert.notEqual(clients.running("w1")?.pid, clients.running("w2")?.pid);
});

test("a driver that dies fails the request in flight with its log, and the next use starts another", async () => {
    const { clients, ends } = fixture();
    const backend = driverBackend(clients, "w1");
    const first = (await backend.hello()).pid;
    const died = await backend.act({ do: "press", app: "Notepad", label: "Die" }).catch((error: unknown) => error);

    assert.ok(died instanceof DriverEnded);
    assert.match(died.message, /the computer-use driver on w1-box ended: thread 'main' panicked: Die pressed/);
    await until(() => ends.length === 1, "the end");
    assert.deepEqual(ends[0], { machine: "w1", why: died.message, death: true });

    const again = await backend.hello();

    assert.notEqual(again.pid, first, "a new driver");
    assert.equal((await backend.apps()).length, 4);
});

test("three deaths in five minutes pause the driver, with the last reason, until the first is five minutes old", async () => {
    let shift = 0;
    const { clients } = fixture({}, { now: () => Date.now() + shift });
    const backend = driverBackend(clients, "w1");

    for (let death = 0; death < 3; death++) {
        await assert.rejects(backend.act({ do: "press", app: "Notepad", label: "Die" }), DriverEnded);
        await until(() => clients.running("w1") === undefined, "the death");
        await sleep(50);
    }

    const paused = await backend.hello().catch((error: unknown) => error);

    assert.ok(paused instanceof DriverEnded);
    assert.match(paused.message, /ended 3 times in 5 minutes, the last time: .*Die pressed\. It starts again in \d+ s\./);

    shift = 5 * 60_000 + 1000;
    assert.equal((await backend.hello()).version, "fake-driver-v1");
});

test("a driver that cannot start: no hello in time, another protocol, an exit before hello, broken frames", async () => {
    const silent = fixture({ FAKE_DRIVER_HELLO: "never" }, { helloMs: 1000 });

    await assert.rejects(silent.clients.client("w1"), /the computer-use driver on w1-box did not say hello in 1 s/);

    const old = fixture({ FAKE_DRIVER_PROTOCOL: "1" });

    await assert.rejects(old.clients.client("w1"), /speaks protocol 1, pi-phone 2/);

    const gone = fixture({ FAKE_DRIVER_HELLO: "exit" });

    await assert.rejects(gone.clients.client("w1"), /the computer-use driver on w1-box ended: no desktop here/);
    assert.equal(gone.ends[0]?.death, true);

    const garbage = fixture({ FAKE_DRIVER_GARBAGE: "1" });

    await garbage.clients.client("w1");
    await until(() => garbage.ends.length === 1, "the broken protocol");
    assert.match(garbage.ends[0]!.why, /broke its protocol: a frame of 2147483647 bytes/);
});

test("a machine without the driver: its command's error, and no death counted", async () => {
    const clients = new DriverClients({
        connection: () => connection,
        command: async () => {
            throw new Error("the cu-driver machine tool is not installed on w1-box (Settings › Machines › tools)");
        },
    });

    made.push(clients);

    for (let tries = 0; tries < 4; tries++) {
        await assert.rejects(clients.client("w1"), /the cu-driver machine tool is not installed on w1-box/);
    }
});

test("five idle minutes end the driver (its input closes, not a death); the next use starts another", async () => {
    const { clients, ends, requests } = fixture({}, { idleMs: 300 });
    const first = (await clients.client("w1")).hello.pid;

    await clients.ask("w1", { do: "status" });
    await until(() => ends.length === 1, "the idle end");
    assert.equal(ends[0]!.death, false);
    assert.match(ends[0]!.why, /was stopped/);
    await until(() => requests().includes("end"), "the driver hearing its input end");

    await clients.ask("w1", { do: "status" });
    assert.notEqual(clients.running("w1")?.pid, first);
});

test("a kept driver hears a ping every 2 minutes and outlives its idle time and its own silence limit", async () => {
    const { clients, ends, requests } = fixture({ FAKE_DRIVER_SILENCE_MS: "600" }, { idleMs: 300, pingMs: 150 });
    const release = driverBackend(clients, "w1").keep();
    const pid = (await clients.client("w1")).hello.pid;

    await sleep(1500);
    assert.equal(clients.running("w1")?.pid, pid, "the same driver");
    assert.equal(ends.length, 0);
    assert.ok(requests().filter((each) => typeof each === "object" && each.do === "ping").length >= 5);

    release();
    await until(() => ends.length === 1, "the idle end after the release");
    assert.equal(ends[0]!.death, false);
});

test("a kept driver that does not answer a ping is hung: it is ended, as a death", async () => {
    const { clients, ends } = fixture({ FAKE_DRIVER_PING: "hang" }, { pingMs: 150, pingTimeoutMs: 300 });
    const release = clients.keep("w1");

    await clients.client("w1");
    await until(() => ends.length === 1, "the hung driver's end");
    assert.match(ends[0]!.why, /the computer-use driver on w1-box did not answer a ping in 0\.3 s/);
    assert.equal(ends[0]!.death, true);
    release();
});

test("close ends every driver, and nothing starts after it", async () => {
    const { clients, ends } = fixture();

    await Promise.all([clients.client("w1"), clients.client("w2")]);
    clients.close();
    await until(() => ends.length === 2, "both ends");
    assert.ok(ends.every((each) => !each.death));
    await assert.rejects(clients.client("w1"), /closed: the server is stopping/);
});
