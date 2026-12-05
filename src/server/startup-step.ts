/**
 * What the server does while it starts, when that takes long (PP-562): the first start after an upgrade of Pi Durable
 * copies the database (`storage-upgrade.ts`), checks the copy, then lets Pi Durable upgrade it, minutes on a phone with
 * a large database; so does a cleanup the owner scheduled (PP-573, `db-maintenance.ts`): its copy, purge, slimming of
 * old images, compaction and check. Until the app is open the server answers every request 503 (`main.ts`); with a step
 * under way the answer says it in words and in the header `x-pi-phone-starting` (JSON), which the app's own screen
 * shows, with a bar for the copy and the slimming and the time so far for the rest (`MainActivity.waitForServer`). So a
 * long start never looks hung.
 */
import type { MaintenanceStage, RowStage } from "./db-maintenance.ts";

export type StartupStage = "copy" | "check" | "upgrade" | "cleanup";
export type StartupStep =
    | { stage: "copy"; done: number; total: number }
    | { stage: "check" }
    | { stage: "upgrade" }
    | ({ stage: "cleanup" } & ({ step: Exclude<MaintenanceStage, RowStage> } | { step: RowStage; done: number; total: number }));

/** The step under way, and since when (each stage's, or cleanup step's, own start). */
let current: { step: StartupStep; since: number } | undefined;

const keyOf = (step: StartupStep) => (step.stage === "cleanup" ? `cleanup:${step.step}` : step.stage);

/** A step started or went on; `undefined`: none (the slow part is over). */
export function startupStep(step: StartupStep | undefined, now = Date.now()): void {
    current = step === undefined ? undefined : { step, since: current !== undefined && keyOf(current.step) === keyOf(step) ? current.since : now };
}

/** The step under way, as the header carries it: its stage, the copy's pages, and the seconds since the stage began. */
export function startupNow(now = Date.now()): (StartupStep & { seconds: number }) | undefined {
    return current === undefined ? undefined : { ...current.step, seconds: Math.max(0, Math.round((now - current.since) / 1000)) };
}

const percent = (done: number, total: number) => (total === 0 ? 0 : Math.floor((done / total) * 100));

/** The 503 answer's words, for a browser that is not the app. */
export function startupText(now = Date.now()): string {
    const step = startupNow(now);

    if (step === undefined) {
        return "pi-phone is starting…";
    }

    if (step.stage === "cleanup") {
        const what =
            step.step === "copy"
                ? `keeping a copy of its data before the cleanup (${step.seconds} s so far)`
                : step.step === "purge"
                  ? "removing the sessions you removed from its data"
                  : step.step === "slim"
                    ? `removing old images from its data (${percent(step.done, step.total)}%)`
                    : step.step === "media"
                      ? `moving pictures out of its data into files (${percent(step.done, step.total)}%)`
                      : step.step === "compact"
                        ? `compacting its data (${step.seconds} s so far)`
                        : `checking the compacted data (${step.seconds} s so far)`;

        return `pi-phone is starting: ${what}. You asked for this cleanup; it can take a few minutes.`;
    }

    const what =
        step.stage === "copy"
            ? `keeping a copy of its data before the upgrade (${percent(step.done, step.total)}%)`
            : step.stage === "check"
              ? "checking the copy of its data"
              : `upgrading its data (${step.seconds} s so far)`;

    return `pi-phone is starting: ${what}. This happens once and can take a few minutes.`;
}
