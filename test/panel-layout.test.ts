// Each session's panel (PP-493, from pi-pocket 0.28.0's test/panel-layout.test.ts): what a layout is, kept and read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keptLayout, type Layout, layoutOf, layoutPatch, legacyLayout, NO_LAYOUT, readLayout, remember } from "../web/panel-layout.js";

const closed = { filesOpen: false, browserOpen: false, computerOpen: false, extensionPanel: null, peopleOpen: false, filesTab: "files" };

test("a layout goes to the state and back, for each panel", () => {
    const layouts: Layout[] = [
        NO_LAYOUT,
        { panel: "files", filesTab: "changes" },
        { panel: "browser", filesTab: "files" },
        { panel: "computer", filesTab: "files" },
        { panel: "ext", ext: { module: "design", id: "tab" }, filesTab: "files" },
        { panel: "people", filesTab: "files" },
    ];

    for (const layout of layouts) {
        assert.deepEqual(layoutOf({ ...closed, ...layoutPatch(layout) }), layout);
    }

    // More than one asked for: the one the app draws, Files first.
    assert.equal(layoutOf({ ...closed, filesOpen: true, peopleOpen: true }).panel, "files");
});

test("what another version kept, or a broken one, reads as none", () => {
    assert.equal(readLayout({ panel: "pip" }), null);
    assert.equal(readLayout({ panel: "ext", ext: { module: "../x", id: "tab" } }), null);
    assert.equal(readLayout("files"), null);
    assert.deepEqual(readLayout({ panel: "files", filesTab: "other" }), { panel: "files", filesTab: "files" });
});

test("the newest goes last, the device keeps no \"none\", and the oldest go past the most", () => {
    const files: Layout = { panel: "files", filesTab: "files" };
    let pairs = remember([], 1, files);

    pairs = remember(pairs, 2, NO_LAYOUT);
    pairs = remember(pairs, 1, NO_LAYOUT);
    assert.deepEqual(pairs.map(([id]) => id), [2, 1]);
    assert.deepEqual(keptLayout(pairs, 1), NO_LAYOUT, "a tab keeps a panel it closed");
    assert.deepEqual(remember([[1, files]], 1, NO_LAYOUT, { keepNone: false }), [], "the device forgets it");
    assert.deepEqual(remember([[1, files], [2, files]], 3, files, { max: 2 }).map(([id]) => id), [2, 3]);
});

test("a tab's panel from before layouts were a session's", () => {
    const from = (kept: Record<string, string>) => legacyLayout((key: string) => kept[key] ?? null);

    assert.deepEqual(from({ "pocket.files": "1", "pocket.filesTab": "changes" }), { panel: "files", filesTab: "changes" });
    assert.deepEqual(from({ "pocket.extensionPanel": "design:tab" }), { panel: "ext", ext: { module: "design", id: "tab" }, filesTab: "files" });
    assert.equal(from({}), null);
});
