/**
 * What Pi leaves running (PP-704, epic PP-700): a dev server, a test run, a tunnel that a session's command started in
 * the background and that outlives the command. Every command a session runs carries two marks in its environment,
 * `PI_PHONE_SESSION` (its conversation) and `PI_PHONE_RUN` (the command), which every process it starts inherits; once
 * the command has ended, the processes still carrying its marks are left running. They are found in `/proc`: on this
 * phone (and the server edition's Linux) read directly, on a Linux machine by one script through its pi-env daemon.
 * macOS and Windows machines are not looked at yet (follow-ups of PP-704).
 *
 * Each one is a tree: the process whose parent is not left running itself (a shell's `npm run dev &` leaves npm, which
 * runs vite), with every left process under it. It shows what the top one runs, since when, the ports the tree listens
 * on and the end of the file its output goes to. On Linux the ports are read from `/proc/net/tcp`; Android denies apps
 * that file, so on the phone the ports a process names (`--port 5173`, `localhost:3000` in its log) are tried with a
 * connection, and only those that answer count. Stop sends SIGTERM to the tree, and SIGKILL a few seconds later to what
 * is still there.
 *
 * A place with something left running is looked at again now and then, to see it end; the machines with something left
 * running are kept in `<data>/background.json`, so they are looked at again after a restart, with this pi-phone's own id,
 * which every run token starts with: another pi-phone's processes on the same machine are not its. Nothing here runs a
 * model.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { open, readdir, readFile, readlink, stat } from "node:fs/promises";
import { connect } from "node:net";
import { uptime } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Jobs } from "./jobs.ts";

const context = BACKGROUND_CONTEXT;

/** The marks every command of a session carries, and every process it starts inherits. */
export const SESSION_MARK = "PI_PHONE_SESSION";
export const RUN_MARK = "PI_PHONE_RUN";

/** The place of the phone's own processes (and the server edition's), beside machines' ids. */
export const PHONE = "phone";

/** The kernel's clock ticks a second in `/proc/<pid>/stat` (USER_HZ: 100 on every Linux the app runs on). */
const TICKS = 100;
/** How much of the end of a process's output file is read, and how much of it is kept. */
const TAIL_BYTES = 4096;
const TAIL_CHARS = 1500;
const TAIL_LINES = 12;
/** How much of a command line is kept. */
const COMMAND_CHARS = 300;
/** After a command ends, how long before its place is looked at: its output's last bytes may still come (pi-durable's grace). */
const AFTER_RUN_MS = 1500;
/** While something is left running there, how often a place is looked at again, to see it end. */
const POLL_MS = { phone: 15_000, machine: 60_000 } as const;
/** How old a place's look may be when Running now asks: older ones are looked at again (the board keeps the last). */
const FRESH_MS = { phone: 4000, machine: 30_000 } as const;
/** How long a machine has to answer a look. */
const SCAN_SECONDS = 20;
/** How long Stop waits after SIGTERM before SIGKILL. */
const KILL_AFTER_MS = 3000;
/** How long a port has to accept a connection to count (the phone). */
const PORT_MS = 400;
/** Terminal escape codes. */
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;
/** A run's token: this pi-phone's id, its server start's, and the command's number. */
const RUN_TOKEN = /^[a-z0-9]{1,16}\.[a-z0-9]{1,16}\.[0-9]{1,12}$/;

/** A process carrying a session's marks, as read from `/proc`. */
export type RawProcess = {
    pid: number;
    ppid: number;
    /** When it started, in clock ticks after boot (`/proc/<pid>/stat` field 22). */
    start: number;
    /** Its state letter: Z for a zombie, which is gone but for its parent's wait. */
    state: string;
    /** The conversation and the command its marks name. */
    conversation: number;
    run: string;
    argv: string[];
    /** `PORT` in its environment (the phone only). */
    port?: number;
    /** Where its output goes (`/proc/<pid>/fd/1`): a file's path, `pipe:[…]`, `/dev/null`. */
    out?: string;
    /** The end of that file, when it is one. */
    tail?: string;
    /** The inodes of its sockets (Linux: matched with the listening ones). */
    sockets: number[];
};

