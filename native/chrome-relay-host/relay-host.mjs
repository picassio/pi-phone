#!/usr/bin/env node
/**
 * pi-phone's Chrome relay host (PP-636), the machine tool `relay`: between pi-phone (through the app's ssh forward) and
 * pi-phone's Chrome extension in the person's own Chrome on this machine. Node and nothing else (no packages).
 *
 * - Listens on 127.0.0.1 alone, at `--port` (47913, where the extension looks for it).
 * - A token of its own, new at each start, printed once as the first line, `{"port":…,"token":…}`: pi-phone reads it
 *   over ssh. pi-phone connects at `/pi?token=…`; one at a time.
 * - The extension connects at `/extension`, only from its own origin (`chrome-extension://<its id>`, fixed by its key).
 * - What pi-phone sends goes to the extension as it is, and the extension's answers and events back; the host answers
 *   `Relay.status` itself, and every command while no extension is connected with why.
 * - It lives only while pi-phone holds it: it ends when pi-phone's connection closes, or when none came within a minute
 *   of its start (pi-phone's server stopped, its ssh ended).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const VERSION = "1.0.0";
export const DEFAULT_PORT = 47913;
/** pi-phone's extension's id, from the key in its manifest (`native/chrome-relay/manifest.json`). */
export const EXTENSION_ID = "lfdfdhogipniiplcfkphjfnkdoidnaip";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 64 * 1024 * 1024;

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
    let extension;
    let hello;
    let stopped = false;
    let controlled = false;
    /** Commands pi-phone sent the extension, not answered yet: answered with why when it goes. */
    const pending = new Map();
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
    const extensionState = () => ({ connected: extension !== undefined, stopped, ...(hello === undefined ? {} : { version: hello.version, browser: hello.browser, userAgent: hello.userAgent, instance: hello.instance, tabs: hello.tabs }) });

    function end(why) {
        log(`relay host: ${why}`);
        clearTimeout(grace);
        clearInterval(ping);
        controller?.close();
        extension?.close();
        server.close();
        endClosed(why);
    }

    const grace = setTimeout(() => !controlled && end("pi-phone did not connect within a minute: ending"), graceMs);
    const ping = setInterval(() => extension?.send(JSON.stringify({ method: "Relay.ping" })), pingMs);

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

        if (extension === undefined) {
            toController({
                id: message.id,
                error: { message: stopped ? "The person stopped Pi in their Chrome (the relay's Stop)." : "pi-phone's Chrome extension is not connected on this machine: load it in Chrome (Settings › Machines › Chrome relay), or check that it is on." },
                ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
            });

            return;
        }

        pending.set(message.id, message.sessionId);
        extension.send(text);
    }

    function fromExtension(text) {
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
            hello = message.params ?? {};
            stopped = false;
            log(`relay host: the extension connected (${String(hello.browser ?? "Chrome")})`);
            toController({ method: "Relay.extension", params: extensionState() });

            return;
        }

        if (message.method === "Relay.stopped") {
            stopped = true;
            log("relay host: the person pressed Stop in Chrome");
            toController({ method: "Relay.extension", params: { ...extensionState(), stopped: true } });

            return;
        }

        if (typeof message.id === "number") {
            pending.delete(message.id);
        }

        controller?.send(text);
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

            if (extension !== undefined) {
                refuse(socket, "409 Conflict", "Another Chrome's extension is connected.");

                return;
            }

            accept();
            extension = peer(socket, fromExtension, () => {
                extension = undefined;
                hello = undefined;

                // Its commands not answered get why: pi-phone's waits end now, not at their time.
                for (const [id, sessionId] of pending) {
                    toController({ id, error: { message: "pi-phone's Chrome extension disconnected." }, ...(sessionId === undefined ? {} : { sessionId }) });
                }

                pending.clear();
                log("relay host: the extension disconnected");
                toController({ method: "Relay.extension", params: extensionState() });
            });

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
