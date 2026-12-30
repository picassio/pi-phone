// Types for arrange.js, which the Grid's server part (`grid.ts`) and the tests use.
import type { Card, Cell, Entry, Line, Spot } from "./model.js";

export type Size = { w: number; h: number };
export type Box = Spot & Size & { id: string };
export type Side = "right" | "left" | "below" | "above";
export type Shape = "row" | "column" | "block";

export declare const SIDES: readonly Side[];
export declare const SHAPES: readonly Shape[];
export declare const ROOM: { x: number; y: number };
export declare function sizeFor(entries: readonly Entry[], now: number): (id: string) => Size;
export declare function layoutOf(
    entries: readonly Entry[],
    spots: Record<string, Spot> | undefined,
    options: {
        now: number;
        sends?: readonly { from: number; to: number; at: number }[];
        routes?: readonly { id: string; a: number; b: number; replies: boolean }[];
        notes?: Record<string, { links?: number[] }>;
    },
): { cards: Card[]; cells: Cell[]; boxes: Box[]; lines: Line[]; sizeOf: (id: string) => Size };
export declare function besideOf(target: Spot & Size, size: Size, side?: string, gap?: number, taken?: readonly (Spot & Size)[]): Spot;
export declare function linedUp(sizes: readonly (Size & { id: string })[], shape: string, gap?: number): Map<string, Spot>;
export declare function overlapsOf(boxes: readonly Box[]): [string, string][];
export declare function tidiedBy(boxes: readonly Box[], lines: readonly Line[]): Map<string, Spot>;
export declare function boundsOfAll(boxes: readonly (Spot & Size)[]): (Spot & Size) | undefined;
export declare function spotBy(near: Spot & Size, taken: readonly (Spot & Size)[], size: Size): Spot;
export declare function spotFree(taken: readonly (Spot & Size)[], size: Size): Spot;
export declare function hasCell(entries: readonly Entry[], id: number, now: number): boolean;
