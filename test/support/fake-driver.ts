// A stand-in computer-use driver (PP-691) for tests: run with node, it speaks the driver's
// protocol (badlogic/pi-roam-computer-use `docs/protocol.md`, version 2) on stdin and stdout, so no Windows or Mac is needed
// in CI. Its frame code is its own, not pi-phone's `protocol.ts`, so a mistake there does not hide here.
//
// It says hello first (`{ protocol, version: "fake-driver-v1", system: "windows", pid }`), then answers requests one after
// the other; `cancel` waits for none: it takes back the request it names (one that waits is not begun, one under way
// stops), which then fails `stopped`. Apps: Notepad (notepad.exe, window 1: its text, Save, File, a password field, Delete
// all, Raise, Open help), Calculator, which is in front (`in_use` for every action), 1Password, and Registry Editor, which
// runs as an administrator. Pressing "Slow" takes 3 s; "Hang" never answers; "Die" writes a panic to stderr and exits
// 101; "Raise" is done but breaks the promise (`raised_window`, the windows' order changed); "Open help" opens Help Viewer
// (an app of its own). Pressing or typing into an element gives it the focus. Pressing File without `choose` answers its
// menu's items (closed again); with `choose`, `chose`. `screenshot` sends FAKE_DRIVER_PICTURE bytes (200,000 by default:
// in pieces of 64 KiB), a PNG's signature and header (800 x 600) first; FAKE_DRIVER_PICTURE=real: a real white PNG of
// 800 x 600. Its output goes in two writes per message, cut in the middle.
//
// FAKE_DRIVER_LOG: a file it appends a JSON line to per request it got ({ id, do, ... }), and "end" when its input ends.
// FAKE_DRIVER_PROTOCOL: the protocol its hello says (2). FAKE_DRIVER_HELLO=never: no hello; =exit: exits 3 at once with
// "no desktop here" on stderr; =late:<ms>: says hello after that long. FAKE_DRIVER_LOCKED=1, or the file
// FAKE_DRIVER_LOCK_FILE names exists: the screen is locked, as pi-phone's fork has it (PP-690): apps, tree and screenshot
// answer with `locked: true`, every action fails `locked`. FAKE_DRIVER_GARBAGE=1: a frame that breaks the protocol after
// its hello. FAKE_DRIVER_SILENCE_MS: ends itself after hearing nothing for that long (the real one: ten minutes).
// FAKE_DRIVER_PING=hang: never answers `ping`. FAKE_DRIVER_SYSTEM=linux: it is the Linux driver (its hello and status
// say so; its status has the accessibility permission of apps that ask first, not granted). FAKE_DRIVER_PROBLEM: what its
// status says stands in the way (the Linux driver's Wayland refusal); FAKE_DRIVER_ENV_LOG: a file it writes DISPLAY and
// DBUS_SESSION_BUS_ADDRESS to as it starts (what the desktop setup line set).
import { appendFileSync, existsSync } from "node:fs";
import { deflateSync } from "node:zlib";

const log = process.env.FAKE_DRIVER_LOG;
const SYSTEM = process.env.FAKE_DRIVER_SYSTEM ?? "windows";

if (process.env.FAKE_DRIVER_ENV_LOG !== undefined) {
    appendFileSync(process.env.FAKE_DRIVER_ENV_LOG, `${JSON.stringify({ DISPLAY: process.env.DISPLAY ?? null, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? null })}\n`);
}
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
    { ref: "e9", role: "Button", at: [500, 0, 80, 30], label: "Delete all" },
    { ref: "e10", role: "Button", at: [600, 0, 60, 30], label: "Raise" },
    { ref: "e11", role: "Button", at: [660, 0, 40, 30], label: "Open help" },
    { ref: "e12", role: "CheckBox", at: [320, 560, 120, 30], label: "Word wrap", value: "1" },
];

const apps = [
    { app: "Notepad", bundle: "notepad.exe", pid: 4242, inFront: false, windows: [{ window: 1, title: "Untitled - Notepad", at: [0, 0, 800, 600], onScreen: true }] },
    { app: "Calculator", bundle: "calc.exe", pid: 4343, inFront: true, windows: [{ window: 2, title: "Calculator", at: [900, 0, 300, 500], onScreen: true }] },
    { app: "1Password", bundle: "1Password.exe", pid: 4444, inFront: false, windows: [{ window: 3, title: "1Password", at: [0, 0, 600, 400], onScreen: true }] },
    { app: "Registry Editor", bundle: "regedit.exe", pid: 4545, inFront: false, administrator: true, windows: [{ window: 4, title: "Registry Editor", at: [0, 0, 600, 400], onScreen: true }] },
];
const help = { app: "Help Viewer", bundle: "hh.exe", pid: 4646, inFront: false, windows: [{ window: 5, title: "Notepad Help", at: [100, 100, 500, 400], onScreen: true }] };
let helpOpen = false;
/** The element with the keyboard focus. */
let focused: string | undefined;
const lockFile = process.env.FAKE_DRIVER_LOCK_FILE;
const isLocked = () => process.env.FAKE_DRIVER_LOCKED === "1" || (lockFile !== undefined && existsSync(lockFile));
const allApps = () => (helpOpen ? [...apps, help] : apps);
const windowOf = (app: string) => allApps().find((each) => each.app === app || each.bundle === app)?.windows[0];
/** An element as a read gives it: with the focus where it is. */
const shown = (element: Element): Element => {
    const states = [...(element.states ?? []), ...(element.ref === focused ? ["focused"] : [])];

    return { ...element, ...(states.length === 0 ? {} : { states }) };
};

