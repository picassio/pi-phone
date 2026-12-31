/**
 * Site tools (PP-669, PP-670; the setting `sites.enabled`, off by default): each site the owner added (a pack) has a
 * Chrome and a profile of its own on the machine the owner chose for it (`sites.<id>.machine`; its profile in
 * `~/.pi/mobile/sites/<id>/profile` there, through `sites.<id>.proxy` when set, headless or as a window by
 * `sites.<id>.mode`), apart from Pi's browser: no `browser_*` tool reaches it. In it, Pi learns a tool once
 * (`learn.ts`) and the tool is replayed at each call (`replay.ts`) with no model and no read of the page.
 *
 * - One request at a time per site (its account): the others wait their turn; a stop while waiting leaves the queue.
 * - The owner's rate limit per site (`sites.<id>.minSeconds` between calls, `sites.<id>.perHour` calls an hour): a call
 *   waits for its slot, and one past the hour's count is refused, saying when the next may go.
 * - Signing in: a QR code the site's app scans, on a card (the pack's `signIn.qr`), or its sign-in page in a session's
 *   Browser panel (`signIn.page`), where the owner types; nothing of it goes through Pi.
 * - What the site answers when it refuses (a bot check's code, say) comes back verbatim; what no longer matches the tool
 *   says so with the step, and how the model repairs it from there.
 */
import type { BrowserEngine } from "../browser/pi-browser.ts";
import { type ShowSignIn, SignIns } from "../webauth/login.ts";
import { WebAuthProfiles } from "../webauth/profiles.ts";
import type { AuthState, WebSite } from "../webauth/types.ts";
import { LearnRun, looksSigned, runWords, signerOf, templateOf } from "./learn.ts";
import { onSite, replay, siteJson } from "./replay.ts";
import { fillText, fillUrl, parseTool, readPath, requireOnSite } from "./spec.ts";
import type { SiteStore } from "./store.ts";
import type { Job, Jobs } from "../jobs.ts";
import { type ApiRequest, type SiteEffect, SiteError, type SiteOutput, type SitePack, type SiteParam, type SiteTab, type SiteTool, toolName, type UiRead, type UiStep } from "./types.ts";

/** The folder of a site's browser under its machine's home. */
export const siteDir = (site: string): string => `.pi/mobile/sites/${site}`;
/** The key of a site's browser among the web account profiles' (its sign-in place is `webauth:site-<id>`). */
export const profileKey = (site: string): string => `site-${site}`;

export const DEFAULT_MIN_SECONDS = 3;
export const DEFAULT_PER_HOUR = 120;
const HOUR = 60 * 60_000;
/** The most of a call's answer given back, in characters. */
export const RESULT_MAX = 24_000;

export type SiteLimits = { minSeconds: number; perHour: number };

export type SitesOptions = {
    store: SiteStore;
    /** Learning runs as jobs (`sites.learn`, PP-731): their moves kept, recorded interrupted when a restart cuts one off. */
    jobs: Jobs;
    /** The site's Chrome (a machine's, in `siteDir(id)`); throws when `sites.<id>.machine` names none. */
    engine: (site: string) => BrowserEngine;
    limits: (site: string) => SiteLimits;
    machineName: (site: string) => string;
    show: ShowSignIn;
    placesChanged: () => void;
    log: (line: string) => void;
    hide?: (text: string) => string;
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** Tests: the site's work tab (a fake), and shorter waits. */
    tab?: (site: string) => Promise<SiteTab>;
    waitMs?: number;
    quietMs?: number;
    settleMs?: number;
};

/** A call's answer: what the tool gives, in text, and how long it took. */
export type Called = { text: string; value: unknown; ms: number };

