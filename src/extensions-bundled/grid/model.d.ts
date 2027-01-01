// Types for model.js, which the Grid's server part (`grid.ts`) and the tests use.

export type Spot = { x: number; y: number };
/** Every grid's places, by grid, by card. */
export type Spots = Record<string, Record<string, Spot>>;
export type Op = { place: string; put?: ({ id: string } & Spot)[]; remove?: string[] };
export type Entry = {
    id: number;
    kind: "session" | "subagent";
    title: string;
    parent?: number;
    board?: { key: string; title: string; role: "lead" | "task" };
    forkOf?: number;
    startedFrom?: number;
    ranBy?: number;
    state: string;
    reporting?: boolean;
    subagents?: { working: number; waiting: number; failed: number; done: number };
    step?: { text: string; at: number; eta?: number };
    processes?: { count: number; ports: number[] };
    plan?: { steps: string[]; done: number; at: number };
    endedAt?: number;
    answeredAt?: number;
    createdAt?: number;
    lastActivityAt: number;
};
export type PlanStanding = { steps: string[]; done: number; at: number; until: number; look: "goes" | "waits" | "done" | "old" };
export type Card = { id: string; entry: Entry; parent?: string };
export type Line = { id: string; kind: "route" | "subagent" | "fork" | "task" | "run" | "started" | "send" | "note"; from: string; to: string; line?: string; replies?: boolean; session?: number };

export declare const LOOSE: string;
export declare const PLACE: RegExp;
export declare const MOODS: readonly string[];
export declare const ANSWERED_MS: number;
export declare function placeOf(entry: Entry): string;
export declare function membersOf(spots?: Record<string, Spot>): Set<number>;
export declare function gridOf(all: Spots, sessionId: number): string | undefined;
export declare function placesOf(entries: readonly Entry[], all?: Spots): { id: string; title: string | null; count: number }[];
export declare function linkedAtWork(entries: readonly Entry[]): Set<number>;
export declare function moodOf(entry: Entry, options?: { unseen?: boolean; linkedWork?: boolean }): string;
export declare const PLAN_LINGERS: number;
export declare function isPartly(plan: { steps: readonly string[]; done: number } | null | undefined): boolean;
export declare function planOf(entry: Entry, mood: string, toLocal?: (ms: number) => number): PlanStanding | null;
export declare function planStep(plan: PlanStanding): string | null;
export type Cell = { id: string; lead: number; parent: string; members: Entry[] };
export declare function cardsOf(entries: readonly Entry[], members: Set<number>): Card[];
export declare function cellsOf(entries: readonly Entry[], members: Set<number>, options: { now: number; folded?: Set<number> }): Cell[];
export declare function cellMood(members: readonly Entry[]): string;
export declare function linesOf(
    cards: readonly Card[],
    sends?: readonly { from: number; to: number; at: number }[],
    now?: number,
    routes?: readonly { id: string; a: number; b: number; replies: boolean }[],
    notes?: readonly { id: string; links: number[] }[],
    cells?: readonly Cell[],
    alias?: ReadonlyMap<number, string>,
): Line[];
export declare const SECTOR_PAD: number;
export declare const SECTOR_HEAD: number;
export declare function sectorFrames(
    sectors: Record<string, { place: string; name: string; kind: string; folder: string; branch?: string; members: number[] }> | undefined,
    place: string,
    spots: ReadonlyMap<string, Spot>,
    sizeOf: (id: string) => { w: number; h: number },
    cardOf: (session: number) => string | undefined,
): { id: string; name: string; kind: string; branch: string | null; folder: string; cards: string[]; x: number; y: number; w: number; h: number }[];
export declare function notesOn(spots?: Record<string, Spot>): string[];
export declare function applyOps(all: Spots, ops: readonly Op[]): Spots;
export declare function inverseOps(all: Spots, ops: readonly Op[]): Op[];
export declare function familyOf(entries: readonly Entry[], id: number): number[];
export declare const LINKS: readonly string[];
export type Linked = { id: number; why: string; on: string | null };
export declare function linkedOff(
    entries: readonly Entry[],
    all: Spots,
    place: string,
    sends?: readonly { from: number; to: number; at: number }[],
    now?: number,
): Map<number, Linked[]>;
export declare const STUBS_NAMED: number;
export declare const STUB_FAR: number;
export type Stub = { id: string; why: "hidden" | "sector" | "far"; sector: string | null };
export declare function stubsOf(
    lines: readonly Line[],
    options: {
        sectorOf: (id: string) => string | undefined;
        hidden: (id: string) => boolean;
        boxOf: (id: string) => ({ x: number; y: number; w: number; h: number } | undefined);
        far?: number;
    },
): Map<string, Stub[]>;
export declare function hiddenOn(hidden: Record<string, string[]> | undefined, all: Spots, place: string): Set<string>;
export declare function isHidden(hidden: Set<string>, card: { id: string; parent?: string }): boolean;
export declare function addOps(all: Spots, place: string, adds: readonly ({ id: string } & Spot)[]): { ops: Op[]; undo: Op[] };
export declare function agentShown(entry: Entry, now: number): boolean;
export declare function checkOps(ops: unknown): Op[];
export declare const HUB_LEAST: number;
export declare function hubOf(cards: readonly Card[], main?: string | null): { id: string; why: "mark" | "lead" | "lines" } | null;
export declare function finished(mood: string): boolean;
export declare function finishedOf(cards: readonly Card[], linked: Set<number>, hub?: string | null): string[];
export declare function refOf(entry: { id: number; title: string }): { ref: string; words: string };
