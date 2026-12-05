/**
 * Keys and tokens found by their shape (PP-578): a provider's key a person pastes into a message by mistake, or a
 * command prints, is hidden as `[hidden <kind>]` wherever the owner's secrets are (`Secrets.redact`: people's messages,
 * every tool's result, bash's output as it streams, and what the phone and push notifications say), though no one saved
 * it as a secret. Patterns only, no model.
 *
 * The rules and the placeholder checks are pi-pocket's `src/server/secret-scan.ts` (f97a4816 and d7c28656 by Tanner
 * Middleton), which holds a relay's outbound reply when one matches. pi-phone hides each match instead, so it needs
 * where each one is, and it is stricter about what is ordinary text: Pi reads code and docs that name these shapes, and
 * what it reads hidden it cannot edit. So a key's random part needs letters and digits, a shape inside a longer word is
 * not one, and a PEM header counts only with a key's body after it. JWTs, Anthropic's
 * sign-in tokens, OpenRouter, Google OAuth and Telegram bots are pi-phone's additions.
 *
 * It keeps a key out of transcripts by accident: it is no boundary against a command that changes a key on purpose,
 * and a cut-off key (shorter than its shape) shows.
 */

/** Words inside a match that mean it is an example, not a live key (upstream's). */
const PLACEHOLDER_WORD = /(?:example|placeholder|dummy|redacted|your[_-]|changeme|replace[_-]?me|fake|sample)/i;
const REDACTED_MASK = /[*•·xX]{5,}|0{8,}|12345678/;
const KNOWN_EXAMPLES = new Set([
    // AWS's documentation keys (upstream's).
    "AKIAIOSFODNN7EXAMPLE",
    // jwt.io's example token.
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
]);

/** Not a key's character before its start or after its end: a shape inside a longer word is not one. */
const B = "(?<![A-Za-z0-9_-])";
const E = "(?![A-Za-z0-9_-])";

interface Rule {
    kind: string;
    /** Its first group is the part that must look random. */
    pattern: RegExp;
}

/** A rule: `source` holds one group, the random part after the provider's public prefix. */
const rule = (kind: string, source: string): Rule => ({ kind, pattern: new RegExp(`${B}${source}${E}`, "g") });

const RULES: readonly Rule[] = [
    rule("github-token", "gh[pousr]_([A-Za-z0-9]{36,})"),
    rule("github-token", "github_pat_([A-Za-z0-9_]{22,})"),
    // Upstream's api and admin keys; pi-phone adds Claude's sign-in tokens (oat, ort), which Pi's auth.json holds.
    rule("anthropic-key", "sk-ant-(?:api|admin|oat|ort)\\d{2}-([A-Za-z0-9_-]{20,})"),
    rule("openai-key", "sk-(?:proj|svcacct|admin|live)-([A-Za-z0-9_-]{20,})"),
    rule("openai-key", "(sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})"),
    rule("openrouter-key", "sk-or-v1-([a-f0-9]{64})"),
    rule("stripe-live-key", "[sr]k_live_([A-Za-z0-9]{16,})"),
    rule("slack-token", "xox[baprs]-([0-9]{10,}-[0-9A-Za-z-]{10,})"),
    rule("slack-webhook", "https://hooks\\.slack\\.com/services/(T[A-Z0-9]{8,}/B[A-Z0-9]{8,}/[A-Za-z0-9]{20,})"),
    rule("aws-access-key", "(?:AKIA|ASIA)([0-9A-Z]{16})"),
    rule("google-api-key", "AIza([0-9A-Za-z_-]{35})"),
    rule("google-oauth-token", "ya29\\.([0-9A-Za-z_-]{30,})"),
    rule("sendgrid-key", "SG\\.([A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43})"),
    rule("npm-token", "npm_([A-Za-z0-9]{36})"),
    rule("pypi-token", "pypi-AgEI([A-Za-z0-9_-]{50,})"),
    rule("gitlab-token", "glpat-([A-Za-z0-9_-]{20,})"),
    rule("huggingface-token", "hf_([A-Za-z0-9]{30,})"),
    rule("discord-webhook", "https://(?:ptb\\.|canary\\.)?discord(?:app)?\\.com/api/webhooks/\\d{17,20}/([A-Za-z0-9_-]{50,})"),
    rule("digitalocean-token", "dop_v1_([a-f0-9]{64})"),
    rule("linear-key", "lin_api_([A-Za-z0-9]{30,})"),
    rule("telegram-bot-token", "\\d{8,10}:AA([0-9A-Za-z_-]{33})"),
    // A JSON Web Token: a JSON header, a JSON payload, and a signature (an unsigned one is no credential).
    rule("jwt", "(eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{20,})"),
];

