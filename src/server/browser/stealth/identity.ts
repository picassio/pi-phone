/**
 * Who Pi's browser says it is, with stealth on (PP-619): a person's Chrome on the computer the browser runs on.
 *
 * Nothing is made up about the computer: `probeBrowser` asks the browser itself, on a blank tab of its own, what it
 * shows a page (its user agent, `navigator.platform`, its languages, and its Client Hints' high-entropy values, the
 * operating system's version among them), and the identity is that, with only what gives a headless Chrome away
 * changed: "HeadlessChrome" in the user agent and the brands becomes the browser's own brand. The user agent is the
 * reduced one Chrome sends since UA-Reduction (`Chrome/<major>.0.0.0`, the operating system frozen as Chrome freezes
 * it), and `Sec-CH-UA*`, `navigator.userAgentData` and `Accept-Language` (with `navigator.languages`) say the same
 * (`Emulation.setUserAgentOverride` with its `userAgentMetadata`). So they match `process.platform` of the machine
 * the browser runs on, and its locale.
 *
 * A page laid out as a phone's (Pi's browser's phone size) is Chrome on Android (`phoneIdentity`): that is an
 * emulation, its device fixed (`EMULATED_PHONE`), as the computer is no phone.
 *
 * pi-phone sends no header of its own to pages: no `X-Requested-With`, no app name in the user agent (the phone's
 * WebView sends X-Requested-With, with Chrome's package name in it: PiApplication.java; it is not this).
 * `Accept-Language` is the browser's own languages, as Chrome writes them.
 */
import { Cdp } from "../cdp.ts";

export type Brand = { brand: string; version: string };

/** What a browser shows a page by itself, as `probeBrowser` reads it on a blank tab. */
export type BrowserFacts = {
    /** `Browser.getVersion`'s product ("HeadlessChrome/131.0.6778.85") and user agent. */
    product: string;
    userAgent: string;
    /** `navigator.platform` ("Linux x86_64", "Win32", "MacIntel"). */
    platform: string;
    languages: string[];
    brands: Brand[];
    fullVersionList: Brand[];
    /** Client Hints: "Linux", "Windows", "macOS", "Chrome OS", "Android"; and the rest of the high-entropy values. */
    platformName: string;
    platformVersion: string;
    architecture: string;
    bitness: string;
    wow64: boolean;
    model: string;
    formFactors?: string[];
    /** What gives it away, measured: `navigator.webdriver`, plugins, `window.chrome`'s members, WebGL's GPU, the window. */
    webdriver: boolean;
    plugins: number;
    chromeKeys: string[];
    webgl: { vendor: string; renderer: string } | null;
    outer: { width: number; height: number };
    inner: { width: number; height: number };
    /** `Notification.permission`, and what `navigator.permissions.query` says of notifications. */
    notification: string;
    notificationQuery: string;
};

/** The browser family a headless Chrome presents as, by its binary (`familyOf`): Google Chrome, Chromium, or Edge. */
export type BrowserFamily = "chrome" | "chromium" | "edge";

/** `Emulation.setUserAgentOverride`'s parameters. */
export type Identity = {
    userAgent: string;
    platform: string;
    acceptLanguage: string;
    userAgentMetadata: {
        brands: Brand[];
        fullVersionList: Brand[];
        fullVersion: string;
        platform: string;
        platformVersion: string;
        architecture: string;
        model: string;
        mobile: boolean;
        bitness: string;
        wow64: boolean;
        formFactors?: string[];
    };
};

/**
 * The family a binary is (its path): Edge (`msedge`), Chromium (`chromium`), else Google Chrome, which a headless
 * shell of Chrome for Testing is too. A browser whose binary is not known presents as Google Chrome (documented).
 */
export function familyOf(binary: string | undefined): BrowserFamily {
    const name = (binary ?? "").toLowerCase();

    if (/msedge|microsoft[ -]edge/.test(name)) {
        return "edge";
    }

    return /chromium/.test(name) ? "chromium" : "chrome";
}

const FAMILY_BRAND: Record<BrowserFamily, string | undefined> = { chrome: "Google Chrome", edge: "Microsoft Edge", chromium: undefined };

/** Whether the browser is a headless one: its product or user agent says HeadlessChrome. */
export const isHeadless = (facts: Pick<BrowserFacts, "product" | "userAgent">): boolean => /Headless/i.test(facts.product) || /HeadlessChrome/.test(facts.userAgent);

/**
 * The operating system in a reduced user agent, as Chrome freezes it (UA-Reduction): Windows NT 10.0 for every
 * Windows, macOS 10_15_7 for every Mac, x86_64 for every Linux, Android 10 and model K for every phone.
 */
