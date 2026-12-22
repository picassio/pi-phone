// Paths as Pi gives them (PP-684, Pi 1.11): read, write and edit keep a leading `@` (`@types/global.d.ts` was read as
// `types/global.d.ts`) and Unicode spaces (`会議　メモ.md`, U+3000, became `会議 メモ.md`), and an image read names its
// file, so after several the model can tell which picture came from which file.
import { cleanUp, lastText, newSession, openApp, say, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

/** A 1×1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const SPACED = "会議\u3000メモ.md";

let app: Awaited<ReturnType<typeof openApp>>;
/** What the last tool result said, as the model read it. */
let result = "";
/** The tool call the next user message asks for. */
const calls: Record<string, [string, Record<string, unknown>]> = {
    "read the types": ["read", { path: "@types/global.d.ts" }],
    "read the notes": ["read", { path: SPACED }],
    "write the scoped file": ["write", { path: "@scope/new.txt", content: "kept" }],
    "edit the notes": ["edit", { path: SPACED, edits: [{ oldText: "agenda", newText: "minutes" }] }],
    "look at the picture": ["read", { path: "shots/a.png" }],
};

before(async () => {
    mkdirSync(join(work, "@types"), { recursive: true });
    mkdirSync(join(work, "shots"), { recursive: true });
    writeFileSync(join(work, "@types", "global.d.ts"), "declare const scoped: true;\n");
    writeFileSync(join(work, SPACED), "agenda\n");
    writeFileSync(join(work, "shots", "a.png"), PNG);
    app = await openApp(
        scriptedModel((request) => {
            const { role, text } = lastText(request as never);

            if (role === "toolResult") {
                result = text;

                return fauxAssistantMessage([fauxText("done")]);
            }

            const call = calls[text];

            return call === undefined ? fauxAssistantMessage([fauxText("ok")]) : fauxAssistantMessage([fauxToolCall(call[0], call[1] as never)], { stopReason: "toolUse" });
        }),
    );
});

after(async () => {
    await app?.close();
    cleanUp();
});

test("read takes a path with a leading @ as it is", async () => {
    await say(app, await newSession(app), "read the types");
    assert.match(result, /declare const scoped: true;/);
});

test("read and edit take a path with a Unicode space as it is", async () => {
    const id = await newSession(app);

    await say(app, id, "read the notes");
    assert.match(result, /agenda/);
    await say(app, id, "edit the notes");
    assert.equal(readFileSync(join(work, SPACED), "utf8"), "minutes\n");
    assert.ok(!existsSync(join(work, "会議 メモ.md")), "no file with a plain space");
});

test("write keeps a leading @: no folder without it", async () => {
    await say(app, await newSession(app), "write the scoped file");
    assert.equal(readFileSync(join(work, "@scope", "new.txt"), "utf8"), "kept");
    assert.ok(!existsSync(join(work, "scope")), "no scope/ folder");
});

test("an image read names its file", async () => {
    await say(app, await newSession(app), "look at the picture");
    assert.match(result, /Read image file shots\/a\.png \[image\/png\]/);
});
