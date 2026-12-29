// Types for watches.js, which the Grid's server part (`grid.ts`) and the tests use.

export const PING_MS: number;
export const LEASE_MS: number;
export type Timers<H = unknown> = { set(run: () => void, ms: number): H; clear(handle: H): void };
export type Watches = {
    watch(person: string, tab: string): { fresh: boolean };
    unwatch(person: string, tab: string): void;
    watching(person: string): boolean;
    close(): void;
};
export function createWatches<H = unknown>(listen: (person: string) => (() => void)[], timers?: Timers<H>): Watches;
