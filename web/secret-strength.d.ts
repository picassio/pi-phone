// Types for web/secret-strength.js, which the server imports to tell which secrets it hides (src/server/secrets.ts).
export declare const SAFE_LENGTH: number;
export declare const MIN_RANDOM_BITS: number;
export declare function randomBits(text: string): number;
export declare function plainReason(value: unknown): "short" | "address" | "words" | undefined;
