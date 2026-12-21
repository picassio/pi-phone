/**
 * Site tools as Pi's tools (PP-670), in the app's extension `pocket-sites`, installed again whenever a pack, a tool or a
 * setting changes. All of them wait for tool_search (`deferred`), and only the owner's sessions use them: the sites are
 * the owner's own accounts.
 *
 * - `site_list`: the sites, where each one's browser runs, its tools (on or off, version, mode, effect), and its open
 *   learning run; with check, whether each is signed in.
 * - `site_pack_save`: add, change, undo or remove a site's pack, on a card: the owner's own data (no site comes with
 *   the app), in versions; with its signers (scripts shown whole on the card, run in the site's page) and, to bring a
 *   pack in whole, its tools (installed off).
 * - `site_learn`: one run of the site with the network recorder on, a move at a time (open, act, view, body, code,
 *   stop); code finds where the page's own scripts compute a signature, for Pi to write the pack's signer.
 * - `site_tool_save`: write a tool from that run (API mode from one of its requests; UI mode from its steps), shown on a
 *   card whole with what it asks the site, tried once when `try` gives arguments; a new tool is installed off, an edit
 *   is a new version (its diff on the card).
 * - `site_tool_set`: on (card), off, undo or restore a version (card), remove (card), versions.
 * - `site_sign_in`: a QR code on a card for the site's app to scan (the site's answer closes it), the sign-in page in
 *   the session's Browser panel, then done; or check.
 * - Each tool that is on: `site_<site>_<name>`, replayed without a model (`sites.ts`); one whose effect is send, pay,
 *   book or delete asks the owner on a card at each call.
 */
import { generateUnifiedPatch } from "@earendil-works/pi-coding-agent";
import { defineExtension, defineTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str, union } from "@earendil-works/pi-schema";
import QRCode from "qrcode";
import type { ApprovalRequest, PocketHost, SiteForm } from "../host.ts";
import { ownerCard, riskyWord } from "../risky.ts";
import { anyObject, jsonText, literal } from "../tool-schema.ts";
import type { Sites, ToolDraft } from "./sites.ts";
import { packText, parsePack, parseTool, toolRequests, toolSchema } from "./spec.ts";
import { SIGNER_MS, SiteError, type SitePack, type SiteTool, toolName, type UiStep } from "./types.ts";

export const SITES_EXTENSION = "pocket-sites";
export const SITE_TOOLS = ["site_list", "site_pack_save", "site_learn", "site_tool_save", "site_tool_set", "site_sign_in"] as const;
export const SITES_SECTION = "site_tools";
const CARD_WAIT = 15 * 60_000;
const BODY_MAX = 8000;

type Caller = { conversationId: unknown; taskId: unknown; callId?: string };
type Host = Pick<PocketHost, "approvals" | "requesterOf" | "people">;

export type SitesExtensionOptions = {
    host: Host;
    /** The setting `sites.enabled`: off, every tool says so and no site tool is offered. */
    on: () => boolean;
    sites: () => Sites;
    /** Where a site's browser runs, in words (its machine, proxy, mode), or why it cannot run. */
    where: (site: string) => string;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
};

