#!/usr/bin/env node
/**
 * pi-phone's Chrome relay host (PP-636), the machine tool `relay`: between pi-phone (through the app's ssh forward) and
 * pi-phone's Chrome extension in the person's own Chrome on this machine. Node and nothing else (no packages).
 *
 * - Listens on 127.0.0.1 alone, at `--port` (47913, where the extension looks for it).
 * - A token of its own, new at each start, printed once as the first line, `{"port":…,"token":…}`: pi-phone reads it
 *   over ssh. pi-phone connects at `/pi?token=…`; one at a time.
 * - The extension connects at `/extension`, only from its own origin (`chrome-extension://<its id>`, fixed by its key):
 *   one per Chrome profile it is loaded in (PP-642), each naming itself in its `Relay.hello` (`profile`: a random id
 *   kept in that profile's `chrome.storage.local`; `label`: the name the person gave it in the popup). Every profile
 *   stays connected; none is refused (a second one got 409 before, and Chrome logged it over and over).
 * - pi-phone chooses one profile (`Relay.select`); what it sends goes to that profile's extension as it is, and that
 *   extension's answers and events back. With one profile connected and none chosen, that one. The host answers
 *   `Relay.status` and `Relay.profiles` (each profile with its tab in front) itself, and every command while the
 *   profile is not connected with why. The other profiles hear only who uses which (`Relay.state`), for their popups.
 * - An extension of before profiles (1.0.0, no `profile` in its hello) is a profile too, by its `instance` id.
 * - It lives only while pi-phone holds it: it ends when pi-phone's connection closes, or when none came within a minute
 *   of its start (pi-phone's server stopped, its ssh ended).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const VERSION = "1.1.0";
export const DEFAULT_PORT = 47913;
/** pi-phone's extension's id, from the key in its manifest (`native/chrome-relay/manifest.json`). */
export const EXTENSION_ID = "lfdfdhogipniiplcfkphjfnkdoidnaip";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 64 * 1024 * 1024;
/** Chrome profiles connected at once, at most: each profile's extension is one. */
export const MAX_EXTENSIONS = 32;
/** How long a profile's extension may take to say its tab in front (`Relay.profiles`). */
const FRONT_MS = 3000;

/** A profile's name as the extension gives it: one line, at most 60 characters; its default from its id. */
export function profileLabel(label, profile) {
    const text = typeof label === "string" ? label.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, 60) : "";

    return text === "" ? `Profile ${String(profile).slice(0, 4)}` : text;
}

/** A WebSocket's frame (RFC 6455) from this end: never masked. */
export function frame(opcode, payload) {
    const length = payload.length;
    const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);

    if (length >= 126 && length < 65536) {
        head[0] = 0x80 | opcode;
        head[1] = 126;
        head.writeUInt16BE(length, 2);
    } else if (length >= 65536) {
        head[0] = 0x80 | opcode;
        head[1] = 127;
        head.writeBigUInt64BE(BigInt(length), 2);
    }

    return Buffer.concat([head, payload]);
}

/**
 * Reads a peer's frames: `push` a chunk, and each whole message comes to `onMessage` (text), pings are answered by
 * `onPing`, a close by `onClose`. Throws on what is no WebSocket's (an unmasked client frame, a message too big).
 */
