/**
 * The network log of a tab in Pi's browser (PP-635): what the page asked for and how it came back, so Pi can say which
 * API a page calls from what it called, not from a guess. Behind the setting `browser.network` (off by default).
 *
 * Mechanism learnt from AICoworker's network recorder (our own code, not its): DevTools' Network domain on the tab's
 * own connection, the four events of a request's life (`requestWillBeSent`, `responseReceived`, `loadingFinished`,
 * `loadingFailed`), kept as one entry per request in a ring. Unlike it: never headers' values, request bodies or a
 * response body kept (a body is read from the browser only when asked, `body`), no replay, and Network on only while
 * someone reads the log. `Network.enable` is a DevTools surface a page's bot check may notice (stealth, PP-617), so it
 * is off unless the setting is on, and turns off by itself after `NETWORK_IDLE_MS` unread.
 *
 * What is kept of an address (`maskUrl`): its path, query names, and values that are not sensitive by name (token, key,
 * signature, code, session, …) or by shape (a JWT, a long random string), never a user, a password or the fragment;
 * secrets' values (secrets.ts) and what the person typed on a card are taken out of every text the recorder gives.
 */
import type { Cdp } from "./cdp.ts";

/** Entries a tab keeps: the newest, the oldest dropped first. */
export const NETWORK_RING = 500;
/** Unread this long, a tab's recording turns off (Network.disable); a read turns it on again. */
export const NETWORK_IDLE_MS = 10 * 60_000;
/** The most of a response body `body` gives, in characters. */
export const BODY_MAX = 64 * 1024;
/** What the browser keeps of bodies while recording (Network.enable's buffers): a phone's memory is small. */
export const NETWORK_BUFFERS = { maxTotalBufferSize: 8 * 1024 * 1024, maxResourceBufferSize: 2 * 1024 * 1024 } as const;
const URL_MAX = 2048;
const VALUE_MAX = 64;
const FIELD_MAX = 120;
const HEADER_NAMES_MAX = 40;
const HEADER_NAME_MAX = 64;
/** An entry's own cost in memory beyond its strings (numbers, the object, the maps' slots), roughly. */
const ENTRY_OVERHEAD = 160;

/** What the setting's off state says, naming it. */
export const NETWORK_OFF =
    "The network recorder is off (setting browser.network, Settings › Pi's browser › Network): ask the owner to turn it on with setting_change. It makes Pi's browser turn on DevTools' Network domain, which a site's bot check may notice.";

/** One request of the page, as kept. */
export type NetworkEntry = {
    /** Its number in the tab, from 1, never reused (a cleared or dropped one leaves a gap). */
    seq: number;
    /** When it was sent, in milliseconds since 1970. */
    ts: number;
    method: string;
    /** Its address, masked (`maskUrl`). */
    url: string;
    /** What DevTools calls it: Document, Script, XHR, Fetch, Image, … */
    type: string;
    status?: number;
    mime?: string;
    /** Bytes that came over the network (encoded), once it finished. */
    size?: number;
    /** From sent to finished, failed or redirected. */
    ms?: number;
    fromCache?: boolean;
    /** Why it failed (net::ERR_…, blocked, canceled). */
    failed?: string;
    /** It was answered by a redirect: the next entry with its request is where it went. */
    redirected?: boolean;
    /** It sent a body (never kept). */
    postData?: boolean;
    /** Header names only: their values are never kept. */
    requestHeaders: string[];
    responseHeaders: string[];
};

/** What a page's DevTools connection gives the recorder: commands, and events. */
export type NetworkCdp = Pick<Cdp, "send" | "on">;

export type NetworkRecorderOptions = {
    /** Takes secrets' values and what the person typed on a card out of a text (both by their text). */
    hide?: (text: string) => string;
    /** The values the person typed on cards now: a query value equal to one is masked whatever its length. */
    typed?: () => readonly string[];
    idleMs?: number;
    ring?: number;
    now?: () => number;
    log?: (line: string) => void;
};

/** Why recording is off: not started yet, unread too long, or failed to start (its reason). */
export type RecorderState = { recording: true; since: number } | { recording: false; why: "new" | "unread" | "closed" | { error: string } };

