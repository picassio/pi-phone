// Presence from references (PP-732, Chord's design §19, `src/server/references.ts`): each tab's link holds references to
// what it shows (its session, a page, the subagents board); who is on something is the set of its holders, one row per
// person with their tabs and devices; a dropped link is a departure at once; and `follow` runs a person's work only while
// a tab of theirs holds a reference under a prefix (what the Grid's lease was). Counted: each open, close and drop
// changes presence once, and a tab told the same again changes nothing.
import { cleanUp, fakeTab, newSession, openApp, owner, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { deviceOf, type Holder, peopleOf, References } from "../src/server/references.ts";
import { resetWork, workCounts } from "../src/server/work.ts";

const tab = (id: string, user: string, device?: string, visible?: boolean): Holder => ({
    id,
    user: { id: user, name: user, role: user === "ann" ? "owner" : "guest" },
    ...(device === undefined ? {} : { device: { address: "10.0.0.1", agent: "browser", id: device } }),
    ...(visible === undefined ? {} : { visible }),
});

test("each open, close and drop changes presence once; the same again changes nothing", () => {
    const changes: string[] = [];
    const refs = new References((ref) => changes.push(ref));
    const phone = tab("t1", "ann", "phone");
    const laptop = tab("t2", "ann", "laptop");

    resetWork();
    assert.equal(refs.hold(phone, "session:7"), true);
    assert.deepEqual(changes, ["session:7"], "open: once");
    assert.equal(refs.hold(phone, "session:7"), false);
    assert.deepEqual(changes, ["session:7"], "held again: nothing");

    refs.hold(laptop, "session:7");
    assert.deepEqual(refs.people("session:7"), [{ id: "ann", name: "ann", role: "owner", tabs: 2, devices: 2 }]);
    refs.replace(laptop, "page:", ["page:grid:main"]);
    refs.replace(laptop, "page:", ["page:grid:main"]);
    assert.deepEqual(changes, ["session:7", "session:7", "page:grid:main"], "a page said twice: once");

    // Close: the tab stops showing the page; another page instead is a close and an open.
    refs.replace(laptop, "page:", ["page:projects:projects"]);
    assert.deepEqual(changes.slice(3), ["page:grid:main", "page:projects:projects"]);
    refs.replace(laptop, "page:", []);
    assert.deepEqual(changes.slice(5), ["page:projects:projects"], "close: once");
    assert.equal(refs.release(laptop, "page:projects:projects"), false, "a second close does nothing");

    // Drop: the link went; each reference it held changes once, and only those.
    refs.hold(laptop, "board:subagents");
    changes.length = 0;
    refs.drop(laptop);
    assert.deepEqual(changes.sort(), ["board:subagents", "session:7"], "drop: once for each it held");
    refs.drop(laptop);
    assert.equal(changes.length, 2, "dropped twice: nothing more");
    assert.deepEqual(refs.people("session:7"), [{ id: "ann", name: "ann", role: "owner", tabs: 1, devices: 1 }]);
    assert.deepEqual(refs.holds(laptop), []);
    assert.equal(workCounts()["presence.change"], 9, "every change counted, and nothing more");

    assert.throws(() => refs.hold(phone, "elsewhere:1"), /Not a reference/);
    assert.throws(() => refs.replace(phone, "page:", ["session:1"]), /not under page:/);
});

test("people: one row per person in the order they came, devices by the signed-in device, away when every tab is hidden", () => {
    const people = peopleOf([
        tab("t1", "ann", "phone", false),
        tab("t2", "bob"),
        tab("t3", "ann", "phone"),
        tab("t4", "ann", "laptop", false),
        tab("t5", "bob", undefined, false),
    ]);

    assert.deepEqual(people, [
        { id: "ann", name: "ann", role: "owner", tabs: 3, devices: 2 },
        { id: "bob", name: "bob", role: "guest", tabs: 2, devices: 2 },
    ], "two tabs of one phone are one device; tabs with no device known count as their own");
    assert.deepEqual(peopleOf([tab("t1", "cat", "phone", false)]), [{ id: "cat", name: "cat", role: "guest", tabs: 1, devices: 1, away: true }]);
    assert.equal(deviceOf({ id: "t", user: { id: "u", name: "u", role: "guest" }, device: { address: "1.2.3.4", agent: "x" } }), "at:1.2.3.4|x");
});

test("follow: a person's work runs from their first tab under the prefix to their last, which a drop ends too", () => {
    const refs = new References();
    const started: string[] = [];
    let stopped = 0;
    const early = tab("t0", "cat");

    refs.hold(early, "page:grid:main");

    const stop = refs.follow("page:grid:", (person) => (started.push(person), [() => stopped++, () => stopped++]));

    assert.deepEqual(started, ["cat"], "someone already on the page: at once");

    const one = tab("t1", "ann");
    const two = tab("t2", "ann");

    refs.hold(one, "page:grid:main");
    refs.hold(two, "page:grid:main");
    refs.hold(two, "page:grid:other");
    assert.deepEqual(started, ["cat", "ann"], "once a person, however many tabs and pages");
    refs.hold(one, "page:gridiron:main");
    refs.hold(one, "session:3");
    assert.equal(started.length, 2, "nothing outside the prefix");

    refs.replace(one, "page:", []);
    assert.equal(stopped, 0, "another tab still shows it");
    refs.release(two, "page:grid:other");
    assert.equal(refs.following("page:grid:", "ann"), true);
    refs.drop(two);
    assert.equal(stopped, 2, "the last tab's link dropped: its work stops at once, no lease to wait out");
    assert.equal(refs.following("page:grid:", "ann"), false);

    refs.hold(two, "page:grid:main");
    assert.deepEqual(started, ["cat", "ann", "ann"], "it comes back: started again");
    stop();
    assert.equal(stopped, 6, "stopping the follow stops everyone's work");
    refs.drop(two);
    assert.equal(stopped, 6, "and nothing after");
});

let app: App;

before(async () => {
    app = await openApp(scriptedModel());
});

after(async () => {
    await app?.close();
    cleanUp();
});

test("a session's people are its holders: two devices of the owner and a guest, each open and drop told once (PP-732)", async () => {
    const id = await newSession(app);
    const guest = app.config.addUser("Alex", "guest", [String(id)]);
    const phone = fakeTab(id, owner(app));
    const laptop = fakeTab(id, owner(app));
    const alex = fakeTab(id, guest.user);
    const presences = (each: ReturnType<typeof fakeTab>) => each.events.filter((event) => event.event === "presence");
    const devicesOf = (data: Record<string, unknown> | undefined, who: string) =>
        ((data?.people ?? []) as { id: string; devices: number }[]).find((person) => person.id === who)?.devices;

    Object.assign(phone.client, { device: { address: "10.0.0.2", agent: "phone", since: 0, id: "owner-phone" } });
    Object.assign(laptop.client, { device: { address: "10.0.0.3", agent: "laptop", since: 0, id: "owner-laptop" } });

    try {
        await app.attach(phone.client);
        await until(() => presences(phone).length === 1, "the phone told who is here");
        await app.attach(laptop.client);
        await until(() => presences(phone).length === 2, "the phone told the laptop came");
        assert.equal(devicesOf(phone.last("presence"), owner(app).id), 2, "the owner, on two devices, is one person");
        assert.equal(((phone.last("presence")?.people ?? []) as unknown[]).length, 1);

        await app.attach(alex.client);
        await until(() => presences(laptop).length === 2, "the laptop told the guest came");
        assert.equal(presences(phone).length, 3, "the guest's open: once");

        // The laptop's link drops (its lid closed): a departure, once, at once.
        app.detach(laptop.client);
        await until(() => presences(phone).length === 4, "the phone told the laptop went");
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(presences(phone).length, 4, "the drop: once");
        assert.equal(devicesOf(phone.last("presence"), owner(app).id), 1);
        assert.deepEqual(app.references.holds(laptop.client), []);

        // The guest can no longer see the session: closed for them, once.
        app.setAccess(owner(app), guest.user.id, { sessions: [] });
        await until(() => presences(phone).length === 5, "the phone told the guest left");
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(presences(phone).length, 5, "the close: once");
        assert.deepEqual(((phone.last("presence")?.people ?? []) as { id: string }[]).map((person) => person.id), [owner(app).id]);
    } finally {
        app.detach(phone.client);
        app.detach(laptop.client);
        app.detach(alex.client);
        app.config.removeUser(guest.user.id);
    }
});

test("pages a tab shows: held until it says another list or its link drops; late lists, bad ones and too many refused", async () => {
    const one = fakeTab(undefined, owner(app));

    await app.attach(one.client);

    try {
        app.setReferences(owner(app), one.client.connection, ["page:grid:main", "page:pages:kept"], 1);
        assert.deepEqual(app.references.holders("page:grid:main"), [one.client]);
        app.setReferences(owner(app), one.client.connection, ["page:grid:main"], 0);
        assert.equal(app.references.holds(one.client).length, 2, "a list that came after a newer one is dropped");
        app.setBoard(owner(app), one.client.connection, true, 1);
        assert.deepEqual(app.references.holds(one.client).sort(), ["board:subagents", "page:grid:main", "page:pages:kept"]);
        app.setReferences(owner(app), one.client.connection, [], 2);
        assert.deepEqual(app.references.holds(one.client), ["board:subagents"], "its own pages only: the board is the server's to know");
        assert.throws(() => app.setReferences(owner(app), one.client.connection, ["board:subagents"]), /page reference/);
        assert.throws(() => app.setReferences(owner(app), one.client.connection, Array.from({ length: 9 }, (_, n) => `page:x:${n}`)), /8 pages at most/);
        app.setReferences(owner(app), "someone-else", ["page:grid:main"]);
        assert.deepEqual(app.references.holders("page:grid:main"), [], "another connection's list holds nothing of this tab's");
        app.detach(one.client);
        assert.deepEqual(app.references.holds(one.client), [], "its link dropped: nothing held");
    } finally {
        app.detach(one.client);
    }
});
