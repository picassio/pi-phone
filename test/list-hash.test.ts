// A tab that connects holding the session list as it is gets no list again (PP-491): each session it opens is a new
// stream, which sent the whole list. The web app's hash and the server's are the same.
import { type App, cleanUp, fakeTab, newSession, openApp, owner, say, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { listHash } from "../src/server/list-hash.ts";

const web = (await import(new URL("../web/list-hash.js", import.meta.url).href)) as { listHash: (text: string) => string };
let app: App;

before(async () => {
    app = await openApp(scriptedModel());
});

after(async () => {
    await app.close();
    cleanUp();
});

test("the web app and the server hash the same text the same", () => {
    for (const text of ["", "[]", '[{"id":1,"title":"Fix the build"}]', "Tiếng Việt 中文 🙂 ".repeat(500)]) {
        assert.equal(web.listHash(text), listHash(text));
    }

    assert.notEqual(listHash('[{"id":1}]'), listHash('[{"id":2}]'));
});

test("a tab holding the list as it is gets null for it; one holding another gets the list", async () => {
    const id = await newSession(app);

    await say(app, id, "hello");
    const first = fakeTab(undefined, owner(app));

    await app.attach(first.client);
    const list = first.last("sessions") as unknown as { id: number }[];

    assert.ok(Array.isArray(list) && list.some((session) => session.id === Number(id)));

    const same = fakeTab(id, owner(app));

    same.client.sessionsHeld = listHash(JSON.stringify(list));
    await app.attach(same.client);
    assert.equal(same.events.filter((each) => each.event === "sessions").length, 1);
    assert.equal(same.last("sessions"), null);

    const other = fakeTab(id, owner(app));

    other.client.sessionsHeld = listHash("[]");
    await app.attach(other.client);
    assert.deepEqual(other.last("sessions"), list);

    // A later change reaches the tab that held the list, whole.
    await say(app, await newSession(app), "another");
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.ok(Array.isArray(same.last("sessions")));

    for (const tab of [first, same, other]) {
        app.detach(tab.client);
    }
});
