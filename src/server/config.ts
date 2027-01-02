import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AssistantSettings, readAssistant, storedAssistant } from "./assistant.ts";
import type { PermissionMode, PopupMode } from "./browser/pi-browser.ts";
import type { CacheRetentionChoice } from "./cache-retention.ts";
import { type CodemodeMode, type ContextPart, type ContextPolicy, DEFAULT_CONTEXT_POLICY } from "./context-policy.ts";
import { DEFAULT_QUIET_MINUTES } from "./deadline.ts";
import { DEFAULT_DELIVERY, type DeliveryKind, type DeliveryMode } from "./deliver.ts";
import { type HookId, hookInfo } from "./hooks.ts";
import { type SubagentDefaults, type SubagentPart, withPart } from "./subagent-defaults.ts";
import { DEFAULT_RETIRE_DAYS, RETIRE_DAYS } from "./subagent-retire.ts";
import { DEFAULT_STALL, stallChoices, type StallPart } from "./stall-facts.ts";

/**
 * The progress board on the phone (PP-283): the notification's rows, the floating bubble, hiding it when idle, and the
 * floating panel's opacity in percent (PP-286: 50 to 100, the whole panel, text included).
 */
export type ProgressBoardSettings = { notification: boolean; bubble: boolean; hideIdle: boolean; opacity: number };

export const DEFAULT_PROGRESS_BOARD: ProgressBoardSettings = { notification: true, bubble: false, hideIdle: true, opacity: 100 };
import { readVoice, readVoiceCheck, storedVoice, type VoiceCheck, type VoiceSettings } from "./voice.ts";

/** The repository root: `web/`, `src/`, and `node_modules/` live here. */
export const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Self-compaction (PP-473, `self-compact.ts`), for every session: whether Pi may call compact_self (`tool`), the share of
 * the model's window from which the compact reminder speaks up (`remindAt`, a percentage), and whether a waiting session
 * compacts by itself just before its prompt cache expires (`beforeExpiry`), and whether a subagent idle past its prompt
 * cache compacts before new work when that costs less than writing its context again (`coldSubagent`, PP-511), and
 * whether a subagent that finished its work compacts right away, while its cache is warm, when that costs less than
 * keeping its context for the next work (`finishedSubagent`, PP-513).
 */
export type SelfCompactSettings = { tool: boolean; remindAt: number; beforeExpiry: boolean; coldSubagent: boolean; finishedSubagent: boolean };

export const SELF_COMPACT_DEFAULTS: SelfCompactSettings = { tool: true, remindAt: 40, beforeExpiry: false, coldSubagent: true, finishedSubagent: true };

/** Where Pi Pocket keeps its database, users, uploads, and logs. */
export function dataDir(): string {
    return process.env.PI_POCKET_DIR ?? join(homedir(), ".pi-pocket");
}

/** owner: everything. guest: steers Pi (which can run commands here). viewer: reads, chats, and reacts, never steers. */
/**
 * Muse's settings (PP-667): on, the machine whose Chrome holds the account (its id), the proxy that Chrome goes
 * through, the account's email, the name of the secret holding its OTP inbox's address, and the relay (gcloud's machine
 * by id, `project/zone/instance`, gcloud's command there, minutes unused before it stops).
 */
export type MuseSettings = {
    enabled?: boolean;
    machine?: string;
    proxy?: string;
    email?: string;
    otpSecret?: string;
    relayMachine?: string;
    relay?: string;
    relayGcloud?: string;
    relayIdleMinutes?: number;
};

/**
 * One site's settings for site tools (PP-670): the machine its Chrome runs on (its id), the proxy that Chrome goes
 * through, headless or a window there, stealth, and its rate limit. Each absent for its default (no machine: none
 * chosen; no proxy; headless; stealth on; `DEFAULT_MIN_SECONDS`, `DEFAULT_PER_HOUR`).
 */
export type SiteSettings = {
    machine?: string;
    proxy?: string;
    mode?: "headless" | "window";
    stealth?: boolean;
    minSeconds?: number;
    perHour?: number;
};

export type Role = "owner" | "guest" | "viewer";

export interface User {
    id: string;
    name: string;
    role: Role;
    /** sha256 of the user's login token; the token itself is only kept for the owner. */
    tokenHash: string;
    createdAt: number;
    lastSeen?: number;
    /** Conversation ids of the only sessions this person may open; absent means every session. */
    sessions?: string[];
    /**
     * A teammate's scoped account, made by sharing sessions through the team server (PP-55): they never write files, run
     * shell commands, or allow calls here; and Pi uses the owner's machines and secrets for them only where a share says.
     */
    team?: true;
    /**
     * The Cloudflare quick tunnel host (`abc-def.trycloudflare.com`) this person's device signed in through. Its sign-in
     * cookie works only there, and each tunnel gets a new address, so they are removed once that tunnel is gone.
     */
    tunnel?: string;
    /** The most Pi may spend for this person, in dollars; never for the owner. */
    budget?: number;
    /** The language of the app for them (PP-81, PP-236): "en", "zh-CN", "vi"; absent: their browser's ("auto"). */
    language?: string;
    /**
     * The first-run welcome (PP-234): "done" or "skipped" once they went through it or left it; absent: it shows the next
     * time they open the app. People here before it existed are marked done (`onboarding` in the config).
     */
    welcome?: WelcomeState;
    /** Their Getting started session (PP-235), by its id: Menu › Getting started opens it again rather than a new one. */
    guide?: string;
    /** The language dictation listens for on their devices (a tag: "vi-VN"); absent: each device's own. */
    dictation?: string;
    /**
     * What the session list shows when the app opens (PP-346): "all", "priority" (sessions by what they ask of you), or
     * "recent" (one list by last update, sessions at work first, PP-613); absent: the view each device last used.
     */
    listOpens?: "all" | "priority" | "recent";
    /**
     * The models they starred (PP-350), `provider/modelId`, in the order starred: first in their model picker, and its
     * Favorites filter. A shortcut only: it allows nothing. Absent: none.
     */
    favoriteModels?: string[];
    /** Skills & commands (the library, PP-467) kept as a button on their rail. Absent: not on it. */
    libraryOnRail?: true;
    /** The release (`whatsnew/<version>.md`) whose What's new card they dismissed or saw (PP-235). */
    whatsNewSeen?: string;
    /**
     * Appearance options that follow them on every device, as Appearance or Pi (`appearance.*` settings) set them; an
     * option absent has its default (`APPEARANCE_DEFAULTS`).
     */
    appearance?: Partial<AppearanceOptions>;
    /** When their profile picture was set (`avatars.ts`, PP-353); absent means they have none. */
    avatar?: number;
}

/** A person's appearance options that follow them on every device. */
export type AppearanceOptions = {
    /** A Reply button by words selected in one of Pi's replies, which quotes them in the next message (PP-345). */
    quoteReply: boolean;
    /**
     * The mic (dictation) in the message box (PP-384, GitHub #7): hidden until turned on in Menu › Dictation, or by Pi's
     * `dictation.micButton` (the owner: keyboards have voice input of their own).
     */
    micButton: boolean;
};

