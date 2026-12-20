/**
 * The owner's relay for Muse (PP-667): a cloud VM (GCP, by gcloud on a machine the owner names) whose SOCKS5 proxy Muse's
 * Chrome goes through, as Muse refuses video from some countries. It runs only while it is needed: started before a
 * Muse request (when it is not running), its proxy checked until it answers, and stopped once nothing used it for
 * `idleMinutes` (15 by default). When it was started and last used is kept in a file, so a restart of the app still
 * stops it on time.
 *
 * gcloud runs on the machine as the owner set it up there (`muse.relayGcloud`, such as
 * `~/google-cloud-sdk/bin/gcloud --configuration=work`): `compute instances describe|start|stop <instance>
 * --project=<p> --zone=<z>`. The proxy is checked from Muse's machine with curl through it.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { MuseError } from "./site.ts";

export const DEFAULT_IDLE_MINUTES = 15;

/** A relay as the owner set it: where gcloud runs, the VM, and how long it may sit unused. */
export type RelaySpec = { machine: string; gcloud: string; project: string; zone: string; instance: string; idleMinutes: number };

/** A name gcloud takes for a project, a zone or an instance: letters, digits and dashes. */
const NAME = /^[a-z][a-z0-9-]{0,62}$/;

/**
 * `project/zone/instance` (the setting `muse.relay`), read and checked: each a name gcloud takes, as it goes into a
 * shell line.
 */
export function parseRelay(value: string): { project: string; zone: string; instance: string } {
    const parts = value.trim().split("/");

    if (parts.length !== 3 || !parts.every((part) => NAME.test(part))) {
        throw new Error(`Not a relay: ${value}. Give project/zone/instance, such as my-project/asia-southeast1-b/my-relay (lower case letters, digits and dashes).`);
    }

    return { project: parts[0]!, zone: parts[1]!, instance: parts[2]! };
}

