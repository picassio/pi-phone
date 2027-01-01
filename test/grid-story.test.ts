// What a sector's card in the list says (PP-724, `grid/story.js`, after Kurowire's `rail/story.ts` and `useTold`): who
// needs the person first, who works on what (a ring), whom they wait on, a task Blocked, "Ready to review" (gone once
// somebody there works again), a new answer, "Last:", and how far from its tasks' checklists (only what was counted);
// merged once nothing goes on; and the signs of its branch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gitFacts, mergeReady, storyOf } from "../src/extensions-bundled/grid/story.js";

type Doer = { id: string; name: string; mood: string; task?: { ref: string; title: string; state: string; blocked?: string; done: number; of: number }; doing?: string; waitsOn?: string; last?: string; at?: number };
const said = (doers: Doer[], options = {}) => {
    const story = storyOf(doers, options);

    return { mark: story.mark, lines: story.lines.map((line: { lead: string; text: string; kind: string; sign: string }) => `${line.kind}${line.sign === "" ? "" : `/${line.sign}`}: ${`${line.lead} ${line.text}`.trim()}`), steps: story.steps };
};
const task = (ref: string, state: string, done = 0, of = 0, blocked?: string) => ({ ref, title: `${ref} title`, state, done, of, ...(blocked === undefined ? {} : { blocked }) });

test("who works, on what: one with its task, a ring before it; several by how many", () => {
    assert.deepEqual(said([{ id: "s1", name: "Ada", mood: "works", task: task("PP-1", "in_progress") }]).lines, ["goes/working: Ada \u00b7 PP-1 PP-1 title"]);
    assert.deepEqual(said([{ id: "s1", name: "Ada", mood: "works", doing: "Running the tests" }]).lines, ["goes/working: Ada \u00b7 Running the tests"]);
    assert.deepEqual(said([{ id: "s1", name: "Ada", mood: "works" }]).mark, "working");

    const two = said([
        { id: "s1", name: "Ada", mood: "works", task: task("PP-1", "in_progress") },
        { id: "s2", name: "Bo", mood: "works" },
    ]);

    assert.deepEqual(two.lines, ["goes/working: 2 at work \u00b7 PP-1, Bo"]);
});

test("whom it waits on, while nobody works", () => {
    const one = said([{ id: "s1", name: "Ada", mood: "waits", waitsOn: "Waiting on Cy" }]);

    assert.equal(one.mark, "waiting");
    assert.deepEqual(one.lines, ["rests: Ada: Waiting on Cy"]);
    assert.deepEqual(
        said([
            { id: "s1", name: "Ada", mood: "waits", waitsOn: "Waiting on Cy" },
            { id: "s2", name: "Bo", mood: "waits" },
        ]).lines,
        ["rests: 2 waiting for others"],
    );
    // Somebody at work: that is what goes on.
    assert.deepEqual(
        said([
            { id: "s1", name: "Ada", mood: "waits", waitsOn: "Waiting on Cy" },
            { id: "s2", name: "Cy", mood: "works" },
        ]).lines,
        ["goes/working: Cy at work"],
    );
});

test("what needs you comes first: who asks, who failed, a task Blocked with why", () => {
    const needs = said([
        { id: "s1", name: "Ada", mood: "works" },
        { id: "s2", name: "Bo", mood: "calls" },
    ]);

    assert.equal(needs.mark, "needs");
    assert.deepEqual(needs.lines, ["asks: Bo needs you", "goes/working: Ada at work"]);
    assert.equal(said([{ id: "s1", name: "Bo", mood: "hurt" }]).mark, "failed");
    assert.deepEqual(said([{ id: "s1", name: "Bo", mood: "hurt" }]).lines, ["asks: Bo failed"]);
    assert.deepEqual(
        said([
            { id: "s1", name: "Bo", mood: "calls" },
            { id: "s2", name: "Cy", mood: "hurt" },
        ]).lines,
        ["asks: 2 need you"],
    );

    const blocked = said([{ id: "s1", name: "Ada", mood: "awake", task: task("PP-9", "blocked", 0, 0, "the owner's token") }]);

    assert.equal(blocked.mark, "needs");
    assert.deepEqual(blocked.lines, ["asks: Blocked PP-9 PP-9 title"]);
});