/** A white PNG of `width` x `height`. */
function png(width: number, height: number): Buffer {
    const crc = (bytes: Buffer) => {
        let c = ~0;

        for (const byte of bytes) {
            c ^= byte;

            for (let k = 0; k < 8; k++) {
                c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            }
        }

        return ~c >>> 0;
    };
    const chunk = (type: string, data: Buffer) => {
        const out = Buffer.alloc(12 + data.length);

        out.writeUInt32BE(data.length, 0);
        out.write(type, 4, "ascii");
        data.copy(out, 8);
        out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);

        return out;
    };
    const header = Buffer.alloc(13);

    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.writeUInt8(8, 8);
    header.writeUInt8(2, 9);
    const rows = Buffer.alloc((width * 3 + 1) * height, 255);

    for (let row = 0; row < height; row++) {
        rows[row * (width * 3 + 1)] = 0;
    }

    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

type Request = { do: string; [key: string]: unknown };

/** Requests in arrival order, done one at a time; the ids taken back. */
const queue: { id: number; request: Request }[] = [];
const cancelled = new Set<number>();
let working = false;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function find(request: Request): Element | { error: [string, string, object?] } {
    const app = String(request.app ?? "");

    if (app === "Calculator" || app === "calc.exe") {
        return { error: ["in_use", "Calculator is in front: someone is using it. Nothing was done. Act once another app is in front."] };
    }

    if (app === "Help Viewer" && helpOpen) {
        return { error: ["no_match", "Help Viewer shows nothing to press"] };
    }

    if (app !== "Notepad" && app !== "notepad.exe") {
        return { error: ["no_app", `no app ${app}`] };
    }

    if (typeof request.ref === "string") {
        return notepad.find((each) => each.ref === request.ref) ?? { error: ["gone", `no element ${request.ref}`] };
    }

    if (request.label === undefined) {
        return { error: ["bad_request", "name an element: ref, or label and role"] };
    }

    const label = String(request.label).toLowerCase();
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

const surroundings = (raised = false) => {
    const now = { front: "Calculator", keyboard: "Calculator", pointer: [950, 100], windowOrder: [2, 1] };

    return { before: now, after: raised ? { ...now, windowOrder: [1, 2] } : now };
};

/** The menu File opens. */
const MENU = [
    { item: "Open", disabled: false },
    { item: "Delete file", disabled: false },
    { item: "Print", disabled: true },
];

async function handle(id: number, request: Request): Promise<void> {
    if (cancelled.delete(id)) {
        fail(id, "stopped", "taken back before it began");

        return;
    }

    const locked = isLocked();

    switch (request.do) {
        case "ping":
            if (process.env.FAKE_DRIVER_PING === "hang") {
                return;
            }

            answer(id, { at: Math.round(performance.now() * 1000) });

            return;
        case "status":
            answer(id, {
                system: SYSTEM,
                osVersion: SYSTEM === "linux" ? "Ubuntu 24.04 LTS (6.8.0)" : "10.0.26100",
                locked,
                permissions: SYSTEM === "linux" ? [{ id: "accessibility", name: "Apps that ask first show their accessibility", granted: false }] : [],
                signedIn: true,
                session: SYSTEM === "linux" ? "x11" : 1,
                ...(process.env.FAKE_DRIVER_PROBLEM === undefined ? {} : { problem: process.env.FAKE_DRIVER_PROBLEM }),
            });

            return;
        case "permissions":
            answer(id, { system: SYSTEM, osVersion: "10.0.26100", locked, permissions: [] });

            return;
    }

    // pi-phone's fork reads while locked, saying so (PP-690); actions stay refused.
    const marked = locked ? { locked: true } : {};

    if (locked && !["apps", "tree", "screenshot"].includes(request.do)) {
        fail(id, "locked", "The screen is locked: nothing is done until a person unlocks it.", marked);

        return;
    }

    switch (request.do) {
        case "apps":
            answer(id, { apps: request.app === undefined ? allApps() : allApps().filter((each) => each.app === request.app), ...marked });

            return;
        case "tree": {
            const window = windowOf(String(request.app));

            if (window === undefined) {
                fail(id, "no_app", `no app ${String(request.app)}`, marked);

                return;
            }

            if (request.app === "Help Viewer") {
                answer(id, { app: "Help Viewer", window, elements: [{ ref: "h1", role: "StaticText", at: [10, 10, 300, 20], label: "Notepad Help" }], ...marked });

                return;
            }

            if (request.app !== "Notepad" && request.app !== "notepad.exe") {
                answer(id, { app: String(request.app), window, elements: [], ...marked });

                return;
            }

            const label = typeof request.label === "string" ? request.label.toLowerCase() : undefined;
            const fitting = notepad.filter(
                (each) =>
                    (typeof request.role !== "string" || each.role.toLowerCase() === request.role.toLowerCase()) &&
                    (label === undefined || (each.label ?? "").toLowerCase().includes(label) || (each.value ?? "").toLowerCase().includes(label)),
            );
            const elements = fitting.slice(0, typeof request.limit === "number" ? request.limit : 300).map(shown);

            answer(id, { app: "Notepad", window, elements, ...(elements.length < fitting.length ? { more: fitting.length - elements.length } : {}), ...marked });

            return;
        }
        case "screenshot": {
            const real = process.env.FAKE_DRIVER_PICTURE === "real";
            const picture = real ? png(800, 600) : Buffer.alloc(Number(process.env.FAKE_DRIVER_PICTURE ?? 200_000), 7);

            if (!real) {
                png(800, 600).subarray(0, 24).copy(picture);
            }

            send(5, id, picture);
            answer(id, { window: windowOf(String(request.app)) ?? apps[0]!.windows[0], mimeType: "image/png", width: 800, height: 600, region: [0, 0, 800, 600], pixelsPerPoint: 1, ...marked });

            return;
        }
        case "press":
        case "type":
        case "key":
        case "scroll":
        case "click": {
            if (request.app === "Calculator" || request.app === "calc.exe") {
                fail(id, "in_use", "Calculator is in front: someone is using it. Nothing was done. Act once another app is in front.");

                return;
            }

            if (request.do === "press" && typeof request.menu === "string") {
                answer(id, { did: `pressed ${request.menu}`, surroundings: surroundings() });

                return;
            }

            if ((request.do === "key" || request.do === "type" || request.do === "scroll" || request.do === "click") && request.ref === undefined && request.label === undefined) {
                if (request.do === "click" && request.mayDisturb !== true) {
                    fail(id, "may_disturb", "a click needs mayDisturb");

                    return;
                }

                if (request.do === "type") {
                    const into = notepad.find((each) => each.ref === focused);

                    if (into === undefined) {
                        fail(id, "no_focus", "no field has the focus");

                        return;
                    }

                    into.value = `${into.value ?? ""}${String(request.text)}`;
                    answer(id, { did: `typed ${String(request.text).length} characters`, element: shown(into), arrived: "yes", surroundings: surroundings() });

                    return;
                }

                if (request.do === "click") {
                    // A click at a point gives the focus to what is there.
                    const [x, y] = [Number(request.x), Number(request.y)];
                    const there = notepad.findLast((each) => x >= each.at[0]! && x < each.at[0]! + each.at[2]! && y >= each.at[1]! && y < each.at[1]! + each.at[3]!);

                    focused = there?.ref ?? focused;
                }

                answer(id, {
                    did: request.do === "key" ? `sent ${String(request.key)}` : request.do === "click" ? "clicked" : "scrolled",
                    ...(request.do === "click" ? { pictureChanged: true } : {}),
                    surroundings: surroundings(),
                });

                return;
            }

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

            if (found.label === "Raise") {
                fail(id, "raised_window", "The action was done, but it brought the window above others.", { did: "pressed", element: found, raised: true, surroundings: surroundings(true) });

                return;
            }

            if (found.label === "Open help") {
                helpOpen = true;
            }

            if (request.do === "press" || request.do === "type" || request.do === "click") {
                focused = found.ref;
            }

            if (request.do === "type") {
                found.value = request.replace === true ? String(request.text) : `${found.value ?? ""}${String(request.text)}`;
                answer(id, { did: `typed ${String(request.text).length} characters`, element: shown(found), arrived: "yes", surroundings: surroundings() });

                return;
            }

            if (request.do === "press" && found.label === "File") {
                answer(
                    id,
                    typeof request.choose === "string"
                        ? { did: "pressed", element: shown(found), chose: request.choose, surroundings: surroundings() }
                        : { did: "pressed", element: shown(found), menu: MENU, surroundings: surroundings() },
                );

                return;
            }

            answer(id, { did: `${request.do} ${found.label}`, element: shown(found), surroundings: surroundings() });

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

const sayHello = () => send(1, 0, { protocol: Number(process.env.FAKE_DRIVER_PROTOCOL ?? 2), version: "fake-driver-v1", system: SYSTEM, pid: process.pid });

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
