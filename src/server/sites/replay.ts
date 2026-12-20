/**
 * A site tool's call (PP-670): the tool's own steps, run again in the site's work tab with no model and no read of the
 * page. API mode makes the site's own request in the page's world (its cookies, its origin), signed again when its
 * signer says so, and gives what `output` reads of the JSON; UI mode does its steps on controls found by role and name
 * and reads the result with its selectors.
 *
 * What the site answers when it refuses (a code that is not ok, an HTTP error) comes back in its own words (`said`);
 * what no longer matches the tool (an address gone, a field or a control missing) is `broken`, with the step, so the
 * model can take over from there and write a new version (`learn.ts`).
 */
import { fetchScript, type Fetched, findScript, readScript, waitScript } from "./page.ts";
import { callArgs, fillBody, fillText, fillUrl, onOrigins, project, readPath } from "./spec.ts";
import type { Signer, SignerPage } from "./signers.ts";
import { type ApiTool, SiteError, type SitePack, type SiteTab, type SiteTool, type UiTool } from "./types.ts";

export type ReplayDeps = {
    tab: SiteTab;
    pack: SitePack;
    signers: ReadonlyMap<string, Signer>;
    now: () => number;
    sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    signal?: AbortSignal;
    /** How long a UI step waits for its control, a wait step for its text, and a read for its items (tests: less). */
    waitMs?: number;
};

const EXCERPT = 600;

const host = (url: string): string => {
    try {
        return new URL(url).hostname;
    } catch {
        return "";
    }
};

/** The work tab on one of the site's pages: loaded at `home` when it is anywhere else (once, after its Chrome starts). */
export async function onSite(tab: SiteTab, pack: SitePack): Promise<void> {
    const now = await tab.url().catch(() => "");

    if (onOrigins(host(now), pack.origins)) {
        return;
    }

    await tab.navigate(pack.home).catch(() => undefined);

    const after = await tab.url().catch(() => "");

    if (!onOrigins(host(after), pack.origins)) {
        throw new SiteError("setup", `${pack.name}'s home ${pack.home} did not open in its browser (the tab is at ${after || "nothing"}).`);
    }
}

/**
 * The site's JSON for one request, checked: an answer that is not JSON, an HTTP error, or the site's code that is not
 * ok is said in its own words. `step`: the step it is, for `broken`.
 */
export async function siteJson(tab: SiteTab, pack: SitePack, request: { method: string; url: string; body?: string; contentType?: string }, step: number): Promise<unknown> {
    const fetched = await tab.evaluate<Fetched>(fetchScript(request));
    const where = `${request.method} ${request.url.split("?")[0]}`;

    if ("error" in fetched) {
        throw new SiteError("said", `Step ${step} (${where}): the request failed in ${pack.name}'s page: ${fetched.error}`);
    }

    let json: unknown;
    let parsed = false;

    try {
        json = JSON.parse(fetched.text);
        parsed = true;
    } catch {
        // Said below, with what it was.
    }

    if (parsed && pack.answer !== undefined) {
        const code = readPath(json, pack.answer.code);

        if (code !== undefined && !pack.answer.ok.some((each) => String(each) === String(code))) {
            const words = pack.answer.message === undefined ? undefined : readPath(json, pack.answer.message);
            const said = `${pack.name} answered code ${String(code)}${typeof words === "string" && words !== "" ? `: "${words}"` : ""} (HTTP ${fetched.status}; its answer: ${fetched.text.slice(0, EXCERPT)})`;

            if ((pack.answer.signedOut ?? []).some((each) => String(each) === String(code))) {
                throw new SiteError("signin", `Step ${step} (${where}): ${said}. Sign in: site_sign_in site=${pack.id}.`);
            }

            throw new SiteError("said", `Step ${step} (${where}): ${said}`);
        }
    }

    if (fetched.status === 404 || fetched.status === 410) {
        throw new SiteError("broken", `Step ${step} (${where}): HTTP ${fetched.status}, the address is gone: ${fetched.text.slice(0, EXCERPT)}`, step);
    }

    if (fetched.status < 200 || fetched.status > 299) {
        throw new SiteError("said", `Step ${step} (${where}): ${pack.name} answered HTTP ${fetched.status}: ${fetched.text.slice(0, EXCERPT)}`);
    }

    if (!parsed) {
        throw new SiteError("broken", `Step ${step} (${where}): the answer is ${fetched.type || "not JSON"}, not JSON: ${fetched.text.slice(0, EXCERPT)}`, step);
    }

    if (fetched.cut) {
        throw new SiteError("broken", `Step ${step} (${where}): the answer is larger than a site tool reads.`, step);
    }

    return json;
}

/**
 * The page's JSON for a signer (its keys), as a GET of the site: without the pack's code check, as the answer a signer
 * reads may say signed out and still hold its keys (Bilibili's `nav` answers -101 with `wbi_img`, measured).
 */
const signerPage = (tab: SiteTab, pack: SitePack): SignerPage => {
    const { answer: _answer, ...plain } = pack;

    return { json: (url) => siteJson(tab, plain, { method: "GET", url }, 1) };
};