/** gcloud as the owner runs it there: its path and flags, no shell's own characters. */
export function checkGcloud(command: string): string {
    if (!/^[A-Za-z0-9_./~=-]+( [A-Za-z0-9_./~=-]+)*$/.test(command.trim())) {
        throw new Error(`Not a gcloud command pi-phone runs: ${command}. Give its path and flags, such as ~/google-cloud-sdk/bin/gcloud --configuration=work.`);
    }

    return command.trim().replace(/^~\//, "$HOME/");
}

/** The shell line that asks gcloud of the VM: `describe` (its status), `start` or `stop`. */
export function gcloudLine(spec: Pick<RelaySpec, "gcloud" | "project" | "zone" | "instance">, action: "describe" | "start" | "stop"): string {
    const where = `${spec.instance} --project=${spec.project} --zone=${spec.zone}`;

    return action === "describe"
        ? `${checkGcloud(spec.gcloud)} compute instances describe ${where} --format='value(status)' 2>&1`
        : `${checkGcloud(spec.gcloud)} compute instances ${action} ${where} --quiet 2>&1`;
}

type Kept = { startedAt?: number; usedAt?: number };

export type RelayOptions = {
    spec: () => RelaySpec | undefined;
    /** Run a shell line on a machine (by name): its exit code and output. */
    run: (machine: string, script: string, timeoutSeconds: number) => Promise<{ code: number; out: string }>;
    /** Whether the proxy answers now (from Muse's machine, through it). */
    proxyUp: () => Promise<boolean>;
    /** Where when it was started and last used is kept (none: memory only). */
    file?: string;
    log: (line: string) => void;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    /** How long the proxy may take to answer after a start (the VM boots and joins the tailnet: ~60 s measured). */
    upMs?: number;
};

export class Relay {
    readonly #options: RelayOptions;
    readonly #now: () => number;
    readonly #sleep: (ms: number) => Promise<void>;
    #kept: Kept = {};
    #timer: NodeJS.Timeout | undefined;
    /** Requests using it now: it is not stopped under them. */
    #using = 0;
    #starting: Promise<void> | undefined;
    /**
     * gcloud stopping the VM now (PP-671): its proxy still answers until the VM is down, so a request that came meanwhile
     * waits for the stop to end, then starts it again, rather than going through a proxy about to go.
     */
    #stopping: Promise<unknown> | undefined;

    constructor(options: RelayOptions) {
        this.#options = options;
        this.#now = options.now ?? Date.now;
        this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

        if (options.file !== undefined) {
            try {
                const kept = JSON.parse(readFileSync(options.file, "utf8")) as Kept;

                this.#kept = { ...(typeof kept.startedAt === "number" ? { startedAt: kept.startedAt } : {}), ...(typeof kept.usedAt === "number" ? { usedAt: kept.usedAt } : {}) };
            } catch {
                // None kept.
            }
        }

        // Started before a restart: stopped when its idle time is up, as it would have been.
        if (this.#kept.startedAt !== undefined) {
            this.#schedule();
        }
    }

    #save(): void {
        if (this.#options.file === undefined) {
            return;
        }

        try {
            writeFileSync(`${this.#options.file}.tmp`, JSON.stringify(this.#kept));
            renameSync(`${this.#options.file}.tmp`, this.#options.file);
        } catch (error) {
            this.#options.log(`muse relay: could not keep its state: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** When it stops by itself (ms since 1970), or undefined when pi-phone did not start it. */
    get stopsAt(): number | undefined {
        const spec = this.#options.spec();

        return spec === undefined || this.#kept.startedAt === undefined ? undefined : (this.#kept.usedAt ?? this.#kept.startedAt) + spec.idleMinutes * 60_000;
    }

    #schedule(): void {
        clearTimeout(this.#timer);
        this.#timer = undefined;

        const at = this.stopsAt;

        if (at === undefined || this.#using > 0) {
            return;
        }

        this.#timer = setTimeout(() => void this.stop("idle").catch((error: unknown) => this.#options.log(`muse relay: ${error instanceof Error ? error.message : String(error)}`)), Math.max(0, at - this.#now()));
        this.#timer.unref?.();
    }

    /** The VM's status as gcloud says it (RUNNING, TERMINATED, STOPPING…). */
    async status(): Promise<string> {
        const spec = this.#need();
        const ran = await this.#options.run(spec.machine, gcloudLine(spec, "describe"), 60);
        const status = ran.out.trim().split("\n").at(-1)?.trim() ?? "";

        if (ran.code !== 0 || !/^[A-Z_]+$/.test(status)) {
            throw new MuseError("relay", `gcloud on ${spec.machine} could not read the relay ${spec.instance}: ${ran.out.trim().slice(-400)}`);
        }

        return status;
    }

    #need(): RelaySpec {
        const spec = this.#options.spec();

        if (spec === undefined) {
            throw new MuseError("setup", "No relay is set (muse.relay).");
        }

        return spec;
    }

    /** Run `work` with the relay up: started first when it is not running, its proxy answering; idle again after. */
    async use<T>(work: () => Promise<T>, progress?: (step: string) => void): Promise<T> {
        if (this.#options.spec() === undefined) {
            return work();
        }

        this.#using++;
        clearTimeout(this.#timer);

        try {
            if (this.#stopping !== undefined) {
                progress?.("the relay is stopping: waiting to start it again");
                await this.#stopping.catch(() => undefined);
            }

            await this.#up(progress);

            return await work();
        } finally {
            this.#using--;
            this.#kept.usedAt = this.#now();
            this.#save();
            this.#schedule();
        }
    }

    /** Up: the proxy answers, or the VM is started (once, however many ask) and its proxy waited for. */
    async #up(progress?: (step: string) => void): Promise<void> {
        if (await this.#options.proxyUp().catch(() => false)) {
            // Running, whoever started it: pi-phone stops it when idle from now on.
            this.#kept.startedAt ??= this.#now();

            return;
        }

        this.#starting ??= this.#start(progress).finally(() => (this.#starting = undefined));

        await this.#starting;
    }

    async #start(progress?: (step: string) => void): Promise<void> {
        const spec = this.#need();
        const status = await this.status();

        if (status !== "RUNNING") {
            progress?.(`starting the relay ${spec.instance}`);
            this.#options.log(`muse relay: starting ${spec.instance} (it was ${status})`);

            // A VM still stopping cannot start yet.
            for (let tries = 0; status === "STOPPING" && tries < 30 && (await this.status()) === "STOPPING"; tries++) {
                await this.#sleep(5000);
            }

            const ran = await this.#options.run(spec.machine, gcloudLine(spec, "start"), 300);

            if (ran.code !== 0) {
                throw new MuseError("relay", `gcloud on ${spec.machine} could not start the relay ${spec.instance}: ${ran.out.trim().slice(-400)}`);
            }
        }

        this.#kept.startedAt = this.#now();
        this.#kept.usedAt = this.#now();
        this.#save();
        progress?.("waiting for the relay's proxy");

        const until = this.#now() + (this.#options.upMs ?? 4 * 60_000);

        for (;;) {
            if (await this.#options.proxyUp().catch(() => false)) {
                return;
            }

            if (this.#now() > until) {
                throw new MuseError("relay", `The relay ${spec.instance} is ${status === "RUNNING" ? "running" : "started"}, but its proxy does not answer (muse.proxy) after ${Math.round((this.#options.upMs ?? 240_000) / 1000)} s.`);
            }

            await this.#sleep(5000);
        }
    }

    /** Stop the VM now (`idle`: its time without use is up; `asked`: the owner). Not while a request uses it. */
    async stop(why: "idle" | "asked"): Promise<string> {
        clearTimeout(this.#timer);
        this.#timer = undefined;

        const spec = this.#need();

        if (this.#using > 0) {
            this.#schedule();

            return `The relay ${spec.instance} is in use now: it stops ${spec.idleMinutes} minutes after.`;
        }

        // Kept at once (before any await): a request coming while gcloud stops it sees it.
        const stopping = this.#options.run(spec.machine, gcloudLine(spec, "stop"), 300);

        this.#stopping = stopping;

        let ran: { code: number; out: string };

        try {
            ran = await stopping;
        } finally {
            if (this.#stopping === stopping) {
                this.#stopping = undefined;
            }
        }

        if (ran.code !== 0) {
            // Tried again a minute later, when idle.
            if (why === "idle") {
                this.#timer = setTimeout(() => void this.stop("idle").catch(() => {}), 60_000);
                this.#timer.unref?.();
            }

            throw new MuseError("relay", `gcloud on ${spec.machine} could not stop the relay ${spec.instance}: ${ran.out.trim().slice(-400)}`);
        }

        this.#kept = {};
        this.#save();
        this.#options.log(`muse relay: stopped ${spec.instance} (${why === "idle" ? `${spec.idleMinutes} minutes unused` : "asked"})`);

        return `The relay ${spec.instance} is stopped.`;
    }

    /** Forget its timer (the app stopping): the kept times stop it after a restart. */
    close(): void {
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }
}
