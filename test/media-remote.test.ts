// PP-587: a picture of a session on a machine is kept on that machine (the owner's decision of 2026-12-05). It waits in
// the phone's outbox until the push takes it there, over the machine's pi-env connection (a test sshd, as
// remote-session.test.ts's); a file already there with its SHA-256 is not sent again. The phone keeps a cache; without
// it the model's request reads the picture back from the machine; with the machine off, the model and the transcript
// get a line that says it is not connected.
import { type App, cleanUp, context, openApp, owner, root, say, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { projectEntry } from "../src/server/projection.ts";
import { imagesIn, type Message, type Part, png, reader, textsIn } from "./media-fixtures.ts";

const sshdPath = ["/usr/sbin/sshd", join(process.env.PREFIX ?? "/usr", "bin", "sshd")].find((path) => existsSync(path));
const skip = sshdPath === undefined ? "no sshd on this machine" : false;
const requests: Message[][] = [];
const model = scriptedModel(reader(requests));
const dataDir = join(root, "data");
const remoteHome = join(root, "remote-home");
const project = join(remoteHome, "project");
let app: App;
let sshd: ChildProcess | undefined;
let sshdArgs: string[] = [];
let machineId: string;
/** The test machine's folders are under the system's temp folder: none counts as one whose files go away. */
const open = () => openApp(model, dataDir, undefined, { machineTempFolders: /^\0/ });

before(async () => {
    app = await open();

    if (skip) {
        return;
    }

    const port = await new Promise<number>((resolve) => {
        const server = createServer();

        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as { port: number };

            server.close(() => resolve(port));
        });
    });
    const etc = join(root, "sshd");

    mkdirSync(etc, { recursive: true });
    mkdirSync(join(remoteHome, ".ssh"), { recursive: true, mode: 0o700 });
    mkdirSync(project, { recursive: true });
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(etc, "host_key")]);
    chmodSync(join(etc, "host_key"), 0o600);
    const key = await app.sshKeys.generate("test");

    writeFileSync(join(remoteHome, ".ssh", "authorized_keys"), `${key.publicKey}\n`, { mode: 0o600 });
    writeFileSync(
        join(etc, "sshd_config"),
        [
            `Port ${port}`,
            "ListenAddress 127.0.0.1",
            `HostKey ${join(etc, "host_key")}`,
            `AuthorizedKeysFile ${join(remoteHome, ".ssh", "authorized_keys")}`,
            "PasswordAuthentication no",
            "KbdInteractiveAuthentication no",
            "StrictModes no",
            "UsePAM no",
            `PidFile ${join(etc, "sshd.pid")}`,
            `SetEnv HOME=${remoteHome}`,
            "LogLevel ERROR",
        ].join("\n") + "\n",
    );
    sshdArgs = ["-D", "-e", "-f", join(etc, "sshd_config")];
    sshd = spawn(sshdPath!, sshdArgs, { stdio: ["ignore", "ignore", "pipe"] });

    for (let tries = 0; tries < 50 && !existsSync(join(etc, "sshd.pid")); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const machine = app.machines.add({ name: "box", address: `${userInfo().username}@127.0.0.1:${port}`, keyId: key.id });
    const scanned = await app.machines.scan(machine.id);

    await app.machines.accept(machine.id, scanned.lines, scanned.fingerprints[0]);
    await app.machines.connect(machine.id);
    machineId = machine.id;
});

after(async () => {
    sshd?.kill();
    await app?.close();
    cleanUp();
});

async function toolResults(id: ConversationId) {
    const page = await (await app.harness.conversation(id, context))!.entries({}, 256, undefined, context);

    return page.items.filter((entry) => entry.kind === "pi.tool-result").sort((a, b) => Number(a.id) - Number(b.id));
}

const refOf = (entry: { model?: readonly unknown[] }) => (entry.model![0] as { content: Part[] }).content.find((part) => part.pocketMedia !== undefined)!.pocketMedia!;