export const APPEARANCE_DEFAULTS: AppearanceOptions = { quoteReply: true, micButton: false };

/** Where a person is with the first-run welcome: finished, or skipped (absent: it shows). */
export type WelcomeState = "done" | "skipped";

/** An invite not yet used, kept by its code's sha256 (the code itself is only shown to whoever made it). */
export interface StoredInvite {
    codeHash: string;
    role: Role;
    /** The one session it is for; absent means every session. Never set for an owner invite. */
    session?: string;
    expiresAt: number;
    /** Who made it: it works only while they may still invite. */
    createdBy: string;
}

/**
 * One signed-in device (a browser, the phone's app): its own token, kept by its sha256, which the device's cookie holds.
 * A person's own token is never handed to a device; signing a device out ends only it (owner's decisions of 2026-10-19,
 * wiki: pi-phone-sign-in-management).
 */
export interface StoredDevice {
    id: string;
    userId: string;
    tokenHash: string;
    /** "Chrome on Windows", "pi-phone app": from the browser that signed in. */
    name: string;
    createdAt: number;
    lastSeen?: number;
    /** The address it was last seen from. */
    address?: string;
    /** The phone's own app (its WebView): signs in again by itself, and stays one device. */
    app?: true;
}

/** How often a device's last seen time is written to the file; it is kept to the second in memory. */
const DEVICE_SEEN_SAVE_MS = 60_000;

/** The theme (a theme folder's id, or "pocket") and the colors ("desktop", a palette's id, or a folder's) a browser
 * starts with until its person chooses. */
export interface ThemeDefault {
    look: string;
    colors: string;
}
export interface ModelChoice {
    provider: string;
    modelId: string;
    thinkingLevel?: string;
}

/** The hours a run waits for a model's limit to clear, until the owner says otherwise. */
export const DEFAULT_LIMIT_WAIT_HOURS = 6;