const reply = (text: string, isError = false) => ({ output: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const json = (value: unknown) => JSON.stringify(value, null, 2);

const OFF = "Site tools are off: the owner turns them on with the setting sites.enabled (setting_change).";

export function sitesExtension(options: SitesExtensionOptions): Extension {
    const { host } = options;
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const now = options.now ?? Date.now;

    /** The owner's session, with site tools on; else why not. */
    const ready = (caller: Caller): Sites => {
        if (!options.on()) {
            throw new SiteError("setup", OFF);
        }

        const id = host.requesterOf(Number(caller.conversationId) as never);
        const person = host.people().find((each) => each.id === id);

        if (person?.role !== "owner") {
            throw new SiteError("refused", "Site tools use the owner's own accounts: only the owner's sessions use them.");
        }

        return options.sites();
    };

    /** A card in the session: whether the owner approved it. */
    const ask = async (caller: Caller, context: unknown, key: string, subject: string, reason: string, form: SiteForm): Promise<{ allow: boolean; by: string; id: string }> => {
        const id = `site-${key}-${String(caller.taskId)}-${String(caller.callId)}`;
        const request: ApprovalRequest = {
            id,
            conversationId: Number(caller.conversationId) as never,
            taskId: caller.taskId as never,
            ...(caller.callId === undefined ? {} : { callId: caller.callId }),
            tool: form.tool ?? `site ${form.site}`,
            subject,
            reason,
            form,
            createdAt: now(),
        };
        const answer = await host.approvals.request(request, context as never);

        return { allow: answer.allow, by: answer.by, id };
    };
    const declined = (by: string, what: string) => reply(`${by === "superseded" ? "The request was replaced" : `${by} declined`}: ${what}`, true);
    const guard = async (work: () => Promise<{ output: { type: "text"; text: string }[]; isError?: boolean }>) => {
        try {
            return await work();
        } catch (error) {
            return reply(message(error), true);
        }
    };

    const listWords = (sites: Sites, site: string | undefined, checks: Map<string, string>, whole = false): string => {
        const packs = site === undefined ? sites.store.packs() : [sites.store.need(site)];

        if (packs.length === 0) {
            return "No site is added yet: site_pack_save adds one (a pack you write for the owner's site; none comes with the app).";
        }

        const lines = packs.map((pack) => {
            const tools = sites.store.tools(pack.id);
            const toolLines = tools.map((each) => `  - ${toolName(pack.id, each.name)} (${each.enabled ? "on" : "off"}, v${each.current} of ${each.versions}, ${each.tool.mode}, ${each.tool.effect}): ${each.tool.description}`);

            const signers = (pack.signers ?? []).map((each) => `${each.id} (writes ${each.adds.join(", ")})`);

            return [
                `${pack.name} (${pack.id}, pack v${sites.store.packVersions(pack.id).current}): ${pack.origins.join(", ")}; ${options.where(pack.id)}${signers.length === 0 ? "" : `; signers ${signers.join(", ")}`}${checks.has(pack.id) ? `; ${checks.get(pack.id)}` : ""}${sites.learning(pack.id) ? "; a learning run is open" : ""}`,
                ...(toolLines.length === 0 ? ["  no tools yet: learn one with site_learn"] : toolLines),
                ...(whole ? [`  pack whole: ${JSON.stringify(pack)}`, ...tools.map((each) => `  ${toolName(pack.id, each.name)} whole: ${JSON.stringify(each.tool)}`)] : []),
            ].join("\n");
        });
        const problems = sites.store.problems();

        return [...lines, ...(problems.length === 0 ? [] : [`Not read: ${problems.join("; ")}`])].join("\n");
    };

    const fixed: ToolRegistration[] = [
        defineTool({
            name: "site_list",
            description:
                "Site tools: the sites the owner added (each with a Chrome and profile of its own on the machine its settings name), their tools (site_<site>_<name>, on or off, version, API or UI mode, effect), and learning runs. check: whether each is signed in (one request each).",
            parameters: obj({
                site: opt(str({ description: "Only this site's id" })),
                check: opt(bool({ description: "Ask each site whether its profile is signed in" })),
                whole: opt(bool({ description: "Each pack and tool whole, as JSON (to change one, or keep a copy)" })),
            }),
            execute: (args, api, context) =>
                guard(async () => {
                    const sites = ready(api);
                    const checks = new Map<string, string>();

                    if (args.check === true) {
                        for (const pack of args.site === undefined ? sites.store.packs() : [sites.store.need(args.site)]) {
                            if (pack.signedIn === undefined) {
                                continue;
                            }

                            const state = await sites.check(pack.id, context.abortSignal).catch((error: unknown) => ({ signedIn: false as const, why: message(error) }));

                            checks.set(pack.id, state.signedIn ? "signed in" : `not signed in (${state.why})`);
                        }
                    }

                    return reply(listWords(sites, args.site, checks, args.whole === true));
                }),
        }),
        defineTool({
            name: "site_pack_save",
            description:
                "Add, change, undo or remove a site's pack for site tools, after the owner approves a card. A pack is the owner's own data (no site comes with pi-phone), kept in versions: its id, name, origins, home page, sign-in (a QR code its app scans, or its sign-in page), signed-in check, how it answers, and signers: scripts the pack carries that sign a request as the site's page does (shown whole on the card, run in the site's page at each call, never in the app). tools brings the pack's tools in with it (installed off). Where its browser runs is the owner's settings (sites.<id>.machine and others), never the pack.",
            parameters: obj({
                pack: opt(
                    anyObject({
                        description:
                            "The pack: {id, name, origins, home, signIn?: {page?, qr?}, signedIn?: {url, path, equals}, answer?: {code, message?, ok, signedOut?}, signers?: [{id, adds: [query names it writes], script, ms?}], terms?}. A signer's script is the body of async (request, site) => {...}: request {url, method, params (the query by name, without its names), now (ms), state (kept between calls, emptied when the site refuses)}, site {json(url): a GET of the site with its cookies, md5(text), sha256(text)}; it returns the values to set: {name: value}",
                    }),
                ),
                tools: opt(arr(anyObject(), { description: "With pack: its tools, each whole as site_list whole=true gives it ({name, description, params, required, effect, mode, request | steps and read, output?, page?}), saved with it, a new one off" })),
                note: opt(str({ description: "What changed, for its version" })),
                remove: opt(str({ description: "Remove this site, with all its tools" })),
                undo: opt(str({ description: "This site's pack goes back to the version before (a card)" })),
                restore: opt(str({ description: "This site's pack goes to version (a card)" })),
                version: opt(int({ description: "restore: the version" })),
                versions: opt(str({ description: "This site's pack versions" })),
            }),
            prepareArguments: jsonText("site_pack_save", { pack: "object", tools: "objects" }),
            execute: (args, api, context) =>
                guard(async () => {
                    const sites = ready(api);

                    if (args.remove !== undefined) {
                        const pack = sites.store.need(args.remove);
                        const tools = sites.store.tools(pack.id).length;
                        const answer = await ask(api, context, "pack-remove", `Remove the site ${pack.name}`, `Its ${tools} tool${tools === 1 ? "" : "s"} and their versions go; its browser stops (its profile stays on the machine).`, {
                            type: "site",
                            action: "pack-remove",
                            site: pack.id,
                            siteName: pack.name,
                            text: json(pack),
                            where: options.where(pack.id),
                        });

                        if (!answer.allow) {
                            return declined(answer.by, "nothing was removed.");
                        }

                        await sites.close(pack.id);
                        sites.store.removePack(pack.id);

                        return reply(`Removed ${pack.name} and its tools.`);
                    }

                    if (args.versions !== undefined) {
                        const kept = sites.store.packVersions(args.versions);

                        return reply(`${args.versions}'s pack: version ${kept.current} is current.\n${kept.versions.map((each) => `v${each.n} ${new Date(each.at).toISOString()}${each.note === "" ? "" : `: ${each.note}`}`).join("\n")}`);
                    }

                    if (args.undo !== undefined || args.restore !== undefined) {
                        const id = (args.undo ?? args.restore)!;
                        const pack = sites.store.need(id);
                        const kept = sites.store.packVersions(id);
                        const to = args.undo !== undefined ? sites.store.packBefore(id) : args.version;

                        if (to === undefined) {
                            throw new SiteError("setup", args.undo !== undefined ? `${pack.name}'s pack has no version before ${kept.current}.` : "restore needs version.");
                        }

                        const target = sites.store.packVersion(id, to);
                        const answer = await ask(api, context, "pack-undo", `${pack.name}'s pack: version ${kept.current} → ${to}`, "Only which version is current changes; every version stays.", {
                            type: "site",
                            action: "pack-undo",
                            site: pack.id,
                            siteName: pack.name,
                            from: kept.current,
                            to,
                            diff: generateUnifiedPatch(`${pack.id}.pack`, packText(pack), packText(target), 3),
                            where: options.where(pack.id),
                        });

                        if (!answer.allow) {
                            return declined(answer.by, "nothing changed.");
                        }

                        sites.store.restorePack(id, to);
                        sites.packChanged(id);

                        const unread = sites.store.problems().filter((each) => each.startsWith(`sites/tools/${id}/`));

                        return reply(`${pack.name}'s pack is at version ${to}.${unread.length === 0 ? "" : ` Tools it no longer fits are not read: ${unread.join("; ")}`}`);
                    }

                    if (args.pack === undefined) {
                        throw new SiteError("setup", "Give a pack (with tools, to bring them too), or remove, undo, restore or versions.");
                    }

                    const pack = parsePack(args.pack);

                    if (args.tools !== undefined && !Array.isArray(args.tools)) {
                        throw new SiteError("setup", "tools is a list of the pack's tools, each whole.");
                    }

                    const tools = ((args.tools ?? []) as unknown[]).map((each) => parseTool(typeof each === "object" && each !== null && !Array.isArray(each) ? { site: pack.id, ...each } : each, pack));
                    const before = sites.store.pack(pack.id);
                    const same = before !== undefined && packText(before) === packText(pack);
                    const diff = before === undefined || same ? undefined : generateUnifiedPatch(`${pack.id}.pack`, packText(before), packText(pack), 3);

                    if (same && tools.length === 0) {
                        throw new SiteError("setup", `${pack.name}'s pack is already like this.`);
                    }

                    const signers = (pack.signers ?? []).map((each) => `${each.id}: writes ${each.adds.join(", ")} at each call, in ${pack.name}'s page, ${each.ms ?? SIGNER_MS} ms at most`);
                    const answer = await ask(
                        api,
                        context,
                        "pack",
                        before === undefined ? `Add the site ${pack.name}` : `Change the site ${pack.name}`,
                        `Site tools for ${pack.origins.join(", ")}, in a Chrome and profile of its own: ${options.where(pack.id)}. ${tools.length === 0 ? "Nothing is learnt or called until you do." : `Its ${tools.length} tool${tools.length === 1 ? "" : "s"} come with it, a new one off.`}`,
                        {
                            type: "site",
                            action: "pack",
                            site: pack.id,
                            siteName: pack.name,
                            text: tools.length === 0 ? packText(pack) : `${packText(pack)}\n\n// tools (a new one installed off)\n${json(tools)}`,
                            ...(diff === undefined ? {} : { diff }),
                            ...(signers.length === 0 ? {} : { signers }),
                            ...(tools.length === 0 ? {} : { requests: tools.flatMap((each) => toolRequests(each).map((line) => `${toolName(pack.id, each.name)} (${each.effect}): ${line}`)) }),
                            ...(pack.terms === undefined ? {} : { terms: pack.terms }),
                            where: options.where(pack.id),
                            ...(args.note === undefined ? {} : { note: args.note }),
                        },
                    );

                    if (!answer.allow) {
                        return declined(answer.by, "nothing was saved.");
                    }

                    const saved = same ? undefined : sites.store.savePack(pack, args.note ?? "");

                    sites.packChanged(pack.id);

                    const brought = tools.map((each) => {
                        const stored = sites.store.tool(pack.id, each.name);

                        if (stored !== undefined && json(stored.tool) === json(each)) {
                            return `${toolName(pack.id, each.name)} as it was`;
                        }

                        const kept = sites.store.saveTool(each, args.note ?? "with its pack");

                        return `${toolName(pack.id, each.name)} v${kept.current} (${kept.enabled ? "on" : "off"})`;
                    });

                    return reply(
                        `Saved ${pack.name} (${pack.id})${saved === undefined ? "" : `, pack version ${saved.current}`}. ${options.where(pack.id)}.${brought.length === 0 ? "" : ` Tools: ${brought.join(", ")}; turn one on with site_tool_set action=on.`} ${brought.length === 0 ? `Next: sign in if its tools need it (site_sign_in), then learn a tool: site_learn site=${pack.id} op=open url=<a page that does it> inputs={<name>: <the example on that page>}.` : ""}`.trim(),
                    );
                }),
        }),
        defineTool({
            name: "site_learn",
            description:
                "Learn a site tool once: a run in the site's own browser with the network recorder on. op open: load url (an example of what the tool does, e.g. a search page for a word) with inputs naming the example values in it; here: start where the tab is (a repair goes on from the step that broke); act: click or type into a control by role and name, press a key, or wait; view: the page and requests again; body: request seq's answer; code: where the page's own scripts hold text (a signature's name), to write the pack a signer as the page computes it; stop. Each answer lists the site's JSON requests with their numbers, for site_tool_save, and says when one looks signed and the pack has no signer for it.",
            parameters: obj({
                site: str({ description: "The site's id" }),
                op: union([literal("open"), literal("here"), literal("act"), literal("view"), literal("body"), literal("code"), literal("stop")], { description: "open, here, act, view, body, code, or stop" }),
                url: opt(str({ description: "open: a page of the site" })),
                inputs: opt(anyObject({ description: "open, here: the example values the run uses, by the tool parameter's name: {\"keyword\": \"原神\"}" })),
                do: opt(union([literal("click"), literal("type"), literal("press"), literal("wait")], { description: "act: what to do" })),
                role: opt(str({ description: "act: the control's role (button, link, textbox, searchbox, …)" })),
                name: opt(str({ description: "act: the control's name as the page shows it" })),
                text: opt(str({ description: "act type: what to type; act wait: a text to wait for; code: what to find in the page's scripts" })),
                key: opt(union([literal("Enter"), literal("Escape"), literal("Tab")], { description: "act press: the key" })),
                selector: opt(str({ description: "act wait: a CSS selector to wait for" })),
                ms: opt(int({ description: "act wait: how long at most" })),
                seq: opt(int({ description: "body: the request's number" })),
            }),
            prepareArguments: jsonText("site_learn", { inputs: "object" }),
            execute: (args, api, context) =>
                guard(async () => {
                    const sites = ready(api);
                    const inputs = (): Record<string, string> => {
                        if (args.inputs === undefined) {
                            return {};
                        }

                        if (typeof args.inputs !== "object" || args.inputs === null || Array.isArray(args.inputs) || !Object.values(args.inputs).every((each) => ["string", "number", "boolean"].includes(typeof each))) {
                            throw new SiteError("setup", 'inputs maps parameter names to the example values: {"keyword": "原神"}.');
                        }

                        return Object.fromEntries(Object.entries(args.inputs as Record<string, unknown>).map(([key, value]) => [key, String(value)]));
                    };

                    switch (args.op) {
                        case "open":
                            if (args.url === undefined) {
                                throw new SiteError("setup", "open needs url: a page of the site.");
                            }

                            return reply(await sites.learnStart(args.site, { url: args.url }, inputs(), context.abortSignal));
                        case "here":
                            return reply(await sites.learnStart(args.site, { here: true }, inputs(), context.abortSignal));
                        case "view":
                            return reply(await sites.learnView(args.site));
                        case "body":
                            if (args.seq === undefined) {
                                throw new SiteError("setup", "body needs seq: a request's number.");
                            }

                            return reply(await sites.learnBody(args.site, args.seq, BODY_MAX));
                        case "code":
                            return reply(await sites.learnCode(args.site, args.text ?? "", context.abortSignal));
                        case "stop":
                            return reply(sites.learnStop(args.site));
                        default: {
                            let step: UiStep;

                            if (args.do === "click" || args.do === "type") {
                                if (args.name === undefined || (args.do === "type" && args.text === undefined)) {
                                    throw new SiteError("setup", `act ${args.do} needs name${args.do === "type" ? " and text" : ""}.`);
                                }

                                step = args.do === "click" ? { do: "click", ...(args.role === undefined ? {} : { role: args.role }), name: args.name } : { do: "type", ...(args.role === undefined ? {} : { role: args.role }), name: args.name, text: args.text! };

                                // A click that may pay, send, book or delete asks the owner first, as in Pi's browser.
                                const word = args.do === "click" ? riskyWord(args.name) : undefined;

                                if (word !== undefined) {
                                    const allowed = await ownerCard(
                                        host,
                                        api,
                                        context,
                                        {
                                            id: `site-risky-${String(api.taskId)}-${String(api.callId)}`,
                                            tool: "site_learn",
                                            subject: args.name,
                                            reason: `It may pay, send, book or delete (${word}). Approve once lets this one click go ahead; Deny stops it.`,
                                            form: { type: "risky", control: args.name, word, found: "name", where: `${sites.store.need(args.site).name}'s learning run`, place: "browser" },
                                        },
                                        "Only the owner approves a step that may pay, send, book or delete.",
                                        CARD_WAIT,
                                    );

                                    if (allowed !== true) {
                                        return reply(`${allowed} nothing was clicked.`, true);
                                    }
                                }
                            } else if (args.do === "press") {
                                if (args.key === undefined) {
                                    throw new SiteError("setup", "act press needs key.");
                                }

                                step = { do: "press", key: args.key };
                            } else if (args.do === "wait") {
                                step = { do: "wait", ...(args.text === undefined ? {} : { text: args.text }), ...(args.selector === undefined ? {} : { selector: args.selector }), ...(args.ms === undefined ? {} : { ms: args.ms }) };
                            } else {
                                throw new SiteError("setup", "act needs do: click, type, press or wait.");
                            }

                            return reply(await sites.learnAct(args.site, step, context.abortSignal));
                        }
                    }
                }),
        }),
        defineTool({
            name: "site_tool_save",
            description:
                "Write a site tool from the site's learning run, after the owner approves a card with the whole tool and what it asks the site: mode api (first choice) from one of the run's requests (from: its number; the run's inputs become parameters, a signer's names are written again at each call; drop or set other names), output picking what it gives; mode ui (when there is no API) from the run's steps, read giving how the result is read. try: arguments to run it once first. A new tool is installed off; the same name saves a new version (repair).",
            parameters: obj(
                {
                    site: str({ description: "The site's id" }),
                    name: str({ description: "Lower case and underscores: the tool is site_<site>_<name>" }),
                    description: str({ description: "What it does and gives back, for Pi" }),
                    params: opt(anyObject({ description: "Its parameters by name: {type: string|integer|number|boolean, description, enum?, default?}; the run's inputs must be among them" })),
                    required: opt(arr(str(), { description: "The parameters it needs" })),
                    effect: union([literal("read"), literal("send"), literal("pay"), literal("book"), literal("delete")], { description: "read runs by itself; send, pay, book, delete ask the owner at each call" }),
                    mode: union([literal("api"), literal("ui")], { description: "api or ui" }),
                    from: opt(int({ description: "api: the run's request number" })),
                    url: opt(str({ description: "api: an address template ({param}), instead of from" })),
                    method: opt(str({ description: "api: GET (the default from the run), POST, …" })),
                    body: opt(str({ description: "api: a body template, for a request that sent one" })),
                    content_type: opt(str({ description: "api: the body's content type" })),
                    signer: opt(str({ description: "api: the id of a signer of the pack's, when the run did not show it" })),
                    set: opt(anyObject({ description: "api: query names given a value or {param}: {\"page\": \"{page}\"}" })),
                    drop: opt(arr(str(), { description: "api: query names left out" })),
                    output: opt(anyObject({ description: "api: {path?, fields?: {name: path}, limit?, text?: \"plain\"}; paths like data.result, a[].b for a list" })),
                    steps: opt(arr(anyObject(), { description: "ui: the steps, else the run's own: [{do: open|click|type|press|wait, …}]" })),
                    read: opt(anyObject({ description: "ui: {list: css, fields: {name: \"css\" | \"css@attr\" | \"@attr\" | \"\"}, limit?, allowEmpty?}" })),
                    try: opt(anyObject({ description: "Arguments to run it once before the card, to show what it gives" })),
                    note: opt(str({ description: "What changed, for its version" })),
                },
                { open: true },
            ),
            prepareArguments: jsonText("site_tool_save", { params: "object", required: "array", set: "object", drop: "array", output: "object", steps: "objects", read: "object", try: "object" }),
            execute: (args, api, context) =>
                guard(async () => {
                    const sites = ready(api);
                    const pack = sites.store.need(args.site);
                    const draft: ToolDraft = {
                        name: args.name,
                        description: args.description,
                        effect: args.effect,
                        mode: args.mode,
                        ...(args.params === undefined ? {} : { params: args.params as ToolDraft["params"] & object }),
                        ...(args.required === undefined ? {} : { required: args.required as string[] }),
                        ...(args.from === undefined ? {} : { from: args.from }),
                        ...(args.url === undefined ? {} : { url: args.url }),
                        ...(args.method === undefined ? {} : { method: args.method.toUpperCase() as ToolDraft["method"] & string }),
                        ...(args.body === undefined ? {} : { body: args.body }),
                        ...(args.content_type === undefined ? {} : { contentType: args.content_type }),
                        ...(args.signer === undefined ? {} : { signer: args.signer }),
                        ...(args.set === undefined ? {} : { set: args.set as Record<string, string> }),
                        ...(args.drop === undefined ? {} : { drop: args.drop as string[] }),
                        ...(args.output === undefined ? {} : { output: args.output as ToolDraft["output"] & object }),
                        ...(args.steps === undefined ? {} : { steps: args.steps as UiStep[] }),
                        ...(args.read === undefined ? {} : { read: args.read as ToolDraft["read"] & object }),
                    };
                    const tool = sites.draft(pack.id, draft);
                    const stored = sites.store.tool(pack.id, tool.name);
                    const diff = stored === undefined ? undefined : generateUnifiedPatch(`${toolName(pack.id, tool.name)}.json`, json(stored.tool), json(tool), 3);

                    if (stored !== undefined && json(stored.tool) === json(tool)) {
                        throw new SiteError("setup", `${toolName(pack.id, tool.name)} is already like this.`);
                    }

                    let sample: string | undefined;
                    let tried = "";

                    if (args.try !== undefined) {
                        try {
                            const made = await sites.tryTool(tool, args.try as Record<string, unknown>, context.abortSignal);

                            sample = made.text.slice(0, 1500);
                            tried = ` Tried with ${JSON.stringify(args.try)} in ${made.ms} ms.`;
                        } catch (error) {
                            return reply(`The draft did not work when tried, so no card was shown: ${message(error)}`, true);
                        }
                    }

                    const answer = await ask(
                        api,
                        context,
                        "tool",
                        stored === undefined ? `Add the site tool ${toolName(pack.id, tool.name)}` : `Save ${toolName(pack.id, tool.name)}: version ${stored.current} → a new version`,
                        stored === undefined
                            ? `A ${tool.mode === "api" ? "replay of the site's own request" : "replay of steps on its page"}, ${tool.effect === "read" ? "read only" : `which ${tool.effect}s: it asks you at each call`}. It is installed off: turn it on after.`
                            : `A new version, ${stored.enabled ? "on" : "off"} as it is now; the old one is kept (undo).`,
                        {
                            type: "site",
                            action: "tool",
                            site: pack.id,
                            siteName: pack.name,
                            tool: toolName(pack.id, tool.name),
                            text: json(tool),
                            requests: toolRequests(tool),
                            effect: tool.effect,
                            ...(diff === undefined ? {} : { diff }),
                            ...(stored === undefined ? {} : { from: stored.current }),
                            ...(sample === undefined ? {} : { sample }),
                            where: options.where(pack.id),
                            ...(args.note === undefined ? {} : { note: args.note }),
                        },
                    );

                    if (!answer.allow) {
                        return declined(answer.by, "nothing was saved. The draft is only in this call: change it as they say and save again.");
                    }

                    const saved = sites.store.saveTool(tool, args.note ?? "");

                    sites.saved(pack.id);

                    return reply(
                        `Saved ${toolName(pack.id, tool.name)} as version ${saved.current}, ${saved.enabled ? "on" : "off (turn it on: site_tool_set action=on)"}.${tried}${sample === undefined ? "" : ` It gave: ${sample.slice(0, 400)}`}`,
                    );
                }),
        }),
        defineTool({
            name: "site_tool_set",
            description: "Change a site tool: on (a card first), off, undo (the version before, a card), restore a version (a card), remove (a card), or versions (its list).",
            parameters: obj({
                site: str({ description: "The site's id" }),
                name: str({ description: "The tool's name (without site_<site>_)" }),
                action: union([literal("on"), literal("off"), literal("undo"), literal("restore"), literal("remove"), literal("versions")], { description: "on, off, undo, restore, remove, versions" }),
                version: opt(int({ description: "restore: the version" })),
            }),
            execute: (args, api, context) =>
                guard(async () => {
                    const sites = ready(api);
                    const pack = sites.store.need(args.site);
                    const stored = sites.store.needTool(pack.id, args.name);
                    const full = toolName(pack.id, stored.name);

                    if (args.action === "versions") {
                        const kept = sites.store.versions(pack.id, stored.name);

                        return reply(`${full}: version ${kept.current} is current.\n${kept.versions.map((each) => `v${each.n} ${new Date(each.at).toISOString()}${each.note === "" ? "" : `: ${each.note}`}`).join("\n")}`);
                    }

                    if (args.action === "off") {
                        sites.store.setEnabled(pack.id, stored.name, false);

                        return reply(`${full} is off.`);
                    }

                    const base = { type: "site" as const, site: pack.id, siteName: pack.name, tool: full, where: options.where(pack.id) };

                    if (args.action === "on") {
                        if (stored.enabled) {
                            return reply(`${full} is on already.`);
                        }

                        const answer = await ask(api, context, "on", `Turn on ${full}`, `Pi may call it in your sessions; ${stored.tool.effect === "read" ? "it only reads" : `it ${stored.tool.effect}s, so it asks you at each call`}.`, {
                            ...base,
                            action: "on",
                            text: json(stored.tool),
                            requests: toolRequests(stored.tool),
                            effect: stored.tool.effect,
                        });

                        if (!answer.allow) {
                            return declined(answer.by, `${full} stays off.`);
                        }

                        sites.store.setEnabled(pack.id, stored.name, true);

                        return reply(`${full} is on: find it with tool_search, or call it by name.`);
                    }

                    if (args.action === "remove") {
                        const answer = await ask(api, context, "remove", `Remove ${full}`, `Its ${stored.versions} version${stored.versions === 1 ? "" : "s"} go.`, { ...base, action: "remove", text: json(stored.tool) });

                        if (!answer.allow) {
                            return declined(answer.by, "nothing was removed.");
                        }

                        sites.store.removeTool(pack.id, stored.name);

                        return reply(`Removed ${full}.`);
                    }

                    const kept = sites.store.versions(pack.id, stored.name);
                    const to = args.action === "undo" ? kept.versions.filter((each) => each.n < kept.current).sort((a, b) => b.n - a.n)[0]?.n : args.version;

                    if (to === undefined) {
                        throw new SiteError("setup", args.action === "undo" ? `${full} has no version before ${kept.current}.` : "restore needs version.");
                    }

                    const target: SiteTool = sites.store.versionTool(pack.id, stored.name, to);
                    const answer = await ask(api, context, "undo", `${full}: version ${kept.current} → ${to}`, "Only which version is current changes; every version stays.", {
                        ...base,
                        action: "undo",
                        from: kept.current,
                        to,
                        diff: generateUnifiedPatch(`${full}.json`, json(stored.tool), json(target), 3),
                    });

                    if (!answer.allow) {
                        return declined(answer.by, "nothing changed.");
                    }

                    const now = args.action === "undo" ? sites.store.undo(pack.id, stored.name) : sites.store.restore(pack.id, stored.name, to);

                    return reply(`${full} is at version ${now.current}, ${now.enabled ? "on" : "off"}.`);
                }),
        }),
        defineTool({
            name: "site_sign_in",
            description:
                "Sign a site's own profile in: way qr shows the site's QR code on a card for the owner to scan with its app (the card closes by itself once the site says signed in); page opens its sign-in page in this session's Browser panel for the owner to sign in there, then done checks it; check asks whether it is signed in.",
            parameters: obj({
                site: str({ description: "The site's id" }),
                way: union([literal("qr"), literal("page"), literal("done"), literal("check")], { description: "qr, page, done, or check" }),
            }),
            execute: (args, api, context) =>
                guard(async () => {
                    const sites = ready(api);
                    const pack = sites.store.need(args.site);

                    if (args.way === "check") {
                        const state = await sites.check(pack.id, context.abortSignal);

                        return reply(state.signedIn ? `${pack.name} is signed in in its profile.` : `${pack.name} is not signed in: ${state.why}`);
                    }

                    if (args.way === "page") {
                        return reply(await sites.signInPage(pack.id, Number(api.conversationId)));
                    }

                    if (args.way === "done") {
                        const state = await sites.signInDone(pack.id);

                        return reply(state.signedIn ? `${pack.name} is signed in: its sign-in tab closed, and the profile keeps it.` : `${pack.name} is not signed in yet: ${state.why} Its sign-in tab stays open.`);
                    }

                    return qrSignIn(sites, pack, api, context);
                }),
        }),
    ];

    /** The QR card: the site's code as a picture; polled until the site says signed in (the card closes), or it ends. */
    const qrSignIn = async (sites: Sites, pack: SitePack, api: Caller, context: { abortSignal?: AbortSignal }) => {
        const owner = host.people().find((each) => each.id === host.requesterOf(Number(api.conversationId) as never))?.role === "owner";

        if (!owner) {
            throw new SiteError("refused", "Only the owner signs a site in.");
        }

        const code = await sites.qrStart(pack.id, context.abortSignal);
        const image = await QRCode.toDataURL(code.link, { margin: 1, width: 320 });
        const id = `site-qr-${String(api.taskId)}-${String(api.callId)}`;
        let outcome: { state: "done" } | { state: "ended"; words: string } | undefined;
        let polling = true;
        const poll = (async () => {
            const end = now() + code.seconds * 1000;

            while (polling && now() < end) {
                await sleep(2000);

                if (!polling) {
                    return;
                }

                const state = await sites.qrPoll(pack.id, code.key, context.abortSignal).catch((error: unknown) => ({ state: "ended" as const, words: message(error) }));

                if (state.state !== "waiting") {
                    outcome = state;
                    host.approvals.answer(id, { allow: state.state === "done", by: pack.name });

                    return;
                }
            }

            if (polling && outcome === undefined) {
                outcome = { state: "ended", words: `the code was not scanned within ${code.seconds} s` };
                host.approvals.answer(id, { allow: false, by: pack.name });
            }
        })();
        let answer;

        try {
            answer = await host.approvals.request(
                {
                    id,
                    conversationId: Number(api.conversationId) as never,
                    taskId: api.taskId as never,
                    ...(api.callId === undefined ? {} : { callId: api.callId }),
                    tool: "site_sign_in",
                    subject: `Sign ${pack.name} in: scan the code with its app`,
                    reason: `Open the ${pack.name} app, scan this code and confirm there. This card closes by itself once ${pack.name} says you are signed in.`,
                    form: { type: "site", action: "qr", site: pack.id, siteName: pack.name, image, seconds: code.seconds, where: options.where(pack.id) },
                    createdAt: now(),
                },
                context as never,
            );
        } finally {
            polling = false;
        }

        await poll.catch(() => undefined);

        if (outcome?.state === "done") {
            const state = await sites.check(pack.id, context.abortSignal).catch((error: unknown) => ({ signedIn: false as const, why: message(error) }));

            return reply(state.signedIn ? `${pack.name} is signed in in its profile (by its QR code); the profile keeps it.` : `${pack.name} said the code was confirmed, but its check says not signed in: ${state.why}`, !state.signedIn);
        }

        if (outcome?.state === "ended") {
            return reply(`${pack.name} did not sign in: ${outcome.words}. Ask again with site_sign_in way=qr for a new code.`, true);
        }

        return reply(`${answer.by} closed the QR card: ${pack.name} is not signed in.`, true);
    };

    const generated: ToolRegistration[] = !options.on()
        ? []
        : options
              .sites()
              .store.packs()
              .flatMap((pack) =>
                  options
                      .sites()
                      .store.tools(pack.id)
                      .filter((each) => each.enabled)
                      .map((each): ToolRegistration => {
                          const name = toolName(pack.id, each.name);
                          const asks = each.tool.effect !== "read";

                          return {
                              name,
                              description: `${pack.name} site tool (replays the site's ${each.tool.mode === "api" ? "own request" : "page steps"} without a model, in its own signed-in profile): ${each.tool.description}${asks ? ` It ${each.tool.effect}s: the owner approves each call on a card.` : ""}`,
                              parameters: toolSchema(each.tool),
                              deferred: true as const,
                              replay: "unsafe" as const,
                              ...(asks ? {} : { annotations: { readOnlyHint: true } }),
                              async execute(args: Record<string, unknown>, api, context) {
                                  try {
                                      const sites = ready(api);

                                      if (asks) {
                                          const allowed = await ownerCard(
                                              host,
                                              api,
                                              context,
                                              {
                                                  id: `site-call-${String(api.taskId)}-${String(api.callId)}`,
                                                  tool: name,
                                                  subject: `${name} ${JSON.stringify(args)}`,
                                                  reason: `It ${each.tool.effect}s on ${pack.name}. Approve once lets this one call go ahead; Deny stops it.`,
                                                  form: { type: "risky", control: `${name} ${JSON.stringify(args)}`, word: each.tool.effect, found: "name", where: pack.name, place: "browser" },
                                              },
                                              "Only the owner approves a site tool that may pay, send, book or delete.",
                                              CARD_WAIT,
                                          );

                                          if (allowed !== true) {
                                              return reply(`${allowed} nothing was sent to ${pack.name}.`, true);
                                          }
                                      }

                                      const called = await sites.call(pack.id, each.name, args, context.abortSignal);

                                      return { ...reply(`${called.text}\n(${name} v${each.current}: replayed in ${called.ms} ms, no model, no page read.)`), details: { site: pack.id, tool: each.name, version: each.current, ms: called.ms } };
                                  } catch (error) {
                                      return reply(message(error), true);
                                  }
                              },
                          } as ToolRegistration;
                      }),
              );

    return defineExtension({
        name: SITES_EXTENSION,
        tools: [...fixed, ...generated],
        sections: [
            {
                key: SITES_SECTION,
                render: () => {
                    if (generated.length === 0) {
                        return undefined;
                    }

                    return `Site tools are on (sites the owner uses often, each replayed without a model or a page read; find them with tool_search): ${generated.map((each) => each.name).join(", ")}. Use them before browsing those sites.`;
                },
            },
        ],
    });
}