type Live = { entry: NetworkEntry; requestId: string; start: number | undefined };

/** Query names whose values are masked: a part of the name (split at _ - . and capitals) or the whole name, lowercased. */
const SENSITIVE = new Set([
    "token", "accesstoken", "refreshtoken", "idtoken", "auth", "authorization", "authkey", "key", "apikey", "secret", "clientsecret",
    "password", "passwd", "pwd", "pass", "passcode", "sig", "signature", "code", "session", "sessionid", "sid", "ssid", "jwt", "bearer",
    "credential", "credentials", "otp", "nonce", "state", "ticket", "hash", "hmac", "cookie", "csrf", "xsrf", "assertion", "saml",
    "samlresponse", "oauth", "private", "cert", "pin", "verifier", "challenge",
]);

/** Whether a query or form name names something sensitive. */
export function sensitiveName(name: string): boolean {
    const plain = name.toLowerCase();
    const parts = name
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[\s_.\-[\]]+/)
        .filter((part) => part !== "");

    return SENSITIVE.has(plain.replace(/[\s_.\-[\]]+/g, "")) || parts.some((part) => SENSITIVE.has(part));
}

/** A JSON Web Token, anywhere. */
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;

/** Whether a value looks like a credential by its shape: a JWT, or a long run of letters and digits mixed. */
export function secretShaped(value: string): boolean {
    JWT.lastIndex = 0;

    if (JWT.test(value)) {
        return true;
    }

    return value.length >= 32 && /^[A-Za-z0-9._~+/=-]+$/.test(value) && /[A-Za-z]/.test(value) && /[0-9]/.test(value);
}

const MASK = "[masked]";

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * An address as the log keeps it: scheme, host, path, and each query name with its value, masked when the name or the
 * value is sensitive (or the person typed it on a card), long ones cut; no user, password or fragment. A `data:` address
 * keeps its type only. Then `hide`, and cut at `URL_MAX`.
 */
export function maskUrl(raw: string, hide: (text: string) => string = (text) => text, typed: readonly string[] = []): string {
    if (/^data:/i.test(raw)) {
        const type = /^data:([^;,]*)/i.exec(raw)?.[1] ?? "";

        return `data:${cut(type, FIELD_MAX)}… (${raw.length.toLocaleString("en")} characters)`;
    }

    let url: URL;

    try {
        url = new URL(raw);
    } catch {
        return cut(hide(raw.replace(JWT, MASK)), URL_MAX);
    }

    if (!/^(https?|wss?|blob|file):$/.test(url.protocol)) {
        return cut(hide(`${url.protocol}${url.pathname}`.replace(JWT, MASK)), URL_MAX);
    }

    // A token in the path (a reset link's JWT) is masked; ids and names stay: they say which API it is.
    const path = url.pathname
        .split("/")
        .map((segment) => (/^eyJ/.test(segment) && secretShaped(decodeURIComponentSafe(segment)) ? MASK : segment))
        .join("/");
    const query = [...url.searchParams].map(([name, value]) => {
        const masked =
            sensitiveName(name) || secretShaped(value) || hide(value) !== value || (value !== "" && typed.some((each) => each !== "" && value.includes(each)));

        const kept = value.length > VALUE_MAX ? `${encodeURIComponent(value.slice(0, VALUE_MAX))}…` : encodeURIComponent(value);

        return `${encodeURIComponent(name)}${value === "" && !masked ? "" : `=${masked ? MASK : kept}`}`;
    });
    const host = url.protocol === "file:" ? "file://" : `${url.protocol}//${url.host}`;

    return cut(hide(`${host}${path}${query.length === 0 ? "" : `?${query.join("&")}`}`), URL_MAX);
}

function decodeURIComponentSafe(text: string): string {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}

/**
 * A response body as `body` gives it: values of sensitive names masked in JSON (`"token": "…"`) and in form text
 * (`token=…`), every JWT masked, then `hide`.
 */