/** One look at a place: its processes carrying marks, its uptime, and (Linux) the listening sockets by inode. */
export type Scan = { processes: RawProcess[]; uptimeSeconds: number; listening?: Map<number, number> };

/** A process tree left running by a session's command, as the app shows it. */
export type LeftProcess = {
    /** Its id: the place, the top process's pid and start (a pid alone may be reused). */
    key: string;
    /** The session (its root), and the conversation whose command left it (a subagent's, or the session's). */
    session: number;
    conversation: number;
    /** `phone`, or the machine's id; the machine's name. */
    place: string;
    machine?: string;
    pid: number;
    /** Every process of the tree, the top one first. */
    pids: { pid: number; start: number }[];
    /** What the top process runs, its keys hidden. */
    command: string;
    since: number;
    ports: number[];
    /** The file its output goes to, and its end, its keys hidden. */
    file?: string;
    tail?: string;
};

/** What the module needs of the app. */
export type BackgroundHost = {
    dataDir: string;
    /** Stop runs as a job (`background.stop`, PP-731): what it signalled, and the end of the tree's output, kept. */
    jobs: Jobs;
    /** The session a conversation belongs to (itself, for a session; its session, for a subagent). */
    rootOf(conversation: number): number;
    /** The machine a folder is on (`places.ts`); undefined on this phone. */
    machineOf(cwd: string): string | undefined;
    /** A place's environment, without the session's marks (the looks are no session's commands). */
    envOf(cwd: string): ExecutionEnv;
    /** A machine's name and system, while it is known. */
    machine(id: string): { name: string; platform?: string } | undefined;
    /** Keys and hidden values taken out of what is shown, as the session's output is. */
    redact(text: string, conversation: number): string;
    /** The app's own port: never one of a process's. */
    ownPort(): number | undefined;
    /** What is left running changed: the session list and Running now show it. */
    changed(): void;
    log(line: string): void;
};

type PlaceState = {
    /** A folder on the place, to run the look in (a machine's). */
    cwd: string;
    found: LeftProcess[];
    /** When it was last looked at; 0: never. */
    at: number;
    /** Why the last look failed. */
    error?: string;
    scanning?: Promise<void>;
    timer?: NodeJS.Timeout;
};

// ─── What a look reads ───

/** `/proc/<pid>/stat`'s fields after the command's name (which may hold spaces and parentheses). */
export function parseStat(line: string): { state: string; ppid: number; start: number } | undefined {
    const close = line.lastIndexOf(")");

    if (close < 0) {
        return undefined;
    }

    const fields = line.slice(close + 2).split(" ");
    const ppid = Number(fields[1]);
    const start = Number(fields[19]);

    return fields[0] === undefined || !Number.isSafeInteger(ppid) || !Number.isSafeInteger(start) ? undefined : { state: fields[0], ppid, start };
}

/** The marks in an environment (`NAME=value` records), and its `PORT`. */
export function parseMarks(records: readonly string[]): { conversation: number; run: string; port?: number } | undefined {
    let conversation: number | undefined;
    let run: string | undefined;
    let port: number | undefined;

    for (const record of records) {
        if (record.startsWith(`${SESSION_MARK}=`)) {
            const value = Number(record.slice(SESSION_MARK.length + 1));

            conversation = Number.isSafeInteger(value) && value > 0 ? value : undefined;
        } else if (record.startsWith(`${RUN_MARK}=`)) {
            const value = record.slice(RUN_MARK.length + 1);

            run = RUN_TOKEN.test(value) ? value : undefined;
        } else if (record.startsWith("PORT=")) {
            const value = Number(record.slice(5));

            port = validPort(value) ? value : undefined;
        }
    }

    return conversation === undefined || run === undefined ? undefined : { conversation, run, ...(port === undefined ? {} : { port }) };
}

const validPort = (port: number): boolean => Number.isInteger(port) && port > 0 && port < 65536;

