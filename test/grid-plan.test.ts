// A session's plan (PP-742, after Kurowire ef20b2c's `board/plans.ts` and `glance/plans.ts`): Pi gives its steps once,
// then only how many are done (`step-plans.ts` `planAfter`); the Grid shows it as Pi said it and no more (`model.js`
// `planOf`): at the next step while it works, grey and old once it is through with steps left (Answered, not Done), green
// all done, gone a while after that; and a sector counts plans before its tasks' checklists (`story.js`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { isPartly, PLAN_LINGERS, planOf, planStep } from "../src/extensions-bundled/grid/model.js";
import { storyOf } from "../src/extensions-bundled/grid/story.js";
import { MAX_STEPS, planAfter, planWords } from "../src/server/step-plans.ts";

const STEPS = ["Read the card", "Write the test", "Make it pass", "Check the layout", "Take the pictures", "Commit", "Report"];

test("a plan: its steps once, then how many are done; steps anew are another plan, an empty list none", () => {
    const first = planAfter(undefined, { steps: STEPS }, 1000);

    assert.deepEqual(first, { steps: STEPS, done: 0, at: 1000 });

    const three = planAfter(first, { done: 3 }, 2000);

    assert.deepEqual(three, { steps: STEPS, done: 3, at: 2000 });
    assert.equal(planWords(three).split("\n")[0], "3 of 7 done. At step 4: Check the layout.");
    assert.deepEqual(planAfter(three, { steps: ["One", "Two"], done: 1 }, 3000), { steps: ["One", "Two"], done: 1, at: 3000 });
    assert.equal(planAfter(three, { steps: [] }, 3000), undefined);
    assert.deepEqual(planAfter(undefined, { steps: ["  Spaces   inside  "] }, 1)?.steps, ["Spaces inside"]);
});

test("a plan refuses what Pi did not count: done without a plan, more done than steps, too many or empty steps", () => {
    assert.throws(() => planAfter(undefined, { done: 1 }, 1), /give steps first/);
    assert.throws(() => planAfter(undefined, {}, 1), /Give steps/);
    assert.throws(() => planAfter({ steps: STEPS, done: 0, at: 1 }, { done: 8 }, 2), /no more than 7/);
    assert.throws(() => planAfter(undefined, { steps: Array.from({ length: MAX_STEPS + 1 }, (_, n) => `Step ${n}`) }, 1), /1 to 12 steps/);
    assert.throws(() => planAfter(undefined, { steps: ["One", " "] }, 1), /none empty/);
    assert.throws(() => planAfter({ steps: STEPS, done: 0, at: 1 }, { done: 1.5 }, 2), /whole number/);
});

test("how a plan stands: at its next step while it works, old once it is through, done a while then gone", () => {
    const plan = { steps: STEPS, done: 3, at: 10_000 };
    const going = planOf({ id: 1, kind: "session", title: "A", state: "working", lastActivityAt: 0, plan }, "works");

    assert.equal(going?.look, "goes");
    assert.equal(going?.until, Number.POSITIVE_INFINITY);
    assert.equal(planStep(going!), "Check the layout");
    assert.equal(planOf({ id: 1, kind: "session", title: "A", state: "waiting-approval", lastActivityAt: 0, plan }, "calls")?.look, "waits");

    // It stopped with steps left: grey, there until it says more, and its pill says Answered.
    const old = planOf({ id: 1, kind: "session", title: "A", state: "idle", lastActivityAt: 0, endedAt: 20_000, plan }, "asleep");

    assert.equal(old?.look, "old");
    assert.equal(old?.until, Number.POSITIVE_INFINITY);
    assert.equal(isPartly(old), true);

    // All done and through: green, gone `PLAN_LINGERS` after it answered.
    const done = planOf({ id: 1, kind: "session", title: "A", state: "idle", lastActivityAt: 0, endedAt: 20_000, plan: { ...plan, done: 7 } }, "glad");

    assert.equal(done?.look, "done");
    assert.equal(done?.until, 20_000 + PLAN_LINGERS);
    assert.equal(planStep(done!), null);
    assert.equal(isPartly(done), false);
    // Still at work with all done (it reports the last step, then answers): it stays.
    assert.equal(planOf({ id: 1, kind: "session", title: "A", state: "working", lastActivityAt: 0, plan: { ...plan, done: 7 } }, "works")?.until, Number.POSITIVE_INFINITY);
    assert.equal(planOf({ id: 1, kind: "session", title: "A", state: "idle", lastActivityAt: 0 }, "awake"), null);
});

test("a sector counts its sessions' plans first, then the checklists of the tasks of those without one", () => {
    const task = { ref: "PP-1", title: "One", state: "in_progress", done: 1, of: 4 };
    const other = { ref: "PP-2", title: "Two", state: "in_progress", done: 2, of: 2 };
    const steps = storyOf([
        { id: "s1", name: "Ada", mood: "works", task, plan: { steps: STEPS, done: 3 } },
        { id: "s2", name: "Bo", mood: "waits", task: other },
    ]).steps;

    assert.deepEqual({ done: steps?.done, of: steps?.of, percent: steps?.percent }, { done: 5, of: 9, percent: 56 });
    assert.equal(steps?.title, "Ada: 3 of 7 done\nPP-2: 2 of 2 ticked");
    assert.equal(storyOf([{ id: "s1", name: "Ada", mood: "works", task }]).steps?.of, 4);
});
