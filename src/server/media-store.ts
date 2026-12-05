/**
 * Pictures kept as files beside the database, not as base64 inside its entries (PP-587). A tool result's image parts
 * become files before the result is committed (`stash`, from an `afterTool` hook; the owner's own pictures as they are
 * sent), and the entry keeps a text part that names the picture in their place (`pocketMedia`: its SHA-256, type, size
 * and pixels, and where it is). Each model request gets the pictures back (`hydrate`, from a `beforeRequest` hook), so
 * the model sees what it saw before; one that cannot be had comes as one line saying why.
 *
 * Where a picture is (the owner's decisions, 2026-12-05):
 * - a session on the phone: `<data>/media/<aa>/<sha256>.<ext>`, kept for good (and in backups);
 * - a session on a machine: on that machine, `~/.pi/mobile/media/<aa>/<sha256>.<ext>` there, or a file already there
 *   (`path`, used only while its SHA-256 is the picture's). Until it is there it waits in `<data>/media-outbox/<machine
 *   id>/` (the only copy: backed up), which `media-sync.ts` pushes; the phone keeps a small cache of the pictures it sent
 *   the model or showed lately, `<data>/media-cache/` (least recently used first out, not backed up). A machine that
 *   does not answer makes its pictures a line: "[Image on <machine>, which is not connected …]".
 *
 * The same picture is one file whatever its number of entries (content addressed): forks and subagents share it. The
 * part stays a text part, so what does not know it (an older build after a rollback, Pi's summarizer, the session
 * search) reads one line instead of failing on an empty image. Every function here but `load` and `hydrate` is
 * synchronous and needs no network, so the maintenance worker (`media-move.ts`) uses them too.
 */
import { createHash } from "node:crypto";
import {
    closeSync,
    existsSync,
    fsyncSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    utimesSync,
    writeSync,
} from "node:fs";
import { join } from "node:path";

export type MediaRef = {
    readonly v: 1;
    readonly sha256: string;
    readonly mimeType: string;
    readonly bytes: number;
    readonly width?: number;
    readonly height?: number;
} & (
    | { readonly store: "media" }
    | {
          readonly store: "machine";
          /** The machine's id (`machines.ts`). */
          readonly machine: string;
          /** Its name when the picture was kept: said when the machine is gone from pi-phone. */
          readonly machineName?: string;
          /** A file on the machine that may be the picture (what `read` read): used only while its SHA-256 matches. */
          readonly path?: string;
      }
);

export type MachineRef = Extract<MediaRef, { store: "machine" }>;
export type MediaPart = { type: "text"; text: string; pocketMedia: MediaRef };
type ImagePart = { type: "image"; data: string; mimeType: string };
type Part = { type: string; [key: string]: unknown };

/** Where a picture is kept: on the phone, or on a machine (with the file it may already be there). */
export type MediaPlace = { machine?: { id: string; name: string }; path?: string };

export const MEDIA_FOLDER = "media";
export const OUTBOX_FOLDER = "media-outbox";
export const CACHE_FOLDER = "media-cache";
/** The phone's cache of machines' pictures, at most (the owner's "small cache"). */
export const CACHE_BYTES = 256 * 1024 * 1024;
/** Base64 kept in memory, by SHA-256: a session's requests carry the same pictures again and again. */
const MEMORY_BYTES = 64 * 1024 * 1024;
/** A machine that did not answer is not asked again for this long: its pictures are lines meanwhile. */
const DOWN_MS = 60_000;

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

export const extensionOf = (mimeType: string) => EXTENSIONS[mimeType] ?? "bin";
export const mediaFileName = (sha256: string, mimeType: string) => `${sha256}.${extensionOf(mimeType)}`;
/** A picture's place under a media folder: `<aa>/<sha256>.<ext>`. */
export const mediaRelative = (sha256: string, mimeType: string) => `${sha256.slice(0, 2)}/${mediaFileName(sha256, mimeType)}`;

export const isMediaPart = (part: unknown): part is MediaPart =>
    typeof part === "object" && part !== null && (part as Part).type === "text" && typeof (part as Part).pocketMedia === "object" && (part as Part).pocketMedia !== null;

export const isImagePart = (part: unknown): part is ImagePart =>
    typeof part === "object" && part !== null && (part as Part).type === "image" && typeof (part as Part).data === "string";