test("Ready to review stands until new work comes; a new answer; Last: what was said last; nobody at work", () => {
    const ready = said([{ id: "s1", name: "Ada", mood: "awake", task: task("PP-3", "review") }]);

    assert.equal(ready.mark, "answered");
    assert.deepEqual(ready.lines, ["ready: Ready to review PP-3 PP-3 title"]);

    // Somebody there works again: it is not ready any more.
    const again = said([
        { id: "s1", name: "Ada", mood: "awake", task: task("PP-3", "review") },
        { id: "s2", name: "Bo", mood: "works" },
    ]);

    assert.deepEqual(again.lines, ["goes/working: Bo at work"]);
    assert.deepEqual(said([{ id: "s1", name: "Ada", mood: "glad" }]).lines, ["ready: New answer from Ada"]);
    assert.deepEqual(
        said([
            { id: "s1", name: "Ada", mood: "awake", last: "Pushed the fix.", at: 1 },
            { id: "s2", name: "Bo", mood: "asleep", last: "Tests pass.", at: 2 },
        ]).lines,
        ["rests: Last: Tests pass."],
    );
    assert.deepEqual(said([{ id: "s1", name: "Ada", mood: "awake" }]).lines, ["rests: Nobody at work"]);
    assert.deepEqual(said([]).lines, ["rests: No sessions"]);
    assert.equal(said([{ id: "s1", name: "Ada", mood: "awake" }]).mark, "");
});

test("how far: the checklists of its open tasks, a task once; none with no checklist, or once done", () => {
    const steps = said([
        { id: "s1", name: "Ada", mood: "works", task: task("PP-1", "in_progress", 2, 5) },
        { id: "s2", name: "Bo", mood: "works", task: task("PP-2", "testing", 1, 3) },
        { id: "s3", name: "Cy", mood: "waits", task: task("PP-1", "in_progress", 2, 5) },
    ]).steps;

    assert.deepEqual({ done: steps?.done, of: steps?.of, percent: steps?.percent }, { done: 3, of: 8, percent: 38 });
    assert.equal(said([{ id: "s1", name: "Ada", mood: "works", task: task("PP-1", "in_progress") }]).steps, null);
    assert.equal(said([{ id: "s1", name: "Ada", mood: "asleep", task: task("PP-1", "done", 5, 5) }]).steps, null);
});

test("merged, once nothing goes on: a tick and where to; somebody at work or asking keeps what goes on", () => {
    const merged = { base: "main", at: 1000 };

    assert.deepEqual(said([{ id: "s1", name: "Ada", mood: "asleep" }], { merged }), { mark: "merged", lines: ["rests/merged: Merged into main"], steps: null });
    assert.equal(said([{ id: "s1", name: "Ada", mood: "works" }], { merged }).mark, "working");
    assert.equal(said([{ id: "s1", name: "Ada", mood: "calls" }], { merged }).mark, "needs");
});

test("how its branch stands, in signs: to merge (bad when it would conflict), behind, not committed; none once merged", () => {
    const state = { branch: "sector/a", base: "main", ahead: 2, behind: 1, dirty: 3, files: [], project: [], added: 4, removed: 1, conflicts: ["app.txt"], merged: null };

    assert.deepEqual(
        gitFacts(state).map((fact: { of: string; shows: string; says: string; bad?: boolean }) => [fact.of, fact.shows, fact.says, fact.bad === true]),
        [
            ["ahead", "2", "2 commits to merge into main. That would conflict in app.txt", true],
            ["behind", "1", "main has 1 commit that isn't here", false],
            ["dirty", "3", "3 changed files not committed yet", false],
        ],
    );
    assert.deepEqual(gitFacts({ ...state, merged: { commit: "c", at: 1 } }), []);
    assert.deepEqual(gitFacts({ ...state, ahead: 0, dirty: 0 }), []);
    assert.equal(mergeReady(state), false);
    assert.equal(mergeReady({ ...state, dirty: 0, conflicts: [] }), true);
    assert.equal(mergeReady({ ...state, dirty: 0, conflicts: [], project: [{ path: "README.md", status: "M" }] }), false);
});
