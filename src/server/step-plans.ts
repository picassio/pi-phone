/**
 * A plan Pi reports of its work (PP-742), ported from Kurowire ef20b2c (MIT, (c) 2026 Aleksandr Pasevin;
 * third_party/kurowire): `board/plans.ts` `planIn` (its steps once, then only how many are done; steps anew are
 * another plan, and an empty list none) and `shapes.ts` `Plan` (1 to 12 steps of a few words). It is kept with the
 * session (`SessionMeta.plan`) or the subagent (`SubagentRecord.plan`), and the Grid shows it under the card's head.
 */
import type { StepPlan } from "./docs.ts";

/** The most steps a plan has, and the longest a step is (Kurowire's `PlanSteps`: 12, of 120 characters). */
export const MAX_STEPS = 12;
export const MAX_STEP = 120;

/** What Pi says: its steps, how many are done, or both. */
export type Telling = { steps?: readonly string[] | undefined; done?: number | undefined };

/**
 * The plan from now on, after `telling` at `at`: a new one (`steps`, with `done` of them done, 0 when left out), the
 * one before with `done` of it done, or none (`steps` empty). Throws saying what is wrong: `done` without a plan, more
 * done than there are steps, steps too many or too long, nothing said.
 */
export function planAfter(before: StepPlan | undefined, telling: Telling, at: number): StepPlan | undefined {
    const { done } = telling;

    if (telling.steps === undefined && done === undefined) {
        throw new Error("Give steps (your plan, once), done (how many of its steps are done), or both.");
    }

    if (done !== undefined && (!Number.isSafeInteger(done) || done < 0)) {
        throw new Error("done is how many steps are done: a whole number from 0.");
    }

    const steps = telling.steps?.map((step) => Array.from(step.replace(/\s+/g, " ").trim()).join("")) ?? before?.steps;

    if (steps === undefined) {
        throw new Error("done counts the steps of your plan, and there is none yet: give steps first.");
    }

    if (steps.length === 0) {
        return undefined;
    }

    if (steps.length > MAX_STEPS || steps.some((step) => step === "" || Array.from(step).length > MAX_STEP)) {
        throw new Error(`A plan is 1 to ${MAX_STEPS} steps, each a few words (${MAX_STEP} characters at most), none empty.`);
    }

    if (done !== undefined && done > steps.length) {
        throw new Error(`The plan has ${steps.length} steps, so no more than ${steps.length} are done.`);
    }

    return { steps: [...steps], done: done ?? (telling.steps === undefined ? before!.done : 0), at };
}

/** The plan as Pi reads it back: each step ticked or not, and the one it is at. */
export function planWords(plan: StepPlan | undefined): string {
    if (plan === undefined) {
        return "No plan shows on your card now.";
    }

    const lines = plan.steps.map((step, index) => `${index + 1}. [${index < plan.done ? "x" : " "}] ${step}`);
    const at = plan.done >= plan.steps.length ? "All done." : `At step ${plan.done + 1}: ${plan.steps[plan.done]}.`;

    return `${plan.done} of ${plan.steps.length} done. ${at}\n${lines.join("\n")}`;
}
