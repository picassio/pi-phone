// Types of relay.js for pi-phone's tests (PP-636, PP-642); Chrome loads only the .js.
export const RELAY_PORT: number;
export const IDLE_MS: number;
export const AUDIT_MAX: number;
export const BACKOFF_MS: number;
export const BACKOFF_MAX_MS: number;
export const LABEL_MAX: number;
export function refusalOf(method: string, params?: Record<string, unknown>): string | undefined;
export function usable(url: string | undefined): boolean;

export type RelayAudit = { at: number; who: string; tab: string; url: string; method: string; refused?: string };
export type RelayUse = { selected: boolean; who: string | null; using: string | null };
export type RelayState = {
    connected: boolean;
    stopped: boolean;
    port: number;
    who: string;
    profile: string;
    label: string;
    named: boolean;
    use: RelayUse;
    retryAt: number | null;
    tabs: { title: string; url: string; debugging: boolean }[];
    audit: RelayAudit[];
};
type Source = { tabId: number; sessionId?: string };
type ChromeTab = { id: number; url?: string; title?: string; windowId: number; openerTabId?: number };

export function createRelay(options: {
    chrome: unknown;
    WebSocket: unknown;
    fetch: unknown;
    userAgent?: string;
    random?: () => Uint8Array;
    port?: number;
    idleMs?: number;
    backoffMs?: number;
    now?: () => number;
    log?: (line: string) => void;
}): {
    ready: Promise<void>;
    connect(): Promise<void>;
    watch(retryMs?: number, tries?: number): Promise<void>;
    stop(): Promise<void>;
    resume(): Promise<void>;
    setLabel(text: string): Promise<void>;
    status(): Promise<RelayState>;
    onEvent(source: Source, method: string, params: Record<string, unknown>): void;
    onDetach(source: Source, reason: string): void;
    onCreated(tab: ChromeTab): void;
    onRemoved(tabId: number): void;
    onReplaced(added: number, removed: number): void;
};
