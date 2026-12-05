/**
 * The quiet limit of commands (PP-569, from pi-pocket #329 by Tanner Middleton): a command that prints nothing for so
 * long is stopped, with the processes it started, and its call ends as timed out with what it printed. A command that
 * keeps printing (a long build) runs on. A call that gives its own `timeout` has that limit instead. The owner sets the
 * limit (`ConfigStore.commandQuietMinutes`, setting `machines.commandQuiet`, Menu › Machines); 0 turns it off.
 */
import { withCancel } from "@earendil-works/chord/context";
import { ExecutionError, type ExecutionEnv } from "@earendil-works/pi-durable/env";

/** The default quiet limit: long enough for a slow step of a build, short enough to free a stuck session. */
export const DEFAULT_QUIET_MINUTES = 15;

/** The limits the owner picks from, in minutes; 0: none. */
export const QUIET_CHOICES = [0, 5, 15, 30, 60, 120] as const;

/** What a command stopped for its quiet limit says, after what it printed. */
export function quietMessage(ms: number): string {
    const minutes = Math.round(ms / 60_000);
    const span = minutes >= 1 ? `${minutes} min` : `${Math.round(ms / 1000)} s`;

    return `Command timed out: it printed nothing for ${span}, so pi-phone stopped it and the processes it started. The output above is all it printed. For a long job that prints little, pass timeout (seconds).`;
}

/** `base`, with the quiet limit `quietMs()` (read at each command; 0 or less: none) on every command it runs. */
export function withQuietLimit(base: ExecutionEnv, quietMs: () => number): ExecutionEnv {
    const exec: ExecutionEnv["exec"] = async (command, options, context) => {
        const limit = quietMs();

        if (options?.timeout !== undefined || !(limit > 0)) {
            return await base.exec(command, options, context);
        }

        const { context: inner, cancel } = withCancel(context);
        // A monotonic clock: a step of the wall clock, or a phone that wakes from sleep, is no quiet time.
        let last = performance.now();
        let quiet = false;
        const look = setInterval(
            () => {
                if (performance.now() - last >= limit) {
                    quiet = true;
                    cancel(new Error("quiet"));
                }
            },
            Math.max(50, Math.min(limit / 4, 15_000)),
        );

        look.unref?.();

        try {
            const result = await base.exec(
                command,
                {
                    ...options,
                    onOutput: (...args: Parameters<NonNullable<NonNullable<typeof options>["onOutput"]>>) => {
                        last = performance.now();
                        options?.onOutput?.(...args);
                    },
                },
                inner,
            );

            if (!quiet || result.ok || context.abortSignal?.aborted === true) {
                return result;
            }

            const error = new ExecutionError("unknown", quietMessage(limit));

            if (result.error.spillPath !== undefined) {
                error.spillPath = result.error.spillPath;
            }

            return { ok: false, error } as typeof result;
        } finally {
            clearInterval(look);
        }
    };

    return new Proxy(base, {
        get(target, property) {
            if (property === "exec") {
                return exec;
            }

            const value = Reflect.get(target, property, target) as unknown;

            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
    });
}
