/**
 * Pure helpers of the subagents' stall watch (PP-570, from pi-pocket #329 by Tanner Middleton; `extensions/subagents.ts`):
 * what changes while a conversation at work makes progress, what it waits on, and the watch's times. No model calls,
 * no I/O. A rule by time only: no classifier (pi-pocket 0.31's), as the digest of 2026-12-04 chose.
 */
import type { LiveState } from "@earendil-works/pi-durable";

/** How often the watch looks, and how many times at most it stops the work of one message. Tests make it quick. */
export const STALL = { lookMs: 60_000, maxStops: 2 };

/**
 * The owner's times (PP-583, settings `subagents.stallNotice` and `subagents.stallStop`, Menu › Subagents), in minutes:
 * a subagent with no progress for `notice` is reported to its parent, once; for `stop`, its stuck call (or run) is
 * stopped. 0 turns either off.
 */
export const STALL_NOTICE_MINUTES = [0, 10, 15, 30, 60, 120] as const;
export const STALL_STOP_MINUTES = [0, 30, 60, 120, 240] as const;
export const DEFAULT_STALL = { notice: 30, stop: 60 } as const;
export type StallPart = keyof typeof DEFAULT_STALL;

/** The choices of one of the times. */
export const stallChoices = (part: StallPart): readonly number[] => (part === "notice" ? STALL_NOTICE_MINUTES : STALL_STOP_MINUTES);

/** What changes while a conversation makes progress: its run, its answer as it streams, its calls and their output. */
export function progressOf(live: LiveState): string {
    const calls = (slots: readonly { callId: string; status: string; output?: string; droppedBytes?: number }[]) =>
        slots.map((slot) => [slot.callId, slot.status, (slot.output?.length ?? 0) + (slot.droppedBytes ?? 0)]);

    return JSON.stringify([
        live.run?.taskId,
        live.run?.turns,
        live.generation?.attempt,
        JSON.stringify(live.generation?.message ?? null).length,
        calls(live.tools ?? []),
        calls(live.nestedTools ?? []),
        (live.compactions ?? []).length,
    ]);
}

/** What a conversation at work waits on: its running call, a retry of its model request, or its model. */
export function waitingOn(live: LiveState): { what: string; callId?: string } {
    const call = (live.tools ?? []).find((tool) => tool.status === "running");

    if (call !== undefined) {
        return { what: `its ${call.name} call`, callId: call.callId };
    }

    return { what: live.generation?.retry === undefined ? "its model" : "a retry of its model request" };
}

/** A time of day, for messages to Pi: in UTC, as the server's and people's zones differ. */
export const clock = (at: number) => `${new Date(at).toISOString().slice(11, 16)} UTC`;