/** What Pi gives to write a tool (`site_tool_save`), from the site's learning run or by itself. */
export type ToolDraft = {
    name: string;
    description: string;
    params?: Record<string, SiteParam>;
    required?: string[];
    effect: SiteEffect;
    mode: "api" | "ui";
    /** API: the run's request by its number. */
    from?: number;
    /** API: the address template, when not from the run. */
    url?: string;
    method?: ApiRequest["method"];
    body?: string;
    contentType?: string;
    signer?: string;
    set?: Record<string, string>;
    drop?: string[];
    output?: SiteOutput;
    /** UI: the steps (the run's own when left out), and how the result is read. */
    steps?: UiStep[];
    read?: UiRead;
};

const sleeping = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
        if (signal?.aborted === true) {
            reject(signal.reason instanceof Error ? signal.reason : new Error("Stopped."));
            return;
        }

        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", stop);
            resolve();
        }, ms);
        const stop = () => {
            clearTimeout(timer);
            reject(signal?.reason instanceof Error ? signal.reason : new Error("Stopped."));
        };

        signal?.addEventListener("abort", stop, { once: true });
    });

const reason = (signal: AbortSignal | undefined) => (signal?.reason instanceof Error ? signal.reason : new Error("Stopped."));

/** A pack as the web account sign-in needs it. */
const asWebSite = (pack: SitePack, page: string): WebSite => ({
    id: profileKey(pack.id),
    name: pack.name,
    loginUrl: page,
    models: () => [],
    check: () => Promise.reject(new Error("A site checks its sign-in in its own work tab.")),
    chat: async function* () {
        throw new Error("A site is no chat provider.");
    },
});

export class Sites {
    readonly #options: SitesOptions;
    readonly profiles: WebAuthProfiles;
    readonly signIns: SignIns;
    readonly #lanes = new Map<string, Promise<void>>();
    readonly #calls = new Map<string, number[]>();
    readonly #runs = new Map<string, LearnRun>();
    /** Each open run's job: a line per move. */
    readonly #learnJobs = new Map<string, Job>();
    /** Each pack signer's state between calls (`<site>/<signer>`), in memory only. */
    readonly #signerStates = new Map<string, Record<string, unknown>>();
    readonly #now: () => number;
    readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

    constructor(options: SitesOptions) {
        this.#options = options;
        this.#now = options.now ?? Date.now;
        this.#sleep = options.sleep ?? sleeping;
        this.profiles = new WebAuthProfiles((key) => options.engine(key.replace(/^site-/, "")));
        this.signIns = new SignIns(this.profiles, options.show, options.placesChanged);
    }

    get store(): SiteStore {
        return this.#options.store;
    }