/** What each shape starts with: a text with none of them has no key, told in one pass. */
const ANY_START = /gh[pousr]_|github_pat_|sk-|k_live_|xox[baprs]-|hooks\.slack\.com|AKIA|ASIA|AIza|ya29\.|SG\.|npm_|pypi-|glpat-|hf_|discord|dop_v1_|lin_api_|:AA|eyJ|PRIVATE KEY/;

/** A private key's PEM header (`-----BEGIN OPENSSH PRIVATE KEY-----`): public keys and certificates are not secret. */
const PEM_BEGIN = /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY(?: BLOCK)?-----/g;
/** What may come between a PEM's header and its end: base64, its line breaks (`\n` in a JSON string too), and headers. */
const PEM_BODY = /^[A-Za-z0-9+/=\s\\:,-]*$/;
/** The most characters a private key's body has (an RSA 8192 key is about 6,400). */
const PEM_MAX = 16_384;
/** A body line of base64 as long as a key's are (64, or 70 for OpenSSH): shorter ones only end a body. */
const PEM_LINE = 40;

/** Upstream's check: an example, a mask, or one character over and over is not a live key. */
function isPlaceholder(token: string): boolean {
    if (KNOWN_EXAMPLES.has(token) || PLACEHOLDER_WORD.test(token) || REDACTED_MASK.test(token)) {
        return true;
    }

    const body = token.includes("_") ? token.slice(token.indexOf("_") + 1) : token;

    return body.length >= 12 && new Set(body.toLowerCase()).size <= 3;
}

/**
 * Whether a key's random part looks random: letters and digits both. Words joined by dashes (`sk-ant-oat01-something-
 * else-entirely`, made up in a test or a doc) do not; a real key's 20 random characters or more lack a digit by chance
 * rarely (3% at 20, under 0.2% at 36).
 */
const looksRandom = (body: string) => /[0-9]/.test(body) && /[A-Za-z]/.test(body);

/** A key found in a text: where it is, and what kind. */
export interface FoundSecret {
    start: number;
    end: number;
    kind: string;
}

/**
 * A PEM private key's end from its header's end `at`: the `-----END … PRIVATE KEY-----` line when it comes, after a
 * body; otherwise the base64 lines that follow (a key a command cut off). `undefined`: no body, so the header alone
 * (code or docs that name it) is not a key.
 */
function pemEnd(text: string, at: number, label: string): number | undefined {
    const endLine = `-----END ${label}PRIVATE KEY`;
    const close = text.indexOf(endLine, at);

    if (close !== -1 && close - at <= PEM_MAX && PEM_BODY.test(text.slice(at, close))) {
        const body = text.slice(at, close).replace(/\\[nr]|\s/g, "");

        if (body.length < PEM_LINE) {
            return undefined;
        }

        const tail = /^(?: BLOCK)?-----/.exec(text.slice(close + endLine.length));

        return close + endLine.length + (tail?.[0].length ?? 0);
    }

    // No end: the body lines after the header, as far as they look like one, each after a line break (`\n`, `\r\n`, or
    // `\n` written in a JSON string) or a space before a long one.
    const line = /(?:\r?\n|\\r?\\n|[ \t]+(?=[A-Za-z0-9+/=]{40}))((?:Proc-Type|DEK-Info|Comment): [^\r\n\\]*|[A-Za-z0-9+/=]*)/y;
    let end = at;
    let lines = 0;

    for (line.lastIndex = at; ; ) {
        const match = line.exec(text);

        if (match === null || end - at > PEM_MAX) {
            break;
        }

        const body = match[1]!;

        if (body === "" || body.includes(": ")) {
            end = line.lastIndex;
            continue;
        }

        end = line.lastIndex;
        lines++;

        // A short line ends a body.
        if (body.length < PEM_LINE) {
            break;
        }
    }

    return lines > 0 && text.slice(at, end).replace(/\\[nr]|\s|[A-Za-z-]+: [^\r\n\\]*/g, "").length >= PEM_LINE ? end : undefined;
}