/** Image parts and pictures kept as files: what the transcript shows as images, in order. */
export const isPicturePart = (part: unknown): boolean => isImagePart(part) || isMediaPart(part);

/** Pixels from a picture's header (PNG IHDR, JPEG SOFn, WebP VP8X); undefined when it cannot tell. */
export function pictureSize(bytes: Buffer, mimeType: string): { width: number; height: number } | undefined {
    try {
        if (mimeType === "image/png" && bytes.length >= 24) {
            return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
        }

        if (mimeType === "image/webp" && bytes.toString("ascii", 12, 16) === "VP8X") {
            return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
        }

        if (mimeType === "image/jpeg") {
            let at = 2;

            while (at + 9 < bytes.length) {
                if (bytes[at] !== 0xff) {
                    at++;
                    continue;
                }

                const marker = bytes[at + 1]!;

                if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                    return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
                }

                at += 2 + bytes.readUInt16BE(at + 2);
            }
        }
    } catch {}

    return undefined;
}

const sizeText = (bytes: number) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);
const pixelsOf = (ref: MediaRef) => (ref.width === undefined ? "" : ` ${ref.width}×${ref.height}`);
const short = (sha: string) => sha.slice(0, 12);

/** The line the entry keeps: what a reader that does not load pictures sees. */
export function lineFor(ref: MediaRef): string {
    const where = ref.store === "machine" ? `on ${ref.machineName ?? "a machine"}` : "beside the app's database";

    return `[Image ${ref.mimeType}${pixelsOf(ref)}, ${sizeText(ref.bytes)}, kept ${where} (${short(ref.sha256)})]`;
}

/** Why a picture could not be had, as the model and the transcript are told. */
export type Missing = { reason: "gone" } | { reason: "down"; machine: string };

export function missingLine(ref: MediaRef, missing: Missing): string {
    if (missing.reason === "down") {
        return `[Image on ${missing.machine}, which is not connected: ${ref.mimeType}${pixelsOf(ref)}, ${sizeText(ref.bytes)}]`;
    }

    return ref.store === "machine"
        ? `[Image ${short(ref.sha256)} is no longer on ${ref.machineName ?? "its machine"}]`
        : `[Image ${short(ref.sha256)} is no longer in the app's media folder]`;
}

const shaOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/**
 * Write a file whole or not at all, and on the disk before this returns: `<file>.<pid>.part`, flushed, renamed, and its
 * folder flushed. A crash leaves a `.part`, never a short picture under its name, and never an entry committed after
 * this that names a file the disk lost.
 */
export function writeDurably(file: string, bytes: Buffer | Uint8Array): void {
    const folder = join(file, "..");

    mkdirSync(folder, { recursive: true });
    const partial = `${file}.${process.pid}.part`;
    const fd = openSync(partial, "w", 0o600);

    try {
        for (let at = 0; at < bytes.length; ) {
            at += writeSync(fd, bytes, at, bytes.length - at);
        }

        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }

    renameSync(partial, file);
    flushFolder(folder);
}