/** The listening TCP sockets in `/proc/net/tcp` or `tcp6`, by inode: their ports. */
export function parseListening(text: string, into = new Map<number, number>()): Map<number, number> {
    for (const line of text.split("\n").slice(1)) {
        const fields = line.trim().split(/\s+/);

        // State 0A: LISTEN.
        if (fields.length < 10 || fields[3] !== "0A") {
            continue;
        }

        const port = Number.parseInt(fields[1]!.split(":").pop() ?? "", 16);
        const inode = Number(fields[9]);

        if (validPort(port) && Number.isSafeInteger(inode) && inode > 0) {
            into.set(inode, port);
        }
    }

    return into;
}

/** The inode of a `socket:[…]` link. */
const socketInode = (link: string): number | undefined => {
    const match = /^socket:\[(\d+)\]$/.exec(link);

    return match === null ? undefined : Number(match[1]);
};

/** Whether a process's output goes to a file worth reading the end of. */
const isFile = (out: string | undefined): out is string => out !== undefined && out.startsWith("/") && !out.startsWith("/dev/") && !out.endsWith(" (deleted)");

async function tailOf(path: string): Promise<string | undefined> {
    const info = await stat(path);

    if (!info.isFile()) {
        return undefined;
    }

    const length = Math.min(info.size, TAIL_BYTES);
    const handle = await open(path, "r");

    try {
        const buffer = Buffer.alloc(length);

        await handle.read(buffer, 0, length, info.size - length);

        return buffer.toString("utf8");
    } finally {
        await handle.close();
    }
}

/**
 * This server's own processes carrying marks, from `/proc`. Each read can fail as a process ends while it is read, or
 * belongs to someone else (the server edition sees every process): such a process is skipped.
 */
export async function scanLocal(): Promise<Scan> {
    const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
    const processes: RawProcess[] = [];

    await Promise.all(
        pids.map(async (name) => {
            const dir = `/proc/${name}`;
            let environ: string;

            try {
                environ = await readFile(`${dir}/environ`, "utf8");
            } catch {
                return;
            }

            if (!environ.includes(`${RUN_MARK}=`)) {
                return;
            }

            const marks = parseMarks(environ.split("\0"));

            if (marks === undefined) {
                return;
            }

            try {
                const stat = parseStat(await readFile(`${dir}/stat`, "utf8"));

                if (stat === undefined) {
                    return;
                }

                const argv = (await readFile(`${dir}/cmdline`, "utf8")).split("\0").filter((word) => word !== "");
                const fds = await readdir(`${dir}/fd`).catch(() => [] as string[]);
                const links = await Promise.all(fds.map((fd) => readlink(`${dir}/fd/${fd}`).catch(() => "")));
                const out = await readlink(`${dir}/fd/1`).catch(() => undefined);
                const tail = isFile(out) ? await tailOf(out).catch(() => undefined) : undefined;

                processes.push({
                    pid: Number(name),
                    ...stat,
                    ...marks,
                    argv,
                    ...(out === undefined ? {} : { out }),
                    ...(tail === undefined ? {} : { tail }),
                    sockets: links.map(socketInode).filter((inode): inode is number => inode !== undefined),
                });
            } catch {
                // It ended while it was read.
            }
        }),
    );

    // Android denies apps `/proc/net/tcp` (its ports are tried instead, `portsNamed`); Linux gives it.
    const listening = process.platform === "android" ? undefined : parseListening(await readFile("/proc/net/tcp6", "utf8").catch(() => ""), parseListening(await readFile("/proc/net/tcp", "utf8")));

    return { processes, uptimeSeconds: uptime(), ...(listening === undefined ? {} : { listening }) };
}

/**
 * The look on a Linux machine, as one script: each process carrying the marks, a line of each kind about it (base64
 * where the text is free), and the listening sockets. `grep -z` reads the environments without a process each.
 */
