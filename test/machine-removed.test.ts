// A session whose machine is gone (PP-581): removed from Settings > Machines, or a team machine no longer shared. The
// session list, a tab on the session, and the list's timer go on: the session shows "machine removed", and nothing
// throws "There is no such machine." out of a timer, which stopped the whole server.
import { type App, cleanUp, fakeTab, openApp, owner, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { formatPlace } from "../src/server/places.ts";
import { appSettings } from "../src/server/settings-registry.ts";

let app: App;
const uncaught: unknown[] = [];
const record = (error: unknown) => uncaught.push(error);

before(async () => {
    process.on("uncaughtException", record);
    app = await openApp(scriptedModel());
});

after(async () => {
    process.off("uncaughtException", record);
    await app.close();
    cleanUp();
});

/** A machine as if "Install and connect" had run (test/machine-changes.test.ts): nothing here reaches for ssh. */
async function connectedMachine(name: string): Promise<string> {
    const key = await app.sshKeys.generate(name);
    const machine = app.machines.add({ name, address: `me@${name}`, keyId: key.id });

    Object.assign(app.machines.get(machine.id), {
        hostKey: "SHA256:test (ED25519)",
        remote: { platform: "linux", arch: "x64", home: "/home/me" },
        connectedAt: Date.now(),
    });

    return machine.id;
}

/** A session in a folder on a machine; the folder is not looked at there (no ssh in this test). */
async function sessionOn(machineId: string): Promise<ConversationId> {
    const check = app.workspace.checkPlace;

    app.workspace.checkPlace = async (place: string) => place;

    try {
        return (await app.commands.createSession(owner(app), { cwd: formatPlace({ machineId, path: "/home/me/work" }) })).id;
    } finally {
        app.workspace.checkPlace = check;
    }
}

const row = (id: ConversationId) => app.sessions().find((each) => each.id === Number(id))!;
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a removed machine's session stays in the list, marked removed, and the list's timer does not throw", async () => {
    const machineId = await connectedMachine("gone-box");
    const id = await sessionOn(machineId);

    // A new address must be set up again (`ready` says so): the list does not throw that either.
    await app.machines.edit(machineId, { address: "me@elsewhere" });
    assert.doesNotThrow(() => app.sessions());
    assert.equal(row(id).machineGone, undefined, "still there, only not set up");

    await app.machines.remove(machineId);

    assert.doesNotThrow(() => app.sessions());
    assert.equal(row(id).machineGone, true);
    assert.equal(row(id).branch, undefined);
    assert.equal(app.workspace.head(id), undefined);

    // A tab on the session: its view reads the folder's head too.
    const tab = fakeTab(id, owner(app));

    await app.attach(tab.client);
    // The list goes to tabs from a timer, as when a machine's branch comes back.
    app.sessionsChanged();
    await settle(700);
    app.detach(tab.client);

    assert.deepEqual(uncaught, []);
    assert.ok(tab.events.some((each) => each.event === "sessions"));
});

test("a team machine no longer shared is gone the same way", async () => {
    const entry = {
        id: "shared-1",
        name: "team-box",
        host: "team.example",
        user: "me",
        createdAt: Date.now(),
        createdBy: "lead",
        hostKey: "SHA256:team (ED25519)",
        remote: { platform: "linux" as const, arch: "x64" as const, home: "/home/me" },
        connectedAt: Date.now(),
        publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOdCv1ZJ0b0Zy1y6X0q2v3hJ3Q2b4q8hJ6G2iVqZp1gE team",
        usable: true,
        roles: ["dev"],
        folder: "team/me",
    };

    app.machines.setTeam([entry], false);
    const id = await sessionOn("team-shared-1");

    app.machines.setTeam([], false);
    assert.doesNotThrow(() => app.sessions());
    assert.equal(row(id).machineGone, true);
    app.sessionsChanged();
    await settle(700);
    assert.deepEqual(uncaught, []);
});

test("a restart with sessions on removed machines starts and stays up (the crash PP-581 saw on every start)", async () => {
    const ids = app.sessions().filter((each) => each.machineGone === true).map((each) => each.id);

    assert.ok(ids.length >= 2);
    await app.close();
    app = await openApp(scriptedModel());
    app.sessionsChanged();
    await settle(1500);
    assert.deepEqual(uncaught, []);
    assert.deepEqual(app.sessions().filter((each) => each.machineGone === true).map((each) => each.id).sort(), ids.sort());
});

test("removing a machine with sessions there says so, on the card and in what it answers", async () => {
    const machineId = await connectedMachine("busy-box");

    await sessionOn(machineId);
    await sessionOn(machineId);
    assert.equal(app.sessionsOnMachine(machineId), 2);

    const action = appSettings(app).actions.find((each) => each.id === "machines.remove")!;

    assert.match(action.describe({ machine: "busy-box" }), /2 sessions work there/);
    assert.match(await action.run(owner(app), { machine: "busy-box" }), /Removed busy-box\. 2 sessions worked there: they stay, marked machine removed/);
});
