/**
 * Site packs and tools as data (PP-670): checked when they are saved (on the owner's card) and when they are read back,
 * filled in at each call (`{name}` templates), and the JSON a site answers read at paths and cut to what a tool gives.
 * A spec that does not check is refused, naming what is wrong: nothing is guessed or left out silently.
 */
import { riskyAddress, riskyWord } from "../risky.ts";
import { type ApiRequest, type JsonCheck, type PackSigner, type QrSignIn, SIGNER_MS_MAX, SITE_EFFECTS, type SiteAnswer, type SiteEffect, SiteError, type SiteOutput, type SitePack, type SiteParam, type SiteTool, type UiRead, type UiStep } from "./types.ts";

export const SITE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const SITE_ID_MAX = 24;
export const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const PARAM_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const HOST = /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const KEYS = ["Enter", "Escape", "Tab"] as const;
const DESCRIPTION_MAX = 600;
const STEPS_MAX = 30;

const bad = (message: string): never => {
    throw new SiteError("setup", message);
};

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown, what: string, max = 2000): string {
    if (typeof value !== "string" || value.trim() === "") {
        return bad(`${what} is missing: give it as text.`);
    }

    if (value.length > max) {
        return bad(`${what} is longer than ${max} characters.`);
    }

    return value.trim();
}

function optionalText(value: unknown, what: string, max = 2000): string | undefined {
    return value === undefined ? undefined : text(value, what, max);
}

function scalars(value: unknown, what: string): (number | string)[] {
    if (!Array.isArray(value) || value.length === 0 || !value.every((each) => typeof each === "number" || typeof each === "string")) {
        return bad(`${what} is a list of numbers or texts.`);
    }

    return value as (number | string)[];
}

function httpsUrl(value: unknown, what: string): string {
    const raw = text(value, what);

    try {
        // A template's `{name}` parts are not a URL's: checked with them filled in.
        const url = new URL(raw.replace(/\{[a-z][a-z0-9_]*\}/g, "x"));

        if (url.protocol !== "https:" && url.protocol !== "http:") {
            bad(`${what} is not an http(s) address: ${raw}`);
        }
    } catch (error) {
        if (error instanceof SiteError) {
            throw error;
        }

        bad(`${what} is not an address: ${raw}`);
    }

    return raw;
}

/** Whether `host` is one of the pack's: an origin covers its sub-domains (`example.com`, `*.example.com`). */
export function onOrigins(host: string, origins: readonly string[]): boolean {
    const name = host.toLowerCase();

    return origins.some((origin) => {
        const base = origin.replace(/^\*\./, "");

        return name === base || name.endsWith(`.${base}`);
    });
}

/** An address's host is one of the pack's, or it is refused: a site's tools ask only that site. */
export function requireOnSite(url: string, pack: SitePack, what: string): URL {
    let parsed: URL;

    try {
        parsed = new URL(url);
    } catch {
        return bad(`${what} is not an address: ${url}`);
    }

    if (!onOrigins(parsed.hostname, pack.origins)) {
        bad(`${what} (${parsed.hostname}) is not on ${pack.name}'s origins (${pack.origins.join(", ")}).`);
    }

    return parsed;
}

function check(value: unknown, what: string): JsonCheck {
    if (!isObject(value)) {
        return bad(`${what} is {url, path, equals}.`);
    }

    if (typeof value.equals !== "string" && typeof value.equals !== "number" && typeof value.equals !== "boolean") {
        bad(`${what}.equals is a text, a number or true/false.`);
    }

    return { url: httpsUrl(value.url, `${what}.url`), path: text(value.path, `${what}.path`, 200), equals: value.equals as string | number | boolean };
}