interface PocketConfig {
    version: 1;
    /**
     * 1 once people's welcome state is kept (PP-234). A config without it is from before the welcome: everyone in it is
     * marked done then, so only people who come after see it.
     */
    onboarding?: 1;
    /** Printed in the login URL at every start. Keep this file private. */
    ownerToken: string;
    users: User[];
    /**
     * The names of people removed from here, by id: what they wrote keeps its author's name (a teammate unshared from a
     * session, a guest removed). At most the last 1000.
     */
    former?: Record<string, string>;
    /** Invites not yet used: kept here so one that lasts a day or a week outlives a restart. */
    invites?: StoredInvite[];
    /** Signed-in devices, each with its own token (`StoredDevice`). */
    devices?: StoredDevice[];
    /** The owner's recovery code (break glass), by its sha256: it signs a browser in as the owner once. */
    recovery?: { codeHash: string; createdAt: number };
    lastModel?: ModelChoice;
    /** The model and thinking level new sessions start with, as the owner chose; absent: the last one picked. */
    defaultModel?: ModelChoice;
    /** The theme and colors of browsers that have not chosen their own (`theme.js`), as the owner chose; absent: Pocket. */
    themeDefault?: ThemeDefault;
    /** Extension modules (file names in `src/server/extensions/`) the owner turned off. */
    disabledExtensions?: string[];
    /** Extension modules the owner turned on. Matters for modules that are off by default, like Lancet Guard. */
    enabledExtensions?: string[];
    /** "others": a guest cannot allow a risky call that their own message led to. Absent: anyone who can steer may. */
    approvals?: ApprovalRule;
    /** The tokens of context above which PiP compacts itself once idle; 0: only as sessions do. Absent: the default. */
    pipCompactAt?: number;
    /**
     * The models (`provider/modelId`) Pi may start subagents on besides their session's own, as the owner allowed them.
     * Absent or empty: none, and subagents always run on their session's model.
     */
    subagentModels?: string[];
    /** The model and thinking level Pi starts subagents on in every session (`subagent-defaults.ts`); absent: the session's own. */
    subagentDefaults?: SubagentDefaults;
    /** Days a subagent stays idle before it is retired (`subagent-retire.ts`, PP-515); 0: never. Absent: 3. */
    subagentRetireDays?: number;
    /** The stall watch's times in minutes (`stall-facts.ts`, PP-583): only those that differ from the defaults; 0: off. */
    subagentStall?: Partial<Record<StallPart, number>>;
    /**
     * How many messages and new sessions one session may send other sessions in an hour (`session-control.ts`); null:
     * no limit. Absent: `DEFAULT_SEND_LIMIT`. A session's own (`SessionMeta.sendLimit`) comes first.
     */
    sessionSendLimit?: number | null;
    /** When sessions compact by themselves (`auto-compact.ts`): a percentage of the context. Absent: only when nearly full. */
    compactAt?: number;
    /** What of the wiki, secrets, and skills goes into every session's prompt (`context-policy.ts`): only what differs. */
    contextPolicy?: Partial<ContextPolicy>;
    /** The most hours a run waits for a model's limit to clear (`limit-gate.ts`); 0: it does not wait. Absent: 6. */
    limitWaitHours?: number;
    /** False: no phone notice when a run begins to wait 10 minutes or more for a limit. Absent: on. */
    limitNotice?: boolean;
    /**
     * False: the owner's secrets' values are not hidden in output (`secrets.ts`, PP-657). Absent: hidden. A session's own
     * (`SessionMeta.redactSecrets`) comes first.
     */
    redactSecrets?: boolean;
    /** Minutes a command may print nothing before it is stopped (`deadline.ts`, PP-569); 0: never. Absent: 15. */
    commandQuietMinutes?: number;
    /**
     * The progress board on the phone (`progress.ts`, PP-283): only what differs from its defaults (the notification on,
     * the floating bubble off, the bubble hidden when nothing runs).
     */
    progressBoard?: Partial<ProgressBoardSettings>;
    /** The phone's assistant sheet (`assistant.ts`): only the settings that differ from its defaults. */
    assistant?: Partial<AssistantSettings>;
    /** Voice with the ChatGPT sign-in (`voice.ts`): only the settings that differ from its defaults. */
    voice?: Partial<VoiceSettings>;
    /** What the last voice model check found with the sign-in (`voice.ts`). */
    voiceCheck?: VoiceCheck;
    /** Minutes a session is idle before what it learned goes to the wiki (`para-capture.ts`); null: never by itself. */
    wikiCaptureMinutes?: number | null;
    /**
     * The Jev model that ranks the wiki's search (PP-312, `wiki.rerankModel`): an OpenRouter id, or null when the owner
     * turned it off. Absent: the default, typesafe/jev-1.14 when OpenRouter is signed in.
     */
    wikiRerankModel?: string | null;
    /**
     * Web access (`web/access.ts`): the search provider `web_search` uses, by its id, and the addresses set for
     * self-hosted ones. Absent provider: web search is off until the owner picks one.
     */
    web?: { provider?: string; endpoints?: Record<string, string> };
    /**
     * The run model `browser_run` decides each step with (`browser/run.ts`): "session" (each session's own model) or a
     * Jev model's OpenRouter id ("typesafe/jev-1.13"). Absent: "session"; Jev runs only once the owner picks it.
     */
    browserRunModel?: string;
    /**
     * What Pi's browser on the phone does when a page opens a window (PP-249): "allow" (a tab in front), "ask" (a card
     * first), or "off" (the page gets none). Absent: allow.
     */
    browserPopups?: PopupMode;
    /**
     * What Pi's browser does when a page asks for a permission (PP-376): "deny" (Pi is told), or "ask" (the owner answers a
     * card to allow it for that site). Absent: deny.
     */
    browserPermissions?: PermissionMode;
    /** Whether browser_eval runs scripts that read the page in Pi's browser (PP-244). Absent: on. */
    browserEval?: boolean;
    /** Whether each tab of Pi's browser keeps a network log (PP-635, browser_network). Absent: off. */
    browserNetwork?: boolean;
    /** Whether Pi's browser may use the person's own Chrome through pi-phone's Chrome relay (PP-636, browser_relay). Absent: off. */
    browserRelay?: boolean;
    /**
     * Chrome features every Chrome Pi's browser starts on a machine gets as `--enable-features` (PP-454,
     * `machine-engine.ts`), checked by `parseChromeFeatures`. Absent: none.
     */
    browserChromeFeatures?: string[];
    /**
     * Stealth for the Chrome pi-phone starts, on machines and the server edition (PP-619, `browser/stealth/`): false
     * turns it off. Absent: on.
     */
    browserStealth?: boolean;
    /**
     * The owner's test sites besides the built-in ones (PP-456, `test-sites.ts`): hosts, or `*.suffix` patterns, where
     * browser_run may take Pi's run model without a card. Absent: none.
     */
    browserTestSites?: string[];
    /**
     * Web account providers (PP-632, `webauth/`): true serves the owner's signed-in web accounts (Gemini) to Pi as
     * providers. Absent: off, and none of it runs.
     */
    webauthProviders?: boolean;
    /** The machine (its id) whose Chrome holds the web accounts' profiles (PP-632). Absent: none chosen. */
    webauthMachine?: string;
    /** Requests per web account per day (PP-632). Absent: `DEFAULT_DAILY_LIMIT`. */
    webauthDailyLimit?: number;
    /**
     * Muse for images, videos and speech (PP-667, `muse/`): its settings `muse.*`, each absent for its default; absent
     * altogether, off, and none of it runs.
     */
    muse?: MuseSettings;
    /** Site tools (PP-670, `sites/`): true turns them on. Absent: off, and none of it runs. */
    sitesEnabled?: boolean;
    /** Each site's settings (PP-670), by its id: only what differs from the defaults. */
    sites?: Record<string, SiteSettings>;
    /** The hooks the owner turned away from their defaults (PP-419, `hooks.ts`), by id. Absent: each hook's default. */
    hooks?: Partial<Record<HookId, boolean>>;
    /** Self-compaction (PP-473, `self-compact.ts`): only what differs from `SELF_COMPACT_DEFAULTS`. */
    selfCompact?: Partial<SelfCompactSettings>;
    /** How long every session's prompt cache lasts (PP-475, `cache-retention.ts`): "long", 1 hour. Absent: short. */
    cacheRetention?: "long";
    /** The cache keeper (PP-209, `cache-keeper.ts`): false, turned off. Absent: on. */
    cacheKeeper?: false;
    /** Whether the cache keeper warms subscription (OAuth) accounts too (PP-209): false, only API-key ones. Absent: on. */
    cacheKeeperSubscriptions?: false;
    /** How Pi calls its tools in every session (PP-379, `context-policy.ts`): "only" from codemode scripts. Absent: on. */
    codemodeMode?: CodemodeMode;
    /** Whether people may keep artifacts as pages on their rail (PP-370, `kept-pages.ts`). Absent: on. */
    artifactPages?: boolean;
    /** Total Recall (PP-651, `total-recall.ts`): false, entries recorded under another provider are withheld. Absent: on. */
    crossProviderRecall?: false;
    /**
     * How a background task's message goes while Pi works (PP-761, `deliver.ts`), by kind: only what differs from the
     * default, steer. Absent: steer.
     */
    delivery?: Partial<Record<DeliveryKind, DeliveryMode>>;
    /** The design system Pi designs with unless asked otherwise (`design-systems.ts`), by its id. Absent: none. */
    designSystem?: string;
    /** The model that describes images in documents (PP-49), provider/modelId; none when unset. */
    docsImageModel?: string;
    /**
     * The model `image_generate` makes images with (PP-275), provider/model. Absent: the default, ChatGPT's when signed
     * in, else OpenRouter's first image model (`image-gen.ts`).
     */
    imageModel?: string;
    /** The model `video_ask` watches videos with (PP-297), an OpenRouter model id. Absent: the default (`video-gen.ts`). */
    videoAskModel?: string;
    /** The model `video_generate` makes videos with (PP-298), an OpenRouter model id. Absent: the default (Kling 3.0 Standard). */
    videoModel?: string;
    /** Menu › Audio (PP-307): `audio_transcribe`'s model, `audio_speak`'s model and voice. Absent: the defaults (`audio.ts`). */
    audioTranscribeModel?: string;
    audioSpeakModel?: string;
    audioVoice?: string;
    /** Also listen on the phone's Tailscale address, for people on the owner's tailnet (`tailnet.ts`). Absent: off. */
    tailscale?: boolean;
    /**
     * This server's own random id, made when first needed: it names this server's folder on the owner's machines
     * (`~/.pi/mobile/uploads/<serverId>/`), so the phone and a team server using one machine keep their sessions'
     * attachments apart (PP-98).
     */
    serverId?: string;
}

export const DEFAULT_SEND_LIMIT = 30;
export const DEFAULT_CAPTURE_MINUTES = 20;

/** Who may allow a risky tool call: anyone who can steer, or (for guests) only someone other than who asked. */
export type ApprovalRule = "anyone" | "others";

function newToken(): string {
    return randomBytes(24).toString("base64url");
}

function hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

function sameHash(a: string, b: string): boolean {
    const left = Buffer.from(a, "hex");
    const right = Buffer.from(b, "hex");

    return left.length === right.length && timingSafeEqual(left, right);
}

/** The most invites one person keeps live at once. */
export const MAX_INVITES = 50;

/** `config.json` in the data directory, written atomically with mode 0600. */
export class ConfigStore {
    readonly file: string;
    #config: PocketConfig;

