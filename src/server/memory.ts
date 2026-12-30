/**
 * Optional LongMemory memory provider: an opt-in adapter over the `longmemory` npm package, loaded only when this
 * provider is used. The app's default paths keep no LongMemory state and never import the package.
 */

/** The options `longmemory`'s `createMemory` accepts (verified keys only). */
export type LongMemoryOptions = {
    store?: "sqlite";
    db_path?: string;
    tenant_id?: string;
    user_id?: string;
};

export type MemoryIngestInput = { user_id: string; text: string };
export type MemoryRecallInput = { text: string; mode?: "strict" };

/** A memory provider the app can opt into, without changing its default behaviour. */
export interface MemoryProvider {
    ingest(input: MemoryIngestInput): Promise<unknown>;
    recall(input: MemoryRecallInput): Promise<unknown>;
    close(): Promise<void>;
}

type LongMemoryClient = {
    ingest(input: MemoryIngestInput): Promise<unknown>;
    recall(input: { text: string; mode: "strict" }): Promise<unknown>;
    close(): Promise<void>;
};

type LongMemoryModule = {
    createMemory(options?: LongMemoryOptions): Promise<LongMemoryClient>;
};

class LongMemoryProvider implements MemoryProvider {
    readonly #options: LongMemoryOptions | undefined;
    #memory: Promise<LongMemoryClient> | undefined;

    constructor(options: LongMemoryOptions | undefined) {
        this.#options = options;
    }

    async #client(): Promise<LongMemoryClient> {
        if (this.#memory === undefined) {
            this.#memory = (async () => {
                const { createMemory } = (await import("longmemory")) as unknown as LongMemoryModule;

                return this.#options === undefined ? createMemory() : createMemory(this.#options);
            })();
        }

        try {
            return await this.#memory;
        } catch (error) {
            this.#memory = undefined;
            throw error;
        }
    }

    async ingest(input: MemoryIngestInput): Promise<unknown> {
        return (await this.#client()).ingest({ user_id: input.user_id, text: input.text });
    }

    async recall(input: MemoryRecallInput): Promise<unknown> {
        return (await this.#client()).recall({ text: input.text, mode: input.mode ?? "strict" });
    }

    async close(): Promise<void> {
        const pending = this.#memory;

        if (pending === undefined) {
            return;
        }

        this.#memory = undefined;
        await (await pending).close();
    }
}

/** Build an opt-in LongMemory provider. Nothing from `longmemory` loads until the first ingest or recall. */
export function createLongMemoryProvider(options: LongMemoryOptions = {}): MemoryProvider {
    const picked: LongMemoryOptions = {};

    if (options.store !== undefined) picked.store = options.store;
    if (options.db_path !== undefined) picked.db_path = options.db_path;
    if (options.tenant_id !== undefined) picked.tenant_id = options.tenant_id;
    if (options.user_id !== undefined) picked.user_id = options.user_id;

    return new LongMemoryProvider(Object.keys(picked).length === 0 ? undefined : picked);
}