function qr(value: unknown): QrSignIn {
    if (!isObject(value)) {
        return bad("signIn.qr is {generate, link, key, poll, status, done, waiting, message?, seconds?}.");
    }

    const poll = httpsUrl(value.poll, "signIn.qr.poll");

    if (!poll.includes("{key}")) {
        bad("signIn.qr.poll needs {key}: where the code's key goes.");
    }

    const seconds = value.seconds;

    if (seconds !== undefined && (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 30 || seconds > 600)) {
        bad("signIn.qr.seconds is a whole number from 30 to 600.");
    }

    return {
        generate: httpsUrl(value.generate, "signIn.qr.generate"),
        link: text(value.link, "signIn.qr.link", 200),
        key: text(value.key, "signIn.qr.key", 200),
        poll,
        status: text(value.status, "signIn.qr.status", 200),
        done: scalars(value.done, "signIn.qr.done"),
        waiting: scalars(value.waiting, "signIn.qr.waiting"),
        ...(value.message === undefined ? {} : { message: text(value.message, "signIn.qr.message", 200) }),
        ...(seconds === undefined ? {} : { seconds: seconds as number }),
    };
}

function answer(value: unknown): SiteAnswer {
    if (!isObject(value)) {
        return bad("answer is {code, message?, ok, signedOut?}.");
    }

    return {
        code: text(value.code, "answer.code", 200),
        ...(value.message === undefined ? {} : { message: text(value.message, "answer.message", 200) }),
        ok: scalars(value.ok, "answer.ok"),
        ...(value.signedOut === undefined ? {} : { signedOut: scalars(value.signedOut, "answer.signedOut") }),
    };
}

const SIGNER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const SIGNER_SCRIPT_MAX = 20_000;
const QUERY_NAME = /^[A-Za-z0-9_.\-[\]]{1,60}$/;

/** A pack's signer: an id, the query names it writes, its script (shown whole on the card) and its time limit. */
function signer(value: unknown, index: number): PackSigner {
    const what = `signers[${index}]`;

    if (!isObject(value)) {
        return bad(`${what} is {id, adds, script, ms?}: a script the pack carries, run in the site's page at each call.`);
    }

    const id = text(value.id, `${what}.id`, 40);

    if (!SIGNER_ID.test(id)) {
        bad(`${what}.id ${id}: lower case letters and digits, dashes inside.`);
    }

    if (!Array.isArray(value.adds) || value.adds.length === 0 || value.adds.length > 8 || !value.adds.every((each) => typeof each === "string" && QUERY_NAME.test(each))) {
        bad(`${what}.adds is a list of the query names it writes (1 to 8), such as ["sig", "ts"].`);
    }

    const ms = value.ms;

    if (ms !== undefined && (typeof ms !== "number" || !Number.isInteger(ms) || ms < 100 || ms > SIGNER_MS_MAX)) {
        bad(`${what}.ms is a whole number of milliseconds from 100 to ${SIGNER_MS_MAX}.`);
    }

    return { id, adds: [...new Set(value.adds as string[])], script: text(value.script, `${what}.script`, SIGNER_SCRIPT_MAX), ...(ms === undefined ? {} : { ms: ms as number }) };
}

/** A pack as given (by Pi, or read back), checked whole; its signers are scripts it carries. */
export function parsePack(value: unknown): SitePack {
    if (!isObject(value)) {
        return bad("A site pack is an object: {id, name, origins, home, signIn?, signedIn?, answer?, signers?, terms?}.");
    }

    const id = text(value.id, "id", SITE_ID_MAX);

    if (!SITE_ID.test(id)) {
        bad(`id ${id}: lower case letters and digits, dashes inside, ${SITE_ID_MAX} at most.`);
    }

    if (!Array.isArray(value.origins) || value.origins.length === 0 || !value.origins.every((each) => typeof each === "string" && HOST.test(each.toLowerCase()))) {
        bad("origins is a list of host names (example.com covers its sub-domains).");
    }

    const origins = (value.origins as string[]).map((each) => each.toLowerCase());
    const pack: SitePack = { id, name: text(value.name, "name", 60), origins, home: httpsUrl(value.home, "home") };

    requireOnSite(pack.home, pack, "home");

    if (value.signIn !== undefined) {
        if (!isObject(value.signIn) || (value.signIn.page === undefined && value.signIn.qr === undefined)) {
            bad("signIn is {page?, qr?}: a sign-in page for the Browser panel, a QR code for a card, or both.");
        }

        const signIn = value.signIn as Json;

        pack.signIn = {
            ...(signIn.page === undefined ? {} : { page: httpsUrl(signIn.page, "signIn.page") }),
            ...(signIn.qr === undefined ? {} : { qr: qr(signIn.qr) }),
        };

        if (pack.signIn.qr !== undefined) {
            requireOnSite(pack.signIn.qr.generate, pack, "signIn.qr.generate");
            requireOnSite(pack.signIn.qr.poll.replace("{key}", "x"), pack, "signIn.qr.poll");
        }
    }

    if (value.signedIn !== undefined) {
        pack.signedIn = check(value.signedIn, "signedIn");
        requireOnSite(pack.signedIn.url, pack, "signedIn.url");
    }

    if (value.answer !== undefined) {
        pack.answer = answer(value.answer);
    }

    if (value.signers !== undefined) {
        if (!Array.isArray(value.signers) || value.signers.length > 4) {
            bad("signers is a list of at most 4 signers: [{id, adds, script, ms?}].");
        }

        const signers = (value.signers as unknown[]).map((each, index) => signer(each, index));
        const ids = signers.map((each) => each.id);
        const twice = ids.filter((id, index) => ids.indexOf(id) !== index);

        if (twice.length > 0) {
            bad(`Two signers are called ${twice[0]}.`);
        }

        if (signers.length > 0) {
            pack.signers = signers;
        }
    }

    const terms = optionalText(value.terms, "terms", 400);

    if (terms !== undefined) {
        pack.terms = terms;
    }

    return pack;
}

