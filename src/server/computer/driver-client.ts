/**
 * The computer-use driver of each machine (PP-691): one program on the computer it operates (badlogic's Windows and
 * macOS drivers, our Linux one), started by pi-env's daemon over the machine's own connection (`openProcess`, plain
 * pipes, as MCP servers' stdio), spoken to in frames (`protocol.ts`). After badlogic/pi-roam-computer-use's
 * `driver-process.ts` and `drivers.ts` (MIT, Copyright (c) 2026 Mario Zechner, commit d4c3ba3; licence in
 * `third_party/pi-roam-computer-use/LICENSE`), on pi-env instead of Pi Roam's API.
 *
 * - `DriverClient`: one running driver. It says hello first (protocol 2, its version, system and pid) or is refused; a
 *   request is answered by its id, with its picture's bytes before the answer; a caller giving up, or no answer in time
 *   (45 s: Windows' driver gives up on a hung app after 40 s), sends `cancel` for it, so it is not begun or stops halfway.
 * - `DriverClients`: at most one per machine, started at its first use and shared. It ends 5 minutes after its last use;
 *   while something keeps it (a control session) it hears `ping` every 2 minutes (a driver ends itself after 10 minutes
 *   of silence), and one that does not answer a ping in 90 s counts as hung and is ended. A driver that ends by itself
 *   (a death) is started again on the next use; a request in flight then fails with why, and is never sent again (an
 *   action may have been done). Three deaths in 5 minutes keep it from starting until the first of them is 5 minutes
 *   old, with the last reason.
 *
 * The driver's stderr is its log: its end goes in the reason a driver ended, nothing else of it is kept.
 */
import { type Connection, openProcess } from "@earendil-works/pi-env";
import { Decoder, type DriverHello, type DriverRequest, encodeJson, jsonBody, KIND, type Message, PROTOCOL } from "./protocol.ts";

/** A program running on a machine: bytes in, bytes out. */
export type Program = {
    write(bytes: Uint8Array): void;
    /** Ends its input: it finishes what it does and ends itself. */
    closeInput(): void;
    /** Ends it at once. */
    kill(): void;
    /** Resolves (its exit code) or rejects once it ended. */
    readonly exited: Promise<unknown>;
};

/** Where a program's output goes. */
export type ProgramOutput = {
    readonly onStdout: (bytes: Uint8Array) => void;
    readonly onStderr: (bytes: Uint8Array) => void;
};

/** How a machine starts its driver: the program and its arguments (no shell), its folder and environment. */
export type DriverCommand = { readonly cwd: string; readonly argv: readonly string[]; readonly env?: Record<string, string> };

/** Starts `command` with pi-env's daemon behind `connection`. */
export async function remoteProgram(connection: Connection, command: DriverCommand, output: ProgramOutput): Promise<Program> {
    const remote = await openProcess(connection, {
        cwd: command.cwd,
        argv: command.argv,
        ...(command.env === undefined ? {} : { env: command.env }),
        onStdout: output.onStdout,
        onStderr: output.onStderr,
    });

    return { write: (bytes) => remote.write(bytes), closeInput: () => remote.closeStdin(), kill: () => remote.close(), exited: remote.exited };
}

/** An answer: its fields, and its picture's bytes where it has one. */
export type DriverAnswer = { readonly fields: Readonly<Record<string, unknown>>; readonly picture?: Uint8Array };

/** A driver's refusal: its `code` (`docs/protocol.md`, "Failure"), its message, and everything else it said. */
export class DriverFailure extends Error {
    readonly code: string;
    readonly fields: Readonly<Record<string, unknown>>;

    constructor(fields: Readonly<Record<string, unknown>>) {
        super(`${String(fields.code ?? "failed")}: ${String(fields.message ?? "the driver gave no reason")}`);
        this.code = String(fields.code ?? "failed");
        this.fields = fields;
    }
}

/** The driver ended (or never started) before it answered: why, in words. */
export class DriverEnded extends Error {}

/** No answer in time: the request was taken back (`cancel`). */
export class DriverTimeout extends Error {}

/** How long a driver may take to say hello: a slow PC takes a while to check its file and start it in the desktop. */
export const HELLO_MS = 60_000;
/** How long an answer may take. */
export const ANSWER_MS = 45_000;
/** How long a driver may take to finish what it does once its input ends. */
const FINISH_MS = 6000;
/** The end of what a driver wrote to its log, for the reason it ended. */
const LOG_MAX = 2000;

