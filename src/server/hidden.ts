/**
 * What extensions add to the commands Pi runs, and hide from what comes back (pi-pocket 0.22.0's extension points,
 * experimental; ported from its `src/server/hidden.ts`, commits 46d7353 and 8fe0121 with the review fixes cdef41e and
 * c5d649f):
 *
 * - `HiddenValues`: values an extension hides from what Pi and people read (`host.hide`). Each shows as `[label]`. They
 *   go through the same redaction as the owner's secrets (`secrets.ts`): command output as it streams
 *   (`Secrets.guard`), every tool's result (the secrets extension's `afterTool` hook), and people's messages to Pi
 *   (`Commands.submit`, `resend`). A `!` command that holds one is refused (`shell.ts`).
 * - `CommandEnvs`: environment variables an extension gives one command, by what it runs and where (`host.commandEnv`).
 *   A secrets extension puts a key into `$NAME` for the commands that name it, so the value never goes through Pi. They
 *   reach every command a session runs through its environment (`withCommandEnvs`): bash, `!` commands, goal checks.
 *
 * This keeps values out of transcripts by accident and by default: it is no boundary against a command that transforms
 * a value on purpose.
 */
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ExecutionEnv, ShellExecOptions, ShellOutputInfo } from "@earendil-works/pi-durable/env";
import { hideSecrets, secretTail } from "./secret-scan.ts";
import { MIN_RANDOM_BITS, randomBits } from "../../web/secret-strength.js";

/** The shortest value an extension hides: shorter ones would turn up by chance in ordinary output. */
export const MIN_HIDDEN = 4;
/** The longest. */
export const MAX_HIDDEN = 4096;
/** The most values hidden at once, across the app. */
export const MAX_HIDDEN_VALUES = 2000;
const LABEL = /^[A-Za-z0-9 _.:-]{1,60}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** How long a `host.commandEnv` provider may take for one command. Tests shorten it. */
export const commandEnvLimits = { providerMs: 5000 };
/** The most bytes of variables extensions add to one command. */
const MAX_ENV_BYTES = 256 * 1024;

export interface HiddenValue {
    /** The text to hide. */
    value: string;
    /** What shows in its place, as `[label]`, such as `secret GITHUB_TOKEN`. */
    label: string;
    /** Only in this session; absent: in every session. */
    conversationId?: number;
}

/**
 * A text that output must not show, and what shows instead. `form`: the text is a token, one of an owner's secret's forms
 * (PP-657): it is replaced where it stands alone (`bounded`), and a part of it where the part looks random and stands
 * alone, or holds too much randomness to be there by chance (`Fragments`). Without it, anywhere.
 */
export type Replacement = { text: string; replacement: string; form?: TokenForm };

/** How a secret's value is written in a form: as it is, base64, base64url, or URL-encoded. */
export type TokenForm = "raw" | "base64" | "base64url" | "uri";

/** A token's alphabet: `word` `[A-Za-z0-9_-]` (a raw value, base64url, URL-encoded), or `base64` `[A-Za-z0-9+/]`. */
type TokenKind = "word" | "base64";

const kindOf = (form: TokenForm): TokenKind => (form === "base64" ? "base64" : "word");

/**
 * A part of a value that holds this many bits of randomness (`randomBits`, about 10 random characters) is hidden wherever
 * it shows, inside a longer token too: no text holds it by chance (`echo $TOKEN | base64` writes most of the token's
 * base64 inside a longer one).
 */
const SURE_BITS = 48;

/**
 * The part of a secret's value that characters `from` to `to` of its form `text` write: themselves; base64's whole groups
 * of 4 that overlap them, decoded; URL-encoding's whole escapes among them, decoded. Only to count its randomness: a
 * character cut at an end is let be.
 */
function rawOf(form: TokenForm, text: string, from: number, to: number): string {
    if (form === "raw") {
        return text.slice(from, to);
    }

    if (form === "uri") {
        // Not an escape's last characters at the start, nor its first at the end.
        const start = text[from - 1] === "%" ? from + 2 : text[from - 2] === "%" ? from + 1 : from;
        const end = text[to - 1] === "%" ? to - 1 : text[to - 2] === "%" ? to - 2 : to;
        const piece = text.slice(start, Math.max(start, end));

        try {
            return decodeURIComponent(piece);
        } catch {
            return piece;
        }
    }

    const start = Math.floor(from / 4) * 4;
    const end = Math.min(text.length, Math.ceil(to / 4) * 4);

    return Buffer.from(text.slice(start, end), form).toString("latin1");
}