/** The `{name}` parts of a template. */
export function placeholders(template: string): string[] {
    return [...new Set([...template.matchAll(/\{([a-z][a-z0-9_]*)\}/g)].map((match) => match[1]!))];
}

function param(name: string, value: unknown): SiteParam {
    if (!PARAM_NAME.test(name)) {
        bad(`Parameter ${name}: lower case letters, digits and underscores.`);
    }

    if (!isObject(value) || !["string", "integer", "number", "boolean"].includes(value.type as string)) {
        bad(`Parameter ${name} is {type: string | integer | number | boolean, description, enum?, default?}.`);
    }

    const given = value as Json;
    const out: SiteParam = { type: given.type as SiteParam["type"], description: text(given.description, `Parameter ${name}'s description`, 300) };

    if (given.enum !== undefined) {
        if (!Array.isArray(given.enum) || !given.enum.every((each) => typeof each === "string") || given.enum.length === 0) {
            bad(`Parameter ${name}'s enum is a list of texts.`);
        }

        out.enum = [...(given.enum as string[])];
    }

    if (given.default !== undefined) {
        if (!["string", "number", "boolean"].includes(typeof given.default)) {
            bad(`Parameter ${name}'s default is a text, a number or true/false.`);
        }

        out.default = given.default as string | number | boolean;
    }

    return out;
}

function step(value: unknown, index: number): UiStep {
    const what = `Step ${index + 1}`;

    if (!isObject(value)) {
        return bad(`${what} is an object with do: open, click, type, press or wait.`);
    }

    const role = value.role === undefined ? {} : { role: text(value.role, `${what}'s role`, 40) };

    switch (value.do) {
        case "open":
            return { do: "open", url: httpsUrl(value.url, `${what}'s url`) };
        case "click":
            return { do: "click", ...role, name: text(value.name, `${what}'s name`, 200) };
        case "type":
            return { do: "type", ...role, name: text(value.name, `${what}'s name`, 200), text: text(value.text, `${what}'s text`, 2000) };
        case "press":
            if (!(KEYS as readonly unknown[]).includes(value.key)) {
                bad(`${what}'s key is one of ${KEYS.join(", ")}.`);
            }

            return { do: "press", key: value.key as (typeof KEYS)[number] };
        case "wait": {
            const ms = value.ms;

            if (ms !== undefined && (typeof ms !== "number" || !Number.isInteger(ms) || ms < 0 || ms > 30_000)) {
                bad(`${what}'s ms is a whole number up to 30000.`);
            }

            if (value.text === undefined && value.selector === undefined && ms === undefined) {
                bad(`${what} waits for a text, a selector, or ms.`);
            }

            return {
                do: "wait",
                ...(value.text === undefined ? {} : { text: text(value.text, `${what}'s text`, 200) }),
                ...(value.selector === undefined ? {} : { selector: text(value.selector, `${what}'s selector`, 300) }),
                ...(ms === undefined ? {} : { ms: ms as number }),
            };
        }
        default:
            return bad(`${what}'s do is open, click, type, press or wait.`);
    }
}

