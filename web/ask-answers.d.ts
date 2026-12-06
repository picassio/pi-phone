// Types for web/ask-answers.js, which the tests import to check what an ask card keeps (test/ask-answers.test.ts).

type Approval = { id: string; conversationId: number | string; callId?: string; createdAt: number };
type Form = { fields: { name: string; label: string; secret?: boolean }[] };
type Storage = Pick<globalThis.Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;
type Entry = { values: Record<string, string>; call?: string; asked: number; at: number };
type Signs = { decisions?: Record<string, { ask?: boolean; at: number }>; ended?: (callId: string) => boolean };

export const ORPHAN_MS: number;
export function askEntry(approval: Approval): string;
export function keptAsks(person: string, approval: Approval, change?: Record<string, string> | null, storage?: Storage, now?: number): Record<string, Entry>;
export function settleAsks(person: string, conversationId: number | string, signs: Signs, storage?: Storage, now?: number): void;
export function sweepAsks(storage?: Storage, now?: number): void;
export function toKeep(form: Form, values: Record<string, string>): Record<string, string> | null;
export function keptValues(form: Form, saved: unknown): Record<string, string> | null;
export function forgetAsks(storage?: Storage): void;