/** The keys in `text`, in order, none overlapping. Never their values: where they are. */
export function findSecrets(text: string): FoundSecret[] {
    if (text.length < 16 || !ANY_START.test(text)) {
        return [];
    }

    const found: FoundSecret[] = [];

    for (const { kind, pattern } of RULES) {
        pattern.lastIndex = 0;

        for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
            if (!isPlaceholder(match[0]) && looksRandom(match[1] ?? match[0])) {
                found.push({ start: match.index, end: match.index + match[0].length, kind });
            }
        }
    }

    if (text.includes("PRIVATE KEY")) {
        PEM_BEGIN.lastIndex = 0;

        for (let match = PEM_BEGIN.exec(text); match !== null; match = PEM_BEGIN.exec(text)) {
            const end = pemEnd(text, match.index + match[0].length, match[1] ?? "");

            if (end !== undefined) {
                found.push({ start: match.index, end, kind: "private-key" });
                PEM_BEGIN.lastIndex = end;
            }
        }
    }

    // In order; one inside another (a JWT's part, a key in a private key's body) goes with the one around it.
    found.sort((a, b) => a.start - b.start || b.end - a.end);

    const kept: FoundSecret[] = [];

    for (const each of found) {
        const last = kept.at(-1);

        if (last !== undefined && each.start < last.end) {
            last.end = Math.max(last.end, each.end);
            continue;
        }

        kept.push({ ...each });
    }

    return kept;
}

/** `text` with each key found by its shape shown as `[hidden <kind>]`. */
export function hideSecrets(text: string): string {
    const found = findSecrets(text);

    if (found.length === 0) {
        return text;
    }

    let out = "";
    let from = 0;

    for (const { start, end, kind } of found) {
        out += `${text.slice(from, start)}[hidden ${kind}]`;
        from = end;
    }

    return out + text.slice(from);
}

/** The literal starts of the shapes: an end of a stream that could still become one is held back (`secretTail`). */
const STARTS = [
    "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "sk-", "sk_live_", "rk_live_", "xoxb-", "xoxa-", "xoxp-",
    "xoxr-", "xoxs-", "AKIA", "ASIA", "AIza", "ya29.", "SG.", "npm_", "pypi-", "glpat-", "hf_", "dop_v1_", "lin_api_",
    "eyJ", "https://hooks.slack.com/", "https://discord.com/api/webhooks/", "-----BEGIN ",
];
/** A shape that started and reaches the end of a stream so far: it may go on in the next chunk. */
const GOING_ON = new RegExp(
    `${B}(?:gh[pousr]_|github_pat_|sk-|[sr]k_live_|xox[baprs]-|AKIA|ASIA|AIza|ya29\\.|SG\\.|npm_|pypi-|glpat-|hf_|dop_v1_|lin_api_|eyJ|https://(?:hooks\\.slack\\.com|(?:ptb\\.|canary\\.)?discord(?:app)?\\.com)/|\\d{8,10}:)[A-Za-z0-9_./+=:-]*$`,
);
/** The most a stream holds back for one key: past it, the text goes on as it is. */
const HOLD_MAX = PEM_MAX + 256;

/**
 * Where the end of a stream so far could still be part of a key that the next chunk completes: from there it waits.
 * `text.length` when nothing does. A key whose start alone came, a JWT half written, a private key without its end.
 */
export function secretTail(text: string): number {
    const floor = Math.max(0, text.length - HOLD_MAX);
    let cut = text.length;

    // A private key whose end has not come.
    const begin = text.lastIndexOf("-----BEGIN ");

    if (begin >= floor && !text.includes("-----END ", begin)) {
        const header = /^-----BEGIN [A-Z0-9 ]*(?:-{1,5})?$|^-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY/.exec(text.slice(begin, begin + 64));

        if (header !== null) {
            cut = begin;
        }
    }

    const going = GOING_ON.exec(text.length - floor > 8192 ? text.slice(-8192) : text);

    if (going !== null) {
        cut = Math.min(cut, text.length - (going.input.length - going.index));
    }

    // The start of a shape, cut short: `gh`, `-----BE`.
    for (let length = Math.min(text.length, 33); length >= 1; length--) {
        const end = text.slice(-length);
        const before = text.charCodeAt(text.length - length - 1);

        if (!Number.isNaN(before) && /[A-Za-z0-9_-]/.test(String.fromCharCode(before))) {
            continue;
        }

        if (STARTS.some((start) => start.length > length && start.startsWith(end))) {
            cut = Math.min(cut, text.length - length);
            break;
        }
    }

    return cut;
}