function output(value: unknown): SiteOutput {
    if (!isObject(value)) {
        return bad("output is {path?, fields?, limit?, text?}.");
    }

    const out: SiteOutput = {};

    if (value.path !== undefined) {
        out.path = text(value.path, "output.path", 200);
    }

    if (value.fields !== undefined) {
        if (!isObject(value.fields) || Object.keys(value.fields).length === 0 || !Object.values(value.fields).every((each) => typeof each === "string" && each !== "")) {
            bad("output.fields maps names to paths inside each item: {title: \"title\", plays: \"stat.view\"}.");
        }

        out.fields = { ...(value.fields as Record<string, string>) };
    }

    if (value.limit !== undefined) {
        if (typeof value.limit !== "number" || !Number.isInteger(value.limit) || value.limit < 1 || value.limit > 200) {
            bad("output.limit is a whole number from 1 to 200.");
        }

        out.limit = value.limit as number;
    }

    if (value.text !== undefined) {
        if (value.text !== "plain") {
            bad('output.text is "plain" (HTML tags out), or left out.');
        }

        out.text = "plain";
    }

    return out;
}

function read(value: unknown): UiRead {
    if (!isObject(value)) {
        return bad("read is {list, fields, limit?, allowEmpty?}.");
    }

    if (!isObject(value.fields) || Object.keys(value.fields).length === 0 || !Object.values(value.fields).every((each) => typeof each === "string")) {
        bad('read.fields maps names to a selector inside each item: "css", "css@attr", "@attr", or "" for its text.');
    }

    if (value.limit !== undefined && (typeof value.limit !== "number" || !Number.isInteger(value.limit) || value.limit < 1 || value.limit > 200)) {
        bad("read.limit is a whole number from 1 to 200.");
    }

    return {
        list: text(value.list, "read.list", 300),
        fields: { ...(value.fields as Record<string, string>) },
        ...(value.limit === undefined ? {} : { limit: value.limit as number }),
        ...(value.allowEmpty === true ? { allowEmpty: true } : {}),
    };
}

/**
 * A tool as given, checked whole against its pack: every address on the site's origins, every `{name}` a parameter,
 * the signer one the pack has, and an effect that fits what it does (a request other than GET, an address of paying,
 * a click on a control named delete, send, pay or book is never `read`).
 */