export type DriverClientOptions = {
    /** The machine's name, in every reason. */
    name: string;
    helloMs?: number;
    answerMs?: number;
};

type Waiting = {
    readonly request: string;
    picture?: Uint8Array;
    resolve(answer: DriverAnswer): void;
    reject(error: Error): void;
};

/** One running driver. */
export class DriverClient {
    readonly #name: string;
    readonly #answerMs: number;
    readonly #waiting = new Map<number, Waiting>();
    readonly #hello = Promise.withResolvers<DriverHello>();
    readonly #ended = Promise.withResolvers<string>();
    #program: Program | undefined;
    #said: DriverHello | undefined;
    #last = 0;
    #log = "";
    #why: string | undefined;
    #stopped = false;

    private constructor(options: DriverClientOptions) {
        this.#name = options.name;
        this.#answerMs = options.answerMs ?? ANSWER_MS;
    }

    /**
     * Starts a driver with `start` and waits for its hello. Rejects with `DriverEnded` when it started and did not say one
     * in time (or ended, or spoke another protocol); with `start`'s own error when it could not be started at all.
     */
    static async start(start: (output: ProgramOutput) => Promise<Program>, options: DriverClientOptions): Promise<DriverClient> {
        const client = new DriverClient(options);

        client.#hello.promise.catch(() => {});

        const decoder = new Decoder((message) => client.#take(message));

        client.#program = await start({
            onStdout: (bytes) => {
                if (client.#why !== undefined) {
                    return;
                }

                try {
                    decoder.push(bytes);
                } catch (error) {
                    client.#end(`the computer-use driver on ${client.#name} broke its protocol: ${error instanceof Error ? error.message : String(error)}`);
                }
            },
            onStderr: (bytes) => {
                client.#log = (client.#log + Buffer.from(bytes).toString()).slice(-LOG_MAX);
            },
        });

        const exited = (how: unknown) => {
            const log = client.#log.trim().split("\n").at(-1)?.trim();
            const code = typeof how === "number" ? ` (exit ${how})` : how instanceof Error ? ` (${how.message})` : "";

            client.#end(`the computer-use driver on ${client.#name} ended${log ? `: ${log}` : code}`);
        };

        client.#program.exited.then(exited, exited);

        const helloMs = options.helloMs ?? HELLO_MS;
        const timer = setTimeout(() => client.#end(`the computer-use driver on ${client.#name} did not say hello in ${seconds(helloMs)} s`), helloMs);

        try {
            client.#said = await client.#hello.promise;
        } finally {
            clearTimeout(timer);
        }

        return client;
    }

    /** What it said first: its protocol, version, system and pid. */
    get hello(): DriverHello {
        return this.#said!;
    }

    /** Why it ended, once it did. */
    get why(): string | undefined {
        return this.#why;
    }

    /** Whether it ended because it was told to (`close`), not by itself. */
    get stopped(): boolean {
        return this.#stopped;
    }

    /** Resolves with why, once it ended for any reason. */
    get ended(): Promise<string> {
        return this.#ended.promise;
    }

    /** How many requests wait for their answers. */
    get pending(): number {
        return this.#waiting.size;
    }

