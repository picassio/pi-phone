/**
 * Calls between the server's main thread and the wiki's worker thread (PP-615, `wiki-worker.ts`), both ways, over the
 * worker's message port: a call has an id and a time limit and answers its value or its error; a note is a call nobody
 * waits for (what an embedding cost, the wiki changed, a line for the log). Values go as structured clones, so they are
 * plain data: a function in one fails the call, saying so (DataCloneError).
 */

/** What a port needs: a worker's own or its `parentPort`. */
export interface RpcPort {
    postMessage(message: unknown): void;
    on(event: "message", listener: (message: unknown) => void): unknown;
}

/** An error as it crosses: an `Error` is made of it again on the other side, its stack saying where it was thrown. */
export type WireError = { name: string; message: string; stack?: string; code?: string | number };

type Call = { rpc: "call"; id: number; method: string; args: unknown[] };
type Note = { rpc: "note"; method: string; args: unknown[] };
type Reply = { rpc: "reply"; id: number; value: unknown } | { rpc: "reply"; id: number; error: WireError };

export type Handlers = Record<string, (...args: never[]) => unknown>;

export function toWire(error: unknown): WireError {
    if (error instanceof Error) {
        const code = (error as { code?: unknown }).code;

        return {
            name: error.name,
            message: error.message,
            ...(error.stack === undefined ? {} : { stack: error.stack }),
            ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
        };
    }

    return { name: "Error", message: String(error) };
}

/** The error again, as thrown `where` (the other thread): same name, message and code; its stack is the other thread's. */
export function fromWire(wire: WireError, where: string): Error {
    const error = new Error(wire.message);

    error.name = wire.name;

    if (wire.code !== undefined) {
        (error as Error & { code?: string | number }).code = wire.code;
    }

    error.stack = `${wire.stack ?? `${wire.name}: ${wire.message}`}\n    (thrown in ${where})`;

    return error;
}

export class Rpc {
    readonly #port: RpcPort;
    readonly #handlers: Handlers;
    /** The other side, for errors: "the wiki's worker thread", "the server's main thread". */
    readonly #other: string;
    readonly #pending = new Map<number, { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
    #next = 1;
    /** Told when calls start waiting (none to one) and when none waits any more (`WikiWorker` holds the process open). */
    readonly #busy: ((busy: boolean) => void) | undefined;
    /** Where a note's handler that fails is said (a note has no caller to answer). */
    readonly #noteFailed: (method: string, error: unknown) => void;

    constructor(
        port: RpcPort,
        handlers: Handlers,
        options: { other: string; busy?: (busy: boolean) => void; noteFailed: (method: string, error: unknown) => void },
    ) {
        this.#port = port;
        this.#handlers = handlers;
        this.#other = options.other;
        this.#busy = options.busy;
        this.#noteFailed = options.noteFailed;
        port.on("message", (message) => this.#take(message as Call | Note | Reply));
    }

    /** Call `method` on the other side; rejects with its error, or when it has not answered in `timeoutMs`. */
    call<T>(method: string, args: unknown[], timeoutMs: number): Promise<T> {
        const id = this.#next++;

        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#settle(id)?.reject(new Error(`${this.#other} did not answer ${method} in ${Math.round(timeoutMs / 1000)} s.`));
            }, timeoutMs);

            timer.unref();
            this.#pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject, timer });

            if (this.#pending.size === 1) {
                this.#busy?.(true);
            }

            try {
                this.#port.postMessage({ rpc: "call", id, method, args } satisfies Call);
            } catch (error) {
                this.#settle(id)?.reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    /** Tell the other side, without waiting for it. */
    notify(method: string, args: unknown[]): void {
        this.#port.postMessage({ rpc: "note", method, args } satisfies Note);
    }

    /** Every call still waiting fails with `why` (the other side stopped). */
    failAll(why: (method: string) => Error): void {
        for (const id of [...this.#pending.keys()]) {
            const call = this.#settle(id)!;

            call.reject(why(call.method));
        }
    }

    #settle(id: number) {
        const call = this.#pending.get(id);

        if (call === undefined) {
            return undefined;
        }

        clearTimeout(call.timer);
        this.#pending.delete(id);

        if (this.#pending.size === 0) {
            this.#busy?.(false);
        }

        return call;
    }

    #take(message: Call | Note | Reply): void {
        if (message.rpc === "reply") {
            const call = this.#settle(message.id);

            if (call !== undefined) {
                "error" in message ? call.reject(fromWire(message.error, this.#other)) : call.resolve(message.value);
            }

            return;
        }

        const handler = this.#handlers[message.method] as ((...args: unknown[]) => unknown) | undefined;

        if (message.rpc === "note") {
            try {
                if (handler === undefined) {
                    throw new Error(`No handler for the note ${message.method}.`);
                }

                void Promise.resolve(handler(...message.args)).catch((error: unknown) => this.#noteFailed(message.method, error));
            } catch (error) {
                this.#noteFailed(message.method, error);
            }

            return;
        }

        const reply = (answer: { value: unknown } | { error: WireError }) => {
            try {
                this.#port.postMessage({ rpc: "reply", id: message.id, ...answer } as Reply);
            } catch (error) {
                // A value that cannot be cloned (a function in it): the call fails, saying why.
                this.#port.postMessage({ rpc: "reply", id: message.id, error: toWire(error) } satisfies Reply);
            }
        };

        if (handler === undefined) {
            reply({ error: toWire(new Error(`${message.method} is not a call this thread answers.`)) });

            return;
        }

        Promise.resolve()
            .then(() => handler(...message.args))
            .then(
                (value) => reply({ value }),
                (error: unknown) => reply({ error: toWire(error) }),
            );
    }
}
