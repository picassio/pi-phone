/**
 * What the server does while it starts, when that takes long (PP-562): the first start after an upgrade of Pi Durable
 * copies the database (`storage-upgrade.ts`), checks the copy, then lets Pi Durable upgrade it, minutes on a phone with
 * a large database. Until the app is open the server answers every request 503 (`main.ts`); with a step under way the
 * answer says it in words and in the header `x-pi-phone-starting` (JSON), which the app's own screen shows, with a bar
 * for the copy and the time so far for the rest (`MainActivity.waitForServer`). So a long start never looks hung.
 */

export type StartupStage = "copy" | "check" | "upgrade";
export type StartupStep = { stage: "copy"; done: number; total: number } | { stage: "check" } | { stage: "upgrade" };

/** The step under way, and since when (each stage's own start). */
let current: { step: StartupStep; since: number } | undefined;

/** A step started or went on; `undefined`: none (the slow part is over). */
export function startupStep(step: StartupStep | undefined, now = Date.now()): void {
    current = step === undefined ? undefined : { step, since: current?.step.stage === step.stage ? current.since : now };
}

/** The step under way, as the header carries it: its stage, the copy's pages, and the seconds since the stage began. */
export function startupNow(now = Date.now()): (StartupStep & { seconds: number }) | undefined {
    return current === undefined ? undefined : { ...current.step, seconds: Math.max(0, Math.round((now - current.since) / 1000)) };
}

/** The 503 answer's words, for a browser that is not the app. */
export function startupText(now = Date.now()): string {
    const step = startupNow(now);

    if (step === undefined) {
        return "pi-phone is starting…";
    }

    const what =
        step.stage === "copy"
            ? `keeping a copy of its data before the upgrade (${step.total === 0 ? 0 : Math.floor((step.done / step.total) * 100)}%)`
            : step.stage === "check"
              ? "checking the copy of its data"
              : `upgrading its data (${step.seconds} s so far)`;

    return `pi-phone is starting: ${what}. This happens once and can take a few minutes.`;
}