export function reader({ onMessage, onPing, onClose, masked = true }) {
    let buffer = Buffer.alloc(0);
    let parts = [];

    return function push(chunk) {
        buffer = Buffer.concat([buffer, chunk]);

        for (;;) {
            if (buffer.length < 2) {
                return;
            }

            const fin = (buffer[0] & 0x80) !== 0;
            const opcode = buffer[0] & 0x0f;
            const isMasked = (buffer[1] & 0x80) !== 0;
            let length = buffer[1] & 0x7f;
            let offset = 2;

            if (length === 126) {
                if (buffer.length < 4) {
                    return;
                }

                length = buffer.readUInt16BE(2);
                offset = 4;
            } else if (length === 127) {
                if (buffer.length < 10) {
                    return;
                }

                const big = buffer.readBigUInt64BE(2);

                if (big > BigInt(MAX_MESSAGE)) {
                    throw new Error("A message bigger than 64 MB.");
                }

                length = Number(big);
                offset = 10;
            }

            if (isMasked !== masked) {
                throw new Error(masked ? "A client's frame that is not masked." : "A masked frame from the server.");
            }

            const total = offset + (isMasked ? 4 : 0) + length;

            if (buffer.length < total) {
                return;
            }

            const key = isMasked ? buffer.subarray(offset, offset + 4) : undefined;
            const payload = Buffer.from(buffer.subarray(total - length, total));

            if (key !== undefined) {
                for (let i = 0; i < payload.length; i++) {
                    payload[i] ^= key[i & 3];
                }
            }

            buffer = buffer.subarray(total);

            if (opcode === 0x8) {
                onClose();

                return;
            }

            if (opcode === 0x9) {
                onPing(payload);
                continue;
            }

            if (opcode === 0xa) {
                continue;
            }

            parts.push(payload);

            if (parts.reduce((sum, part) => sum + part.length, 0) > MAX_MESSAGE) {
                throw new Error("A message bigger than 64 MB.");
            }

            if (fin) {
                const whole = Buffer.concat(parts);

                parts = [];
                onMessage(whole.toString("utf8"));
            }
        }
    };
}

/** One peer's socket after the handshake: `send` text, `close`, and its messages to `onMessage`. */
function peer(socket, onMessage, onGone) {
    let open = true;
    const gone = () => {
        if (open) {
            open = false;
            socket.destroy();
            onGone();
        }
    };
    const push = reader({
        onMessage,
        onPing: (payload) => open && socket.write(frame(0xa, payload)),
        onClose: () => {
            if (open) {
                socket.write(frame(0x8, Buffer.alloc(0)));
            }

            gone();
        },
    });

    socket.on("data", (chunk) => {
        try {
            push(chunk);
        } catch {
            gone();
        }
    });
    // The peer's end (its process gone: the kernel's FIN) ends it too; an upgraded socket stays half open otherwise.
    socket.on("end", gone);
    socket.on("close", gone);
    socket.on("error", gone);

    return {
        send: (text) => open && socket.write(frame(0x1, Buffer.from(text, "utf8"))),
        close: () => {
            if (open) {
                socket.write(frame(0x8, Buffer.alloc(0)));
                socket.end();
                gone();
            }
        },
        get open() {
            return open;
        },
    };
}