export function osToken(platformName: string): string {
    switch (platformName) {
        case "Windows":
            return "Windows NT 10.0; Win64; x64";
        case "macOS":
            return "Macintosh; Intel Mac OS X 10_15_7";
        case "Chrome OS":
            return "X11; CrOS x86_64 14541.0.0";
        case "Android":
            return "Linux; Android 10; K";
        case "Linux":
            return "X11; Linux x86_64";
        default:
            throw new Error(`The browser says it runs on "${platformName}", which Pi's browser has no user agent for.`);
    }
}

/** A brand list with the headless brand made the family's (or dropped, for Chromium), in the browser's own order. */
function brandsOf(list: readonly Brand[], family: BrowserFamily): Brand[] {
    const brand = FAMILY_BRAND[family];
    const out: Brand[] = [];

    for (const each of list) {
        if (each.brand === "HeadlessChrome") {
            if (brand !== undefined && !list.some((other) => other.brand === brand)) {
                out.push({ brand, version: each.version });
            }
        } else {
            out.push({ ...each });
        }
    }

    return out;
}

/**
 * The languages for `Emulation.setUserAgentOverride`'s `acceptLanguage`, as Chrome takes them: each tag, its base
 * language after its regional ones when not listed, no q values (Chrome writes those in the header itself, "en-US,
 * en;q=0.9"; given here, they would show in `navigator.languages`: measured). ["en-US"] is "en-US,en".
 */
export function acceptLanguageOf(languages: readonly string[]): string {
    const tags: string[] = [];

    for (const tag of languages.map((each) => each.trim()).filter((each) => each !== "")) {
        if (!tags.includes(tag)) {
            tags.push(tag);
        }
    }

    // A base language goes after the last regional tag of it, unless listed.
    const expanded: string[] = [];

    tags.forEach((tag, index) => {
        expanded.push(tag);

        const base = tag.split("-")[0]!;
        const later = tags.slice(index + 1).some((each) => each.split("-")[0] === base);

        if (base !== tag && !later && !tags.includes(base) && !expanded.includes(base)) {
            expanded.push(base);
        }
    });

    if (expanded.length === 0) {
        throw new Error("The browser says it has no language: Pi's browser cannot write its Accept-Language.");
    }

    return expanded.join(",");
}

const major = (version: string): string => version.split(".")[0] ?? version;

