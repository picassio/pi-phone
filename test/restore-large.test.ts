// A restore as large as the real data (PP-562, the owner's decision of 2026-12-04: the database alone was 9.66 GB): the
// archive goes to a file as it comes, never whole into memory, past the old 1 GB limit; and only while the phone has
// room, before the upload, while it comes, and before it is unpacked, each refusal saying what is needed and free.
import { cleanUp, home, openApp, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, test } from "node:test";
import { receiveArchive, RESTORE_HEADROOM, stageRestore } from "../src/server/backup.ts";
import { createHandler } from "../src/server/http.ts";

after(cleanUp);

/** Bytes of random data in the archive: more than the old limit of 1 GiB, and random, so gzip leaves it as large. */
const BIG = 1100 * 1024 * 1024;

/** A pi-phone backup of `big` random bytes as `.pi-pocket/uploads/big.bin`, beside a config.json. */
function bigArchive(dir: string): string {
    const tree = join(dir, "tree");
    const archive = join(dir, "big.tar.gz");

    mkdirSync(join(tree, ".pi-pocket", "uploads"), { recursive: true });
    writeFileSync(join(tree, ".pi-pocket", "config.json"), "{}\n");
    execFileSync("sh", ["-c", `head -c ${BIG} /dev/urandom > .pi-pocket/uploads/big.bin && tar -cf - .pi-pocket | gzip -1 > ${JSON.stringify(archive)}`], { cwd: tree });
    rmSync(tree, { recursive: true, force: true });

    return archive;
}

test("the app takes a restore larger than 1 GiB, as a stream: its memory stays small, and the archive is staged whole", async () => {
    const dir = join(root, "large");

    mkdirSync(dir, { recursive: true });
    const archive = bigArchive(dir);
    const size = statSync(archive).size;

    assert.ok(size > 1024 * 1024 * 1024, `the archive is ${size} bytes`);
    const app = await openApp(scriptedModel(), join(root, "large-data"), undefined, { supervised: true });
    const server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    // The process's memory while the archive comes: it must not hold the archive.
    const before = process.memoryUsage().rss;
    let most = before;
    const watch = setInterval(() => (most = Math.max(most, process.memoryUsage().rss)), 50);

    try {
        const response = await fetch(`http://127.0.0.1:${port}/api/restore`, {
            method: "POST",
            headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/gzip", "content-length": String(size) },
            body: Readable.toWeb(createReadStream(archive)) as ReadableStream,
            duplex: "half",
        } as RequestInit);

        assert.equal(response.status, 200, await response.text());
        assert.ok(most - before < 400 * 1024 * 1024, `memory grew by ${Math.round((most - before) / 1e6)} MB while ${Math.round(size / 1e6)} MB came`);
        assert.equal(statSync(join(home, ".pi-phone-restore", ".pi-pocket", "uploads", "big.bin")).size, BIG);
        // The uploaded archive is gone once staged.
        assert.deepEqual(readdirSync(tmpdir()).filter((name) => name.startsWith("pi-phone-restore-")), []);
    } finally {
        clearInterval(watch);
        server.closeAllConnections();
        server.close();
        await app.close();
        rmSync(join(home, ".pi-phone-restore"), { recursive: true, force: true });
        rmSync(dir, { recursive: true, force: true });
    }
});

test("without room, a restore is refused before the upload, while it comes, and before it is unpacked; nothing is left", async () => {
    const tmp = join(root, "room-tmp");

    mkdirSync(tmp, { recursive: true });
    const chunks = (count: number) => Readable.from((function* () {
        for (let n = 0; n < count; n += 1) {
            yield Buffer.alloc(1024 * 1024, n);
        }
    })());

    // Announced larger than the room: refused at once, with the sizes.
    await assert.rejects(
        receiveArchive(chunks(1), 10_000_000_000, tmp, { freeBytes: () => 5_000_000_000 }),
        (error: Error & { status?: number }) =>
            error.status === 507 && /This backup is 10,000 MB, and the phone has 5,000 MB free: taking it needs 10,537 MB\. Free some space/.test(error.message),
    );
    // Not announced, and the phone fills up while it comes: stopped, and the part received removed.
    let free = 10_000_000_000;
    const filling = receiveArchive(chunks(200), undefined, tmp, { freeBytes: () => (free -= 4_000_000_000) });

    await assert.rejects(filling, (error: Error & { status?: number }) => error.status === 507 && /The phone ran out of room after \d+ MB of the backup/.test(error.message));
    assert.deepEqual(readdirSync(tmp), []);

    // With room it is all there, as it came.
    const kept = await receiveArchive(chunks(3), 3 * 1024 * 1024, tmp, { freeBytes: () => 10_000_000_000 });

    assert.equal(statSync(kept).size, 3 * 1024 * 1024);

    // An archive that unpacks to more than the room: refused before anything is unpacked.
    const tree = join(root, "room-tree");
    const archive = join(root, "room.tar.gz");

    mkdirSync(join(tree, ".pi-pocket"), { recursive: true });
    writeFileSync(join(tree, ".pi-pocket", "config.json"), "{}\n");
    writeFileSync(join(tree, ".pi-pocket", "pocket.sqlite"), Buffer.alloc(8 * 1024 * 1024));
    execFileSync("tar", ["-czf", archive, "-C", tree, ".pi-pocket"]);
    const elsewhere = join(root, "room-home");

    mkdirSync(elsewhere, { recursive: true });

    await assert.rejects(
        stageRestore(elsewhere, archive, { freeBytes: () => RESTORE_HEADROOM }),
        (error: Error & { status?: number }) => error.status === 507 && /This backup unpacks to 9 MB, and the phone has 537 MB free: it needs 546 MB/.test(error.message),
    );
    assert.equal(existsSync(join(elsewhere, ".pi-phone-restore")), false);
    // With room, it is staged.
    await stageRestore(elsewhere, archive);
    assert.equal(statSync(join(elsewhere, ".pi-phone-restore", ".pi-pocket", "pocket.sqlite")).size, 8 * 1024 * 1024);
});
