// Types for web/panel-layout.js, which the tests import to check what a session's layout is (test/panel-layout.test.ts).

export type Layout = {
    panel: "files" | "browser" | "computer" | "ext" | "people" | null;
    ext?: { module: string; id: string };
    filesTab: "files" | "changes";
};
export type PanelState = {
    filesOpen: boolean;
    browserOpen: boolean;
    computerOpen: boolean;
    extensionPanel: { module: string; id: string } | null;
    peopleOpen: boolean;
    filesTab: string;
};

export declare const NO_LAYOUT: Layout;
export declare function readLayout(kept: unknown): Layout | null;
export declare function layoutOf(state: PanelState): Layout;
export declare function layoutPatch(layout: Layout): PanelState;
export declare function sameLayout(a: Layout, b: Layout): boolean;
export declare function remember(
    pairs: [number, Layout][],
    id: number,
    layout: Layout,
    options?: { keepNone?: boolean; max?: number },
): [number, Layout][];
export declare function keptLayout(pairs: [number, unknown][], id: number): Layout | null;
export declare function layoutPairs(kept: unknown): [number, unknown][];
export declare function legacyLayout(get: (key: string) => string | null): Layout | null;
export declare const LEGACY_KEYS: string[];