export function parseTool(value: unknown, pack: SitePack): SiteTool {
    if (!isObject(value)) {
        return bad("A site tool is an object.");
    }

    const name = text(value.name, "name", 40);

    if (!TOOL_NAME.test(name)) {
        bad(`Tool name ${name}: lower case letters, digits and underscores, starting with a letter.`);
    }

    if (!(SITE_EFFECTS as readonly unknown[]).includes(value.effect)) {
        bad(`effect is one of ${SITE_EFFECTS.join(", ")}: read runs by itself, the others ask the owner at each call.`);
    }

    const params: Record<string, SiteParam> = {};

    if (value.params !== undefined) {
        if (!isObject(value.params)) {
            bad("params maps each parameter's name to {type, description, enum?, default?}.");
        }

        for (const [key, each] of Object.entries(value.params as Json)) {
            params[key] = param(key, each);
        }
    }

    const required = value.required === undefined ? [] : value.required;

    if (!Array.isArray(required) || !required.every((each) => typeof each === "string" && each in params)) {
        bad("required lists parameters it has.");
    }

    const base = {
        site: pack.id,
        name,
        description: text(value.description, "description", DESCRIPTION_MAX),
        params,
        required: [...(required as string[])],
        effect: value.effect as SiteEffect,
        ...(value.page === undefined ? {} : { page: httpsUrl(value.page, "page") }),
    };
    const known = new Set(Object.keys(params));
    const unknownIn = (template: string, what: string) => {
        const missing = placeholders(template).filter((each) => !known.has(each));

        if (missing.length > 0) {
            bad(`${what} uses ${missing.map((each) => `{${each}}`).join(", ")}, which are not parameters.`);
        }
    };

    if (base.page !== undefined) {
        unknownIn(base.page, "page");
        requireOnSite(fillUrl(base.page, {}, true), pack, "page");
    }

    if (value.mode === "api") {
        if (!isObject(value.request)) {
            bad("An API tool's request is {method, url, body?, contentType?, signer?}.");
        }

        const given = value.request as Json;

        if (!(METHODS as readonly unknown[]).includes(given.method)) {
            bad(`request.method is one of ${METHODS.join(", ")}.`);
        }

        const request: ApiRequest = { method: given.method as ApiRequest["method"], url: httpsUrl(given.url, "request.url") };

        unknownIn(request.url, "request.url");
        requireOnSite(fillUrl(request.url, {}, true), pack, "request.url");

        if (given.body !== undefined) {
            request.body = text(given.body, "request.body", 20_000);
            unknownIn(request.body, "request.body");
        }

        if (given.contentType !== undefined) {
            request.contentType = text(given.contentType, "request.contentType", 100);
        }

        if (given.signer !== undefined) {
            const signer = text(given.signer, "request.signer", 60);

            if (!(pack.signers ?? []).some((each) => each.id === signer)) {
                bad(`request.signer ${signer} is not one of ${pack.name}'s signers (${(pack.signers ?? []).map((each) => each.id).join(", ") || "none: add one to the pack with site_pack_save"}).`);
            }

            request.signer = signer;
        }

        if (base.effect === "read" && request.method !== "GET") {
            bad(`A ${request.method} request changes things on most sites: give its effect (send, pay, book or delete); read is for GET.`);
        }

        const paying = riskyAddress(request.url);

        if (base.effect === "read" && paying !== undefined) {
            bad(`request.url speaks of ${paying}: its effect is not read.`);
        }

        return { ...base, mode: "api", request, ...(value.output === undefined ? {} : { output: output(value.output) }) };
    }

    if (value.mode === "ui") {
        if (!Array.isArray(value.steps) || value.steps.length === 0 || value.steps.length > STEPS_MAX) {
            bad(`A UI tool's steps are a list of 1 to ${STEPS_MAX}.`);
        }

        const steps = (value.steps as unknown[]).map(step);

        steps.forEach((each, index) => {
            if (each.do === "open") {
                unknownIn(each.url, `Step ${index + 1}'s url`);
                requireOnSite(fillUrl(each.url, {}, true), pack, `Step ${index + 1}'s url`);
            }

            if (each.do === "type") {
                unknownIn(each.text, `Step ${index + 1}'s text`);
            }

            if (each.do === "click" && base.effect === "read") {
                const word = riskyWord(each.name);

                if (word !== undefined) {
                    bad(`Step ${index + 1} clicks "${each.name}" (${word}): its effect is not read.`);
                }
            }
        });

        return { ...base, mode: "ui", steps, read: read(value.read) };
    }

    return bad('mode is "api" (the site\'s own request, first choice) or "ui" (steps on the page, when it has no API).');
}

/** A call's arguments checked against the tool's parameters, with defaults; what is wrong is said, nothing dropped. */
export function callArgs(tool: SiteTool, args: Record<string, unknown>): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {};
    const unknown = Object.keys(args).filter((key) => !(key in tool.params));

    if (unknown.length > 0) {
        throw new SiteError("setup", `${unknown.join(", ")}: not parameters of this tool (${Object.keys(tool.params).join(", ") || "none"}).`);
    }

    for (const [key, spec] of Object.entries(tool.params)) {
        const given = args[key] ?? spec.default;

        if (given === undefined) {
            if (tool.required.includes(key)) {
                throw new SiteError("setup", `${key} is needed: ${spec.description}`);
            }

            continue;
        }

        const ok =
            spec.type === "string"
                ? typeof given === "string"
                : spec.type === "boolean"
                  ? typeof given === "boolean"
                  : typeof given === "number" && Number.isFinite(given) && (spec.type === "number" || Number.isInteger(given));

        if (!ok) {
            throw new SiteError("setup", `${key} is ${spec.type === "integer" ? "a whole number" : `a ${spec.type}`}.`);
        }

        if (spec.enum !== undefined && !spec.enum.includes(String(given))) {
            throw new SiteError("setup", `${key} is one of ${spec.enum.join(", ")}.`);
        }

        out[key] = given as string | number | boolean;
    }

    return out;
}