async function replayApi(tool: ApiTool, args: Record<string, string | number | boolean>, deps: ReplayDeps): Promise<unknown> {
    const { tab, pack } = deps;
    let url = new URL(fillUrl(tool.request.url, args));

    await onSite(tab, pack);

    const signer = tool.request.signer === undefined ? undefined : deps.signers.get(tool.request.signer);

    if (tool.request.signer !== undefined && signer === undefined) {
        throw new SiteError("setup", `pi-phone has no signer ${tool.request.signer}.`);
    }

    if (signer !== undefined) {
        url = await signer.sign(url, signerPage(tab, pack), deps.now());
    }

    let json: unknown;

    try {
        json = await siteJson(
            tab,
            pack,
            {
                method: tool.request.method,
                url: url.href,
                ...(tool.request.body === undefined ? {} : { body: fillBody(tool.request.body, args, tool.request.contentType) }),
                ...(tool.request.contentType === undefined ? {} : { contentType: tool.request.contentType }),
            },
            1,
        );
    } catch (error) {
        // A refused signature may be stale keys: asked again next time.
        if (error instanceof SiteError && error.kind === "said" && signer !== undefined && "forget" in signer && typeof signer.forget === "function") {
            (signer.forget as () => void)();
        }

        throw error;
    }

    return project(json, tool.output, 2);
}

/** Ask the page `script` until it is true, or `ms` pass. */
async function until(deps: ReplayDeps, ms: number, check: () => Promise<boolean>): Promise<boolean> {
    const end = deps.now() + ms;

    for (;;) {
        if (await check().catch(() => false)) {
            return true;
        }

        if (deps.now() >= end) {
            return false;
        }

        await deps.sleep(300, deps.signal);
    }
}

type Found = { x: number; y: number; role: string; name: string } | null;

async function replayUi(tool: UiTool, args: Record<string, string | number | boolean>, deps: ReplayDeps): Promise<unknown> {
    const { tab, pack } = deps;
    const wait = deps.waitMs ?? 10_000;

    if (tool.steps[0]?.do !== "open") {
        await onSite(tab, pack);
    }

    for (const [index, step] of tool.steps.entries()) {
        const number = index + 1;

        if (deps.signal?.aborted === true) {
            throw deps.signal.reason instanceof Error ? deps.signal.reason : new Error("Stopped.");
        }

        if (step.do === "open") {
            const url = fillUrl(step.url, args);

            await tab.navigate(url).catch(() => undefined);

            const at = await tab.url().catch(() => "");

            if (!onOrigins(host(at), pack.origins)) {
                throw new SiteError("broken", `Step ${number}: ${url} did not open (the tab is at ${at || "nothing"}).`, number);
            }

            continue;
        }

        if (step.do === "click" || step.do === "type") {
            let found: Found = null;

            await until(deps, wait, async () => {
                found = await tab.evaluate<Found>(findScript({ ...(step.role === undefined ? {} : { role: step.role }), name: step.name }, step.do === "type"));

                return found !== null;
            });

            if (found === null) {
                throw new SiteError("broken", `Step ${number}: no ${step.role ?? "control"} named "${step.name}" on ${await tab.url().catch(() => "the page")}.`, number);
            }

            const target = found as { x: number; y: number };

            if (step.do === "click") {
                await tab.click(target.x, target.y);
            } else {
                await tab.insertText(fillText(step.text, args));
            }

            await deps.sleep(300, deps.signal);
            continue;
        }

        if (step.do === "press") {
            await tab.press(step.key);
            await deps.sleep(300, deps.signal);
            continue;
        }

        if (step.text === undefined && step.selector === undefined) {
            await deps.sleep(step.ms ?? 0, deps.signal);
            continue;
        }

        const shows = await until(deps, step.ms ?? wait, async () => tab.evaluate<boolean>(waitScript({ ...(step.text === undefined ? {} : { text: step.text }), ...(step.selector === undefined ? {} : { selector: step.selector }) })));

        if (!shows) {
            throw new SiteError("broken", `Step ${number}: the page never showed ${step.text === undefined ? step.selector : `"${step.text}"`}.`, number);
        }
    }

    const step = tool.steps.length + 1;
    let read: { items: Record<string, string | null>[]; found: number } | { error: string } = { items: [], found: 0 };

    await until(deps, wait, async () => {
        read = await tab.evaluate<typeof read>(readScript(tool.read));

        return "error" in read || read.found > 0;
    });

    const got = read as { items: Record<string, string | null>[]; found: number } | { error: string };

    if ("error" in got) {
        throw new SiteError("broken", `Reading the result: ${tool.read.list} is not a selector the page takes (${got.error}).`, step);
    }

    if (got.found === 0 && tool.read.allowEmpty !== true) {
        throw new SiteError("broken", `Reading the result: nothing on ${await tab.url().catch(() => "the page")} matches ${tool.read.list}.`, step);
    }

    return got.items;
}

/** One call: the arguments checked, then the tool's steps. */
export async function replay(tool: SiteTool, given: Record<string, unknown>, deps: ReplayDeps): Promise<unknown> {
    const args = callArgs(tool, given);

    return tool.mode === "api" ? replayApi(tool, args, deps) : replayUi(tool, args, deps);
}