export function flushFolder(folder: string): void {
    try {
        const fd = openSync(folder, "r");

        try {
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
    } catch {}
}

/** The files under a media folder (`<aa>/<name>`), with their sizes and when they were last used. */
function listMedia(dir: string): { file: string; bytes: number; used: number }[] {
    const out: { file: string; bytes: number; used: number }[] = [];
    let folders: string[];

    try {
        folders = readdirSync(dir);
    } catch {
        return out;
    }

    for (const folder of folders) {
        let names: string[];

        try {
            names = readdirSync(join(dir, folder));
        } catch {
            continue;
        }

        for (const name of names) {
            if (name.endsWith(".part") || name.endsWith(".path")) {
                continue;
            }

            try {
                const stat = statSync(join(dir, folder, name));

                if (stat.isFile()) {
                    out.push({ file: join(dir, folder, name), bytes: stat.size, used: stat.mtimeMs });
                }
            } catch {}
        }
    }

    return out;
}

/** What a machine's pictures go through: `media-sync.ts` over the machine's pi-env connection; tests stand in. */
export type MediaRemote = {
    /** The machine's name now; undefined when pi-phone no longer has it. */
    name(machine: string): string | undefined;
    /** The picture's bytes from the machine, "down" when it does not answer, undefined when it is not there. */
    fetch(ref: MachineRef): Promise<Buffer | "down" | undefined>;
    /** A picture waits in the outbox: push it when the machine answers. */
    kick(): void;
};

export type MediaUsage = {
    media: { files: number; bytes: number };
    cache: { files: number; bytes: number; limit: number };
    outbox: { machine: string; files: number; bytes: number }[];
};

export class MediaStore {
    readonly dir: string;
    readonly outboxDir: string;
    readonly cacheDir: string;
    remote: MediaRemote | undefined;
    readonly #cacheLimit: number;
    /** Base64 of pictures loaded lately, by SHA-256, newest last. */
    readonly #memory = new Map<string, string>();
    #memoryBytes = 0;
    /** The cache's files, oldest use first (`Map` order), with their sizes; read from the disk at the first use. */
    #cacheIndex: Map<string, number> | undefined;
    #cacheBytes = 0;
    /** Machines that did not answer, until when they are not asked again. */
    readonly #down = new Map<string, number>();
    readonly #now: () => number;

    constructor(dataDir: string, { cacheBytes = CACHE_BYTES, now = Date.now }: { cacheBytes?: number; now?: () => number } = {}) {
        this.dir = join(dataDir, MEDIA_FOLDER);
        this.outboxDir = join(dataDir, OUTBOX_FOLDER);
        this.cacheDir = join(dataDir, CACHE_FOLDER);
        this.#cacheLimit = cacheBytes;
        this.#now = now;
    }

    /** The picture's file in the phone's media folder. */
    pathOf(sha256: string, mimeType: string): string {
        return join(this.dir, mediaRelative(sha256, mimeType));
    }

    outboxPathOf(machine: string, sha256: string, mimeType: string): string {
        return join(this.outboxDir, machine, mediaRelative(sha256, mimeType));
    }

    cachePathOf(sha256: string, mimeType: string): string {
        return join(this.cacheDir, mediaRelative(sha256, mimeType));
    }

    /** Keep a picture where its session's place says, and answer its reference. */
    keep(bytes: Buffer, mimeType: string, place: MediaPlace = {}): MediaRef {
        const sha256 = shaOf(bytes);
        const size = pictureSize(bytes, mimeType);
        const base = { v: 1 as const, sha256, mimeType, bytes: bytes.length, ...(size === undefined ? {} : size) };

        if (place.machine === undefined) {
            const file = this.pathOf(sha256, mimeType);

            if (!existsSync(file)) {
                writeDurably(file, bytes);
            }

            return { ...base, store: "media" };
        }

        const file = this.outboxPathOf(place.machine.id, sha256, mimeType);

        if (!existsSync(file)) {
            writeDurably(file, bytes);

            // The file it may already be on the machine: the push checks it there first.
            if (place.path !== undefined) {
                writeDurably(`${file}.path`, Buffer.from(place.path));
            }
        }

        // What the model gets on the next turns, while the push may still wait.
        this.#remember(sha256, bytes.toString("base64"));
        this.remote?.kick();

        return { ...base, store: "machine", machine: place.machine.id, machineName: place.machine.name, ...(place.path === undefined ? {} : { path: place.path }) };
    }

    /**
     * Content with each image part kept as a file and named by a text part; undefined when it has none. A text part
     * that came with a reference of its own (a tool, an MCP server, a drop-in) loses it: only the app writes them.
     */
    stash(content: readonly unknown[], place: MediaPlace = {}): Part[] | undefined {
        if (!content.some((part) => isImagePart(part) || isMediaPart(part))) {
            return undefined;
        }

        return content.map((part) => {
            if (isMediaPart(part)) {
                const { pocketMedia: _dropped, ...rest } = part;

                return rest as Part;
            }

            if (!isImagePart(part)) {
                return part as Part;
            }

            const ref = this.keep(Buffer.from(part.data, "base64"), part.mimeType, place);

            return { type: "text", text: lineFor(ref), pocketMedia: ref } satisfies MediaPart;
        });
    }

    /** The picture's base64, or why it cannot be had. Reads the phone's folders first, then asks its machine. */
    async load(ref: MediaRef): Promise<{ data: string } | Missing> {
        const known = this.#memory.get(ref.sha256);

        if (known !== undefined) {
            this.#memory.delete(ref.sha256);
            this.#memory.set(ref.sha256, known);

            return { data: known };
        }

        const local = this.#readLocal(ref);

        if (local !== undefined) {
            const data = local.toString("base64");

            this.#remember(ref.sha256, data);

            return { data };
        }

        if (ref.store !== "machine" || this.remote === undefined) {
            return { reason: "gone" };
        }

        const name = this.remote.name(ref.machine);

        if (name === undefined) {
            return { reason: "gone" };
        }

        if ((this.#down.get(ref.machine) ?? 0) > this.#now()) {
            return { reason: "down", machine: name };
        }

        let fetched: Buffer | "down" | undefined;

        try {
            fetched = await this.remote.fetch(ref);
        } catch {
            fetched = "down";
        }

        if (fetched === "down") {
            this.#down.set(ref.machine, this.#now() + DOWN_MS);

            return { reason: "down", machine: name };
        }

        this.#down.delete(ref.machine);

        if (fetched === undefined || fetched.length !== ref.bytes || shaOf(fetched) !== ref.sha256) {
            return { reason: "gone" };
        }

        this.cachePut(ref.sha256, ref.mimeType, fetched);
        const data = fetched.toString("base64");

        this.#remember(ref.sha256, data);

        return { data };
    }

    /** Messages for a model request with their pictures back; undefined when none names one. */
    async hydrate<M extends { role: string; content?: unknown }>(messages: readonly M[]): Promise<M[] | undefined> {
        if (!messages.some((message) => Array.isArray(message.content) && message.content.some(isMediaPart))) {
            return undefined;
        }

        const out: M[] = [];

        // One message at a time: a machine that does not answer is asked once, then remembered as down.
        for (const message of messages) {
            if (!Array.isArray(message.content) || !message.content.some(isMediaPart)) {
                out.push(message);
                continue;
            }

            const content: unknown[] = [];

            for (const part of message.content as unknown[]) {
                if (!isMediaPart(part)) {
                    content.push(part);
                    continue;
                }

                const got = await this.load(part.pocketMedia);

                content.push("data" in got ? { type: "image", data: got.data, mimeType: part.pocketMedia.mimeType } : { type: "text", text: missingLine(part.pocketMedia, got) });
            }

            out.push({ ...message, content });
        }

        return out;
    }

    /** A machine answered again (its push went through): its pictures are asked for at once. */
    up(machine: string): void {
        this.#down.delete(machine);
    }

    /** A picture fetched or pushed goes into the cache; the least recently used go until it fits. */
    cachePut(sha256: string, mimeType: string, bytes: Buffer): void {
        const file = this.cachePathOf(sha256, mimeType);

        if (bytes.length > this.#cacheLimit) {
            return;
        }

        if (!existsSync(file)) {
            writeDurably(file, bytes);
        }

        this.#cacheAdd(file, bytes.length);
    }

    /** A pushed outbox file becomes a cached one: a rename, no copy. */
    cacheMove(from: string, sha256: string, mimeType: string): void {
        const file = this.cachePathOf(sha256, mimeType);
        const bytes = statSync(from).size;

        mkdirSync(join(file, ".."), { recursive: true });
        renameSync(from, file);
        rmSync(`${from}.path`, { force: true });
        // Last used now: what was just pushed is what the model saw lately.
        utimesSync(file, new Date(), new Date());
        this.#cacheAdd(file, bytes);
    }

    /** The outbox: each machine's pictures that wait to be pushed, with the file each may already be there. */
    pending(): { machine: string; files: { file: string; sha256: string; extension: string; bytes: number; path?: string }[] }[] {
        let machines: string[];

        try {
            machines = readdirSync(this.outboxDir);
        } catch {
            return [];
        }

        return machines
            .map((machine) => ({
                machine,
                files: listMedia(join(this.outboxDir, machine)).map(({ file, bytes }) => {
                    const name = file.slice(file.lastIndexOf("/") + 1);
                    const dot = name.indexOf(".");
                    let path: string | undefined;

                    try {
                        path = readFileSync(`${file}.path`, "utf8");
                    } catch {}

                    return { file, sha256: name.slice(0, dot), extension: name.slice(dot + 1), bytes, ...(path === undefined ? {} : { path }) };
                }),
            }))
            .filter((each) => each.files.length > 0);
    }

    /** A machine gone from pi-phone: its waiting pictures stay on the phone for good, in the media folder. */
    adopt(machine: string): number {
        const dir = join(this.outboxDir, machine);
        let moved = 0;

        for (const { file } of listMedia(dir)) {
            const target = join(this.dir, file.slice(dir.length + 1));

            mkdirSync(join(target, ".."), { recursive: true });

            if (existsSync(target)) {
                rmSync(file);
            } else {
                renameSync(file, target);
            }

            rmSync(`${file}.path`, { force: true });
            moved++;
        }

        rmSync(dir, { recursive: true, force: true });

        return moved;
    }

    /** What the three folders hold now. */
    usage(): MediaUsage {
        const sum = (files: { bytes: number }[]) => ({ files: files.length, bytes: files.reduce((total, each) => total + each.bytes, 0) });

        this.#loadCacheIndex();

        return {
            media: sum(listMedia(this.dir)),
            cache: { files: this.#cacheIndex!.size, bytes: this.#cacheBytes, limit: this.#cacheLimit },
            outbox: this.pending().map((each) => ({ machine: each.machine, ...sum(each.files) })),
        };
    }

    #readLocal(ref: MediaRef): Buffer | undefined {
        const files = [this.pathOf(ref.sha256, ref.mimeType)];

        if (ref.store === "machine") {
            files.push(this.outboxPathOf(ref.machine, ref.sha256, ref.mimeType), this.cachePathOf(ref.sha256, ref.mimeType));
        }

        for (const file of files) {
            let bytes: Buffer;

            try {
                bytes = readFileSync(file);
            } catch {
                continue;
            }

            if (bytes.length === ref.bytes && shaOf(bytes) === ref.sha256) {
                if (file.startsWith(this.cacheDir)) {
                    this.#cacheTouch(file);
                }

                return bytes;
            }
        }

        return undefined;
    }

    #loadCacheIndex(): void {
        if (this.#cacheIndex !== undefined) {
            return;
        }

        this.#cacheIndex = new Map();
        this.#cacheBytes = 0;

        for (const { file, bytes } of listMedia(this.cacheDir).sort((a, b) => a.used - b.used)) {
            this.#cacheIndex.set(file, bytes);
            this.#cacheBytes += bytes;
        }
    }

    #cacheAdd(file: string, bytes: number): void {
        this.#loadCacheIndex();
        const index = this.#cacheIndex!;

        if (index.has(file)) {
            this.#cacheBytes -= index.get(file)!;
            index.delete(file);
        }

        index.set(file, bytes);
        this.#cacheBytes += bytes;

        for (const [oldest, size] of index) {
            if (this.#cacheBytes <= this.#cacheLimit || oldest === file) {
                break;
            }

            rmSync(oldest, { force: true });
            index.delete(oldest);
            this.#cacheBytes -= size;
        }
    }

    #cacheTouch(file: string): void {
        this.#loadCacheIndex();
        const size = this.#cacheIndex!.get(file);

        try {
            utimesSync(file, new Date(), new Date());
        } catch {}

        if (size !== undefined) {
            this.#cacheIndex!.delete(file);
            this.#cacheIndex!.set(file, size);
        }
    }

    #remember(sha: string, data: string): void {
        if (data.length > MEMORY_BYTES || this.#memory.has(sha)) {
            return;
        }

        this.#memory.set(sha, data);
        this.#memoryBytes += data.length;

        while (this.#memoryBytes > MEMORY_BYTES) {
            const [oldest, value] = this.#memory.entries().next().value!;

            this.#memory.delete(oldest);
            this.#memoryBytes -= value.length;
        }
    }
}

/** Arguments of a tool call that name the file its picture may be: the file `read` read, where a screenshot went. */
const SAVED: Record<string, string> = {
    read: "path",
    browser_screenshot: "path",
    computer_screenshot: "path",
    image_markup: "out",
};

/** Folders whose files go away by themselves: never a picture's only place. */
export const MACHINE_TEMPORARY = /^(\/tmp|\/var\/tmp|\/dev\/shm)(\/|$)|\/\.cache\//;

/**
 * The file on the machine a tool call's picture may already be, absolute in the machine's spelling (`resolve`, from the
 * session's folder there); undefined when the call names none, or one in a temporary folder.
 */
export function candidateOnMachine(tool: string, args: Record<string, unknown>, resolve: (path: string) => string, temporary = MACHINE_TEMPORARY): string | undefined {
    const name = SAVED[tool];
    const value = name === undefined ? undefined : args[name];

    if (typeof value !== "string" || value.trim() === "") {
        return undefined;
    }

    const absolute = resolve(value);

    return temporary.test(absolute) ? undefined : absolute;
}
