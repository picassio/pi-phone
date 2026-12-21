/**
 * Site tools (PP-669, PP-670): a site the owner uses often becomes tools Pi calls again without a model and without
 * reading its page. What the parts share: a site's pack (who the site is, how it signs in, how it answers), a tool's
 * spec (what it asks the site, and what it gives back), and why a call failed.
 *
 * No site comes with the app (PP-679): a pack is the owner's own data, made by Pi on the owner's card
 * (`site_pack_save`) and kept in versions with undo (`store.ts`), with its signers (scripts it carries, run in the
 * site's page) and its tools. Where the site's browser runs (machine, proxy, headless or a window, stealth) and how
 * often it may be asked are the owner's settings (`sites.<id>.*`), never in the pack. A tool is learnt from one run of
 * the site with the network recorder on (`learn.ts`), kept in versions (`store.ts`), and replayed (`replay.ts`).
 */

/** What a tool does to the site: only `read` runs without asking; the others ask the owner on a card at each call. */
export const SITE_EFFECTS = ["read", "send", "pay", "book", "delete"] as const;
export type SiteEffect = (typeof SITE_EFFECTS)[number];

/** A JSON value read at a path (`readPath`) compared with a value. */
export type JsonCheck = { url: string; path: string; equals: string | number | boolean };

/**
 * A sign-in by a QR code the site's own app scans: `generate` answers the code's link at `link` and its key
 * at `key`; `poll` (with `{key}`) answers a status at `status`: one of `done` (signed in: the answer set the cookies),
 * one of `waiting` (not yet, or scanned and not confirmed), anything else ends it (expired), with the site's words at
 * `message`. `seconds`: how long the code lasts.
 */
export type QrSignIn = {
    generate: string;
    link: string;
    key: string;
    poll: string;
    status: string;
    done: (number | string)[];
    waiting: (number | string)[];
    message?: string;
    seconds?: number;
};

/** How a site says how a request went in its JSON (such as `code` 0 and `message`): not ok is its words verbatim. */
export type SiteAnswer = {
    code: string;
    message?: string;
    ok: (number | string)[];
    /** Codes that say the profile is signed out. */
    signedOut?: (number | string)[];
};

/** The longest a signer's script may run at a call, in milliseconds, and the time it has when its pack gives none. */
export const SIGNER_MS_MAX = 15_000;
export const SIGNER_MS = 3000;

/**
 * A signer a pack carries (PP-679): what a site's page computes at each request (a signature of its query, the time),
 * as a small script of the pack's, shown whole on the owner's card. It runs at each call in the site page's own world
 * (`SiteTab.evaluate`: the page's DOM, cookies and origin; never Node, never the app's rights), within `ms`.
 *
 * `script` is the body of `async (request, site) => …`: `request` is `{url, method, params, now, state}` (the query
 * without the names it adds, by name; the time in ms; `state`, an object kept between calls, emptied when the site
 * refuses a call), `site` is `{json(url), md5(text), sha256(text)}` (a GET of the site with its cookies, answered as
 * JSON; hex digests of UTF-8 text). It returns the query values to set, by name: names it adds, or names already in
 * the query (a value it rewrites).
 */
export type PackSigner = {
    /** Lower case letters, digits and dashes: a tool's `request.signer`. */
    id: string;
    /** The query names it writes: learning sees them in a request, and a call writes them again. */
    adds: string[];
    script: string;
    ms?: number;
};

export type SitePack = {
    /** Lower case letters and digits (and dashes inside): tools are `site_<id>_<name>`, its profile `~/.pi/mobile/sites/<id>`. */
    id: string;
    name: string;
    /** Host names the site's requests and pages are on; `example.com` covers its sub-domains too. */
    origins: string[];
    /** A page of the site the work tab stands on, so its requests carry the site's cookies and origin. */
    home: string;
    signIn?: { page?: string; qr?: QrSignIn };
    /** Whether the profile is signed in: a JSON request and the value it must have. */
    signedIn?: JsonCheck;
    answer?: SiteAnswer;
    /** Signers its requests need, each a script of the pack's (`signers.ts` runs them). */
    signers?: PackSigner[];
    /** The site's terms, in a line, for the owner. */
    terms?: string;
};