    /**
     * `ownerToken`: the owner token to have, given from outside (the server edition's gateway makes each person's, PP-21):
     * a new data folder starts with it, and one with another token takes it, as a rotation would.
     */
    constructor(directory: string, { ownerToken: given }: { ownerToken?: string } = {}) {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        this.file = join(directory, "config.json");

        if (given !== undefined && !/^[A-Za-z0-9_-]{24,128}$/.test(given)) {
            throw new Error("A given owner token is 24 to 128 letters, digits, - or _.");
        }

        if (existsSync(this.file)) {
            this.#config = JSON.parse(readFileSync(this.file, "utf8")) as PocketConfig;

            // From before the welcome: the people already here use the app, and are not welcomed again (owner's decision A).
            if (this.#config.onboarding === undefined) {
                for (const user of this.#config.users) {
                    user.welcome ??= "done";
                }

                this.#config.onboarding = 1;
                this.save();
            }

            if (given !== undefined && given !== this.#config.ownerToken) {
                this.#config.ownerToken = given;
                const owner = this.#config.users.find((user) => user.role === "owner");

                if (owner !== undefined) {
                    owner.tokenHash = hashToken(given);
                }

                this.save();
            }
        } else {
            const ownerToken = given ?? newToken();

            this.#config = {
                version: 1,
                onboarding: 1,
                ownerToken,
                users: [
                    {
                        id: randomUUID(),
                        name: "Owner",
                        role: "owner",
                        tokenHash: hashToken(ownerToken),
                        createdAt: Date.now(),
                    },
                ],
            };
            this.save();
        }
    }

    get ownerToken(): string {
        return this.#config.ownerToken;
    }

    /** This server's own id: random, made once, and kept. */
    get serverId(): string {
        if (this.#config.serverId === undefined) {
            this.#config.serverId = randomBytes(8).toString("hex");
            this.save();
        }

        return this.#config.serverId;
    }

    get users(): readonly User[] {
        return this.#config.users;
    }

    /** The names of people removed from here, by id. */
    get former(): Readonly<Record<string, string>> {
        return this.#config.former ?? {};
    }

    get lastModel(): ModelChoice | undefined {
        return this.#config.lastModel;
    }

    set lastModel(choice: ModelChoice | undefined) {
        this.#config.lastModel = choice;
        this.save();
    }

    get themeDefault(): ThemeDefault | undefined {
        return this.#config.themeDefault;
    }

    set themeDefault(choice: ThemeDefault | undefined) {
        if (choice === undefined) {
            delete this.#config.themeDefault;
        } else {
            this.#config.themeDefault = choice;
        }

        this.save();
    }

    get defaultModel(): ModelChoice | undefined {
        return this.#config.defaultModel;
    }

    set defaultModel(choice: ModelChoice | undefined) {
        if (choice === undefined) {
            delete this.#config.defaultModel;
        } else {
            this.#config.defaultModel = choice;
        }

        this.save();
    }

    /** The owner's choice of when PiP compacts itself (`pip-compact.ts`); undefined: its default. */
    get pipCompactAt(): number | undefined {
        return this.#config.pipCompactAt;
    }

    set pipCompactAt(tokens: number | undefined) {
        if (tokens === undefined) {
            delete this.#config.pipCompactAt;
        } else {
            this.#config.pipCompactAt = tokens;
        }

        this.save();
    }

    /** The models Pi may start subagents on besides their session's own (`provider/modelId`); empty: none. */
    get subagentModels(): readonly string[] {
        const models = this.#config.subagentModels;

        // Read from a file people may have edited: only strings count.
        return Array.isArray(models) ? models.filter((each) => typeof each === "string") : [];
    }

    set subagentModels(models: readonly string[]) {
        if (models.length === 0) {
            delete this.#config.subagentModels;
        } else {
            this.#config.subagentModels = [...models];
        }

        this.save();
    }

    get tailscale(): boolean {
        return this.#config.tailscale === true;
    }

    set tailscale(on: boolean) {
        if (on) {
            this.#config.tailscale = true;
        } else {
            delete this.#config.tailscale;
        }

        this.save();
    }

    get wikiCaptureMinutes(): number | null {
        const minutes = this.#config.wikiCaptureMinutes;

        return minutes === null ? null : typeof minutes === "number" && minutes > 0 ? minutes : DEFAULT_CAPTURE_MINUTES;
    }

    set wikiCaptureMinutes(minutes: number | null) {
        if (minutes === DEFAULT_CAPTURE_MINUTES) {
            delete this.#config.wikiCaptureMinutes;
        } else {
            this.#config.wikiCaptureMinutes = minutes;
        }

        this.save();
    }

    /** The Jev model that ranks the wiki's search: an id, null (off), or undefined (the default). */
    get wikiRerankModel(): string | null | undefined {
        return this.#config.wikiRerankModel;
    }

    set wikiRerankModel(model: string | null | undefined) {
        if (model === undefined) {
            delete this.#config.wikiRerankModel;
        } else {
            this.#config.wikiRerankModel = model;
        }

        this.save();
    }

    get sessionSendLimit(): number | null {
        const limit = this.#config.sessionSendLimit;

        return limit === null ? null : typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_SEND_LIMIT;
    }

    set sessionSendLimit(limit: number | null) {
        if (limit === DEFAULT_SEND_LIMIT) {
            delete this.#config.sessionSendLimit;
        } else {
            this.#config.sessionSendLimit = limit;
        }

        this.save();
    }

    /** The model and thinking level Pi starts subagents on in every session; a part absent is the session's own. */
    get subagentDefaults(): SubagentDefaults {
        return { ...this.#config.subagentDefaults };
    }

    setSubagentDefault(part: SubagentPart, value: string | undefined): void {
        const next = withPart(this.#config.subagentDefaults, part, value);

        if (next === undefined) {
            delete this.#config.subagentDefaults;
        } else {
            this.#config.subagentDefaults = next;
        }

        this.save();
    }

    /** Days a subagent stays idle before it is retired; 0: never (PP-515). */
    get subagentRetireDays(): number {
        const days = this.#config.subagentRetireDays;

        return typeof days === "number" && (RETIRE_DAYS as readonly number[]).includes(days) ? days : DEFAULT_RETIRE_DAYS;
    }

    set subagentRetireDays(days: number) {
        if (days === DEFAULT_RETIRE_DAYS) {
            delete this.#config.subagentRetireDays;
        } else {
            this.#config.subagentRetireDays = days;
        }

        this.save();
    }

    /** The stall watch's times in minutes (PP-583): when a stuck subagent's parent hears of it, and when its call is stopped; 0: never. */
    get subagentStall(): Record<StallPart, number> {
        const saved = this.#config.subagentStall;
        const read = (part: StallPart) => {
            const minutes = saved?.[part];

            return typeof minutes === "number" && stallChoices(part).includes(minutes) ? minutes : DEFAULT_STALL[part];
        };

        return { notice: read("notice"), stop: read("stop") };
    }

    setSubagentStall(part: StallPart, minutes: number): void {
        const saved = { ...this.#config.subagentStall };

        if (minutes === DEFAULT_STALL[part]) {
            delete saved[part];
        } else {
            saved[part] = minutes;
        }

        if (Object.keys(saved).length === 0) {
            delete this.#config.subagentStall;
        } else {
            this.#config.subagentStall = saved;
        }

        this.save();
    }

    /** What of the wiki, secrets, and skills goes into every session's prompt: the choices that differ from the defaults. */
    get contextPolicy(): Partial<ContextPolicy> {
        return { ...this.#config.contextPolicy };
    }

    setContextPart(part: ContextPart, mode: string): void {
        const policy: Record<string, string> = { ...this.#config.contextPolicy };

        if (mode === DEFAULT_CONTEXT_POLICY[part]) {
            delete policy[part];
        } else {
            policy[part] = mode;
        }

        if (Object.keys(policy).length === 0) {
            delete this.#config.contextPolicy;
        } else {
            this.#config.contextPolicy = policy as Partial<ContextPolicy>;
        }

        this.save();
    }

    /** When sessions compact by themselves: a percentage of the context, or "full" (only when nearly full, the default). */
    get compactAt(): number | "full" {
        return this.#config.compactAt ?? "full";
    }

    set compactAt(at: number | "full") {
        if (at === "full") {
            delete this.#config.compactAt;
        } else {
            this.#config.compactAt = at;
        }

        this.save();
    }

    /** How many hours a run waits for a limit to clear, at most; 0: not at all. */
    get limitWaitHours(): number {
        const hours = this.#config.limitWaitHours;

        return typeof hours === "number" && Number.isFinite(hours) && hours >= 0 ? Math.min(hours, 24) : DEFAULT_LIMIT_WAIT_HOURS;
    }

    set limitWaitHours(hours: number) {
        if (hours === DEFAULT_LIMIT_WAIT_HOURS) {
            delete this.#config.limitWaitHours;
        } else {
            this.#config.limitWaitHours = Math.min(Math.max(hours, 0), 24);
        }

        this.save();
    }

    /** Minutes a command may print nothing before it is stopped (`deadline.ts`); 0: never. */
    get commandQuietMinutes(): number {
        const minutes = this.#config.commandQuietMinutes;

        return typeof minutes === "number" && Number.isFinite(minutes) && minutes >= 0 ? minutes : DEFAULT_QUIET_MINUTES;
    }

    set commandQuietMinutes(minutes: number) {
        if (minutes === DEFAULT_QUIET_MINUTES) {
            delete this.#config.commandQuietMinutes;
        } else {
            this.#config.commandQuietMinutes = minutes;
        }

        this.save();
    }

    /** What the phone's assistant sheet does (PP-146). */
    get assistant(): AssistantSettings {
        return readAssistant(this.#config.assistant);
    }

    set assistant(settings: AssistantSettings) {
        const kept = storedAssistant(settings);

        if (kept === undefined) {
            delete this.#config.assistant;
        } else {
            this.#config.assistant = kept;
        }

        this.save();
    }

    /** Voice with the ChatGPT sign-in (PP-185). */
    get voice(): VoiceSettings {
        return readVoice(this.#config.voice);
    }

    set voice(settings: VoiceSettings) {
        const kept = storedVoice(settings);

        if (kept === undefined) {
            delete this.#config.voice;
        } else {
            this.#config.voice = kept;
        }

        this.save();
    }

    /** What the last voice model check found, or undefined before the first. */
    get voiceCheck(): VoiceCheck | undefined {
        return readVoiceCheck(this.#config.voiceCheck);
    }

    set voiceCheck(check: VoiceCheck) {
        this.#config.voiceCheck = check;
        this.save();
    }

    /** The progress board's settings on the phone (PP-283), over their defaults. */
    get progressBoard(): ProgressBoardSettings {
        return { ...DEFAULT_PROGRESS_BOARD, ...this.#config.progressBoard };
    }

    setProgressBoard<Part extends keyof ProgressBoardSettings>(part: Part, value: ProgressBoardSettings[Part]): void {
        const next: Partial<ProgressBoardSettings> = { ...this.#config.progressBoard };

        if (value === DEFAULT_PROGRESS_BOARD[part]) {
            delete next[part];
        } else {
            next[part] = value;
        }

        if (Object.keys(next).length === 0) {
            delete this.#config.progressBoard;
        } else {
            this.#config.progressBoard = next;
        }

        this.save();
    }

    /** Whether the phone hears of a long wait for a limit (on until the owner turns it off). */
    get limitNotice(): boolean {
        return this.#config.limitNotice !== false;
    }

    set limitNotice(on: boolean) {
        if (on) {
            delete this.#config.limitNotice;
        } else {
            this.#config.limitNotice = false;
        }

        this.save();
    }

    /** Whether the secrets' values are hidden in output (on until the owner turns it off, PP-657). */
    get redactSecrets(): boolean {
        return this.#config.redactSecrets !== false;
    }

    set redactSecrets(on: boolean) {
        if (on) {
            delete this.#config.redactSecrets;
        } else {
            this.#config.redactSecrets = false;
        }

        this.save();
    }

    /** Web search's provider and self-hosted addresses, as the owner set them in Settings › Web access. */
    get web(): { provider: string | undefined; endpoints: Record<string, string> } {
        return { provider: this.#config.web?.provider, endpoints: { ...(this.#config.web?.endpoints ?? {}) } };
    }

    set web(web: { provider: string | undefined; endpoints: Record<string, string> }) {
        this.#config.web = {
            ...(web.provider === undefined ? {} : { provider: web.provider }),
            ...(Object.keys(web.endpoints).length === 0 ? {} : { endpoints: web.endpoints }),
        };
        this.save();
    }

    /** The owner's run model for `browser_run` (Settings › Browser): "session", or a Jev model's OpenRouter id. */
    get docsImageModel(): string | null {
        return this.#config.docsImageModel ?? null;
    }

    set docsImageModel(model: string | null) {
        if (model === null) {
            delete this.#config.docsImageModel;
        } else {
            this.#config.docsImageModel = model;
        }

        this.save();
    }

    /** The owner's model for `video_generate` (Menu › Videos), or null for the default. */
    get videoModel(): string | null {
        return this.#config.videoModel ?? null;
    }

    set videoModel(model: string | null) {
        if (model === null) {
            delete this.#config.videoModel;
        } else {
            this.#config.videoModel = model;
        }

        this.save();
    }

    /** Menu › Audio's choice (PP-307): the transcription model, the speaking model or the voice; null for the default. */
    audioChoice(key: "audioTranscribeModel" | "audioSpeakModel" | "audioVoice"): string | null {
        return this.#config[key] ?? null;
    }

    setAudioChoice(key: "audioTranscribeModel" | "audioSpeakModel" | "audioVoice", value: string | null): void {
        if (value === null) {
            delete this.#config[key];
        } else {
            this.#config[key] = value;
        }

        this.save();
    }

    /** The owner's model for `video_ask` (Menu › Videos), or null for the default. */
    get videoAskModel(): string | null {
        return this.#config.videoAskModel ?? null;
    }

    set videoAskModel(model: string | null) {
        if (model === null) {
            delete this.#config.videoAskModel;
        } else {
            this.#config.videoAskModel = model;
        }

        this.save();
    }

    /** The owner's image model for `image_generate` (Settings › Images), or null for the default. */
    get imageModel(): string | null {
        return this.#config.imageModel ?? null;
    }

    set imageModel(model: string | null) {
        if (model === null) {
            delete this.#config.imageModel;
        } else {
            this.#config.imageModel = model;
        }

        this.save();
    }

    get browserRunModel(): string {
        return this.#config.browserRunModel ?? "session";
    }

    set browserRunModel(model: string) {
        if (model === "session") {
            delete this.#config.browserRunModel;
        } else {
            this.#config.browserRunModel = model;
        }

        this.save();
    }

    get browserPopups(): PopupMode {
        return this.#config.browserPopups ?? "allow";
    }

    get codemodeMode(): CodemodeMode {
        return this.#config.codemodeMode ?? "on";
    }

    set codemodeMode(mode: CodemodeMode) {
        if (mode === "on") {
            delete this.#config.codemodeMode;
        } else {
            this.#config.codemodeMode = mode;
        }

        this.save();
    }

    get browserPermissions(): PermissionMode {
        return this.#config.browserPermissions ?? "deny";
    }

    set browserPermissions(mode: PermissionMode) {
        if (mode === "deny") {
            delete this.#config.browserPermissions;
        } else {
            this.#config.browserPermissions = mode;
        }

        this.save();
    }

    set browserPopups(mode: PopupMode) {
        if (mode === "allow") {
            delete this.#config.browserPopups;
        } else {
            this.#config.browserPopups = mode;
        }

        this.save();
    }

    get artifactPages(): boolean {
        return this.#config.artifactPages ?? true;
    }

    set artifactPages(on: boolean) {
        if (on) {
            delete this.#config.artifactPages;
        } else {
            this.#config.artifactPages = false;
        }

        this.save();
    }

    get browserEval(): boolean {
        return this.#config.browserEval ?? true;
    }

    /** Whether Total Recall reads entries recorded under another provider, and sends them to this one (PP-651). On by default. */
    get crossProviderRecall(): boolean {
        return this.#config.crossProviderRecall ?? true;
    }

    set crossProviderRecall(on: boolean) {
        if (on) {
            delete this.#config.crossProviderRecall;
        } else {
            this.#config.crossProviderRecall = false;
        }

        this.save();
    }

    /** How a CI watch's report or an async interview's answers go while Pi works (PP-761): steer (the default) or queue. */
    delivery(kind: DeliveryKind): DeliveryMode {
        return this.#config.delivery?.[kind] ?? DEFAULT_DELIVERY;
    }

    setDelivery(kind: DeliveryKind, mode: DeliveryMode): void {
        const delivery = { ...this.#config.delivery };

        if (mode === DEFAULT_DELIVERY) {
            delete delivery[kind];
        } else {
            delivery[kind] = mode;
        }

        if (Object.keys(delivery).length === 0) {
            delete this.#config.delivery;
        } else {
            this.#config.delivery = delivery;
        }

        this.save();
    }

    /** Self-compaction's settings for every session (PP-473): the owner's choices over the defaults. */
    get selfCompact(): SelfCompactSettings {
        return { ...SELF_COMPACT_DEFAULTS, ...this.#config.selfCompact };
    }

    /** One of them; a default is kept as no entry. */
    setSelfCompact<K extends keyof SelfCompactSettings>(part: K, value: SelfCompactSettings[K]): void {
        const own: Partial<SelfCompactSettings> = { ...this.#config.selfCompact, [part]: value };

        if (value === SELF_COMPACT_DEFAULTS[part]) {
            delete own[part];
        }

        if (Object.keys(own).length === 0) {
            delete this.#config.selfCompact;
        } else {
            this.#config.selfCompact = own;
        }

        this.save();
    }

    /** How long every session's prompt cache lasts (PP-475): short (the default, 5 minutes) or long (1 hour). */
    get cacheRetention(): CacheRetentionChoice {
        return this.#config.cacheRetention ?? "short";
    }

    set cacheRetention(retention: CacheRetentionChoice) {
        if (retention === "long") {
            this.#config.cacheRetention = retention;
        } else {
            delete this.#config.cacheRetention;
        }

        this.save();
    }

    /** Whether the cache keeper warms a 5-minute prompt cache while a tool runs (PP-209): on by default. */
    get cacheKeeper(): boolean {
        return this.#config.cacheKeeper ?? true;
    }

    set cacheKeeper(on: boolean) {
        if (on) {
            delete this.#config.cacheKeeper;
        } else {
            this.#config.cacheKeeper = false;
        }

        this.save();
    }

    /** Whether the cache keeper warms subscription (OAuth) accounts too (PP-209): on by default. */
    get cacheKeeperSubscriptions(): boolean {
        return this.#config.cacheKeeperSubscriptions ?? true;
    }

    set cacheKeeperSubscriptions(on: boolean) {
        if (on) {
            delete this.#config.cacheKeeperSubscriptions;
        } else {
            this.#config.cacheKeeperSubscriptions = false;
        }

        this.save();
    }

    /** Whether a hook runs (Settings › Hooks, PP-419): the owner's choice, else its default. */
    hookOn(id: HookId): boolean {
        return this.#config.hooks?.[id] ?? hookInfo(id).default;
    }

    /** Turn a hook on or off; its default is kept as no entry. */
    setHookOn(id: HookId, on: boolean): void {
        const hooks = { ...this.#config.hooks };

        if (on === hookInfo(id).default) {
            delete hooks[id];
        } else {
            hooks[id] = on;
        }

        if (Object.keys(hooks).length === 0) {
            delete this.#config.hooks;
        } else {
            this.#config.hooks = hooks;
        }

        this.save();
    }

    set browserEval(on: boolean) {
        if (on) {
            delete this.#config.browserEval;
        } else {
            this.#config.browserEval = false;
        }

        this.save();
    }

    get browserTestSites(): readonly string[] {
        return this.#config.browserTestSites ?? [];
    }

    set browserTestSites(sites: readonly string[]) {
        if (sites.length === 0) {
            delete this.#config.browserTestSites;
        } else {
            this.#config.browserTestSites = [...sites];
        }

        this.save();
    }

    /** Web account providers (PP-632): off by default. */
    get webauthProviders(): boolean {
        return this.#config.webauthProviders === true;
    }

    set webauthProviders(on: boolean) {
        if (on) {
            this.#config.webauthProviders = true;
        } else {
            delete this.#config.webauthProviders;
        }

        this.save();
    }

    get webauthMachine(): string | undefined {
        return this.#config.webauthMachine;
    }

    set webauthMachine(id: string | undefined) {
        if (id === undefined) {
            delete this.#config.webauthMachine;
        } else {
            this.#config.webauthMachine = id;
        }

        this.save();
    }

    get webauthDailyLimit(): number | undefined {
        return this.#config.webauthDailyLimit;
    }

    /** Muse's settings (PP-667), as kept: each absent for its default (off, none). */
    get muse(): Readonly<MuseSettings> {
        return { ...this.#config.muse };
    }

    get sitesEnabled(): boolean {
        return this.#config.sitesEnabled === true;
    }

    set sitesEnabled(on: boolean) {
        if (on) {
            this.#config.sitesEnabled = true;
        } else {
            delete this.#config.sitesEnabled;
        }

        this.save();
    }

    /** A site's settings (PP-670), as kept: each absent for its default. */
    site(id: string): Readonly<SiteSettings> {
        return { ...this.#config.sites?.[id] };
    }

    /** Change some of a site's settings: undefined takes one back to its default. */
    setSite(id: string, changes: Partial<SiteSettings>): void {
        const next: SiteSettings = { ...this.#config.sites?.[id] };

        for (const [key, value] of Object.entries(changes) as [keyof SiteSettings, SiteSettings[keyof SiteSettings]][]) {
            if (value === undefined) {
                delete next[key];
            } else {
                (next as Record<string, unknown>)[key] = value;
            }
        }

        const all = { ...this.#config.sites };

        if (Object.keys(next).length === 0) {
            delete all[id];
        } else {
            all[id] = next;
        }

        if (Object.keys(all).length === 0) {
            delete this.#config.sites;
        } else {
            this.#config.sites = all;
        }

        this.save();
    }

    /** Change some of Muse's settings: undefined takes one back to its default. */
    setMuse(changes: Partial<MuseSettings>): void {
        const next: MuseSettings = { ...this.#config.muse };

        for (const [key, value] of Object.entries(changes) as [keyof MuseSettings, MuseSettings[keyof MuseSettings]][]) {
            if (value === undefined || value === false) {
                delete next[key];
            } else {
                (next as Record<string, unknown>)[key] = value;
            }
        }

        if (Object.keys(next).length === 0) {
            delete this.#config.muse;
        } else {
            this.#config.muse = next;
        }

        this.save();
    }

    set webauthDailyLimit(limit: number | undefined) {
        if (limit === undefined) {
            delete this.#config.webauthDailyLimit;
        } else {
            this.#config.webauthDailyLimit = limit;
        }

        this.save();
    }

    get browserChromeFeatures(): readonly string[] {
        return this.#config.browserChromeFeatures ?? [];
    }

    /** Stealth for the Chrome pi-phone starts (PP-619): on by default. */
    get browserStealth(): boolean {
        return this.#config.browserStealth ?? true;
    }

    get browserNetwork(): boolean {
        return this.#config.browserNetwork ?? false;
    }

    get browserRelay(): boolean {
        return this.#config.browserRelay ?? false;
    }

    set browserRelay(on: boolean) {
        if (on) {
            this.#config.browserRelay = true;
        } else {
            delete this.#config.browserRelay;
        }

        this.save();
    }

    set browserNetwork(on: boolean) {
        if (on) {
            this.#config.browserNetwork = true;
        } else {
            delete this.#config.browserNetwork;
        }

        this.save();
    }

    set browserStealth(on: boolean) {
        if (on) {
            delete this.#config.browserStealth;
        } else {
            this.#config.browserStealth = false;
        }

        this.save();
    }

    set browserChromeFeatures(features: readonly string[]) {
        if (features.length === 0) {
            delete this.#config.browserChromeFeatures;
        } else {
            this.#config.browserChromeFeatures = [...features];
        }

        this.save();
    }

    get designSystem(): string | undefined {
        return this.#config.designSystem;
    }

    set designSystem(id: string | undefined) {
        if (id === undefined) {
            delete this.#config.designSystem;
        } else {
            this.#config.designSystem = id;
        }

        this.save();
    }

    get approvalRule(): ApprovalRule {
        return this.#config.approvals ?? "anyone";
    }

    set approvalRule(rule: ApprovalRule) {
        if (rule === "anyone") {
            delete this.#config.approvals;
        } else {
            this.#config.approvals = rule;
        }

        this.save();
    }

    get disabledExtensions(): readonly string[] {
        return this.#config.disabledExtensions ?? [];
    }

    get enabledExtensions(): readonly string[] {
        return this.#config.enabledExtensions ?? [];
    }

    /** Whether the owner turned a module on or off; undefined when they never chose, so its default applies. */
    extensionChoice(file: string): boolean | undefined {
        if (this.#config.disabledExtensions?.includes(file)) {
            return false;
        }

        if (this.#config.enabledExtensions?.includes(file)) {
            return true;
        }

        return undefined;
    }

    setExtensionEnabled(file: string, enabled: boolean): void {
        const disabled = new Set(this.#config.disabledExtensions ?? []);
        const turnedOn = new Set(this.#config.enabledExtensions ?? []);

        if (enabled) {
            disabled.delete(file);
            turnedOn.add(file);
        } else {
            disabled.add(file);
            turnedOn.delete(file);
        }

        if (disabled.size === 0) {
            delete this.#config.disabledExtensions;
        } else {
            this.#config.disabledExtensions = [...disabled].sort();
        }

        if (turnedOn.size === 0) {
            delete this.#config.enabledExtensions;
        } else {
            this.#config.enabledExtensions = [...turnedOn].sort();
        }

        this.save();
    }

    userByToken(token: string): User | undefined {
        const hash = hashToken(token);

        return this.#config.users.find((user) => sameHash(user.tokenHash, hash));
    }

    userById(id: string): User | undefined {
        return this.#config.users.find((user) => user.id === id);
    }

    addUser(name: string, role: Role, sessions?: string[]): { user: User; token: string } {
        const token = newToken();
        const user: User = {
            id: randomUUID(),
            name,
            role,
            tokenHash: hashToken(token),
            createdAt: Date.now(),
            ...(sessions === undefined ? {} : { sessions: [...sessions] }),
        };

        this.#config.users.push(user);
        this.save();

        return { user, token };
    }

    updateUser(
        id: string,
        patch: Partial<Pick<User, "name" | "lastSeen" | "role" | "sessions" | "tunnel" | "budget" | "team" | "language" | "welcome" | "guide" | "dictation" | "whatsNewSeen" | "appearance" | "avatar" | "listOpens" | "favoriteModels" | "libraryOnRail">>,
    ): void {
        const user = this.userById(id);

        if (user === undefined) {
            return;
        }

        // The owner stays the owner, and nobody else becomes one.
        if (patch.role !== undefined && (user.role === "owner" || patch.role === "owner")) {
            delete patch.role;
        }

        if ("sessions" in patch && user.role === "owner") {
            delete patch.sessions;
        }

        if ("budget" in patch && user.role === "owner") {
            delete patch.budget;
        }

        Object.assign(user, patch);

        if (user.sessions === undefined) {
            delete user.sessions;
        }

        if (user.budget === undefined) {
            delete user.budget;
        }

        if (user.language === undefined) {
            delete user.language;
        }

        if (user.welcome === undefined) {
            delete user.welcome;
        }

        if (user.dictation === undefined) {
            delete user.dictation;
        }

        if (user.whatsNewSeen === undefined) {
            delete user.whatsNewSeen;
        }

        if (user.avatar === undefined) {
            delete user.avatar;
        }

        if (user.listOpens === undefined) {
            delete user.listOpens;
        }

        if (user.libraryOnRail === undefined) {
            delete user.libraryOnRail;
        }

        if (user.favoriteModels === undefined || user.favoriteModels.length === 0) {
            delete user.favoriteModels;
        }

        this.save();
    }

    /** Remove someone (never the owner), the invites they made, which could no longer be used, and their devices. */
    removeUser(id: string): void {
        const leaving = this.userById(id);

        // Their name stays for what they wrote.
        if (leaving !== undefined && leaving.role !== "owner") {
            const former = { ...this.#config.former, [id]: leaving.name };
            const ids = Object.keys(former);

            this.#config.former = Object.fromEntries(ids.slice(Math.max(0, ids.length - 1000)).map((each) => [each, former[each]!]));
        }

        this.#config.users = this.#config.users.filter(
            (user) => user.id !== id || user.role === "owner",
        );

        if (!this.#config.users.some((user) => user.id === id)) {
            this.#config.invites = this.#config.invites?.filter(
                (invite) => invite.createdBy !== id,
            );
            this.#config.devices = this.#config.devices?.filter((device) => device.userId !== id);
        }

        this.save();
    }

    /**
     * A new signed-in device of `userId`, and its token (for its cookie only). The phone's app is one device: a new
     * sign-in of it replaces the one before.
     */
    addDevice(userId: string, name: string, address: string | undefined, app = false): { device: StoredDevice; token: string } {
        const token = newToken();
        const now = Date.now();
        const device: StoredDevice = {
            id: randomUUID(),
            userId,
            tokenHash: hashToken(token),
            name,
            createdAt: now,
            lastSeen: now,
            ...(address === undefined || address === "" ? {} : { address }),
            ...(app ? { app: true as const } : {}),
        };
        const kept = (this.#config.devices ?? []).filter((each) => !(app && each.app === true && each.userId === userId));

        this.#config.devices = [...kept, device];
        this.save();

        return { device, token };
    }

    deviceByToken(token: string): StoredDevice | undefined {
        const hash = hashToken(token);

        return this.#config.devices?.find((device) => sameHash(device.tokenHash, hash));
    }

    deviceById(id: string): StoredDevice | undefined {
        return this.#config.devices?.find((device) => device.id === id);
    }

    /** Every device, or one person's. */
    devices(userId?: string): readonly StoredDevice[] {
        return (this.#config.devices ?? []).filter((device) => userId === undefined || device.userId === userId);
    }

    /** Sign devices out: those `which` picks. Answers how many went. */
    removeDevices(which: (device: StoredDevice) => boolean): number {
        const before = this.#config.devices?.length ?? 0;

        this.#config.devices = (this.#config.devices ?? []).filter((device) => !which(device));

        if (this.#config.devices.length !== before) {
            this.save();
        }

        return before - this.#config.devices.length;
    }

    #deviceSeenSaved = 0;

    /** A device was here: when, and from where. Written to the file at most once a minute (and with any other change). */
    touchDevice(device: StoredDevice, address: string | undefined): void {
        const now = Date.now();
        const moved = address !== undefined && address !== "" && address !== device.address;

        device.lastSeen = now;

        if (moved) {
            device.address = address;
        }

        if (moved || now - this.#deviceSeenSaved > DEVICE_SEEN_SAVE_MS) {
            this.#deviceSeenSaved = now;
            this.save();
        }
    }

    /**
     * A new recovery code for the owner (break glass): shown once, kept only by its sha256, and the one before it ends.
     * Six groups of four letters and digits that cannot be mistaken for one another, about 120 bits.
     */
    newRecoveryCode(): { code: string; createdAt: number } {
        const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
        const bytes = randomBytes(24);
        const letters = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
        const code = letters.match(/.{4}/g)!.join("-");
        const createdAt = Date.now();

        this.#config.recovery = { codeHash: hashToken(code), createdAt };
        this.save();

        return { code, createdAt };
    }

    /** When the owner's recovery code was made; undefined when there is none. */
    get recoveryMadeAt(): number | undefined {
        return this.#config.recovery?.createdAt;
    }

    /** Spend the recovery code: true once for the right one (spaces, dashes, and letter case aside), then never again. */
    useRecoveryCode(code: string): boolean {
        const kept = this.#config.recovery;
        const typed = code.toLowerCase().replace(/[^a-z0-9]/g, "").match(/.{1,4}/g)?.join("-") ?? "";

        if (kept === undefined || !sameHash(kept.codeHash, hashToken(typed))) {
            return false;
        }

        delete this.#config.recovery;
        this.save();

        return true;
    }

    /** A new token for someone who is not the owner: an old-style sign-in that holds their token stops working. */
    rotateUserToken(id: string): void {
        const user = this.userById(id);

        if (user === undefined || user.role === "owner") {
            return;
        }

        user.tokenHash = hashToken(newToken());
        this.save();
    }

    /** Keep a new invite. A person keeps at most `MAX_INVITES` live: beyond that, their oldest ends. */
    addInvite(code: string, invite: Omit<StoredInvite, "codeHash">): void {
        this.#pruneInvites();
        const theirs = (this.#config.invites ?? []).filter(
            (each) => each.createdBy === invite.createdBy,
        );
        const ending = new Set(theirs.slice(0, Math.max(0, theirs.length - MAX_INVITES + 1)));

        this.#config.invites = [
            ...(this.#config.invites ?? []).filter((each) => !ending.has(each)),
            { codeHash: hashToken(code), ...invite },
        ];
        this.save();
    }

    /** A live invite by its code, or undefined when there is none or it expired. */
    invite(code: string): StoredInvite | undefined {
        this.#pruneInvites();
        const hash = hashToken(code);

        return this.#config.invites?.find((invite) => sameHash(invite.codeHash, hash));
    }

    /** Remove an invite, and say whether it was there (and live). */
    removeInvite(code: string): boolean {
        const found = this.invite(code);

        if (found === undefined) {
            return false;
        }

        this.#config.invites = this.#config.invites?.filter((invite) => invite !== found);
        this.save();

        return true;
    }

    #pruneInvites(): void {
        const now = Date.now();
        const live = (this.#config.invites ?? []).filter((invite) => invite.expiresAt >= now);

        if (live.length !== (this.#config.invites ?? []).length) {
            this.#config.invites = live;
            this.save();
        }
    }

    /**
     * Replace the owner token, signing out every device that used the old one. Owner invites not yet used go too: one
     * spent later would hand out the new token.
     */
    rotateOwnerToken(): string {
        const token = newToken();

        this.#config.ownerToken = token;
        const owner = this.#config.users.find((user) => user.role === "owner");

        if (owner !== undefined) {
            owner.tokenHash = hashToken(token);
        }

        if (this.#config.invites !== undefined) {
            this.#config.invites = this.#config.invites.filter((invite) => invite.role !== "owner");
        }

        this.save();

        return token;
    }

    save(): void {
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        const temp = `${this.file}.${process.pid}.tmp`;

        writeFileSync(temp, `${JSON.stringify(this.#config, null, "\t")}\n`, { mode: 0o600 });
        renameSync(temp, this.file);
        chmodSync(this.file, 0o600);
    }
}
