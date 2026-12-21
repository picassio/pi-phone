/**
 * Learning a site tool once (PP-670): Pi does the task one time in the site's own work tab, with the network recorder
 * on (PP-635's `NetworkRecorder`, the one browser_network reads), and the tool is written from that run.
 *
 * - A run opens a page of the site (an example of what the tool will ask, such as a search for "原神") and may act on its
 *   controls by role and name. After each move it says what the page shows (its controls) and the site's own API
 *   requests so far: each XHR or fetch on the site's origins that answered JSON, with the shape of its answer, the
 *   run's example inputs found in it, and the pack's signer whose names it carries; or, when none does, the names that
 *   look like a signature (a hash, a time), for Pi to write the pack a signer from the page's own code (`code`).
 * - API mode is written from one of those requests: its address as the recorder kept it (sensitive values masked, so
 *   no credential reaches a tool), each example input in it made a parameter, a signer's names left for the signer to
 *   write at each call. A masked or cut value the tool would need is refused, by name: drop it or set it.
 * - UI mode is written from the run's own steps (the example inputs made parameters), with a read the model gives.
 * - Repair: a UI tool that broke at a step leaves the tab there, and a run starts "here" with the steps before it done,
 *   so the model goes on from the step that broke; an API tool learns again from the page it was taught on.
 */
import { API_TYPES, BODY_MAX, NetworkRecorder, type NetworkEntry } from "../browser/network-recorder.ts";
import { controlsScript, findScript, waitScript } from "./page.ts";
import { onOrigins, placeholders, requireOnSite } from "./spec.ts";
import { type PackSigner, SiteError, type SitePack, type SiteTab, type UiStep } from "./types.ts";

/** Quiet this long (no new request), a page counts as settled after a move. */
export const QUIET_MS = 1500;
/** The longest a move waits to settle. */
export const SETTLE_MS = 12_000;
const CONTROLS_MAX = 40;
const SHAPE_MAX = 900;

export type Candidate = {
    seq: number;
    method: string;
    /** As the recorder keeps it: sensitive values masked. */
    url: string;
    status: number;
    size: number;
    /** The answer's shape, with short examples. */
    shape: string;
    /** The run's example inputs found in its address, by name. */
    inputs: string[];
    signer?: string;
    /** With no signer of the pack's: the names that look like a signature, and the time it was made at. */
    signed?: string[];
    postData?: boolean;
};

/** The most of the page's code `code` gives, in characters, and around each place it finds. */
export const CODE_MAX = 8000;
const CODE_AROUND = 360;

export type LearnDeps = {
    now: () => number;
    sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    hide?: (text: string) => string;
    quietMs?: number;
    settleMs?: number;
};

/** A value's shape for the model: names and types, lists with their length and first item, texts as short examples. */
export function shapeOf(value: unknown, depth = 4): string {
    if (value === null) {
        return "null";
    }

    if (typeof value === "string") {
        return JSON.stringify(value.length > 24 ? `${value.slice(0, 23)}…` : value);
    }

    if (typeof value !== "object") {
        return typeof value === "number" ? String(value) : typeof value;
    }

    if (Array.isArray(value)) {
        return value.length === 0 ? "[]" : depth <= 0 ? `[${value.length} items]` : `[${value.length} × ${shapeOf(value[0], depth - 1)}]`;
    }

    if (depth <= 0) {
        return "{…}";
    }

    const keys = Object.keys(value);
    const shown = keys.slice(0, 25).map((key) => `${key}: ${shapeOf((value as Record<string, unknown>)[key], depth - 1)}`);

    return `{${shown.join(", ")}${keys.length > 25 ? `, … ${keys.length - 25} more` : ""}}`;
}

const decode = (text: string): string => {
    try {
        return decodeURIComponent(text.replace(/\+/g, " "));
    } catch {
        return text;
    }
};

/** The query of a recorded address as [name, raw value] pairs (values as the recorder wrote them). */
function queryPairs(url: string): [string, string][] {
    const query = url.split("?")[1] ?? "";

    return query
        .split("&")
        .filter((part) => part !== "")
        .map((part) => {
            const [name, value = ""] = part.split(/=(.*)/s, 2) as [string, string?];

            return [decode(name), value];
        });
}

