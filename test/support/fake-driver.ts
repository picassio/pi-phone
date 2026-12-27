// A stand-in computer-use driver (PP-691) for tests, as fake-ocu stands in for ocu: run with node, it speaks the driver's
// protocol (badlogic/pi-roam-computer-use `docs/protocol.md`, version 2) on stdin and stdout, so no Windows or Mac is needed
// in CI. Its frame code is its own, not pi-phone's `protocol.ts`, so a mistake there does not hide here.
//
// It says hello first (`{ protocol, version: "fake-driver-v1", system: "windows", pid }`), then answers requests one after
// the other; `cancel` waits for none: it takes back the request it names (one that waits is not begun, one under way
// stops), which then fails `stopped`. Apps: Notepad (notepad.exe, its text, Save, File, a password field) and Calculator,
// which is in front (`in_use` for every action). Pressing "Slow" takes 3 s; "Hang" never answers; "Die" writes a panic
// to stderr and exits 101. `screenshot` sends FAKE_DRIVER_PICTURE bytes (200,000 by default: in pieces of 64 KiB), a PNG
// signature first. Its output goes in two writes per message, cut in the middle.
//
// FAKE_DRIVER_LOG: a file it appends a JSON line to per request it got ({ id, do, ... }), and "end" when its input ends.
// FAKE_DRIVER_PROTOCOL: the protocol its hello says (2). FAKE_DRIVER_HELLO=never: no hello; =exit: exits 3 at once with
// "no desktop here" on stderr; =late:<ms>: says hello after that long. FAKE_DRIVER_LOCKED=1: everything but status,
// permissions, ping and cancel fails `locked`. FAKE_DRIVER_GARBAGE=1: a frame that breaks the protocol after its hello.
// FAKE_DRIVER_SILENCE_MS: ends itself after hearing nothing for that long (the real one: ten minutes).
// FAKE_DRIVER_PING=hang: never answers `ping`.
import { appendFileSync } from "node:fs";

const log = process.env.FAKE_DRIVER_LOG;
const note = (entry: unknown) => {
    if (log !== undefined) {
        appendFileSync(log, `${JSON.stringify(entry)}\n`);
    }
};

const PIECE = 64 * 1024;

function frames(kind: number, id: number, body: Buffer): Buffer {
    const out: Buffer[] = [];

    for (let at = 0; at === 0 || at < body.length; at += PIECE) {
        const part = body.subarray(at, at + PIECE);
        const head = Buffer.alloc(9);
        const more = at + PIECE < body.length;

        head.writeUInt32LE(part.length + 5, 0);
        head.writeUInt8(more ? kind | 0x80 : kind, 4);
        head.writeUInt32LE(id, 5);
        out.push(head, part);
    }

    return Buffer.concat(out);
}

