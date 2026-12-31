// Types for web/feed.js, the feeds as folded deltas the server shares with the web app (src/server/feeds.ts sends them).
export type FeedKey = string | number;
/** A row of a part: keyed by `id`, or by the field `KEYS` names for the part (`conversationId` for subagents). */
export type FeedRow = { readonly id?: FeedKey; readonly conversationId?: FeedKey };

export interface FeedPart {
    readonly keys: readonly FeedKey[];
    readonly json: ReadonlyMap<FeedKey, string>;
    readonly rows: ReadonlyMap<FeedKey, unknown>;
    readonly size: number;
}

export interface FeedSnapshot {
    readonly rev: number;
    readonly parts: Readonly<Record<string, FeedPart>>;
}

export type FeedPayload =
    | { rev: number; whole: Record<string, unknown[]> }
    | { rev: number; base: number; parts: Record<string, { set: unknown[]; order?: FeedKey[] }> }
    | { rev: number; held: true };

export interface FeedUpdate {
    readonly kind: "whole" | "delta" | "held";
    readonly payload: FeedPayload;
    readonly json: string;
}

export declare function keyOf(name: string, row: FeedRow): FeedKey;
export declare function snapshotOf(parts: Readonly<Record<string, readonly FeedRow[]>>, had?: FeedSnapshot): FeedSnapshot;
export declare function rowsOf(snapshot: FeedSnapshot): number;
export declare function updateOf(had: FeedSnapshot | undefined, now: FeedSnapshot): FeedUpdate | null;
export declare function heldOf(now: FeedSnapshot): FeedUpdate;
export declare class FeedGap extends Error {}
export declare function applyFeed(
    kept: { rev: number; parts: Record<string, unknown[]> } | null,
    payload: FeedPayload,
): { rev: number; parts: Record<string, unknown[]> };