const unusable = (raw: string) => raw === "[masked]" || raw.endsWith("…");

const SIGNATURE_NAME = /sign|^sig$|^_?sig_|rid$|^hash$|^hmac$|bogus|^mstoken$|checksum|^nonce$/i;
const TIME_NAME = /^(?:w?ts|_?t|_|timestamp|time|stamp)$/i;

/**
 * The query names of a recorded address that look like a signature the page made for this request: a name such
 * sites sign with whose value is masked or a hex digest, and with one, a name holding the time (10 or 13 digits).
 */
export function looksSigned(url: string): string[] {
    const pairs = queryPairs(url);
    const hashes = pairs.filter(([name, raw]) => SIGNATURE_NAME.test(name) && (raw === "[masked]" || /^[0-9a-f]{16,64}$/i.test(decode(raw)))).map(([name]) => name);

    if (hashes.length === 0) {
        return [];
    }

    const times = pairs.filter(([name, raw]) => TIME_NAME.test(name) && /^\d{10}(?:\d{3})?$/.test(decode(raw))).map(([name]) => name);

    return [...hashes, ...times];
}

/** Which of `inputs` (example values by name) a recorded address holds: a whole query value or a path part. */
export function inputsIn(url: string, inputs: Record<string, string>): string[] {
    const values = queryPairs(url).map(([, raw]) => decode(raw).toLowerCase());
    const path = (url.split("?")[0] ?? "").split("/").map((part) => decode(part).toLowerCase());

    return Object.entries(inputs)
        .filter(([, example]) => example !== "" && (values.includes(example.toLowerCase()) || path.includes(example.toLowerCase())))
        .map(([name]) => name);
}

/**
 * An API tool's address template from a recorded address: each example input a parameter, a signer's names out (it
 * writes them at each call), `set` names given their template, `drop` names left out. A masked or cut value still in it
 * is refused, by name.
 */
export function templateOf(url: string, inputs: Record<string, string>, options: { signer?: PackSigner; set?: Record<string, string>; drop?: readonly string[] } = {}): string {
    const [head = ""] = url.split("?");
    const byValue = new Map(Object.entries(inputs).map(([name, example]) => [example.toLowerCase(), name]));
    const path = head
        .split("/")
        .map((part, index) => {
            const name = index < 3 ? undefined : byValue.get(decode(part).toLowerCase());

            if (name === undefined && part === "[masked]") {
                throw new SiteError("setup", "The recorded request has a masked part in its path (a token): the tool cannot send it. Pick another request.");
            }

            return name === undefined ? part : `{${name}}`;
        })
        .join("/");
    const adds = new Set(options.signer?.adds ?? []);
    const drop = new Set(options.drop ?? []);
    const set = options.set ?? {};
    const problems: string[] = [];
    const parts: string[] = [];
    const seen = new Set<string>();

    for (const [name, raw] of queryPairs(url)) {
        seen.add(name);

        if (adds.has(name) || drop.has(name)) {
            continue;
        }

        if (name in set) {
            parts.push(`${encodeURIComponent(name)}=${set[name]}`);
            continue;
        }

        const input = byValue.get(decode(raw).toLowerCase());

        if (input !== undefined && raw !== "") {
            parts.push(`${encodeURIComponent(name)}={${input}}`);
            continue;
        }

        if (unusable(raw)) {
            problems.push(name);
            continue;
        }

        parts.push(raw === "" ? encodeURIComponent(name) : `${encodeURIComponent(name)}=${raw}`);
    }

    for (const [name, template] of Object.entries(set)) {
        if (!seen.has(name)) {
            parts.push(`${encodeURIComponent(name)}=${template}`);
        }
    }

    if (problems.length > 0) {
        throw new SiteError(
            "setup",
            `The recorded request's ${problems.join(", ")} ${problems.length === 1 ? "is" : "are"} masked or cut (the recorder keeps no credential), so the tool cannot send ${problems.length === 1 ? "it" : "them"}: drop ${problems.length === 1 ? "it" : "them"} (drop), set ${problems.length === 1 ? "it" : "them"} (set: {"name": "value or {param}"}), or use a signer that writes ${problems.length === 1 ? "it" : "them"}.`,
        );
    }

    return parts.length === 0 ? path : `${path}?${parts.join("&")}`;
}