function send(kind: number, id: number, body: Buffer | object): void {
    const bytes = frames(kind, id, Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
    const cut = Math.floor(bytes.length / 2);

    process.stdout.write(bytes.subarray(0, cut));
    process.stdout.write(bytes.subarray(cut));
}

const answer = (id: number, fields: object) => send(3, id, fields);
const fail = (id: number, code: string, message: string, more: object = {}) => send(4, id, { code, message, ...more });

type Element = { ref: string; role: string; at: number[]; label?: string; value?: string; states?: string[] };

const notepad: Element[] = [
    { ref: "e1", role: "TextArea", at: [0, 40, 800, 500], label: "Text editor", value: "" },
    { ref: "e2", role: "Button", at: [700, 0, 80, 30], label: "Save" },
    { ref: "e3", role: "MenuItem", at: [0, 0, 40, 30], label: "File" },
    { ref: "e4", role: "TextField", at: [0, 560, 300, 30], label: "Password", states: ["password"] },
    { ref: "e5", role: "Button", at: [100, 0, 80, 30], label: "Slow" },
    { ref: "e6", role: "Button", at: [200, 0, 80, 30], label: "Hang" },
    { ref: "e7", role: "Button", at: [300, 0, 80, 30], label: "Die" },
    { ref: "e8", role: "Button", at: [400, 0, 80, 30], label: "Save as" },
];

const apps = [
    { app: "Notepad", bundle: "notepad.exe", pid: 4242, inFront: false, windows: [{ window: "1", title: "Untitled - Notepad", at: [0, 0, 800, 600], onScreen: true }] },
    { app: "Calculator", bundle: "calc.exe", pid: 4343, inFront: true, windows: [{ window: "2", title: "Calculator", at: [900, 0, 300, 500], onScreen: true }] },
];

type Request = { do: string; [key: string]: unknown };

/** Requests in arrival order, done one at a time; the ids taken back. */
const queue: { id: number; request: Request }[] = [];
const cancelled = new Set<number>();
let working = false;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function find(request: Request): Element | { error: [string, string, object?] } {
    const app = String(request.app ?? "");

    if (app === "Calculator" || app === "calc.exe") {
        return { error: ["in_use", "Calculator is in front: someone uses it"] };
    }

    if (app !== "Notepad" && app !== "notepad.exe") {
        return { error: ["no_app", `no app ${app}`] };
    }

    if (typeof request.ref === "string") {
        return notepad.find((each) => each.ref === request.ref) ?? { error: ["gone", `no element ${request.ref}`] };
    }

    const label = String(request.label ?? "").toLowerCase();
    const fits = notepad.filter((each) => (request.role === undefined || each.role === request.role) && (each.label ?? "").toLowerCase().startsWith(label));
    const exact = fits.filter((each) => (each.label ?? "").toLowerCase() === label);
    const chosen = exact.length > 0 ? exact : fits;

    if (chosen.length === 0) {
        return { error: ["no_match", `nothing called ${request.label}`] };
    }

    if (chosen.length > 1) {
        return { error: ["ambiguous", `${chosen.length} elements fit`, { candidates: chosen }] };
    }

    return chosen[0]!;
}

const surroundings = () => {
    const now = { front: "Calculator", keyboard: "Calculator", pointer: [950, 100], windowOrder: ["2", "1"] };

    return { before: now, after: now };
};

async function handle(id: number, request: Request): Promise<void> {
    if (cancelled.delete(id)) {
        fail(id, "stopped", "taken back before it began");

        return;
    }

    const locked = process.env.FAKE_DRIVER_LOCKED === "1";

    switch (request.do) {
        case "ping":
            if (process.env.FAKE_DRIVER_PING === "hang") {
                return;
            }

            answer(id, { at: Math.round(performance.now() * 1000) });

            return;
        case "status":
            answer(id, { system: "windows", osVersion: "10.0.26100", locked, permissions: [], signedIn: true, session: 1 });

            return;
        case "permissions":
            answer(id, { system: "windows", osVersion: "10.0.26100", locked, permissions: [] });

            return;
    }

    if (locked) {
        fail(id, "locked", "the screen is locked");

        return;
    }

    switch (request.do) {
        case "apps":
            answer(id, { apps: request.app === undefined ? apps : apps.filter((each) => each.app === request.app) });

            return;
        case "tree": {
            if (request.app !== "Notepad" && request.app !== "notepad.exe") {
                fail(id, "no_app", `no app ${String(request.app)}`);

                return;
            }

            const elements = notepad.slice(0, typeof request.limit === "number" ? request.limit : 300);

            answer(id, { app: "Notepad", window: "1", elements, ...(elements.length < notepad.length ? { more: notepad.length - elements.length } : {}) });

            return;
        }
        case "screenshot": {
            const size = Number(process.env.FAKE_DRIVER_PICTURE ?? 200_000);
            const picture = Buffer.alloc(size, 7);

            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(picture);
            send(5, id, picture);
            answer(id, { window: "1", mimeType: "image/png", width: 800, height: 600, region: [0, 0, 800, 600], pixelsPerPoint: 1 });

            return;
        }
        case "press":
        case "type":
        case "key":
        case "scroll":
        case "click": {
            const found = find(request);

            if ("error" in found) {
                fail(id, found.error[0], found.error[1], found.error[2]);

                return;
            }

            if (request.do === "click" && request.mayDisturb !== true) {
                fail(id, "may_disturb", "a click needs mayDisturb");

                return;
            }

            if (found.label === "Hang") {
                // Answers nothing until it is taken back.
                while (!cancelled.has(id)) {
                    await sleep(20);
                }
            }

            if (found.label === "Slow" || found.label === "Hang") {
                for (let waited = 0; waited < 3000 && !cancelled.has(id); waited += 20) {
                    await sleep(20);
                }

                if (cancelled.delete(id)) {
                    fail(id, "stopped", "taken back halfway");

                    return;
                }
            }

            if (found.label === "Die") {
                process.stderr.write("thread 'main' panicked: Die pressed\n");
                process.exit(101);
            }

            if (request.do === "type") {
                found.value = request.replace === true ? String(request.text) : `${found.value ?? ""}${String(request.text)}`;
                answer(id, { did: `typed ${String(request.text).length} characters`, element: found, arrived: "yes", surroundings: surroundings() });

                return;
            }

            answer(id, { did: `${request.do} ${found.label}`, element: found, surroundings: surroundings() });

            return;
        }
        case "close_menu":
            answer(id, { did: "no menu was open" });

            return;
        default:
            fail(id, "bad_request", `no request ${request.do}`);
    }
}

async function work(): Promise<void> {
    if (working) {
        return;
    }

    working = true;

    while (queue.length > 0) {
        const { id, request } = queue.shift()!;

        await handle(id, request);
    }

    working = false;
}

let heard = Date.now();
const silence = Number(process.env.FAKE_DRIVER_SILENCE_MS ?? 0);

if (silence > 0) {
    setInterval(() => {
        if (Date.now() - heard > silence) {
            process.stderr.write("heard nothing for a while: ending\n");
            process.exit(0);
        }
    }, 20);
}

let input = Buffer.alloc(0);
const parts = new Map<string, Buffer[]>();

function take(kind: number, id: number, body: Buffer): void {
    if (kind !== 2) {
        return;
    }

    const request = JSON.parse(body.toString()) as Request;

    heard = Date.now();
    note({ id, ...request });

    if (request.do === "cancel") {
        const target = Number(request.request);
        const waiting = queue.findIndex((each) => each.id === target);

        if (waiting >= 0) {
            queue.splice(waiting, 1);
            fail(target, "stopped", "taken back before it began");
        } else {
            cancelled.add(target);
        }

        answer(id, {});

        return;
    }

    queue.push({ id, request });
    void work();
}

function start(): void {
    process.stdin.on("data", (chunk: Buffer) => {
        input = Buffer.concat([input, chunk]);

        while (input.length >= 4) {
            const length = input.readUInt32LE(0);

            if (input.length < length + 4) {
                return;
            }

            const flagged = input.readUInt8(4);
            const id = input.readUInt32LE(5);
            const body = input.subarray(9, length + 4);
            const key = `${flagged & 0x7f} ${id}`;

            input = input.subarray(length + 4);
            parts.set(key, [...(parts.get(key) ?? []), body]);

            if ((flagged & 0x80) === 0) {
                const whole = Buffer.concat(parts.get(key)!);

                parts.delete(key);
                take(flagged & 0x7f, id, whole);
            }
        }
    });
    process.stdin.on("end", () => {
        note("end");
        process.exit(0);
    });

    if (process.env.FAKE_DRIVER_GARBAGE === "1") {
        const bad = Buffer.alloc(9);

        bad.writeUInt32LE(0x7fff_ffff, 0);
        setTimeout(() => process.stdout.write(bad), 50);
    }
}

const hello = process.env.FAKE_DRIVER_HELLO ?? "";

if (hello === "exit") {
    process.stderr.write("no desktop here\n");
    process.exit(3);
}

const sayHello = () => send(1, 0, { protocol: Number(process.env.FAKE_DRIVER_PROTOCOL ?? 2), version: "fake-driver-v1", system: "windows", pid: process.pid });

if (hello === "never") {
    start();
} else if (hello.startsWith("late:")) {
    setTimeout(() => {
        sayHello();
        start();
    }, Number(hello.slice(5)));
} else {
    sayHello();
    start();
}