test("a session on a machine keeps its pictures there: outbox, push, cache, read back from the machine, a line while it is off", { skip }, async () => {
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${project}` });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-vision" }, thinkingLevel: "off" });
    // One the read tool sends as it is (the file there is the picture), one it makes smaller (a picture of its own).
    const small = png(64, 48);

    writeFileSync(join(project, "pic.png"), small);
    writeFileSync(join(project, "tall.png"), png(40, 2600, 7));
    await say(app, id, "read pic.png");
    await say(app, id, "read tall.png");
    assert.equal(imagesIn(requests.at(-1)!).length, 2, "the model saw both");
    assert.equal(imagesIn(requests.at(-1)!)[0]!.data, small.toString("base64"));

    const [first, second] = (await toolResults(id)).map(refOf);

    assert.equal(first!.store, "machine");
    assert.equal(first!.machine, machineId);
    assert.equal(first!.path, join(project, "pic.png"), "the file it read there");
    assert.notEqual(second!.sha256, first!.sha256);

    // Waiting in the phone's outbox, nowhere in the phone's media folder.
    for (const ref of [first!, second!]) {
        assert.ok(existsSync(app.media.outboxPathOf(machineId, ref.sha256, ref.mimeType)), "in the outbox");
        assert.equal(existsSync(app.media.pathOf(ref.sha256, ref.mimeType)), false, "not kept on the phone for good");
    }

    // The push: the smaller picture goes to the machine's media folder; the other is the file it read there already.
    await app.mediaSync.pushNow();
    const machineMedia = join(remoteHome, ".pi", "mobile", "media");
    const kept = readFileSync(app.media.cachePathOf(second!.sha256, second!.mimeType));

    const onMachine = (ref: { sha256: string; mimeType: string }) => join(machineMedia, ref.sha256.slice(0, 2), `${ref.sha256}.${ref.mimeType === "image/jpeg" ? "jpg" : "png"}`);

    assert.deepEqual(readFileSync(onMachine(second!)), kept, "pushed there");
    assert.equal(existsSync(onMachine(first!)), false, "not sent again: the file there is it");
    assert.deepEqual(app.media.pending(), [], "nothing waits");
    assert.equal(app.storageUse(owner(app)).cache.files, 2, "both in the phone's cache");

    // Without the cache (and a restart: memory forgets), the request reads them from the machine.
    await app.close();
    rmSync(app.media.cacheDir, { recursive: true, force: true });
    app = await open();
    await say(app, id, "and now?");
    assert.deepEqual(
        imagesIn(requests.at(-1)!).map((part) => part.data),
        [small.toString("base64"), kept.toString("base64")],
        "both, from the machine",
    );
    assert.ok(existsSync(app.media.cachePathOf(second!.sha256, second!.mimeType)), "cached again");

    // The machine off, the cache gone: the model and the transcript are told where the pictures are.
    sshd?.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await app.close();
    rmSync(app.media.cacheDir, { recursive: true, force: true });
    app = await open();
    await say(app, id, "and with the machine off?");
    assert.equal(imagesIn(requests.at(-1)!).length, 0);
    const lines = textsIn(requests.at(-1)!).filter((text) => text.startsWith("[Image on box, which is not connected"));

    assert.equal(lines.length, 2, textsIn(requests.at(-1)!).join("\n").slice(0, 500));
    const [entry] = await toolResults(id);

    assert.equal(await app.transcripts.entryImage(id, entry!.id as unknown as number, 0), undefined, "the route has nothing to show");
    assert.deepEqual((projectEntry(entry!) as { imageMachines?: string[] }).imageMachines, ["box"], "the transcript says where it is");

    // Back on: the same request reads them from the machine again (a machine remembered as off is asked again after a
    // minute, or at once when a push reaches it).
    sshd = spawn(sshdPath!, sshdArgs, { stdio: ["ignore", "ignore", "pipe"] });
    await new Promise((resolve) => setTimeout(resolve, 500));
    app.media.up(machineId);
    await say(app, id, "and with the machine back?");
    assert.equal(imagesIn(requests.at(-1)!).length, 2);
});