    /**
     * Asks `request`. Rejects with its `DriverFailure`; with `DriverEnded` once it ended; with `DriverTimeout` after
     * `timeoutMs` (45 s); with the signal's reason when the caller gives up. The last two send `cancel` for it.
     */
    ask(request: DriverRequest, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<DriverAnswer> {
        const { signal } = options;

        if (signal?.aborted === true) {
            return Promise.reject(signal.reason);
        }

        if (this.#why !== undefined) {
            return Promise.reject(new DriverEnded(this.#why));
        }

        const id = this.#next();
        const timeoutMs = options.timeoutMs ?? this.#answerMs;

        return new Promise((resolve, reject) => {
            const settle = (act: () => void) => {
                clearTimeout(timer);
                signal?.removeEventListener("abort", aborted);
                this.#waiting.delete(id);
                act();
            };
            const takeBack = (why: unknown) =>
                settle(() => {
                    this.tell({ do: "cancel", request: id });
                    reject(why);
                });
            const aborted = () => takeBack(signal?.reason);
            const timer = setTimeout(
                () => takeBack(new DriverTimeout(`the computer-use driver on ${this.#name} did not answer ${request.do} in ${seconds(timeoutMs)} s: it was told to stop`)),
                timeoutMs,
            );

            signal?.addEventListener("abort", aborted, { once: true });
            this.#waiting.set(id, {
                request: request.do,
                resolve: (answer) => settle(() => resolve(answer)),
                reject: (error) => settle(() => reject(error)),
            });
            this.#send(id, request);
        });
    }

    /** Asks `ping`; a driver that does not answer in `timeoutMs` is hung, and is ended. */
    async ping(timeoutMs: number): Promise<void> {
        try {
            await this.ask({ do: "ping" }, { timeoutMs });
        } catch (error) {
            if (error instanceof DriverTimeout) {
                this.#end(`the computer-use driver on ${this.#name} did not answer a ping in ${seconds(timeoutMs)} s`);
            }

            throw error;
        }
    }

    /** Tells it `request`, whose answer nobody waits for. */
    tell(request: DriverRequest): void {
        this.#send(this.#next(), request);
    }

    /** Ends it: its input closes (it finishes what it does and ends), and it is killed when it does not end in 6 s. */
    close(): void {
        if (this.#why === undefined) {
            this.#stopped = true;
        }

        this.#end(`the computer-use driver on ${this.#name} was stopped`);
    }

    #next(): number {
        this.#last = this.#last >= 0xffff_ffff ? 1 : this.#last + 1;

        return this.#last;
    }

    #send(id: number, request: DriverRequest): void {
        if (this.#why === undefined) {
            this.#program?.write(encodeJson(KIND.request, id, request));
        }
    }

    #take({ kind, id, body }: Message): void {
        switch (kind) {
            case KIND.hello: {
                if (this.#said !== undefined) {
                    return;
                }

                const hello = jsonBody(body);

                if (hello.protocol !== PROTOCOL) {
                    this.#end(`the computer-use driver on ${this.#name} speaks protocol ${String(hello.protocol)}, pi-phone ${PROTOCOL}`);

                    return;
                }

                if (typeof hello.version !== "string" || typeof hello.system !== "string") {
                    this.#end(`the computer-use driver on ${this.#name} said hello without its version and system`);

                    return;
                }

                this.#hello.resolve({
                    protocol: PROTOCOL,
                    version: hello.version,
                    system: hello.system,
                    ...(typeof hello.pid === "number" ? { pid: hello.pid } : {}),
                });

                return;
            }
            case KIND.answer: {
                const waiting = this.#waiting.get(id);

                waiting?.resolve({ fields: jsonBody(body), ...(waiting.picture === undefined ? {} : { picture: waiting.picture }) });

                return;
            }
            case KIND.failure:
                this.#waiting.get(id)?.reject(new DriverFailure(jsonBody(body)));

                return;
            case KIND.bytes: {
                const waiting = this.#waiting.get(id);

                if (waiting !== undefined) {
                    waiting.picture = body;
                }

                return;
            }
            // The live view's events, video and stills: no stream is opened yet (PP-695).
            default:
                return;
        }
    }

    #end(why: string): void {
        if (this.#why !== undefined) {
            return;
        }

        this.#why = why;

        const error = new DriverEnded(why);

        this.#hello.reject(error);

        for (const waiting of [...this.#waiting.values()]) {
            waiting.reject(error);
        }

        if (this.#program !== undefined) {
            const program = this.#program;
            const timer = setTimeout(() => program.kill(), FINISH_MS);

            timer.unref();
            program.closeInput();

            const over = () => clearTimeout(timer);

            program.exited.then(over, over);
        }

        this.#ended.resolve(why);
    }
}

/** How long a driver runs on without a use. */
export const IDLE_MS = 5 * 60_000;
/** How often a kept driver hears `ping`: a driver ends itself after ten minutes of silence. */
export const PING_MS = 2 * 60_000;
/** How long a ping may take: a request under way (at most 40 s on Windows) goes first. */
export const PING_TIMEOUT_MS = 90_000;
/** This many deaths within `DEATH_WINDOW_MS` keep a machine's driver from starting until the first is that old. */
export const DEATHS_TO_PAUSE = 3;
export const DEATH_WINDOW_MS = 5 * 60_000;