/** A run's step with its example inputs made parameters: a typed text equal to one, an address holding one. */
export function templatedStep(step: UiStep, inputs: Record<string, string>): UiStep {
    if (step.do === "type") {
        const name = Object.entries(inputs).find(([, example]) => example === step.text)?.[0];

        return name === undefined ? step : { ...step, text: `{${name}}` };
    }

    if (step.do === "open") {
        return { do: "open", url: templateOf(step.url, inputs) };
    }

    return step;
}

type PageView = { url: string; title: string; controls: { role: string; name: string }[]; text: string };

/** One learning run in a site's work tab. */
export class LearnRun {
    readonly site: string;
    readonly inputs: Record<string, string>;
    readonly steps: UiStep[];
    readonly recorder: NetworkRecorder;
    readonly startedAt: number;
    /** The page it opened first, with its inputs made parameters: where a repair learns again. */
    page: string | undefined;
    readonly #tab: SiteTab;
    readonly #pack: SitePack;
    readonly #deps: LearnDeps;
    readonly #shapes = new Map<number, string>();

    constructor(tab: SiteTab, pack: SitePack, inputs: Record<string, string>, deps: LearnDeps, done: UiStep[] = []) {
        this.site = pack.id;
        this.inputs = { ...inputs };
        this.steps = [...done];
        this.#tab = tab;
        this.#pack = pack;
        this.#deps = deps;
        this.startedAt = deps.now();
        this.recorder = new NetworkRecorder(tab.network, { ...(deps.hide === undefined ? {} : { hide: deps.hide }), idleMs: 30 * 60_000 });
    }

    async start(): Promise<void> {
        await this.recorder.start();

        const state = this.recorder.state;

        if (!state.recording) {
            throw new SiteError("setup", `The network recorder could not start in ${this.#pack.name}'s tab: ${typeof state.why === "object" ? state.why.error : state.why}.`);
        }
    }

    /** Wait until no new API request (XHR, fetch) came for `quietMs` and each has finished (or `settleMs` passed): a page's images and beacons go on. */
    async #settle(): Promise<void> {
        const quiet = this.#deps.quietMs ?? QUIET_MS;
        const end = this.#deps.now() + (this.#deps.settleMs ?? SETTLE_MS);
        const api = () => this.recorder.entries().filter((entry) => API_TYPES.has(entry.type)).length;
        let seen = api();
        let since = this.#deps.now();

