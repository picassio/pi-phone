/**
 * Signers (PP-670): what some sites' requests carry that the page computes at each request, so a tool cannot send the
 * address it learnt again: it is signed again at each call. A pack names the signers its requests need; learning sees a
 * signer's query names in a request and the tool keeps the signer, not the values.
 *
 * `bilibili-wbi`: Bilibili's WBI signature (`wts`, the time, and `w_rid`, an MD5 of the sorted query and a key mixed from
 * the two image names its `nav` answer gives in `wbi_img`), as its web pages compute it. The keys are asked of the site
 * (in the page's world, with its cookies) and kept for `WBI_KEYS_MS`.
 */
import { createHash } from "node:crypto";
import { SiteError } from "./types.ts";

/** How a signer asks the site for what it needs: a JSON request in the work tab. */
export type SignerPage = { json(url: string): Promise<unknown> };

export interface Signer {
    readonly id: string;
    /** The query names it writes: learning sees them in a request, and a call writes them again. */
    readonly adds: readonly string[];
    /** `url` without its names, signed: the names added. */
    sign(url: URL, page: SignerPage, now: number): Promise<URL>;
}

/** The order Bilibili mixes the two keys in. */
export const WBI_MIXIN = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54,
    21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
] as const;

export const WBI_NAV = "https://api.bilibili.com/x/web-interface/nav";
export const WBI_KEYS_MS = 30 * 60_000;

/** The mixin key of the two image keys (each the file name of `img_url` and `sub_url`, without its extension). */
export function wbiMixinKey(imgKey: string, subKey: string): string {
    const raw = imgKey + subKey;

    return WBI_MIXIN.map((index) => raw[index] ?? "")
        .join("")
        .slice(0, 32);
}

/** `params` signed as Bilibili's pages sign them at `seconds`: the query with `wts` and `w_rid`, in its order. */
export function wbiQuery(params: readonly [string, string][], mixinKey: string, seconds: number): string {
    const all = [...params.filter(([name]) => name !== "w_rid" && name !== "wts"), ["wts", String(seconds)] as [string, string]].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const query = all.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value.replace(/[!'()*]/g, ""))}`).join("&");
    const rid = createHash("md5").update(query + mixinKey).digest("hex");

    return `${query}&w_rid=${rid}`;
}

const keyOf = (url: unknown): string => (typeof url === "string" ? (url.split("/").pop() ?? "").split(".")[0]! : "");

export class WbiSigner implements Signer {
    readonly id = "bilibili-wbi";
    readonly adds = ["w_rid", "wts"] as const;
    #keys: { mixin: string; at: number } | undefined;

    async #mixin(page: SignerPage, now: number): Promise<string> {
        if (this.#keys !== undefined && now - this.#keys.at < WBI_KEYS_MS) {
            return this.#keys.mixin;
        }

        const nav = (await page.json(WBI_NAV)) as { data?: { wbi_img?: { img_url?: unknown; sub_url?: unknown } } };
        const img = keyOf(nav.data?.wbi_img?.img_url);
        const sub = keyOf(nav.data?.wbi_img?.sub_url);

        if (img.length < 32 || sub.length < 32) {
            throw new SiteError("broken", `Bilibili's nav answer has no WBI keys (data.wbi_img): it said ${JSON.stringify(nav).slice(0, 300)}`, 1);
        }

        this.#keys = { mixin: wbiMixinKey(img, sub), at: now };

        return this.#keys.mixin;
    }

    async sign(url: URL, page: SignerPage, now: number): Promise<URL> {
        const mixin = await this.#mixin(page, now);
        const signed = new URL(url.href);

        signed.search = wbiQuery([...url.searchParams], mixin, Math.round(now / 1000));

        return signed;
    }

    /** Forget the keys (a call answered that the signature is wrong): asked again next time. */
    forget(): void {
        this.#keys = undefined;
    }
}

/** The signers pi-phone has, by id. */
export function makeSigners(): Map<string, Signer> {
    const wbi = new WbiSigner();

    return new Map<string, Signer>([[wbi.id, wbi]]);
}
