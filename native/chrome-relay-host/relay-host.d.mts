// Types of relay-host.mjs for pi-phone's tests (PP-636, PP-642).
export const VERSION: string;
export const DEFAULT_PORT: number;
export const EXTENSION_ID: string;
export const MAX_EXTENSIONS: number;
export function profileLabel(label: unknown, profile: string): string;
export function frame(opcode: number, payload: Buffer): Buffer;
export function reader(handlers: { onMessage: (text: string) => void; onPing: (payload: Buffer) => void; onClose: () => void; masked?: boolean }): (chunk: Buffer) => void;
export function startHost(options?: { port?: number; extensionId?: string; graceMs?: number; pingMs?: number; log?: (line: string) => void }): Promise<{
    port: number;
    token: string;
    closed: Promise<string>;
    stop(): void;
}>;