export const LINUX_SCRIPT = [
    "export LC_ALL=C",
    'echo "U $(cut -d" " -f1 /proc/uptime)"',
    'for f in /proc/net/tcp /proc/net/tcp6; do [ -r "$f" ] && awk \'NR>1 && $4=="0A" {print "N", $2, $10}\' "$f"; done',
    `grep -a -l -z '^${RUN_MARK}=' /proc/[0-9]*/environ 2>/dev/null | while read -r e; do`,
    '  d=${e%/environ}',
    `  m=$(grep -a -z '^\\(${SESSION_MARK}\\|${RUN_MARK}\\)=' "$e" 2>/dev/null | tr '\\0' ' ') || continue`,
    '  s=$(cat "$d/stat" 2>/dev/null) || continue',
    '  echo "P ${d#/proc/}"',
    '  echo "E $m"',
    '  echo "S $(printf %s "$s" | base64 | tr -d "\\n")"',
    '  echo "C $(base64 < "$d/cmdline" 2>/dev/null | tr -d "\\n")"',
    '  o=$(readlink "$d/fd/1" 2>/dev/null); echo "F $o"',
    '  echo "K $(for l in "$d"/fd/*; do readlink "$l"; done 2>/dev/null | sed -n "s/^socket:\\[\\([0-9]*\\)\\]$/\\1/p" | tr "\\n" " ")"',
    '  case "$o" in /dev/*|*" (deleted)") ;; /*) [ -f "$o" ] && echo "O $(tail -c ' + TAIL_BYTES + ' "$o" | base64 | tr -d "\\n")";; esac',
    "done",
].join("\n");

const fromBase64 = (text: string): string => Buffer.from(text, "base64").toString("utf8");

/** What `LINUX_SCRIPT` printed, as a look. */
export function parseLinuxScan(output: string): Scan {
    const processes: RawProcess[] = [];
    const listening = new Map<number, number>();
    let uptimeSeconds: number | undefined;
    let current: Partial<RawProcess> & { marks?: ReturnType<typeof parseMarks> } = {};
    const flush = () => {
        const marks = current.marks;

        if (current.pid !== undefined && marks !== undefined && current.ppid !== undefined && current.start !== undefined && current.state !== undefined) {
            processes.push({
                pid: current.pid,
                ppid: current.ppid,
                start: current.start,
                state: current.state,
                conversation: marks.conversation,
                run: marks.run,
                argv: current.argv ?? [],
                ...(current.out === undefined ? {} : { out: current.out }),
                ...(current.tail === undefined ? {} : { tail: current.tail }),
                sockets: current.sockets ?? [],
            });
        }

        current = {};
    };

    for (const line of output.split("\n")) {
        const kind = line.slice(0, 1);
        const rest = line.slice(2);

        switch (kind) {
            case "U":
                uptimeSeconds = rest.trim() === "" ? undefined : Number(rest);
                break;
            case "N": {
                const [address, inode] = rest.split(" ");
                const port = Number.parseInt((address ?? "").split(":").pop() ?? "", 16);

                if (validPort(port) && Number(inode) > 0) {
                    listening.set(Number(inode), port);
                }

                break;
            }
            case "P":
                flush();
                current.pid = Number(rest);
                break;
            case "E":
                current.marks = parseMarks(rest.trim().split(" "));
                break;
            case "S": {
                const parsed = parseStat(fromBase64(rest));

                if (parsed !== undefined) {
                    Object.assign(current, parsed);
                }

                break;
            }
            case "C":
                current.argv = fromBase64(rest).split("\0").filter((word) => word !== "");
                break;
            case "F":
                if (rest !== "") {
                    current.out = rest;
                }

                break;
            case "K":
                current.sockets = rest.trim() === "" ? [] : rest.trim().split(" ").map(Number).filter((inode) => inode > 0);
                break;
            case "O":
                current.tail = fromBase64(rest);
                break;
        }
    }

    flush();

    if (uptimeSeconds === undefined || !Number.isFinite(uptimeSeconds)) {
        throw new Error("The machine did not say its uptime: is /proc there?");
    }

    return { processes, uptimeSeconds, listening };
}

// ─── What is left running ───

/**
 * The trees left running: the processes whose command is not running now (`live`, the runs at work) and that are not
 * zombies, each tree from a process whose parent is not one of them, the top ones oldest first.
 */