/** The reduced user agent of Chrome (or Edge) `version` on `os`. */
export function reducedUserAgent(os: string, version: string, { mobile = false, family = "chrome" as BrowserFamily } = {}): string {
    const m = major(version);

    return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${m}.0.0.0 ${mobile ? "Mobile " : ""}Safari/537.36${family === "edge" ? ` Edg/${m}.0.0.0` : ""}`;
}

/** A full version ("158.0.7000.12") in `text` after "Chrome/" (or HeadlessChrome/, Edg/), if it has one. */
const versionIn = (text: string): string | undefined => /(?:Chrome|Edg)\/(\d+\.\d+\.\d+\.\d+)/.exec(text)?.[1];

/**
 * The full version: Client Hints' (the Chromium brand's, else the first Chrome or Edge brand's), else
 * `Browser.getVersion`'s product ("HeadlessChrome/158.0.7000.12"), else the user agent's. A Chrome started with
 * `--user-agent` gives Client Hints with no full versions (measured), as a running one does after pi-phone's server
 * started again without its kept facts (Build #580); its product still says its version. A reduced user agent's
 * ("158.0.0.0") is the last resort: the major is right.
 */
export function fullVersionOf(facts: Pick<BrowserFacts, "fullVersionList" | "product" | "userAgent">): string {
    const named = facts.fullVersionList.find((each) => each.brand === "Chromium") ?? facts.fullVersionList.find((each) => /Chrom|Edge/.test(each.brand));
    const version = named?.version ?? versionIn(facts.product) ?? versionIn(facts.userAgent);

    if (version === undefined) {
        throw new Error("The browser gave its version nowhere (Client Hints, its product, its user agent): Pi's browser cannot say which Chrome it is.");
    }

    return version;
}

/**
 * Client Hints' full version list: the browser's own, or, when it gave none, its brands with the full version as
 * Chrome writes it there: the browser's brands the full version, the GREASE brand its major with ".0.0.0".
 */
function fullVersionListOf(facts: Pick<BrowserFacts, "fullVersionList" | "brands">, fullVersion: string): Brand[] {
    if (facts.fullVersionList.length > 0) {
        return facts.fullVersionList;
    }

    return facts.brands.map((each) => ({ brand: each.brand, version: /Chrom|Edge/.test(each.brand) ? fullVersion : `${each.version}.0.0.0` }));
}

/**
 * Facts kept as JSON (`facts.json` on a machine), when they are facts: anything else (cut short, of another shape) is
 * none, and the browser is read again.
 */
export function factsOf(text: string): BrowserFacts | undefined {
    let value: unknown;

    try {
        value = JSON.parse(text);
    } catch {
        return undefined;
    }

    if (typeof value !== "object" || value === null) {
        return undefined;
    }

    const facts = value as Record<string, unknown>;
    const strings = ["product", "userAgent", "platform", "platformName", "platformVersion", "architecture", "bitness", "model"];
    const brands = (list: unknown) => Array.isArray(list) && list.every((each: unknown) => typeof each === "object" && each !== null && typeof (each as Brand).brand === "string" && typeof (each as Brand).version === "string");

    if (
        !strings.every((name) => typeof facts[name] === "string") ||
        !Array.isArray(facts.languages) ||
        !facts.languages.every((each: unknown) => typeof each === "string") ||
        !brands(facts.brands) ||
        !brands(facts.fullVersionList) ||
        typeof facts.webdriver !== "boolean"
    ) {
        return undefined;
    }

    try {
        fullVersionOf(value as BrowserFacts);
        osToken(String(facts.platformName));
        acceptLanguageOf(facts.languages as string[]);
    } catch {
        return undefined;
    }

    return value as BrowserFacts;
}

/** The browser on its own computer, as a person's: its facts with the headless brand and user agent made its family's. */
export function desktopIdentity(facts: BrowserFacts, family: BrowserFamily): Identity {
    const fullVersion = fullVersionOf(facts);

    return {
        userAgent: reducedUserAgent(osToken(facts.platformName), fullVersion, { family }),
        platform: facts.platform,
        acceptLanguage: acceptLanguageOf(facts.languages),
        userAgentMetadata: {
            brands: brandsOf(facts.brands, family),
            fullVersionList: brandsOf(fullVersionListOf(facts, fullVersion), family),
            fullVersion,
            platform: facts.platformName,
            platformVersion: facts.platformVersion,
            architecture: facts.architecture,
            model: facts.model,
            mobile: false,
            bitness: facts.bitness,
            wow64: facts.wow64,
            ...(facts.formFactors === undefined ? {} : { formFactors: facts.formFactors }),
        },
    };
}

/**
 * The phone Pi's browser emulates at phone size on a computer (a page laid out as a phone's is served the phone page):
 * fixed, as the computer is no phone and has no such values to read.
 */
export const EMULATED_PHONE = { platform: "Linux armv81", platformVersion: "14.0.0", model: "Pixel 8", architecture: "", bitness: "", formFactors: ["Mobile"] } as const;

/** Chrome on Android, the browser's own version and brands: for a page laid out as a phone's. */
export function phoneIdentity(facts: BrowserFacts, family: BrowserFamily): Identity {
    const fullVersion = fullVersionOf(facts);

    return {
        userAgent: reducedUserAgent(osToken("Android"), fullVersion, { mobile: true, family }),
        platform: EMULATED_PHONE.platform,
        acceptLanguage: acceptLanguageOf(facts.languages),
        userAgentMetadata: {
            brands: brandsOf(facts.brands, family),
            fullVersionList: brandsOf(fullVersionListOf(facts, fullVersion), family),
            fullVersion,
            platform: "Android",
            platformVersion: EMULATED_PHONE.platformVersion,
            architecture: EMULATED_PHONE.architecture,
            model: EMULATED_PHONE.model,
            mobile: true,
            bitness: EMULATED_PHONE.bitness,
            wow64: false,
            ...(facts.formFactors === undefined ? {} : { formFactors: [...EMULATED_PHONE.formFactors] }),
        },
    };
}

/** `probeBrowser` over a browser endpoint of its own (`ws://…/devtools/browser/…`), closed after. */
export async function probeEndpoint(url: string): Promise<BrowserFacts> {
    const browser = await Cdp.connect({ url });

    try {
        return await probeBrowser(browser);
    } finally {
        browser.close();
    }
}

/**
 * The page `probeBrowser` reads on: an https address answered by DevTools itself (`Fetch.fulfillRequest`), a secure
 * context on every system with no network and no file. `file:///` was: on Windows it never loads (PP-626:
 * `net::ERR_TOO_MANY_REDIRECTS`), so a Windows machine's Chrome had no facts and no stealth. `.invalid` never resolves,
 * should a request ever get past the answer.
 */
export const PROBE_URL = "https://pi-phone-probe.invalid/";

/** What `probeBrowser` runs on its blank tab: the page's own view of the browser. */
const PROBE = `(async () => {
  const ua = navigator.userAgentData;
  if (!ua) return { error: 'navigator.userAgentData is missing' };
  const high = await ua.getHighEntropyValues(['architecture','bitness','model','platformVersion','fullVersionList','wow64','formFactors']);
  let webgl = null;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    if (info) webgl = { vendor: String(gl.getParameter(info.UNMASKED_VENDOR_WEBGL)), renderer: String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) };
  } catch {}
  let notificationQuery = '';
  try { notificationQuery = (await navigator.permissions.query({ name: 'notifications' })).state; } catch {}
  return {
    userAgent: navigator.userAgent, platform: navigator.platform, languages: [...navigator.languages],
    brands: ua.brands.map(b => ({ brand: b.brand, version: b.version })),
    fullVersionList: (high.fullVersionList || []).map(b => ({ brand: b.brand, version: b.version })),
    platformName: ua.platform, platformVersion: high.platformVersion || '', architecture: high.architecture || '',
    bitness: high.bitness || '', wow64: !!high.wow64, model: high.model || '',
    ...(Array.isArray(high.formFactors) ? { formFactors: [...high.formFactors] } : {}),
    webdriver: navigator.webdriver === true, plugins: navigator.plugins.length,
    chromeKeys: typeof window.chrome === 'object' && window.chrome ? Object.keys(window.chrome) : [],
    webgl, outer: { width: outerWidth, height: outerHeight }, inner: { width: innerWidth, height: innerHeight },
    notification: typeof Notification === 'function' ? Notification.permission : '', notificationQuery,
  };
})()`;

/**
 * Read what the browser shows a page (`BrowserFacts`), over its own connection (`/devtools/browser/…`): on a tab of its
 * own, made in the background and closed after, with no override, at `PROBE_URL` (Client Hints' high-entropy values
 * need a secure context, which a blank tab or a `data:` page is not). Throws with what it could not read.
 */
export async function probeBrowser(browser: Cdp): Promise<BrowserFacts> {
    const version = await browser.send<{ product?: string; userAgent?: string }>("Browser.getVersion");
    const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true });

    try {
        const page = await browser.attach(targetId);

        try {
            // Every request of this tab is answered here, never by the network: the probe's address with a blank page,
            // anything else (its icon) refused.
            page.on("Fetch.requestPaused", (params) => {
                const request = params.request as { url?: string } | undefined;
                const answer =
                    request?.url === PROBE_URL
                        ? page.send("Fetch.fulfillRequest", {
                              requestId: params.requestId,
                              responseCode: 200,
                              responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
                              body: Buffer.from("<!doctype html><title>pi-phone</title>").toString("base64"),
                          })
                        : page.send("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" });

                void answer.catch(() => {});
            });
            await page.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
            await page.send("Page.navigate", { url: PROBE_URL });

            let last = "no answer";

            // Until the probe's document is there (the blank one before it is no secure context).
            for (const until = Date.now() + 10_000; Date.now() < until; ) {
                type Answer = { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
                const answer: Answer = await page
                    .send<Answer>("Runtime.evaluate", {
                        expression: `location.href === ${JSON.stringify(PROBE_URL)} && document.readyState !== 'loading' ? ${PROBE} : { error: 'not loaded' }`,
                        awaitPromise: true,
                        returnByValue: true,
                    })
                    .catch((error: unknown): Answer => ({ exceptionDetails: { text: error instanceof Error ? error.message : String(error) } }));
                const value = answer.result?.value as (Omit<BrowserFacts, "product"> & { error?: string }) | undefined;

                if (answer.exceptionDetails === undefined && value !== undefined && value.error === undefined) {
                    return { ...value, product: String(version.product ?? "") };
                }

                last = answer.exceptionDetails?.exception?.description?.split("\n")[0] ?? answer.exceptionDetails?.text ?? value?.error ?? "no answer";
                await new Promise((resolve) => setTimeout(resolve, 100));
            }

            throw new Error(`Pi's browser could not read what the browser shows a page: ${last}`);
        } finally {
            page.close();
        }
    } finally {
        await browser.send("Target.closeTarget", { targetId });

        // Chrome closes it a moment later: until then it is listed, and would be taken for a tab a page opened.
        for (const until = Date.now() + 5000; Date.now() < until; ) {
            const { targetInfos } = await browser.send<{ targetInfos: { targetId: string }[] }>("Target.getTargets");

            if (!targetInfos.some((each) => each.targetId === targetId)) {
                break;
            }

            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }
}
