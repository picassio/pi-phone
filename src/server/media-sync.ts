/**
 * Machines' pictures over their pi-env connection (PP-587, `media-store.ts`): a session on a machine keeps its pictures
 * there, in `~/.pi/mobile/media/<aa>/<sha256>.<ext>`, beside the tools pi-phone installs there.
 *
 * - The push: what waits in the phone's outbox (pictures of new tool results, and old ones the maintenance moved out of
 *   the database) goes to its machine when the machine answers: written as `.part`, renamed, its size checked. A file
 *   already on the machine with the same SHA-256 (what `read` read, checked with `sha256sum` there) is not sent again.
 *   Once there, the outbox file becomes a cached one (a rename), and the cache keeps to its size. A machine gone from
 *   pi-phone leaves its pictures on the phone for good (the media folder).
 * - The fetch: a picture not on the phone, from the machine's media folder or from the file it was (only when its
 *   SHA-256 is the picture's): `MediaStore.load` checks the hash again.
 *
 * Through the machine's own pi-env connection (`Places.connection`): no second ssh, the host key already checked, and the
 * same reconnection. It runs in the background: 30 s after the app opens, 2 s after a picture waits, and every 10
 * minutes while one does.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { machinePaths } from "./machine-paths.ts";
import type { Machine, Machines } from "./machines.ts";
import { type MachineRef, type MediaRemote, type MediaStore, type MediaUsage, mediaRelative } from "./media-store.ts";
import type { Places } from "./places.ts";

const context = BACKGROUND_CONTEXT;
/** The media folder on a machine, from its home. */
export const MACHINE_MEDIA = ".pi/mobile/media";
const REACH_MS = 8_000;
const READ_MS = 30_000;
const KICK_MS = 2_000;
const FIRST_MS = 30_000;
const AGAIN_MS = 10 * 60_000;

export type PushProgress = {
    running: boolean;
    /** The machine being pushed to now. */
    machine?: string;
    done: number;
    total: number;
    doneBytes: number;
    totalBytes: number;
    /** Each machine's last problem, by id, with when. */
    problems: Record<string, { at: number; error: string }>;
    /** When the last push ended. */
    endedAt?: number;
};

export type StorageUse = MediaUsage & {
    database: number;
    /** Copies beside the database: before a cleanup (PP-573), before an upgrade of Pi Durable (PP-562). */
    copies: { name: string; bytes: number }[];
    outbox: (MediaUsage["outbox"][number] & { name: string })[];
    push: PushProgress;
};

const withTimeout = <T>(promise: Promise<T>, ms: number, what: string) => {
    let timer: NodeJS.Timeout | undefined;

    return Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms);
        }),
    ]).finally(() => clearTimeout(timer));
};

const fail = (result: { ok: boolean; error?: { message: string } }, what: string) => {
    if (!result.ok) {
        throw new Error(`${what}: ${result.error?.message ?? "failed"}`);
    }
};

export class MachineMedia implements MediaRemote {
    readonly #store: MediaStore;
    readonly #machines: Machines;
    readonly #places: Places;
    readonly #dataDir: string;
    readonly #log: (line: string) => void;
    #progress: PushProgress = { running: false, done: 0, total: 0, doneBytes: 0, totalBytes: 0, problems: {} };
    #running: Promise<void> | undefined;
    #again = false;
    #timer: NodeJS.Timeout | undefined;
    #closed = false;

    constructor(options: { store: MediaStore; machines: Machines; places: Places; dataDir: string; log: (line: string) => void }) {
        this.#store = options.store;
        this.#machines = options.machines;
        this.#places = options.places;
        this.#dataDir = options.dataDir;
        this.#log = options.log;
    }

    /** Start pushing what waits, shortly after the app opens. */
    start(): void {
        this.#schedule(FIRST_MS);
    }

    close(): void {
        this.#closed = true;
        clearTimeout(this.#timer);
    }

    name(machine: string): string | undefined {
        try {
            return this.#machines.get(machine).name;
        } catch {
            return undefined;
        }
    }

    kick(): void {
        this.#schedule(KICK_MS);
    }

    #schedule(ms: number): void {
        if (this.#closed) {
            return;
        }

        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => void this.pushNow().catch((error: unknown) => this.#log(`Pushing pictures to machines failed: ${String(error)}`)), ms);
        this.#timer.unref?.();
    }

    /** Where a machine's media folder is, and its environment there; undefined when it is not set up. */
    #at(machine: Machine) {
        if (machine.remote === undefined) {
            return undefined;
        }

        const paths = machinePaths(machine.remote);
        const home = machine.remote.home;

        return { paths, home, env: this.#places.env(`machine:${machine.id}:${home}`), media: paths.join(home, MACHINE_MEDIA) };
    }

    async fetch(ref: MachineRef): Promise<Buffer | "down" | undefined> {
        let machine: Machine;

        try {
            machine = this.#machines.get(ref.machine);
        } catch {
            return undefined;
        }

        const at = this.#at(machine);

        if (at === undefined || !(await this.#places.reach(machine.id, REACH_MS)).ok) {
            return "down";
        }

        const read = async (path: string) => {
            const info = await withTimeout(at.env.fileInfo(path, context), READ_MS, path);

            if (!info.ok || info.value.kind !== "file" || info.value.size !== ref.bytes) {
                return undefined;
            }

            const bytes = await withTimeout(at.env.readBinaryFile(path, context), READ_MS, path);

            return bytes.ok ? Buffer.from(bytes.value) : undefined;
        };

        try {
            return (await read(at.paths.join(at.media, mediaRelative(ref.sha256, ref.mimeType)))) ?? (ref.path === undefined ? undefined : await read(ref.path));
        } catch {
            return "down";
        }
    }

    /** Push what waits in the outbox, one machine after another; a second call while one runs runs once more after it. */
    pushNow(): Promise<void> {
        if (this.#running !== undefined) {
            this.#again = true;

            return this.#running;
        }

        this.#running = this.#push().finally(() => {
            this.#running = undefined;

            if (this.#again) {
                this.#again = false;
                this.kick();
            } else if (this.#store.pending().length > 0) {
                this.#schedule(AGAIN_MS);
            }
        });

        return this.#running;
    }