function refuse(socket, status, why) {
    socket.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${why}\n`);
}

/**
 * Start the relay host: resolves once it listens, with its port and token, and `closed`, which resolves when it ends.
 * `graceMs`: how long it waits for pi-phone's connection after it starts.
 */
export function startHost({ port = DEFAULT_PORT, extensionId = EXTENSION_ID, graceMs = 60_000, pingMs = 20_000, log = (line) => process.stderr.write(`${line}\n`) } = {}) {
    const token = randomBytes(32).toString("hex");
    let controller;
    let controlled = false;
    /** The profiles' extensions that said hello: profile id → { peer, hello, profile, label, legacy, stopped }. */
    const extensions = new Map();
    /** Extensions connected that have not said hello yet: no command goes to them. */
    const unnamed = new Set();
    /** The profile pi-phone chose (`Relay.select`), and who drives it (`Relay.who`). */
    let selected;
    let who;
    /** Profiles that went after the person pressed Stop there: pi-phone hears they are stopped, not just gone. */
    const stoppedGone = new Set();
    /** Commands pi-phone sent a profile's extension, not answered yet: id → { profile, sessionId }; answered with why when it goes. */
    const pending = new Map();
    /** The host's own questions to the extensions (`Relay.profiles`): negative ids → their answer. */
    const asked = new Map();
    let nextAsk = -1;
    const startedAt = Date.now();
    let endClosed;
    const closed = new Promise((resolve) => (endClosed = resolve));

    const server = createServer((request, response) => {
        if (request.method === "GET" && request.url === "/relay") {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ relay: "pi-phone", version: VERSION }));

            return;
        }

        response.writeHead(404, { "content-type": "text/plain" });
        response.end("Not found\n");
    });

    const toController = (message) => controller?.send(JSON.stringify(message));
    /** The profile pi-phone's commands go to: the one chosen, or the only one while none is. */
    const current = () => (selected !== undefined ? extensions.get(selected) : extensions.size === 1 ? [...extensions.values()][0] : undefined);
    const profileState = (each) => ({
        profile: each.profile,
        label: each.label,
        ...(each.legacy ? { legacy: true } : {}),
        stopped: each.stopped,
        version: each.hello.version,
        browser: each.hello.browser,
        userAgent: each.hello.userAgent,
        instance: each.hello.instance,
        tabs: each.hello.tabs,
    });
    const extensionState = () => {
        const chosen = current();
        const profiles = [...extensions.values()].map(profileState);

        return {
            connected: selected !== undefined ? chosen !== undefined : extensions.size > 0,
            stopped:
                chosen !== undefined
                    ? chosen.stopped
                    : selected !== undefined
                      ? stoppedGone.has(selected)
                      : profiles.length > 0
                        ? profiles.every((each) => each.stopped)
                        : stoppedGone.size > 0,
            ...(chosen === undefined ? {} : profileState(chosen)),
            ...(selected === undefined ? {} : { selected }),
            profiles,
        };
    };
    const changed = () => toController({ method: "Relay.extension", params: extensionState() });

    /** Every profile hears whether it is the one pi-phone uses, and by whom: its popup says so. */
    function tellProfiles() {
        const chosen = current();

        for (const each of extensions.values()) {
            if (!each.legacy) {
                each.peer.send(JSON.stringify({ method: "Relay.state", params: { selected: each === chosen && selected !== undefined, who: who ?? null, using: selected === undefined ? null : (chosen?.label ?? null) } }));
            }
        }
    }

    function end(why) {
        log(`relay host: ${why}`);
        clearTimeout(grace);
        clearInterval(ping);
        controller?.close();

        for (const each of [...extensions.values()].map((one) => one.peer).concat([...unnamed])) {
            each.close();
        }

        server.close();
        endClosed(why);
    }

    const grace = setTimeout(() => !controlled && end("pi-phone did not connect within a minute: ending"), graceMs);
    const ping = setInterval(() => {
        for (const each of [...extensions.values()].map((one) => one.peer).concat([...unnamed])) {
            each.send(JSON.stringify({ method: "Relay.ping" }));
        }
    }, pingMs);

    /** Ask one profile's extension a command of the host's own; undefined when it does not answer in time or fails. */
    function ask(each, method, params = {}) {
        const id = nextAsk--;

        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                asked.delete(id);
                resolve(undefined);
            }, FRONT_MS);

            asked.set(id, (message) => {
                clearTimeout(timer);
                asked.delete(id);
                resolve(message.error === undefined ? message.result : undefined);
            });
            each.peer.send(JSON.stringify({ id, method, params }));
        });
    }

    /** Every profile connected, with its tab in front (a web page's title and address, or none): pi-phone's card. */
    async function profiles() {
        const list = [...extensions.values()];
        const fronts = await Promise.all(list.map((each) => (each.stopped ? undefined : ask(each, "Relay.activeTab"))));

        return list.map((each, i) => {
            const front = fronts[i];

            return { ...profileState(each), front: front?.targetId === undefined ? null : { targetId: front.targetId, title: String(front.title ?? ""), url: String(front.url ?? "") } };
        });
    }

    function notConnected() {
        if (selected !== undefined ? stoppedGone.has(selected) : extensions.size === 0 && stoppedGone.size > 0) {
            return "The person stopped Pi in their Chrome (the relay's Stop).";
        }

        if (selected !== undefined) {
            return `The Chrome profile pi-phone chose (${selected}) is not connected now: its Chrome closed, or the extension is off there.`;
        }

        if (extensions.size > 1) {
            return `Several Chrome profiles are connected (${[...extensions.values()].map((each) => each.label).join(", ")}): pi-phone chooses one first (Relay.select).`;
        }

        return "pi-phone's Chrome extension is not connected on this machine: load it in Chrome (Settings › Machines › Chrome relay), or check that it is on.";
    }

    function fromController(text) {
        let message;

        try {
            message = JSON.parse(text);
        } catch {
            return;
        }

        if (typeof message.id !== "number" || typeof message.method !== "string") {
            return;
        }

        if (message.method === "Relay.status") {
            toController({ id: message.id, result: { port: server.address().port, startedAt, version: VERSION, extension: extensionState() } });

            return;
        }

        if (message.method === "Relay.profiles") {
            void profiles().then((list) => toController({ id: message.id, result: { profiles: list } }));

            return;
        }

        // pi-phone chooses the profile it uses (the owner's card): its commands go there from now on; none clears it.
        if (message.method === "Relay.select") {
            const wanted = message.params?.profile;

            if (wanted === undefined || wanted === null) {
                selected = undefined;
                who = undefined;
                tellProfiles();
                toController({ id: message.id, result: {} });
                changed();

                return;
            }

            const each = extensions.get(String(wanted));

            if (each === undefined) {
                toController({ id: message.id, error: { message: `No Chrome profile ${String(wanted)} is connected.` } });

                return;
            }

            selected = each.profile;
            who = undefined;
            log(`relay host: pi-phone uses the profile ${each.label}`);
            tellProfiles();
            toController({ id: message.id, result: { profile: each.profile, label: each.label } });
            changed();

            return;
        }

        const each = current();

        if (each === undefined || each.stopped) {
            toController({
                id: message.id,
                error: { message: each?.stopped ? "The person stopped Pi in their Chrome (the relay's Stop)." : notConnected() },
                ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
            });

            return;
        }

        if (message.method === "Relay.who") {
            who = String(message.params?.who ?? "pi-phone").slice(0, 80);
            tellProfiles();
        }

        pending.set(message.id, { profile: each.profile, sessionId: message.sessionId });
        each.peer.send(text);
    }

    /** What one extension says: its hello names its profile; answers go to pi-phone; events only from the profile it uses. */
    function fromExtension(state, text) {
        let message;

        try {
            message = JSON.parse(text);
        } catch {
            return;
        }

        if (message.method === "Relay.pong") {
            return;
        }

        if (message.method === "Relay.hello") {
            const hello = message.params ?? {};
            const legacy = typeof hello.profile !== "string";
            const profile = String(legacy ? (hello.instance ?? `legacy-${-nextAsk}`) : hello.profile).slice(0, 64);

            // The same profile again (its worker restarted, its old socket not closed yet): the new one is it.
            const before = extensions.get(profile);

            if (before !== undefined && before.peer !== state.peer) {
                extensions.delete(profile);
                before.peer.close();

                for (const [id, { profile: of, sessionId }] of pending) {
                    if (of === profile) {
                        pending.delete(id);
                        toController({ id, error: { message: `pi-phone's Chrome extension connected again (${before.label}): try again.` }, ...(sessionId === undefined ? {} : { sessionId }) });
                    }
                }
            }

            extensions.delete(state.profile);
            unnamed.delete(state.peer);
            stoppedGone.delete(profile);
            Object.assign(state, { hello, profile, label: profileLabel(hello.label, profile), legacy, stopped: false });
            extensions.set(profile, state);
            log(`relay host: the profile ${state.label} connected (${String(hello.browser ?? "Chrome")}${legacy ? ", an extension of before profiles" : ""})`);
            tellProfiles();
            changed();

            return;
        }

        if (state.profile === undefined) {
            return;
        }

        // The person named the profile in the popup.
        if (message.method === "Relay.profile") {
            state.label = profileLabel(message.params?.label, state.profile);
            log(`relay host: the profile ${state.profile} is named ${state.label}`);
            tellProfiles();
            changed();

            return;
        }

        if (message.method === "Relay.stopped") {
            state.stopped = true;
            log(`relay host: the person pressed Stop in Chrome (${state.label})`);
            changed();

            return;
        }

        if (typeof message.id === "number") {
            if (message.id < 0) {
                asked.get(message.id)?.(message);

                return;
            }

            if (pending.get(message.id)?.profile === state.profile) {
                pending.delete(message.id);
                controller?.send(text);
            }

            return;
        }

        // Events: only the profile pi-phone uses has Pi's sessions.
        if (current() === state) {
            controller?.send(text);
        }
    }

    server.on("upgrade", (request, socket) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const key = request.headers["sec-websocket-key"];

        if (typeof key !== "string" || String(request.headers.upgrade).toLowerCase() !== "websocket") {
            refuse(socket, "400 Bad Request", "A WebSocket only.");

            return;
        }

        const accept = () =>
            socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(key + GUID).digest("base64")}\r\n\r\n`);

        if (url.pathname === "/extension") {
            if (request.headers.origin !== `chrome-extension://${extensionId}`) {
                refuse(socket, "403 Forbidden", "Only pi-phone's Chrome extension connects here.");

                return;
            }

            // Every profile's extension is let in (PP-642); only a number past any person's profiles is not.
            if (extensions.size + unnamed.size >= MAX_EXTENSIONS) {
                refuse(socket, "503 Service Unavailable", `${MAX_EXTENSIONS} Chrome profiles are connected already.`);

                return;
            }

            accept();

            const state = {};

            state.peer = peer(
                socket,
                (text) => fromExtension(state, text),
                () => {
                    unnamed.delete(state.peer);

                    if (state.profile === undefined || extensions.get(state.profile) !== state) {
                        return;
                    }

                    extensions.delete(state.profile);

                    if (state.stopped) {
                        stoppedGone.add(state.profile);
                    }

                    // Its commands not answered get why: pi-phone's waits end now, not at their time.
                    for (const [id, { profile, sessionId }] of pending) {
                        if (profile === state.profile) {
                            pending.delete(id);
                            toController({ id, error: { message: `pi-phone's Chrome extension disconnected (${state.label}).` }, ...(sessionId === undefined ? {} : { sessionId }) });
                        }
                    }

                    log(`relay host: the profile ${state.label} disconnected`);
                    tellProfiles();
                    changed();
                },
            );
            unnamed.add(state.peer);

            return;
        }

        if (url.pathname === "/pi") {
            const given = Buffer.from(url.searchParams.get("token") ?? "");
            const wanted = Buffer.from(token);

            if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
                refuse(socket, "403 Forbidden", "Wrong token.");

                return;
            }

            if (controller !== undefined) {
                refuse(socket, "409 Conflict", "pi-phone is connected already.");

                return;
            }

            accept();
            controlled = true;
            controller = peer(socket, fromController, () => {
                controller = undefined;
                end("pi-phone's connection closed: ending");
            });

            return;
        }

        refuse(socket, "404 Not Found", "No such endpoint.");
    });

    return new Promise((resolve, reject) => {
        server.once("error", (error) => {
            clearTimeout(grace);
            clearInterval(ping);
            reject(
                error.code === "EADDRINUSE"
                    ? new Error(`Port ${port} on 127.0.0.1 is in use: another relay host runs there, or another program. Stop it, then start the relay again.`)
                    : error,
            );
        });
        server.listen(port, "127.0.0.1", () => resolve({ port: server.address().port, token, closed, stop: () => end("stopped") }));
    });
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;

if (isMain) {
    const args = process.argv.slice(2);

    if (args.includes("--version")) {
        process.stdout.write(`pi-phone relay host ${VERSION}\n`);
        process.exit(0);
    }

    const value = (name) => {
        const at = args.indexOf(name);

        return at < 0 ? undefined : args[at + 1];
    };
    const port = value("--port") === undefined ? DEFAULT_PORT : Number(value("--port"));

    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        process.stderr.write("--port is a whole number from 0 to 65535.\n");
        process.exit(2);
    }

    startHost({ port, ...(value("--extension-id") === undefined ? {} : { extensionId: value("--extension-id") }) }).then(
        (host) => {
            process.stdout.write(`${JSON.stringify({ port: host.port, token: host.token })}\n`);
            host.closed.then(() => process.exit(0));
        },
        (error) => {
            process.stderr.write(`${error.message}\n`);
            process.exit(3);
        },
    );
}
