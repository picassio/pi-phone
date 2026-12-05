// PP-587: a picture of a session on the phone is kept as a file in <data>/media, not as base64 in its entry; the model
// still gets it on the turns after, people see it through the session's image route (and only who may see the session),
// the owner's own pictures go the same way, and the session search indexes no line of a picture.
import { cleanUp, newSession, openApp, owner, root, say, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { imagesIn, type Message, type Part, png, reader } from "./media-fixtures.ts";
import { createHandler } from "../src/server/http.ts";
import { rowsOfEntry } from "../src/server/session-index.ts";
import { projectEntry } from "../src/server/projection.ts";

const context = BACKGROUND_CONTEXT;

after(cleanUp);

async function entriesOf(app: Awaited<ReturnType<typeof openApp>>, id: ConversationId, kind: string) {
    const conversation = (await app.harness.conversation(id, context))!;
    const page = await conversation.entries({}, 256, undefined, context);

    return page.items.filter((entry) => entry.kind === kind);
}

const partsOf = (entry: { model?: readonly unknown[] }) => (entry.model![0] as { content: Part[] }).content;

test("a tool's picture in a session on the phone is a file in the media folder: the entry names it, the model gets it next turn", async () => {
    const requests: Message[][] = [];
    const app = await openApp(scriptedModel(reader(requests)));
    const server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));

    try {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as { port: number }).port;
        const id = await newSession(app);
        const other = await newSession(app);

        await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-vision" } });
        const picture = png(64, 48);

        writeFileSync(join(work, "pic.png"), picture);
        await say(app, id, "read pic.png");

        // The request after the tool round carried the picture itself.
        assert.equal(imagesIn(requests.at(-1)!)[0]?.data, picture.toString("base64"));

        // The entry keeps no base64: a line, and a reference to the file in the media folder (kept for good).
        const [entry] = await entriesOf(app, id, "pi.tool-result");
        const content = partsOf(entry!);

        assert.equal(content.filter((part) => part.type === "image").length, 0, "no image part in the entry");
        const ref = content.find((part) => part.pocketMedia !== undefined)!.pocketMedia!;

        assert.equal(ref.store, "media");
        assert.deepEqual(readFileSync(app.media.pathOf(ref.sha256, ref.mimeType)), picture);
        assert.equal(projectEntry(entry!)?.kind === "toolResult" && (projectEntry(entry!) as { images?: number }).images, 1, "the transcript shows one image");

        const db = new DatabaseSync(join(root, "data", "pocket.sqlite"), { readOnly: true });
        const hits = db.prepare("SELECT count(*) AS n FROM entries WHERE instr(record, ?) > 0").get(picture.toString("base64").slice(0, 64)) as { n: number };

        db.close();
        assert.equal(hits.n, 0, "no entry holds the picture's base64");

        // The session search indexes words, not the line that names the picture.
        assert.ok(rowsOfEntry(entry!, undefined, 0).every((row) => !row.text.includes(ref.sha256.slice(0, 12))), "no index row names the picture");

        // The next turn's request has it again, from the file; the original may go, the media folder keeps it.
        rmSync(join(work, "pic.png"));
        await say(app, id, "and now?");
        assert.equal(imagesIn(requests.at(-1)!)[0]?.data, picture.toString("base64"));

        // Who may see the session sees it through its route; a guest of another session gets nothing through theirs.
        const guest = app.config.addUser("Gina", "guest", [String(id)]);
        const stranger = app.config.addUser("Sam", "guest", [String(other)]);
        const image = (token: string, session: ConversationId) =>
            fetch(`http://127.0.0.1:${port}/api/c/${session}/image/${entry!.id}/0`, { headers: { authorization: `Bearer ${token}`, "x-pocket": "1" } });
        const shown = await image(guest.token, id);

        assert.equal(shown.status, 200);
        assert.deepEqual(Buffer.from(await shown.arrayBuffer()), picture);
        assert.equal((await image(stranger.token, other)).status, 404, "not through another session");
        assert.equal((await image(stranger.token, id)).status, 404, "not a session they may not see");

        // Gone from the media folder too (after a restart: memory forgets): the model gets one line instead, and the
        // request still goes.
        server.closeAllConnections();
        server.close();
        await app.close();
        rmSync(app.media.pathOf(ref.sha256, ref.mimeType));
        const fresh = await openApp(scriptedModel(reader(requests)));

        try {
            await say(fresh, id, "and after it is gone?");
            const said = requests.at(-1)!.filter((message) => message.role === "toolResult").flatMap((message) => message.content as Part[]);

            assert.equal(imagesIn(requests.at(-1)!).length, 0);
            assert.ok(said.some((part) => /no longer in the app's media folder/.test(part.text ?? "")), JSON.stringify(said.map((part) => part.text)));
        } finally {
            await fresh.close();
        }
    } finally {
        server.closeAllConnections();
        server.close();
        await app.close().catch(() => {});
    }
});

test("the owner's own picture goes to the media folder as it is sent; the model and the route get it from there", async () => {
    const requests: Message[][] = [];
    const app = await openApp(scriptedModel(reader(requests)), join(root, "data2"));

    try {
        const id = await newSession(app);

        await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-vision" } });
        const picture = png(20, 10, 3);
        const path = join(app.workspace.uploadDirectory(id), "dot.png");

        writeFileSync(path, picture);
        await say(app, id, "look at this", [{ path, name: "dot.png", mime: "image/png", size: picture.length }]);
        const [user] = await entriesOf(app, id, "pi.user");
        const ref = partsOf(user!).find((part) => part.pocketMedia !== undefined)?.pocketMedia;

        assert.equal(partsOf(user!).filter((part) => part.type === "image").length, 0, "no image part in the message's entry");
        assert.equal(ref?.store, "media");
        assert.ok(existsSync(app.media.pathOf(ref.sha256, ref.mimeType)));
        assert.equal(imagesIn(requests.at(-1)!, "user").at(-1)?.data, readFileSync(app.media.pathOf(ref.sha256, ref.mimeType)).toString("base64"));
        assert.deepEqual((await app.transcripts.entryImage(id, user!.id as unknown as number, 0))?.data, readFileSync(app.media.pathOf(ref.sha256, ref.mimeType)));
        // Its words stay its words: the line that names the picture is not the message's text.
        assert.equal((projectEntry(user!) as { text: string }).text.includes("Image"), false);
    } finally {
        await app.close();
    }
});
