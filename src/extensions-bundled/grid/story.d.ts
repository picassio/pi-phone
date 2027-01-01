// Types for story.js (PP-724), which the tests use.

export type Task = { ref: string; title: string; state: string; blocked?: string; done: number; of: number };
export type Doer = { id: string; name: string; mood: string; task?: Task; plan?: { steps: string[]; done: number }; doing?: string; waitsOn?: string; last?: string; at?: number };
export type Line = { kind: "asks" | "ready" | "goes" | "rests"; sign: "" | "working" | "merged"; lead: string; text: string; since: number; title: string };
export type Steps = { done: number; of: number; percent: number; title: string };
export type Story = { mark: string; lines: Line[]; steps: Steps | null };
type Words = {
    t?: (words: string, vars?: Record<string, unknown>) => string;
    tn?: (n: number, one: string, other: string, vars?: Record<string, unknown>) => string;
};
export type GitState = {
    branch: string;
    base: string;
    ahead: number;
    behind: number;
    dirty: number;
    files: { path: string; status: string }[];
    project: { path: string; status: string }[];
    added: number;
    removed: number;
    conflicts: string[];
    merged: { commit: string; at: number | null } | null;
    error?: undefined;
};
export type Fact = { of: "ahead" | "behind" | "dirty"; shows: string; says: string; bad?: boolean };

export declare const MARKS: readonly string[];
export declare function line(kind: Line["kind"], text: string, more?: Partial<Line>): Line;
export declare function storyOf(doers: readonly Doer[], options?: Words & { merged?: { base: string; at: number } | null }): Story;
export declare function gitFacts(state: GitState | { error: string } | null | undefined, options?: Words): Fact[];
export declare function mergeReady(state: GitState | { error: string } | null | undefined): boolean;
