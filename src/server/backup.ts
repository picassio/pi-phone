/**
 * Backup and restore (DESIGN.md section 4): everything that makes this phone's pi-phone its own, as one `.tar.gz`, for
 * a new phone or a reinstall. It holds sign-ins and private keys, so it is the owner's and they are told so.
 *
 * In it, from the home folder: the data folder (`.pi-pocket`: sessions, settings, machines, themes, uploads), with the
 * databases (Pi Durable's `pocket.sqlite` and the app's `app.sqlite`) as consistent copies (SQLite's backup, taken while
 * they run); SSH keys and known hosts (`.ssh`); Pi's
 * folder (`.pi/agent`: model sign-ins, settings, imported sessions); GitHub's sign-in (`.config/gh`, `.gitconfig`).
 *
 * Restore checks the archive (only those paths, nothing outside them), unpacks it beside them (`.pi-phone-restore`),
 * and restarts the server; the next start (`applyRestore`, before the database opens) moves what is there now to
 * `.pi-phone-before-restore/<time>/` and the restored files in. Nothing is deleted.
 *
 * A restore takes an archive the size of the real data (PP-562, the owner's decision of 2026-12-04: the database alone
 * was 9.66 GB): the upload goes to a file as it comes, never whole into memory (`receiveArchive`), and only while the
 * phone keeps room for it; the archive is then read once more to list it, and unpacked only when there is room for what
 * it holds. Each refusal says how much is needed and how much is free.
 */