export function maskBody(text: string, hide: (text: string) => string = (each) => each): string {
    const json = text.replace(/"([^"\\]{1,80})"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g, (whole, name: string, colon: string) => (sensitiveName(name) ? `"${name}"${colon}"${MASK}"` : whole));
    const form = json.replace(/(^|[?&\s])([A-Za-z0-9_.\-[\]]{1,80})=([^&\s"]*)/g, (whole, before: string, name: string) => (sensitiveName(name) ? `${before}${name}=${MASK}` : whole));

    return hide(form.replace(JWT, MASK));
}

/** Header names, lowercased, each once, cut: never their values. */
function namesOf(headers: unknown): string[] {
    if (headers === null || typeof headers !== "object") {
        return [];
    }

    return [...new Set(Object.keys(headers).map((name) => cut(name.toLowerCase(), HEADER_NAME_MAX)))].slice(0, HEADER_NAMES_MAX);
}

/** An entry's cost in memory, roughly: its strings as UTF-16, and its overhead. */
export function entryBytes(entry: NetworkEntry): number {
    const strings = [entry.method, entry.url, entry.type, entry.mime ?? "", entry.failed ?? "", ...entry.requestHeaders, ...entry.responseHeaders];

    return ENTRY_OVERHEAD + strings.reduce((sum, text) => sum + text.length * 2 + 16, 0);
}

const text = (value: unknown, max = FIELD_MAX): string => cut(typeof value === "string" ? value : "", max);
const number = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {});

/**
 * A tab's recorder, on its page's DevTools connection. `start` turns Network on and listens; `read` (every list, get
 * and panel read) keeps it on another `idleMs`, or starts it again; `stop` and `dispose` turn it off. Its entries stay
 * when it stops (unread), and go with `clear`, `dispose` (the tab closed, the setting off) and the ring.
 */
export class NetworkRecorder {
    readonly #cdp: NetworkCdp;
    readonly #hide: (text: string) => string;
    readonly #typed: () => readonly string[];
    readonly #idleMs: number;
    readonly #ring: number;
    readonly #now: () => number;
    readonly #log: (line: string) => void;
    #entries: NetworkEntry[] = [];
    /** Requests still under way (or kept for a body), by DevTools' request id. */
    readonly #live = new Map<string, Live>();
    /** Each kept entry's request id, for its body. */
    readonly #ids = new Map<number, string>();
    #seq = 0;
    /** The newest seq when the last snapshot was read (`sinceMark`). */
    #mark = 0;
    #bytes = 0;
    #state: RecorderState = { recording: false, why: "new" };
    #offs: (() => void)[] = [];
    #idle: NodeJS.Timeout | undefined;
    #starting: Promise<void> | undefined;

    constructor(cdp: NetworkCdp, options: NetworkRecorderOptions = {}) {
        this.#cdp = cdp;
        this.#hide = options.hide ?? ((each) => each);
        this.#typed = options.typed ?? (() => []);
        this.#idleMs = options.idleMs ?? NETWORK_IDLE_MS;
        this.#ring = options.ring ?? NETWORK_RING;
        this.#now = options.now ?? Date.now;
        this.#log = options.log ?? (() => {});
    }

    get state(): RecorderState {
        return this.#state;
    }

    /** The memory its entries take, roughly (`entryBytes`). */
    get bytes(): number {
        return this.#bytes;
    }

    /** Requests seen since recording began, kept or not. */
    get seen(): number {
        return this.#seq;
    }

    /** Turn Network on for the tab and listen; a recorder already on only keeps on. A failure says why in `state`. */
    start(): Promise<void> {
        if (this.#state.recording) {
            this.#arm();

            return Promise.resolve();
        }

        if (this.#state.why === "closed") {
            return Promise.resolve();
        }

        this.#starting ??= this.#start().finally(() => {
            this.#starting = undefined;
        });

        return this.#starting;
    }

    async #start(): Promise<void> {
        this.#listen();

        try {
            await this.#cdp.send("Network.enable", { ...NETWORK_BUFFERS });
        } catch (error) {
            this.#unlisten();
            this.#state = { recording: false, why: { error: error instanceof Error ? error.message : String(error) } };

            return;
        }

        // Disposed while Network was being turned on (the tab closed, the setting off): it stays off.
        if (this.#closed()) {
            this.#unlisten();
            await this.#disable();

            return;
        }

        this.#state = { recording: true, since: this.#now() };
        this.#arm();
    }

    /** Someone read the log: on for another `idleMs` (started again when it was off). Whether it was off before. */
    async read(): Promise<boolean> {
        if (this.#state.recording) {
            this.#arm();

            return false;
        }

        if (this.#state.why === "closed") {
            return false;
        }

        await this.start();

        return true;
    }

    /** Unread too long: Network off; the entries stay, and a read turns it on again. */
    async stop(): Promise<void> {
        if (!this.#state.recording) {
            return;
        }

        clearTimeout(this.#idle);
        this.#idle = undefined;
        this.#unlisten();
        this.#state = { recording: false, why: "unread" };
        await this.#disable();
    }

    /** The setting turned off: Network off on a tab that stays, and nothing kept. */
    async close(): Promise<void> {
        const was = this.#state.recording;

        this.dispose();

        if (was) {
            await this.#disable();
        }
    }

    #disable(): Promise<void> {
        return this.#cdp.send("Network.disable").then(
            () => undefined,
            (error: unknown) => this.#log(`network recorder: Network.disable: ${error instanceof Error ? error.message : String(error)}`),
        );
    }

    /** The tab closed or its browser went, or the setting turned off: nothing kept, nothing heard, no DevTools call. */
    dispose(): void {
        clearTimeout(this.#idle);
        this.#idle = undefined;
        this.#unlisten();
        this.#state = { recording: false, why: "closed" };
        this.clear();
    }

    /** Forget the entries (their numbers are not reused). */
    clear(): number {
        const dropped = this.#entries.length;

        this.#entries = [];
        this.#live.clear();
        this.#ids.clear();
        this.#bytes = 0;

        return dropped;
    }

    /** The entries kept, oldest first. */
    entries(): readonly NetworkEntry[] {
        return this.#entries;
    }

    entry(seq: number): NetworkEntry | undefined {
        return this.#entries.find((each) => each.seq === seq);
    }

    /** How many requests came since the last `mark` (the last snapshot), and mark now. */
    sinceMark(): number {
        const since = this.#seq - this.#mark;

        this.#mark = this.#seq;

        return since;
    }

    /**
     * A finished entry's response body, from the browser (Network.getResponseBody), masked (`maskBody`) and cut at `max`
     * characters. A binary one is described, not given. Throws in words when it cannot be had.
     */
    async body(seq: number, max = BODY_MAX): Promise<{ text: string; cut: boolean; length: number } | { binary: number }> {
        const entry = this.entry(seq);
        const requestId = this.#ids.get(seq);

        if (entry === undefined || requestId === undefined) {
            throw new Error(`There is no request ${seq} in the log (it keeps the newest ${this.#ring}).`);
        }

        if (entry.failed !== undefined) {
            throw new Error(`Request ${seq} failed (${entry.failed}): it has no body.`);
        }

        if (entry.redirected === true) {
            throw new Error(`Request ${seq} was redirected: the body is the next request's.`);
        }

        if (entry.size === undefined) {
            throw new Error(`Request ${seq} has not finished yet: get it again in a moment.`);
        }

        if (!this.#state.recording) {
            throw new Error("Recording is off, so the browser no longer keeps bodies: list to turn it on, load the page again, then get the new request.");
        }

        let answer: { body?: unknown; base64Encoded?: unknown };

        try {
            answer = await this.#cdp.send<{ body?: unknown; base64Encoded?: unknown }>("Network.getResponseBody", { requestId }, 15_000);
        } catch (error) {
            throw new Error(`The browser no longer has request ${seq}'s body (${error instanceof Error ? error.message : String(error)}): it keeps bodies of the newest requests only.`);
        }

        const raw = typeof answer.body === "string" ? answer.body : "";

        if (answer.base64Encoded === true) {
            return { binary: Math.floor((raw.length * 3) / 4) };
        }

        const masked = maskBody(raw, this.#hide);

        return { text: masked.length > max ? masked.slice(0, max) : masked, cut: masked.length > max, length: raw.length };
    }

    #closed(): boolean {
        return !this.#state.recording && this.#state.why === "closed";
    }

    #arm(): void {
        clearTimeout(this.#idle);
        this.#idle = setTimeout(() => void this.stop(), this.#idleMs);
        this.#idle.unref?.();
    }

    #listen(): void {
        this.#unlisten();
        this.#offs = [
            this.#cdp.on("Network.requestWillBeSent", (params) => this.#sent(params)),
            this.#cdp.on("Network.responseReceived", (params) => this.#received(params)),
            this.#cdp.on("Network.loadingFinished", (params) => this.#finished(params)),
            this.#cdp.on("Network.loadingFailed", (params) => this.#failed(params)),
        ];
    }

    #unlisten(): void {
        for (const off of this.#offs) {
            off();
        }

        this.#offs = [];
    }

    #mask(url: unknown): string {
        return maskUrl(typeof url === "string" ? url : "", this.#hide, this.#typed());
    }

    /** Change a kept entry, its cost with it. */
    #change(entry: NetworkEntry, patch: Partial<NetworkEntry>): void {
        const before = entryBytes(entry);

        Object.assign(entry, patch);
        this.#bytes += entryBytes(entry) - before;
    }

    #sent(params: Record<string, unknown>): void {
        const requestId = text(params.requestId, 200);
        const request = record(params.request);
        const timestamp = number(params.timestamp);
        const earlier = this.#live.get(requestId);

        // A redirect: the same request id again, with the answer that sent it on.
        if (earlier !== undefined && params.redirectResponse !== undefined) {
            const response = record(params.redirectResponse);

            this.#change(earlier.entry, {
                ...this.#response(response),
                redirected: true,
                ...(timestamp !== undefined && earlier.start !== undefined ? { ms: Math.max(0, Math.round((timestamp - earlier.start) * 1000)) } : {}),
            });
            this.#live.delete(requestId);
        }

        const wall = number(params.wallTime);
        const entry: NetworkEntry = {
            seq: ++this.#seq,
            ts: wall === undefined ? this.#now() : Math.round(wall * 1000),
            method: text(request.method, 16) || "GET",
            url: this.#mask(request.url),
            type: text(params.type, 32) || "Other",
            requestHeaders: namesOf(request.headers),
            responseHeaders: [],
            ...(request.hasPostData === true || typeof request.postData === "string" ? { postData: true } : {}),
        };

        this.#entries.push(entry);
        this.#bytes += entryBytes(entry);
        this.#ids.set(entry.seq, requestId);
        this.#live.set(requestId, { entry, requestId, start: timestamp });

        while (this.#entries.length > this.#ring) {
            const dropped = this.#entries.shift()!;
            const id = this.#ids.get(dropped.seq);

            this.#bytes -= entryBytes(dropped);
            this.#ids.delete(dropped.seq);

            if (id !== undefined && this.#live.get(id)?.entry === dropped) {
                this.#live.delete(id);
            }
        }
    }

    #response(response: Record<string, unknown>): Partial<NetworkEntry> {
        const status = number(response.status);
        const mime = text(response.mimeType, 80);
        const fromCache = response.fromDiskCache === true || response.fromPrefetchCache === true || response.fromServiceWorker === true || response.fromEarlyHints === true;

        return {
            ...(status === undefined ? {} : { status }),
            ...(mime === "" ? {} : { mime }),
            ...(fromCache ? { fromCache: true } : {}),
            responseHeaders: namesOf(response.headers),
        };
    }

    #received(params: Record<string, unknown>): void {
        const live = this.#live.get(text(params.requestId, 200));

        if (live === undefined) {
            return;
        }

        const type = text(params.type, 32);

        this.#change(live.entry, { ...this.#response(record(params.response)), ...(type === "" ? {} : { type }) });
    }

    #ended(params: Record<string, unknown>): { live: Live; ms: number | undefined } | undefined {
        const requestId = text(params.requestId, 200);
        const live = this.#live.get(requestId);

        if (live === undefined) {
            return undefined;
        }

        this.#live.delete(requestId);

        const timestamp = number(params.timestamp);

        return { live, ms: timestamp !== undefined && live.start !== undefined ? Math.max(0, Math.round((timestamp - live.start) * 1000)) : undefined };
    }

    #finished(params: Record<string, unknown>): void {
        const ended = this.#ended(params);

        if (ended === undefined) {
            return;
        }

        this.#change(ended.live.entry, { size: Math.max(0, Math.round(number(params.encodedDataLength) ?? 0)), ...(ended.ms === undefined ? {} : { ms: ended.ms }) });
    }

    #failed(params: Record<string, unknown>): void {
        const ended = this.#ended(params);

        if (ended === undefined) {
            return;
        }

        const why = params.canceled === true ? "canceled" : typeof params.blockedReason === "string" ? `blocked: ${params.blockedReason}` : text(params.errorText) || "failed";

        this.#change(ended.live.entry, { failed: why, ...(ended.ms === undefined ? {} : { ms: ended.ms }) });
    }
}