export type DriverClientsOptions = {
    /** The pi-env connection of a machine (`places.processConnection`). */
    connection: (machine: string) => Connection;
    /** How a machine starts its driver (the installed driver's file, PP-690); throws, naming what is missing, when it has none. */
    command: (machine: string, signal?: AbortSignal) => Promise<DriverCommand>;
    /** A machine's name, for reasons. */
    name?: (machine: string) => string;
    idleMs?: number;
    pingMs?: number;
    pingTimeoutMs?: number;
    helloMs?: number;
    answerMs?: number;
    now?: () => number;
    log?: (line: string) => void;
};

/** How a machine's driver ended: `death` when by itself, not told to. */
export type DriverEnd = { readonly machine: string; readonly why: string; readonly death: boolean };

type Machine = {
    starting?: Promise<DriverClient>;
    client?: DriverClient;
    /** Requests under way: the idle time does not end it meanwhile. */
    inFlight: number;
    /** Keeps (control sessions): while there are any it hears pings and does not end for idleness. */
    uses: number;
    idle?: NodeJS.Timeout;
    ping?: NodeJS.Timeout;
    deaths: number[];
    lastDeath?: string;
};

/** Every machine's driver: at most one each, started at its first use, ended after a few minutes without one. */
export class DriverClients {
    readonly #options: DriverClientsOptions;
    readonly #machines = new Map<string, Machine>();
    readonly #listeners = new Set<(end: DriverEnd) => void>();
    readonly #now: () => number;
    readonly #log: (line: string) => void;
    #closed = false;

    constructor(options: DriverClientsOptions) {
        this.#options = options;
        this.#now = options.now ?? Date.now;
        this.#log = options.log ?? (() => {});
    }

    /** Heard when a machine's driver ends: told to, or by itself (a death). */
    onEnd(listener: (end: DriverEnd) => void): () => void {
        this.#listeners.add(listener);

        return () => this.#listeners.delete(listener);
    }

