/**
 * Pure helpers of the subagents' stall watch (PP-570, from pi-pocket #329 by Tanner Middleton; `extensions/subagents.ts`):
 * what changes while a conversation at work makes progress, what it waits on, and the watch's times. No model calls,
 * no I/O. A rule by time only: no classifier (pi-pocket 0.31's), as the digest of 2026-12-04 chose.
 */
import type { LiveState } from "@earendil-works/pi-durable";

/** How often the watch looks, and its limits: a subagent with no progress past `softMs` is reported to its parent, once;
 * past `hardMs` its stuck call (or run) is stopped, `maxStops` times at most for one message. Tests make them quick. */
export const STALL = { lookMs: 60_000, softMs: 30 * 60_000, hardMs: 60 * 60_000, maxStops: 2 };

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
