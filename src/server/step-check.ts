/**
 * Step checks (PP-730, after Chord's design §6 "Step checks"): a permission and the write it permits are one decision.
 * Checked only before the write, an access change can land between the check and the write (the PP-649 kind of race:
 * a guest's session taken away, a person made a viewer, the wheel taken, while the route still reads or waits), and
 * the write goes through for someone who may no longer make it. So the write's own commit checks again, last
 * (`PocketApp.stepCheck`, `commitAs`); a write outside the store checks right before it, with nothing awaited between
 * (`PocketApp.rightNow`, `requireDriver`).
 */
import type { Tx } from "@earendil-works/pi-durable";

/**
 * What a write needs: `see` the session (a guest's sessions; viewers too: chat, reactions, notes), `steer` Pi there (not
 * a viewer), `drive` it (steer, and hold the wheel while take turns is on), or `start` sessions (steer, and not invited
 * to one session only).
 */
export type Right = "see" | "steer" | "drive" | "start";

/** A commit's step check, for a writer that takes one: runs last in its commit, and throws to refuse it. */
export type StepCheck = (tx: Tx) => Promise<void>;

/** The step check of a write no person's right guards: the server's own upkeep (a session removed, its schedules go). */
export const UPKEEP: StepCheck = async () => {};