export function treesOf(processes: readonly RawProcess[], live: ReadonlySet<string>): RawProcess[][] {
    const left = processes.filter((each) => !live.has(each.run) && each.state !== "Z");
    const byPid = new Map(left.map((each) => [each.pid, each]));
    const children = new Map<number, RawProcess[]>();

    for (const each of left) {
        if (byPid.has(each.ppid) && each.ppid !== each.pid) {
            children.set(each.ppid, [...(children.get(each.ppid) ?? []), each]);
        }
    }

    return left
        .filter((each) => !byPid.has(each.ppid) || each.ppid === each.pid)
        .sort((a, b) => a.start - b.start || a.pid - b.pid)
        .map((root) => {
            const tree: RawProcess[] = [];
            const seen = new Set<number>();
            const walk = (node: RawProcess) => {
                if (seen.has(node.pid)) {
                    return;
                }

                seen.add(node.pid);
                tree.push(node);

                for (const child of (children.get(node.pid) ?? []).sort((a, b) => a.start - b.start)) {
                    walk(child);
                }
            };

            walk(root);

            return tree;
        });
}

/** A command line to show: its words, quoted where they hold spaces, cut short. */
export function commandOf(argv: readonly string[]): string {
    const line = argv.map((word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word)).join(" ");

    return line.length > COMMAND_CHARS ? `${line.slice(0, COMMAND_CHARS - 1)}…` : line;
}

/** The end of an output file to show: escape codes out, a carriage return's overwritten line as it ended, its last lines. */
export function tailText(raw: string): string {
    const lines = raw
        .replace(ANSI, "")
        .split("\n")
        .map((line) => line.split("\r").filter((part) => part !== "").pop() ?? "")
        .join("\n")
        .replace(/\s+$/, "")
        .split("\n")
        .slice(-TAIL_LINES)
        .join("\n");

    return lines.length > TAIL_CHARS ? `…${lines.slice(-(TAIL_CHARS - 1))}` : lines;
}

/**
 * The ports a process names, to try on the phone (where `/proc/net/tcp` is denied): in its command line (`--port 5173`,
 * `-p 3000`, `PORT=8080`, `localhost:8788`, ssh's `-L 5173:…`, `http.server 8000`), its `PORT`, and the addresses its
 * output says it serves on.
 */
export function portsNamed(argv: readonly string[], port: number | undefined, tail: string | undefined): number[] {
    const found = new Set<number>();
    const line = argv.join(" ");
    const add = (text: string | undefined) => {
        const value = Number(text);

        if (validPort(value)) {
            found.add(value);
        }
    };
    const scan = (text: string, pattern: RegExp) => {
        for (const match of text.matchAll(pattern)) {
            add(match[1]);
        }
    };

    if (port !== undefined) {
        found.add(port);
    }

    scan(line, /(?:^|\s)(?:--port|--listen-port|-p|-P)(?:=|\s+)(\d{2,5})\b/g);
    scan(line, /\bPORT=(\d{2,5})\b/g);
    scan(line, /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/g);
    scan(line, /(?:^|\s)-L\s*(?:[\w.-]+:)?(\d{2,5}):/g);
    scan(line, /\bhttp\.server\s+(\d{2,5})\b/g);

    if (tail !== undefined) {
        const text = tail.replace(ANSI, "");

        scan(text, /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/g);
        scan(text, /\b(?:listening|serving|running|started|available)\b[^\n]{0,40}?\bport\s+(\d{2,5})\b/gi);
    }

    return [...found].sort((a, b) => a - b);
}

/** Whether something here accepts connections on `port` now. */
function answers(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = connect({ host: "127.0.0.1", port });
        const done = (ok: boolean) => {
            socket.destroy();
            resolve(ok);
        };

        socket.setTimeout(PORT_MS, () => done(false));
        socket.once("connect", () => done(true));
        socket.once("error", () => done(false));
    });
}

// ─── The module ───

export class BackgroundProcesses {
    readonly #host: BackgroundHost;
    /**
     * This pi-phone's own id, kept with its data: a run token starts with it, so the processes of another pi-phone on the
     * same machine (the server edition beside the phone's sessions there, or tests) are never taken for its own.
     */
    readonly #server: string;
    /** Then this server start's: a run of an earlier start is never at work. */
    readonly #boot = randomBytes(4).toString("hex");
    #counter = 0;
    /** The commands at work now, by token: their processes are not left running yet. */
    readonly #live = new Set<string>();
    readonly #places = new Map<string, PlaceState>();
    /** `{ server, places }`: the id, and the machines with something left running, by id, with a folder there. */
    readonly #file: string;
    #closed = false;