/** A size in words: 512 B, 4.1 KB, 1.2 MB. */
export function sizeWords(bytes: number): string {
    return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Types a page's own scripts ask with: what "the API a page calls" is. */
export const API_TYPES: ReadonlySet<string> = new Set(["XHR", "Fetch", "EventSource", "WebSocket"]);

export type NetworkQuery = { filter?: string; api?: boolean; since?: number; limit?: number };

/** The entries a list shows: by words in the address, API calls only, after a seq; the newest `limit` (50 by default). */
export function pick(entries: readonly NetworkEntry[], query: NetworkQuery): { shown: NetworkEntry[]; matched: number } {
    const words = query.filter?.trim().toLowerCase() ?? "";
    const matched = entries.filter(
        (entry) => (words === "" || entry.url.toLowerCase().includes(words)) && (query.api !== true || API_TYPES.has(entry.type)) && (query.since === undefined || entry.seq > query.since),
    );

    return { shown: matched.slice(-(query.limit ?? 50)), matched: matched.length };
}

/** An entry's address as a list shows it: its path and query on the page's own origin, else the whole address. */
export function pathOf(url: string, page: string): string {
    try {
        const at = new URL(url);
        const origin = new URL(page).origin;

        return at.origin === origin && origin !== "null" ? `${at.pathname}${at.search}` : url;
    } catch {
        return url;
    }
}

/** A status as a list shows it: the code, "failed (why)", "→" for a redirect, or "…" still under way. */
export function statusWords(entry: NetworkEntry): string {
    if (entry.failed !== undefined) {
        return `failed (${entry.failed})`;
    }

    if (entry.status === undefined) {
        return "…";
    }

    return `${entry.status}${entry.redirected === true ? " →" : ""}${entry.fromCache === true ? " (cache)" : ""}`;
}

/** The compact table `list` gives: seq, method, path, status, ms, size, mime; one request a line. */
export function networkTable(entries: readonly NetworkEntry[], page: string): string {
    const rows = entries.map((entry) =>
        [
            String(entry.seq),
            entry.method,
            pathOf(entry.url, page),
            statusWords(entry),
            entry.ms === undefined ? "" : String(entry.ms),
            entry.size === undefined ? "" : sizeWords(entry.size),
            entry.mime ?? "",
        ].join(" | "),
    );

    return ["seq | method | path | status | ms | size | mime", ...rows].join("\n");
}

/** One entry in full, as `get` gives it (no header values: only names). */
export function entryWords(entry: NetworkEntry): string {
    return [
        `Request ${entry.seq}: ${entry.method} ${entry.url}`,
        `Type ${entry.type}; sent ${new Date(entry.ts).toISOString()}; status ${statusWords(entry)}${entry.ms === undefined ? "" : `; ${entry.ms} ms`}${entry.size === undefined ? "" : `; ${sizeWords(entry.size)} over the network`}${entry.mime === undefined ? "" : `; ${entry.mime}`}.`,
        ...(entry.postData === true ? ["It sent a body (not kept)."] : []),
        `Request header names: ${entry.requestHeaders.join(", ") || "none"}.`,
        `Response header names: ${entry.responseHeaders.join(", ") || "none"}.`,
        "Header values are never kept.",
    ].join("\n");
}