    /** The machine's running driver, started when none runs. A caller giving up stops waiting; the start goes on for others. */
    client(machine: string, signal?: AbortSignal): Promise<DriverClient> {
        if (this.#closed) {
            return Promise.reject(new DriverEnded("pi-phone's computer-use drivers are closed: the server is stopping"));
        }

        const state = this.#machine(machine);

        this.#rest(machine, state);

        if (state.client !== undefined && state.client.why === undefined) {
            return Promise.resolve(state.client);
        }

        if (state.starting === undefined) {
            const recent = state.deaths.filter((at) => at > this.#now() - DEATH_WINDOW_MS);

            if (recent.length >= DEATHS_TO_PAUSE) {
                const seconds = Math.ceil((recent[0]! + DEATH_WINDOW_MS - this.#now()) / 1000);

                return Promise.reject(
                    new DriverEnded(`the computer-use driver on ${this.#name(machine)} ended ${recent.length} times in 5 minutes, the last time: ${state.lastDeath}. It starts again in ${seconds} s.`),
                );
            }

            const starting = this.#start(machine, state);

            state.starting = starting;
            starting.then(
                () => {
                    state.starting = undefined;
                },
                () => {
                    state.starting = undefined;
                },
            );
        }

        return waitFor(state.starting!, signal);
    }

    /** Asks the machine's driver `request`, started when none runs (`DriverClient.ask`). */
    async ask(machine: string, request: DriverRequest, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<DriverAnswer> {
        const state = this.#machine(machine);

        state.inFlight++;

        try {
            const client = await this.client(machine, options.signal);

            return await client.ask(request, options);
        } finally {
            state.inFlight--;
            this.#rest(machine, state);
        }
    }

    /** Keeps the machine's driver running, with a ping every 2 minutes, until the answer is called. */
    keep(machine: string): () => void {
        const state = this.#machine(machine);

        state.uses++;
        this.#rest(machine, state);
        state.ping ??= setInterval(() => void this.#ping(machine, state), this.#options.pingMs ?? PING_MS);
        state.ping.unref();

        let released = false;

        return () => {
            if (released) {
                return;
            }

            released = true;
            state.uses--;

            if (state.uses === 0) {
                clearInterval(state.ping);
                state.ping = undefined;
            }

            this.#rest(machine, state);
        };
    }

    /** What the machine's running driver said first, or undefined when none runs. */
    running(machine: string): DriverHello | undefined {
        const client = this.#machines.get(machine)?.client;

        return client?.why === undefined ? client?.hello : undefined;
    }

    /** Ends the machine's driver (not a death): the next use starts another. */
    stop(machine: string): void {
        const state = this.#machines.get(machine);

        if (state === undefined) {
            return;
        }

        clearTimeout(state.idle);
        state.client?.close();
        void state.starting?.then((client) => client.close(), () => {});
    }

    /** Ends every driver, what starts, and every timer: the server stops. */
    close(): void {
        this.#closed = true;

        for (const [machine, state] of this.#machines) {
            clearInterval(state.ping);
            state.ping = undefined;
            this.stop(machine);
        }
    }

    #machine(machine: string): Machine {
        let state = this.#machines.get(machine);

        if (state === undefined) {
            state = { inFlight: 0, uses: 0, deaths: [] };
            this.#machines.set(machine, state);
        }

        return state;
    }

    #name(machine: string): string {
        return this.#options.name?.(machine) ?? machine;
    }

    /** The time without a use starts over; it runs only while nothing keeps the driver and no request is under way. */
    #rest(machine: string, state: Machine): void {
        clearTimeout(state.idle);
        state.idle = undefined;

        if (state.uses > 0 || state.inFlight > 0 || this.#closed) {
            return;
        }

        state.idle = setTimeout(() => {
            state.idle = undefined;

            if (state.uses === 0 && state.inFlight === 0) {
                this.#log(`computer: the driver on ${this.#name(machine)} ends after ${seconds(this.#options.idleMs ?? IDLE_MS)} s without a use`);
                this.stop(machine);
            }
        }, this.#options.idleMs ?? IDLE_MS);
        state.idle.unref();
    }

    async #ping(machine: string, state: Machine): Promise<void> {
        const client = state.client;

        if (client === undefined || client.why !== undefined) {
            return;
        }

        await client.ping(this.#options.pingTimeoutMs ?? PING_TIMEOUT_MS).catch((error: unknown) => {
            this.#log(`computer: ping to the driver on ${this.#name(machine)} failed: ${error instanceof Error ? error.message : String(error)}`);
        });
    }

    async #start(machine: string, state: Machine): Promise<DriverClient> {
        const name = this.#name(machine);
        const command = await this.#options.command(machine);
        const connection = this.#options.connection(machine);
        const began = this.#now();
        let client: DriverClient;

        try {
            client = await DriverClient.start((output) => remoteProgram(connection, command, output), {
                name,
                ...(this.#options.helloMs === undefined ? {} : { helloMs: this.#options.helloMs }),
                ...(this.#options.answerMs === undefined ? {} : { answerMs: this.#options.answerMs }),
            });
        } catch (error) {
            // It ran and ended before its hello: a death. Not started at all (the connection, the daemon): no death.
            if (error instanceof DriverEnded) {
                this.#died(machine, state, error.message);

                throw error;
            }

            throw new Error(`the computer-use driver on ${name} could not be started: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }

        if (this.#closed) {
            client.close();

            throw new DriverEnded("pi-phone's computer-use drivers are closed: the server is stopping");
        }

        state.client = client;
        this.#log(`computer: the driver on ${name} started in ${this.#now() - began} ms: ${client.hello.version} (${client.hello.system}, pid ${client.hello.pid ?? "?"})`);

        void client.ended.then((why) => {
            if (state.client === client) {
                state.client = undefined;
            }

            if (client.stopped) {
                this.#emit({ machine, why, death: false });
            } else {
                this.#died(machine, state, why);
            }
        });

        return client;
    }

    #died(machine: string, state: Machine, why: string): void {
        const now = this.#now();

        state.deaths = [...state.deaths.filter((at) => at > now - DEATH_WINDOW_MS), now];
        state.lastDeath = why;
        this.#log(`computer: ${why} (${state.deaths.length} in 5 minutes)`);
        this.#emit({ machine, why, death: true });
    }

    #emit(end: DriverEnd): void {
        for (const listener of this.#listeners) {
            listener(end);
        }
    }
}

/** `ms` in seconds, for words: tenths below ten. */
function seconds(ms: number): string {
    return ms < 10_000 ? String(Math.round(ms / 100) / 10) : String(Math.round(ms / 1000));
}

/** `work`, or the signal's reason once the caller gives up. */
function waitFor<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (signal === undefined) {
        return work;
    }

    if (signal.aborted) {
        return Promise.reject(signal.reason);
    }

    return new Promise((resolve, reject) => {
        const aborted = () => reject(signal.reason);

        signal.addEventListener("abort", aborted, { once: true });
        work.then(
            (value) => {
                signal.removeEventListener("abort", aborted);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener("abort", aborted);
                reject(error);
            },
        );
    });
}