/**
 * A URL template filled in: each `{name}` encoded for where it is. A query parameter whose whole value is `{name}`
 * goes when that argument is not given; any other `{name}` not given is refused (`loose`: left as `x`, to check a template).
 */
export function fillUrl(template: string, args: Record<string, string | number | boolean>, loose = false): string {
    const [head, query = ""] = template.split(/\?(.*)/s, 2) as [string, string?];
    const value = (name: string) => {
        if (name in args) {
            return String(args[name]);
        }

        if (loose) {
            return "x";
        }

        throw new SiteError("setup", `{${name}} has no value.`);
    };
    const path = head.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, name: string) => encodeURIComponent(value(name)));

    if (query === "") {
        return path;
    }

    const parts = query
        .split("&")
        .filter((part) => part !== "")
        .flatMap((part) => {
            const [rawName, rawValue = ""] = part.split(/=(.*)/s, 2) as [string, string?];
            const whole = /^\{([a-z][a-z0-9_]*)\}$/.exec(rawValue)?.[1];

            if (whole !== undefined && !(whole in args) && !loose) {
                return [];
            }

            return [`${rawName}=${rawValue.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, name: string) => encodeURIComponent(value(name)))}`];
        });

    return parts.length === 0 ? path : `${path}?${parts.join("&")}`;
}

/** A body template filled in: in JSON each `{name}` as JSON's string text, else encoded as a form's value. */
export function fillBody(template: string, args: Record<string, string | number | boolean>, contentType: string | undefined): string {
    const json = /json/i.test(contentType ?? "") || /^\s*[{[]/.test(template);

    return template.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, name: string) => {
        if (!(name in args)) {
            throw new SiteError("setup", `{${name}} has no value.`);
        }

        return json ? JSON.stringify(String(args[name])).slice(1, -1) : encodeURIComponent(String(args[name]));
    });
}

/** A text filled in as typed (a UI step's): no encoding. */
export function fillText(template: string, args: Record<string, string | number | boolean>): string {
    return template.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, name: string) => {
        if (!(name in args)) {
            throw new SiteError("setup", `{${name}} has no value.`);
        }

        return String(args[name]);
    });
}

/**
 * The value at `path` in JSON: dots between names (`data.result`), a number for a list's item (`list.0`), and `[]`
 * after a name for each item of its list (`pages[].part`). Undefined when it is not there.
 */
export function readPath(value: unknown, path: string): unknown {
    if (path === "" || path === ".") {
        return value;
    }

    const [first, ...rest] = path.split(".");
    const each = first!.endsWith("[]");
    const key = each ? first!.slice(0, -2) : first!;
    const here = key === "" ? value : Array.isArray(value) && /^\d+$/.test(key) ? value[Number(key)] : isObject(value) ? value[key] : undefined;

    if (each) {
        return Array.isArray(here) ? here.map((item) => readPath(item, rest.join("."))) : undefined;
    }

    return rest.length === 0 ? here : readPath(here, rest.join("."));
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** HTML tags out of a text (a search's `<em class="keyword">`), and its common entities read. */
export function plain(text: string): string {
    return text.replace(/<[^>]*>/g, "").replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
        if (name.startsWith("#x")) {
            return String.fromCodePoint(parseInt(name.slice(2), 16));
        }

        if (name.startsWith("#") && name !== "#39") {
            return String.fromCodePoint(Number(name.slice(1)));
        }

        return ENTITIES[name.toLowerCase()] ?? whole;
    });
}

function cleaned(value: unknown, plainText: boolean): unknown {
    if (!plainText) {
        return value;
    }

    if (typeof value === "string") {
        return plain(value);
    }

    if (Array.isArray(value)) {
        return value.map((each) => cleaned(each, true));
    }

    if (isObject(value)) {
        return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, cleaned(each, true)]));
    }

    return value;
}