    constructor(host: BackgroundHost) {
        this.#host = host;
        this.#file = join(host.dataDir, "background.json");

        if (existsSync(this.#file)) {
            const kept = JSON.parse(readFileSync(this.#file, "utf8")) as { server?: unknown; places?: unknown };

            if (typeof kept.server !== "string" || !/^[a-z0-9]{8,16}$/.test(kept.server)) {
                throw new Error(`${this.#file} has no server id: it was not written by pi-phone.`);
            }

            this.#server = kept.server;

            for (const [id, cwd] of Object.entries((kept.places ?? {}) as Record<string, unknown>)) {
                if (typeof cwd === "string" && host.machineOf(cwd) === id) {
                    this.#state(id, cwd);
                }
            }
        } else {
            this.#server = randomBytes(6).toString("hex");
            this.#keep();
        }
    }

    /** Look at the phone, and at the machines that had something left running when the server stopped. */
    start(): void {
        this.#state(PHONE, "/");

        for (const place of this.#places.keys()) {
            void this.#scan(place);
        }
    }

    close(): void {
        this.#closed = true;

        for (const state of this.#places.values()) {
            clearTimeout(state.timer);
        }
    }

    /** `base`, with the session's marks on every command it runs, and a look at its place after each one ends. */
    wrap(base: ExecutionEnv, conversation: number, cwd: string): ExecutionEnv {
        const exec: ExecutionEnv["exec"] = async (command, options, ctx) => {
            const run = `${this.#server}.${this.#boot}.${++this.#counter}`;

            this.#live.add(run);

            try {
                return await base.exec(command, { ...options, env: { ...options?.env, [SESSION_MARK]: String(conversation), [RUN_MARK]: run } }, ctx);
            } finally {
                this.#live.delete(run);
                this.#soon(this.#placeOf(cwd), cwd);
            }
        };

        return new Proxy(base, {
            get(target, property) {
                if (property === "exec") {
                    return exec;
                }

                const value: unknown = Reflect.get(target, property, target);

                return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
            },
        });
    }

    /** Everything left running that is known now, by place: the phone first. */
    all(): LeftProcess[] {
        return [...this.#places.values()].flatMap((state) => state.found);
    }

    /** What a session's commands (its subagents' too) left running. */
    ofSession(session: number): LeftProcess[] {
        return this.all().filter((each) => each.session === session);
    }

    /** How many trees each session left running, with their ports: the session list's. */
    counts(): Map<number, { count: number; ports: number[] }> {
        const counts = new Map<number, { count: number; ports: number[] }>();

        for (const each of this.all()) {
            const kept = counts.get(each.session) ?? { count: 0, ports: [] };

            kept.count++;
            kept.ports = [...new Set([...kept.ports, ...each.ports])].sort((a, b) => a - b);
            counts.set(each.session, kept);
        }

        return counts;
    }

    /** The places whose last look failed, with why: what Pi is told when it lists. */
    problems(): { place: string; machine?: string; error: string }[] {
        return [...this.#places.entries()].flatMap(([place, state]) =>
            state.error === undefined ? [] : [{ place, ...(place === PHONE ? {} : { machine: this.#host.machine(place)?.name ?? place }), error: state.error }],
        );
    }

    /** Running now is open: places not looked at lately are looked at again (the board shows the last look meanwhile). */
    refresh(): void {
        const now = Date.now();

        for (const [place, state] of this.#places) {
            if (state.scanning === undefined && now - state.at >= (place === PHONE ? FRESH_MS.phone : FRESH_MS.machine)) {
                void this.#scan(place);
            }
        }
    }

    /** Look at every place known now, and wait for them. */
    async lookAll(): Promise<void> {
        await Promise.all([...this.#places.keys()].map((place) => this.#scan(place)));
    }

    /** Look at a place now, and wait for it: what is left running there afterwards. */
    async look(place: string): Promise<LeftProcess[]> {
        if (!this.#places.has(place)) {
            return [];
        }

        await this.#scan(place);

        return this.#places.get(place)?.found ?? [];
    }

    /** The tree `key`, as last seen. */
    find(key: string): LeftProcess | undefined {
        return this.all().find((each) => each.key === key);
    }

    /**
     * Stop the tree `key`: SIGTERM to each of its processes that is still the one seen (its pid with its start), then,
     * a few seconds later, SIGKILL to what is still there. What is left of it after. It runs as a job
     * (`background.stop`): the end of the tree's output first, then each signal, kept after the tree is gone.
     */
    async stop(key: string): Promise<{ stopped: boolean; left: number }> {
        const known = this.find(key);

        if (known === undefined) {
            return { stopped: true, left: 0 };
        }

        const job = this.#host.jobs.start("background.stop", {
            label: `Stop ${known.command}${known.machine === undefined ? "" : ` on ${known.machine}`}`,
            args: { key, place: known.place, pids: known.pids.map((each) => each.pid), command: known.command },
            conversation: known.conversation,
        });

        if (known.tail !== undefined && known.tail !== "") {
            job.write(`${known.tail}\n`);
        }

        const signal = async (name: "TERM" | "KILL") => {
            // Looked at again first: only processes that are still the ones seen get the signal.
            const scan = await this.#read(known.place);
            const now = new Set(scan.processes.map((each) => `${each.pid}:${each.start}`));
            const targets = known.pids.filter((each) => now.has(`${each.pid}:${each.start}`)).map((each) => each.pid);

            if (targets.length > 0) {
                job.say(`SIG${name}`);
                job.write(`[pi-phone] SIG${name} to ${targets.join(" ")}\n`);
                await this.#kill(known.place, targets, name);
            }

            return targets.length;
        };

        return await job.run(
            async () => {
                if ((await signal("TERM")) > 0) {
                    await new Promise((resolve) => setTimeout(resolve, KILL_AFTER_MS));
                    await signal("KILL");
                }

                const after = await this.look(known.place);
                const still = after.find((each) => each.key === key);

                return { stopped: still === undefined, left: still?.pids.length ?? 0 };
            },
            (result) => result,
        );
    }

    #placeOf(cwd: string): string {
        return this.#host.machineOf(cwd) ?? PHONE;
    }

    #state(place: string, cwd: string): PlaceState {
        let state = this.#places.get(place);

        if (state === undefined) {
            state = { cwd, found: [], at: 0 };
            this.#places.set(place, state);
        }

        return state;
    }

    /** A command ended: its place is looked at shortly (once for several that end together). */
    #soon(place: string, cwd: string): void {
        if (this.#closed) {
            return;
        }

        const state = this.#state(place, cwd);

        clearTimeout(state.timer);
        state.timer = setTimeout(() => void this.#scan(place), AFTER_RUN_MS);
        state.timer.unref?.();
    }

    /** A look at a place, with only this pi-phone's processes. */
    async #read(place: string): Promise<Scan> {
        const scan = await this.#readAll(place);

        return { ...scan, processes: scan.processes.filter((each) => each.run.startsWith(`${this.#server}.`)) };
    }

    async #readAll(place: string): Promise<Scan> {
        if (place === PHONE) {
            return await scanLocal();
        }

        const state = this.#places.get(place);
        const machine = this.#host.machine(place);

        if (state === undefined || machine === undefined) {
            throw new Error("The machine was removed.");
        }

        if (machine.platform !== "linux") {
            throw new Error(`Processes left running are looked for on Linux machines only, not yet on ${machine.platform ?? "a machine not connected yet"}.`);
        }

        const env = this.#host.envOf(state.cwd);
        let output = "";
        const result = await env.exec(
            LINUX_SCRIPT,
            {
                timeout: SCAN_SECONDS,
                onOutput: (text, _context, info) => {
                    if (info.stream === "stdout") {
                        output += text;
                    }
                },
            },
            context,
        );

        if (!result.ok) {
            throw new Error(result.error.message);
        }

        return parseLinuxScan(output);
    }

    async #kill(place: string, pids: readonly number[], signal: "TERM" | "KILL"): Promise<void> {
        if (place === PHONE) {
            for (const pid of pids) {
                try {
                    process.kill(pid, `SIG${signal}`);
                } catch {
                    // It ended on its own meanwhile.
                }
            }

            return;
        }

        const state = this.#places.get(place);

        if (state === undefined) {
            return;
        }

        const result = await this.#host.envOf(state.cwd).exec(`kill -${signal} ${pids.join(" ")} 2>/dev/null; true`, { timeout: SCAN_SECONDS }, context);

        if (!result.ok) {
            throw new Error(`The machine did not take the signal: ${result.error.message}`);
        }
    }

    /** Look at a place: one look at a time, whoever asks waits for the one under way. */
    #scan(place: string): Promise<void> {
        const state = this.#places.get(place);

        if (state === undefined) {
            return Promise.resolve();
        }

        if (state.scanning !== undefined) {
            return state.scanning;
        }

        state.scanning = this.#scanNow(place, state).finally(() => {
            state.scanning = undefined;
        });

        return state.scanning;
    }