const isWordChar = (code: number) =>
    (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 45;
const isBase64Char = (code: number) =>
    (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 43 || code === 47;

/** Whether a character before (or, with `after`, after) a token of `kind` would make it part of a longer one. */
function joins(kind: TokenKind, code: number, after: boolean): boolean {
    // Base64's padding comes only at its end.
    return kind === "word" ? isWordChar(code) : isBase64Char(code) || (after && code === 61);
}

/**
 * Whether a `kind` token found in `text` from `start` to `end` stands alone (PP-657): the character before it and the one
 * after it are not of its alphabet, so it is not a piece of a longer token (a base64 blob, a URL's path, another key).
 * Before it, an escape (`\n` in a JSON string) or a URL-encoded character (`%22`) counts as a break too. `lead`: what
 * came before `text` (what a stream sent already). The end of `text` is a break; a stream that may go on holds a token
 * there back instead (`replaceWhole`'s `more`).
 */
function bounded(text: string, start: number, end: number, kind: TokenKind, lead = ""): boolean {
    if (end < text.length && joins(kind, text.charCodeAt(end), true)) {
        return false;
    }

    const before = start >= 3 ? text.slice(start - 3, start) : (lead + text.slice(0, start)).slice(-3);
    const last = before.charCodeAt(before.length - 1);

    if (before === "" || !joins(kind, last, false)) {
        return true;
    }

    return before[before.length - 2] === "\\" || /^%[0-9A-Fa-f]{2}$/.test(before);
}

type Hidden = { value: string; replacement: string; conversationId?: number };

export class HiddenValues {
    readonly #values = new Set<Hidden>();
    /**
     * Each session's replacements, longest first, until a value is added or taken away: the same list each time, so
     * what is built from it to find parts of values (`Fragments`) is built once.
     */
    readonly #lists = new Map<string, Replacement[]>();
    /** The session a conversation belongs to: a subagent's values are its session's. */
    readonly #rootOf: (conversationId: number) => number;

    constructor(rootOf: (conversationId: number) => number = (id) => id) {
        this.#rootOf = rootOf;
    }

    /** Hide a value until the returned function is called. A value out of bounds throws. */
    add(hidden: HiddenValue): () => void {
        const { value, label, conversationId } = hidden ?? ({} as HiddenValue);

        if (typeof value !== "string" || value.length < MIN_HIDDEN || value.length > MAX_HIDDEN) {
            throw new Error(`host.hide: a value is ${MIN_HIDDEN} to ${MAX_HIDDEN} characters of text`);
        }

        if (typeof label !== "string" || !LABEL.test(label)) {
            throw new Error("host.hide: a label is 1 to 60 letters, digits, spaces, and _ . : -");
        }

        if (conversationId !== undefined && (!Number.isSafeInteger(conversationId) || conversationId < 1)) {
            throw new Error("host.hide: conversationId is a session's id");
        }

        if (this.#values.size >= MAX_HIDDEN_VALUES) {
            throw new Error(`host.hide: ${MAX_HIDDEN_VALUES} values are hidden already`);
        }

        const entry: Hidden = {
            value,
            replacement: `[${label}]`,
            ...(conversationId === undefined ? {} : { conversationId }),
        };

        this.#values.add(entry);
        this.#lists.clear();

        return () => {
            if (this.#values.delete(entry)) {
                this.#lists.clear();
            }
        };
    }

    /** The values hidden in a session, as replacements, longest first: the same list while none is added or taken away. */
    for(conversationId: ConversationId | number): readonly Replacement[] {
        const id = Number(conversationId);
        // By the session too: a subagent's is known only once it is linked.
        const root = this.#rootOf(id);
        const key = `${id}:${root}`;
        const known = this.#lists.get(key);

        if (known !== undefined) {
            return known;
        }

        const list = longestFirst(
            [...this.#values]
                .filter((each) => each.conversationId === undefined || each.conversationId === id || each.conversationId === root)
                .map((each) => ({ text: each.value, replacement: each.replacement })),
        );

        if (this.#lists.size >= 1000) {
            this.#lists.clear();
        }

        this.#lists.set(key, list);

        return list;
    }

    /** `text` with each value hidden in the session replaced, and each part of one (`replaceAll`). */
    replace(text: string, conversationId: ConversationId | number): string {
        return replaceAll(text, this.for(conversationId));
    }
}

/** Replacements longest first, so a value inside a longer one does not split it. */
export function longestFirst(replacements: readonly Replacement[]): Replacement[] {
    return [...replacements].sort((a, b) => b.text.length - a.text.length);
}

/**
 * `text` with each replacement made, in the order given (longest first: `longestFirst`), and then each part of a value
 * left, of `MIN_FRAGMENT` characters or more (`Fragments`). Give the same list each time where you can: what finds the
 * parts is built once for each list.
 */
export function replaceAll(text: string, replacements: readonly Replacement[], lead = ""): string {
    const whole = replaceWhole(text, replacements, lead).text;

    return whole.length < MIN_FRAGMENT ? whole : fragmentsOf(replacements).hide(whole, lead);
}

/**
 * `text` with each whole value replaced, in the order given; a token only where it stands alone (`bounded`, with `lead`
 * before the text). With `more` (a stream that may go on), a token that reaches the end of the text and may be the start
 * of a longer one is left as it is, with what follows it: `held` is how many characters at the end wait for more.
 */
function replaceWhole(text: string, replacements: readonly Replacement[], lead = "", more = false): { text: string; held: number } {
    let out = text;
    // What waits for more: a token at the end, and what came after it.
    let frozen = "";

    for (const each of replacements) {
        if (!out.includes(each.text)) {
            continue;
        }

        const kind = each.form === undefined ? undefined : kindOf(each.form);

        if (kind === undefined) {
            out = out.split(each.text).join(each.replacement);
            continue;
        }

        let result = "";
        let from = 0;
        // The text after `out`, for the boundary at its end.
        const tail = out + frozen.slice(0, 1);

        for (let at = out.indexOf(each.text); at !== -1; at = out.indexOf(each.text, at + 1)) {
            const end = at + each.text.length;

            if (at < from) {
                continue;
            }

            // At the end of what came so far: what comes next decides.
            if (more && frozen === "" && end === out.length) {
                if (bounded(tail, at, end, kind, lead)) {
                    frozen = out.slice(at);
                    result += out.slice(from, at);
                    from = out.length;
                    break;
                }

                continue;
            }

            if (bounded(tail, at, end, kind, lead)) {
                result += out.slice(from, at) + each.replacement;
                from = end;
            }
        }

        out = result + out.slice(from);
    }

    return { text: out + frozen, held: frozen.length };
}

/**
 * The shortest part of a hidden value that is hidden on its own (PP-582): a start or an end a command cut off (`head -c`,
 * `cut -c`, a log line cut short), a middle, or the lines of a value `fold` split. Shorter parts of random text turn up
 * by chance; a part of 12 says little of a key, and a whole key is far longer.
 */
export const MIN_FRAGMENT = 12;
/** The most parts indexed for one list; past it, every second (third, …) start is, and a part must be that much longer. */
const MAX_GRAMS = 300_000;
/** The most values one part is looked up in: a part many values share says nothing of any one. */
const MAX_SHARED = 8;
/**
 * A key's public start, as providers write them (`sk-ant-oat01-`, `github_pat_`, `sk-or-v1-`): lowercase words, each
 * ending in `-` or `_`. Alone it says nothing of the key, so a part that is only that is not hidden.
 */
const PUBLIC_PREFIX = /^(?:[a-z]{2,10}[0-9]{0,3}[-_]){1,4}/;
/** A header's word before a token (`Bearer `, `Basic `): ordinary text shares it, and what follows it too, often. */
const SCHEME_WORD = /^(?:Bearer|Basic|Token|token|Bot) +/;
/** A URL's scheme and authority (userinfo, host, port), up to its path, query or fragment. */
const URL_START = /^[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/([^/?#\s]*)/;
/** A path segment that is a word (`/api`, `/v2`, `/services`, `/incidents`), with a segment after it: no key looks so. */
const WORD_SEGMENT = /\/[a-z]+(?:-[a-z]+)*[0-9]{0,2}(?=\/)/y;
/** How far into the part past a URL's or a header word's public start a part of the value must reach (PP-589). */
const MIN_REACH = 8;

/**
 * Where the part of `value` that is secret starts, and how far into it a part must reach to be hidden on its own
 * (PP-589): text shares a URL's scheme, host and port, and the words its path starts with, and a header word, and what
 * follows those is not random from its first character, so a part must reach `MIN_REACH` characters past them. A key's
 * provider prefix (`sk-ant-oat01-`) is followed by random characters, so one past it is enough.
 */
function publicPart(value: string): { length: number; reach: number } {
    const url = URL_START.exec(value);

    if (url !== null) {
        // A userinfo (`user:password@`) is secret: only the scheme before it is public.
        if (url[1]!.includes("@")) {
            return { length: value.indexOf("//") + 2, reach: MIN_REACH };
        }

        let length = url[0].length;

        WORD_SEGMENT.lastIndex = length;

        while (WORD_SEGMENT.exec(value) !== null) {
            length = WORD_SEGMENT.lastIndex;
        }

        // The slash before a secret segment is public too.
        return { length: value[length] === "/" ? length + 1 : length, reach: MIN_REACH };
    }

    // A header word, and the key's provider prefix after it (`Bearer sk-ant-oat01-`).
    const word = SCHEME_WORD.exec(value)?.[0].length ?? 0;
    const prefix = PUBLIC_PREFIX.exec(value.slice(word))?.[0].length ?? 0;
    const length = word + (prefix <= 20 && value.length - word - prefix >= 8 ? prefix : 0);

    return { length, reach: word > 0 ? MIN_REACH : 1 };
}

/**
 * A part of a value that is secret, and how far into it a part of the value must reach to be hidden on its own; and the
 * part of the value a part found there may grow to (`zone`: a JSON string, a key's body), so what is around it shows.
 */
type Span = { start: number; end: number; reach: number; zone: Zone };
type Zone = { start: number; end: number };

/**
 * The parts of `value` that are secret (PP-590). A value with structure shares most of itself with ordinary text: a
 * service account's JSON its field names, its `"type": "service_account"` and its URLs, a PEM key its armor lines and
 * the DER start every key of its kind has. There only the secret values are (`jsonSpans`, `pemSpans`), and a part must
 * reach `MIN_REACH` characters into one. Any other value is secret past its public start (`publicPart`).
 */
function secretSpans(value: string): Span[] {
    const structured = structuredSpans(value) ?? encodedSpans(value);

    if (structured !== undefined) {
        return structured;
    }

    const { length, reach } = publicPart(value);

    return [{ start: length, end: value.length, reach, zone: { start: 0, end: value.length } }];
}

function structuredSpans(value: string): Span[] | undefined {
    return jsonSpans(value) ?? pemSpans(value, 0, value.length);
}

/**
 * The secret parts of a value's base64 or URL-encoded form (`Secrets` hides those too) whose value has structure: its
 * value's, where they are in the form. Base64 holds 3 bytes in 4 characters: a character that holds a bit of a secret
 * byte is secret.
 */
function encodedSpans(form: string): Span[] | undefined {
    let decoded: string | undefined;
    /** Where a byte of the value is in the form, as where its first character starts, and where its last one ends. */
    let from: (byte: number) => number;
    let to: (byte: number) => number;

    if (/%[0-9A-Fa-f]{2}/.test(form)) {
        try {
            decoded = decodeURIComponent(form);
        } catch {
            return undefined;
        }

        // encodeURIComponent writes each byte as one character or as %XX.
        const places: number[] = [];

        for (let at = 0; at < form.length; at += form[at] === "%" ? 3 : 1) {
            places.push(at);
        }

        places.push(form.length);
        from = (byte) => places[byte]!;
        to = (byte) => places[byte]!;
    } else if (form.length >= MIN_FRAGMENT && /^[A-Za-z0-9+/_-]+={0,2}$/.test(form)) {
        decoded = Buffer.from(form, /[-_]/.test(form) ? "base64url" : "base64").toString("utf8");

        const length = form.replace(/=+$/, "").length;

        from = (byte) => Math.min(Math.floor(byte / 3) * 4, length);
        to = (byte) => Math.min(Math.ceil(byte / 3) * 4, length);
    } else {
        return undefined;
    }

    const spans = decoded === form ? undefined : structuredSpans(decoded);

    if (spans === undefined) {
        return undefined;
    }

    // Where each character of the value starts, in UTF-8 bytes.
    const bytes: number[] = [0];

    for (const char of decoded) {
        const size = Buffer.byteLength(char);

        for (let each = 0; each < char.length; each++) {
            bytes.push(bytes.at(-1)! + (each === char.length - 1 ? size : 0));
        }
    }

    const zones = new Map<Zone, Zone>();
    const zoneOf = (zone: Zone) => zones.get(zone) ?? zones.set(zone, { start: from(bytes[zone.start]!), end: to(bytes[zone.end]!) }).get(zone)!;

    return spans.map(({ start, end, reach, zone }) => ({ start: from(bytes[start]!), end: to(bytes[end]!), reach, zone: zoneOf(zone) }));
}

/** A JSON field whose name says its value is secret (`private_key`, `private_key_id`, `client_secret`, `refresh_token`). */
const SECRET_FIELD = /key|secret|token|passw|pwd|credential|signature|private|auth|cookie/i;
/** One whose name says it is not, whatever else it says (`token_uri`, `auth_provider_x509_cert_url`, `client_email`). */
const PUBLIC_FIELD = /(?:ur[il]|type|email|name|host|domain)$/i;
/** An id that is a number or random (`client_id`), not a name (`project_id`). */
const SECRET_ID = /^(?:[0-9]{12,}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$/i;
/** A JSON string, and the colon after it when it is a field's name. */
const JSON_STRING = /"((?:[^"\\]|\\.)*)"(\s*:)?/g;

/**
 * The secret parts of a value that is a JSON object or array: the string values of fields whose names say they are
 * secret, or an id that looks random; when no name says so, every string value as long as a part. Names, punctuation,
 * numbers and the other strings are not. A string that holds a PEM key is secret only in its key's body (`pemSpans`).
 */
function jsonSpans(value: string): Span[] | undefined {
    const first = value.trimStart()[0];

    if (first !== "{" && first !== "[") {
        return undefined;
    }

    try {
        JSON.parse(value);
    } catch {
        return undefined;
    }

    const strings: { start: number; end: number; name: string }[] = [];
    let name = "";

    // The JSON parsed, so each quote outside a string starts one: a scan from the start finds every string in turn.
    for (const match of value.matchAll(JSON_STRING)) {
        if (match[2] !== undefined) {
            name = match[1]!;
        } else {
            strings.push({ start: match.index + 1, end: match.index + 1 + match[1]!.length, name });
        }
    }

    const named = strings.filter(({ start, end, name }) => {
        if (PUBLIC_FIELD.test(name)) {
            return false;
        }

        return SECRET_FIELD.test(name) || (/id$/i.test(name) && SECRET_ID.test(value.slice(start, end)));
    });
    const chosen = named.length > 0 ? named : strings.filter(({ start, end }) => end - start >= MIN_FRAGMENT);
    const spans: Span[] = [];

    for (const { start, end } of chosen) {
        const key = pemSpans(value, start, end);

        if (key !== undefined) {
            spans.push(...key);
            continue;
        }

        spans.push({ start: start + publicPart(value.slice(start, end)).length, end, reach: MIN_REACH, zone: { start, end } });
    }

    return spans;
}

/** A PEM block's first line (`-----BEGIN PRIVATE KEY-----`, `-----BEGIN OPENSSH PRIVATE KEY-----`). */
const PEM_BEGIN = /-----BEGIN ([A-Z0-9 ]{1,40})-----/g;
const BASE64 = /[A-Za-z0-9+/=]/;

/**
 * The secret parts of the PEM blocks in `value` from `from` to `to`, or none when it holds no PEM block: the body of each
 * private key past the DER (or OpenSSH) start that every key of its kind has (`keyStart`). The armor lines, and the
 * blocks of public keys and certificates, are not secret. A body's line breaks may be written `\n`, in a JSON string.
 */
function pemSpans(value: string, from: number, to: number): Span[] | undefined {
    const spans: Span[] = [];
    let found = false;

    PEM_BEGIN.lastIndex = from;

    for (let match = PEM_BEGIN.exec(value); match !== null && match.index < to; match = PEM_BEGIN.exec(value)) {
        found = true;

        const kind = match[1]!;
        const start = match.index + match[0].length;
        const close = value.indexOf(`-----END ${kind}-----`, start);
        const end = close === -1 || close > to ? to : close;

        PEM_BEGIN.lastIndex = end;

        if (!kind.includes("PRIVATE KEY")) {
            continue;
        }

        // The body's base64 characters, where each is: line breaks, `\n` and spaces are not.
        const places: number[] = [];
        let base64 = "";

        for (let at = start; at < end; at++) {
            const char = value[at]!;

            if (char === "\\") {
                // `\n` is a line break; `\/` a slash.
                at++;

                if (value[at] === "/") {
                    places.push(at);
                    base64 += "/";
                }
            } else if (BASE64.test(char)) {
                places.push(at);
                base64 += char;
            }
        }

        if (places.length === 0) {
            continue;
        }

        const zone = { start: places[0]!, end: places.at(-1)! + 1 };

        // A base64 character that holds a bit of a secret byte is secret: 4 characters are 3 bytes.
        for (const [from, to] of keySecrets(Buffer.from(base64, "base64"))) {
            const first = Math.floor(from / 3) * 4;
            const last = Math.min(Math.ceil(to / 3) * 4, places.length);
            const before = spans.at(-1);

            if (first >= last) {
                continue;
            }

            if (before !== undefined && before.zone === zone && before.end >= places[first]!) {
                before.end = places[last - 1]! + 1;
            } else {
                spans.push({ start: places[first]!, end: places[last - 1]! + 1, reach: MIN_REACH, zone });
            }
        }
    }

    return found ? spans : undefined;
}

const OPENSSH_MAGIC = "openssh-key-v1\0";

/** Byte ranges of a key, from where to where. */
type Ranges = [number, number][];

/**
 * The secret bytes of a private key: its numbers and strings of 16 bytes or more, in DER (PKCS#8, PKCS#1, SEC1) or
 * OpenSSH's format. Not its DER headers, versions and algorithm ids, which every key of its kind shares (PKCS#8 starts
 * `MIIEvQIBADANBgkqhkiG9w0BAQEFAASC`, and `AgMBAAECggEA` and `AoGBA` come between its numbers), nor an OpenSSH key's
 * cipher, KDF, key type, public key and comment. All of it when it is neither.
 */
function keySecrets(bytes: Uint8Array): Ranges {
    const whole: Ranges = [[0, bytes.length]];

    if (Buffer.from(bytes.subarray(0, OPENSSH_MAGIC.length)).toString("latin1") === OPENSSH_MAGIC) {
        return opensshSecrets(bytes) ?? whole;
    }

    const ranges: Ranges = [];

    return derSecrets(bytes, 0, bytes.length, ranges, 0) ? ranges : whole;
}

/** Adds the secret bytes of the DER elements from `from` to `to` to `ranges`: false when they are not DER. */
function derSecrets(bytes: Uint8Array, from: number, to: number, ranges: Ranges, depth: number): boolean {
    if (depth > 8) {
        return false;
    }

    for (let at = from; at < to; ) {
        const head = derHead(bytes, at);

        if (head === undefined || head.content + head.length > to) {
            return false;
        }

        const end = head.content + head.length;

        if ((head.tag & 0x20) !== 0) {
            // A SEQUENCE or another constructed type: its parts.
            if (!derSecrets(bytes, head.content, end, ranges, depth + 1)) {
                return false;
            }
        } else if (head.length >= 16) {
            // A key's number or string; an OCTET STRING may wrap DER (PKCS#8's private key, Ed25519's).
            const inner: Ranges = [];
            const wraps = head.tag === 0x04 && (bytes[head.content] === 0x30 || bytes[head.content] === 0x04);

            ranges.push(...(wraps && derSecrets(bytes, head.content, end, inner, depth + 1) ? inner : [[head.content, end] as [number, number]]));
        }

        at = end;
    }

    return true;
}

/** A DER element's tag, where its content starts, and its length; none when it does not fit in `bytes`. */
function derHead(bytes: Uint8Array, at: number): { tag: number; content: number; length: number } | undefined {
    if (at + 2 > bytes.length) {
        return undefined;
    }

    const tag = bytes[at]!;
    let length = bytes[at + 1]!;
    let content = at + 2;

    if ((length & 0x80) !== 0) {
        const count = length & 0x7f;

        if (count === 0 || count > 3 || content + count > bytes.length) {
            return undefined;
        }

        length = 0;

        for (let each = 0; each < count; each++) {
            length = length * 256 + bytes[content++]!;
        }
    }

    return content + length <= bytes.length ? { tag, content, length } : undefined;
}

/**
 * The secret bytes of an OpenSSH private key (PROTOCOL.key): its check numbers, and in its private part each string of
 * 16 bytes or more that is neither text (a comment) nor in its public keys (RSA's n; Ed25519's private string ends with
 * its public key). None when it is cut short.
 */
function opensshSecrets(bytes: Uint8Array): Ranges | undefined {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = OPENSSH_MAGIC.length;
    const string = (limit = bytes.length): [number, number] | undefined => {
        if (at + 4 > limit || at + 4 + view.getUint32(at) > limit) {
            return undefined;
        }

        const start = at + 4;

        at = start + view.getUint32(at);

        return [start, at];
    };

    // Cipher, KDF, its options.
    if (string() === undefined || string() === undefined || string() === undefined || at + 4 > bytes.length) {
        return undefined;
    }

    const count = view.getUint32(at);
    const publics: Buffer[] = [];

    at += 4;

    for (let each = 0; each < count && each < 16; each++) {
        const key = string();

        if (key === undefined) {
            return undefined;
        }

        publics.push(Buffer.from(bytes.subarray(...key)));
    }

    const part = string();

    if (part === undefined) {
        return undefined;
    }

    const ranges: Ranges = [[part[0], Math.min(part[0] + 8, part[1])]];
    const inPublic = (from: number, to: number) => publics.some((key) => key.indexOf(bytes.subarray(from, to)) !== -1);

    // Each key's type, numbers and comment, as strings, then padding (1, 2, 3, …), which reads as no string.
    at = part[0] + 8;

    for (let range = string(part[1]); range !== undefined; range = string(part[1])) {
        const from = range[0];
        let to = range[1];

        if (to - from < 16 || inPublic(from, to) || bytes.subarray(from, to).every((byte) => byte >= 0x20 && byte < 0x7f)) {
            continue;
        }

        if (to - from > 32 && inPublic(to - 32, to)) {
            to -= 32;
        }

        ranges.push([from, to]);
    }

    return ranges;
}

const isBreak = (code: number) => code === 10 || code === 13;

/** A rolling hash of MIN_FRAGMENT characters (`Fragments`), and how many of its bits the filter keeps. */
const HASH_BASE = 0x01000193;
const HASH_BITS = 1 << 20;
const HASH_SHIFT = 12;
/** HASH_BASE to the power MIN_FRAGMENT - 1: what the character leaving the window weighs. */
const HASH_TOP = (() => {
    let top = 1;

    for (let each = 1; each < MIN_FRAGMENT; each++) {
        top = Math.imul(top, HASH_BASE);
    }

    return top;
})();

function hashOf(text: string, at: number): number {
    let hash = 0;

    for (let each = 0; each < MIN_FRAGMENT; each++) {
        hash = (Math.imul(hash, HASH_BASE) + text.charCodeAt(at + each)) | 0;
    }

    return hash >>> 0;
}

/** Where a part of a value is in a text, what shows instead, and whether the text ends before the value does. */
type Region = { start: number; end: number; replacement: string; open: boolean };

/**
 * Finds parts of hidden values in a text (PP-582): each `MIN_FRAGMENT` characters of each value that reach into a
 * secret part of it (`secretSpans`), by where they start in it. A part found grows as far as the text goes on as the
 * value does, within its zone, across a line break (a value `fold` split) too, so the whole of what shows of it is one
 * region.
 */
class Fragments {
    readonly #values: Replacement[];
    /** Each part: the values it is in, where, and the zone it may grow to (`#zones`), as triples. */
    readonly #grams = new Map<string, number[]>();
    readonly #zones: Zone[] = [];
    /** The parts' rolling hashes, as bits: most places in a text are told at once, without taking out a string. */
    readonly #seen = new Uint8Array(HASH_BITS / 8);

    constructor(replacements: readonly Replacement[]) {
        this.#values = replacements.filter((each) => each.text.length > MIN_FRAGMENT);

        const total = this.#values.reduce((sum, each) => sum + each.text.length - MIN_FRAGMENT + 1, 0);
        const step = Math.max(1, Math.ceil(total / MAX_GRAMS));

        this.#values.forEach(({ text, form }, index) => {
            const spans = secretSpans(text);
            const zones = new Map<Zone, number>();

            for (const { zone } of spans) {
                if (!zones.has(zone)) {
                    zones.set(zone, this.#zones.push(zone) - 1);
                }
            }

            for (let at = 0; at + MIN_FRAGMENT <= text.length; at += step) {
                // A part that is only public text, or reaches less than `reach` into a secret part, is not one.
                const span = spans.find(({ start, end, reach }) => Math.min(at + MIN_FRAGMENT, end) - Math.max(at, start) >= reach);

                if (span === undefined) {
                    continue;
                }

                const gram = text.slice(at, at + MIN_FRAGMENT);

                // A token's part that looks like ordinary text (`.google.com/`, a path's words) is not one (PP-657).
                if (form !== undefined && randomBits(rawOf(form, text, at, at + MIN_FRAGMENT)) < MIN_RANDOM_BITS) {
                    continue;
                }
                const where = this.#grams.get(gram);
                const zone = zones.get(span.zone)!;

                if (where === undefined) {
                    this.#grams.set(gram, [index, at, zone]);
                    const bit = hashOf(gram, 0) >>> HASH_SHIFT;

                    this.#seen[bit >>> 3]! |= 1 << (bit & 7);
                } else if (where.length < MAX_SHARED * 3) {
                    where.push(index, at, zone);
                }
            }
        });
    }

    get empty(): boolean {
        return this.#grams.size === 0;
    }

    /**
     * The parts of values in `text`, in order, none overlapping; a token's only where it stands alone (`bounded`, `lead`
     * before the text).
     */
    regions(text: string, lead = ""): Region[] {
        const regions: Region[] = [];

        if (this.empty) {
            return regions;
        }

        let floor = 0;
        let hash = 0;
        let fresh = true;

        for (let at = 0; at + MIN_FRAGMENT <= text.length; at++) {
            // The hash of the MIN_FRAGMENT characters from `at`, rolled on from the one before.
            hash = fresh
                ? hashOf(text, at)
                : (Math.imul(hash - Math.imul(text.charCodeAt(at - 1), HASH_TOP), HASH_BASE) + text.charCodeAt(at + MIN_FRAGMENT - 1)) >>> 0;
            fresh = false;

            const bit = hash >>> HASH_SHIFT;

            if ((this.#seen[bit >>> 3]! & (1 << (bit & 7))) === 0) {
                continue;
            }

            const where = this.#grams.get(text.slice(at, at + MIN_FRAGMENT));

            if (where === undefined) {
                continue;
            }

            let best: (Region & { form?: TokenForm; value?: string; from?: number }) | undefined;

            for (let each = 0; each < where.length; each += 3) {
                const { text: value, replacement, form } = this.#values[where[each]!]!;
                const from = where[each + 1]!;
                const zone = this.#zones[where[each + 2]!]!;
                // What of the part is past its zone (the quote before a JSON string) shows.
                const lead = Math.max(0, zone.start - from);
                const trail = Math.max(0, from + MIN_FRAGMENT - zone.end);
                const start = backward(text, at + lead, value, from + lead, floor, zone.start);
                const { end, open } = forward(text, at + MIN_FRAGMENT - trail, value, from + MIN_FRAGMENT - trail, zone.end);

                if (best === undefined || end - start > best.end - best.start) {
                    // Where the part is in the value, for its randomness: as far back from the part found as the text goes.
                    best = { start, end, replacement, open, ...(form === undefined ? {} : { form, value, from: Math.max(0, from - (at - start)) }) };
                }
            }

            const { form, value, from, ...region } = best!;

            // A part inside a longer token (a base64 blob, a URL) is not one, unless no text could hold it by chance: on
            // past it (PP-657).
            if (
                form === undefined ||
                bounded(text, region.start, region.end, kindOf(form), lead) ||
                randomBits(rawOf(form, value!, from!, Math.min(value!.length, from! + region.end - region.start))) >= SURE_BITS
            ) {
                regions.push(region);
                floor = region.end;
            }
            // Go on after it, with the hash taken again there.
            at = best!.end - 1;
            fresh = true;
        }

        return regions;
    }

    /** `text` with each part of a value replaced. */
    hide(text: string, lead = ""): string {
        return applyRegions(text, this.regions(text, lead));
    }
}

/** `text` with each region replaced. */
function applyRegions(text: string, regions: readonly Region[]): string {
    if (regions.length === 0) {
        return text;
    }

    let out = "";
    let from = 0;

    for (const region of regions) {
        out += text.slice(from, region.start) + region.replacement;
        from = region.end;
    }

    return out + text.slice(from);
}

/**
 * Where a part of `value` that goes on in `text` from `at` (the value from `from`) ends: past one line break (`\n`,
 * `\r\n`) where the value goes on after it, and not past the value's `until`. Open: the text ended first, so more of the
 * value may come in a stream.
 */
function forward(text: string, at: number, value: string, from: number, until = value.length): { end: number; open: boolean } {
    let end = at;
    let next = from;

    while (next < until) {
        if (end === text.length) {
            return { end, open: true };
        }

        if (text.charCodeAt(end) === value.charCodeAt(next)) {
            end++;
            next++;
            continue;
        }

        let breaks = 0;

        while (breaks < 2 && end + breaks < text.length && isBreak(text.charCodeAt(end + breaks))) {
            breaks++;
        }

        if (breaks === 0) {
            break;
        }

        if (end + breaks === text.length) {
            return { end, open: true };
        }

        if (text.charCodeAt(end + breaks) !== value.charCodeAt(next)) {
            break;
        }

        end += breaks;
    }

    return { end, open: false };
}

/**
 * Where a part of `value` that is in `text` at `at` (the value at `from`) starts, going back no further than `floor` in
 * the text, nor than `since` in the value.
 */
function backward(text: string, at: number, value: string, from: number, floor: number, since = 0): number {
    let start = at;
    let before = from;

    while (before > since && start > floor) {
        if (text.charCodeAt(start - 1) === value.charCodeAt(before - 1)) {
            start--;
            before--;
            continue;
        }

        let breaks = 0;

        while (breaks < 2 && start - 1 - breaks >= floor && isBreak(text.charCodeAt(start - 1 - breaks))) {
            breaks++;
        }

        if (breaks === 0 || start - 1 - breaks < floor || text.charCodeAt(start - 1 - breaks) !== value.charCodeAt(before - 1)) {
            break;
        }

        start -= breaks;
    }

    return start;
}

/** What finds parts of values, for each list of replacements: built once for each. */
const fragmentsCache = new WeakMap<readonly Replacement[], Fragments>();

function fragmentsOf(replacements: readonly Replacement[]): Fragments {
    let fragments = fragmentsCache.get(replacements);

    if (fragments === undefined) {
        fragments = new Fragments(replacements);
        fragmentsCache.set(replacements, fragments);
    }

    return fragments;
}

/** Values by how they start, so a place in a text is checked only against the values that can start there. */
class Starts {
    /** Each value's first `MIN_HIDDEN` characters, and the values that start so. */
    readonly #byStart = new Map<string, string[]>();
    /** Each value's shorter starts; its first character, and its first two, by their codes. */
    readonly #short = new Set<string>();
    readonly #first = new Uint8Array(65536);
    readonly #pair = new Uint8Array(65536);
    readonly longest: number;

    constructor(values: readonly string[]) {
        let longest = 0;

        for (const value of values) {
            const key = value.slice(0, MIN_HIDDEN);
            const same = this.#byStart.get(key) ?? [];

            same.push(value);
            this.#byStart.set(key, same);
            this.#first[value.charCodeAt(0)] = 1;
            this.#pair[pair(value, 0)] = 1;
            longest = Math.max(longest, value.length);

            for (let length = 1; length < MIN_HIDDEN; length++) {
                this.#short.add(value.slice(0, length));
            }
        }

        this.longest = longest;
    }

    /** Whether a value may start at `at`, by its first two characters: most places in a text are told at once. */
    #may(text: string, at: number): boolean {
        return this.#first[text.charCodeAt(at)] === 1 && (at + 1 === text.length || this.#pair[pair(text, at)] === 1);
    }

    /** Whether the end of `text` from `at` is the start of a value, not all of it. */
    starts(text: string, at: number): boolean {
        if (!this.#may(text, at)) {
            return false;
        }

        if (text.length - at < MIN_HIDDEN) {
            return this.#short.has(text.slice(at));
        }

        const values = this.#byStart.get(text.slice(at, at + MIN_HIDDEN));
        const rest = values === undefined ? "" : text.slice(at);

        return (values ?? []).some((value) => value.length > rest.length && value.startsWith(rest));
    }

    /** Whether a whole value starts at `at` in `text` and goes past `cut`. */
    spans(text: string, at: number, cut: number): boolean {
        return this.#may(text, at) && (this.#byStart.get(text.slice(at, at + MIN_HIDDEN)) ?? []).some((value) => at + value.length > cut && text.startsWith(value, at));
    }
}

/** The first two characters of `text` at `at`, as one number. */
function pair(text: string, at: number): number {
    return ((text.charCodeAt(at) << 8) ^ text.charCodeAt(at + 1)) & 0xffff;
}

/**
 * How much of `text` can be shown before more comes: only an end that could still start a value is held back, or a
 * whole value the cut would fall inside. Only the last characters, fewer than the longest value, can be either.
 */
function safeCut(text: string, starts: Starts): number {
    let cut = text.length;

    for (let at = Math.max(0, text.length - starts.longest + 1); at < text.length; at++) {
        if (starts.starts(text, at)) {
            cut = at;
            break;
        }
    }

    // A whole value in the text ends in it: one can go past the cut only when something is held back.
    for (let moved = cut < text.length; moved; ) {
        moved = false;

        for (let at = Math.max(0, cut - starts.longest + 1); at < cut; at++) {
            if (starts.spans(text, at, cut)) {
                cut = at;
                moved = true;
                break;
            }
        }
    }

    return cut;
}

/**
 * An output callback that replaces values as they stream. It holds back only an end of each stream that could still be
 * the start of one of `values` (pi-pocket ecc77ef8 by @0xSamman, 944f5e2c: the app's own secrets are hidden in every
 * session, so every command's output comes through here, and a long one such as a sign-in's token held back that much
 * of ordinary output), and `flush` sends it once the command ends. A part of a value (`replaceAll`) the end of what came
 * reaches is held back too, so a value the command cuts off, or that comes in two pieces, is found whole (PP-582).
 */
export function redactStream(
    replacements: readonly Replacement[],
    onOutput: NonNullable<ShellExecOptions["onOutput"]>,
): { onOutput: NonNullable<ShellExecOptions["onOutput"]>; flush: () => void } {
    const starts = new Starts(replacements.map((each) => each.text));
    const fragments = fragmentsOf(replacements);
    // Keys found by their shape too (PP-578), once the values are replaced.
    const replace = (text: string, lead: string) => hideSecrets(replaceAll(text, replacements, lead));
    const pending = new Map<string, { text: string; context: Context; info: ShellOutputInfo }>();
    // The last characters each stream sent: whether a token at the start of what comes next stands alone (PP-657).
    const leads = new Map<string, string>();

    const emit = (text: string, context: Context, info: ShellOutputInfo) => {
        if (text !== "") {
            leads.set(info.stream, ((leads.get(info.stream) ?? "") + text).slice(-3));
        }

        if (text !== "" || info.skipped !== undefined) {
            onOutput(text, context, info);
        }
    };

    const flushOne = (stream: string) => {
        const held = pending.get(stream);

        pending.delete(stream);

        if (held !== undefined && held.text !== "") {
            emit(replace(held.text, leads.get(stream) ?? ""), held.context, { stream: held.info.stream });
        }
    };

    return {
        onOutput: (text, context, info) => {
            // Output keeps its order: what the other stream holds back goes out before this chunk. A value one stream
            // writes in two pieces, with the other stream's output between them, is then not joined.
            flushOne(info.stream === "stdout" ? "stderr" : "stdout");

            // What came before an omission is not joined to what comes after it.
            if (info.skipped !== undefined) {
                flushOne(info.stream);
                leads.delete(info.stream);
            }

            const before = pending.get(info.stream)?.text ?? "";
            const lead = leads.get(info.stream) ?? "";
            // A token at the end waits: the next character says whether it stands alone (PP-657).
            const { text: joined, held } = replaceWhole(before + text, replacements, lead, true);
            // An end that could still be a key found by its shape waits too (PP-578).
            let cut = Math.min(replacements.length === 0 ? joined.length : safeCut(joined, starts), secretTail(joined), joined.length - held);
            const regions = fragments.regions(joined, lead);
            const shown: Region[] = [];

            // A part of a value that the cut falls in, or that reaches the end and may go on, waits for what comes next.
            for (const region of regions) {
                if (region.start >= cut) {
                    break;
                }

                if (region.end > cut || region.open || region.end === joined.length) {
                    cut = region.start;
                    break;
                }

                shown.push(region);
            }

            pending.set(info.stream, { text: joined.slice(cut), context, info });
            emit(hideSecrets(applyRegions(joined.slice(0, cut), shown)), context, info);
        },
        flush: () => {
            flushOne("stdout");
            flushOne("stderr");
        },
    };
}

/** What a command-environment provider gets: the command, where it runs, and for which session. */
export interface CommandRun {
    readonly conversationId: number;
    /** The command as the shell gets it, or the program and its arguments. */
    readonly command: string | readonly string[];
    readonly cwd: string;
}

export type CommandEnvProvider = (
    run: CommandRun,
) => Record<string, string> | undefined | Promise<Record<string, string> | undefined>;

export class CommandEnvs {
    readonly #providers = new Set<CommandEnvProvider>();
    readonly #log: (line: string) => void;
    readonly #wrapped = new WeakMap<ExecutionEnv, ExecutionEnv>();

    constructor(log: (line: string) => void) {
        this.#log = log;
    }

    get any(): boolean {
        return this.#providers.size > 0;
    }

    /** Add a provider until the returned function is called. */
    add(provider: CommandEnvProvider): () => void {
        if (typeof provider !== "function") {
            throw new Error("host.commandEnv: give it a function");
        }

        this.#providers.add(provider);

        return () => {
            this.#providers.delete(provider);
        };
    }

    /**
     * The variables every provider gives a command, later ones over earlier ones. A provider that throws, takes too
     * long, or gives something that is not a set of variables, adds nothing, and the log says why: the command runs as
     * it would.
     */
    async for(run: CommandRun, signal?: AbortSignal): Promise<Record<string, string>> {
        const env: Record<string, string> = {};
        let bytes = 0;

        for (const provider of [...this.#providers]) {
            let given: unknown;
            let timer: NodeJS.Timeout | undefined;
            let stopped: (() => void) | undefined;

            try {
                signal?.throwIfAborted();
                // A provider has a few seconds, and stops with the command: one that hangs must not hold every command.
                given = await Promise.race([
                    Promise.resolve().then(() => provider(Object.freeze({ ...run }))),
                    new Promise<never>((_, reject) => {
                        timer = setTimeout(
                            () => reject(new Error(`took more than ${commandEnvLimits.providerMs} ms`)),
                            commandEnvLimits.providerMs,
                        );
                        stopped = () => reject(new Error("the command was stopped"));
                        signal?.addEventListener("abort", stopped, { once: true });
                    }),
                ]);
            } catch (error) {
                // The command was stopped: it runs no more, and the environment says so as it always does.
                if (signal?.aborted) {
                    return env;
                }

                this.#log(`host.commandEnv: a provider failed: ${error instanceof Error ? error.message : String(error)}`);
                continue;
            } finally {
                clearTimeout(timer);

                if (stopped !== undefined) {
                    signal?.removeEventListener("abort", stopped);
                }
            }

            if (given === undefined || given === null) {
                continue;
            }

            if (typeof given !== "object" || Array.isArray(given)) {
                this.#log("host.commandEnv: a provider gave something that is not variables");
                continue;
            }

            for (const [name, value] of Object.entries(given)) {
                if (!ENV_NAME.test(name) || typeof value !== "string" || value.includes("\0")) {
                    this.#log(`host.commandEnv: skipped a variable that is not NAME=text: ${name.slice(0, 64)}`);
                    continue;
                }

                bytes += name.length + value.length;

                if (bytes > MAX_ENV_BYTES) {
                    this.#log("host.commandEnv: the variables for one command are too large");

                    return env;
                }

                env[name] = value;
            }
        }

        return env;
    }

    /**
     * A session's environment whose commands get what providers add (`base` is one per session: `Secrets.guard`'s).
     * What the caller sets itself (bash's PATH, the owner's secrets a command names) stays as the caller set it.
     */
    wrap(base: ExecutionEnv, conversationId: number, cwd: string): ExecutionEnv {
        const known = this.#wrapped.get(base);

        if (known !== undefined) {
            return known;
        }

        const exec: ExecutionEnv["exec"] = async (command, options, context) => {
            if (!this.any) {
                return base.exec(command, options, context);
            }

            const added = await this.for({ conversationId, command, cwd: options?.cwd ?? cwd }, context.abortSignal);

            return base.exec(
                command,
                Object.keys(added).length === 0 ? options : { ...options, env: { ...added, ...options?.env } },
                context,
            );
        };
        const wrapped = new Proxy(base, {
            get(target, property) {
                if (property === "exec") {
                    return exec;
                }

                // Methods run on the environment itself: its private fields are not the proxy's.
                const value: unknown = Reflect.get(target, property, target);

                return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
            },
        });

        this.#wrapped.set(base, wrapped);

        return wrapped;
    }
}
