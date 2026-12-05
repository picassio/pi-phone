// A key the owner pastes into a message (PP-591): the message goes to Pi at once with it hidden, and a card on the
// message offers to save it in Secrets. Save keeps it under the name typed on the card and tells Pi the name in a note;
// Dismiss forgets it. The value stays in memory only: never in the database or its WAL, never in what the model gets.
import { type App, cleanUpAll, context, fakeTab, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import type { PastedKeyOffer } from "../src/server/pasted-keys.ts";

/** `length` characters that look random, the same each run. */
function noise(seed: string, length: number): string {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let out = "";

    for (let round = 0; out.length < length; round++) {
        for (const byte of createHash("sha512").update(`${seed}:${round}`).digest()) {
            out += alphabet[byte % alphabet.length];
        }
    }

    return out.slice(0, length);
}

/** Joined at run time, so no shape is in this file. */
const github = (seed: string) => ["gh", "p_", noise(seed, 36)].join("");

const requests: string[] = [];
const route: FauxResponseStep = (request) => {
    requests.push(JSON.stringify(request));

    return fauxAssistantMessage([fauxText(`heard: ${lastText(request as never).text}`)]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
});

after(() => cleanUpAll(() => app?.close()));

/** Send as `user` and wait for Pi's answer. */
async function send(id: ConversationId, text: string, user = owner(app)): Promise<void> {
    const { submissionId } = await app.commands.submit(id, user, { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);
}

/** The user message entries of a session, as the transcript has them. */
const messages = async (id: ConversationId) => (await app.transcripts.history(id, Number.MAX_SAFE_INTEGER)).filter((entry) => entry.kind === "user");

/** Every file under the app's data folder but the secrets' own, that holds `text`: the database and its WAL among them. */
function storedWith(text: string): string[] {
    const files = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((each) => (each.isDirectory() ? files(join(dir, each.name)) : each.isFile() ? [join(dir, each.name)] : []));
    const all = files(join(root, "data"));

    assert.ok(all.some((file) => /\.(db|sqlite)(-wal)?$/.test(file) || file.endsWith("-wal")), `the database is under the data folder: ${all.join(", ")}`);

    return all.filter((file) => !file.endsWith("secrets.json") && readFileSync(file).includes(text));
}

test("a pasted key: Pi gets the message hidden at once, a card under it offers a free name, Save keeps the value and tells Pi the name", async () => {
    const key = github("save me");
    const id = await newSession(app);
    const tab = fakeTab(id, owner(app));
    const guest = app.config.addUser("Guest who watches", "guest").user;
    const theirs = fakeTab(id, guest);

    // A name taken already: the card offers the next one.
    app.secrets.set("GITHUB_TOKEN", { value: github("an older token") });
    await app.attach(tab.client);
    await app.attach(theirs.client);

    try {
        const from = requests.length;

        await send(id, `deploy with ${key} please`);

        // Pi had the message, hidden, without waiting for the card.
        assert.match((await modelTexts(app, id)).at(-1)!, /heard: (?:\[from: [^\]]+\] )?deploy with \[hidden github-token\] please/);
        assert.ok(requests.slice(from).every((request) => !request.includes(key)), "the model never gets the value");

        const [message] = await messages(id);
        const cards = () => (tab.field("pastedKeys") ?? []) as PastedKeyOffer[];

        await until(() => cards().length === 1 && cards()[0]!.entry !== undefined, "the card under the message");
        assert.deepEqual(
            cards().map(({ kind, name, entry }) => ({ kind, name, entry })),
            [{ kind: "github-token", name: "GITHUB_TOKEN_2", entry: message!.id }],
        );
        assert.deepEqual(theirs.field("pastedKeys") ?? [], [], "someone else here sees no card");
        assert.deepEqual(storedWith(key), [], "the value is in no stored file: not the database, not its WAL");

        // The guest cannot take it; a name that is no variable's, or one taken, is refused, and the card stays.
        await assert.rejects(app.commands.answerPastedKey(id, guest, { key: cards()[0]!.id, action: "save", name: "MINE" }), /Only the owner keeps secrets/);
        await assert.rejects(app.commands.answerPastedKey(id, owner(app), { key: cards()[0]!.id, action: "save", name: "not a name" }), /environment variable/);
        await assert.rejects(app.commands.answerPastedKey(id, owner(app), { key: cards()[0]!.id, action: "save", name: "GITHUB_TOKEN" }), /already/);
        assert.equal(cards().length, 1);

        // Save, through the route the card calls.
        const server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));

        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

        try {
            const port = (server.address() as { port: number }).port;
            const saved = await fetch(`http://127.0.0.1:${port}/api/c/${String(id)}/pasted-key`, {
                method: "POST",
                headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/json" },
                body: JSON.stringify({ key: cards()[0]!.id, action: "save", name: "DEPLOY_TOKEN" }),
            });

            assert.equal(saved.status, 200, await saved.clone().text());
            assert.deepEqual(await saved.json(), { name: "DEPLOY_TOKEN" });
        } finally {
            server.close();
        }

        assert.equal(app.secrets.value("DEPLOY_TOKEN"), key);
        assert.match(app.secrets.get("DEPLOY_TOKEN")!.description, /Pasted into a message in session #/);
        await until(() => cards().length === 0, "the card gone");

        // Pi is told the name with its next message, never the value.
        await send(id, "now deploy");
        const seen = (await modelTexts(app, id)).join("\n");

        assert.match(seen, /saved the \[hidden github-token\] from their message in Secrets as \$DEPLOY_TOKEN/);
        assert.ok(!seen.includes(key));
        assert.ok(requests.slice(from).every((request) => !request.includes(key)), "no request held the value");
        assert.deepEqual(storedWith(key), [], "nor the database after Save: the value is in Secrets alone");
        await assert.rejects(app.commands.answerPastedKey(id, owner(app), { key: "gone", action: "save", name: "AGAIN" }), /gone/);
    } finally {
        app.detach(tab.client);
        app.detach(theirs.client);
    }
});

test("Dismiss forgets a pasted key: nothing is saved, and the card cannot be answered again", async () => {
    const key = github("dismiss me");
    const id = await newSession(app);
    const before = app.secrets.list().length;

    await send(id, `oops ${key}`);
    const [card] = app.pastedKeys.forPerson(Number(id), owner(app).id);

    assert.equal(card?.kind, "github-token");
    assert.deepEqual(await app.commands.answerPastedKey(id, owner(app), { key: card!.id, action: "dismiss" }), {});
    assert.deepEqual(app.pastedKeys.forPerson(Number(id), owner(app).id), []);
    assert.equal(app.secrets.list().length, before);
    await assert.rejects(app.commands.answerPastedKey(id, owner(app), { key: card!.id, action: "save", name: "LATE_TOKEN" }), /gone/);
    assert.ok(!(await modelTexts(app, id)).join("\n").includes(key));
});

test("a guest's pasted key gets no card (secrets are the owner's); a message with no key, none either", async () => {
    const id = await newSession(app);
    const guest = app.config.addUser("Guest who pastes", "guest").user;

    await send(id, `mine ${github("guest key")}`, guest);
    await send(id, "no key here, only https://api.github.com/repos");
    assert.deepEqual(app.pastedKeys.forPerson(Number(id), guest.id), []);
    assert.deepEqual(app.pastedKeys.forPerson(Number(id), owner(app).id), []);
});
