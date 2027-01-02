/**
 * Every app setting Pi may change, and the one-off actions it may take, in one place (PP-7; the owner's request of
 * 2026-10-20: "every setting on our app, but with approval from a human", "a tool, rather than code"). Each setting
 * reads its value as text and applies a new one through the same app method its screen calls, with the same checks and
 * the same events, so every open tab updates. The `settings`, `setting_change`, and `app_action` tools
 * (`extensions/settings.ts`) list them and change one after the person approves a card.
 *
 * Values are text, as Pi writes them: "none" clears a setting that may be empty; numbers are digits. A setting with a
 * target applies to one session (its id) or one person (their name).
 */
import type { ConversationId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { generateUnifiedPatch } from "@earendil-works/pi-coding-agent";
import { activeOverride, overrideSummary, parseOverride, savedName, SystemPromptDoc, type SystemPromptForm, type SystemPromptOverride } from "./system-prompt.ts";
import type { PocketApp } from "./app.ts";
import type { MuseSettings, User } from "./config.ts";
import { HttpError } from "./errors.ts";
import { isBelowClaudeCodeVersion } from "./phone-settings.ts";
import { MAX_COMPACT_AT, MIN_COMPACT_AT } from "./auto-compact.ts";
import { CACHE_RETENTIONS } from "./cache-retention.ts";
import { makeBackup } from "./backup.ts";
import { copyBytes, REMOVABLE_COPIES, sizeWords } from "./storage-cleanup.ts";
import { DESIGN_MODULE } from "./design-systems.ts";
import type { KeptPagesView } from "./kept-pages.ts";
import { CLASSIFIER_APIS, type CustomProviderView, IMAGE_APIS, idFromName, type KeyChoice } from "./custom-providers.ts";
import { type VoiceCheck, VOICES } from "./voice.ts";
import { CODEX_PROVIDER, ImageGen } from "./image-gen.ts";
import { DEFAULT_ASK_MODEL, DEFAULT_MAKE_MODEL } from "./video-gen.ts";
import { ALL_VOICES, DEFAULT_SPEAK_MODEL, DEFAULT_TRANSCRIBE_MODEL, DEFAULT_VOICE, SPEAK_MODELS, TRANSCRIBE_MODELS } from "./audio.ts";
import { AGY_TRANSCRIBE } from "./antigravity-media.ts";
import { baseProvider } from "./accounts.ts";
import { AGY_PROVIDER } from "./antigravity.ts";
import { PERMISSION_MODES, POPUP_MODES } from "./browser/pi-browser.ts";
import { CHROME_FEATURES_MAX, MACHINE_BROWSER_MODES } from "./browser/machine-engine.ts";
import { TEST_SITES_MAX } from "./test-sites.ts";
import { CODEMODE_MODES, CONTEXT_PARTS, type ContextPart, contextModes, resolveContextPolicy } from "./context-policy.ts";
import { THINKING_LEVELS } from "./models.ts";
import { DEFAULT_RETIRE_DAYS, RETIRE_DAYS } from "./subagent-retire.ts";
import { DEFAULT_STALL, stallChoices } from "./stall-facts.ts";
import { copyFileSync, existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { MAX_AVATAR } from "./avatars.ts";
import { HOOKS } from "./hooks.ts";
import { DEFAULT_QUIET_MINUTES, QUIET_CHOICES } from "./deadline.ts";
import { DELIVERY_MODES } from "./deliver.ts";
import { expandHome } from "./paths.ts";

const CONTEXT_TITLES: Record<ContextPart, string> = {
    wiki: "What of the wiki goes into the prompt",
    secrets: "How the prompt names the secrets",
    skills: "When the prompt's list of skills is sent again",
    tools: "Which tools every request offers",
};

const CONTEXT_HELP: Record<ContextPart, string> = {
    wiki: "tool (a short, fixed section: the rules and the scope; Pi searches the wiki with wiki_query when it needs to), relevant (that, and the pages that match each of your messages come with it), frozen (the wiki's index as the session first had it), live (the index, sent again whenever any session writes to the wiki), or off (the rules only: Pi searches with wiki_query).",
    secrets: "tool (the rules, and Pi finds the secrets it may use with secrets_list) or list (every secret named in the prompt, sent again when one is added).",
    skills: "frozen (the list the session first had, sent again only when skills are added or taken away) or live (sent again on any change).",
    tools: "load (the rarer tools, such as documents, session groups, devices and the screen tools of phone and computer control, are offered once Pi loads them with tool_search; the screen tools come when a control session starts) or all (every tool in every request, as before).",
};

const capital = (word: string) => `${word[0]!.toUpperCase()}${word.slice(1)}`;

/** What a setting applies to, when it is not the app as a whole. */
export type TargetKind = "session" | "person" | "secret" | "machine" | "ssh-key" | "device" | "mcp-server";

export type Setting = {
    /** As Pi names it: `area.name` (`models.default`). */
    id: string;
    area: string;
    title: string;
    /** What it does, and the values it takes. */
    help: string;
    /** Only the owner may change it (every setting so far). */
    owner: boolean;
    /** A setting of one session or one person: the target names which. */
    target?: TargetKind;
    /** Its value now, in words. */
    read(target: string | undefined): Promise<string> | string;
    /** Values it may take, when they are a short list. */
    choices?(): Promise<string[]> | string[];
    /** Change it: `value` as Pi wrote it. A note it answers (what else changed) goes into the setting's answer. */
    apply(user: User, value: string, target: string | undefined): Promise<string | void> | string | void;
    /**
     * The approval card for a change, when a line of "before → after" cannot show it (a long text): its subject and
     * form. It throws for a value `apply` would refuse, before any card.
     */
    card?(value: string, target: string | undefined): Promise<{ subject: string; form: SettingForm }>;
};

/** What a setting's own card shows (`Setting.card`). */
export type SettingForm = SystemPromptForm;

/** A one-off action, not a value: what it does, and the arguments it takes (by name). */
export type AppAction = {
    id: string;
    area: string;
    title: string;
    help: string;
    owner: boolean;
    args: Record<string, string>;
    /** The args it can do without (each says its default); the rest must be given. */
    optional?: readonly string[];
    /** In words, for the card: what this run of it will do. */
    describe(args: Record<string, string>): string;
    run(user: User, args: Record<string, string>): Promise<string>;
};

const NONE = /^(none|null|off|-|)$/i;

/** A whole number, or null for "none". */
function count(value: string, what: string): number | null {
    if (NONE.test(value.trim())) {
        return null;
    }

    const number = Number(value.trim());

    if (!Number.isInteger(number)) {
        throw new HttpError(400, `${what} is a whole number, or none.`);
    }

    return number;
}

/** Dollars, or null for none. */
function dollars(value: string): number | null {
    if (NONE.test(value.trim())) {
        return null;
    }

    const number = Number(value.trim().replace(/^\$/, ""));

    if (!Number.isFinite(number)) {
        throw new HttpError(400, "A limit is an amount in dollars (12.50), or none.");
    }

    return number;
}

const onOff = (value: string): boolean => {
    if (/^(on|true|yes|1)$/i.test(value.trim())) {
        return true;
    }

    if (/^(off|false|no|0)$/i.test(value.trim())) {
        return false;
    }

    throw new HttpError(400, "Say on or off.");
};

/** A person's kept pages, in words, for Pi (PP-370). */
const keptLine = (view: KeptPagesView) =>
    !view.on
        ? "Pages are off (artifacts.pages)."
        : view.pages.length === 0
          ? "Their rail has no pages now."
          : `Their pages, in order: ${view.pages.map((page) => `${page.conversation}/${page.artifact} ("${page.title}", v${page.version})`).join(", ")}.`;

const money = (amount: number | undefined) => (amount === undefined ? "none" : `$${amount.toFixed(2)}`);

/** What a voice model check found, in words. */
function voiceModels(check: VoiceCheck | undefined): string {
    if (check === undefined) {
        return "No check yet.";
    }

    const live = check.live.map((each) => `${each.id} (${each.path === "key" ? "short-lived key" : each.path === "server" ? "through pi-phone" : "Codex's endpoint"})`).join(", ");

    return `Live: ${live || "none"}. Dictation: ${check.dictation.join(", ") || "none"}. Not for this sign-in: ${check.hidden.join(", ") || "none"}.`;
}

/** Muse's settings (PP-667, `muse/`): off by default; each `none` for its default. */
function museSettings(app: PocketApp): Setting[] {
    const machineName = (id: string | undefined) => (id === undefined ? "none" : (app.browserMachines().find((each) => each.id === id)?.name ?? id));
    const one = (key: keyof MuseSettings, title: string, help: string, read: () => string, choices?: () => string[]): Setting => ({
        id: `muse.${key}`,
        area: "muse",
        title,
        help,
        owner: true,
        read,
        ...(choices === undefined ? {} : { choices }),
        apply: (user, value) => app.setMuse(user, key, value),
    });
    const muse = () => app.config.muse;

    return [
        one(
            "enabled",
            "Muse (Meta) for images, videos and speech",
            "off (the default: none of it runs) or on: image_generate gets muse/muse-image, video_generate muse/muse-video (4 to 30 s, a first frame) and audio_speak the model muse, never picked by auto. Each asks your own Muse account (muse.ai) in a new chat, in a headless Chrome of its own on muse.machine (its profile in ~/.pi/mobile/webauth/muse), one request at a time, and saves the file Muse makes. Muse's terms do not allow automated use and Meta may lock the account: on is your choice. Media only: Muse is no chat model here.",
            () => (muse().enabled === true ? "on" : "off"),
            () => ["on", "off"],
        ),
        one(
            "machine",
            "The machine whose Chrome holds the Muse account",
            "A machine's name, or none (the default). Muse's Chrome runs there headless. A change stops it on the old machine; its profile stays there.",
            () => machineName(muse().machine),
            () => app.browserMachines().map((each) => each.name),
        ),
        one("proxy", "Proxy Muse's Chrome goes through", "socks5://host:port (or socks4://, http://, https://), or none (the default: straight out). Muse refuses video from some countries: a relay's proxy elsewhere (muse.relay) makes it. A change starts its Chrome again.", () => muse().proxy ?? "none"),
        one("email", "Muse account's email", "The email Muse's sign-in sends its code to, or none. With muse.otpSecret, app_action muse.signIn signs in by itself.", () => muse().email ?? "none"),
        one(
            "otpSecret",
            "Secret holding the Muse account's OTP inbox",
            "The name of one of your secrets whose value is an https address that answers JSON {otp, receivedAt} with the newest code mailed to muse.email, or none: then the sign-in opens in a Browser panel for you. The code goes from the inbox to the page only.",
            () => muse().otpSecret ?? "none",
        ),
        one("relay", "Muse's relay VM", "project/zone/instance of a Google Cloud VM whose proxy muse.proxy is, or none: started by gcloud on muse.relayMachine before a Muse request when its proxy does not answer, stopped after muse.relayIdleMinutes unused.", () => muse().relay ?? "none"),
        one("relayMachine", "The machine that runs gcloud for the relay", "A machine's name where gcloud is signed in for the relay's project, or none.", () => machineName(muse().relayMachine), () => app.browserMachines().map((each) => each.name)),
        one("relayGcloud", "gcloud's command on that machine", "Its path and flags, such as ~/google-cloud-sdk/bin/gcloud --configuration=work, or none for gcloud.", () => muse().relayGcloud ?? "gcloud"),
        one("relayIdleMinutes", "Minutes before an unused relay stops", "1 to 240, or none for the default (15).", () => String(muse().relayIdleMinutes ?? 15)),
    ];
}

/**
 * Site tools' settings (PP-670, `sites/`): on or off for all, and for each site added (a pack) where its Chrome runs and
 * how often it may be asked. Nothing is set for a site until the owner sets it: no machine is chosen for one.
 */
function sitesSettings(app: PocketApp): Setting[] {
    const machineName = (id: string | undefined) => (id === undefined ? "none" : (app.browserMachines().find((each) => each.id === id)?.name ?? id));
    const perSite = app.siteStore.packs().flatMap((pack): Setting[] => {
        const one = (key: "machine" | "proxy" | "mode" | "stealth" | "minSeconds" | "perHour", title: string, help: string, read: () => string, choices?: () => string[]): Setting => ({
            id: `sites.${pack.id}.${key}`,
            area: "sites",
            title: `${pack.name}: ${title}`,
            help,
            owner: true,
            read,
            ...(choices === undefined ? {} : { choices }),
            apply: (user, value) => app.setSiteSetting(user, pack.id, key, value),
        });
        const site = () => app.config.site(pack.id);

        return [
            one("machine", "the machine its Chrome runs on", `A machine's name, or none (the default: ${pack.name}'s tools cannot run). Its Chrome and profile (~/.pi/mobile/sites/${pack.id}/profile) are there, apart from Pi's browser. A change stops it on the old machine; its profile stays there.`, () => machineName(site().machine), () => app.browserMachines().map((each) => each.name)),
            one("proxy", "the proxy its Chrome goes through", "socks5://host:port (or socks4://, http://, https://), or none (the default: straight out). A change starts its Chrome again.", () => site().proxy ?? "none"),
            one("mode", "headless or a window", "headless (the default) or window: a window on the machine's desktop (computer control's desktop setup line), for a sign-in or a site that refuses headless Chrome. A change starts its Chrome again.", () => site().mode ?? "headless", () => ["headless", "window"]),
            one("stealth", "stealth in its Chrome", "on (the default) or off: stealth as Pi's browser has it (PP-619). A change starts its Chrome again.", () => (site().stealth === false ? "off" : "on"), () => ["on", "off"]),
            one("minSeconds", "seconds between its calls", "0 to 3600, or none for the default (3): a call waits until this long after the one before.", () => String(site().minSeconds ?? 3)),
            one("perHour", "calls an hour at most", "1 to 10000, or none for the default (120): one past it is refused, saying when the next may go.", () => String(site().perHour ?? 120)),
        ];
    });

    return [
        {
            id: "sites.enabled",
            area: "sites",
            title: "Site tools (a site you use often as tools Pi replays)",
            help: "off (the default: none of it runs) or on: Pi learns a site once in a Chrome and profile of its own for that site (site_pack_save adds one, site_learn and site_tool_save write a tool on your card, installed off), then calls it again without a model or a page read (site_<site>_<name>). One request at a time per site, with its rate limit; tools that send, pay, book or delete ask you at each call. A site's terms may forbid automated use: on is your choice. Each site's own settings (sites.<id>.machine and the rest) show once it is added.",
            owner: true,
            read: () => (app.config.sitesEnabled ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => {
                if (!/^(on|off)$/i.test(value.trim())) {
                    throw new HttpError(400, "Site tools are on or off.");
                }

                return app.setSitesEnabled(user, /^on$/i.test(value.trim()));
            },
        },
        ...perSite,
    ];
}

/** Every setting and action as the app is now (the extensions list changes as modules come and go). */
export function appSettings(app: PocketApp): { settings: Setting[]; actions: AppAction[]; targets: Record<TargetKind, () => Promise<string[]> | string[]> } {
    const session = (target: string | undefined) => {
        const id = Number(target);

        if (!Number.isInteger(id) || id <= 0 || app.sessionMeta(id as unknown as ConversationId) === undefined) {
            throw new HttpError(404, `There is no session ${target ?? ""}: give its number as the target.`);
        }

        return id as unknown as ConversationId;
    };
    /** A session's own system prompt as its requests send it (PP-560), or null for Pi's own. */
    const ownSystemPrompt = async (id: ConversationId): Promise<SystemPromptOverride | null> =>
        activeOverride(await app.harness.snapshot(SystemPromptDoc, id, BACKGROUND_CONTEXT));
    const person = (target: string | undefined) => {
        const found = app.config.users.find((user) => user.name.toLowerCase() === (target ?? "").trim().toLowerCase() || user.id === target);

        if (found === undefined) {
            throw new HttpError(404, `Nobody is called ${target ?? ""}. People: ${app.config.users.map((user) => user.name).join(", ")}.`);
        }

        return found;
    };
    const owner = () => {
        const found = app.config.users.find((user) => user.role === "owner");

        if (found === undefined) {
            throw new HttpError(500, "This pi-phone has no owner.");
        }

        return found;
    };
    const machine = (target: string | undefined) => {
        const found = app.machines.list().find((each) => each.id === target || each.name.toLowerCase() === (target ?? "").trim().toLowerCase());

        if (found === undefined) {
            throw new HttpError(404, `There is no machine ${target ?? ""}. Machines: ${app.machines.list().map((each) => each.name).join(", ") || "none"}.`);
        }

        return found;
    };
    const mcpServer = (target: string | undefined) => {
        const found = app.mcpServers.get((target ?? "").trim());

        if (found === undefined) {
            throw new HttpError(404, `There is no MCP server ${target ?? ""}. MCP servers: ${app.mcpServers.list().map((each) => each.name).join(", ") || "none"}.`);
        }

        return found;
    };
    const secret = (target: string | undefined) => {
        const found = app.secrets.list().find((each) => each.name === (target ?? "").trim());

        if (found === undefined) {
            throw new HttpError(404, `There is no secret ${target ?? ""}. Secrets: ${app.secrets.list().map((each) => each.name).join(", ") || "none"}.`);
        }

        return found;
    };
    const wiki = async <K extends keyof Awaited<ReturnType<PocketApp["para"]["settings"]>>>(key: K) => (await app.para.settings())[key];
    // OpenAI-compatible providers (`custom-providers.ts`, PP-248): the owner's, and on the team server only a role with
    // providers.custom (the owner's). Pi gives a key only as a secret's name: the person types the value on a card.
    const mayAddProviders = () => {
        const refusal = app.policy.refusal("providers.custom");

        if (refusal !== undefined) {
            throw new HttpError(403, refusal);
        }
    };
    const customKey = (value: string | undefined): KeyChoice | undefined => {
        if (value === undefined || value.trim() === "") {
            return undefined;
        }

        if (NONE.test(value.trim())) {
            return { kind: "none" };
        }

        const name = value.trim().replace(/^\$\{?|\}$/g, "");

        if (!app.secrets.has(name)) {
            // Said to Pi alone (these actions are its tools), so in English.
            throw new Error(`There is no secret ${name}: ask the person to type the key with secret_request first, then give its name.`);
        }

        return { kind: "secret", name };
    };
    const customHeaders = (value: string | undefined): unknown => {
        if (value === undefined || value.trim() === "") {
            return undefined;
        }

        if (NONE.test(value.trim())) {
            return [];
        }

        try {
            return JSON.parse(value) as unknown;
        } catch {
            throw new Error('Headers are a JSON object: {"X-Title": "pi-phone"}, or none.');
        }
    };
    const customModels = (value: string): unknown => {
        if (value.trim().startsWith("[")) {
            try {
                return JSON.parse(value) as unknown;
            } catch {
                throw new Error('Models are ids, comma-separated, or a JSON list: [{"id": "qwen3", "contextWindow": 32768, "maxTokens": 8192, "images": false, "reasoning": true}].');
            }
        }

        return value.split(",").map((each) => each.trim()).filter(Boolean);
    };
    const customLine = (provider: CustomProviderView) =>
        `${provider.id} (${provider.name}, ${provider.baseUrl}, key: ${provider.key.kind === "secret" ? `secret ${provider.key.name}${provider.key.missing ? " (missing)" : ""}` : provider.key.kind === "none" ? "none" : "set by hand"}, ${provider.configured ? "usable" : "not usable: no key"}, models: ${provider.models.map((model) => (model.type === "chat" ? model.id : `${model.id} (${model.type}, api ${model.api ?? "?"})`)).join(", ")})`;
    const customNow = () => {
        try {
            const list = app.customProviders.list();

            return list.length === 0 ? "none yet" : list.map(customLine).join("; ");
        } catch (error) {
            return `(the model configuration cannot be read: ${error instanceof Error ? error.message : String(error)})`;
        }
    };

    const settings: Setting[] = [
        // ─── Models ───
        {
            id: "models.default",
            area: "models",
            title: "Default model",
            help: 'The model and thinking level new sessions start with: "provider/modelId level" (level optional: off, minimal, low, medium, high, xhigh), or none for the last model picked.',
            owner: true,
            read: () => {
                const chosen = app.config.defaultModel;

                return chosen === undefined ? "none (the last model picked)" : `${chosen.provider}/${chosen.modelId} ${chosen.thinkingLevel}`;
            },
            apply: (user, value) => {
                if (NONE.test(value.trim())) {
                    return app.setDefaultModel(user, null);
                }

                const [spec = "", level] = value.trim().split(/\s+/);
                const slash = spec.indexOf("/");

                if (slash <= 0) {
                    throw new HttpError(400, 'Give the model as provider/modelId, like "anthropic/claude-opus-5-5 high".');
                }

                return app.setDefaultModel(user, { provider: spec.slice(0, slash), modelId: spec.slice(slash + 1), ...(level === undefined ? {} : { thinkingLevel: level }) });
            },
        },
        {
            id: "models.subagents",
            area: "models",
            title: "Models subagents may run on",
            help: "Besides their session's own: provider/modelId, comma-separated, or none.",
            owner: true,
            read: () => (app.config.subagentModels.length === 0 ? "none" : app.config.subagentModels.join(", ")),
            apply: (user, value) =>
                app.setSubagentModels(
                    user,
                    NONE.test(value.trim())
                        ? []
                        : value
                              .split(",")
                              .map((each) => each.trim())
                              .filter(Boolean),
                ),
        },
        // The model and thinking level Pi starts subagents on (PP-281): every session's, and one session's own.
        {
            id: "subagents.model",
            area: "models",
            title: "Subagents' model, every session",
            help: "The model Pi starts subagents on, provider/modelId, or session (each session's own model). A session's own setting (subagents.sessionModel) comes first; Pi picks another only when the person asks.",
            owner: true,
            read: () => app.config.subagentDefaults.model ?? "session",
            choices: async () => ["session", ...(await app.modelList()).map((model) => `${model.provider}/${model.id}`)],
            apply: (user, value) => app.setSubagentDefault(user, "model", value.trim()),
        },
        {
            id: "subagents.thinking",
            area: "models",
            title: "Subagents' thinking level, every session",
            help: "The thinking level Pi starts subagents on, at most their model's highest, or session (the session's own, never above it).",
            owner: true,
            read: () => app.config.subagentDefaults.thinking ?? "session",
            choices: () => ["session", ...THINKING_LEVELS],
            apply: (user, value) => app.setSubagentDefault(user, "thinking", value.trim().toLowerCase()),
        },
        {
            id: "subagents.sessionModel",
            area: "models",
            title: "Subagents' model, one session",
            help: "inherit (every session's: subagents.model), session (this session's own model), or provider/modelId. Target: the session's number.",
            owner: true,
            target: "session",
            read: (target) => app.sessionMeta(session(target))?.subagentDefaults?.model ?? `inherit (${app.config.subagentDefaults.model ?? "session"})`,
            choices: async () => ["inherit", "session", ...(await app.modelList()).map((model) => `${model.provider}/${model.id}`)],
            apply: (user, value, target) => app.setSubagentDefault(user, "model", value.trim(), session(target)),
        },
        {
            id: "subagents.sessionThinking",
            area: "models",
            title: "Subagents' thinking level, one session",
            help: "inherit (every session's: subagents.thinking), session (this session's own level), or a level. Target: the session's number.",
            owner: true,
            target: "session",
            read: (target) => app.sessionMeta(session(target))?.subagentDefaults?.thinking ?? `inherit (${app.config.subagentDefaults.thinking ?? "session"})`,
            choices: () => ["inherit", "session", ...THINKING_LEVELS],
            apply: (user, value, target) => app.setSubagentDefault(user, "thinking", value.trim().toLowerCase(), session(target)),
        },
        // Idle subagents leave their session (PP-515): their conversations are kept.
        {
            id: "subagents.retireAfter",
            area: "models",
            title: "Retire idle subagents after",
            help: `Days idle before a subagent leaves its session's list, in every session: ${RETIRE_DAYS.filter((days) => days > 0).join(", ")} (default ${DEFAULT_RETIRE_DAYS}), or off. Its conversation is kept. Menu › Subagents.`,
            owner: true,
            read: () => (app.config.subagentRetireDays === 0 ? "off" : `${app.config.subagentRetireDays} days`),
            choices: () => ["off", ...RETIRE_DAYS.filter((days) => days > 0).map(String)],
            apply: (user, value) => {
                const word = value.trim().toLowerCase();

                if (NONE.test(word) || word === "never") {
                    return app.setSubagentRetireDays(user, 0);
                }

                const days = /^(\d+)\s*(d|days?)?$/.exec(word);

                if (days === null) {
                    throw new HttpError(400, `Give the days (${RETIRE_DAYS.filter((each) => each > 0).join(", ")}) or off.`);
                }

                return app.setSubagentRetireDays(user, Number(days[1]));
            },
        },
        // The stall watch's times (PP-583, `stall-facts.ts`): a subagent at work with no progress.
        ...(
            [
                ["notice", "subagents.stallNotice", "Tell Pi a subagent is stuck after", "Minutes a subagent at work may make no progress before its session's Pi hears it is stuck, once"],
                ["stop", "subagents.stallStop", "Stop a stuck subagent's call after", "Minutes with no progress before pi-phone stops a subagent's stuck call (or run), twice at most for one message"],
            ] as const
        ).map(
            ([part, id, title, what]): Setting => ({
                id,
                area: "models",
                title,
                help: `${what}: ${stallChoices(part).filter((each) => each > 0).join(", ")} (default ${DEFAULT_STALL[part]}), or off. Menu › Subagents.`,
                owner: true,
                read: () => (app.config.subagentStall[part] === 0 ? "off" : `${app.config.subagentStall[part]} minutes`),
                choices: () => ["off", ...stallChoices(part).filter((each) => each > 0).map(String)],
                apply: (user, value) => {
                    const word = value.trim().toLowerCase();
                    const minutes = NONE.test(word) || word === "never" ? "0" : /^(\d+)\s*(m|min|minutes?)?$/.exec(word)?.[1];

                    if (minutes === undefined) {
                        throw new HttpError(400, `Give the minutes (${stallChoices(part).filter((each) => each > 0).join(", ")}) or off.`);
                    }

                    return app.setSubagentStall(user, part, Number(minutes));
                },
            }),
        ),
        {
            id: "providers.limitWait",
            area: "providers",
            title: "Wait for a limit",
            help: "When a provider's limit stops a run, it waits until the provider's reset and goes on by itself, up to this many hours: 0 (off), 1, 6, 12 or 24. A reset further away, billing, or an expired sign-in fails at once.",
            owner: true,
            read: () => String(app.config.limitWaitHours),
            choices: () => ["0", "1", "6", "12", "24"],
            apply: (user, value) => app.setLimitWaitHours(user, NONE.test(value.trim()) ? 0 : Number(value.trim().replace(/\s*h(ours?)?$/i, ""))),
        },
        {
            id: "providers.limitNotice",
            area: "providers",
            title: "Tell me of a long wait for a limit",
            help: "on or off: one phone notification (and web push) when a run begins to wait 10 minutes or more for a provider's limit.",
            owner: true,
            read: () => (app.config.limitNotice ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setLimitNotice(user, onOff(value)),
        },
        {
            id: "approvals.rule",
            area: "approvals",
            title: "Who may allow risky calls",
            help: "anyone (anyone who can steer the session) or others (someone other than who asked).",
            owner: true,
            read: () => app.config.approvalRule,
            choices: () => ["anyone", "others"],
            apply: (user, value) => app.setApprovalRule(user, value.trim()),
        },
        {
            id: "sessions.sendLimit",
            area: "sessions",
            title: "Messages a session may send other sessions, an hour",
            help: "For every session: a whole number from 1 to 10000, or none.",
            owner: true,
            read: () => String(app.config.sessionSendLimit ?? "none"),
            apply: (user, value) => app.setSessionSendLimit(user, count(value, "The limit")),
        },
        // ─── Auto-compact (PP-78) ───
        {
            id: "sessions.compactAt",
            area: "sessions",
            title: "When sessions compact their context by themselves",
            help: `For every session: a percentage of the model's context window (${MIN_COMPACT_AT} to ${MAX_COMPACT_AT}), or full (only when nearly full, the default). A session's own setting comes first.`,
            owner: true,
            read: () => String(app.config.compactAt),
            apply: (user, value) => app.setCompactAt(user, value),
        },
        {
            id: "sessions.sessionCompactAt",
            area: "sessions",
            title: "When one session compacts its context by itself",
            help: `A percentage (${MIN_COMPACT_AT} to ${MAX_COMPACT_AT}), full (only when nearly full), or inherit (the setting for every session). Target: the session's number.`,
            owner: true,
            target: "session",
            read: (target) => {
                const own = app.sessionMeta(session(target))?.compactAt;

                return own === undefined ? `inherit (${String(app.config.compactAt)})` : String(own);
            },
            apply: (user, value, target) => app.setSessionCompactAt(session(target), user, value),
        },
        // ─── Self-compaction (PP-473) ───
        {
            id: "sessions.compactSelf",
            area: "sessions",
            title: "Pi may compact its own session (compact_self)",
            help: "For every session: on (the default) or off. While a session waits long on work, Pi compacts it while the prompt cache is warm, so the wake-up costs less. Menu › Compact context.",
            owner: true,
            read: () => (app.config.selfCompact.tool ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setSelfCompact(user, "tool", onOff(value)),
        },
        {
            id: "sessions.compactRemindAt",
            area: "sessions",
            title: "From what share of the context the compact reminder speaks up",
            help: "For every session: a whole percentage of the model's window, 10 to 95 (40, the default). The hook hooks.compactReminder, and compacting before the cache expires, use it. Menu › Compact context.",
            owner: true,
            read: () => String(app.config.selfCompact.remindAt),
            apply: (user, value) => app.setSelfCompact(user, "remindAt", value),
        },
        {
            id: "sessions.compactBeforeExpiry",
            area: "sessions",
            title: "Compact a waiting session before its prompt cache expires",
            help: "For every session: on or off (the default). On: a session idle while it waits on work, its context past sessions.compactRemindAt, compacts itself just before its prompt cache expires; a report that comes first cancels it. Menu › Compact context.",
            owner: true,
            read: () => (app.config.selfCompact.beforeExpiry ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setSelfCompact(user, "beforeExpiry", onOff(value)),
        },
        {
            id: "sessions.compactColdSubagent",
            area: "sessions",
            title: "Compact a subagent whose prompt cache went cold before new work",
            help: "For every session: on (the default) or off. On: work sent to a subagent idle longer than its prompt cache lasts compacts it first, when the work would cost more on its whole context (written again, then read by each request its runs make) than compacted. Menu › Compact context.",
            owner: true,
            read: () => (app.config.selfCompact.coldSubagent ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setSelfCompact(user, "coldSubagent", onOff(value)),
        },
        {
            id: "sessions.compactFinishedSubagent",
            area: "sessions",
            title: "Compact a subagent when it finishes its work, while its prompt cache is warm",
            help: "For every session: on (the default) or off. On: once a subagent's report is on its way, it writes its own summary from its warm cache and compacts, when its next run would cost more on its whole context (read by each request its runs make) than compacted. Work sent meanwhile waits for it. Menu › Compact context.",
            owner: true,
            read: () => (app.config.selfCompact.finishedSubagent ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setSelfCompact(user, "finishedSubagent", onOff(value)),
        },
        // ─── Total Recall (PP-651) ───
        {
            id: "sessions.crossProviderRecall",
            area: "sessions",
            title: "Total Recall reads what a session recorded under another provider",
            help: "For every session: on (the default) or off. Off: after a switch of provider, transcript_search and transcript_read withhold the entries recorded while the session ran on the other one, so their words do not go to this one. Total Recall itself is the extension extensions.total-recall.ts. Menu › Compact context.",
            owner: true,
            read: () => (app.config.crossProviderRecall ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setCrossProviderRecall(user, onOff(value)),
        },
        // ─── How background reports reach Pi while it works (PP-761) ───
        {
            id: "ciWatch.delivery",
            area: "sessions",
            title: "How a CI watch's report reaches Pi while it works",
            help: "For every session: steer (the default: the [ci-watch] message joins the running turn at Pi's next step) or queue (it waits until the run ends). When Pi is idle it starts a turn either way. Menu › Reports while Pi works.",
            owner: true,
            read: () => app.config.delivery("ciWatch"),
            choices: () => [...DELIVERY_MODES],
            apply: (user, value) => app.setDelivery(user, "ciWatch", value.trim().toLowerCase()),
        },
        {
            id: "interview.delivery",
            area: "sessions",
            title: "How an async interview's answers reach Pi while it works",
            help: "For every session: steer (the default: the \"Interview <id> finished.\" message joins the running turn at Pi's next step) or queue (it waits until the run ends). When Pi is idle it starts a turn either way. Menu › Reports while Pi works.",
            owner: true,
            read: () => app.config.delivery("interview"),
            choices: () => [...DELIVERY_MODES],
            apply: (user, value) => app.setDelivery(user, "interview", value.trim().toLowerCase()),
        },
        // ─── The prompt cache's lifetime (PP-475) ───
        {
            id: "sessions.cacheRetention",
            area: "sessions",
            title: "How long every session's prompt cache lasts",
            help: "For every session: short (the default: 5 minutes on Claude, writes at 1.25× the input price) or long (1 hour, writes at 2×). Long suits sessions that wait on subagents, CI runs or schedules longer than 5 minutes. A session's own setting (sessions.sessionCacheRetention) comes first; switching a session with a context writes it all again once. Menu › Compact context.",
            owner: true,
            read: () => app.config.cacheRetention,
            choices: () => [...CACHE_RETENTIONS],
            apply: (user, value) => app.setCacheRetention(user, value),
        },
        {
            id: "sessions.cacheKeeper",
            area: "sessions",
            title: "Keep a 5-minute prompt cache warm while a tool runs",
            help: "For every session: on (the default) or off. On: while a run waits on a long tool call (bash, a subagent, machine_run), a session on the 5-minute cache sends a one-token request just before it expires, when that costs less than writing the context again; at most 6 per tool call, within 30 minutes. Not with the 1-hour cache, not while idle, compacting or waiting for an approval. Its cost is in Spend. Menu › Compact context.",
            owner: true,
            read: () => (app.config.cacheKeeper ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setCacheKeeper(user, onOff(value)),
        },
        {
            id: "sessions.cacheKeeperSubscriptions",
            area: "sessions",
            title: "Keep subscription accounts' caches warm too",
            help: "on (the default) or off. With sessions.cacheKeeper on, whether it warms sessions on a subscription sign-in (OAuth: Claude Pro/Max, Codex, Copilot, Google Antigravity, or a team account signed in so): a warm costs no money there but uses the plan. Off: only accounts paid by API key are warmed. Menu › Compact context.",
            owner: true,
            read: () => (app.config.cacheKeeperSubscriptions ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setCacheKeeperSubscriptions(user, onOff(value)),
        },
        {
            id: "sessions.sessionCacheRetention",
            area: "sessions",
            title: "How long one session's prompt cache lasts",
            help: "short (5 minutes), long (1 hour), or inherit (the setting for every session). Its subagents follow it. Target: the session's number.",
            owner: true,
            target: "session",
            read: (target) => {
                const own = app.sessionMeta(session(target))?.cacheRetention;

                return own ?? `inherit (${app.config.cacheRetention})`;
            },
            choices: () => [...CACHE_RETENTIONS, "inherit"],
            apply: (user, value, target) => app.setSessionCacheRetention(session(target), user, value),
        },
        // What of the wiki, secrets, and skills goes into the prompt (PP-276): every session's, and one session's own.
        ...CONTEXT_PARTS.flatMap((part): Setting[] => [
            {
                id: `context.${part}`,
                area: "sessions",
                title: CONTEXT_TITLES[part],
                help: `${CONTEXT_HELP[part]} For every session; a session's own setting (context.session${capital(part)}) comes first. A change shows from each session's next request; what a context already holds stays until it is compacted.`,
                owner: true,
                read: () => resolveContextPolicy(app.config.contextPolicy, undefined)[part],
                choices: () => [...contextModes(part)],
                apply: (user, value) => app.setContextPart(user, part, value.trim().toLowerCase()),
            },
            {
                id: `context.session${capital(part)}`,
                area: "sessions",
                title: `${CONTEXT_TITLES[part]}, one session`,
                // Short (PP-515): the settings list stays within a tool result's 50 KB, its last lines too.
                help: `context.${part}'s values, for one session, or inherit (the setting for every session). Target: the session's number.`,
                owner: true,
                target: "session",
                read: (target) => {
                    const own = app.sessionMeta(session(target))?.contextPolicy?.[part];

                    return own ?? `inherit (${resolveContextPolicy(app.config.contextPolicy, undefined)[part]})`;
                },
                choices: () => ["inherit", ...contextModes(part)],
                apply: (user, value, target) => app.setContextPart(user, part, value.trim().toLowerCase(), session(target)),
            },
        ]),
        {
            id: "codemode.mode",
            area: "sessions",
            title: "How Pi calls its tools",
            help: "on (the default: directly, or several at once from a codemode script) or only (from codemode scripts alone: the model is offered codemode, tool_search and the few tools whose cards read their call, such as artifact and subagent; the prompt lists the others for scripts). For every session; each session's next request follows it.",
            owner: true,
            read: () => app.config.codemodeMode,
            choices: () => [...CODEMODE_MODES],
            apply: (user, value) => app.setCodemodeMode(user, value.trim().toLowerCase()),
        },
        // ─── Pi's browser ───
        {
            id: "browser.runModel",
            area: "browser",
            title: "Run model for browser_run, every session",
            help: 'session (each session\'s own model) or one of the Jev models OpenRouter offers, by its id, like typesafe/jev-1.14.',
            owner: true,
            read: () => app.config.browserRunModel ?? "session",
            choices: async () => ["session", ...(await app.jevModels.list()).map((each) => each.id)],
            apply: (user, value) => app.setBrowserRunModel(user, value.trim()),
        },
        {
            id: "browser.sessionRunModel",
            area: "browser",
            title: "Run model for browser_run, one session",
            help: "inherit (the default for every session), session, or one of the Jev models OpenRouter offers, by its id. Target: the session's number.",
            owner: true,
            target: "session",
            choices: async () => ["inherit", "session", ...(await app.jevModels.list()).map((each) => each.id)],
            read: (target) => app.sessionMeta(session(target))?.browserRunModel ?? "inherit",
            apply: (user, value, target) => app.setBrowserRunModel(user, value.trim(), session(target)),
        },
        {
            id: "browser.popups",
            area: "browser",
            title: "Windows pages open in Pi's browser on the phone",
            help: "allow (a window a page opens, such as a sign-in popup, becomes a tab in front, its opener kept), ask (the person answers a card first), or off (the page gets no window). A machine's Chrome opens a window a click opens, as Chrome does.",
            owner: true,
            read: () => app.config.browserPopups,
            choices: () => [...POPUP_MODES],
            apply: (user, value) => app.setBrowserPopups(user, value.trim().toLowerCase()),
        },
        {
            id: "browser.permissions",
            area: "browser",
            title: "Permissions pages ask for in Pi's browser",
            help: "deny (the default: a page that asks for the location, the camera, the microphone, notifications or reading the clipboard is denied, and Pi is told; Pi may ask to allow one for a site with browser_permission) or ask (the owner answers a card as a page asks, to allow it for that site). The phone's browser allows none either way.",
            owner: true,
            read: () => app.config.browserPermissions,
            choices: () => [...PERMISSION_MODES],
            apply: (user, value) => app.setBrowserPermissions(user, value.trim().toLowerCase()),
        },
        {
            id: "browser.eval",
            area: "browser",
            title: "Scripts that read the page (browser_eval)",
            help: "on (the default: Pi may run a script that reads the page in Pi's browser, such as its colours and fonts, in a world of its own with no cookies, storage, network, or changes to the page) or off (browser_eval refuses).",
            owner: true,
            read: () => (app.config.browserEval ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setBrowserEval(user, onOff(value)),
        },
        {
            id: "browser.network",
            area: "browser",
            title: "Network recorder in Pi's browser (browser_network)",
            help: "off (the default) or on: each tab of Pi's browser keeps a log of the requests its page makes (method, address with sensitive values masked, status, type, size, time; header names only, no cookies or request bodies; 500 per tab), which browser_network and the Browser panel's Network view read; a response body is read from the browser only when asked. On turns on DevTools' Network domain in the tab, which a site's bot check may notice; a tab unread for 10 minutes stops until the next read. Off turns it off in every tab and forgets the logs. On the phone, machines and an attached browser alike.",
            owner: true,
            read: () => (app.config.browserNetwork ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setBrowserNetwork(user, onOff(value)),
        },
        {
            id: "browser.relay",
            area: "browser",
            title: "Chrome relay: your own Chrome on a machine (browser_relay)",
            help: "off (the default) or on: Pi's browser may use a tab of your own Chrome on a laptop or VM, without its remote debugging flag, through pi-phone's Chrome extension and the relay machine tool (Settings › Machines › Chrome relay). Each attach asks you on a card, and only the tab you chose (the one in front) and those Pi opens are Pi's; the extension's Stop takes every tab back. Off stops every relay and hides its machine tool.",
            owner: true,
            read: () => (app.config.browserRelay ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setBrowserRelay(user, onOff(value)),
        },
        {
            id: "browser.machineMode",
            area: "browser",
            title: "How Pi's browser runs on a machine",
            help: "headless (the default: no window) or window (a window on the machine's screen that the owner can watch and use there, with the same separate profile; needs the machine's Chrome, Chromium or Edge, not the headless machine tool; on Linux a display, from computer control's desktop setup line; on Windows someone signed in and the screen unlocked; not on macOS yet) or user (your Chrome: the machine's Google Chrome as a window, on a copy of the Chrome profile chosen in browser.chromeProfile, made again at each start and removed when it stops, with your sign-ins; started with no flag but DevTools' port; on Windows close Chrome there first, as it locks its cookies while it runs). A change starts its Chrome again: open tabs there close, sign-ins stay. Target: the machine's name or id.",
            owner: true,
            target: "machine",
            read: (target) => machine(target).browserMode ?? "headless",
            choices: () => [...MACHINE_BROWSER_MODES],
            apply: (user, value, target) => app.setMachineBrowserMode(user, machine(target).id, value.trim().toLowerCase()),
        },
        {
            id: "browser.chromeProfile",
            area: "browser",
            title: "The Chrome profile Pi's browser copies on a machine (your Chrome)",
            help: "When browser.machineMode is user on a machine: which of its Google Chrome profiles your Chrome copies, by its name as Chrome shows it (Tuấn) or its folder (Profile 3), or none (the default). With none, a name no profile has, or a name two profiles share, Pi's browser refuses and names the profiles there: it never picks one itself. A change starts your Chrome there again on the new one's copy: open tabs there close. Settings › Machines. Target: the machine's name or id.",
            owner: true,
            target: "machine",
            read: (target) => machine(target).chromeProfile ?? "none",
            apply: (user, value, target) => app.setMachineChromeProfile(user, machine(target).id, value),
        },
        {
            id: "browser.chromeFeatures",
            area: "browser",
            title: "Chrome features for Pi's browser on machines",
            help: `Chrome feature names separated by commas (letters, digits and underscores; at most ${CHROME_FEATURES_MAX}), or none (the default). Every Chrome Pi's browser starts on a machine gets them as --enable-features: CanvasDrawElement turns on HTML-in-Canvas (drawElementImage, canvas layoutsubtree) in Chrome 155 and 156. Not the phone's browser or the screenshot tool (the phone's WebView takes no flags), nor a browser Pi attached to. A change stops each machine's Chrome now (open tabs there close, sign-ins stay); it starts with them at its next use. Settings › Pi's browser.`,
            owner: true,
            read: () => app.config.browserChromeFeatures.join(", ") || "none",
            apply: (user, value) => app.setBrowserChromeFeatures(user, value),
        },
        {
            id: "browser.stealth",
            area: "browser",
            title: "Stealth for Pi's browser, on the phone and machines",
            help: "on (the default: the phone's browser is Chrome on Android, its user agent and Client Hints without the WebView's signs, X-Requested-With naming Chrome, not pi-phone (Android's WebView sends it on every request), window.chrome as Chrome has it, no local address over WebRTC, Pi's reads in a world of their own the page cannot see, and a finger's taps and swipes; a Chrome Pi's browser starts on a machine, or the server edition's, shows pages the computer's own Chrome as a person's: no automation flags, its real user agent and Client Hints without HeadlessChrome, a GPU name for software WebGL, no local address over WebRTC, Pi's reads in a world of their own the page cannot see, and mouse, scroll and typing as a hand gives them, a phone size being a narrow window) or off (as before: the phone's browser shows itself as a WebView, and on a machine a phone size presents as Chrome on a Pixel 8). Not a person's own Chrome Pi attached to. A change stops each machine's Chrome and closes the phone's tabs of Pi's browser now (sign-ins stay); they open as set at their next use. For every session without its own (browser.sessionStealth). Settings › Pi's browser.",
            owner: true,
            read: () => (app.config.browserStealth ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setBrowserStealth(user, onOff(value)),
        },
        {
            id: "browser.sessionStealth",
            area: "browser",
            title: "Stealth for Pi's browser, one session",
            // Short (PP-515): the settings list stays within a tool result's 50 KB.
            help: "on, off, or inherit (the default: browser.stealth), for one session and its subagents (browser_run too): a finger's or a hand's input or direct input (one mouse move per click), the preload, user agent and Client Hints, window.chrome, WebRTC and reads in a world of their own, set per tab. A change loads its open tabs again (sign-ins stay); other sessions' tabs stay as they are. Not what a machine's Chrome started with (its automation flags, headless user agent, workers' cover): browser.stealth's. Session menu › Pi's browser stealth. Target: the session's number.",
            owner: true,
            target: "session",
            read: (target) => {
                const own = app.sessionMeta(app.rootOf(session(target)))?.browserStealth;

                return own === undefined ? `inherit (${app.config.browserStealth ? "on" : "off"})` : own ? "on" : "off";
            },
            choices: () => ["inherit", "on", "off"],
            apply: (user, value, target) =>
                app.setSessionBrowserStealth(app.rootOf(session(target)), user, /^inherit$/i.test(value.trim()) ? "inherit" : onOff(value)),
        },
        {
            id: "browser.testSites",
            area: "browser",
            title: "Test sites, where Pi may pick the run model without a card",
            help: `Hosts (staging.example.com) or *.suffix patterns (*.ts.net) separated by commas, at most ${TEST_SITES_MAX}, or none (the default). browser_run with a run model other than the setting's (model) asks the owner on a card on a real site, as its pages then go to that model's provider; on a test site it does not. Built in as test sites: localhost and private addresses (10/8, 172.16/12, 192.168/16, 100.64/10), hosts under .test, .localhost, .local, .example, .invalid or .internal, and file: pages. Settings › Pi's browser.`,
            owner: true,
            read: () => app.config.browserTestSites.join(", ") || "none",
            apply: (user, value) => app.setBrowserTestSites(user, value),
        },
        // ─── Web account providers (PP-632): off by default ───
        {
            id: "webauth.providers",
            area: "webauth",
            title: "Web account providers (Gemini through your signed-in account)",
            help: "off (the default: none of it runs) or on: Pi gets the provider webauth-gemini (model webauth-gemini/gemini), served on the phone's 127.0.0.1 with a token made at each start, which answers through your own Gemini account signed in in a Chrome of its own on the machine webauth.machine names (a window there, its profile in ~/.pi/mobile/webauth/gemini). Google's terms forbid automated access and may lock the account: on is your choice. Sign in with app_action webauth.signIn. Off stops the providers, the server and the browsers; profiles stay (app_action webauth.forget removes one).",
            owner: true,
            read: () => (app.config.webauthProviders ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setWebAuthProviders(user, onOff(value)),
        },
        {
            id: "webauth.machine",
            area: "webauth",
            title: "The machine whose Chrome holds the web accounts",
            help: "A machine's name, or none (the default). Each web account's Chrome runs there as a window (never headless: Google refuses to sign one in), so a Linux machine needs its desktop setup line (Menu › Computer control). A change stops the browsers on the old machine; their profiles stay there.",
            owner: true,
            read: () => app.browserMachines().find((each) => each.id === app.config.webauthMachine)?.name ?? app.config.webauthMachine ?? "none",
            choices: () => app.browserMachines().map((each) => each.name),
            apply: (user, value) => app.setWebAuthMachine(user, value),
        },
        {
            id: "webauth.dailyLimit",
            area: "webauth",
            title: "Requests per web account per day",
            help: "A whole number from 1 to 10000, or none for the default (200). Past it, the account's requests are refused until midnight.",
            owner: true,
            read: () => String(app.config.webauthDailyLimit ?? 200),
            apply: (user, value) => app.setWebAuthDailyLimit(user, count(value, "The daily limit")),
        },
        // ─── Muse for images, videos and speech (PP-667): off by default ───
        ...museSettings(app),
        // ─── Site tools (PP-670): off by default; each site's settings once it is added ───
        ...sitesSettings(app),
        // ─── Pages kept from artifacts (PP-370) ───
        {
            id: "artifacts.pages",
            area: "artifacts",
            title: "Keep artifacts as pages on the rail",
            help: "on (the default: anyone can keep an artifact they see as a page of their own, opened from the rail, in the artifacts' sandbox; it can only put text into the message box) or off (no artifact can be kept, and kept pages leave every rail until it is on again). Each person's pages: app_action pages.keep and pages.order.",
            owner: true,
            read: () => (app.config.artifactPages ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.keptPages.setOn(user, onOff(value)),
        },
        // ─── Hooks (PP-419): checks the app runs around Pi's work by itself, Settings › Hooks ───
        ...HOOKS.map(
            (hook): Setting => ({
                id: `hooks.${hook.id}`,
                area: "hooks",
                title: hook.title,
                help: `${hook.does} ${hook.when} on${hook.default ? " (the default)" : ""} or off${hook.default ? "" : " (the default)"}. Settings › Hooks.`,
                owner: hook.owner,
                read: () => (app.config.hookOn(hook.id) ? "on" : "off"),
                choices: () => ["on", "off"],
                apply: (user, value) => app.setHook(user, hook.id, onOff(value)),
            }),
        ),
        // ─── Favorite models (PP-350) ───
        {
            id: "models.favorites",
            area: "models",
            title: "The models one person starred as favorites",
            help: "provider/modelId of each, separated by commas, in order (anthropic/claude-opus-4-5, openai-codex/gpt-5.5), or none. A favorite comes first in their model picker and in its Favorites filter; it allows nothing (models.subagents does). Target: the person's name. Settings › Providers › Favorite models.",
            owner: true,
            target: "person",
            read: (target) => (person(target).favoriteModels ?? []).join(", ") || "none",
            apply: (_user, value, target) => {
                app.setModelFavorites(person(target), NONE.test(value.trim()) ? [] : value.split(/[,\s]+/).filter((each) => each !== ""));
            },
        },
        // ─── The session list (PP-346) ───
        {
            id: "sessions.listOpens",
            area: "sessions",
            title: "What the session list shows when the app opens, for one person",
            help: "last (the default: the view each device last used), all (every session), priority (sessions by what they ask of you: Needs you, Ready to read, Working, Quiet), or recent (one list by last update, sessions at work first). Target: the person's name. Appearance › Session list opens on.",
            owner: true,
            target: "person",
            read: (target) => person(target).listOpens ?? "last",
            choices: () => ["last", "all", "priority", "recent"],
            apply: (_user, value, target) => app.setListOpens(person(target), value.trim().toLowerCase()),
        },
        // ─── The library of skills and commands (PP-467) ───
        {
            id: "library.onRail",
            area: "library",
            title: "Skills & commands on the rail",
            help: "on or off: a button on the owner's rail that opens Skills & commands (Menu › Skills & commands, Keep on the rail).",
            owner: true,
            read: () => (owner().libraryOnRail === true ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setLibraryOnRail(user, onOff(value)),
        },
        // ─── Web access ───
        {
            id: "web.provider",
            area: "web",
            title: "Web search provider",
            help: "A provider's id (its key comes from Secrets or Settings › Web access), or none to turn web search off.",
            owner: true,
            read: () => app.web.provider ?? "none",
            choices: async () => (await app.web.providers()).map((provider) => `${provider.id}${provider.missing === undefined ? "" : " (not ready)"}`),
            apply: (_user, value) => {
                try {
                    app.web.set({ provider: NONE.test(value.trim()) ? null : value.trim() });
                } catch (error) {
                    throw new HttpError(400, error instanceof Error ? error.message : String(error));
                }
            },
        },
        // ─── Wiki ───
        {
            id: "wiki.captureMinutes",
            area: "wiki",
            title: "Capture idle sessions into the wiki after",
            help: "Minutes a session is idle before it is captured, 1 to 1440, or none for only when asked.",
            owner: true,
            read: () => String(app.config.wikiCaptureMinutes ?? "none"),
            apply: (user, value) => app.setWikiCaptureMinutes(user, count(value, "Minutes")),
        },
        {
            id: "wiki.captureModel",
            area: "wiki",
            title: "Model that writes wiki captures",
            help: 'auto (the app\'s default model) or provider/modelId.',
            owner: true,
            read: () => wiki("captureModel"),
            apply: async (_user, value) => {
                await app.para.updateSettings({ captureModel: value.trim() });
            },
        },
        {
            id: "wiki.embeddingModel",
            area: "wiki",
            title: "Embedding model for search",
            help: "An OpenRouter embedding model's id, for search by meaning in the wiki and your documents, or none for keyword search only.",
            owner: true,
            read: async () => (await wiki("embeddingModel")) ?? "none",
            apply: async (_user, value) => {
                await app.para.updateSettings({ embeddingModel: NONE.test(value.trim()) ? null : value.trim() });
            },
        },
        {
            id: "wiki.rerankModel",
            area: "wiki",
            title: "Rank the wiki's search with Jev",
            help: "Jev reads each page the wiki's search found and keeps those that help with the message or query, best first: the pages that come with messages, and wiki_query. One of the Jev models OpenRouter offers, by its id; off (the search's own order); or default (typesafe/jev-1.14 when OpenRouter is signed in, else off). Needs the OpenRouter sign-in.",
            owner: true,
            read: async () => {
                const rerank = await app.para.rerank();

                return rerank.chosen === undefined ? `default (${rerank.model ?? "off: OpenRouter is not signed in"})` : (rerank.chosen ?? "off");
            },
            choices: async () => ["off", "default", ...(await app.jevModels.list()).map((each) => each.id)],
            apply: (user, value) => app.setWikiRerankModel(user, NONE.test(value.trim()) ? "off" : value.trim()),
        },
        {
            id: "docs.imageModel",
            area: "documents",
            title: "Model that describes images in documents",
            help: "provider/modelId of a signed-in model that reads images, or none: images are then found by their names only.",
            owner: true,
            read: () => app.config.docsImageModel ?? "none",
            choices: () => app.imageModels(),
            apply: (user, value) => app.setDocsImageModel(user, NONE.test(value.trim()) ? null : value.trim()),
        },
        {
            id: "image.model",
            area: "images",
            title: "Model image_generate makes images with",
            help: "provider/model of an image model of a signed-in provider (ChatGPT: openai-codex/gpt-image-2.5, where ChatGPT picks the model and quality itself; OpenRouter: openrouter/google/gemini-2.5-flash-image and others; Google Antigravity: google-antigravity/gemini-nano-banana-3 (Nano Banana 3) or google-antigravity/gemini-3.1-flash-image, as its plan lists them; xAI: xai/grok-imagine-image-2.0 on the xAI sign-in, on its plan's weekly usage, never picked by auto; Muse: muse/muse-image while muse.enabled is on, never picked by auto; your own provider's models marked as making images), or auto: ChatGPT's when signed in, else OpenRouter's first, else Google Antigravity's first (Nano Banana 3 when listed). Pi may name another for one call (image_generate's model).",
            owner: true,
            read: async () => {
                const chosen = app.config.imageModel;

                if (chosen !== null) {
                    return chosen;
                }

                const { models } = await app.images.models();
                const found = ImageGen.defaultOf(models);

                return `auto (now ${found?.id ?? "none: sign in to ChatGPT, OpenRouter or Google Antigravity"})`;
            },
            choices: async () => {
                const { models, problems } = await app.images.models();

                return ["auto", ...models.map((model) => `${model.id}${baseProvider(model.provider) === CODEX_PROVIDER ? ` (${model.name})` : model.price?.imageOut === undefined ? "" : ` ($${model.price.imageOut}/M image tokens)`}`), ...problems.map((problem) => `(${problem})`)];
            },
            apply: (user, value) => app.setImageModel(user, /^auto$/i.test(value.trim()) || NONE.test(value.trim()) ? null : value.trim().replace(/\s+\(.*\)$/, "")),
        },
        {
            id: "video.model",
            area: "videos",
            title: "Model video_generate makes videos with",
            help: `An OpenRouter model that makes videos (kwaivgi/kling-v3.0-std, google/veo-3.1-lite, alibaba/wan-3.0 and others; needs OpenRouter signed in), xai/grok-imagine-video-1.5 (on the xAI sign-in, on its plan's weekly usage), muse/muse-video (your Muse account, while muse.enabled is on), or auto: ${DEFAULT_MAKE_MODEL}. Pi may name another for one call (video_generate's model).`,
            owner: true,
            read: () => app.config.videoModel ?? `auto (${DEFAULT_MAKE_MODEL})`,
            choices: async () => {
                try {
                    const models = await app.videos.makeModels();

                    return [
                        "auto",
                        ...models.slice(0, 12).map((model) => `${model.id}${model.perSecond === undefined ? "" : ` ($${model.perSecond}/s)`}`),
                        ...(models.length > 12 ? [`(and ${models.length - 12} more: Menu › Videos lists them)`] : []),
                    ];
                } catch (error) {
                    return ["auto", `(${error instanceof Error ? error.message : String(error)})`];
                }
            },
            apply: (user, value) => app.setVideoModel(user, /^auto$/i.test(value.trim()) || NONE.test(value.trim()) ? null : value.trim().replace(/\s+\(.*\)$/, "")),
        },
        ...(
            [
                ["audio.transcribeModel", "transcribeModel", "audioTranscribeModel", "Model audio_transcribe transcribes with", TRANSCRIBE_MODELS, DEFAULT_TRANSCRIBE_MODEL],
                ["audio.speakModel", "speakModel", "audioSpeakModel", "Model audio_speak reads aloud with", SPEAK_MODELS, DEFAULT_SPEAK_MODEL],
                ["audio.voice", "voice", "audioVoice", "Voice audio_speak reads with", ALL_VOICES, DEFAULT_VOICE],
            ] as const
        ).map(([id, key, stored, title, choices, fallback]) => ({
            id,
            area: "audio",
            title,
            help:
                key === "transcribeModel"
                    ? `One of ${choices.join(", ")} (on the ChatGPT (Codex) sign-in; openai-codex~<account>/<model> on another ChatGPT account), ${AGY_TRANSCRIBE} (Google Antigravity's, while it is signed in; google-antigravity~<account> on another of its accounts; it takes no language or prompt), or auto: ${fallback}. Menu › Audio. Pi may name another OpenAI model for one call, on the same account.`
                    : key === "speakModel"
                      ? `One of ${choices.join(", ")} (openai-codex~<account>/<model> on another ChatGPT account) on the ChatGPT (Codex) sign-in, xai (xAI's voice on the xAI sign-in, while it is signed in; on the plan's weekly usage), muse (your Muse account while muse.enabled is on; the voice as audio_speak's style describes it), or auto: ${fallback} (Menu › Audio). Pi may name another for one call, on the same account.`
                      : `One of ${choices.join(", ")} (OpenAI's voices first, then xAI's, for the model xai), or auto: ${fallback} for OpenAI's models, eve for xai (Menu › Audio). Pi may name another for one call.`,
            owner: true,
            read: () => app.config.audioChoice(stored) ?? `auto (${fallback})`,
            choices: async () => ["auto", ...(key === "transcribeModel" ? await app.audio.transcribeModels() : key === "speakModel" ? await app.audio.speakModels() : choices)],
            apply: (user: User, value: string) => app.setAudioChoice(user, key, /^auto$/i.test(value.trim()) || NONE.test(value.trim()) ? null : value.trim()),
        })),
        {
            id: "video.askModel",
            area: "videos",
            title: "Model video_ask watches videos with",
            help: `An OpenRouter model that takes video (google/gemini-3.5-flash-lite and others), or auto: ${DEFAULT_ASK_MODEL}. Pi may name another for one call (video_ask's model). Needs OpenRouter signed in.`,
            owner: true,
            read: () => app.config.videoAskModel ?? `auto (${DEFAULT_ASK_MODEL})`,
            choices: async () => {
                // OpenRouter lists dozens: the first twelve here, every one in Menu › Videos (any listed id is taken).
                try {
                    const models = await app.videos.askModels();

                    return [
                        "auto",
                        ...models.slice(0, 12).map((model) => `${model.id}${model.price === undefined ? "" : ` ($${model.price.input}/M in)`}`),
                        ...(models.length > 12 ? [`(and ${models.length - 12} more: Menu › Videos lists them)`] : []),
                    ];
                } catch (error) {
                    return ["auto", `(${error instanceof Error ? error.message : String(error)})`];
                }
            },
            apply: (user, value) => app.setVideoAskModel(user, /^auto$/i.test(value.trim()) || NONE.test(value.trim()) ? null : value.trim().replace(/\s+\(.*\)$/, "")),
        },
        {
            id: "wiki.contextTokens",
            area: "wiki",
            title: "Wiki context in each prompt, in tokens",
            help: "A whole number.",
            owner: true,
            read: async () => String(await wiki("contextTokens")),
            apply: async (_user, value) => {
                await app.para.updateSettings({ contextTokens: count(value, "Tokens") ?? 0 });
            },
        },
        {
            id: "wiki.lintAutoFix",
            area: "wiki",
            title: "wiki_lint fixes simple issues by itself",
            help: "on or off.",
            owner: true,
            read: async () => ((await wiki("lintAutoFix")) ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: async (_user, value) => {
                await app.para.updateSettings({ lintAutoFix: onOff(value) });
            },
        },
        {
            id: "wiki.lintStaleDays",
            area: "wiki",
            title: "Days before a wiki page counts as stale",
            help: "A whole number of days.",
            owner: true,
            read: async () => String(await wiki("lintStaleDays")),
            apply: async (_user, value) => {
                await app.para.updateSettings({ lintStaleDays: count(value, "Days") ?? 0 });
            },
        },
        {
            id: "wiki.lintQuestionDays",
            area: "wiki",
            title: "Days an open question may stay open before wiki_lint warns",
            help: "A whole number of days.",
            owner: true,
            read: async () => String(await wiki("lintQuestionDays")),
            apply: async (_user, value) => {
                await app.para.updateSettings({ lintQuestionDays: count(value, "Days") ?? 0 });
            },
        },
        // ─── Spend ───
        {
            id: "spend.sessionLimit",
            area: "spend",
            title: "Spend limit of one session",
            help: "Dollars (12.50), or none. Target: the session's number.",
            owner: true,
            target: "session",
            read: (target) => money(app.sessionMeta(session(target))?.budget),
            apply: (user, value, target) => app.spend.setSessionBudget(user, session(target), dollars(value)),
        },
        {
            id: "spend.personLimit",
            area: "spend",
            title: "Spend limit of one invited person",
            help: "Dollars (12.50), or none. Target: the person's name. The owner has none.",
            owner: true,
            target: "person",
            read: (target) => money(person(target).budget),
            apply: (user, value, target) => app.spend.setPersonBudget(user, person(target).id, dollars(value)),
        },
        // ─── Language (PP-81) ───
        {
            id: "appearance.language",
            area: "appearance",
            title: "The app's language for one person",
            help: "auto (their browser's or phone's), en (English), zh-CN (简体中文), or vi (Tiếng Việt). Target: the person's name. Their open tabs load again in it.",
            owner: true,
            target: "person",
            read: (target) => person(target).language ?? "auto",
            choices: () => ["auto", "en", "zh-CN", "vi"],
            apply: (_user, value, target) => app.setLanguage(person(target), value.trim()),
        },
        // Appearance options that follow a person on every device (PP-345).
        {
            id: "appearance.quoteReply",
            area: "appearance",
            title: "Reply to a passage, for one person",
            help: "on or off. On: selecting words in one of Pi's replies shows a Reply button that quotes them in their next message (Appearance › Conversation). Target: the person's name. Their open tabs follow.",
            owner: true,
            target: "person",
            read: (target) => (app.appearanceOf(person(target)).quoteReply ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (_user, value, target) => app.setAppearance(person(target), "quoteReply", onOff(value)),
        },
        // ─── Notifications and dictation (PP-235: what a Getting started guide sets up) ───
        // The progress board on the phone (PP-283): the notification's rows, the floating bubble, hidden when idle.
        ...([
            ["notification", "notifications.progress", "Progress in the pi notification", "on: the always-on pi notification lists the sessions at work and waiting, each with what it does now; off: it only says pi runs."],
            ["bubble", "notifications.bubble", "Floating board over other apps", "on: a pi bubble over other apps with how many sessions work and a badge when one waits; a tap opens the board. Android asks the owner once for Display over other apps (on the phone itself)."],
            ["hideIdle", "notifications.bubbleHide", "Hide the floating board when nothing runs", "on: the bubble hides a minute after the last run ends (not while a finished session waits to be seen, its blue count), and comes back when one starts."],
        ] as const).map(([part, id, title, help]): Setting => ({
            id,
            area: "notifications",
            title,
            help,
            owner: true,
            read: () => (app.config.progressBoard[part] ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => {
                const wanted = value.trim();

                if (wanted !== "on" && wanted !== "off") {
                    throw new HttpError(400, `${title} is on or off.`);
                }

                return app.setProgressBoard(user, part, wanted === "on");
            },
        })),
        {
            id: "notifications.bubbleOpacity",
            area: "notifications",
            title: "Floating panel opacity",
            help: "How solid the floating board's panel is, in percent: 100 is solid; lower lets the app under it show through, the whole panel with its text. 50 to 100, in steps of 5. The bubble itself stays solid.",
            owner: true,
            read: () => String(app.config.progressBoard.opacity),
            choices: () => Array.from({ length: 11 }, (_, index) => String(50 + index * 5)),
            apply: (user, value) => {
                const wanted = Number(value.trim().replace(/%$/, ""));

                return app.setProgressBoard(user, "opacity", wanted);
            },
        },
        {
            id: "notifications.device",
            area: "notifications",
            title: "Notifications on a browser or device (web push)",
            help: "on or off, for the device named as the target (as Menu › Notifications lists them). Off forgets that device. On is turned on only on the device itself, with a tap: show the person Menu › Notifications there (show_screen notifications). The pi-phone app has its own notifications (Android's settings).",
            owner: true,
            target: "device",
            read: (target) => {
                const found = app.webPush.list().find((each) => each.name === (target ?? "").trim());

                return found === undefined ? "off" : found.lastError === undefined ? "on" : `on (the last one did not go: ${found.lastError})`;
            },
            choices: () => ["on", "off"],
            apply: (_user, value, target) => {
                const wanted = value.trim();

                if (wanted !== "on" && wanted !== "off") {
                    throw new HttpError(400, "Notifications are on or off.");
                }

                const found = app.webPush.list().find((each) => each.name === (target ?? "").trim());

                if (wanted === "on") {
                    if (found === undefined) {
                        throw new HttpError(400, "Notifications turn on only on the device itself, with a tap: Menu › Notifications there.");
                    }

                    return;
                }

                if (found === undefined) {
                    throw new HttpError(404, `No device gets notifications as ${target ?? ""}. Devices: ${app.webPush.list().map((each) => each.name).join(", ") || "none"}.`);
                }

                app.webPush.remove(found.id);
            },
        },
        {
            id: "dictation.language",
            area: "dictation",
            title: "The language dictation listens for, on every device of one person",
            help: "A language tag (vi-VN, en-US, zh-CN, …), or auto for each device's own language. Target: the person's name. The owner's is voice.language (one setting for Voice and dictation; Menu › Dictation sets it).",
            owner: true,
            target: "person",
            read: (target) => (person(target).role === "owner" ? `voice.language: ${app.config.voice.language}` : (person(target).dictation ?? "auto")),
            apply: (_user, value, target) => {
                if (person(target).role === "owner") {
                    throw new HttpError(400, "The owner's dictation language is voice.language: one setting for Voice and dictation.");
                }

                return app.setDictationLanguage(person(target), value.trim());
            },
        },
        // Kept with the person's appearance options (`User.appearance`): their tabs follow, on every device (PP-384).
        {
            id: "dictation.micButton",
            area: "dictation",
            title: "The mic button in the message box, for one person",
            help: "off (the default) or on. On shows the dictation mic beside Send on all their devices; off leaves its room to the message box's buttons, and Alt+V still dictates. Target: the person's name. Menu › Dictation sets it too.",
            owner: true,
            target: "person",
            read: (target) => (app.appearanceOf(person(target)).micButton ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (_user, value, target) => app.setAppearance(person(target), "micButton", onOff(value)),
        },
        // ─── Onboarding (PP-234) ───
        {
            id: "onboarding.welcome",
            area: "onboarding",
            title: "The first-run welcome (language, a model, the phone's permissions)",
            help: "show (it opens again the next time the app opens, and in the open tabs now), done, or skipped. Only the owner has it.",
            owner: true,
            read: () => app.welcomeOf(owner()),
            choices: () => ["show", "done", "skipped"],
            apply: (user, value) => app.setWelcome(user, value.trim()),
        },
        {
            id: "onboarding.whatsNew",
            area: "onboarding",
            title: "The What's new card of the newest big release (home screen and session list)",
            help: "show (the card comes back), or seen (dismissed). The card opens the Getting started session's What's new topic.",
            owner: true,
            read: () => {
                const card = app.whatsNewFor(owner());

                return card === undefined ? "seen" : `show (${card.version}: ${card.title})`;
            },
            choices: () => ["show", "seen"],
            apply: (user, value) => app.setWhatsNew(user, value.trim()),
        },
        // ─── Themes ───
        {
            id: "themes.default",
            area: "themes",
            title: "Theme and colors browsers start with",
            help: 'Until each person picks their own: "themeId colorsId" (colors may end in @dark or @light), or none for the app\'s own.',
            owner: true,
            read: () => (app.config.themeDefault === undefined ? "none (the app's own)" : `${app.config.themeDefault.look} ${app.config.themeDefault.colors}`),
            choices: () => app.themes.list().filter((theme) => theme.usable).map((theme) => theme.id),
            apply: (user, value) => {
                if (NONE.test(value.trim())) {
                    return app.setThemeDefault(user, null);
                }

                const [look, colors] = value.trim().split(/\s+/);

                return app.setThemeDefault(user, { look, colors: colors ?? look });
            },
        },
        // ─── Design: the Design & video extension's, while it is on (PP-247) ───
        ...(app.loader.enabled(DESIGN_MODULE)
            ? [
                  {
                      id: "design.default",
                      area: "design",
                      title: "Design system Pi designs with",
                      help: "A design system's id (the design-system skill lists them: OpenDesign's and the person's own), used for pages, artifacts and Office files unless asked otherwise; or none.",
                      owner: true,
                      read: () => app.config.designSystem ?? "none",
                      apply: (user: User, value: string) => app.setDesignSystem(user, NONE.test(value.trim()) ? null : value.trim()),
                  } satisfies Setting,
              ]
            : []),
        // ─── People and access ───
        // A person's profile picture (PP-353): what the name sheet's Add photo does, for Pi.
        {
            id: "people.photo",
            area: "people",
            title: "A person's profile picture",
            help: "The path of a PNG, JPEG, WebP, or GIF file on this phone (absolute or ~/…), 512 KB at most (shrink a bigger one with the media tool first; a square of about 192 px is best), or none to take it away. Target: the person's name. Everyone's lists show it at once.",
            owner: true,
            target: "person",
            read: (target) => {
                const found = person(target);

                return found.avatar === undefined ? "none" : `set ${new Date(found.avatar).toISOString()}`;
            },
            apply: (_user, value, target) => {
                const found = person(target);

                if (NONE.test(value.trim())) {
                    return app.setAvatar(found, undefined);
                }

                const path = expandHome(value.trim());

                if (!isAbsolute(path) || !existsSync(path) || !statSync(path).isFile()) {
                    throw new HttpError(400, `There is no file ${value.trim()}: give the absolute path of a picture on this phone.`);
                }

                if (statSync(path).size > MAX_AVATAR) {
                    throw new HttpError(413, "A picture is 512 KB at most: make it smaller first");
                }

                return app.setAvatar(found, readFileSync(path));
            },
        },
        {
            id: "people.role",
            area: "people",
            title: "What an invited person may do",
            help: "guest (can steer the sessions shared with them) or viewer (only reads). Target: the person's name.",
            owner: true,
            target: "person",
            read: (target) => person(target).role,
            choices: () => ["guest", "viewer"],
            apply: (user, value, target) => app.setAccess(user, person(target).id, { role: value.trim() }),
        },
        {
            id: "people.sessions",
            area: "people",
            title: "Sessions an invited person may open",
            help: "all, or session numbers, comma-separated. Target: the person's name.",
            owner: true,
            target: "person",
            read: (target) => person(target).sessions?.join(", ") ?? "all",
            apply: (user, value, target) =>
                app.setAccess(user, person(target).id, {
                    sessions: /^all$/i.test(value.trim())
                        ? null
                        : value
                              .split(",")
                              .map((each) => each.trim().replace(/^#/, ""))
                              .filter(Boolean),
                }),
        },
        {
            id: "access.tailscale",
            area: "people",
            title: "Serve other devices over Tailscale",
            help: "on or off: your laptop's browser and invited people reach the app through your tailnet.",
            owner: true,
            read: () => (app.config.tailscale ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: async (_user, value) => {
                if (app.tailnet === undefined) {
                    throw new HttpError(503, "This server is not serving the network.");
                }

                app.config.tailscale = onOff(value);
                await app.tailnet.set(app.config.tailscale);
            },
        },
        // ─── Phone ───
        {
            id: "phone.claudeCodeBilling",
            area: "phone",
            title: "Bill Anthropic sign-ins as Claude Code",
            help: "on or off: requests on an Anthropic subscription sign-in are sent as Claude Code's.",
            owner: true,
            read: () => (app.phoneSettings.current().claudeCodeBilling.enabled ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (_user, value) => {
                app.phoneSettings.update({ enabled: onOff(value) });
            },
        },
        {
            id: "phone.claudeCodeVersion",
            area: "phone",
            title: "Claude Code version the billing patch sends",
            help: "A version like 2.1.322, not older.",
            owner: true,
            read: () => app.phoneSettings.current().claudeCodeBilling.version,
            apply: (_user, value) => {
                if (!/^\d+\.\d+\.\d+$/.test(value.trim())) {
                    throw new HttpError(400, "A version is three numbers, like 2.1.322.");
                }

                if (isBelowClaudeCodeVersion(value.trim())) {
                    throw new HttpError(400, "Anthropic refuses newer models to Claude Code versions older than 2.1.322.");
                }

                app.phoneSettings.update({ version: value.trim() });
            },
        },
        // ─── The phone's assistant (PP-146) ───
        {
            id: "assistant.opens",
            area: "assistant",
            title: "Where the side key's assistant sends your words",
            help: "last (the last session you were in), new (a new session in assistant.folder), or session (always assistant.session).",
            owner: true,
            read: () => app.config.assistant.opens,
            choices: () => ["last", "new", "session"],
            apply: (user, value) => app.setAssistant(user, { opens: value.trim().toLowerCase() }),
        },
        {
            id: "assistant.folder",
            area: "assistant",
            title: "Folder of the assistant's new sessions",
            help: "A folder on this phone, or none for the app's default folder. Used when assistant.opens is new.",
            owner: true,
            read: () => app.config.assistant.folder ?? `none (the default folder, ${app.defaultCwd})`,
            apply: (user, value) => app.setAssistant(user, { folder: NONE.test(value.trim()) ? null : value.trim() }),
        },
        {
            id: "assistant.session",
            area: "assistant",
            title: "The session the assistant always sends to",
            help: "A session's number (from the sessions tool). Used when assistant.opens is session.",
            owner: true,
            read: () => (app.config.assistant.session === null ? "none" : String(app.config.assistant.session)),
            apply: async (user, value) => {
                const id = count(value.replace(/^#/, ""), "The session");

                if (id !== null) {
                    app.requireSee(user, id as ConversationId);
                }

                await app.setAssistant(user, { session: id, ...(id === null && app.config.assistant.opens === "session" ? { opens: "last" } : {}) });
            },
        },
        {
            id: "assistant.send",
            area: "assistant",
            title: "When you stop speaking to the assistant",
            help: "tap (the words wait for Send) or auto (they go by themselves after 3 seconds, unless you tap them).",
            owner: true,
            read: () => app.config.assistant.send,
            choices: () => ["tap", "auto"],
            apply: (user, value) => app.setAssistant(user, { send: value.trim().toLowerCase() }),
        },
        {
            id: "assistant.from",
            area: "assistant",
            title: "The assistant notes the app you were in",
            help: "on or off: a message from the side key starts with the app that was in front (its name only), so Pi can offer phone control for it.",
            owner: true,
            read: () => (app.config.assistant.from ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setAssistant(user, { from: onOff(value) }),
        },
        {
            id: "assistant.talk",
            area: "assistant",
            title: "What the side key's sheet does when it opens",
            help: "dictate (it listens for a message) or call (a voice call with the session's Pi, which moves to the app when the sheet goes; needs the ChatGPT sign-in, Settings › Voice).",
            owner: true,
            read: () => app.config.assistant.talk,
            choices: () => ["dictate", "call"],
            apply: (user, value) => app.setAssistant(user, { talk: value.trim().toLowerCase() }),
        },
        // ─── Voice with the ChatGPT sign-in (PP-185) ───
        {
            id: "voice.model",
            area: "voice",
            title: "Live model of voice calls",
            help: "A live model's id the ChatGPT sign-in has, checked with OpenAI before it is kept (gpt-realtime-2, gpt-realtime-mini; gpt-live-1.1-codex is Codex's own voice on ChatGPT's private endpoint).",
            owner: true,
            read: () => app.config.voice.model,
            choices: () => (app.config.voiceCheck?.live ?? []).map((each) => each.id),
            apply: (user, value) => app.setVoice(user, { model: value.trim() }),
        },
        {
            id: "voice.dictationModel",
            area: "voice",
            title: "Model that writes down what you say",
            help: "A transcription model the ChatGPT sign-in has (gpt-4o-transcribe, gpt-4o-mini-transcribe, whisper-1), checked with OpenAI: used in calls and by the Codex dictation engine.",
            owner: true,
            read: () => app.config.voice.dictationModel,
            choices: () => [...(app.config.voiceCheck?.dictation ?? [])],
            apply: (user, value) => app.setVoice(user, { dictationModel: value.trim() }),
        },
        {
            id: "voice.engine",
            area: "voice",
            title: "Who listens to the message box's mic",
            help: "android (the phone's recognizer, free), codex (the dictation model, on the ChatGPT sign-in), or antigravity (Google Antigravity's dictation model, on its sign-in; offered only while signed in).",
            owner: true,
            read: () => app.config.voice.engine,
            choices: () => ["android", "codex", ...(app.signedInAccounts(AGY_PROVIDER).length > 0 ? ["antigravity"] : [])],
            apply: (user, value) => app.setVoice(user, { engine: value.trim().toLowerCase() }),
        },
        {
            id: "voice.codexAccount",
            area: "voice",
            title: "ChatGPT account of voice calls and Codex dictation",
            help: "openai-codex (the first ChatGPT account), or one more ChatGPT account's id (openai-codex~work), signed in. Its live and dictation models are checked with OpenAI when it changes. Settings › Voice.",
            owner: true,
            read: () => app.config.voice.codexAccount,
            choices: () => app.signedInAccounts("openai-codex").map((account) => account.id),
            apply: (user, value) => app.setVoice(user, { codexAccount: value.trim() }),
        },
        {
            id: "voice.agyAccount",
            area: "voice",
            title: "Google Antigravity account of its dictation",
            help: "google-antigravity (the first Antigravity account), or one more Antigravity account's id (google-antigravity~work), signed in: the account voice.engine antigravity listens on. Menu › Dictation.",
            owner: true,
            read: () => app.config.voice.agyAccount,
            choices: () => app.signedInAccounts(AGY_PROVIDER).map((account) => account.id),
            apply: (user, value) => app.setVoice(user, { agyAccount: value.trim() }),
        },
        {
            id: "voice.voice",
            area: "voice",
            title: "The voice calls speak with",
            help: "A voice the live model has (marin, cedar, alloy, ash, ballad, coral, echo, sage, shimmer, verse), checked with OpenAI.",
            owner: true,
            read: () => app.config.voice.voice,
            choices: () => [...VOICES],
            apply: (user, value) => app.setVoice(user, { voice: value.trim() }),
        },
        {
            id: "voice.language",
            area: "voice",
            title: "Language voice listens for",
            help: "auto (the language you speak) or a two-letter code the dictation model takes (vi, en), checked with OpenAI.",
            owner: true,
            read: () => app.config.voice.language,
            apply: (user, value) => app.setVoice(user, { language: value.trim() }),
        },
        {
            id: "voice.mode",
            area: "voice",
            title: "Who thinks in voice calls of new sessions",
            help: "work (the voice talks and hands real work to Pi, then speaks Pi's answer), chat (the voice only chats), or think (Pi thinks; voice is speech in and out). A session's own: sessions.voiceMode.",
            owner: true,
            read: () => app.config.voice.mode,
            choices: () => ["work", "chat", "think"],
            apply: (user, value) => app.setVoice(user, { mode: value.trim().toLowerCase() }),
        },
        {
            id: "voice.turns",
            area: "voice",
            title: "How you take turns in a call",
            help: "hands-free (talk any time; talking over the voice stops it), tap (a tap opens the mic for one turn; it mutes itself when you stop talking, so people near you are not heard), or hold (hold the button to talk).",
            owner: true,
            read: () => app.config.voice.turns,
            choices: () => ["hands-free", "tap", "hold"],
            apply: (user, value) => app.setVoice(user, { turns: value.trim().toLowerCase() }),
        },
        {
            id: "voice.progress",
            area: "voice",
            title: "What the voice says while Pi works",
            help: "text (Pi's words as they come) or answer (only Pi's answer).",
            owner: true,
            read: () => app.config.voice.progress,
            choices: () => ["text", "answer"],
            apply: (user, value) => app.setVoice(user, { progress: value.trim().toLowerCase() }),
        },
        {
            id: "voice.cueSeconds",
            area: "voice",
            title: "A tool cue at most every",
            help: "Seconds between short cues on what Pi runs (\"still running the tests\"), 0 for none, up to 600.",
            owner: true,
            read: () => String(app.config.voice.cueSeconds),
            apply: (user, value) => app.setVoice(user, { cueSeconds: Number(value.trim().replace(/\s*s(ec(ond)?s?)?$/i, "")) }),
        },
        {
            id: "voice.reader",
            area: "voice",
            title: "Who reads Pi's answers in \"Pi thinks\"",
            help: "live (the live model reads Pi's text as written) or device (the device's own voice: Android's text-to-speech in the app, the browser's elsewhere; a call does not start where there is none).",
            owner: true,
            read: () => app.config.voice.reader,
            choices: () => ["live", "device"],
            apply: (user, value) => app.setVoice(user, { reader: value.trim().toLowerCase() }),
        },
        {
            id: "voice.noise",
            area: "voice",
            title: "Noise reduction on the mic",
            help: "In calls and Codex dictation: near_field (a phone at your face, or a headset; the default), far_field (a speakerphone, a laptop, a phone on the table), or off.",
            owner: true,
            read: () => app.config.voice.noise,
            choices: () => ["near_field", "far_field", "off"],
            apply: (user, value) => app.setVoice(user, { noise: value.trim().toLowerCase().replace(/[ -]/g, "_") }),
        },
        {
            id: "voice.eagerness",
            area: "voice",
            title: "How readily hands-free takes your turn as ended",
            help: "auto (the default), low (waits longer for you to finish: better in noise), medium, or high (answers soonest).",
            owner: true,
            read: () => app.config.voice.eagerness,
            choices: () => ["auto", "low", "medium", "high"],
            apply: (user, value) => app.setVoice(user, { eagerness: value.trim().toLowerCase() }),
        },
        {
            id: "voice.vad",
            area: "voice",
            title: "What starts and ends your turn in a call",
            help: "semantic (the default: OpenAI's semantic turn detection, by what you say, at voice.eagerness; no loudness threshold) or server (by loudness: voice.vadThreshold and voice.vadSilenceMs; people talking further away do not start a turn). Also used by Codex dictation's turns.",
            owner: true,
            read: () => app.config.voice.vad,
            choices: () => ["semantic", "server"],
            apply: (user, value) => app.setVoice(user, { vad: value.trim().toLowerCase() }),
        },
        {
            id: "voice.words",
            area: "voice",
            title: "Words to listen for",
            help: "A hint the dictation model reads before it writes down what you say, in calls and Codex dictation (OpenAI's transcription prompt): the language you speak, words of other languages you mix in, names of people, projects and tools. Up to 800 characters; none to clear it.",
            owner: true,
            read: () => app.config.voice.words || "none",
            apply: (user, value) => app.setVoice(user, { words: value.trim() === "none" ? "" : value.trim() }),
        },
        {
            id: "voice.wordsSessions",
            area: "voice",
            title: "Add the session's names to the words to listen for",
            help: "on (the default): the session's title and folder, and the eight sessions used last; off: only voice.words.",
            owner: true,
            read: () => (app.config.voice.wordsSessions ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setVoice(user, { wordsSessions: value.trim() === "on" }),
        },
        {
            id: "voice.vadThreshold",
            area: "voice",
            title: "By loudness: how loud you must be",
            help: "0 to 1, 0.7 by default (OpenAI's own default is 0.5): higher needs louder, closer speech to start a turn. Used when voice.vad is server.",
            owner: true,
            read: () => String(app.config.voice.vadThreshold),
            apply: (user, value) => app.setVoice(user, { vadThreshold: value.trim() === "" ? Number.NaN : Number(value.trim()) }),
        },
        {
            id: "voice.vadSilenceMs",
            area: "voice",
            title: "By loudness: the pause before it answers",
            help: "Milliseconds of silence that end your turn, 200 to 3000, 500 by default. Used when voice.vad is server.",
            owner: true,
            read: () => String(app.config.voice.vadSilenceMs),
            apply: (user, value) => app.setVoice(user, { vadSilenceMs: Number(value.trim().replace(/\s*ms$/i, "")) }),
        },
        {
            id: "voice.autoMuteSeconds",
            area: "voice",
            title: "Hands-free: mute the mic after a quiet spell",
            help: "Seconds after the voice finished answering (or the mic was turned on) with nothing said before the mic mutes itself, 0 for never (the default), up to 600. Mute or a mute key turns it on again.",
            owner: true,
            read: () => String(app.config.voice.autoMuteSeconds),
            apply: (user, value) => app.setVoice(user, { autoMuteSeconds: Number(value.trim().replace(/\s*s(ec(ond)?s?)?$/i, "")) }),
        },
        {
            id: "voice.muteKey",
            area: "voice",
            title: "A key that turns the mic off and on in a call",
            help: "headset (a Bluetooth or wired headset's button; the default), volume (the volume keys, while pi-phone or its assistant sheet is in front: they then do not change the volume), both, or off.",
            owner: true,
            read: () => app.config.voice.muteKey,
            choices: () => ["off", "headset", "volume", "both"],
            apply: (user, value) => app.setVoice(user, { muteKey: value.trim().toLowerCase() }),
        },
        {
            id: "voice.proximityMute",
            area: "voice",
            title: "Mute the mic unless the phone is at your ear",
            help: "on or off (the default): in a call in the Android app, the mic is off while the proximity sensor sees nothing near or the phone lies face down, and on again at your ear. Not for speakerphone calls.",
            owner: true,
            read: () => (app.config.voice.proximityMute ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setVoice(user, { proximityMute: onOff(value) }),
        },
        {
            id: "voice.dailyLimit",
            area: "voice",
            title: "Minutes of voice a day",
            help: "Calls and Codex dictation together, 1 to 1440 minutes, or none (the default). Minutes used are in Spend.",
            owner: true,
            read: () => (app.config.voice.dailyLimit === null ? "none" : String(app.config.voice.dailyLimit)),
            apply: (user, value) => app.setVoice(user, { dailyLimit: count(value.replace(/\s*min(ute)?s?$/i, ""), "The limit") }),
        },
        {
            id: "sessions.voiceMode",
            area: "sessions",
            title: "Who thinks in one session's voice calls",
            help: "work, chat, think, or inherit (Settings › Voice's mode for new sessions). Target: the session's number.",
            owner: false,
            target: "session",
            read: (target) => {
                const own = app.sessionMeta(session(target))?.voiceMode;

                return own === undefined ? `inherit (${app.config.voice.mode})` : own;
            },
            choices: () => ["work", "chat", "think", "inherit"],
            apply: (user, value, target) => app.setSessionVoiceMode(session(target), user, value.trim().toLowerCase()),
        },
        // ─── One session ───
        {
            id: "sessions.model",
            area: "sessions",
            title: "A session's model",
            help: '"provider/modelId level" (level optional). Target: the session\'s number.',
            owner: false,
            target: "session",
            read: async (target) => {
                const state = await app.agentState(session(target));

                return state?.model === undefined ? "(not set)" : `${state.model.provider}/${state.model.modelId} ${state.thinkingLevel ?? "off"}`;
            },
            apply: (user, value, target) => {
                const [spec = "", level] = value.trim().split(/\s+/);
                const slash = spec.indexOf("/");

                if (slash <= 0) {
                    throw new HttpError(400, 'Give the model as provider/modelId, like "anthropic/claude-opus-5-5 high".');
                }

                return app.commands.configure(session(target), user, {
                    model: { provider: spec.slice(0, slash), modelId: spec.slice(slash + 1) },
                    ...(level === undefined ? {} : { thinkingLevel: level }),
                });
            },
        },
        {
            id: "sessions.instructions",
            area: "sessions",
            title: "A session's instructions for Pi",
            help: "Text Pi reads in that session's every prompt, or none. Target: the session's number.",
            owner: false,
            target: "session",
            read: async (target) => (await app.agentState(session(target)))?.instructions ?? "none",
            apply: (user, value, target) => app.commands.setInstructions(session(target), user, NONE.test(value.trim()) ? "" : value),
        },
        {
            id: "sessions.systemPrompt",
            area: "sessions",
            title: "A session's own system prompt",
            help: 'Replaces Pi\'s prompt in that session and its subagents: "base: <text>" (Pi\'s own part; the safety rules, tool guides, AGENTS.md and skills stay), "full: <text>" (the whole prompt), "saved:<name>" (a copy of one of the owner\'s saved prompts, system_prompt_list), or none (Pi\'s own again; the session keeps its copy). No length limit. The card shows the whole text and the change. Target: the session\'s number.',
            owner: true,
            target: "session",
            read: async (target) => overrideSummary(await ownSystemPrompt(session(target))),
            card: async (value, target) => {
                const id = session(target);
                const name = savedName(value);
                // A saved prompt (PP-661): the session gets a copy of it as it is now.
                const saved = name === undefined ? undefined : app.savedPrompts.get(owner().id, name);
                const after = saved === undefined ? parseOverride(value) : { mode: saved.mode, text: saved.text };

                if (after !== null && after.text.trim() === "") {
                    throw new HttpError(400, "Give the system prompt's text, or none to clear it.");
                }

                const before = await ownSystemPrompt(id);
                const shown = (override: SystemPromptOverride | null) => (override === null ? "" : `${override.mode}:\n${override.text}\n`);
                const from = saved === undefined ? "" : ` (saved prompt ${saved.name}, version ${saved.version})`;

                return {
                    subject: `Change the system prompt of session ${String(id)}: ${overrideSummary(before)} → ${overrideSummary(after)}${from}`,
                    form: {
                        type: "system-prompt",
                        session: Number(id),
                        ...(app.sessionMeta(id)?.title === undefined ? {} : { title: app.sessionMeta(id)!.title! }),
                        ...(saved === undefined ? {} : { saved: { name: saved.name, version: saved.version } }),
                        before,
                        after,
                        diff: before === null ? "" : generateUnifiedPatch("system prompt", shown(before), shown(after), 3),
                    },
                };
            },
            apply: async (user, value, target) => {
                const name = savedName(value);

                if (name !== undefined) {
                    await app.commands.useSavedPrompt(session(target), user, name);

                    return;
                }

                // A text written here is the session's own, not a saved prompt's copy.
                const override = parseOverride(value);

                await app.commands.setSystemPrompt(session(target), user, override, override === null ? undefined : null);
            },
        },
        {
            id: "sessions.trust",
            area: "sessions",
            title: "Whether Pi trusts a session's project (its own skills)",
            help: "trust, trust-parent (the folder above too), or distrust. Target: the session's number.",
            owner: true,
            target: "session",
            read: () => "(see the session's trust card)",
            choices: () => ["trust", "trust-parent", "distrust"],
            apply: (user, value, target) => {
                const choice = value.trim();

                if (choice !== "trust" && choice !== "trust-parent" && choice !== "distrust") {
                    throw new HttpError(400, "trust, trust-parent, or distrust.");
                }

                app.setProjectTrust(session(target), user, choice);
            },
        },
        {
            id: "sessions.ownSendLimit",
            area: "sessions",
            title: "One session's limit on messages to other sessions, an hour",
            help: "A whole number from 1 to 10000, none, or inherit (every session's). Target: the session's number.",
            owner: true,
            target: "session",
            read: (target) => {
                const own = app.sessionMeta(session(target))?.sendLimit;

                return own === undefined ? "inherit" : String(own ?? "none");
            },
            apply: (user, value, target) =>
                app.setSendLimit(session(target), user, /^inherit$/i.test(value.trim()) ? "inherit" : count(value, "The limit")),
        },
        // ─── Secrets: their settings (a value is typed by the person: secret_request) ───
        {
            id: "secrets.redact",
            area: "secrets",
            title: "Hide secret values in output",
            help: "on (the default: a value in output shows as [secret NAME]) or off (values show as they are). For every session without its own (sessions.redactSecrets). Off hides no saved value; keys found by their shape stay hidden, and every other guard stays.",
            owner: true,
            read: () => (app.config.redactSecrets ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (user, value) => app.setRedactSecrets(user, onOff(value)),
        },
        {
            id: "sessions.redactSecrets",
            area: "sessions",
            title: "Hide secret values in one session's output",
            help: "on, off, or inherit (secrets.redact, the setting for all). Its subagents follow it. Target: the session's number.",
            owner: true,
            target: "session",
            read: (target) => {
                const own = app.sessionMeta(app.rootOf(session(target)))?.redactSecrets;

                return own === undefined ? `inherit (${app.config.redactSecrets ? "on" : "off"})` : own ? "on" : "off";
            },
            choices: () => ["on", "off", "inherit"],
            apply: (user, value, target) =>
                app.setSessionRedactSecrets(app.rootOf(session(target)), user, /^inherit$/i.test(value.trim()) ? "inherit" : onOff(value)),
        },
        {
            id: "secrets.ask",
            area: "secrets",
            title: "A secret's uses wait for a person",
            help: "on (each call that uses it asks first) or off. Target: the secret's name.",
            owner: true,
            target: "secret",
            read: (target) => (secret(target).ask ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (_user, value, target) => {
                app.secrets.set(secret(target).name, { ask: onOff(value) });
            },
        },
        {
            id: "secrets.description",
            area: "secrets",
            title: "What a secret is for",
            help: "Its description, as the list shows it. Target: the secret's name.",
            owner: true,
            target: "secret",
            read: (target) => secret(target).description,
            apply: (_user, value, target) => {
                app.secrets.set(secret(target).name, { description: value.trim() });
            },
        },
        {
            id: "secrets.machines",
            area: "secrets",
            title: "Sessions on machines may use a secret",
            help: "on or off. Target: the secret's name.",
            owner: true,
            target: "secret",
            read: (target) => (secret(target).machines ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (_user, value, target) => {
                app.secrets.set(secret(target).name, { machines: onOff(value) });
            },
        },
        // ─── MCP servers (PP-528) ───
        {
            id: "mcp.enabled",
            area: "mcp",
            title: "An MCP server is on",
            help: "on or off. Target: the server. An entry changed since approved: set_mcp_server (its card shows it).",
            owner: true,
            target: "mcp-server",
            read: (target) => (mcpServer(target).enabled ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: (_user, value, target) => {
                const server = mcpServer(target);
                const on = onOff(value);

                // This card shows the value, not the entry: an entry changed elsewhere is approved on its own card.
                if (on && !server.approved) {
                    throw new HttpError(400, `${server.name} changed since it was approved: turn it on with set_mcp_server (action enable), whose card shows the entry.`);
                }

                app.mcpPage.enable(server.name, on);
            },
        },
        // ─── Machines and keys ───
        // A command that prints nothing for so long is stopped (PP-569, `deadline.ts`).
        {
            id: "machines.commandQuiet",
            area: "machines",
            title: "Stop a command that prints nothing for",
            help: `Minutes a command of Pi's (bash, here or on a machine) may print nothing before it is stopped with the processes it started, as timed out: ${QUIET_CHOICES.filter((each) => each > 0).join(", ")} (default ${DEFAULT_QUIET_MINUTES}), or off. A call that gives its own timeout keeps it. Menu › Machines.`,
            owner: true,
            read: () => (app.config.commandQuietMinutes === 0 ? "off" : `${app.config.commandQuietMinutes} minutes`),
            choices: () => ["off", ...QUIET_CHOICES.filter((each) => each > 0).map(String)],
            apply: (user, value) => {
                const word = value.trim().toLowerCase();
                const minutes = NONE.test(word) || word === "never" ? 0 : /^(\d+)\s*(m|min|minutes?)?$/.exec(word)?.[1];

                if (minutes === undefined) {
                    throw new HttpError(400, `Give the minutes (${QUIET_CHOICES.filter((each) => each > 0).join(", ")}) or off.`);
                }

                return app.setCommandQuietMinutes(user, Number(minutes));
            },
        },
        {
            id: "machines.name",
            area: "machines",
            title: "A machine's name",
            help: "The name sessions, the folder picker, and pi-ssh use. Target: the machine's name or id.",
            owner: true,
            target: "machine",
            read: (target) => machine(target).name,
            apply: async (_user, value, target) => {
                await app.machines.edit(machine(target).id, { name: value.trim() });
            },
        },
        {
            id: "machines.askRun",
            area: "machines",
            title: "Pi asks before each command on a machine",
            help: "on: each machine_run command there waits for a person to allow it on a card that shows it; off (the default): it runs as bash on the phone does. Target: the machine's name or id.",
            owner: true,
            target: "machine",
            read: (target) => (machine(target).askRun === true ? "on" : "off"),
            choices: () => ["on", "off"],
            apply: async (_user, value, target) => {
                await app.machines.edit(machine(target).id, { askRun: onOff(value) });
            },
        },
        {
            id: "sshKeys.name",
            area: "machines",
            title: "An SSH key's name",
            help: "Target: the key's id (settings lists the keys under Targets).",
            owner: true,
            target: "ssh-key",
            read: async (target) => (await app.sshKeys.list()).find((key) => key.id === target)?.name ?? `(no key ${target ?? ""})`,
            apply: (_user, value, target) => app.sshKeys.rename(target ?? "", value.trim()),
        },
        // ─── Extensions: one setting each ───
        ...app.loader.list().map(
            (module): Setting => ({
                id: `extensions.${module.file}`,
                area: "extensions",
                title: `Extension: ${module.title}`,
                help: `${module.source === "drop-in" ? "A drop-in (the owner's, in the data folder's extensions). " : module.source === "bundled" ? "A drop-in that comes with pi-phone (off until turned on; updated with the app). " : ""}${module.summary} on or off${module.required ? " (required: it stays on)" : ""}.${module.error === undefined ? "" : ` ${module.refused === undefined ? "It failed to load" : "It is refused"}: ${module.error}`}`,
                owner: true,
                // Read now, not from the list the settings were made from: after a change it says the new state.
                read: () => (app.loader.list().find((each) => each.file === module.file)?.enabled ? "on" : "off"),
                choices: () => ["on", "off"],
                apply: (user, value) => app.setExtensionEnabled(user, module.file, onOff(value)),
            }),
        ),
    ];

    const actions: AppAction[] = [
        // ─── Web account providers (PP-632), while webauth.providers is on ───
        {
            id: "webauth.signIn",
            area: "webauth",
            title: "Sign a web account in",
            help: "Open a site's sign-in page (site: gemini) in a session's Browser panel, in the site's own Chrome on webauth.machine. The owner signs in there himself (Take over; the password and second step go to the page only, never to Pi or a card); then webauth.signInDone. Pi's browser tools keep using the session's own browser meanwhile.",
            owner: true,
            args: { site: "gemini", session: "The number of the session whose Browser panel shows the sign-in (this session's)" },
            describe: (args) => `Open ${args.site ?? ""}'s sign-in page in session ${args.session ?? ""}'s Browser panel, for you to sign in there`,
            run: (user, args) => app.webauthSignIn(user, args.site ?? "", Number(args.session)),
        },
        {
            id: "webauth.signInDone",
            area: "webauth",
            title: "Finish a web account's sign-in",
            help: "Check whether the site's profile is signed in now; signed in, its sign-in tab closes and the profile keeps it; not, it stays open.",
            owner: true,
            args: { site: "gemini" },
            describe: (args) => `Check ${args.site ?? ""}'s sign-in and close its tab`,
            run: (user, args) => app.webauthSignInDone(user, args.site ?? ""),
        },
        {
            id: "webauth.status",
            area: "webauth",
            title: "Web accounts' state",
            help: "Whether each web account is signed in (its page is loaded again to see), its requests today against webauth.dailyLimit, and a rest after a 429.",
            owner: true,
            args: {},
            describe: () => "Check each web account's sign-in and today's requests",
            run: (user) => app.webauthStatus(user),
        },
        {
            id: "webauth.forget",
            area: "webauth",
            title: "Remove a web account's profile",
            help: "Stop the site's Chrome and delete its profile (~/.pi/mobile/webauth/<site>) on webauth.machine: it is signed out there, and a new sign-in starts from nothing.",
            owner: true,
            args: { site: "gemini" },
            describe: (args) => `Delete ${args.site ?? ""}'s web account profile (signed out) on the web accounts' machine`,
            run: (user, args) => app.webauthForget(user, args.site ?? ""),
        },
        // ─── Muse for media (PP-667), while muse.enabled is on ───
        {
            id: "muse.signIn",
            area: "muse",
            title: "Sign Muse in",
            help: "With muse.email and muse.otpSecret set: Pi types the email in Muse's page and the 6-digit code from the OTP inbox (it goes from the inbox to the page; nobody sees it). Without the inbox: Muse's sign-in page opens in a session's Browser panel (session), for the owner to sign in there; then muse.signInDone.",
            owner: true,
            args: { session: "Only without the OTP inbox: the session whose Browser panel shows the sign-in (this session's)" },
            describe: (args) => (args.session === undefined || args.session === "" ? "Sign Muse in with its email and the code from the OTP inbox" : `Sign Muse in: by itself with the OTP inbox, else its page in session ${args.session}'s Browser panel`),
            run: (user, args) => app.museSignIn(user, args.session === undefined || args.session === "" ? undefined : Number(args.session)),
        },
        {
            id: "muse.signInDone",
            area: "muse",
            title: "Finish Muse's sign-in in the Browser panel",
            help: "Check whether Muse's profile is signed in now; signed in, its sign-in tab closes and the profile keeps it.",
            owner: true,
            args: {},
            describe: () => "Check Muse's sign-in and close its tab",
            run: (user) => app.museSignInDone(user),
        },
        {
            id: "muse.status",
            area: "muse",
            title: "Muse's state",
            help: "Whether Muse is signed in (its page loaded again: the relay starts if it must), the relay's state and when it stops by itself.",
            owner: true,
            args: {},
            describe: () => "Check Muse's sign-in and its relay",
            run: (user) => app.museStatus(user),
        },
        {
            id: "muse.relayStop",
            area: "muse",
            title: "Stop Muse's relay now",
            help: "Stop the relay VM (muse.relay) now, by gcloud on muse.relayMachine, instead of when its idle time is up. Not while a Muse request uses it.",
            owner: true,
            args: {},
            describe: () => "Stop Muse's relay VM now",
            run: (user) => app.museRelayStop(user),
        },
        {
            id: "extensions.reload",
            area: "extensions",
            title: "Reload an extension",
            help: "Load an extension module's code again (after its file changed).",
            owner: true,
            args: { file: "The module's file, as settings lists it (extensions.<file>)" },
            describe: (args) => `Reload the extension ${args.file ?? ""}`,
            run: async (_user, args) => {
                await app.reloadExtension(args.file ?? "");

                return `Reloaded ${args.file}.`;
            },
        },
        {
            id: "extensions.remove",
            area: "extensions",
            title: "Remove a drop-in",
            help: "Turn a drop-in off and delete its files from the drop-in folder: <name>.ts, <name>.js and its folder <name>/. Its data in extension-data/<name>/ stays, unless data is on. Built-in extensions are not removed: turn them off instead.",
            owner: true,
            args: {
                file: "The drop-in's file, like water.ts (settings area extensions lists them)",
                data: "on to delete its data in extension-data/<name>/ too; off (the default) keeps it",
            },
            optional: ["data"],
            describe: (args) => {
                const file = (args.file ?? "").trim();
                const data = (args.data ?? "").trim() !== "" && onOff(args.data ?? "");

                return `Remove the drop-in ${file}: switch it off and delete its files${data ? ", and its data in extension-data" : "; its data in extension-data stays"}`;
            },
            run: async (user, args) => {
                const data = (args.data ?? "").trim() !== "" && onOff(args.data ?? "");
                const done = await app.removeDropIn(user, args.file ?? "", { data });
                const said = done.data.kept
                    ? ` Its data is kept in ${done.data.folder}: extensions.remove with data on deletes it.`
                    : data && done.data.existed
                      ? ` Its data in ${done.data.folder} was deleted too.`
                      : " It had no data in extension-data.";

                return `Removed ${done.file}: ${done.removed.join(", ") || "no files were left"}.${said}`;
            },
        },
        {
            id: "mcp.reconnect",
            area: "mcp",
            title: "Reconnect an MCP server",
            help: "Stop it and forget its failures: the next call starts it.",
            owner: true,
            args: { name: "The server's name" },
            describe: (args) => `Reconnect the MCP server ${args.name ?? ""}`,
            run: async (_user, args) => {
                await app.mcpPage.reconnect(mcpServer(args.name).name);

                return `Reconnected ${args.name}: the next call starts it.`;
            },
        },
        {
            id: "mcp.stop",
            area: "mcp",
            title: "Stop an MCP server",
            help: "Stop its running instances now.",
            owner: true,
            args: { name: "The server's name" },
            describe: (args) => `Stop the MCP server ${args.name ?? ""}`,
            run: async (_user, args) => {
                await app.mcpPage.stop(mcpServer(args.name).name);

                return `Stopped ${args.name}.`;
            },
        },
        {
            id: "mcp.signIn",
            area: "mcp",
            title: "Sign in to an MCP server",
            help: "An HTTP server with oauth: the address the owner opens to sign in (on this phone it completes by itself; elsewhere they paste where the browser ended in Settings › MCP servers).",
            owner: true,
            args: { name: "The server's name" },
            describe: (args) => `Start a sign-in to the MCP server ${args.name ?? ""}`,
            run: async (_user, args) => {
                const started = await app.mcpPage.signIn(mcpServer(args.name).name);

                return started.kind === "authorized" ? `${args.name}: signed in again with its stored sign-in.` : `Ask the owner to open this address and sign in: ${started.authorizationUrl}`;
            },
        },
        {
            id: "mcp.signOut",
            area: "mcp",
            title: "Sign out of an MCP server",
            help: "Forget its OAuth tokens: it signs in again next time.",
            owner: true,
            args: { name: "The server's name" },
            describe: (args) => `Sign out of the MCP server ${args.name ?? ""}`,
            run: async (_user, args) => {
                await app.mcpPage.signOut(mcpServer(args.name).name);

                return `Signed out of ${args.name}.`;
            },
        },
        {
            id: "mcp.test",
            area: "mcp",
            title: "Test an MCP server",
            help: "Start it for a folder and list its tools.",
            owner: true,
            args: { name: "The server's name", folder: "A session's folder" },
            describe: (args) => `Start the MCP server ${args.name ?? ""} for ${args.folder ?? ""} and list its tools`,
            run: async (_user, args) => {
                const result = await app.mcpPage.test(mcpServer(args.name).name, args.folder);

                // The tools' names are the server's text: only the characters a tool's name has (MCP's A-Z, a-z, 0-9, _, - and .), cut.
                // The error is the app's words (`failureWords`): a server's own stays in the owner's log.
                const names = result.ok ? result.tools.map((tool) => tool.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64)) : [];

                return result.ok ? `${args.name}: ${names.length} tools in ${(result.ms / 1000).toFixed(1)} s: ${names.join(", ")}` : `${args.name} did not answer: ${result.error}`;
            },
        },
        {
            id: "voice.check",
            area: "voice",
            title: "Check the voice models",
            help: "Ask OpenAI which live and dictation models the ChatGPT sign-in has now, and how each live model's calls are set up.",
            owner: true,
            args: {},
            describe: () => "Ask OpenAI which voice models the ChatGPT sign-in has",
            run: async (user) => {
                await app.checkVoice(user);

                return voiceModels(app.config.voiceCheck);
            },
        },
        {
            id: "subagents.retire",
            area: "models",
            title: "Retire a session's idle subagents now",
            help: "However long idle; not one working or with a report on its way. Their conversations are kept.",
            owner: true,
            args: { session: "The session's number" },
            describe: (args) => `Retire the idle subagents of session ${args.session ?? ""}; their conversations are kept`,
            run: async (user, args) => {
                const retired = await app.retireSubagents(user, session(args.session));

                return retired.length === 0 ? "No subagent there was idle." : `Retired ${retired.length}: ${retired.map((each) => each.name).join(", ")}.`;
            },
        },
        {
            id: "models.refresh",
            area: "models",
            title: "Refresh the model lists",
            help: "Ask every signed-in provider for its models again.",
            owner: true,
            args: {},
            describe: () => "Refresh every provider's model list",
            run: async () => {
                await app.providers.modelRefresh.refresh();

                return "Refreshed the providers' model lists.";
            },
        },
    ];

    actions.push(
        {
            id: "machines.installTools",
            area: "machines",
            title: "Install tools on a machine",
            help: "Machine tools (officecli, rg, fd, chrome, ffmpeg, hyperframes, cu-driver, crd), each checked by its SHA-256 before it is kept; rg, fd, chrome and ffmpeg are offered only where the machine has none of its own. hyperframes installs chrome and ffmpeg first. crd is Chrome Remote Desktop's host (Windows x64): Google's current installer, checked by its signature (Google LLC) instead, as its address always gives the newest build; connect it with computer_control setup (crd: connect).",
            owner: true,
            args: { machine: "The machine's name or id", tools: "Tool ids, comma-separated (officecli, rg, fd, chrome, ffmpeg, hyperframes, cu-driver, crd)" },
            describe: (args) => `Install ${args.tools ?? ""} on ${args.machine ?? ""}`,
            run: async (_user, args) => {
                const found = machine(args.machine);
                const done = await app.machineTools.install(
                    found.id,
                    (args.tools ?? "").split(",").map((each) => each.trim()).filter(Boolean),
                );

                return done.results.map((result) => `${result.id}: ${result.ok ? `${result.version} installed` : `not installed: ${result.said}`}`).join("\n");
            },
        },
        {
            id: "machines.remove",
            area: "machines",
            title: "Remove a machine",
            help: "Forget a machine: its sessions stay, marked machine removed, but can no longer run there.",
            owner: true,
            args: { machine: "The machine's name or id" },
            describe: (args) => {
                // The card says what removing it leaves behind (PP-581); a name not found fails when it runs.
                const found = app.machines.list().find((each) => each.id === args.machine || each.name.toLowerCase() === (args.machine ?? "").trim().toLowerCase());
                const left = found === undefined ? 0 : app.sessionsOnMachine(found.id);

                return `Remove the machine ${args.machine ?? ""}${left === 0 ? "" : ` (${left === 1 ? "1 session works" : `${left} sessions work`} there: they stay, marked machine removed, and can no longer run)`}`;
            },
            run: async (_user, args) => {
                const found = machine(args.machine);
                const left = app.sessionsOnMachine(found.id);

                await app.machines.remove(found.id);

                return left === 0
                    ? `Removed ${found.name}.`
                    : `Removed ${found.name}. ${left === 1 ? "1 session worked" : `${left} sessions worked`} there: they stay, marked machine removed, and can no longer run there.`;
            },
        },
        {
            id: "machines.openPort",
            area: "machines",
            title: "Open a machine's port on this phone",
            help: "A dev server there (localhost:5173), at http://127.0.0.1:<port> here, through ssh.",
            owner: true,
            args: { machine: "The machine's name or id", port: "The port on the machine" },
            describe: (args) => `Open port ${args.port ?? ""} of ${args.machine ?? ""} on this phone`,
            run: async (_user, args) => {
                const forward = await app.forwards.open(machine(args.machine).id, Number(args.port));

                return `Port ${forward.remotePort} of ${forward.machine} is at ${forward.url}.`;
            },
        },
        {
            id: "machines.closePort",
            area: "machines",
            title: "Close an opened port",
            help: "Stop forwarding a machine's port here.",
            owner: true,
            args: { machine: "The machine's name or id", port: "The port on the machine" },
            describe: (args) => `Close port ${args.port ?? ""} of ${args.machine ?? ""}`,
            run: async (_user, args) => {
                const id = machine(args.machine).id;
                const open = app.forwards.list().find((each) => each.machineId === id && each.remotePort === Number(args.port));

                if (open === undefined) {
                    throw new HttpError(404, `Port ${args.port ?? ""} of ${args.machine ?? ""} is not open.`);
                }

                app.forwards.close(open.id);

                return `Closed port ${args.port}.`;
            },
        },
        {
            id: "sshKeys.make",
            area: "machines",
            title: "Make an SSH key",
            help: "A new ed25519 key for machines; its private half stays in the app.",
            owner: true,
            args: { name: "Its name" },
            describe: (args) => `Make an SSH key named ${args.name ?? ""}`,
            run: async (_user, args) => {
                const key = await app.sshKeys.generate(args.name);

                return `Made ${key.name} (${key.id}): ${key.publicKey}`;
            },
        },
        {
            id: "sshKeys.delete",
            area: "machines",
            title: "Delete an SSH key",
            help: "For good; refused while a machine uses it.",
            owner: true,
            args: { id: "The key's id" },
            describe: (args) => `Delete the SSH key ${args.id ?? ""}, for good`,
            run: async (_user, args) => {
                const using = app.machines.usingKey(args.id ?? "");

                if (using.length > 0) {
                    throw new HttpError(409, `This key is used by ${using.map((each) => each.name).join(", ")}. Give those machines another key first.`);
                }

                await app.sshKeys.remove(args.id ?? "");

                return `Deleted the key ${args.id}.`;
            },
        },
        {
            id: "folders.star",
            area: "folders",
            title: "Star or unstar a favorite folder",
            help: "Favorites show first in the folder picker.",
            owner: false,
            args: { path: "The folder (a phone path, or machine:<id>:<path>)", starred: "on or off" },
            describe: (args) => `${onOff(args.starred ?? "") ? "Star" : "Unstar"} the folder ${args.path ?? ""}`,
            run: async (user, args) => {
                await app.folderFavorites.set(user, { path: args.path, starred: onOff(args.starred ?? "") });

                return `${onOff(args.starred ?? "") ? "Starred" : "Unstarred"} ${args.path}.`;
            },
        },
        {
            id: "pages.keep",
            area: "artifacts",
            title: "Keep an artifact as a page on the rail of the person you work for, or remove one",
            help: "Their own pages, opened from their rail, following the artifact's newest version. The answer lists their pages in order.",
            owner: false,
            args: {
                session: "The number of the session (or of its subagent's conversation) the artifact is in",
                artifact: "The artifact's id",
                kept: "on to keep it, off to remove it from the rail",
            },
            describe: (args) =>
                onOff(args.kept ?? "")
                    ? `Keep the artifact ${args.artifact ?? ""} of session ${args.session ?? ""} as a page on your rail`
                    : `Remove the page ${args.artifact ?? ""} of session ${args.session ?? ""} from your rail`,
            run: async (user, args) => {
                const kept = onOff(args.kept ?? "");
                const view = await app.keptPages.set(user, { conversation: args.session, artifact: args.artifact, kept });

                return `${kept ? "Kept" : "Removed"} ${args.artifact}. ${keptLine(view)}`;
            },
        },
        {
            id: "artifacts.delete",
            area: "artifacts",
            title: "Delete an artifact with all its versions",
            help: "For good: its pages, its versions, and its place on anyone's rail go; the messages that published it stay.",
            owner: false,
            args: {
                session: "The number of the session (or of its subagent's conversation) the artifact is in",
                artifact: "The artifact's id",
            },
            describe: (args) => `Delete the artifact ${args.artifact ?? ""} of session ${args.session ?? ""} with all its versions, for good`,
            run: async (user, args) => {
                const done = await app.commands.deleteArtifact(session(args.session), user, args.artifact);

                return `Deleted “${done.title}” (${done.versions === 1 ? "one version" : `${done.versions} versions`}).`;
            },
        },
        {
            id: "pages.order",
            area: "artifacts",
            title: "Put the pages on the rail of the person you work for in a new order",
            help: "Every page they keep, each once, as pages.keep lists them.",
            owner: false,
            args: { pages: "The pages in their new order: session/artifact, comma-separated (12/paper-reader, 9/budget)" },
            describe: (args) => `Put your pages in this order: ${args.pages ?? ""}`,
            run: async (user, args) => {
                const pages = (args.pages ?? "").split(",").map((each) => each.trim()).filter(Boolean).map((each) => {
                    const [conversation, artifact] = each.split("/");

                    return { conversation, artifact };
                });

                return `Done. ${keptLine(await app.keptPages.order(user, { pages }))}`;
            },
        },
        {
            id: "people.remove",
            area: "people",
            title: "Remove an invited person",
            help: "Their sign-ins and devices go; their sessions stay.",
            owner: true,
            args: { person: "Their name" },
            describe: (args) => `Remove ${args.person ?? ""} and sign out their devices`,
            run: async (user, args) => {
                const found = person(args.person);

                app.removeUser(user, found.id);

                return `Removed ${found.name}.`;
            },
        },
        {
            id: "secrets.delete",
            area: "secrets",
            title: "Delete a secret",
            help: "For good: commands that name it get nothing.",
            owner: true,
            args: { name: "The secret's name" },
            describe: (args) => `Delete the secret ${args.name ?? ""}, for good`,
            run: async (_user, args) => {
                if (!app.secrets.remove(secret(args.name).name)) {
                    throw new HttpError(404, "No such secret");
                }

                return `Deleted ${args.name}.`;
            },
        },
        {
            id: "limits.retryNow",
            area: "limits",
            title: "Retry a waiting request now",
            help: "A session waiting for a provider's limit (it or its subagents) sends its request now rather than at its time: once each 30 seconds.",
            owner: true,
            args: { session: "The session's number" },
            describe: (args) => `Send session ${args.session ?? ""}'s waiting request now`,
            run: async (user, args) => ((await app.commands.retryLimit(session(args.session), user)) ? `Session ${args.session} tried again.` : `Session ${args.session} is in no wait, or tried less than 30 seconds ago.`),
        },
        {
            id: "limits.answer",
            area: "limits",
            title: "Answer a limit's account card",
            help: "A session whose request waits for one account's limit, with other accounts of the provider listed on its card (the person's own first, then team accounts): choice wait (keep waiting) or move (send the request through the account you name, checked again now, and use it from now on; a subagent's move moves its session too). conversation: the waiting subagent's number, when it is a subagent's.",
            owner: true,
            args: { session: "The session's number", choice: "wait or move", account: "For move: the chosen account's provider id, one the card lists", conversation: "Optional: the waiting subagent's conversation number" },
            describe: (args) => (args.choice === "move" ? `Move session ${args.session ?? ""}'s waiting request to ${args.account ?? ""}` : `Keep session ${args.session ?? ""} waiting for its limit`),
            run: async (user, args) => {
                await app.commands.answerLimit(session(args.session), user, {
                    choice: args.choice,
                    ...(args.account === undefined ? {} : { to: args.account }),
                    ...(args.conversation === undefined || args.conversation === "" ? {} : { conversationId: Number(args.conversation) }),
                });

                return args.choice === "move" ? `Moved to ${args.account}.` : "It keeps waiting.";
            },
        },
        {
            id: "providers.removeAccount",
            area: "providers",
            title: "Remove a provider account",
            help: "One of a subscription's extra accounts (provider~name), with its sign-in.",
            owner: true,
            args: { account: "The account's id, provider~name" },
            describe: (args) => `Remove the account ${args.account ?? ""} and its sign-in`,
            run: async (_user, args) => {
                await app.accounts.remove(args.account ?? "");
                app.providers.modelsChanged();

                return `Removed ${args.account}.`;
            },
        },
        {
            id: "providers.customSave",
            area: "providers",
            title: "Add or change an OpenAI-compatible provider",
            help: `A server with an OpenAI-compatible API (LM Studio, Ollama, vLLM, OpenRouter, a proxy), as Settings › Providers adds it; its models join the model pickers. models: ids, comma-separated, or a JSON list of {id, contextWindow, maxTokens, images, makesImages, reasoning} (makesImages: it writes images, so image_generate may use it) (find them with providers.customFind); a decision model is {id, type: "classifier", api: ${CLASSIFIER_APIS.join(" | ")}} and an image model {id, type: "image", api: ${IMAGE_APIS.join(" | ")}} (image_generate lists it); a change lists every model it keeps, those as JSON with their type and api. Optional: id (an existing one changes it; a new one is made from the name otherwise), key (the name of a secret holding the API key: ask the person to type it with secret_request first, never type a key yourself; or none for a server without one; left out, an existing provider keeps its key, except at a new baseUrl, where it is given again), headers (a JSON object of extra headers, or none). Now: ${customNow()}.`,
            owner: true,
            args: { name: "Its name, as the pickers show it", baseUrl: "The API's base URL, http(s), often ending in /v1", models: "Model ids, comma-separated, or a JSON list" },
            describe: (args) => {
                const changing = args.id !== undefined && app.customProviders.ids().has(args.id);
                const key = args.key === undefined || args.key.trim() === "" ? (changing ? "its key as it is" : "no key given") : NONE.test(args.key.trim()) ? "no key" : `the key in secret ${args.key.trim()}`;

                return `${changing ? `Change the provider ${args.id}` : "Add an OpenAI-compatible provider"}: ${args.name ?? ""} at ${args.baseUrl ?? ""}, with ${key}; models ${args.models ?? ""}${args.headers === undefined ? "" : `; headers ${args.headers}`}`;
            },
            run: async (_user, args) => {
                mayAddProviders();

                const name = args.name ?? "";
                const changing = args.id !== undefined && app.customProviders.ids().has(args.id);
                const id = args.id?.trim() || idFromName(name);
                const key = customKey(args.key) ?? (changing ? { kind: "keep" as const } : undefined);

                if (key === undefined) {
                    throw new Error("Give key: a secret's name (the person types the key with secret_request), or none for a server without a key.");
                }

                const saved = await app.customProviders.save(id, { name, baseUrl: args.baseUrl, key, headers: customHeaders(args.headers) ?? (changing ? undefined : []), models: customModels(args.models ?? "") }, !changing);

                return `${changing ? "Changed" : "Added"} ${customLine(saved)}. Its models are ${saved.models.map((model) => `${saved.id}/${model.id}`).join(", ")}.`;
            },
        },
        {
            id: "providers.customFind",
            area: "providers",
            title: "Find an OpenAI-compatible server's models",
            help: "Ask the server (GET <baseUrl>/models) which models it has, as the Find models button does: their ids, context windows, most output, image input and reasoning where it says. Optional: id (a provider here: its key and headers), key (a secret's name, or none), headers (a JSON object).",
            owner: true,
            args: { baseUrl: "The API's base URL, http(s)" },
            describe: (args) => `Ask ${args.baseUrl ?? ""}/models which models it has${args.key === undefined || NONE.test(args.key.trim()) ? "" : `, with the key in secret ${args.key.trim()}`}`,
            run: async (_user, args) => {
                mayAddProviders();

                const known = args.id !== undefined && app.customProviders.ids().has(args.id);
                const found = await app.customProviders.findModels({
                    baseUrl: args.baseUrl,
                    headers: customHeaders(args.headers) ?? (known ? app.customProviders.get(args.id!).headers : []),
                    key: customKey(args.key) ?? (known ? { kind: "keep" } : { kind: "none" }),
                    ...(known ? { id: args.id! } : {}),
                });

                return found.length === 0
                    ? "The server lists no models."
                    : `${found.length} models:\n${found.map((model) => `- ${model.id}${model.contextWindow === undefined ? "" : `, context ${model.contextWindow}`}${model.maxTokens === undefined ? "" : `, output ${model.maxTokens}`}${model.images ? ", images" : ""}${model.makesImages ? ", makes images" : ""}${model.reasoning ? ", reasoning" : ""}`).join("\n")}`;
            },
        },
        {
            id: "providers.customRemove",
            area: "providers",
            title: "Remove an OpenAI-compatible provider",
            help: "Take it out of the model configuration: sessions on its models need another model. Its key's secret stays in Secrets.",
            owner: true,
            args: { id: "The provider's id" },
            describe: (args) => `Remove the provider ${args.id ?? ""} (sessions on its models need another model)`,
            run: async (_user, args) => {
                mayAddProviders();
                await app.customProviders.remove(args.id ?? "");

                return `Removed ${args.id}.`;
            },
        },
        {
            id: "providers.signOut",
            area: "providers",
            title: "Sign out of a provider",
            help: "Its models go until someone signs in again (only a person can).",
            owner: true,
            args: { provider: "The provider's id" },
            describe: (args) => `Sign out of ${args.provider ?? ""}`,
            run: async (_user, args) => {
                await app.providers.logout(args.provider ?? "");

                return `Signed out of ${args.provider}.`;
            },
        },
        {
            id: "github.signOut",
            area: "github",
            title: "Sign gh and git out of GitHub",
            help: "The app's GitHub sign-in (only a person can sign in again).",
            owner: true,
            args: {},
            describe: () => "Sign the app's gh and git out of GitHub",
            run: async () => {
                await app.github.logout();

                return "Signed out of GitHub.";
            },
        },
        {
            id: "backup.make",
            area: "backup",
            title: "Make a backup",
            help: "The app's data, sign-ins, and keys in one file: keep it safe. Restoring stays the person's (Settings › Phone).",
            owner: true,
            args: { folder: "Where to put it, a folder on this phone" },
            describe: (args) => `Make a backup (with your sign-ins and keys) into ${args.folder ?? ""}`,
            run: async (_user, args) => {
                const made = await makeBackup(app.home, app.dataDir, tmpdir());

                try {
                    const into = join(args.folder ?? "", made.name);

                    copyFileSync(made.file, into);

                    return `Saved the backup as ${into}.`;
                } finally {
                    rmSync(made.file, { force: true });
                }
            },
        },
        {
            id: "storage.cleanup",
            area: "backup",
            title: "Schedule a cleanup of the database for the next start",
            help: "Menu › Storage's: a copy first (kept 14 days), then the rows of sessions removed for good, old images in tools' results the model no longer reads (slim on), and a compaction. Minutes with a large database; server.restart starts it now.",
            owner: true,
            args: { slim: "on to slim old images (the owner's own images stay), off to keep them" },
            describe: (args) => `Clean up the database at the next start: a copy first, then removed sessions purged${onOff(args.slim ?? "") ? ", old images slimmed" : ""}, and compacted`,
            run: async (user, args) => {
                const status = await app.storageCleanup.schedule(user, { slim: onOff(args.slim ?? "") });

                return `Scheduled for the next start: ${status.scheduled?.sessions ?? 0} removed sessions purged, ${status.scheduled?.slim === true ? "old images slimmed" : "images kept"}, then compacted. The database is ${Math.round(status.databaseBytes / 1e6)} MB; the phone has ${Math.round(status.phoneFreeBytes / 1e6)} MB free.`;
            },
        },
        {
            id: "storage.cancelCleanup",
            area: "backup",
            title: "Cancel the scheduled cleanup of the database",
            help: "Nothing changes at the next start.",
            owner: true,
            args: {},
            describe: () => "Cancel the cleanup scheduled for the next start",
            run: async (user) => {
                await app.storageCleanup.cancel(user);

                return "Cancelled: the next start opens the database as it is.";
            },
        },
        {
            id: "storage.restoreCopy",
            area: "backup",
            title: "Go back to the copy from before the last cleanup",
            help: "At the next start the copy takes the database's place; what is there now is set aside for 14 days. Everything since the cleanup is lost from the app.",
            owner: true,
            args: { on: "on to go back at the next start, off to cancel" },
            describe: (args) => (onOff(args.on ?? "") ? "Go back to the database copy from before the last cleanup, at the next start (what happened since is set aside)" : "Cancel going back to the copy"),
            run: async (user, args) => {
                await app.storageCleanup.restoreCopy(user, onOff(args.on ?? ""));

                return onOff(args.on ?? "") ? "The copy goes back in at the next start (server.restart)." : "Cancelled: the database stays.";
            },
        },
        {
            id: "storage.removeCopy",
            area: "backup",
            title: "Remove a copy of the database now, before its 14 days",
            help: "Menu › Storage's: the copy from before the last cleanup, or from before a Pi upgrade. There is no going back to it after. Refused while the cleanup's copy is to go back in at the next start.",
            owner: true,
            args: { copy: `the copy's file name: ${REMOVABLE_COPIES.join(", ")}` },
            describe: (args) => {
                const file = join(app.dataDir, args.copy ?? "");
                const size = REMOVABLE_COPIES.includes(args.copy ?? "") && existsSync(file) ? ` (${sizeWords(copyBytes(file))})` : "";

                return `Remove the database copy ${args.copy ?? ""}${size} now: there is no going back to it after`;
            },
            run: async (user, args) => {
                const status = await app.storageCleanup.removeCopy(user, args.copy);

                return `Removed ${status.freed.name}: ${sizeWords(status.freed.bytes)} freed. The phone has ${sizeWords(status.phoneFreeBytes)} free.`;
            },
        },
        {
            id: "server.restart",
            area: "backup",
            title: "Restart the server",
            help: "The app starts it again in a few seconds; runs in progress go on after it.",
            owner: true,
            args: {},
            describe: () => "Restart pi-phone's server (a few seconds)",
            run: async () => {
                if (app.restart === undefined || !app.supervised) {
                    throw new HttpError(409, "Restarting needs the pi-phone app, which starts the server again.");
                }

                // After the answer is on its way.
                setTimeout(() => app.restart?.(), 2000);

                return "Restarting in two seconds.";
            },
        },
    );

    // What a target may name, for the settings list: ids and names as setting_change takes them.
    const targets: Record<TargetKind, () => Promise<string[]> | string[]> = {
        session: () => ["a session's number (#993 is 993)"],
        person: () => app.config.users.filter((user) => user.role !== "owner").map((user) => user.name),
        secret: () => app.secrets.list().map((each) => each.name),
        machine: () => app.machines.list().map((each) => each.name),
        "ssh-key": async () => (await app.sshKeys.list()).map((key) => `${key.id} (${key.name})`),
        device: () => app.webPush.list().map((each) => each.name),
        "mcp-server": () => app.mcpServers.list().map((each) => each.name),
    };

    return { settings, actions, targets };
}