    async #push(): Promise<void> {
        const pending = this.#store.pending();
        const total = pending.reduce((sum, each) => sum + each.files.length, 0);
        const totalBytes = pending.reduce((sum, each) => sum + each.files.reduce((bytes, file) => bytes + file.bytes, 0), 0);

        this.#progress = { ...this.#progress, running: true, done: 0, total, doneBytes: 0, totalBytes };

        try {
            for (const { machine: id, files } of pending) {
                let machine: Machine;

                try {
                    machine = this.#machines.get(id);
                } catch {
                    const kept = this.#store.adopt(id);

                    this.#log(`Kept ${kept} pictures of a machine gone from pi-phone (${id}) on the phone.`);
                    this.#progress.done += files.length;
                    continue;
                }

                this.#progress.machine = id;
                const at = this.#at(machine);
                const reached = at === undefined ? { ok: false as const, error: "it is not set up" } : await this.#places.reach(id, REACH_MS);

                if (at === undefined || !reached.ok) {
                    // Said short in Storage; what ssh said is the Machines sheet's.
                    this.#progress.problems[id] = { at: Date.now(), error: "not connected" };
                    continue;
                }

                this.#store.up(id);
                let pushed = 0;

                try {
                    for (const file of files) {
                        if (this.#closed) {
                            return;
                        }

                        if (!existsSync(file.file)) {
                            continue;
                        }

                        const relative = `${file.sha256.slice(0, 2)}/${file.sha256}.${file.extension}`;
                        const target = at.paths.join(at.media, relative);

                        if (!(file.path !== undefined && !at.paths.windows && (await this.#sameThere(at.env, file.path, file.sha256)))) {
                            const there = await withTimeout(at.env.fileInfo(target, context), READ_MS, target);

                            if (!(there.ok && there.value.size === file.bytes)) {
                                const bytes = readFileSync(file.file);
                                const partial = `${target}.part`;

                                fail(await withTimeout(at.env.createDir(at.paths.dirname(target), { recursive: true }, context), READ_MS, target), target);
                                fail(await withTimeout(at.env.writeFile(partial, bytes, context), READ_MS * 4, partial), partial);
                                fail(await withTimeout(at.env.renameFile(partial, target, context), READ_MS, target), target);
                                const written = await withTimeout(at.env.fileInfo(target, context), READ_MS, target);

                                if (!written.ok || written.value.size !== file.bytes) {
                                    throw new Error(`${target} is ${written.ok ? written.value.size : "missing"} bytes after the copy, not ${file.bytes}`);
                                }
                            }
                        }

                        this.#store.cacheMove(file.file, file.sha256, mimeOf(file.extension));
                        pushed++;
                        this.#progress.done++;
                        this.#progress.doneBytes += file.bytes;
                    }

                    delete this.#progress.problems[id];
                } catch (error) {
                    this.#progress.problems[id] = { at: Date.now(), error: error instanceof Error ? error.message : String(error) };
                    this.#log(`Pushing pictures to ${machine.name} stopped after ${pushed}: ${this.#progress.problems[id]!.error}`);
                }

                if (pushed > 0) {
                    this.#log(`Pushed ${pushed} pictures to ${machine.name}.`);
                }
            }
        } finally {
            this.#progress = { ...this.#progress, running: false, endedAt: Date.now() };
            delete this.#progress.machine;
        }
    }

    /** Whether the file on the machine is the picture: its SHA-256 there, so nothing is sent. */
    async #sameThere(env: ReturnType<Places["env"]>, path: string, sha256: string): Promise<boolean> {
        try {
            let out = "";
            const result = await withTimeout(
                env.exec(["sh", "-c", 'sha256sum -- "$1" 2>/dev/null || shasum -a 256 -- "$1" 2>/dev/null', "sh", path], { timeout: 30, onOutput: (chunk, _context, info) => info.stream === "stdout" && (out += chunk) }, context),
                READ_MS,
                path,
            );

            return result.ok && result.value.exitCode === 0 && out.trim().split(/\s+/)[0] === sha256;
        } catch {
            return false;
        }
    }

    /** The phone's room, for the Menu's line: the database, its copies, the pictures, and the push. */
    usage(): StorageUse {
        const media = this.#store.usage();
        const size = (name: string) => {
            try {
                return statSync(join(this.#dataDir, name)).size;
            } catch {
                return 0;
            }
        };
        let names: string[] = [];

        try {
            names = readdirSync(this.#dataDir);
        } catch {}

        return {
            ...media,
            database: size("pocket.sqlite") + size("pocket.sqlite-wal"),
            copies: names
                .filter((name) => name.startsWith("pocket.sqlite.") && !/(-wal|-shm|-journal|\.partial)$/.test(name))
                .map((name) => ({ name, bytes: size(name) }))
                .filter((copy) => copy.bytes > 0),
            outbox: media.outbox.map((each) => ({ ...each, name: this.name(each.machine) ?? each.machine })),
            push: structuredClone(this.#progress),
        };
    }
}

const MIMES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const mimeOf = (extension: string) => MIMES[extension] ?? "application/octet-stream";