/**
 * What an API tool gives from the site's JSON: the value at `output.path` (each item's `fields`, `limit` of a list),
 * or the whole answer. A path, or every item lacking a field, that is not there means the site changed: `broken`.
 */
export function project(json: unknown, output: SiteOutput | undefined, step: number): unknown {
    if (output === undefined) {
        return json;
    }

    const at = output.path === undefined ? json : readPath(json, output.path);

    if (at === undefined) {
        throw new SiteError("broken", `The answer has no ${output.path}: the site changed what it answers.`, step);
    }

    const plainText = output.text === "plain";
    const fields = output.fields;
    const pick = (item: unknown) => (fields === undefined ? cleaned(item, plainText) : Object.fromEntries(Object.entries(fields).map(([key, path]) => [key, cleaned(readPath(item, path), plainText)])));

    if (Array.isArray(at)) {
        const items = at.slice(0, output.limit ?? 20);

        if (fields !== undefined && items.length > 0) {
            const missing = Object.entries(fields)
                .filter(([, path]) => items.every((item) => readPath(item, path) === undefined))
                .map(([key, path]) => `${key} (${path})`);

            if (missing.length > 0) {
                throw new SiteError("broken", `No item of ${output.path ?? "the answer"} has ${missing.join(", ")}: the site changed what it answers.`, step);
            }
        }

        return items.map(pick);
    }

    if (fields !== undefined) {
        const missing = Object.entries(fields)
            .filter(([, path]) => readPath(at, path) === undefined)
            .map(([key, path]) => `${key} (${path})`);

        if (missing.length === Object.keys(fields).length) {
            throw new SiteError("broken", `${output.path ?? "The answer"} has none of ${missing.join(", ")}: the site changed what it answers.`, step);
        }
    }

    return pick(at);
}

/**
 * A pack as the owner reads it on a card and in a diff: its JSON with each signer's script out, then each script whole
 * under a line naming it (a script in JSON is one long line).
 */
export function packText(pack: SitePack): string {
    const signers = pack.signers ?? [];
    const shown = signers.length === 0 ? pack : { ...pack, signers: signers.map(({ script: _script, ...rest }) => ({ ...rest, script: "(below)" })) };

    return [JSON.stringify(shown, null, 2), ...signers.map((each) => `\n// signer ${each.id}: writes ${each.adds.join(", ")}; runs in ${pack.name}'s page\n${each.script}`)].join("\n");
}

/** What a tool asks the site, in a line each, for the owner's card. */
export function toolRequests(tool: SiteTool): string[] {
    if (tool.mode === "api") {
        return [`${tool.request.method} ${tool.request.url}${tool.request.signer === undefined ? "" : ` (signed again by the pack's signer ${tool.request.signer} at each call)`}${tool.request.body === undefined ? "" : ` with body ${tool.request.body}`}`];
    }

    return tool.steps.map((each, index) => {
        switch (each.do) {
            case "open":
                return `${index + 1}. open ${each.url}`;
            case "click":
                return `${index + 1}. click ${each.role ?? "control"} "${each.name}"`;
            case "type":
                return `${index + 1}. type "${each.text}" into ${each.role ?? "field"} "${each.name}"`;
            case "press":
                return `${index + 1}. press ${each.key}`;
            default:
                return `${index + 1}. wait for ${each.text === undefined ? (each.selector === undefined ? `${each.ms ?? 0} ms` : each.selector) : `"${each.text}"`}`;
        }
    });
}

/** The tool's parameters as the JSON schema Pi's tool declares. */
export function toolSchema(tool: SiteTool): Record<string, unknown> {
    return {
        type: "object",
        properties: Object.fromEntries(
            Object.entries(tool.params).map(([key, spec]) => [
                key,
                { type: spec.type, description: spec.description, ...(spec.enum === undefined ? {} : { enum: spec.enum }), ...(spec.default === undefined ? {} : { default: spec.default }) },
            ]),
        ),
        ...(tool.required.length === 0 ? {} : { required: tool.required }),
        additionalProperties: false,
    };
}
