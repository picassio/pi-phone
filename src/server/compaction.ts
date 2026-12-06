/**
 * Room for a summary (PP-566, from pi-pocket #307 by @jnyross): Pi Durable writes a compaction's summary in at most
 * 0.8 × `reserveTokens` of output, the model's thinking included. Its default, 16,384, gives 13,107 tokens, and a long
 * session's summary grows past that: each one folds in the one before, so a session whose summary hits the limit can
 * no longer compact, and every run after fails. Where Pi's settings set no reserve of their own, each model keeps room
 * for its summary here; a reserve the owner set in Pi's settings (`compaction.reserveTokens`, or a model's own in
 * `compaction.modelOverrides`) wins.
 *
 * pi-phone's difference from upstream: it read only Pi's general values before (`getCompactionSettings()`), so the
 * models' entries are made here from Pi's own resolution per model (`getCompactionSettings(model)`), not copied field
 * by field.
 *
 * PP-596 (from pi-pocket 0.33's c09e0d31, #510 by Tanner Middleton): Pi Durable reads these settings many times a
 * commit (each `resolveSettings` spreads them), and each read walked every model Pi knows. `compactionReader` keeps the
 * result while Pi's settings and the model list stay the same; the app keeps the model list a few seconds
 * (`PocketApp.#knownModels`). Measured on the devbox: 1,669 models, 22 reads per tool round.
 */
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { type CompactionPolicy, type CompactionSettings, DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";

/** What `summaryReserve` reads of a model. */
export type ReserveModel = {
    readonly provider: string;
    readonly id: string;
    readonly contextWindow: number;
    readonly maxTokens: number;
};

/**
 * The most free context kept by default. Pi Durable's summary budget is then 26,214 tokens: room for a long session's
 * summary without compacting much earlier than before (a 200k window compacts near 167k instead of 184k).
 */
export const RESERVE_LIMIT = 32_768;

/**
 * The free context kept for a model when Pi's settings give none: room for all the output the model can write (its
 * summary budget is 80% of this), up to `RESERVE_LIMIT` and a quarter of its window, never less than Pi Durable's
 * default.
 */
export function summaryReserve(model: ReserveModel): number {
    const fallback = DEFAULT_COMPACTION_POLICY.reserveTokens;
    const output = model.maxTokens > 0 ? Math.ceil(model.maxTokens / 0.8) : RESERVE_LIMIT;
    const quarter = model.contextWindow > 0 ? Math.floor(model.contextWindow / 4) : fallback;

    return Math.max(fallback, Math.min(output, RESERVE_LIMIT, quarter));
}

/** Read without throwing: a value Pi refuses leaves Pi Durable's own in its place. */
const safe = <T>(read: () => T): T | undefined => {
    try {
        return read();
    } catch {
        return undefined;
    }
};

/**
 * What Pi Durable compacts by: Pi's general values, and for every model Pi knows an entry of its own, with Pi's own
 * values for that model and room for its summary where Pi's settings set no reserve.
 */
export function compactionSettings(settings: SettingsManager, models: () => Iterable<ReserveModel>): CompactionSettings {
    const general: Partial<CompactionPolicy> = safe(() => settings.getCompactionSettings()) ?? {};
    const own = safe(() => settings.getSettings().compaction);

    return own?.reserveTokens !== undefined ? general : withModels(settings, general, own, safe(() => [...models()]) ?? []);
}

/**
 * `compactionSettings` for a reader called many times a commit: the same object back while Pi's general values, its
 * own `compaction` settings and the model list (the same array, of the same length) stay the same; worked out again
 * when any of them changes.
 */
export function compactionReader(settings: SettingsManager, models: () => readonly ReserveModel[]): () => CompactionSettings {
    let last: { key: string; list: readonly ReserveModel[] | undefined; count: number | undefined; result: CompactionSettings } | undefined;

    return () => {
        const general: Partial<CompactionPolicy> = safe(() => settings.getCompactionSettings()) ?? {};
        const own = safe(() => settings.getSettings().compaction);
        const key = JSON.stringify([general, own ?? null]);
        // A general reserve is the owner's choice for every model: the models are not read then.
        const list = own?.reserveTokens === undefined ? (safe(models) ?? []) : undefined;
        const count = list?.length;

        if (last !== undefined && last.key === key && last.list === list && last.count === count) {
            return last.result;
        }

        const result = list === undefined ? general : withModels(settings, general, own, list);

        last = { key, list, count, result };

        return result;
    };
}

type OwnCompaction = ReturnType<SettingsManager["getSettings"]>["compaction"];

function withModels(settings: SettingsManager, general: Partial<CompactionPolicy>, own: OwnCompaction, models: Iterable<ReserveModel>): CompactionSettings {
    const modelOverrides: Record<string, Partial<CompactionPolicy>> = {};

    for (const model of models) {
        const name = `${model.provider}/${model.id}`;
        const values = safe(() => settings.getCompactionSettings(model));
        const set = own?.modelOverrides?.[name]?.reserveTokens !== undefined;

        modelOverrides[name] = {
            ...(values === undefined ? {} : { keepRecentTokens: values.keepRecentTokens }),
            reserveTokens: set && values !== undefined ? values.reserveTokens : summaryReserve(model),
        };
    }

    return Object.keys(modelOverrides).length === 0 ? general : { ...general, modelOverrides };
}