        while (this.#deps.now() < end) {
            await this.#deps.sleep(250);

            if (api() !== seen) {
                seen = api();
                since = this.#deps.now();
            } else if (this.#deps.now() - since >= quiet && this.recorder.entries().every((entry) => entry.size !== undefined || entry.failed !== undefined || !API_TYPES.has(entry.type))) {
                return;
            }
        }
    }

    /** Do one move (and keep it as a step): open a page of the site, click or type into a control, press a key, wait. */
    async act(step: UiStep): Promise<void> {
        if (step.do === "open") {
            requireOnSite(step.url, this.#pack, "The page");
            await this.#tab.navigate(step.url).catch(() => undefined);
            this.page ??= templateOf(step.url, this.inputs);
        } else if (step.do === "click" || step.do === "type") {
            const found = await this.#tab.evaluate<{ x: number; y: number } | null>(findScript({ ...(step.role === undefined ? {} : { role: step.role }), name: step.name }, step.do === "type"));

            if (found === null) {
                throw new SiteError("setup", `No ${step.role ?? "control"} named "${step.name}" on the page: nothing was done. Name one the page shows.`);
            }

            if (step.do === "click") {
                await this.#tab.click(found.x, found.y);
            } else {
                await this.#tab.insertText(step.text);
            }
        } else if (step.do === "press") {
            await this.#tab.press(step.key);
        } else if (step.text !== undefined || step.selector !== undefined) {
            const end = this.#deps.now() + (step.ms ?? 10_000);
            let shows = false;

            while (!shows && this.#deps.now() < end) {
                shows = await this.#tab.evaluate<boolean>(waitScript({ ...(step.text === undefined ? {} : { text: step.text }), ...(step.selector === undefined ? {} : { selector: step.selector }) })).catch(() => false);

                if (!shows) {
                    await this.#deps.sleep(300);
                }
            }

            if (!shows) {
                throw new SiteError("setup", `The page did not show ${step.text === undefined ? step.selector : `"${step.text}"`}.`);
            }
        } else {
            await this.#deps.sleep(step.ms ?? 0);
        }

        this.steps.push(step);
        await this.#settle();
    }

    /** The site's own API requests so far: XHR or fetch, on its origins, answered 2xx JSON. */
    async candidates(): Promise<Candidate[]> {
        const entries = this.recorder.entries().filter((entry) => API_TYPES.has(entry.type) && entry.failed === undefined && entry.status !== undefined && entry.status >= 200 && entry.status < 300 && /json/i.test(entry.mime ?? "") && this.#onSite(entry.url));
        const out: Candidate[] = [];

        for (const entry of entries) {
            const signer = signerOf(this.#pack, entry.url);
            const signed = signer === undefined ? looksSigned(entry.url) : [];

            out.push({
                seq: entry.seq,
                method: entry.method,
                url: entry.url,
                status: entry.status!,
                size: entry.size ?? 0,
                shape: await this.#shape(entry),
                inputs: inputsIn(entry.url, this.inputs),
                ...(signer === undefined ? {} : { signer: signer.id }),
                ...(signed.length === 0 ? {} : { signed }),
                ...(entry.postData === true ? { postData: true } : {}),
            });
        }

        return out;
    }

    #onSite(url: string): boolean {
        try {
            return onOrigins(new URL(url).hostname, this.#pack.origins);
        } catch {
            return false;
        }
    }

    async #shape(entry: NetworkEntry): Promise<string> {
        const known = this.#shapes.get(entry.seq);

        if (known !== undefined) {
            return known;
        }

        let shape: string;

        try {
            const body = await this.recorder.body(entry.seq, BODY_MAX);

            shape = "binary" in body ? `binary, ${body.binary} bytes` : shapeFromText(body.text, body.cut);
        } catch (error) {
            shape = `(not read: ${error instanceof Error ? error.message : String(error)})`;
        }

        this.#shapes.set(entry.seq, shape);

        return shape;
    }

    /** A request's answer, as the recorder gives it (sensitive values masked), cut at `max`. */
    async body(seq: number, max: number): Promise<string> {
        const body = await this.recorder.body(seq, max);

        return "binary" in body ? `(binary, ${body.binary} bytes)` : `${body.text}${body.cut ? `\n… (cut at ${max} of ${body.length} characters)` : ""}`;
    }

    entry(seq: number): NetworkEntry | undefined {
        return this.recorder.entry(seq);
    }

    /**
     * Where the page's own code holds `text` (a signature's name, say): each script the page loaded (DevTools' Debugger,
     * its pauses skipped so the page runs on), a stretch around each place, at most `CODE_MAX` in all. For Pi to write
     * a pack's signer as the page computes it.
     */
    async code(text: string): Promise<string> {
        const cdp = this.#tab.network;
        const scripts: { id: string; url: string }[] = [];
        const offs = [
            cdp.on("Debugger.scriptParsed", (params) => scripts.push({ id: String(params.scriptId), url: typeof params.url === "string" ? params.url : "" })),
            cdp.on("Debugger.paused", () => void cdp.send("Debugger.resume").catch(() => undefined)),
        ];
        const parts: string[] = [];
        let size = 0;
        let places = 0;

        try {
            await cdp.send("Debugger.enable", {});
            await cdp.send("Debugger.setSkipAllPauses", { skip: true });
            await this.#deps.sleep(300);

            for (const script of scripts) {
                if (size >= CODE_MAX) {
                    break;
                }

                const found = await cdp.send<{ result?: unknown[] }>("Debugger.searchInContent", { scriptId: script.id, query: text }).catch(() => ({ result: [] }));

                if ((found.result ?? []).length === 0) {
                    continue;
                }

                const source = (await cdp.send<{ scriptSource?: string }>("Debugger.getScriptSource", { scriptId: script.id }).catch(() => ({ scriptSource: "" }))).scriptSource ?? "";
                let from = source.indexOf(text);

                while (from !== -1 && size < CODE_MAX) {
                    const start = Math.max(0, from - CODE_AROUND);
                    const end = Math.min(source.length, from + text.length + CODE_AROUND);
                    const piece = (this.#deps.hide ?? ((each: string) => each))(source.slice(start, end));

                    places++;
                    parts.push(`[${places}] ${script.url || "(a script in the page)"} at ${from}:\n${start > 0 ? "…" : ""}${piece}${end < source.length ? "…" : ""}`);
                    size += piece.length;
                    from = source.indexOf(text, end);
                }
            }
        } finally {
            for (const off of offs) {
                off();
            }

            await cdp.send("Debugger.disable").catch(() => undefined);
        }

        if (parts.length === 0) {
            return `None of the page's ${scripts.length} scripts holds "${text}": try a part of it, or the name of a value it uses.`;
        }

        return `"${text}" in the page's code (${places} place${places === 1 ? "" : "s"}${size >= CODE_MAX ? `, cut at ${CODE_MAX} characters` : ""}):\n\n${parts.join("\n\n")}`;
    }

    /** What the page shows now: its address, title, controls (role and name) and the start of its text. */
    async view(): Promise<PageView> {
        return this.#tab.evaluate<PageView>(controlsScript(CONTROLS_MAX));
    }

    /** The run's steps with its example inputs made parameters, for a UI tool. */
    templatedSteps(): UiStep[] {
        return this.steps.map((each) => templatedStep(each, this.inputs));
    }

    dispose(): void {
        this.recorder.dispose();
        void this.recorder.close();
    }
}

function shapeFromText(text: string, cut: boolean): string {
    try {
        const shape = shapeOf(JSON.parse(text));

        return shape.length > SHAPE_MAX ? `${shape.slice(0, SHAPE_MAX - 1)}…` : shape;
    } catch {
        return cut ? "(JSON larger than the recorder reads: its shape is not known)" : `(not JSON: ${text.slice(0, 120)})`;
    }
}

/** The pack's signer whose names a recorded address carries. */
export function signerOf(pack: SitePack, url: string): PackSigner | undefined {
    const names = new Set(queryPairs(url).map(([name]) => name));

    return (pack.signers ?? []).find((each) => each.adds.every((name) => names.has(name)));
}

/** A run's state in words for the model: the page, its controls, and the API requests with their numbers. */
export async function runWords(run: LearnRun): Promise<string> {
    const view = await run.view().catch((error: unknown) => ({ url: "", title: `(the page could not be read: ${error instanceof Error ? error.message : String(error)})`, controls: [], text: "" }));
    const candidates = await run.candidates();
    const lines = [
        `Page: ${view.title} (${view.url})`,
        `Steps so far: ${run.steps.length}.`,
        view.controls.length === 0 ? "Controls: none read." : `Controls (role "name"): ${view.controls.map((each) => `${each.role} "${each.name}"`).join("; ")}`,
        view.text === "" ? "" : `Text: ${view.text}`,
        "",
        candidates.length === 0
            ? "API requests: none yet on the site's origins that answered JSON (a UI tool reads the page instead)."
            : `API requests (use one's number as from in site_tool_save; inputs found become parameters):\n${candidates
                  .map(
                      (each) =>
                          `[${each.seq}] ${each.method} ${each.url} → ${each.status}, ${each.size} B${each.inputs.length === 0 ? "" : `; inputs: ${each.inputs.join(", ")}`}${each.signer === undefined ? "" : `; signed by the pack's signer ${each.signer}`}${each.signed === undefined ? "" : `; looks signed (${each.signed.join(", ")}) and the pack has no signer for it: write one (site_learn op=code text=${each.signed[0]})`}${each.postData === true ? "; has a body (give it as body)" : ""}\n    ${each.shape}`,
                  )
                  .join("\n")}`,
    ];

    return lines.filter((line, index) => line !== "" || index === 4).join("\n");
}

/** The parameters a template uses that a tool's params lack. */
export const missingParams = (template: string, params: Record<string, unknown>): string[] => placeholders(template).filter((name) => !(name in params));
