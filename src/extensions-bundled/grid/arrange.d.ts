// Types for arrange.js, which the Grid's server part (`grid.ts`) and the tests use.
import type { Card, Cell, Entry, Line, Op, Spot, Spots } from "./model.js";

export type Size = { w: number; h: number };
export type Box = Spot & Size & { id: string };
export type Side = "right" | "left" | "below" | "above";
export type Shape = "row" | "column" | "block";

export declare const SIDES: readonly Side[];
export declare const SHAPES: readonly Shape[];
export declare const ROOM: { x: number; y: number };
export declare function sizeFor(entries: readonly Entry[], now: number, hub?: string | null): (id: string) => Size;
export declare function layoutOf(
    entries: readonly Entry[],
    spots: Record<string, Spot> | undefined,
    options: {
        now: number;
        sends?: readonly { from: number; to: number; at: number }[];
        routes?: readonly { id: string; a: number; b: number; replies: boolean }[];
        notes?: Record<string, { links?: number[] }>;
        main?: string | null;
    },
): { cards: Card[]; cells: Cell[]; boxes: Box[]; lines: Line[]; sizeOf: (id: string) => Size; hub: string | null };
export declare function besideOf(target: Spot & Size, size: Size, side?: string, gap?: number, taken?: readonly (Spot & Size)[]): Spot;
export declare function linedUp(sizes: readonly (Size & { id: string })[], shape: string, gap?: number): Map<string, Spot>;
export declare function overlapsOf(boxes: readonly Box[]): [string, string][];
export declare const TIDY_LINES: ReadonlySet<string>;
export declare function rootsOf(cards: readonly Card[]): Set<string>;
export declare function sectorOfCards(
    sectors: Record<string, { place: string; members: readonly number[] }> | undefined,
    place: string,
    cardOf?: (session: number) => string,
): Map<string, string>;
export declare function tidiedBy(
    boxes: readonly Box[],
    lines: readonly Line[],
    options?: { hub?: string | null; roots?: ReadonlySet<string>; sectorOf?: ReadonlyMap<string, string> },
): Map<string, Spot>;
export declare function boundsOfAll(boxes: readonly (Spot & Size)[]): (Spot & Size) | undefined;
export declare function spotFree(taken: readonly (Spot & Size)[], size: Size): Spot;
export declare function hasCell(entries: readonly Entry[], id: number, now: number): boolean;
export declare function spotsBy(near: Spot & Size, ids: readonly string[], sizeOf: (id: string) => Size, taken: (Spot & Size)[]): ({ id: string } & Spot)[];
export declare function familyToBring(entries: readonly Entry[], all: Spots, place: string, id: number, now: number): { bring: string[]; elsewhere: { id: string; on: string }[] };
export type LayoutOptions = Parameters<typeof layoutOf>[2];
export declare function hubAfter(entries: readonly Entry[], spots: Record<string, Spot> | undefined, ids: readonly string[], main?: string | null): string | null;
export declare function joinOps(
    entries: readonly Entry[],
    all: Spots,
    place: string,
    near: string,
    ids: readonly string[],
    options: LayoutOptions,
): { put: ({ id: string } & Spot)[]; moved: ({ id: string } & Spot)[]; ops: Op[]; undo: Op[] };
