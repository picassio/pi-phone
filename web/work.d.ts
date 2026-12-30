// Types for web/work.js, the work counters the server shares with the web app (src/server/work.ts names what it counts).
export declare function countWork(name: string, n?: number): void;
export declare function workCounts(): Record<string, number>;
export declare function resetWork(): void;