    async #tab(site: string): Promise<SiteTab> {
        return this.#options.tab === undefined ? this.profiles.workTab(profileKey(site)) : this.#options.tab(site);
    }

    /** `work` in the site's turn: one at a time per site; a stop while waiting leaves the queue. */
    async #turn<T>(site: string, work: () => Promise<T>, signal?: AbortSignal, duringSignIn = false): Promise<T> {
        if (signal?.aborted === true) {
            throw reason(signal);
        }

        const before = this.#lanes.get(site) ?? Promise.resolve();
        let release!: () => void;
        const mine = new Promise<void>((resolve) => (release = resolve));

        this.#lanes.set(site, before.then(() => mine));

        try {
            await new Promise<void>((resolve, reject) => {
                const stop = () => reject(reason(signal));

                signal?.addEventListener("abort", stop, { once: true });
                void before.then(() => {
                    signal?.removeEventListener("abort", stop);
                    resolve();
                });
            });
        } catch (error) {
            void before.then(release);

            throw error;
        }

        try {
            if (!duringSignIn && this.signIns.isOpen(profileKey(site))) {
                throw new SiteError("signin", `${this.store.need(site).name}'s sign-in is open in a Browser panel: finish it first (site_sign_in way=done).`);
            }

            return await work();
        } finally {
            release();
        }
    }

    /** The owner's rate limit: wait for the slot after the last call; past the hour's count, refused. */
    async #gate(site: string, signal?: AbortSignal): Promise<void> {
        const limits = this.#options.limits(site);
        const now = this.#now();
        const recent = (this.#calls.get(site) ?? []).filter((at) => now - at < HOUR);

        if (recent.length >= limits.perHour) {
            const next = new Date(recent[0]! + HOUR);

            throw new SiteError("limit", `${this.store.need(site).name} had ${recent.length} calls in the last hour, the most sites.${site}.perHour allows: the next may go at ${next.toISOString()}.`);
        }

        const last = recent.at(-1);
        const wait = last === undefined ? 0 : last + limits.minSeconds * 1000 - now;

        if (wait > 0) {
            await this.#sleep(wait, signal);
        }

        recent.push(this.#now());
        this.#calls.set(site, recent);
    }

    /** One call of a tool that is on: replayed, no model. A broken step says how to repair it. */
    async call(site: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Called> {
        const stored = this.store.needTool(site, name);

        if (!stored.enabled) {
            throw new SiteError("setup", `${toolName(site, name)} is off: the owner turns it on (site_tool_set action=on).`);
        }

        return this.#replayTurn(stored.tool, stored.current, args, signal);
    }

    /** A draft run once before its card (`site_tool_save` try): as a call, in the site's turn and rate. */
    async tryTool(tool: SiteTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<Called> {
        return this.#replayTurn(tool, 0, args, signal);
    }

    async #replayTurn(tool: SiteTool, version: number, args: Record<string, unknown>, signal?: AbortSignal): Promise<Called> {
        const site = tool.site;
        const name = tool.name;
        const pack = this.store.need(site);

        return this.#turn(
            site,
            async () => {
                await this.#gate(site, signal);

                const started = this.#now();
                const tab = await this.#tab(site);

                try {
                    const value = await replay(tool, args, {
                        tab,
                        pack,
                        signerStates: this.#signerStates,
                        now: this.#now,
                        sleep: this.#sleep,
                        ...(signal === undefined ? {} : { signal }),
                        ...(this.#options.waitMs === undefined ? {} : { waitMs: this.#options.waitMs }),
                    });
                    const ms = this.#now() - started;
                    const json = JSON.stringify(value);
                    const text = json.length > RESULT_MAX ? `${json.slice(0, RESULT_MAX)}… (cut at ${RESULT_MAX} of ${json.length} characters: a smaller limit gives it whole)` : json;

                    this.#options.log(`sites: ${toolName(site, name)} ${version === 0 ? "draft" : `v${version}`} replayed in ${ms} ms`);

                    return { text, value, ms };
                } catch (error) {
                    if (error instanceof SiteError && error.kind === "broken" && version > 0) {
                        throw new SiteError("broken", `${error.message}\n${await this.#repairWords(tab, pack, tool, version, args, error.step ?? 1)}`, error.step);
                    }

                    throw error;
                }
            },
            signal,
        );
    }

    /** How the model repairs a broken tool from the step that broke; for a UI tool, a run starts there. */
    async #repairWords(tab: SiteTab, pack: SitePack, tool: SiteTool, version: number, args: Record<string, unknown>, step: number): Promise<string> {
        const inputs = Object.fromEntries(Object.entries(args).map(([key, value]) => [key, String(value)]));
        const saving = `then site_tool_save site=${pack.id} name=${tool.name} (version ${version + 1}; the owner approves its diff on a card).`;

        if (tool.mode === "ui") {
            const values = Object.fromEntries(Object.entries(args).map(([key, value]) => [key, value as string | number | boolean]));
            const done = tool.steps.slice(0, step - 1).map((each): UiStep => (each.do === "open" ? { do: "open", url: fillUrl(each.url, values) } : each.do === "type" ? { ...each, text: fillText(each.text, values) } : each));

            void this.#endRun(pack.id, "replaced by a repair");

            const run = new LearnRun(tab, pack, inputs, this.#deps(), done);

            const recorder = await run.start().then(
                () => "the recorder on",
                (error: unknown) => `the recorder off (${error instanceof Error ? error.message : String(error)}; site_learn op=here starts a run with it)`,
            );

            this.#beginRun(pack.id, run, `repair of ${tool.name} from step ${step}`);

            return `Repair: ${pack.name}'s tab stays where step ${step} broke, ${step === 1 ? "no step done before it" : step === 2 ? "step 1 done" : `steps 1 to ${step - 1} done`} and ${recorder}. Go on from there with site_learn site=${pack.id} op=act (op=view shows the page), ${saving}`;
        }

        const page = tool.page === undefined ? undefined : (() => {
            try {
                return fillUrl(tool.page!, Object.fromEntries(Object.entries(args).map(([key, value]) => [key, value as string | number | boolean])));
            } catch {
                return tool.page;
            }
        })();

        return `Repair: learn it again from ${page === undefined ? "the page that does it" : page}: site_learn site=${pack.id} op=open url=${page ?? "<that page>"} inputs=${JSON.stringify(inputs)}, pick its request, ${saving}`;
    }

    #deps() {
        return {
            now: this.#now,
            sleep: this.#sleep,
            ...(this.#options.hide === undefined ? {} : { hide: this.#options.hide }),
            ...(this.#options.quietMs === undefined ? {} : { quietMs: this.#options.quietMs }),
            ...(this.#options.settleMs === undefined ? {} : { settleMs: this.#options.settleMs }),
        };
    }

    /** Start a learning run: open `url` (on the site) with the recorder on, or `here` where the tab is. */
    async learnStart(site: string, start: { url: string } | { here: true }, inputs: Record<string, string>, signal?: AbortSignal): Promise<string> {
        const pack = this.store.need(site);

        if ("url" in start) {
            requireOnSite(start.url, pack, "url");
        }

        return this.#turn(
            site,
            async () => {
                const tab = await this.#tab(site);

                void this.#endRun(site, "replaced by a new run");

                const run = new LearnRun(tab, pack, inputs, this.#deps());

                await run.start();
                this.#beginRun(site, run, "url" in start ? "open" : "here");

                if ("url" in start) {
                    await this.#move(site, run, { do: "open", url: start.url });
                }

                return runWords(run);
            },
            signal,
        );
    }

    #run(site: string): LearnRun {
        const run = this.#runs.get(site);

        if (run === undefined) {
            // One a restart cut off (PP-731) says so once, with its moves.
            const cut = this.#options.jobs.list({ kind: "sites.learn", key: site, phase: "interrupted" }).find((record) => record.told === undefined);

            if (cut !== undefined) {
                this.#options.jobs.told(cut.id);

                const moves = cut.output.text.trim();

                throw new SiteError("setup", `The learning run of ${site} was cut off when pi-phone restarted${moves === "" ? "" : `; its moves were:\n${moves}\n`}. Start one again with site_learn op=open.`);
            }

            throw new SiteError("setup", `No learning run of ${site} is open: start one with site_learn op=open.`);
        }

        return run;
    }

    /** A run opens as a job: the steps it starts with (a repair's) are its first lines. */
    #beginRun(site: string, run: LearnRun, how: string): void {
        const job = this.#options.jobs.start("sites.learn", { label: `Learn a tool of ${site} (${how})`, args: { site, inputs: run.inputs, how }, key: site });

        for (const step of run.steps) {
            job.write(`${this.#stepLine(step)}\n`);
        }

        job.say(`${run.steps.length} steps`);
        this.#runs.set(site, run);
        this.#learnJobs.set(site, job);
    }

    /** One move of a run, with its line in the run's job (and why it failed, when it did). */
    async #move(site: string, run: LearnRun, step: UiStep): Promise<void> {
        const job = this.#learnJobs.get(site);

        try {
            await run.act(step);
            job?.write(`${this.#stepLine(step)}\n`);
        } catch (error) {
            job?.write(`${this.#stepLine(step)}: failed (${error instanceof Error ? error.message : String(error)})\n`);

            throw error;
        } finally {
            job?.say(`${run.steps.length} steps`);
        }
    }

    #stepLine(step: UiStep): string {
        const control = (each: { role?: string; name: string }) => `${each.role ?? "control"} ${JSON.stringify(each.name)}`;
        const line =
            step.do === "open"
                ? `open ${step.url}`
                : step.do === "click"
                  ? `click ${control(step)}`
                  : step.do === "type"
                    ? `type ${JSON.stringify(step.text)} into ${control(step)}`
                    : step.do === "press"
                      ? `press ${step.key}`
                      : `wait${step.text === undefined ? "" : ` for ${JSON.stringify(step.text)}`}${step.selector === undefined ? "" : ` for ${step.selector}`}${step.ms === undefined ? "" : ` ${step.ms} ms`}`;

        return this.#options.hide === undefined ? line : this.#options.hide(line);
    }

    /** A run ends: its recorder goes, and its job ends with its steps (`interrupted` when the server stops under it). */
    #endRun(site: string, why: string, interrupted = false): Promise<void> {
        const run = this.#runs.get(site);
        const job = this.#learnJobs.get(site);

        run?.dispose();
        this.#runs.delete(site);
        this.#learnJobs.delete(site);

        // A job's end catches its own write errors: nothing waits on it but the server's stop.
        return job === undefined ? Promise.resolve() : interrupted ? job.interrupt() : job.finish({ steps: run?.steps.length ?? 0 }, why);
    }

    async learnAct(site: string, step: UiStep, signal?: AbortSignal): Promise<string> {
        const run = this.#run(site);

        return this.#turn(
            site,
            async () => {
                await this.#move(site, run, step);

                return runWords(run);
            },
            signal,
        );
    }

    async learnView(site: string): Promise<string> {
        return runWords(this.#run(site));
    }

    async learnBody(site: string, seq: number, max: number): Promise<string> {
        return this.#run(site).body(seq, max);
    }

    /** Where the run's page's own code holds `text`: for Pi to write the pack a signer as the page computes it. */
    async learnCode(site: string, text: string, signal?: AbortSignal): Promise<string> {
        const run = this.#run(site);

        if (text.trim().length < 2) {
            throw new SiteError("setup", "code needs text: a name or part of the page's code to find (2 characters at least).");
        }

        return this.#turn(site, () => run.code(text.trim()), signal);
    }

    /** A pack changed (saved, undone): its signers' states start again. */
    packChanged(site: string): void {
        for (const key of [...this.#signerStates.keys()]) {
            if (key.startsWith(`${site}/`)) {
                this.#signerStates.delete(key);
            }
        }
    }

    learnStop(site: string): string {
        const run = this.#runs.get(site);

        if (run === undefined) {
            return `No learning run of ${site} was open.`;
        }

        void this.#endRun(site, "stopped");

        return `${site}'s learning run stopped: the recorder is off in its tab.`;
    }

    /** A tool from Pi's draft and the site's run, checked whole (`parseTool`); nothing is saved here. */
    draft(site: string, draft: ToolDraft): SiteTool {
        const pack = this.store.need(site);
        const run = this.#runs.get(site);
        const base = {
            site,
            name: draft.name,
            description: draft.description,
            params: draft.params ?? {},
            required: draft.required ?? [],
            effect: draft.effect,
            ...(run?.page === undefined ? {} : { page: run.page }),
        };

        if (draft.mode === "api") {
            let request: ApiRequest;

            if (draft.from !== undefined) {
                if (run === undefined) {
                    throw new SiteError("setup", `from=${draft.from} is a request of a learning run, and none of ${site} is open: start one with site_learn op=open.`);
                }

                const entry = run.entry(draft.from);

                if (entry === undefined) {
                    throw new SiteError("setup", `The learning run has no request ${draft.from}.`);
                }

                const signer = draft.signer === undefined ? signerOf(pack, entry.url) : (pack.signers ?? []).find((each) => each.id === draft.signer);
                const signerId = draft.signer ?? signer?.id;

                if (signer === undefined && draft.signer === undefined) {
                    const left = looksSigned(entry.url).filter((name) => !(draft.drop ?? []).includes(name) && !(name in (draft.set ?? {})));

                    if (left.length > 0) {
                        throw new SiteError(
                            "setup",
                            `Request ${draft.from} looks signed (${left.join(", ")}): sent again, its old signature would be refused, and ${pack.name}'s pack has no signer that writes ${left.length === 1 ? "it" : "them"}. Write one as the page computes it: site_learn site=${site} op=code text=${left[0]} shows the page's code; then site_pack_save the pack with signers: [{id, adds: ${JSON.stringify(left)}, script}] (shown whole on the owner's card), and save this tool with signer=<its id>. If the site takes the request without ${left.length === 1 ? "it" : "them"}, drop ${left.length === 1 ? "it" : "them"} (drop).`,
                        );
                    }
                }

                if (entry.postData === true && draft.body === undefined) {
                    throw new SiteError("setup", `Request ${draft.from} sent a body, which the recorder does not keep: give it as body (a template).`);
                }

                request = {
                    method: draft.method ?? (entry.method as ApiRequest["method"]),
                    url: templateOf(entry.url, run.inputs, { ...(signer === undefined ? {} : { signer }), ...(draft.set === undefined ? {} : { set: draft.set }), ...(draft.drop === undefined ? {} : { drop: draft.drop }) }),
                    ...(signerId === undefined ? {} : { signer: signerId }),
                };
            } else if (draft.url !== undefined) {
                request = { method: draft.method ?? "GET", url: draft.url, ...(draft.signer === undefined ? {} : { signer: draft.signer }) };
            } else {
                throw new SiteError("setup", "An API tool comes from a learning run's request (from) or an address template (url).");
            }

            if (draft.body !== undefined) {
                request.body = draft.body;
            }

            if (draft.contentType !== undefined) {
                request.contentType = draft.contentType;
            }

            return parseTool({ ...base, mode: "api", request, ...(draft.output === undefined ? {} : { output: draft.output }) }, pack);
        }

        if (draft.read === undefined) {
            throw new SiteError("setup", "A UI tool needs read: {list, fields}: how its result is read off the page.");
        }

        const steps = draft.steps ?? run?.templatedSteps();

        if (steps === undefined || steps.length === 0) {
            throw new SiteError("setup", "A UI tool needs steps: give them, or learn them with site_learn first.");
        }

        return parseTool({ ...base, mode: "ui", steps, read: draft.read }, pack);
    }

    /** The run is done with once its tool is saved. */
    saved(site: string): void {
        void this.#endRun(site, "its tool was saved");
    }

    /** Whether the site's profile is signed in, by its pack's check. */
    async check(site: string, signal?: AbortSignal, duringSignIn = false): Promise<AuthState> {
        const pack = this.store.need(site);
        const check = pack.signedIn;

        if (check === undefined) {
            throw new SiteError("setup", `${pack.name}'s pack has no signed-in check (signedIn).`);
        }

        return this.#turn(
            site,
            async () => {
                const tab = await this.#tab(site);

                await onSite(tab, pack);

                const { answer: _answer, ...plain } = pack;
                const json = await siteJson(tab, plain, { method: "GET", url: check.url }, 1);
                const value = readPath(json, check.path);

                return value === check.equals ? { signedIn: true } : { signedIn: false, why: `${check.url} says ${check.path} is ${JSON.stringify(value)}.` };
            },
            signal,
            duringSignIn,
        );
    }

    /** A QR code to sign in with: its link (for the picture) and key, from the site. */
    async qrStart(site: string, signal?: AbortSignal): Promise<{ link: string; key: string; seconds: number }> {
        const pack = this.store.need(site);
        const qr = pack.signIn?.qr;

        if (qr === undefined) {
            throw new SiteError("setup", `${pack.name} signs in by no QR code${pack.signIn?.page === undefined ? "" : ": its sign-in page opens in the Browser panel (way=page)"}.`);
        }

        return this.#turn(
            site,
            async () => {
                const tab = await this.#tab(site);

                await onSite(tab, pack);

                const json = await siteJson(tab, pack, { method: "GET", url: qr.generate }, 1);
                const link = readPath(json, qr.link);
                const key = readPath(json, qr.key);

                if (typeof link !== "string" || typeof key !== "string" || link === "" || key === "") {
                    throw new SiteError("broken", `${pack.name}'s QR answer has no ${qr.link} or ${qr.key}: ${JSON.stringify(json).slice(0, 300)}`, 1);
                }

                return { link, key, seconds: qr.seconds ?? 180 };
            },
            signal,
        );
    }

    /** The QR code's state now: signed in, still waiting, or ended in the site's words. */
    async qrPoll(site: string, key: string, signal?: AbortSignal): Promise<{ state: "done" } | { state: "waiting"; words: string } | { state: "ended"; words: string }> {
        const pack = this.store.need(site);
        const qr = pack.signIn!.qr!;

        return this.#turn(
            site,
            async () => {
                const tab = await this.#tab(site);
                const json = await siteJson(tab, pack, { method: "GET", url: qr.poll.replace("{key}", encodeURIComponent(key)) }, 1);
                const status = readPath(json, qr.status);
                const words = qr.message === undefined ? "" : String(readPath(json, qr.message) ?? "");
                const is = (list: (number | string)[]) => list.some((each) => String(each) === String(status));

                return is(qr.done) ? { state: "done" } : is(qr.waiting) ? { state: "waiting", words } : { state: "ended", words: `${String(status)}${words === "" ? "" : ` "${words}"`}` };
            },
            signal,
        );
    }

    /** Open the site's sign-in page in session `session`'s Browser panel, for the owner. */
    async signInPage(site: string, session: number): Promise<string> {
        const pack = this.store.need(site);
        const page = pack.signIn?.page;

        if (page === undefined) {
            throw new SiteError("setup", `${pack.name}'s pack has no sign-in page (signIn.page).`);
        }

        const opened = await this.signIns.start(asWebSite(pack, page), session, this.#options.machineName(site));

        return `${opened} The owner signs in there: open that session's Browser panel, tap Take over, and sign in in the page (never in the chat). Then site_sign_in site=${site} way=done.`;
    }

    async signInDone(site: string): Promise<AuthState> {
        return this.signIns.finish(profileKey(site), () => this.check(site, undefined, true));
    }

    /** A site's browser stops (its settings changed, or it was removed): its run and sign-in go; its profile stays. */
    async close(site: string): Promise<void> {
        await this.#endRun(site, "the site's browser stopped");
        await this.signIns.cancel(profileKey(site));
        await this.profiles.close([profileKey(site)]).catch((error: unknown) => this.#options.log(`sites: stopping ${site}'s browser: ${error instanceof Error ? error.message : String(error)}`));
    }

    /** Everything stops: site tools turned off, or (`restarting`) the server stopping, which interrupts the open runs. */
    async stop({ browsers = true, restarting = false }: { browsers?: boolean; restarting?: boolean } = {}): Promise<void> {
        await Promise.all([...this.#runs.keys()].map((site) => this.#endRun(site, "site tools were turned off", restarting)));

        await this.signIns.cancelAll();

        if (browsers) {
            for (const pack of this.store.packs()) {
                await this.profiles.close([profileKey(pack.id)]).catch(() => undefined);
            }
        }
    }

    /** Whether a learning run of the site is open. */
    learning(site: string): boolean {
        return this.#runs.has(site);
    }
}