import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { backup, DatabaseSync } from "node:sqlite";
import { basename, dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { APP_DATABASE } from "./app-database.ts";
import { HttpError } from "./errors.ts";
import { COMPACT_FILE, MAINTENANCE_FILES } from "./db-maintenance.ts";
import { SEARCH_FOLDER } from "./session-index.ts";
import { CACHE_FOLDER } from "./media-store.ts";
import { EARLIER_COPIES, freeBytesOf, SAFETY_COPY } from "./storage-upgrade.ts";

const run = promisify(execFile);

/** What a backup holds, under the home folder. */
export const BACKED_UP = [".pi-pocket", ".ssh", ".pi/agent", ".config/gh", ".gitconfig"];
const DATABASE = "pocket.sqlite";
/** The databases copied whole, as they are while the server runs: Pi Durable's, and the app's own (PP-382). */
const DATABASES = [DATABASE, APP_DATABASE];
const STAGING = ".pi-phone-restore";
const BEFORE = ".pi-phone-before-restore";
/** Room a restore leaves free on the phone, beyond what it writes: the app and its database go on working meanwhile. */
export const RESTORE_HEADROOM = 512 * 1024 * 1024;
/** How often the upload looks at the room left, in bytes received. */
const ROOM_CHECK_BYTES = 64 * 1024 * 1024;

const megabytes = (bytes: number) => `${Math.ceil(bytes / 1_000_000).toLocaleString("en-US")} MB`;

/** The backup as a file in `tmp` (the caller sends and removes it), and its name. */
export async function makeBackup(home: string, dataDir: string, tmp: string): Promise<{ file: string; name: string }> {
    const work = mkdtempSync(join(tmp, "pi-phone-backup-"));

    try {
        // The databases as they are now, whole: a copy of a file could be cut between two writes.
        mkdirSync(join(work, ".pi-pocket"));
        const copied = DATABASES.filter((file) => existsSync(join(dataDir, file)));

        for (const file of copied) {
            const database = new DatabaseSync(join(dataDir, file), { readOnly: true });

            try {
                await backup(database, join(work, ".pi-pocket", file));
            } finally {
                database.close();
            }
        }

        const name = `pi-phone-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.tar.gz`;
        const archive = join(work, "backup.tar");
        const data = basename(dataDir);
        const present = BACKED_UP.filter((path) => path !== ".pi-pocket" && existsSync(join(home, path)));

        // The data folder as `.pi-pocket`, wherever it is; the live database stays out, the copy above is it.
        await run("tar", [
            "-cf",
            archive,
            ...DATABASES.flatMap((file) => [`--exclude=${data}/${file}`, `--exclude=${data}/${file}-wal`, `--exclude=${data}/${file}-shm`]),
            `--exclude=${data}/harness.lock`,
            `--exclude=${data}/harness.lock.identity`,
            // The session search's index (PP-588): made again from the database after a restore, and live while it builds.
            `--exclude=${data}/${SEARCH_FOLDER}`,
            // Machines' pictures the phone keeps a while (PP-587): they are on their machines. The media folder and the
            // outbox (pictures still to push, their only copy) go in.
            `--exclude=${data}/${CACHE_FOLDER}`,
            // The copies from before Pi Durable's upgrades (`storage-upgrade.ts`): the database above is newer and whole.
            ...[SAFETY_COPY, ...EARLIER_COPIES].flatMap((copy) => [`--exclude=${data}/${copy}`, `--exclude=${data}/${copy}.partial`]),
            // So are a cleanup's copy, the database a restore of it set aside, and a cleanup's partial files (PP-573).
            ...MAINTENANCE_FILES.map((file) => `--exclude=${data}/${file}`),
            `--exclude=${data}/${COMPACT_FILE}`,
            `--transform=s,^${data.replace(/\./g, "\\.")}\\(/\\|$\\),.pi-pocket\\1,`,
            "-C",
            dirname(dataDir),
            data,
            ...(present.length === 0 ? [] : ["-C", home, ...present]),
        ]);
        if (copied.length > 0) {
            await run("tar", ["-rf", archive, "-C", work, ...copied.map((file) => `.pi-pocket/${file}`)]);
        }
        await run("gzip", ["-6", archive]);
        const file = join(tmp, name);

        renameSync(`${archive}.gz`, file);

        return { file, name };
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

/** Whether an archive member is one a backup has: under a backed-up path, relative, no `..`. */
function allowed(member: string): boolean {
    const path = member.replace(/^\.\//, "").replace(/\/$/, "");

    if (path === "" || path.startsWith("/") || path.split("/").includes("..")) {
        return false;
    }

    return BACKED_UP.some((root) => path === root || path.startsWith(`${root}/`) || root.startsWith(`${path}/`));
}

type Room = { freeBytes?: (dir: string) => number };

/**
 * An uploaded archive into a file in `tmp`, as it comes (the caller removes the file). Refused before the first byte
 * when its announced size (`length`) does not fit with room to spare, and stopped when the room runs out while it comes
 * (a size not announced, or the phone filling up meanwhile).
 */
export async function receiveArchive(
    body: NodeJS.ReadableStream | AsyncIterable<Buffer>,
    length: number | undefined,
    tmp: string,
    { freeBytes = freeBytesOf }: Room = {},
): Promise<string> {
    if (length !== undefined) {
        const free = freeBytes(tmp);

        if (free < length + RESTORE_HEADROOM) {
            throw new HttpError(
                507,
                `This backup is ${megabytes(length)}, and the phone has ${megabytes(free)} free: taking it needs ${megabytes(length + RESTORE_HEADROOM)}. Free some space, then restore again.`,
            );
        }
    }

    const file = join(tmp, `pi-phone-restore-${Date.now()}.tar.gz`);
    let received = 0;
    let looked = 0;
    const room = new Transform({
        transform(chunk: Buffer, _encoding, done) {
            received += chunk.length;

            if (received - looked >= ROOM_CHECK_BYTES) {
                looked = received;
                const free = freeBytes(tmp);

                if (free < RESTORE_HEADROOM) {
                    done(
                        new HttpError(
                            507,
                            `The phone ran out of room after ${megabytes(received)} of the backup (${megabytes(free)} free). Free some space, then restore again.`,
                        ),
                    );

                    return;
                }
            }

            done(null, chunk);
        },
    });

    try {
        await pipeline(body, room, createWriteStream(file, { mode: 0o600 }));
    } catch (error) {
        rmSync(file, { force: true });
        throw error;
    }

    return file;
}

/** One line of `tar -tv`: its member, and the bytes it unpacks to. GNU tar: mode, owner/group, size, date, time, name. */
function listedMember(line: string): { member: string; bytes: number } | undefined {
    const found = /^(\S)\S*\s+\S+\s+(\d+)(?:,\s*\d+)?\s+\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)? (.*)$/.exec(line);

    if (found === null) {
        return undefined;
    }

    const [, type, size, rest] = found;
    // A link's line names its target after the member: `name -> target` (symbolic), `name link to target` (hard).
    const member = type === "l" ? rest!.replace(/ -> .*$/, "") : type === "h" ? rest!.replace(/ link to .*$/, "") : rest!;

    return { member, bytes: Number(size) };
}

/** The archive's members and the bytes they unpack to, read once, line by line (no limit on how many there are). */
async function listArchive(file: string): Promise<{ members: string[]; bytes: number }> {
    const tar = spawn("tar", ["-tvzf", file], { stdio: ["ignore", "pipe", "ignore"] });
    const ended = new Promise<number | null>((resolve, reject) => {
        tar.once("error", reject);
        tar.once("close", resolve);
    });
    const members: string[] = [];
    let bytes = 0;
    let unread = false;

    for await (const line of createInterface({ input: tar.stdout })) {
        const listed = listedMember(line);

        if (listed === undefined) {
            unread = true;
            continue;
        }

        members.push(listed.member);
        // A member takes at least a block on the file system.
        bytes += Math.max(listed.bytes, 4096);
    }

    if ((await ended) !== 0 || unread || members.length === 0) {
        throw new HttpError(400, "This is not a pi-phone backup: it is not a .tar.gz archive.");
    }

    return { members, bytes };
}

/**
 * Check an archive and unpack it beside the files it replaces; the next start swaps them in (`applyRestore`). Only
 * with room for what it holds: the archive itself stays until the caller removes it.
 */
export async function stageRestore(home: string, file: string, { freeBytes = freeBytesOf }: Room = {}): Promise<void> {
    const { members, bytes } = await listArchive(file);
    const outside = members.find((member) => !allowed(member));

    if (outside !== undefined) {
        throw new HttpError(400, `This is not a pi-phone backup: it has ${outside}.`);
    }

    if (!members.some((member) => member.replace(/^\.\//, "") === ".pi-pocket/config.json")) {
        throw new HttpError(400, "This is not a pi-phone backup: it has no .pi-pocket/config.json.");
    }

    const free = freeBytes(home);

    if (free < bytes + RESTORE_HEADROOM) {
        throw new HttpError(
            507,
            `This backup unpacks to ${megabytes(bytes)}, and the phone has ${megabytes(free)} free: it needs ${megabytes(bytes + RESTORE_HEADROOM)}. Free some space, then restore again.`,
        );
    }

    const staging = join(home, STAGING);

    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { mode: 0o700 });

    try {
        await run("tar", ["-xzf", file, "-C", staging, "--no-same-owner"]);
    } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        throw error;
    }
}

/**
 * Before the server opens anything: a staged restore goes in. What is there now moves to
 * `.pi-phone-before-restore/<time>/`, each backed-up path the restore has. Answers what it moved in, for the log.
 */
export function applyRestore(home: string, dataDir: string): string[] {
    const staging = join(home, STAGING);

    if (!existsSync(staging)) {
        return [];
    }

    const aside = join(home, BEFORE, new Date().toISOString().replace(/[:.]/g, "-"));
    const moved: string[] = [];

    for (const path of BACKED_UP) {
        const restored = join(staging, path);

        if (!existsSync(restored)) {
            continue;
        }

        const current = path === ".pi-pocket" ? dataDir : join(home, path);

        if (existsSync(current)) {
            mkdirSync(dirname(join(aside, path)), { recursive: true });
            renameSync(current, join(aside, path));
        }

        mkdirSync(dirname(current), { recursive: true });
        renameSync(restored, current);
        moved.push(path);
    }

    rmSync(staging, { recursive: true, force: true });

    return moved;
}