/** A tool's parameter, as its JSON schema gives it. */
export type SiteParam = {
    type: "string" | "integer" | "number" | "boolean";
    description: string;
    enum?: string[];
    default?: string | number | boolean;
};

/** One request of an API tool: a template (`{name}` for a parameter), signed again at each call by its pack's signer `signer`. */
export type ApiRequest = {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    url: string;
    body?: string;
    contentType?: string;
    signer?: string;
};

/** A step of a UI tool, on controls by their role and name (as Pi's browser reads them), never by position. */
export type UiStep =
    | { do: "open"; url: string }
    | { do: "click"; role?: string; name: string }
    | { do: "type"; role?: string; name: string; text: string }
    | { do: "press"; key: "Enter" | "Escape" | "Tab" }
    | { do: "wait"; text?: string; selector?: string; ms?: number };

/** How a UI tool reads its result: each element `list` finds, its fields by a selector inside it (`css`, `css@attr`, `@attr`, or "" for its text). */
export type UiRead = { list: string; fields: Record<string, string>; limit?: number; allowEmpty?: boolean };

/** What an API tool gives back: the JSON at `path`, each item's `fields` (paths, `a[].b` for a list), at most `limit` items, HTML tags out with `text: "plain"`. */
export type SiteOutput = { path?: string; fields?: Record<string, string>; limit?: number; text?: "plain" };

type ToolBase = {
    site: string;
    /** Lower case letters, digits and underscores: the tool is `site_<site>_<name>`. */
    name: string;
    description: string;
    params: Record<string, SiteParam>;
    required: string[];
    effect: SiteEffect;
    /** The page the run that taught it started on (a template): where a repair learns it again. */
    page?: string;
};

export type ApiTool = ToolBase & { mode: "api"; request: ApiRequest; output?: SiteOutput };
export type UiTool = ToolBase & { mode: "ui"; steps: UiStep[]; read: UiRead };
export type SiteTool = ApiTool | UiTool;

/**
 * Why a site call failed: `setup` (a setting or the pack), `signin` (sign in again), `said` (the site answered not ok:
 * its words verbatim, such as a bot check's code), `broken` (a step or the answer no longer matches the tool: repair
 * it), `limit` (the owner's rate limit), `refused` (the owner said no on the card).
 */
export type SiteErrorKind = "setup" | "signin" | "said" | "broken" | "limit" | "refused";

export class SiteError extends Error {
    readonly kind: SiteErrorKind;
    /** For `broken`: the step that broke, from 1. */
    readonly step: number | undefined;

    constructor(kind: SiteErrorKind, message: string, step?: number) {
        super(message);
        this.name = "SiteError";
        this.kind = kind;
        this.step = step;
    }
}

/** What a site's work tab must do (`CdpTab` on the site's Chrome; a fake in tests). */
export interface SiteTab {
    url(): Promise<string>;
    navigate(url: string): Promise<void>;
    /** In a world of its own on the page (its DOM and cookies, not its scripts' globals); a promise is awaited. */
    evaluate<T>(expression: string): Promise<T>;
    click(x: number, y: number): Promise<void>;
    insertText(text: string): Promise<void>;
    press(key: "Enter" | "Escape" | "Tab"): Promise<void>;
    /** Its DevTools connection, for the network recorder while Pi learns (PP-635's `NetworkRecorder`). */
    readonly network: { send<T extends Record<string, unknown> = Record<string, unknown>>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>; on(method: string, listener: (params: Record<string, unknown>) => void): () => void };
}

/** The tool's name as Pi calls it. */
export const toolName = (site: string, name: string): string => `site_${site.replace(/-/g, "_")}_${name}`;