    async #scanNow(place: string, state: PlaceState): Promise<void> {
        clearTimeout(state.timer);
        const before = JSON.stringify(state.found);
        const hadError = state.error;

        try {
            const scan = await this.#read(place);

            state.found = await this.#found(place, scan, Date.now());
            delete state.error;
        } catch (error) {
            state.error = error instanceof Error ? error.message : String(error);
        }

        state.at = Date.now();

        if (place !== PHONE) {
            try {
                this.#keep();
            } catch (error) {
                this.#host.log(`${this.#file} could not be written, so this machine is looked at again only after its next command: ${String(error)}`);
            }
        }

        if (JSON.stringify(state.found) !== before || state.error !== hadError) {
            this.#host.changed();
        }

        // Looked at again while something is left running there, to see it end.
        if (!this.#closed && state.found.length > 0) {
            state.timer = setTimeout(() => void this.#scan(place), place === PHONE ? POLL_MS.phone : POLL_MS.machine);
            state.timer.unref?.();
        }
    }

    async #found(place: string, scan: Scan, now: number): Promise<LeftProcess[]> {
        const host = this.#host;
        const machine = place === PHONE ? undefined : host.machine(place)?.name;
        const own = host.ownPort();

        return await Promise.all(
            treesOf(scan.processes, this.#live).map(async (tree) => {
                const top = tree[0]!;
                const conversation = top.conversation;
                const session = host.rootOf(conversation);
                const output = tree.find((each) => each.tail !== undefined);
                let ports: number[];

                if (scan.listening !== undefined) {
                    const listening = scan.listening;

                    ports = [...new Set(tree.flatMap((each) => each.sockets.map((inode) => listening.get(inode)).filter((port): port is number => port !== undefined)))];
                } else {
                    const named = [...new Set(tree.flatMap((each) => portsNamed(each.argv, each.port, each.tail)))].filter((port) => port !== own);
                    const open = await Promise.all(named.map(answers));

                    ports = named.filter((_, index) => open[index]);
                }

                return {
                    key: `${place}.${top.pid}.${top.start}`,
                    session,
                    conversation,
                    place,
                    ...(machine === undefined ? {} : { machine }),
                    pid: top.pid,
                    pids: tree.map((each) => ({ pid: each.pid, start: each.start })),
                    command: host.redact(commandOf(top.argv), conversation),
                    since: Math.round(now - (scan.uptimeSeconds * 1000 - (top.start * 1000) / TICKS)),
                    ports: ports.sort((a, b) => a - b),
                    ...(output?.out === undefined ? {} : { file: output.out }),
                    ...(output?.tail === undefined ? {} : { tail: host.redact(tailText(output.tail), conversation) }),
                };
            }),
        );
    }

    /** Keep the machines that have something left running, to look at them again after a restart. */
    #keep(): void {
        const places: Record<string, string> = {};

        for (const [place, state] of this.#places) {
            if (place !== PHONE && state.found.length > 0) {
                places[place] = state.cwd;
            }
        }

        const text = JSON.stringify({ server: this.#server, places });

        if (existsSync(this.#file) && readFileSync(this.#file, "utf8") === text) {
            return;
        }

        writeFileSync(`${this.#file}.next`, text);
        renameSync(`${this.#file}.next`, this.#file);
    }
}
