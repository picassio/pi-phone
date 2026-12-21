/**
 * Signers (PP-670, PP-679): what some sites' requests carry that the page computes at each request (a signature of the
 * query, the time), so a tool cannot send the address it learnt again: it is signed again at each call. No signer is
 * in the app: each is a script its pack carries (`PackSigner`), shown whole on the owner's card, and run here only in
 * the site page's own world (`SiteTab.evaluate`), with a time limit; never in Node, never with the app's rights.
 *
 * The script gets the query without the names it adds, and the helpers a signature needs (`site.json`, a GET of the
 * site with its cookies; `site.md5` and `site.sha256`, hex digests of UTF-8 text); it gives back the values to set.
 * `state` is an object of the signer's kept between calls (keys it asked the site for, say), emptied when the site
 * refuses a call.
 */
import { type PackSigner, SIGNER_MS, SiteError, type SitePack, type SiteTab } from "./types.ts";

/** The most a signer's state may hold, as JSON. */
export const SIGNER_STATE_MAX = 16 * 1024;
/** How much longer than its own limit the app waits for the page's answer, for a page that hangs. */
const SLACK_MS = 2000;

/** MD5 of UTF-8 text in hex, as page code (no Web Crypto MD5): for a signer's `site.md5`. */
export const MD5_SOURCE = `(text) => {
        const bytes = new TextEncoder().encode(String(text));
        const n = bytes.length;
        const words = new Array((((n + 8) >>> 6) + 1) * 16).fill(0);
        for (let i = 0; i < n; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
        words[n >> 2] |= 0x80 << ((n % 4) * 8);
        words[words.length - 2] = (n * 8) | 0;
        words[words.length - 1] = Math.floor(n / 536870912);
        const K = [];
        for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
        const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
        let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
        for (let off = 0; off < words.length; off += 16) {
            let a = a0, b = b0, c = c0, d = d0;
            for (let i = 0; i < 64; i++) {
                let f, g;
                if (i < 16) { f = (b & c) | (~b & d); g = i; }
                else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
                else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
                else { f = c ^ (b | ~d); g = (7 * i) % 16; }
                const s = S[(i >> 4) * 4 + (i % 4)];
                const sum = (a + f + K[i] + words[off + g]) | 0;
                a = d; d = c; c = b;
                b = (b + ((sum << s) | (sum >>> (32 - s)))) | 0;
            }
            a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
        }
        return [a0, b0, c0, d0].map((v) => { let h = ""; for (let i = 0; i < 4; i++) h += ((v >>> (i * 8)) & 255).toString(16).padStart(2, "0"); return h; }).join("");
    }`;

/** What a signer's run gives back: the values to set and its state, or why it failed. */
export type Signed = { set: Record<string, string>; state: Record<string, unknown> } | { error: string };

/** What a signer's script is given as `request`. */
export type SignerInput = { url: string; method: string; params: Record<string, string>; now: number; state: Record<string, unknown> };

/**
 * The expression that runs `signer` once in the page's world: its script as the body of an async function, raced
 * against its time limit there; what it returns checked as values by name. Values go in as JSON, never into code.
 */
export function signerScript(signer: PackSigner, input: SignerInput): string {
    const ms = signer.ms ?? SIGNER_MS;

    return `(async () => {
    const request = ${JSON.stringify(input)};
    const md5 = ${MD5_SOURCE};
    const hex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const site = Object.freeze({
        json: async (url) => {
            const response = await fetch(String(url), { method: "GET", credentials: "include" });
            const text = await response.text();
            try { return JSON.parse(text); } catch { throw new Error("GET " + String(url).split("?")[0] + " answered HTTP " + response.status + ", not JSON: " + text.slice(0, 200)); }
        },
        md5,
        sha256: async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)))),
    });
    const run = async (request, site) => {
${signer.script}
    };
    let timer;
    try {
        const out = await Promise.race([
            run(request, site),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("it ran longer than ${ms} ms")), ${ms}); }),
        ]);
        if (out === null || typeof out !== "object" || Array.isArray(out)) return { error: "it returned " + (out === null ? "null" : Array.isArray(out) ? "a list" : typeof out) + ", not the query values to set ({name: value})" };
        const set = {};
        for (const [name, value] of Object.entries(out)) {
            if (typeof value !== "string" && typeof value !== "number") return { error: "its value for " + name + " is " + typeof value + ", not text or a number" };
            set[name] = String(value);
        }
        const state = request.state !== null && typeof request.state === "object" && !Array.isArray(request.state) ? JSON.parse(JSON.stringify(request.state)) : {};
        return { set, state };
    } catch (error) {
        return { error: String((error && error.message) || error) };
    } finally {
        clearTimeout(timer);
    }
})()`;
}

const timeout = <T>(work: Promise<T>, ms: number, words: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    return Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new SiteError("setup", words)), ms)))]).finally(() => clearTimeout(timer));
};

/**
 * `url` signed by the pack's `signer` in the work tab: its names taken out, the script run in the page, the values it
 * gives set (only names it adds or names the query has). `state` is the signer's, changed in place. A signer that
 * fails is the pack's to fix (`setup`), with how.
 */
export async function signUrl(tab: SiteTab, pack: SitePack, signer: PackSigner, url: URL, method: string, state: Record<string, unknown>, now: number): Promise<URL> {
    const adds = new Set(signer.adds);
    const base = new URL(url.href);

    for (const name of adds) {
        base.searchParams.delete(name);
    }

    const params = Object.fromEntries([...base.searchParams]);
    const fix = `Fix it in the pack: site_learn op=code text=${signer.adds[0] ?? "<a name it adds>"} shows where the page computes it; then site_pack_save with the new script (a new version of the pack; undo goes back).`;
    const ms = signer.ms ?? SIGNER_MS;
    const signed = await timeout(
        tab.evaluate<Signed>(signerScript(signer, { url: base.href, method, params, now, state: { ...state } })),
        ms + SLACK_MS,
        `${pack.name}'s signer ${signer.id} did not answer within ${ms} ms in its page. ${fix}`,
    ).catch((error: unknown) => {
        if (error instanceof SiteError) {
            throw error;
        }

        throw new SiteError("setup", `${pack.name}'s signer ${signer.id} could not run in its page: ${error instanceof Error ? error.message : String(error)}. ${fix}`);
    });

    if (signed === null || typeof signed !== "object" || "error" in signed) {
        throw new SiteError("setup", `${pack.name}'s signer ${signer.id} failed in its page: ${signed === null || typeof signed !== "object" ? "it gave nothing" : signed.error}. ${fix}`);
    }

    const strays = Object.keys(signed.set).filter((name) => !adds.has(name) && !base.searchParams.has(name));

    if (strays.length > 0) {
        throw new SiteError("setup", `${pack.name}'s signer ${signer.id} set ${strays.join(", ")}, which it does not add (adds: ${signer.adds.join(", ")}) and the query does not have. ${fix}`);
    }

    if (JSON.stringify(signed.state).length > SIGNER_STATE_MAX) {
        throw new SiteError("setup", `${pack.name}'s signer ${signer.id} keeps more than ${SIGNER_STATE_MAX} characters in its state. ${fix}`);
    }

    for (const key of Object.keys(state)) {
        delete state[key];
    }

    Object.assign(state, signed.state);

    for (const [name, value] of Object.entries(signed.set)) {
        base.searchParams.set(name, value);
    }

    return base;
}
