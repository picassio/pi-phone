/**
 * The Pi Pocket server core: one durable Harness over one SQLite file, shared by every session, every subagent, and
 * every connected browser. Browsers attach to a conversation's committed view; nothing a browser sees exists only in
 * memory, except who is connected, who is typing, and which tool calls wait for approval.
 *
 * What people ask of Pi lives in `commands.ts`, the people's side of a session in `collab.ts`, push notifications in
 * `alerts.ts`, provider sign-ins in `providers.ts`, and each conversation's shared live view in `room.ts`.
 */
import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { sshArguments } from "@earendil-works/pi-env";
import { ACCOUNT_PROVIDERS, type AccountChoice, Accounts, baseProvider, isAccountOf, isTeamAccount } from "./accounts.ts";
import { AGY_PROVIDER, type AgyOptions, antigravity } from "./antigravity.ts";
import { AgyMedia, type AgyMediaOptions } from "./antigravity-media.ts";
import { CustomProviders, NO_KEY } from "./custom-providers.ts";
import { DEFAULT_DAILY_LIMIT, SITES, WebAuth } from "./webauth/webauth.ts";
import { webauthDir } from "./webauth/profiles.ts";
import type { SignInBrowser } from "./webauth/login.ts";
import { Muse, MUSE_IMAGE_ID, MUSE_PROVIDER, MUSE_SPEAK, MUSE_VIDEO_ID } from "./muse/muse.ts";
import { checkGcloud, DEFAULT_IDLE_MINUTES, parseRelay, Relay, type RelaySpec } from "./muse/relay.ts";
import { DEFAULT_MIN_SECONDS, DEFAULT_PER_HOUR, siteDir, Sites } from "./sites/sites.ts";
import { SiteStore } from "./sites/store.ts";
import { sitesExtension } from "./sites/tools.ts";
import { CODEX_PROVIDER, ImageGen, type ImageGenOptions } from "./image-gen.ts";
import { JEV_ID, JevModels } from "./jev.ts";
import { Videos, type VideosOptions } from "./video-gen.ts";
import { ALL_VOICES, Audio, type AudioOptions, m4aArgs, wavOf } from "./audio.ts";

/** What a voice's sample says, in the person's language. */
const AUDIO_SAMPLES: Record<"vi" | "zh-CN" | "en", string> = {
    vi: "Xin chào, đây là giọng đọc Pi sẽ dùng khi đọc văn bản thành tiếng cho bạn.",
    "zh-CN": "你好，这是 Pi 为你朗读文字时会用的声音。",
    en: "Hello, this is the voice Pi will use when it reads text aloud for you.",
};
import { TeamAccountsClient } from "./team-accounts.ts";
import { TeamMachinesClient } from "./team-machines.ts";
import { machinePaths } from "./machine-paths.ts";
import { PhoneSettingsFile } from "./phone-settings.ts";
import { UsageLimits, type UsageWindow, windowsOf } from "./usage-limits.ts";
import { LimitGate, type LimitTuning, noWait, type WaitView, type Waiting } from "./limit-gate.ts";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { clampThinkingLevel, getCurrentSystemMessage, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
    formatSkillsForPrompt,
    getAgentDir,
    ModelRuntime,
    readStoredCredential,
    resolveModelScopeWithDiagnostics,
    SettingsManager,
    type Skill,
} from "@earendil-works/pi-coding-agent";
import {
    type AgentChange,
    AgentDoc,
    type AgentState,
    configure,
    ResetEntry,
    type Submission,
    type SubmissionDraft,
    type CommitPublication,
    type Conversation,
    type ConversationId,
    type Cursor,
    createRegistry,
    defineExtension,
    type DocumentCommitChange,
    type EntryRecord,
    GenerationTask,
    Harness,
    type HarnessSettings,
    hook,
    LiveDoc,
    type LiveState,
    ProviderDoc,
    type Registry,
    type Storage,
    type SubmissionId,
    ToolTask,
    type Tx,
    UsageDoc,
    type UsageState,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import {
    createBashTool,
    createEditTool,
    createReadTool,
    createWriteTool,
} from "@earendil-works/pi-durable/tools";
import { Attribution, type Missing } from "./attribution.ts";
import { inBatchOrder } from "./batch-order.ts";
import { Collab, REACTIONS } from "./collab.ts";
import { Commands } from "./commands.ts";
import { compactionReader, type ReserveModel } from "./compaction.ts";
import { CompactionTail } from "./compaction-tail.ts";
import { QUIET_CHOICES, withQuietLimit } from "./deadline.ts";
import { DELIVERY_KINDS, DELIVERY_MODES, type DeliveryKind, type DeliveryMode } from "./deliver.ts";
import { readAvatar, removeAvatar, saveAvatar } from "./avatars.ts";
import { APP_ROOT, APPEARANCE_DEFAULTS, type AppearanceOptions, ConfigStore, type ModelChoice, type MuseSettings, type User, type WelcomeState } from "./config.ts";
import { upgradedModel, upgradedSpec } from "./model-upgrade.ts";
import { CODEMODE_MODES, type CodemodeMode, CONTEXT_PARTS, type ContextPart, type ContextPolicy, contextMode, resolveContextPolicy } from "./context-policy.ts";
import { DEFERRED_EXTENSION, deferredToolsExtension } from "./deferred-tools.ts";
import { McpServers } from "./mcp/config.ts";
import { McpManager, type McpWhere } from "./mcp/manager.ts";
import { mcpExtension, McpToolCache } from "./mcp/tools.ts";
import { McpOAuth } from "./mcp/oauth.ts";
import { mcpEnable, mcpImport, type McpPageHost, mcpSave, mcpTest, type McpView, mcpView } from "./mcp/page.ts";
import { type ResolvedSubagentDefaults, resolveSubagentDefaults, SESSION, SUBAGENT_PARTS, type SubagentPart, untilText, withPart } from "./subagent-defaults.ts";
import {
    ArtifactBodyDoc,
    type ArtifactMeta,
    ArtifactsDoc,
    type ArtifactType,
    AuthorsDoc,
    ChatDoc,
    type ChatMessage,
    DecisionsDoc,
    FolderFavoritesDoc,
    KeptPagesDoc,
    SessionGroupsDoc,
    type SessionGroupsOf,
    type SessionMeta,
    SessionsDoc,
    SpendDoc,
    type RetiredSubagent,
    type SubagentRecord,
    SubagentsDoc,
    subagentNameOf,
    ReviewLoopDoc,
    type Turns,
    TurnsDoc,
} from "./docs.ts";
import type { Right, StepCheck } from "./step-check.ts";
import { stopped } from "./stopped.ts";
import { describe, HttpError } from "./errors.ts";
import { HOOK_IDS, HOOKS, type HooksView, isHookId } from "./hooks.ts";
import { ExtensionCommands } from "./extension-commands.ts";
import { ExtensionWebs, mayUse } from "./extension-web.ts";
import { defang, quoted } from "./fence.ts";
import { cardFills, savedSignIn } from "./extensions/browser.ts";
import { FolderFavorites } from "./folder-favorites.ts";
import { KeptPages } from "./kept-pages.ts";
import { SessionGroups } from "./session-groups.ts";
import { AutoCompact, checkCompactAt } from "./auto-compact.ts";
import { CacheKeeper } from "./cache-keeper.ts";
import { type CacheRetentionChoice, checkCacheRetention, installCacheRetention } from "./cache-retention.ts";
import { SelfCompact } from "./self-compact.ts";
import { ColdSubagents } from "./cold-subagent.ts";
import { RETIRE_DAYS, SubagentRetirement } from "./subagent-retire.ts";
import { stallChoices, type StallPart } from "./stall-facts.ts";
import { withAssistant } from "./assistant.ts";
import { type CallPlan, type CallStart, chatgptAccount, type VoiceEndpoints, type VoiceMode, VOICES, VoiceService, isVoiceMode, voiceInstructions, withVoice, wordsHint } from "./voice.ts";
import { GitHubLogin } from "./github-login.ts";
import { PiHandoff } from "./pi-handoff.ts";
import { clockText, inLanguage, inZone, type PhoneEvent, PhoneEvents, type Said, said } from "./phone-events.ts";
import { PastedKeys } from "./pasted-keys.ts";
import { Progress } from "./progress.ts";
import { localEngine } from "./media.ts";
import { resolveLanguage, translator } from "./i18n.ts";
import { newestBig, WHATS_NEW_DIR, type WhatsNew } from "./whats-new.ts";
import {
    DESIGN_MACHINE_SKILLS,
    DESIGN_MODULE,
    DESIGN_SKILLS,
    DESIGN_SYSTEM_ID,
    designSystemPrompt,
    findDesignSystem,
    listDesignSystems,
    type DesignSystems,
} from "./design-systems.ts";
import { WebPush } from "./web-push.ts";
import { Forwards } from "./forwards.ts";
import { SessionControl } from "./session-control.ts";
import { SessionFeed, type SessionSource } from "./session-feed.ts";
import { type DropInData, ExtensionData } from "./extension-data.ts";
import { SessionSearch } from "./session-search.ts";
import { TotalRecall } from "./total-recall.ts";
import { SessionRemoval } from "./session-remove.ts";
import { SessionRoutes } from "./session-routes.ts";
import { SessionFreeze } from "./session-freeze.ts";
import { closePlaceWorktree, mergePlaceWorktree, placeWorktree, worktreeState } from "./place-worktrees.ts";
import { maintainAtStart, StorageCleanup } from "./storage-cleanup.ts";
import { APP_DATABASE, moveAppTables } from "./app-database.ts";
import { ExtensionSessions } from "./extension-sessions.ts";
import { Para } from "./para.ts";
import { CAPTURE_EXTENSION, ParaCapture } from "./para-capture.ts";
import { PiSessions } from "./pi-sessions.ts";
import { type Machine, Machines } from "./machines.ts";
import { cuDriverStart, exportsOf, MachineTools, machineSkillsDir, RELAY_TOOL, sessionEnvOf, TOOLS_BIN, toolsOffered } from "./machine-tools.ts";
import {
    EXTENSION_WAIT_MS,
    type ExtensionState,
    extensionFolder,
    findProfile,
    openFolderScript,
    PROFILES_SINCE,
    type ProfileChoice,
    profileLine,
    type RelayAccess,
    RelayEngine,
    RelayHost,
    relayPlace,
    relayReport,
    type RelayStatus,
} from "./browser/relay-engine.ts";
import { MachineSkills, machineSkillsText, type SkillBundle, skillBundle } from "./machine-skills.ts";
import { FORMAL_MODULE, FORMAL_SKILLS } from "./formal-checks.ts";
import { BUILDER_MODULE, BUILDER_SKILLS } from "./extension-builder.ts";
import { PSTACK_MODULE, PSTACK_SKILLS } from "./pstack.ts";
import { reviewTargets } from "./review.ts";
import { changedSince, composeFeedback, diffSince, makeCheckpoint, newComment, snapshotTree } from "./review-loop.ts";
import { type CrdRun, CrdError } from "./crd.ts";
import { renderRequest, type RenderOptions, Screenshots, type Shot } from "./screenshots.ts";
import { renderInTabs } from "./tab-render.ts";
import { FilePages } from "./file-pages.ts";
import {
    BROWSER_DIR,
    checkProxy,
    CHROME_FEATURES_MAX,
    type ChromeProfile,
    FACTS_FILE,
    MACHINE_BROWSER_MODES,
    type MachineAccess,
    type MachineBrowserMode,
    MachineEngine,
    parseChromeFeatures,
    readChromeProfiles,
} from "./browser/machine-engine.ts";
import { parseTestSites, TEST_SITES_MAX } from "./test-sites.ts";
import { BrowserPlaces, BrowserSites, BrowserSizes, renderTabs, SessionEngine, TabOwners } from "./browser/session-engine.ts";
import { activePortScript, AttachedEngine, type BrowserEndpoint, connectBrowser, inspectScript, isOwnProfile, processKnown, profileFromInspect } from "./browser/attached-engine.ts";
import { factsOf } from "./browser/stealth/identity.ts";
import { checkPolicy, EXTENSIONS as POLICY_EXTENSIONS, PolicyStore } from "./policy.ts";
import { installImageGuard } from "./image-guard.ts";
import { appSettings } from "./settings-registry.ts";
import { type BrowserEngine, type BrowserFrame, type FrameSize, PERMISSION_MODES, type PermissionMode, PhoneEngine, PiBrowser, POPUP_MODES, type PopupMode } from "./browser/pi-browser.ts";
import { PhoneRequests } from "./phone-requests.ts";
import { requestPerson } from "./requests.ts";
import { PhoneControl } from "./phone-control.ts";
import { ComputerControl, type ComputerControlOptions, shellWord } from "./computer-control.ts";
import { driverBackend } from "./computer/backend.ts";
import { DriverClients } from "./computer/driver-client.ts";
import { openProgram } from "./computer/sign.ts";
import { askSessionModel, chargeSession } from "./side-model.ts";
import { OfficeCli, type OfficeCliOptions } from "./officecli.ts";
import { isRemote, parsePlace, Places } from "./places.ts";
import { candidateOnMachine, MediaStore, type MediaPlace } from "./media-store.ts";
import { MachineMedia } from "./media-sync.ts";
import type { MediaMovePlan } from "./media-move.ts";
import { SshKeys } from "./ssh-keys.ts";
import { SshAgent } from "./ssh-agent.ts";
import { namesIn, Secrets } from "./secrets.ts";
import { CommandEnvs, HiddenValues } from "./hidden.ts";
import { CoreSecrets } from "./core-secrets.ts";
import { ask, askedAt, checkValues } from "./extension-points.ts";
import type { Tailnet } from "./tailnet.ts";
import { WebSearch } from "./web/access.ts";
import { XAI_PROVIDER, XSearch } from "./web/x-search.ts";
import { XaiMedia, type XaiMediaOptions } from "./xai-media.ts";
import { InterviewHelpers } from "./interview-helpers.ts";
import { checkDraft, type Interview, interviewEndedText, InterviewsDoc, markStopped } from "./interviews.ts";
import type { JsonValue } from "@earendil-works/chord/json";
import { ANSWER_KEY, MAX_ANSWER_STATE_BYTES, MAX_ANSWER_STATES, OpenUiStateDoc } from "./openui.ts";
import {
    type ApprovalAnswer,
    type ApprovalRequest,
    Approvals,
    type DocumentsProvider,
    type EndedStep,
    endedText,
    type PocketHost,
    type RelayProfileForm,
    type StepHold,
    type WebAccess,
} from "./host.ts";
import { pendingApprovalsFor } from "./pending-approvals.ts";
import { TurnNotes } from "./turn-notes.ts";
import { leaveOutRefusedTurn, markRefusals } from "./refusals.ts";
import { Inbox, type InboxDelivery } from "./inbox.ts";
import { teammateMayUseMachines } from "./extensions/sharing.ts";
import { waitForLock } from "./lock.ts";
import { LIVE_VERSION, pendingUpgrade, SAFETY_COPY_DAYS, safetyCopyBeforeUpgrade, UPGRADE_PI, UPGRADED_SCHEMA, upgradeDatabase } from "./storage-upgrade.ts";
import { createModelRuntime } from "./pi-only-providers.ts";
import { startupStep } from "./startup-step.ts";
import { isThinkingLevel, modelList, resolveModel, THINKING_LEVELS } from "./models.ts";
import { configureHttp } from "./net.ts";
import { type ClientEntry, type LimitOffer, projectEntry, snippet } from "./projection.ts";
import { VOICE_PREFIX, WIKI_BLOCK } from "./entry-format.ts";
import { VOICE_TOOLS, VoiceBridge } from "./voice-bridge.ts";
import { expandPromptTemplate, loadPromptTemplates, type PromptTemplate, readTemplate, type SkillCommand } from "./prompts.ts";
import {
    Library,
    libraryFiles,
    type LibraryFiles,
    type LibraryItem,
    type LibraryKind,
    libraryKind,
    libraryPin,
    type LibraryPin,
    type LibraryVersion,
    type PinnedItem,
    type PinPlace,
    type PinView,
} from "./library.ts";
import { SavedPrompts } from "./saved-prompts.ts";
import { Projects, type Task, type TaskState } from "./projects.ts";
import { BASE_THEME, Themes } from "./themes.ts";
import { THEME_ID } from "./themes/format.ts";
import { measureModelStreams } from "./timing.ts";
import { Providers } from "./providers.ts";
import { type ExtensionInfo, ExtensionLoader, prepareDropInFolder, Refused } from "./reload.ts";
import { type DropInPackage, removeModule, replacedBy, writePackage } from "./drop-in-install.ts";
import { MADE_PREFIX } from "./made-drop-ins.ts";
import { ResendTask } from "./resend.ts";
import { BetterHelperDoc, BetterTask, helperToolHook } from "./better.ts";
import { BetterRuns } from "./better-runs.ts";
import { type Client, reportingOf, Room, ROOM_DOCS, type SubagentModel, subagentView } from "./room.ts";
import { Schedules } from "./schedules.ts";
import { Goals } from "./goals.ts";
import { listHash } from "./list-hash.ts";
import { FEED_PREFIX, FEED_PROTOCOL, type FeedName, type FeedSnapshot, feedRef, forgetFeed, isFeed, sendFeed, snapshotOf } from "./feeds.ts";
import { Shell } from "./shell.ts";
import { BackgroundProcesses } from "./background.ts";
import { type JobView, Jobs, jobView } from "./jobs.ts";
import { jobsHost, processesHost, runningBoard } from "./running.ts";
import {
    loadSessionSkills,
    machineToolSkills,
    projectDistrusted,
    type ProjectTrust,
    readProjectTrust,
    saveProjectTrust,
    type SkillSources,
    type TrustChoice,
} from "./skills.ts";
import { Spend } from "./spend.ts";
import { Transcripts } from "./transcripts.ts";
import { machineTempFolders, phoneTempFolders } from "./ui-reminder.ts";
import { Workspace } from "./workspace.ts";
import { whyUnanswered } from "./subagent-runs.ts";
import { countWork, encodeEvent } from "./work.ts";
import { BOARD_REF, MAX_TAB_REFERENCES, PAGE_PREFIX, REFERENCE, References, SHEET_PREFIX, sessionRef } from "./references.ts";

const context = BACKGROUND_CONTEXT;

/** How other devices reach this server, as reported by the launcher (`bin/pi-pocket.js`). */
export type AccessInfo = {
    mode: string;
    label: string;
    /** The address other devices should use, such as a tunnel's public https URL. */
    url?: string;
};

/** How long the server waits, when it stops, for extension modules' cleanups that wait. */
const CLEANUP_LIMIT_MS = 3000;
/** A session's tabs in Pi's browser close after this long unused (PP-13): each costs memory on the phone or a machine. */
export const BROWSER_IDLE_MS = 30 * 60_000;
/** How often idle tabs are looked for. */
const BROWSER_SWEEP_MS = 60_000;
/** How often Running now is worked out for a person while a tab of theirs has it open (PP-728): what its poll was. */
const RUNNING_BEAT_MS = 2000;
/** A notice the same as one a tab got this long ago at most is folded into it (PP-728): a burst shows once. */
const NOTICE_FOLD_MS = 1500;
/**
 * Who sees the same session list and subagents board (PP-728): the owner (whose rows say what only they know, such as a
 * session gone to Pi on a machine), everyone else who sees every session, or one person's own sessions.
 */
const audienceOf = (user: User): string => (user.sessions !== undefined ? `user:${user.id}` : user.role === "owner" ? "owner" : "");
/** The extension module with the subagent tool, rebuilt when the models subagents may use change. */
const SUBAGENTS_FILE = "subagents.ts";
const WEB_FILE = "web.ts";
/** pi-phone's own skills (getting-started, ui-verify), and Effective HTML's: in every session. */
const APP_SKILLS = join(APP_ROOT, "src", "skills");
const EFFECTIVE_HTML_SKILLS = join(APP_ROOT, "third_party", "effective-html", "skills");
/** The most models the owner may allow subagents besides their session's own. */
const MAX_SUBAGENT_MODELS = 50;
/** The hours a run may wait for a provider's limit, as the owner may choose them (0: not at all). */
const LIMIT_WAIT_CHOICES = [0, 1, 6, 12, 24];

/**
 * The most conversations a tab gets live peeks for at once: the sessions on its screen, and the subagents working
 * there, each row asking for its own as the tiles do.
 */
export const MAX_PEEKS = 20;
/** The most conversations a tab shows in cards at once (PP-712): those in sight, near enough to read. */
export const MAX_TALKS = 12;
/**
 * How a run that failed leaves its messages: the model or its provider answered with an error, no model was there to
 * ask, the run broke, or the server stopped while the model answered and no retry was left (`interrupted`, since Pi
 * Durable 1.5). Stopped (`aborted`), cleared (`reset`), and replaced (`stale`) runs did not fail.
 */
const FAILED_RUN = new Set(["model_error", "no_model", "faulted", "interrupted"]);
/** A tool's error that a database gave (SQLite's words): logged, as a person cannot see it (PP-382). */
const DATABASE_ERROR = /database is locked|database table is locked|SQLITE_[A-Z]|database disk image is malformed|disk I\/O error|no such table/i;

/** A conversation's subagents document, as far as the app reads it. */
type SubagentsValue = {
    agents?: Record<string, SubagentRecord>;
    outbox?: readonly { name: string }[];
    sending?: { reports: readonly { name: string }[] };
    retired?: readonly RetiredSubagent[];
};

type SubagentsOf = { agents: Record<string, SubagentRecord>; reporting: Set<string>; retired: readonly RetiredSubagent[] };

/** One subagent on the subagents board: the subagents bar's view, the session it works in, and the call it waits on. */
export type SubagentEntry = ReturnType<typeof subagentView> & {
    id: number;
    waiting?: true;
    approval?: { tool: string; subject: string };
};

/** Where a subagent is. Waiting for an approval comes before working: it is working, held up. */
export type SubagentState = "waiting" | "working" | "failed" | "stopped" | "done";

export function subagentState(entry: SubagentEntry): SubagentState {
    if (entry.waiting === true) {
        return "waiting";
    }

    if (entry.busy) {
        return "working";
    }

    return entry.stopped === true ? "stopped" : entry.failed === true ? "failed" : "done";
}

/**
 * On the subagents board, a session's finished subagents (done, stopped, or failed and dealt with) past this many, the
 * oldest, are left out: the session list counts them, and the board says how many more there are. Those that work,
 * wait, failed with nobody dealing with it yet, or have a report on its way always show.
 */
const BOARD_FINISHED = 24;

/** How long a read of Pi's settings serves skills and trust before it is read again. */
const SETTINGS_STALE_MS = 30_000;

/** A session's subagents as the board gets them: all but its oldest finished ones past `BOARD_FINISHED`. */
function forBoard(entries: readonly SubagentEntry[]): SubagentEntry[] {
    const finished = (entry: SubagentEntry) =>
        entry.reporting !== true &&
        (["done", "stopped"].includes(subagentState(entry)) ||
            (subagentState(entry) === "failed" && entry.dealt === true));
    const done = entries.filter(finished);

    if (done.length <= BOARD_FINISHED) {
        return [...entries];
    }

    const when = (entry: SubagentEntry) => entry.answeredAt ?? entry.askedAt ?? 0;
    const kept = new Set(done.sort((a, b) => when(b) - when(a)).slice(0, BOARD_FINISHED));

    return entries.filter((entry) => !finished(entry) || kept.has(entry));
}

/** The most models a person stars (PP-350). */
const MAX_FAVORITE_MODELS = 100;

/** A model as a favorite names it: `provider/modelId`, checked for its form only (a model signed out keeps its star). */
function modelSpec(model: unknown): string {
    if (typeof model !== "string" || !/^[^/\s]{1,100}\/\S{1,200}$/.test(model)) {
        throw new HttpError(400, "A model is provider/modelId, such as anthropic/claude-opus-4-5.");
    }

    return model;
}

/** How many sessions All artifacts reads at once (PP-349). */
const OVERVIEW_BATCH = 8;

/** One artifact in All artifacts (PP-349): where it is, and which of its versions is the current one. */
export type ArtifactOverviewEntry = {
    session: number;
    sessionTitle: string;
    id: string;
    title: string;
    type: ArtifactType;
    /** The number of the latest version: the one a person sees first, and a kept page shows. */
    current: number;
    /** How many versions there are. */
    versions: number;
    size: number;
    updatedAt: number;
};

/** How much of a failed run's reason the session list carries: it goes to every tab on each change. */
const FAILURE_TEXT = 120;
/** How much of a waiting call the session list carries (a tile's peek has more): enough to tell calls apart. */
const ASK_SUBJECT = 200;
const ASK_REASON = 200;
/** The most failed subagents a session's row names: the list goes to every tab. */
const FAILED_AGENTS = 5;

/** The call a session waits on, as its row in the session list carries it (Priority's Needs you, PP-346). */
type SessionAsk = {
    id: string;
    conversationId: number;
    tool: string;
    subject: string;
    reason: string;
    requestedBy?: string;
    /** Only this person or the owner may allow it (PP-574). */
    allowedBy?: string;
    /** A card with more to answer than allow or deny (a secret, an interview, a machine): answered on its card. */
    form?: true;
    /** The step its row's Allow and Deny name (PP-729). */
    step?: number;
    /** When it asked (the server's clock). */
    at: number;
    /** How many calls wait in the session, its subagents' too. */
    count: number;
};

/**
 * A session's failed subagents that nobody dealt with, newest first: what the list's Dismiss needs (the failure is named
 * by when it failed, as `dismissSubagent` takes it). Stopped ones did not fail, and the rest are dealt with.
 */
function failedSubagents(entries: readonly SubagentEntry[]): { name: string; conversationId: number; at: number }[] {
    return entries
        .filter((entry) => subagentState(entry) === "failed" && entry.dealt !== true)
        .sort((a, b) => (b.answeredAt ?? 0) - (a.answeredAt ?? 0))
        .slice(0, FAILED_AGENTS)
        .map((entry) => ({ name: entry.name, conversationId: Number(entry.conversationId), at: entry.answeredAt ?? 0 }));
}

/**
 * How many of a session's subagents are in each state, without the empty ones, and how many of those that failed a
 * person dealt with (`dealt`): the rest need someone. Undefined for none at all.
 */
function countSubagents(
    entries: readonly SubagentEntry[],
): (Partial<Record<SubagentState, number>> & { dealt?: number }) | undefined {
    if (entries.length === 0) {
        return undefined;
    }

    const counts: Partial<Record<SubagentState, number>> & { dealt?: number } = {};

    for (const entry of entries) {
        const state = subagentState(entry);

        counts[state] = (counts[state] ?? 0) + 1;

        if (state === "failed" && entry.dealt === true) {
            counts.dealt = (counts.dealt ?? 0) + 1;
        }
    }

    return counts;
}

/** A machine as Pi's browser needs it (PP-274): connected or not, its system, and its setting `browser.machineMode`. */
export type BrowserMachineInfo = {
    id: string;
    name: string;
    connected: boolean;
    platform?: string;
    browserMode?: MachineBrowserMode;
    chromeProfile?: string;
    /** The Chrome relay machine tool's version installed there (PP-636). */
    relay?: string;
};

export interface OpenOptions {
    dataDir: string;
    defaultCwd: string;
    supervised: boolean;
    log?: (line: string) => void;
    /** How long opening waits for a live holder of the data directory's lock to let go (`waitForLock`); default 10 s. */
    lockWaitMs?: number;
    /** Tests register scripted providers here. */
    configureModels?: (models: ModelRuntime) => void;
    /** Tests shorten the limit gate's waits (`limit-gate.ts`). */
    limits?: Partial<LimitTuning>;
    /** How plan limits are asked (`usage-limits.ts`); tests answer for the providers. */
    usageFetch?: typeof fetch;
    /** The providers that may have more accounts, and how to make each (`accounts.ts`); tests use their scripted one. */
    accountProviders?: ConstructorParameters<typeof Accounts>[2];
    /** Google Antigravity, signed in as agy signs in (`antigravity.ts`, PP-555): tests answer for Google. */
    antigravity?: Partial<AgyOptions>;
    /** Antigravity's images and dictation (`antigravity-media.ts`, PP-556/557): tests answer for Cloud Code and the gRPC stream. */
    agyMedia?: Partial<Pick<AgyMediaOptions, "send" | "dictationUrl" | "idleMs">>;
    /** The clock durable work runs by, such as scheduled messages. Tests move it ahead. */
    now?: () => number;
    /** How often to look whether the clock jumped ahead, in milliseconds (`#watchClock`, PP-647). Tests make it short. */
    clockCheckMs?: number;
    /** The home folder, whose `.agents/skills/` every session has. Undefined is Pi's: `$HOME`. Tests use their own. */
    home?: string;
    /**
     * The phone's temp folders, whose files the UI reminder leaves out (PP-446): default `/tmp`, `~/tmp`, `$TMPDIR` and
     * `os.tmpdir()` (`phoneTempFolders`). Tests, whose folders are all under the system's temp folder, give their own.
     */
    tempFolders?: readonly string[];
    /**
     * Folders on machines whose files go away by themselves (PP-587): a picture read there is kept in the machine's
     * media folder, never named by its file. Default `/tmp`, `/var/tmp`, `/dev/shm` and `.cache` folders; tests, whose
     * machine folders are under `/tmp`, give their own.
     */
    machineTempFolders?: RegExp;
    /** OfficeCLI as tests stand it in (a binary of their own); default the bundled one, on Android. */
    officecli?: Omit<OfficeCliOptions, "dataDir">;
    /** Where Pi's browser comes from: the phone's WebView unless a test or a computer gives another (a Chrome). */
    browserEngine?: BrowserEngine;
    /**
     * The machines Pi's browser runs on (PP-274): the app's connected machines, through pi-env's daemon and the app's ssh
     * forwards, unless a test stands machines in.
     */
    browserMachines?: { list(): BrowserMachineInfo[]; access(id: string): MachineAccess };
    /** Where the release notes are (`whatsnew/<version>.md`, PP-235); tests give their own. Default: the app's. */
    whatsNewDir?: string;
    /** Computer control's machines, how it runs a script on one (PP-178) and opens a port of one (PP-179): the app's machines, ssh and forwards, unless a test gives its own. */
    computer?: Pick<ComputerControlOptions, "machines" | "launch" | "forward" | "run" | "writeFile" | "idleEndMs" | "refreshMs" | "driver" | "open">;
    /** How Chrome Remote Desktop's scripts run on a machine (PP-263): its pi-env daemon, unless a test stands in a machine. */
    crdRun?: CrdRun;
    /** The owner token to have (`ConfigStore`): the server edition's gateway gives each person's container its own. */
    ownerToken?: string;
    /**
     * Behind the server edition's gateway (PP-21): accounts, sign-out, people and devices are the gateway's, so the page
     * offers the gateway's account page for them.
     */
    gateway?: boolean;
    /**
     * The gateway's internal address (PP-40), for the services pi-phones share there (the team's boards). Given with
     * `ownerToken`, which is how the gateway knows this pi-phone.
     */
    gatewayUrl?: string;
    /** Where OpenAI is and whose sign-in voice uses (`voice.ts`): tests stand in a fake OpenAI and a token. */
    voice?: { endpoints?: VoiceEndpoints; auth?: (account: string) => Promise<{ token: string; account?: string } | undefined>; fetch?: typeof fetch };
    /** Where ChatGPT's and OpenRouter's image endpoints are, and whose ChatGPT sign-in (`image-gen.ts`): tests stand in fakes. */
    images?: Partial<Pick<ImageGenOptions, "endpoints" | "fetch" | "codexAuth">>;
    videos?: Partial<Pick<VideosOptions, "endpoints" | "fetch" | "pollMs">>;
    audio?: Partial<Pick<AudioOptions, "endpoints" | "auth">>;
    /** Where xAI's media endpoints are, the sign-in's token and the plan's usage (`xai-media.ts`, PP-666): tests stand in fakes. */
    xaiMedia?: Partial<XaiMediaOptions>;
    /** How Jev and OpenRouter's list of its models are reached (`jev.ts`, PP-312): tests stand in a fake OpenRouter. */
    jev?: { fetch?: typeof fetch };
}

/** A Codex token's ChatGPT account, as voice sends it. */
function withAccount(token: string): { account?: string } {
    const account = chatgptAccount(token);

    return account === undefined ? {} : { account };
}

/** A send limit as given: a whole number of 1 to 10000 an hour, or null for none. */
function checkSendLimit(limit: unknown): number | null {
    if (limit === null) {
        return null;
    }

    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 10_000) {
        throw new HttpError(400, "The limit is a whole number from 1 to 10000 an hour, or null for none.");
    }

    return limit;
}

export class PocketApp {
    readonly config: ConfigStore;
    readonly approvals = new Approvals((id) => this.attribution.requesterOf(id));
    /** The newest `#cancelRevoked` (an access change's): for tests to wait on. */
    revoking: Promise<void> = Promise.resolve();
    /** What the app's background service notifies the owner of (`phone-events.ts`). */
    readonly phoneEvents = new PhoneEvents((text, session) => this.secrets.redact(text, session));
    /** What Pi does in every session, for the phone's notification and floating board (`progress.ts`, PP-283). */
    readonly progress = new Progress({
        busy: () => this.busyConversations(),
        approvals: () => this.approvals.all(),
        title: (id) => this.#progressTitle(id),
        rootOf: (id) => this.rootOf(id),
        cwd: (id) => this.sessionMeta(id)?.cwd,
        since: (id) => this.#busySince.get(id),
        peek: async (id) => {
            // Its newest steps, as a peek tile reads them: from its view, opened for this when no tab has it open.
            const open = this.openRoom(id);

            try {
                const room = await (open ?? this.room(id));

                try {
                    return room.peek()?.lines;
                } finally {
                    if (open === undefined) {
                        this.releaseRoom(room);
                    }
                }
            } catch {
                return undefined;
            }
        },
        doneSince: (at) => this.phoneEvents.countSince("done", at),
        // Sessions (not subagents, not archived) whose run ended since then, as the session list marks them (PP-287).
        finished: (at) =>
            [...this.#endedAt]
                .filter(([id, endedAt]) => endedAt >= at && !this.#busy.has(id) && this.rootOf(id) === id && this.sessionMeta(id)?.archived !== true)
                .map(([id, endedAt]) => ({ id, endedAt, failed: this.#failed.has(id) })),
        now: () => Date.now(),
    });
    /** The same, as push notifications to the browsers that turned them on (`web-push.ts`, PP-127). */
    readonly webPush: WebPush;
    /** Pictures of pages, rendered by the app's service on the phone (`screenshots.ts`). */
    readonly screenshots = new Screenshots();
    /** Keys to the files beside a session's HTML page, for the page (`file-pages.ts`). */
    readonly filePages = new FilePages();
    /** What the app's service does for Pi's browser: make and remove its WebView (`PiBrowser.java`). */
    readonly browserRequests = new PhoneRequests("Pi's browser");
    /** Pi's browser on the phone (`browser/pi-browser.ts`): the pages Pi uses, that the owner watches and can take over. */
    /** The phone's browser engine (`PiBrowser.java`'s WebViews), shared by every session's browser on the phone. */
    readonly #phoneEngine: BrowserEngine;
    /** The same, when it is the phone's own WebViews (not a Chrome given instead: tests, the server edition). */
    readonly #phoneWebView: PhoneEngine | undefined;
    readonly #whatsNewDir: string;
    /** pi-phone's own settings (`phone.json`): the Claude Code billing patch. */
    readonly phoneSettings: PhoneSettingsFile;
    /** Start the server again (the HTTP layer's, under the pi-phone app): Pi's server.restart action. */
    restart: (() => void) | undefined;
    /** Pi's browsers on machines, by machine id: a Chrome there for sessions working there, made on first use. */
    /** Each machine's browser engine (a Chrome there, one profile), made on first use. */
    readonly #machineEngines = new Map<string, BrowserEngine>();
    /** Pi's browsers, one per place and session (`<place>#<session>`), each with its own tabs there (PP-13). */
    readonly #browsers = new Map<string, PiBrowser>();
    /** Which session owns each tab of each place's engine. */
    readonly #tabOwners: TabOwners;
    /** The size each session's browser lays pages out at (PP-18). */
    readonly #browserSizes: BrowserSizes;
    /** The sites each session's browser showed (PP-504), whose screenshots render with its sign-in. */
    readonly #browserSites: BrowserSites;
    /** Where each session browses when it chose (PP-274): the phone, or a machine. */
    readonly #browserPlaces: BrowserPlaces;
    /** Browsers Pi attached to (`browser_attach`, PP-274), by session: one each, while the server runs. */
    readonly #attached = new Map<number, { place: string; engine: AttachedEngine; machine: string }>();
    /** The Chrome relay's hosts (PP-636), by machine id: one each, while pi-phone holds it; and those starting. */
    readonly #relays = new Map<string, RelayHost>();
    readonly #relayStarts = new Map<string, Promise<RelayHost>>();
    /** The Chrome profiles seen on each machine's relay in this server's life (PP-642): waited for at the next use. */
    readonly #relaySeen = new Map<string, Set<string>>();
    /**
     * Web account providers (PP-632), while the setting `webauth.providers` is on; and the sign-ins' browsers the
     * Browser panel shows (`webauth:<site>#<session>`), none of them in `#browsers` or `TabOwners`.
     */
    #webauth: WebAuth | undefined;
    /** Muse for images, videos and speech (PP-667), while `muse.enabled` is on; and its relay, Muse on or off. */
    #muse: Muse | undefined;
    #museRelay: Relay | undefined;
    readonly #signInBrowsers = new Map<string, PiBrowser>();
    /** Test machines for Pi's browser, if a test gave them. */
    readonly #browserMachinesOption: OpenOptions["browserMachines"];
    /** The sweep that closes idle sessions' tabs, and those of sessions archived or deleted. */
    #browserSweep: NodeJS.Timeout | undefined;
    /** The clock watch (PP-647): looks every `#clockCheckMs` whether the clock moved further than the timers did. */
    #clockTimer: NodeJS.Timeout | undefined;
    readonly #clockCheckMs: number;
    /** The harness clock's time of the earliest sleep not yet due, and the timer that resumes the harness then. */
    #wakeAt: number | undefined;
    #wakeTimer: NodeJS.Timeout | undefined;
    /** Whether startup resumed the harness: before, no wake resumes it (`#armWake`). */
    #resumed = false;
    /** Approvals the phone was told of already. */
    readonly #toldApprovals = new Set<string>();
    readonly dataDir: string;
    readonly defaultCwd: string;
    readonly supervised: boolean;
    /** Behind the server edition's gateway (`OpenOptions.gateway`). */
    readonly gateway: boolean;
    /** The team server's gateway, for the services pi-phones share (PP-40); undefined elsewhere. */
    readonly #teamServer: { url: string; token: string } | undefined;
    /** The person's role's policy, from the gateway (`policy.ts`, PP-22). */
    readonly policy: PolicyStore;
    readonly startedAt = Date.now();
    /** How other devices reach this server: the Tailscale address while it listens there (`setReach`). */
    access: AccessInfo | undefined;
    /** The Tailscale listener (`tailnet.ts`), set by `main.ts` once it serves; undefined in tests that serve nothing. */
    tailnet: Tailnet | undefined;
    /** The port the server listens on (`main.ts`), for the phone's own WebView; undefined in tests that serve nothing. */
    serverPort: number | undefined;
    harness!: Harness;
    models!: ModelRuntime;
    settings!: SettingsManager;
    loader!: ExtensionLoader;
    readonly commands = new Commands(this);
    /** Keys the owner pasted into a message, in memory until their card is answered (`pasted-keys.ts`, PP-591). */
    readonly pastedKeys = new PastedKeys((id) => this.refreshView(id as unknown as ConversationId));
    readonly extensionCommands = new ExtensionCommands(this);
    readonly collab = new Collab(this);
    readonly interviewHelpers = new InterviewHelpers(this);
    readonly providers = new Providers(this);
    /** Model requests that hit a limit wait for it to clear, then go on (`limit-gate.ts`, PP-135). */
    readonly limits: LimitGate;
    readonly schedules = new Schedules(this);
    readonly goals = new Goals(this);
    readonly shell = new Shell(this);
    readonly spend = new Spend(this);
    /** Who Pi works for in each conversation, and who wrote and queued each message. */
    readonly attribution = new Attribution(this);
    /** The conversation's folder: files, the viewer, changes, and uploads. */
    readonly workspace = new Workspace(this);
    /** The conversation's stored history, as people read it. */
    readonly transcripts = new Transcripts(this);
    /** Pi's sessions, from this phone's Pi folder or imported from elsewhere, which the owner can continue here. */
    readonly piSessions = new PiSessions(this);
    readonly piHandoff = new PiHandoff(this);
    /** Each person's favorite working folders, shared by their devices. */
    readonly folderFavorites = new FolderFavorites(this);
    /** Artifacts each person keeps as pages on their rail (PP-370). */
    readonly keptPages = new KeptPages(this);
    readonly sessionGroups = new SessionGroups(this);
    readonly autoCompact = new AutoCompact(this);
    /** `/better`'s read-only helpers (PP-506, `better.ts`): started, stopped, and followed for the rows above the box. */
    readonly better = new BetterRuns(this);
    /** compact_self, the compact reminder, and compacting before the cache expires (PP-473, `self-compact.ts`). */
    readonly selfCompact = new SelfCompact(this);
    /** A compaction's summary reads the end of long tool results, where the failure is (PP-650, `compaction-tail.ts`). */
    readonly compactionTail = new CompactionTail({
        harness: () => this.harness,
        conversation: (id) => this.conversation(id),
        // Summaries cite their sources while Total Recall is on (PP-651).
        citing: () => this.totalRecall.enabled(),
        sources: (id, ids) => this.totalRecall.sources(id, ids),
    });
    /**
     * Keeps a session's 5-minute prompt cache warm while its run waits on a tool call (PP-209, `cache-keeper.ts`): each
     * warm's cost goes to the session and to who pays for the run, captured when the tool call's warms start.
     */
    readonly cacheKeeper = new CacheKeeper({
        enabled: () => this.config.cacheKeeper,
        log: (line) => this.#log(line),
        conversationOf: (sessionId) => this.#conversationOfSession(sessionId),
        isRunning: (conversationId) => this.#busy.has(conversationId as ConversationId),
        accountFor: (conversationId) => {
            const id = conversationId as ConversationId;
            const payer = this.spend.payer(id);

            return {
                check: () => {
                    const person = this.config.userById(payer);

                    if (person === undefined || !this.#busy.has(id)) {
                        return false;
                    }

                    try {
                        this.spend.check(person, id);

                        return true;
                    } catch {
                        return false;
                    }
                },
                recordUsage: (message) => this.spend.recordWarm(id, payer, message),
            };
        },
        held: async (conversationId) => {
            const id = conversationId as ConversationId;

            if (this.#compacting.has(id)) {
                return "it compacts";
            }

            if (this.approvals.all().some((approval) => approval.conversationId === id)) {
                return "a call waits for approval";
            }

            return await this.selfCompact.keeperHold(id);
        },
        // Subscriptions left out (sessions.cacheKeeperSubscriptions off): a team account as the team server signed it in,
        // any other as `UsageLimits.limited` tells (an OAuth sign-in of Claude, Codex, Copilot, Antigravity or xAI).
        accountRefused: async (provider) => {
            if (this.config.cacheKeeperSubscriptions) {
                return undefined;
            }

            const subscription = this.teamAccounts.subscription(provider) ?? (await this.usageLimits.limited(provider));

            return subscription ? "a subscription account" : undefined;
        },
        settled: (conversationId, settlement) =>
            void this.spend.cacheWarmed(settlement).catch((error: unknown) => this.#log(`cache keeper's saving in ${String(conversationId)} not stored: ${describe(error)}`)),
    });
    /** Subagents whose prompt cache went cold, compacted before new work when that costs less (PP-511, `cold-subagent.ts`). */
    readonly coldSubagents = new ColdSubagents(this);
    /** Idle subagents retired from their session, their conversations kept (PP-515, `subagent-retire.ts`). */
    readonly subagentRetire = new SubagentRetirement(this);
    /** The app's `gh` and `git` signed in to GitHub (`github-login.ts`). */
    readonly github = new GitHubLogin();
    /** The app's SSH keys, for machines (`ssh-keys.ts`). */
    readonly sshKeys: SshKeys;
    /** The app's ssh-agent: it holds the SSH keys, and signs the app's own ssh with them (`ssh-agent.ts`). */
    readonly sshAgent: SshAgent;
    /** The owner's secrets: values for commands that name them, never for the model (`secrets.ts`). */
    readonly secrets: Secrets;
    /**
     * Values extensions hide from what commands and tools give back and people send (`hidden.ts`, `host.hide`): redacted
     * with the secrets, in the session they are hidden in (and its subagents).
     */
    readonly hidden = new HiddenValues((id) => Number(this.rootOf(id as unknown as ConversationId)));
    /** The app's own secrets (owner token, push private key, Pi's sign-ins), hidden in every session (`core-secrets.ts`). */
    readonly coreSecrets: CoreSecrets;
    /** What extensions add to the environment of each command (`hidden.ts`, `host.commandEnv`). */
    readonly commandEnvs = new CommandEnvs((line) => this.log(line));
    /** What extensions add for the model after a person's message (`turn-notes.ts`, `host.annotateTurns`, PP-579). */
    readonly turnNotes = new TurnNotes({
        commit: (run, context) => this.harness.commit(run, context),
        redact: (text, id) => this.secrets.redact(text, id),
        notice: (level, message, id) => this.notice(level, message, id),
        now: () => this.now(),
    });
    /** Outside data a drop-in delivers to a session as a message for a person (`inbox.ts`, `host.inbox`, PP-579). */
    readonly inbox = new Inbox({
        steering: (target, by) => (this.canSteer(by, target) ? this.config.userById(by) : undefined),
        sessionMeta: (id) => this.sessionMeta(id),
        sent: async (target, requestId) => (await this.harness.commit((tx) => tx.submissionByRequest(target, requestId), context)) !== undefined,
        submit: (target, user, request, via) => this.commands.submit(target, user, request, via),
        now: () => this.now(),
        log: (line) => this.log(line),
    });
    /** Web search's provider, its key from Pi's sign-ins or the secrets, and self-hosted addresses (`web/access.ts`). */
    readonly web: WebSearch;
    /** X search on the owner's xAI sign-in (`web/x-search.ts`, PP-659): `x_search`, offered while xAI is signed in. */
    readonly xSearch: XSearch;
    /** Images, videos and speech on the owner's xAI sign-in (`xai-media.ts`, PP-666). */
    readonly xaiMedia: XaiMedia;
    /** Other computers sessions can work on, over ssh (`machines.ts`). */
    readonly machines: Machines;
    /** More accounts of a subscription provider, each a provider of its own (`accounts.ts`). */
    readonly accounts: Accounts;
    /** OpenAI-compatible providers the owner adds in Providers, in Pi's models.json, keys from Secrets (`custom-providers.ts`). */
    readonly customProviders: CustomProviders;
    /** The team's provider accounts on the team server (`team-accounts.ts`, PP-69). */
    readonly teamAccounts: TeamAccountsClient;
    readonly teamMachines: TeamMachinesClient;
    /** The subscription accounts' plan limits (`usage-limits.ts`). */
    readonly usageLimits: UsageLimits;
    /** Voice with the ChatGPT sign-in (PP-185): calls and Codex dictation (`voice.ts`). */
    readonly voice: VoiceService;
    /** Images Pi makes and edits (PP-275): the providers signed in, their image models, the owner's choice. */
    readonly images: ImageGen;
    /** Google Antigravity's images and dictation, on its sign-in (PP-556/557). */
    readonly agyMedia: AgyMedia;
    /** Videos through OpenRouter (PP-297): `video_ask`'s models and asks. */
    readonly videos: Videos;
    readonly audio: Audio;
    /** The server's side of a call once it is set up: Pi's work in, Pi's words out (`voice-bridge.ts`). */
    readonly voiceBridge: VoiceBridge;
    /** Word, Excel, and PowerPoint files for Pi's bash and the Files viewer (`officecli.ts`). */
    readonly officecli: OfficeCli;
    /** Tools pi-phone installs on machines: OfficeCLI, rg, fd (`machine-tools.ts`). */
    readonly machineTools: MachineTools;
    /** The app's own skills, copied to machines for sessions there (`machine-skills.ts`, PP-441). */
    readonly machineSkills: MachineSkills;
    #skillBundle: { folders: string; bundle: SkillBundle } | undefined;
    /** The owner's skills and slash commands, pinned to sessions, boards, or every session (`library.ts`, PP-466). */
    readonly library: Library;
    /** Each person's saved system prompts (`saved-prompts.ts`, PP-661): copied into a session when chosen. */
    readonly savedPrompts: SavedPrompts;
    /** The boards' store, read for a session's board mode (which board its library pins come from). */
    #boards: Projects | undefined;
    /** Where sessions work, here or on a machine, and each place's execution environment (`places.ts`). */
    readonly places: Places;
    /** What sessions' commands left running (`background.ts`, PP-704). */
    readonly background: BackgroundProcesses;
    /** Background work in one job shape (`jobs.ts`, PP-731): installs, Stop, learning runs, videos, CI watches. */
    readonly jobs: Jobs;
    /** Pictures kept as files beside the database, or on a session's machine (PP-587, `media-store.ts`). */
    readonly media: MediaStore;
    /** Machines' pictures: pushed there from the outbox, fetched back (`media-sync.ts`). */
    readonly mediaSync: MachineMedia;
    readonly mcpServers: McpServers;
    readonly mcp: McpManager;
    readonly mcpTools: McpToolCache;
    /** Site tools (PP-670): the packs and tools kept, whatever `sites.enabled` is; the sites' browsers only while it is on. */
    readonly siteStore: SiteStore;
    #sites: Sites | undefined;
    #installSites: (() => void) | undefined;
    readonly mcpOAuth: McpOAuth;
    /** Ports of machines opened here (`forwards.ts`). */
    readonly forwards: Forwards;
    /** Forwards the screenshot tools opened (`#machinePort`, PP-440): how many renders use each, by its id. */
    readonly #renderPorts = new Map<string, number>();
    /** Pi controls phones (`phone-control.ts`, PP-141): control sessions, the Never list, the phone's service channel. */
    readonly phoneControl: PhoneControl;
    readonly computerControl: ComputerControl;
    /** The computer-use driver of each Windows and macOS machine (PP-691, PP-692): one each, started by its first use. */
    readonly #drivers: DriverClients;
    /** The PARA wiki (`para.ts`). */
    readonly para: Para;
    /** The Jev models OpenRouter offers (`jev.ts`): Menu › Wiki's and Menu › Pi's browser's lists. */
    readonly jevModels: JevModels;
    readonly paraCapture: ParaCapture = new ParaCapture(this);
    /** Sessions acting on other sessions (`session-control.ts`). */
    readonly sessionControl = new SessionControl(this);
    /** Sessions as drop-ins read them, with their changes (PP-706, `host.sessions.list`, `.on`, `.relations`). */
    readonly sessionFeed = new SessionFeed(this);
    /** Pi searches and reads old sessions (PP-588, `session-search.ts`): the full-text index beside the storage. */
    readonly sessionSearch: SessionSearch;
    /** A session's own history after a compaction (PP-651, `total-recall.ts`): transcript_search and transcript_read. */
    readonly totalRecall = new TotalRecall(this);
    /** Archived sessions removed for good, and the database's cleanup at a start (PP-573). */
    readonly sessionRemoval = new SessionRemoval(this);
    /** Lines between sessions that carry messages, with answers back along them (PP-702, `session-routes.ts`). */
    readonly sessionRoutes: SessionRoutes;
    /** Sessions frozen, and what waits for them (PP-723, `session-freeze.ts`). */
    readonly freeze: SessionFreeze;
    readonly storageCleanup = new StorageCleanup(this);
    /** Ordinary sessions extensions start (`extension-sessions.ts`, PP-380: `host.sessions.start`). */
    readonly extensionSessions = new ExtensionSessions(this);
    /** Theme folders: the app's look and layout, built in and the owner's (`themes.ts`). */
    readonly themes: Themes;
    /** What extension modules add to the app: their routes, browser modules, and events (`extension-web.ts`). */
    readonly webs: ExtensionWebs;
    #websTimer: NodeJS.Timeout | undefined;
    /** Whose tabs the next `hello` for browser modules goes to: those who may use any of these. */
    readonly #websFor = new Set<WebAccess>();
    /** Whether everyone's tabs must hear `hello` again, for a change to the modules' commands. */
    #websAll = false;
    readonly #clients = new Set<Client>();
    readonly #rooms = new Map<ConversationId, Promise<Room>>();
    /**
     * What each tab shows (PP-732, `references.ts`): its session, the page over it, the subagents board. A session's
     * people are its holders; a change to them goes to the session's tabs as `presence`.
     */
    readonly references = new References<Client>((ref) => {
        if (ref.startsWith("session:")) {
            void this.#rooms.get(Number(ref.slice("session:".length)) as ConversationId)?.then(
                (room) => room.pushPresence(),
                () => {},
            );
        }
    });
    readonly #busy = new Set<ConversationId>();
    /**
     * The models Pi knows, kept 5 seconds for Pi Durable's many compaction reads a commit (`compactionReader`, PP-596):
     * read again sooner when the providers change, or when a provider's models change (`knownModelsChanged`).
     */
    #modelCache: { models: readonly ReserveModel[]; providers: readonly unknown[]; at: number } | undefined;
    /** Conversations with a compaction going: its request may wait for a limit too. */
    readonly #compacting = new Set<ConversationId>();
    /** Conversations that were in a wait for a limit, or are now: their views and the session list show the change. */
    #limitWaiting = new Set<number>();
    /** The conversations in their own retry after their own failure, at the last change (PP-583). */
    #ownRetrying = new Set<number>();
    /** The account card of each waiting conversation (`limitOffer`), by the wait it was made for. */
    readonly #limitOffers = new Map<number, { key: string; offer?: LimitOffer }>();
    /** When each busy session's run began: the list says how long it has been working. */
    readonly #busySince = new Map<ConversationId, number>();
    /** When each conversation's last run ended, since this server started: peek tiles show sessions done since a look. */
    readonly #endedAt = new Map<ConversationId, number>();
    /**
     * Conversations whose last run ended because the model or provider failed (not stopped by someone), since this
     * server started: the session list marks them until their next run starts.
     */
    readonly #failed = new Map<ConversationId, string>();
    readonly #agents = new Map<ConversationId, AgentState>();

    /** The newest chat message (not activity) of each conversation, for unread dots in the session list. */
    readonly #lastChat = new Map<string, { at: number; userId: string }>();
    /** Subagent conversation → the conversation that spawned it. */
    readonly #parents = new Map<ConversationId, ConversationId>();
    /** Each conversation's subagents, and those with a report on its way to it: for the board and the session list. */
    readonly #subagents = new Map<ConversationId, SubagentsOf>();
    #sessions: Record<string, SessionMeta> = {};
    #sessionsTimer: NodeJS.Timeout | undefined;
    /**
     * The newest snapshot of each feed (PP-728, `feeds.ts`), by who sees the same: the session list and the subagents
     * board by `audienceOf` (everyone who sees every session, or one person's own), Running now by person.
     */
    readonly #listSnaps = new Map<string, FeedSnapshot>();
    readonly #boardSnaps = new Map<string, FeedSnapshot>();
    readonly #runningSnaps = new Map<string, FeedSnapshot>();
    /** People whose Running now is being worked out now, and those for whom it must be again once it is. */
    readonly #runningBusy = new Set<string>();
    readonly #runningAgain = new Set<string>();
    /**
     * Running now as a feed (PP-728): worked out every `RUNNING_BEAT_MS` for a person while a tab of theirs has the sheet
     * open (`feed:running`), sent as what changed; nothing at all while none has.
     */
    readonly #runningFollow = this.references.follow(feedRef("running"), (person) => {
        const timer = setInterval(() => void this.#runningBeat(person), RUNNING_BEAT_MS);

        timer.unref();

        return [
            () => {
                clearInterval(timer);
                this.#runningSnaps.delete(person);
            },
        ];
    });
    /** The extensions installed now: every conversation runs with them, except PiP's own, which PiP alone selects. */
    #registry: Registry | undefined;
    /** What extensions get, kept for the app's own checks that need it (`#mcpRefusal`). */
    #host: PocketHost | undefined;
    /** Each drop-in's own data, kept for each person (PP-706, `extension-data.ts`). */
    readonly #extensionData: ExtensionData;
    #unsubscribeCommits: (() => void) | undefined;
    #unsubscribeApprovals: (() => void) | undefined;
    #unobserveApprovals: (() => void) | undefined;
    /** The newest `#endStoppedInterview`: for tests to wait on. */
    endingInterview: Promise<void> = Promise.resolve();
    #lockFile: string;
    readonly #lockWaitMs: number | undefined;
    #closing: Promise<void> | undefined;
    /** This process's data lock, once taken: released last, when the storage is closed (`lock.ts`). */
    #releaseLock: (() => void) | undefined;
    /**
     * The storage, from before the harness takes it: closed by `close` if the harness never opened; scanned for queued
     * messages across sessions (`#cancelRevoked`).
     */
    #openingStorage: Awaited<ReturnType<typeof openNodeSqliteStorage>> | undefined;

    /** The open storage, for what reads it directly (Total Recall's head markers and visible entries, PP-651). */
    storage(): Storage {
        if (this.#openingStorage === undefined) {
            throw new Error("The app's storage is not open yet.");
        }

        return this.#openingStorage;
    }

    readonly #log: (line: string) => void;
    readonly #configureModels: ((models: ModelRuntime) => void) | undefined;
    /** Google Antigravity's provider, and agy's background reads for it (its quota for the usage bars). */
    readonly #antigravity: ReturnType<typeof antigravity>;
    readonly #home: string;
    readonly #tempFolders: readonly string[];
    readonly #machineTempFolders: RegExp | undefined;
    /** The clock durable work runs by. */
    readonly now: () => number;

    private constructor(options: OpenOptions) {
        this.#configureModels = options.configureModels;
        this.#antigravity = antigravity({
            auth: async (provider) => (await this.models.getAuth(provider))?.auth.apiKey,
            log: (line) => this.#log(line),
            quotaRead: (provider) => void this.usageLimits.get(provider, true),
            ...options.antigravity,
        });
        this.#home = options.home ?? (process.env.HOME || homedir());
        this.#tempFolders = options.tempFolders ?? phoneTempFolders(this.#home);
        this.#machineTempFolders = options.machineTempFolders;
        this.now = options.now ?? Date.now;
        this.#clockCheckMs = options.clockCheckMs ?? 30_000;
        this.dataDir = options.dataDir;
        this.#extensionData = new ExtensionData(options.dataDir);
        this.sessionRoutes = new SessionRoutes(this, options.dataDir);
        this.freeze = new SessionFreeze(this, options.dataDir);
        this.defaultCwd = options.defaultCwd;
        this.supervised = options.supervised;
        this.gateway = options.gateway === true;
        this.#teamServer = options.gatewayUrl !== undefined && options.ownerToken !== undefined ? { url: options.gatewayUrl.replace(/\/+$/, ""), token: options.ownerToken } : undefined;
        this.config = new ConfigStore(options.dataDir, options.ownerToken === undefined ? {} : { ownerToken: options.ownerToken });
        // A browser's notifications last while the owner's device that turned them on is signed in (PP-564).
        this.webPush = new WebPush({
            file: join(options.dataDir, "web-push.json"),
            log: (line) => this.log(line),
            live: (record) => record.device !== undefined && this.config.userById(this.config.deviceById(record.device)?.userId ?? "")?.role === "owner",
        });
        this.coreSecrets = new CoreSecrets({
            hidden: this.hidden,
            ownerToken: () => this.config.ownerToken,
            dataDir: options.dataDir,
            agentDir: getAgentDir(),
            log: (line) => this.log(line),
        });
        this.coreSecrets.sync();
        this.phoneEvents.onPosted((event) => void this.#pushEvent(event));
        // The app's own ssh (`ssh/` in the data folder): its agent holds the keys, which the database keeps.
        const sshDir = join(options.dataDir, "ssh");

        this.sshAgent = new SshAgent(sshDir, (line) => this.log(line));
        this.sshKeys = new SshKeys(options.dataDir, this.sshAgent, sshDir, this.#home);
        this.secrets = new Secrets(options.dataDir, Date.now, (line) => this.log(line), this.hidden);
        // Whether the secrets' values are hidden: the session's own setting, a subagent's its session's, else the owner's (PP-657).
        this.secrets.redacting = (id) =>
            (id === undefined ? undefined : this.sessionMeta(this.rootOf(id as unknown as ConversationId))?.redactSecrets) ?? this.config.redactSecrets;
        this.sessionSearch = new SessionSearch(this);
        this.policy = new PolicyStore(options.dataDir);
        // A Pi sign-in's chat models too: xAI's web search runs on the newest Grok it lists (PP-659).
        this.web = new WebSearch(this.config, this.secrets, async (provider) => (await this.models.getAuth(provider))?.auth.apiKey, undefined, (provider) =>
            this.models.getModels(provider).map((model) => model.id),
        );
        this.xSearch = new XSearch({
            signedIn: () => this.models.hasConfiguredAuth(XAI_PROVIDER),
            key: async () => (await this.models.getAuth(XAI_PROVIDER))?.auth.apiKey,
            models: () => this.models.getModels(XAI_PROVIDER).map((model) => model.id),
        });
        // Every tab's machines (the folder picker, Ports, Pi sessions on a machine) come with `hello`: a machine connected,
        // renamed, or removed reaches them at once, not at their next connection. A changed machine's connection and
        // environments go too: sessions there reconnect with its new address, key or host key (PP-87).
        this.machines = new Machines(options.dataDir, this.sshKeys, sshDir, this.sshAgent, this.#home, (id) => {
            if (id !== undefined) {
                this.places.forget(id);
            }

            void this.#refreshClients().catch((error: unknown) => this.log(`machines not sent to the tabs: ${describe(error)}`));
        });
        this.places = new Places(this.machines, () => this.#toolPath());
        // Background work's records (PP-731): each paced commit goes once, made JSON once, as Running now shows it (PP-733:
        // `jobView`, no arguments nor result), to the owner's tabs that have Running now open (PP-728: they follow it); the
        // feed's beat brings the others what they show of it.
        this.jobs = new Jobs({
            dataDir: options.dataDir,
            changed: (record) => {
                let view: JobView | undefined;
                let json: string | undefined;

                for (const client of this.#clients) {
                    if (client.user.role === "owner" && this.#follows(client, "running")) {
                        view ??= jobView(record);
                        json ??= encodeEvent("job", view);
                        countWork("send:job");
                        client.send("job", view, json);
                    }
                }
            },
            log: (line) => this.log(line),
        });
        // What sessions' commands leave running (PP-704): their marks on every command, and Stop.
        this.background = new BackgroundProcesses({
            dataDir: options.dataDir,
            jobs: this.jobs,
            rootOf: (conversation) => Number(this.rootOf(conversation as unknown as ConversationId)),
            machineOf: (cwd) => parsePlace(cwd).machineId,
            envOf: (cwd) => this.places.env(cwd),
            machine: (id) => {
                const machine = this.machines.find(id);

                return machine === undefined ? undefined : { name: machine.name, ...(machine.remote === undefined ? {} : { platform: machine.remote.platform }) };
            },
            redact: (text, conversation) => this.secrets.redact(text, conversation),
            ownPort: () => this.serverPort,
            changed: () => this.sessionsChanged(),
            log: (line) => this.log(line),
        });
        this.media = new MediaStore(options.dataDir);
        this.mediaSync = new MachineMedia({ store: this.media, machines: this.machines, places: this.places, dataDir: options.dataDir, log: (line) => this.log(line) });
        this.media.remote = this.mediaSync;
        // The owner's MCP servers (PP-517): the file, the running instances, and their tools' cache.
        this.mcpServers = new McpServers(options.dataDir, (line) => this.log(line));
        this.mcp = new McpManager({
            servers: this.mcpServers,
            secrets: this.secrets,
            where: (machineId) => this.#mcpWhere(machineId),
            // An HTTP server through a machine (PP-529): its port forwarded here as a render's is.
            forward: (machineId, host, port) => this.#machinePort(`machine:${machineId}:/`, host, port),
            // An HTTP server's OAuth (PP-530): the stored token, refreshed; the owner signs in on the page.
            authProvider: (server) => this.mcpOAuth.authProvider(server),
            notify: (message) => this.ownerNotice("warning", message),
            log: (line) => this.log(line),
        });
        this.mcpTools = new McpToolCache(options.dataDir, this.mcpServers, this.mcp, (line) => this.log(line));
        this.siteStore = new SiteStore(options.dataDir);
        this.mcpOAuth = new McpOAuth({
            dataDir: options.dataDir,
            servers: this.mcpServers,
            hidden: this.hidden,
            secret: (name) => this.secrets.value(name),
            changed: () => this.#mcpChanged(),
            log: (line) => this.log(line),
        });
        // The owner's tabs read Settings › MCP servers again (PP-528).
        this.mcpServers.onChange(() => this.#mcpChanged());
        this.mcpTools.onChange(() => this.#mcpChanged());
        // The team server's machines this person may use (PP-82): into Machines, reached through its relay and agent.
        this.teamMachines = new TeamMachinesClient(this.#teamServer, sshDir, (line) => this.log(line), (entries, manage) => this.machines.setTeam(entries, manage));
        // Google Antigravity's more accounts too (PP-555): each an instance of the app's provider, its reads its own.
        // Its accounts are kept apart in accounts.json (`newer`): a build from before them opens without them.
        this.accounts = new Accounts(
            options.dataDir,
            () => this.models,
            {
                ...(options.accountProviders ?? ACCOUNT_PROVIDERS),
                [AGY_PROVIDER]: (id) => this.#antigravity.accountProvider(id),
            },
            { apart: new Set([AGY_PROVIDER]), log: (line) => this.log(line) },
        );
        this.customProviders = new CustomProviders({
            secrets: this.secrets,
            models: () => this.models,
            reload: () => this.providers.modelRefresh.refreshAfterChange(),
            changed: () => this.providers.modelsChanged(),
            log: (line) => this.log(line),
        });
        this.xaiMedia = new XaiMedia({
            // The xAI sign-in's token; `fresh` refreshes it now (asked once after xAI's bad-credentials 403): the stored
            // token's remaining life, and a second, required of it.
            key: async (fresh) => {
                if (!this.models.hasConfiguredAuth(XAI_PROVIDER)) {
                    return undefined;
                }

                const stored = fresh === true ? readStoredCredential(XAI_PROVIDER) : undefined;
                const expires = stored?.type === "oauth" && typeof stored.expires === "number" ? stored.expires : undefined;
                const key = (await this.models.getAuth(XAI_PROVIDER, expires === undefined ? undefined : { minOAuthValidityMs: Math.max(0, expires - Date.now()) + 1000 }))?.auth.apiKey;

                return key === undefined || key === "" ? undefined : key;
            },
            // The plan's included usage read now, past its cache (PP-660): every tab and the models tool see it too.
            usage: async () => {
                const usage = await this.usageLimits.get(XAI_PROVIDER, true);
                const window = usage === undefined || "error" in usage ? undefined : usage.windows[0];

                return window === undefined ? undefined : { label: window.label, percent: window.usedPercent, ...(window.detail === undefined ? {} : { detail: window.detail }) };
            },
            ...options.xaiMedia,
        });
        this.videos = new Videos({
            xai: this.xaiMedia,
            openRouterKey: async () => {
                const key = (await this.models.getAuth("openrouter"))?.auth.apiKey;

                return key === undefined || key === "" ? undefined : key;
            },
            askSetting: () => this.config.videoAskModel,
            makeSetting: () => this.config.videoModel,
            // Muse (PP-667), while it is on.
            muse: { on: () => this.#muse !== undefined, muse: () => this.museNow() },
            ...options.videos,
        });
        this.agyMedia = new AgyMedia({
            // An account's own sign-in: the original's, or one more account's (`google-antigravity~<slug>`).
            apiKey: async (account) => {
                if (baseProvider(account) !== AGY_PROVIDER || !this.models.hasConfiguredAuth(account)) {
                    return undefined;
                }

                const key = (await this.models.getAuth(account))?.auth.apiKey;

                return key === undefined || key === "" ? undefined : key;
            },
            accounts: async () => this.signedInAccounts(AGY_PROVIDER),
            // As one agy: the provider's transport, and each account's catalog and background reads (PP-558).
            send: this.#antigravity.send,
            catalog: (account, auth, signal) => this.#antigravity.catalog(account, auth, signal),
            beforeUse: async (account, auth, wait) => {
                const started = this.#antigravity.background.beforeTurn(account, auth, undefined);

                if (wait) {
                    await started;
                } else {
                    started.catch((error: unknown) => this.log(`${account}: background reads: ${describe(error)}`));
                }
            },
            afterUse: (account) => this.#antigravity.background.afterTurn(account),
            ...options.agyMedia,
            now: () => this.now(),
        });
        this.audio = new Audio({
            agy: this.agyMedia,
            xai: this.xaiMedia,
            // Each ChatGPT account's own sign-in (`openai-codex`, or one more account `openai-codex~<slug>`).
            auth: (account) => this.codexAuth(account),
            codexAccounts: async () => this.accountsOf(CODEX_PROVIDER),
            transcribeSetting: () => this.config.audioChoice("audioTranscribeModel"),
            speakSetting: () => this.config.audioChoice("audioSpeakModel"),
            voiceSetting: () => this.config.audioChoice("audioVoice"),
            voice: () => ({ language: this.config.voice.language, words: this.voiceWords() }),
            muse: { on: () => this.#muse !== undefined, muse: () => this.museNow() },
            ...options.audio,
        });
        this.images = new ImageGen({
            codexAuth: (account) => this.codexAuth(account),
            codexAccounts: async () => this.accountsOf(CODEX_PROVIDER),
            openRouterKey: async () => {
                const key = (await this.models.getAuth("openrouter"))?.auth.apiKey;

                return key === undefined || key === "" ? undefined : key;
            },
            // The owner's providers Pi can use now, with the models marked as making images (Settings › Providers).
            custom: () =>
                this.customProviders
                    .list()
                    .filter((provider) => provider.configured && provider.models.some((model) => model.makesImages))
                    .map((provider) => ({
                        id: provider.id,
                        name: provider.name,
                        baseUrl: provider.baseUrl,
                        headers: provider.headers,
                        models: provider.models.filter((model) => model.makesImages).map((model) => model.id),
                    })),
            customKey: async (id) => {
                const key = (await this.models.getAuth(id))?.auth.apiKey;

                return key === undefined || key === "" || key === NO_KEY ? undefined : key;
            },
            // Their image models (Pi 1.11's `"type": "image"`, PP-684), made through Pi's API for each.
            piImages: {
                models: () =>
                    this.customProviders
                        .list()
                        .filter((provider) => provider.configured)
                        .flatMap((provider) =>
                            this.models.getModelsOfType("image", provider.id).map((model) => ({
                                provider: provider.id,
                                model: model.id,
                                name: `${model.name} (${provider.name})`,
                                text: model.output.includes("text"),
                            })),
                        ),
                generate: async (provider, id, request) => {
                    const model = this.models.getModelOfType("image", provider, id);

                    if (model === undefined) {
                        throw new Error(`${provider}/${id} is not an image model of Pi's now.`);
                    }

                    const result = await this.models.generateImages(
                        model,
                        {
                            input: [
                                { type: "text", text: request.prompt },
                                ...request.inputs.map((image) => ({ type: "image" as const, mimeType: image.mimeType, data: Buffer.from(image.data).toString("base64") })),
                            ],
                        },
                        { ...(request.aspect === undefined ? {} : { aspectRatio: request.aspect }), ...(request.signal === undefined ? {} : { signal: request.signal }) },
                    );

                    if (result.stopReason !== "stop") {
                        throw new Error(`${provider}/${id} made no image: ${result.errorMessage ?? result.stopReason}.`);
                    }

                    const images = result.output.flatMap((part) => (part.type === "image" ? [{ mimeType: part.mimeType, data: new Uint8Array(Buffer.from(part.data, "base64")) }] : []));

                    if (images.length === 0) {
                        throw new Error(`${provider}/${id} returned no image.`);
                    }

                    return {
                        images,
                        cost: result.usage?.cost.total,
                        tokens: { input: result.usage?.input ?? 0, output: result.usage?.output ?? 0 },
                        text: result.output.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n").trim(),
                    };
                },
            },
            setting: () => this.config.imageModel,
            codexMade: (count) => this.spend.codexImagesMade(count),
            agy: this.agyMedia,
            xai: this.xaiMedia,
            muse: { on: () => this.#muse !== undefined, muse: () => this.museNow() },
            ...options.images,
            now: () => this.now(),
        });
        // A team account's sign-in steps go to this pi-phone's person, as their own sign-ins' do (not to teammates).
        const phoneSettings = new PhoneSettingsFile(options.dataDir);

        this.phoneSettings = phoneSettings;
        this.teamAccounts = new TeamAccountsClient(
            this.#teamServer,
            (data) => {
                for (const client of this.clients) {
                    if (client.user.role === "owner") {
                        client.send("auth", data);
                    }
                }
            },
            // The billing patch is made on the team server for its Claude subscriptions, with this person's setting (PP-74).
            () => phoneSettings.current().claudeCodeBilling,
        );

        this.usageLimits = new UsageLimits({
            models: () => this.models,
            claudeVersion: () => phoneSettings.current().claudeCodeBilling.version,
            publish: (usage) => {
                for (const client of this.#clients) {
                    client.send("usage", usage);
                }
            },
            ...(options.usageFetch === undefined ? {} : { fetch: options.usageFetch }),
            antigravity: (provider) => this.#antigravity.background.usage(provider),
            // The last figures across restarts (pi-pocket 10c60bcc): the top bar's meter has them at once.
            file: join(options.dataDir, "provider-usage.json"),
            log: (line) => this.#log(line),
        });
        this.voice = new VoiceService({
            // Settings › Voice's ChatGPT account (`voice.codexAccount`): the original, or one more account.
            auth: options.voice?.auth ?? ((account) => this.codexAuth(account)),
            settings: () => this.config.voice,
            check: () => this.config.voiceCheck,
            saveCheck: (check) => {
                this.config.voiceCheck = check;
            },
            usedToday: () => this.spend.voiceToday(),
            used: (kind, seconds) => this.spend.voiceUsed(kind, seconds),
            joined: (call) => void this.voiceBridge.join(call),
            ended: (call) => void this.voiceBridge.leave(call.id),
            ...(options.voice?.endpoints === undefined ? {} : { endpoints: options.voice.endpoints }),
            ...(options.voice?.fetch === undefined ? {} : { fetch: options.voice.fetch }),
            now: () => this.now(),
        });
        this.voiceBridge = new VoiceBridge({
            service: this.voice,
            settings: () => this.config.voice,
            plan: (session) => this.voicePlan(session as unknown as ConversationId),
            watch: (session, listener) => this.#watchVoice(session as unknown as ConversationId, listener),
            submit: async (call, text) => {
                const id = call.session as unknown as ConversationId;

                await this.commands.submit(id, this.#voiceUser(call.userId), {
                    text: `${VOICE_PREFIX}${text}`,
                    mode: this.isBusy(id) ? "steer" : "followUp",
                    requestId: randomUUID(),
                });
            },
            // A person's Stop, spoken: the queue is held, as the Stop button holds it (PP-567).
            stop: (call) => this.commands.abort(call.session as unknown as ConversationId, this.#voiceUser(call.userId), { hold: true }),
            said: (call, turns) => this.commands.voiceTurns(call.session as unknown as ConversationId, this.#voiceUser(call.userId), turns, call.mode === "chat", call.model),
            toPage: (call, events) => {
                for (const client of this.#clients) {
                    if (client.user.id === call.userId) {
                        client.send("voice", { call: call.id, events });
                    }
                }
            },
            say: (call, text) => {
                for (const client of this.#clients) {
                    if (client.user.id === call.userId) {
                        client.send("voice", { call: call.id, say: text });
                    }
                }
            },
            log: (line) => this.log(line),
            now: () => this.now(),
        });
        this.officecli = new OfficeCli({ dataDir: options.dataDir, ...options.officecli });
        this.machineTools = new MachineTools(
            this.places,
            (id) => this.machines.get(id),
            (id, tools) => this.machines.setTools(id, tools),
            this.jobs,
            // The Chrome relay is offered only while its setting is on (PP-636).
            () => toolsOffered(this.config.browserRelay),
            options.crdRun,
        );
        this.machineSkills = new MachineSkills(this.places);
        this.library = new Library(options.dataDir);
        this.savedPrompts = new SavedPrompts(options.dataDir);
        this.officecli.install();
        // The owner's tabs get the open ports again on every change, and hear why one closed by itself (PP-108).
        this.forwards = new Forwards(this.machines, (ended) => {
            if (ended !== undefined) {
                this.ownerNotice("warning", `Port ${ended.forward.remotePort} of ${ended.forward.machine} closed: ${ended.reason}`);
            }

            for (const client of this.#clients) {
                if (client.user.role === "owner") {
                    client.send("forwards", { forwards: this.forwards.list() });
                }
            }
        });
        if (options.browserEngine === undefined) {
            // Stealth (`browser.stealth`, PP-620): each tab the app makes while it is on is Chrome on Android.
            this.#phoneWebView = new PhoneEngine(this.browserRequests, () => this.config.browserPopups, () => this.config.browserStealth);
            this.#phoneEngine = this.#phoneWebView;
        } else {
            this.#phoneWebView = undefined;
            this.#phoneEngine = options.browserEngine;
        }
        this.#whatsNewDir = options.whatsNewDir ?? WHATS_NEW_DIR;
        this.phoneControl = new PhoneControl({ dataDir: options.dataDir, gateway: this.gateway, now: this.now, log: (line) => this.log(line) });
        // The owner's tabs show a session's live line while Pi uses the phone, and its Stop.
        this.phoneControl.onChange(() => {
            for (const client of this.#clients) {
                if (client.user.role === "owner") {
                    client.send("phone-control", { sessions: this.phoneControl.view() });
                }
            }
        });
        // The computer-use drivers (PP-691): over each machine's pi-env connection, started from the cu-driver machine tool,
        // which checks the driver's sha256 before every start (PP-690).
        this.#drivers = new DriverClients({
            connection: (id) => this.places.processConnection(id),
            command: async (id) => {
                const machine = this.machines.ready(id);

                return { cwd: machine.remote!.home, argv: cuDriverStart(machine) };
            },
            name: (id) => this.machines.list().find((machine) => machine.id === id)?.name ?? id,
            log: (line) => this.log(line),
        });
        // Pi controls computers (PP-178): one `ocu mcp` (Linux) or the machine's computer-use driver (Windows, macOS;
        // PP-692), and the window that says so, per session.
        this.computerControl = new ComputerControl({
            dataDir: options.dataDir,
            gateway: this.gateway,
            now: this.now,
            log: (line) => this.log(line),
            machines: () =>
                this.machines.list().map((machine) => ({
                    id: machine.id,
                    name: machine.name,
                    ...(machine.remote === undefined ? {} : { platform: machine.remote.platform }),
                    connected: machine.remote !== undefined,
                    ...(machine.tools === undefined ? {} : { tools: machine.tools }),
                    user: machine.user,
                })),
            launch: (id, script) =>
                spawn("ssh", [...sshArguments(this.machines.target(this.machines.ready(id))), `sh -c ${shellWord(script)}`], { stdio: ["pipe", "pipe", "pipe"] }),
            driver: (id) => driverBackend(this.#drivers, id),
            open: (id, argv) => openProgram(this.places.processConnection(id), this.machines.ready(id).remote!.home, argv),
            refreshTools: async (id) => {
                await this.machineTools.status(id);
            },
            // Windows (PP-179): its scripts run with Git Bash through pi-env's daemon (as the machine tools' do: Windows'
            // sshd's own shell may be cmd.exe), and the bridge in the desktop session listens on 127.0.0.1 alone, as
            // Chrome's DevTools does.
            run: async (id, script, timeout) => {
                const machine = this.machines.ready(id);
                const remote = machine.remote!;
                let out = "";
                const result = await this.places
                    .env(`machine:${id}:${remote.home}`)
                    .exec(remote.platform === "windows" ? script : ["sh", "-c", script], { cwd: remote.home, timeout, onOutput: (chunk) => (out += chunk) }, context);

                if (!result.ok) {
                    throw new Error(`${machine.name}: ${result.error.message}`);
                }

                return { code: result.value.exitCode, out };
            },
            writeFile: async (id, path, text) => {
                const machine = this.machines.ready(id);
                const remote = machine.remote!;
                const env = this.places.env(`machine:${id}:${remote.home}`);
                const absolute = `${remote.home}/${path}`;
                const folder = absolute.slice(0, absolute.lastIndexOf("/"));
                const made = await env.exec(remote.platform === "windows" ? `mkdir -p '${folder}'` : ["mkdir", "-p", folder], { cwd: remote.home, timeout: 30 }, context);
                const written = made.ok ? await env.writeFile(absolute, Buffer.from(text), context) : made;

                if (!written.ok) {
                    throw new Error(`Could not write ${path} on ${machine.name}: ${written.error.message}`);
                }
            },
            forward: async (id, port) => {
                const forward = await this.forwards.open(id, port, "127.0.0.1");

                return {
                    port: forward.localPort,
                    close: () => {
                        try {
                            this.forwards.close(forward.id);
                        } catch {
                            // Closed already (its ssh ended).
                        }
                    },
                };
            },
            ...options.computer,
        });
        this.computerControl.onChange(() => {
            for (const client of this.#clients) {
                if (client.user.role === "owner") {
                    client.send("computer-control", { sessions: this.computerControl.view() });
                }
            }
        });
        // The panel: what a session's computer shows and does (the owner's tabs), and its pictures (the tabs that watch).
        this.computerControl.onPanel((panel) => {
            for (const client of this.#clients) {
                if (client.user.role === "owner") {
                    client.send("computer", panel);
                }
            }
        });
        this.computerControl.onFrame((frame) => {
            for (const client of this.#clients) {
                if (client.computerWatch === frame.session) {
                    client.send("computer-frame", frame);
                }
            }
        });
        this.#tabOwners = new TabOwners(join(options.dataDir, "browser-tabs.json"));
        this.#browserSizes = new BrowserSizes(join(options.dataDir, "browser-sizes.json"));
        this.#browserSites = new BrowserSites(join(options.dataDir, "browser-sites.json"));
        this.#browserPlaces = new BrowserPlaces(join(options.dataDir, "browser-places.json"));
        this.#browserMachinesOption = options.browserMachines;
        const jevFetch = options.jev?.fetch ?? fetch;

        this.jevModels = new JevModels(jevFetch);
        this.para = new Para({
            home: this.#home,
            rerankModel: () => this.config.wikiRerankModel,
            jevModels: () => this.jevModels.list(),
            fetch: jevFetch,
            apiKey: async (provider) => (await this.models.getAuth(provider))?.auth.apiKey,
            models: () =>
                this.models.getAvailableSnapshot().map((model) => ({ provider: model.provider, id: model.id, name: model.name })),
            remote: (cwd) => {
                if (!isRemote(cwd)) {
                    return undefined;
                }

                return { path: parsePlace(cwd).path, env: this.places.env(cwd) };
            },
            spent: (usage) => this.spend.wikiUsed(usage),
            log: (message) => this.#log(message),
        });
        this.#lockFile = join(options.dataDir, "harness.lock");
        this.#lockWaitMs = options.lockWaitMs;
        this.#log = options.log ?? ((line) => console.log(line));

        // Background work the last stop cut off (PP-731): its record says where it got to.
        for (const record of this.jobs.interrupted) {
            this.#log(`job ${record.id} (${record.kind}: ${record.label}) was interrupted: ${record.status ?? "no status"}`);
        }
        // After the log: reading the gates kept by the last run may say why it ignored them.
        this.limits = new LimitGate({
            hours: () => this.config.limitWaitHours,
            epoch: (provider) => this.providers.signInEpoch(provider),
            conversationOf: (sessionId) => this.#conversationOfSession(sessionId),
            usage: (provider) => this.#usageWindows(provider),
            modelOf: (provider, modelId) => this.models.getModel(provider, modelId),
            changed: () => this.#limitsChanged(),
            started: (conversationId, view) => this.#limitNotice(conversationId, view),
            log: (line) => this.#log(line),
            file: join(options.dataDir, "provider-limits.json"),
            ...(options.limits === undefined ? {} : { tuning: options.limits }),
        });
        this.themes = new Themes({
            builtIn: join(APP_ROOT, "web", "themes"),
            dataDir: options.dataDir,
            notify: (message) => this.ownerNotice("warning", message),
            // Everyone's tabs: a theme anyone may have chosen changed, or one came or went.
            changed: () => {
                const lists = { owner: this.themes.list(true), others: this.themes.list(false) };

                for (const client of this.#clients) {
                    client.send(
                        "themes",
                        client.user.role === "owner" ? lists.owner : lists.others,
                    );
                }

                void this.#themeDefaultStillHere();
            },
            log: (line) => this.#log(line),
        });
        this.webs = new ExtensionWebs({
            changed: (access) => this.#websChanged(access),
            // One event of a drop-in's goes to each tab of whom it is for, made JSON once (PP-715): a person with three
            // tabs open costs one encode, not three.
            deliver: (part, access, event, data, to, shown) => {
                const payload = { module: part.module, event, data };
                let json: string | undefined;
                // `shown` (PP-728): only the tabs that show one of the module's pages or sheets now.
                const page = `${PAGE_PREFIX}${part.module}:`;
                const sheet = `${SHEET_PREFIX}${part.module}:`;
                const shows = (client: Client) => this.references.holds(client).some((ref) => ref.startsWith(page) || ref.startsWith(sheet));

                for (const client of this.#clients) {
                    if (
                        (to === undefined || client.user.id === to) &&
                        mayUse(client.user, access) &&
                        (shown !== true || shows(client))
                    ) {
                        json ??= encodeEvent("ext", payload);
                        countWork("send:ext");
                        client.send("ext", payload, json);
                    }
                }
            },
            // Everyone's tabs hear the new list in `hello`: commands are for guests too, not by a browser module's access.
            commandsChanged: () => this.#websChanged("all"),
            // A module's work for a person while a tab of theirs shows one of its pages (PP-732), if they may use it.
            follow: (part, listen) =>
                this.references.follow(`page:${part.module}:`, (person) => {
                    const user = this.config.userById(person);

                    return user !== undefined && mayUse(user, part.client?.access ?? "owner") ? listen(person) : [];
                }),
            log: (line) => this.#log(line),
            // Something about a module only the owner can mend: their tabs, as what it says can name the server's folders.
            warn: (message) => this.ownerNotice("warning", message),
        });
    }

    /**
     * Browser modules came, went, or changed: the tabs of the people they are for hear which to load, once for changes
     * that come together.
     */
    #websChanged(access: readonly WebAccess[] | "all"): void {
        if (this.#closing !== undefined) {
            return;
        }

        if (access === "all") {
            this.#websAll = true;
        } else {
            for (const each of access) {
                this.#websFor.add(each);
            }
        }

        if (this.#websTimer !== undefined) {
            return;
        }

        this.#websTimer = setTimeout(() => {
            const changed = [...this.#websFor];
            const all = this.#websAll;

            this.#websTimer = undefined;
            this.#websFor.clear();
            this.#websAll = false;
            void this.#refreshClients((user) => all || changed.some((each) => mayUse(user, each)));
        }, 50);
    }

    /** Write a line to the server log. */
    log(line: string): void {
        this.#log(line);
    }

    static async open(options: OpenOptions): Promise<PocketApp> {
        const app = new PocketApp(options);

        try {
            await app.#open();
        } catch (error) {
            // What it opened (the keys, the storage, modules) closes before the lock goes, so the next start finds
            // nothing of this one held.
            if (app.#releaseLock !== undefined) {
                await app.close();
            }

            throw error;
        }

        app.#markReady();

        return app;
    }

    /** Opened: sessions read back and the harness up. Extensions load before this, so they wait for it (`host.ready`). */
    #markReady: () => void = () => {};
    readonly #ready = new Promise<void>((resolve) => {
        this.#markReady = resolve;
    });

    async #open(): Promise<void> {
        // A server before this one may still be stopping (the phone's service started this one as it closed): wait for it.
        this.#releaseLock = await waitForLock(this.#lockFile, {
            log: (line) => this.#log(line),
            ...(this.#lockWaitMs === undefined ? {} : { waitMs: this.#lockWaitMs }),
        });
        // Boards and SSH keys out of Pi Durable's file, into the app's own (PP-382, `app-database.ts`): once, before both open.
        const moved = moveAppTables(this.dataDir);

        if (moved.length > 0) {
            this.#log(`Moved the app's tables out of pocket.sqlite into ${APP_DATABASE}: ${moved.join(", ")}.`);
        }

        // The keys into the agent (moved into the database first, from files, once): before anything connects.
        await this.sshKeys.open();

        this.settings = SettingsManager.create(this.defaultCwd);

        try {
            configureHttp(
                this.settings.getHttpIdleTimeoutMs() || 2_147_483_647,
                this.settings.getGlobalSettings().httpProxy,
            );
        } catch (error) {
            this.#log(`HTTP setup failed, using Node defaults: ${describe(error)}`);
        }

        // Pi's runtime without the sign-ins Pi's own clients hold for Pi alone (`pi-only-providers.ts`, PP-645).
        this.models = await createModelRuntime();
        // Innermost, under every request shaper (the Claude billing patch, the image guard): the cache keeper compares the
        // JSON that goes out (PP-209).
        this.cacheKeeper.installPayloadObserver(this.models);
        this.providers.modelRefresh.watch(this.models);
        this.#configureModels?.(this.models);
        // Before anything reads the models: sessions on an account's models resume with it there.
        this.accounts.registerAll();
        // Google Antigravity (PP-555): listed in Providers, and nothing is sent until the owner signs in.
        this.models.registerNativeProvider(this.#antigravity.provider);
        // And the OpenAI-compatible providers' keys, from the secrets (PP-248): again whenever the secrets change.
        await this.customProviders.sync();
        this.secrets.onChange(() => void this.customProviders.sync().catch((error: unknown) => this.log(`custom providers: ${describe(error)}`)));
        // Web account providers (PP-632): only when the owner turned them on; off, none of it runs.
        if (this.config.webauthProviders) {
            await this.#startWebAuth().catch((error: unknown) => this.log(`webauth: ${describe(error)}`));
        }
        // Muse (PP-667): only when the owner turned it on; its relay in any case, to stop one left running.
        this.#relayOfMuse();
        if (this.config.muse.enabled === true) {
            await this.#startMuse().catch((error: unknown) => this.log(`muse: ${describe(error)}`));
        }
        // And the team's accounts this person may use, on the team server (PP-69): before sessions on them resume too.
        await this.syncTeamAccounts(false);
        // The team's machines (PP-82): their relay and agent, then the list, before sessions on them resume.
        await this.teamMachines.start();
        await this.syncTeamMachines();
        // A response a provider's filter refused carries a mark of its own, with Claude's stop_details (PP-658).
        markRefusals(this.models);
        measureModelStreams(this.models);
        // Outside the timing wrapper, so each attempt is timed on its own, not the wait before it; inside the image guard,
        // so a request's images are shrunk once, not at every try.
        this.limits.install(this.models);
        await this.models.getAvailable().catch(() => []);

        const registry = createRegistry();

        // Pi Durable's coding tools, as `createCodingTools()` makes them, but for two things. `read` returns images as
        // images, oriented and shrunk to the model's limits by Photon (WebAssembly), in a worker. And `bash` runs a command
        // that names a secret (`$NPM_TOKEN`) with its value in the environment, where the session may use it: the command
        // keeps the name, so the value is in no transcript (`secrets.ts`). `edit`, `write` and `bash` run in their batch's
        // order with each other (`batch-order.ts`): a bash after an edit sees the edit.
        const images = await createNodePhotonImages();

        // No image over 2000 px a side reaches a model: one would fail every request after it (`image-guard.ts`).
        installImageGuard(this.models, images, (line) => this.#log(line));
        // Inside the prompt cache setting, so it sees each request's retention; its warms go through everything below (PP-209).
        this.cacheKeeper.install(this.models);
        // Outermost: a session's prompt cache setting (PP-475) is read once a request, not at every try of the limit gate.
        installCacheRetention(this.models, async (sessionId) => {
            const id = await this.#conversationOfSession(sessionId);

            return id === undefined ? undefined : this.cacheRetentionOf(id as ConversationId);
        });
        // Pi Durable's summary request, as it calls the model: its tool results keep their ends (PP-650).
        this.compactionTail.install(this.models);

        registry.install(
            defineExtension({
                name: "coding-tools",
                tools: [
                    createReadTool({ images }),
                    inBatchOrder(createWriteTool()),
                    inBatchOrder(createEditTool()),
                    inBatchOrder(createBashTool({
                        prepare: async (execution, api, context) => {
                            const cwd = (await api.agent(context)).cwd ?? this.defaultCwd;

                            // On the phone, `pi-ssh` (the app's machines, through its agent) and `officecli` are on the PATH.
                            if (!isRemote(cwd)) {
                                execution.env.PATH = this.#toolPath();
                            } else {
                                // On a machine, the tools pi-phone installed there come first (`machine-tools.ts`), and
                                // the variables they set for sessions (TLC's TLA2TOOLS and JAVA).
                                const machine = this.places.machineOf(cwd);
                                const env = machine?.remote === undefined ? "" : exportsOf(sessionEnvOf(machine, this.machineTools.catalog));

                                execution.command = `PATH="$HOME/${TOOLS_BIN}:$PATH"; export PATH\n${env}${execution.command}`;
                            }

                            const named = namesIn(execution.command);

                            if (named.length === 0) {
                                return;
                            }

                            const env = this.secrets.environment(named, cwd);

                            Object.assign(execution.env, env);
                            this.secrets.used(Object.keys(env));
                        },
                    })),
                ],
            }),
        );
        // The rarer tools load when Pi needs them (PP-276, `deferred-tools.ts`): left out by a session whose tools are all.
        registry.install(deferredToolsExtension());
        // MCP servers' tools (PP-525), deferred: installed again as the servers or their tools change.
        const installMcp = () =>
            registry.install(
                mcpExtension({
                    guard: {
                        refusal: (id) => this.#mcpRefusal(id),
                        notOwner: (id) => {
                            const requester = this.attribution.requesterOf(id as never);

                            return requester !== undefined && this.config.userById(requester)?.role !== "owner" ? "Only the owner's message may change the MCP servers." : undefined;
                        },
                        ask: async (caller, card, context) =>
                            (
                                await this.approvals.request(
                                    {
                                        id: `mcp-${card.key}-${String(caller.taskId)}-${caller.callId ?? ""}`,
                                        conversationId: Number(caller.conversationId) as never,
                                        taskId: caller.taskId as never,
                                        ...(caller.callId === undefined ? {} : { callId: caller.callId }),
                                        tool: card.tool,
                                        subject: card.subject,
                                        reason: card.reason,
                                        ...(card.form === undefined ? {} : { form: card.form }),
                                        createdAt: Date.now(),
                                    },
                                    context,
                                )
                            ).allow,
                    },
                    servers: this.mcpServers,
                    cache: this.mcpTools,
                    manager: this.mcp,
                    defaultCwd: () => this.defaultCwd,
                    // A machine since removed: its id (`get` would throw while tools are listed, PP-581).
                    machineName: (id) => this.machines.find(id)?.name ?? id,
                }),
            );

        installMcp();
        this.mcpServers.onChange(installMcp);
        this.mcpTools.onChange(installMcp);
        // Site tools (PP-670), deferred: installed again as packs, tools or `sites.enabled` change.
        const installSites = () =>
            registry.install(
                sitesExtension({
                    host: {
                        approvals: this.approvals,
                        requesterOf: (id) => this.attribution.requesterOf(id),
                        people: () => this.config.users.map((user) => ({ id: user.id, name: user.name, role: user.role })),
                    },
                    on: () => this.config.sitesEnabled,
                    sites: () => this.sitesNow(),
                    where: (site) => this.#siteWhere(site),
                }),
            );

        installSites();
        this.siteStore.onChange(installSites);
        this.#installSites = installSites;
        // Durable work of the app itself, whatever extension modules are on.
        registry.install(
            defineExtension({
                name: "pocket-core",
                tasks: [
                    ResendTask,
                    this.shell.task,
                    this.commands.followTask,
                    this.extensionCommands.task,
                    BetterTask,
                ],
                hooks: [
                    // `/better`'s helper reads and rewrites: its other tools are refused (PP-506).
                    helperToolHook,
                    // A tool that failed on a database ("database is locked") goes to the server's log too (PP-382): only the
                    // model and the transcript saw it before.
                    hook(ToolTask, {
                        afterTool: (call, result, api) => {
                            if (result.isError === true) {
                                const text = [...(result.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])), ...(result.diagnostics ?? []).map((each) => each.message)].join(" ");

                                if (DATABASE_ERROR.test(text)) {
                                    this.#log(`The tool ${call.name} failed on a database in session ${String(api.conversationId)}: ${text.slice(0, 500)}`);
                                }
                            }

                            return undefined;
                        },
                    }),
                    // A tool result's pictures become files before it is committed: beside the database for a session on the
                    // phone, on its machine for one there (PP-587). The entry keeps a line that names each.
                    hook(ToolTask, {
                        afterTool: (call, result, api) => {
                            try {
                                const output = this.media.stash(result.output ?? [], this.mediaPlace(api.conversationId, call));

                                return output === undefined ? undefined : { ...result, output: output as never };
                            } catch (error) {
                                // A full disk: the pictures stay in the entry, as before.
                                this.#log(`The pictures of ${call.name} in session ${String(api.conversationId)} stay in the database: ${describe(error)}`);

                                return undefined;
                            }
                        },
                    }),
                    // A refused response: the turn that led to it is left out of the context, before the refusal is stored,
                    // or every later request is refused again (PP-658).
                    hook(GenerationTask, {
                        afterResponse: (message, api, hookContext) =>
                            leaveOutRefusedTurn(
                                { conversation: (id, at) => this.harness.conversation(id, at), commit: (run, at) => this.harness.commit(run, at) },
                                api.conversationId,
                                message,
                                hookContext,
                            ),
                    }),
                    // Each request gets the pictures back from their files, for that request only (PP-587).
                    hook(GenerationTask, {
                        beforeRequest: async (request) => {
                            const messages = await this.media.hydrate(request.messages);

                            return messages === undefined ? undefined : { messages };
                        },
                    }),
                ],
            }),
        );
        const host: PocketHost = {
            approvals: this.approvals,
            // What sessions' commands left running (PP-704), for background_processes.
            processes: processesHost(this),
            // Background jobs (PP-733), for jobs.
            runningJobs: jobsHost(this),
            // Git worktrees at a place (PP-723: the Grid's sectors), the owner's alone.
            worktrees: {
                make: async (source, place, request) => {
                    this.#worktreeOwner(source);

                    return await placeWorktree((cwd, command, timeout) => this.runIn(cwd, command, timeout), await this.workspace.checkPlace(place), request);
                },
                close: async (source, folder) => {
                    this.#worktreeOwner(source);

                    return await closePlaceWorktree((cwd, command, timeout) => this.runIn(cwd, command, timeout), folder);
                },
                // PP-724: how a sector's branch stands, and its merge into the project's.
                state: async (source, folder, options) => {
                    this.#worktreeOwner(source);

                    return await worktreeState((cwd, command, timeout) => this.runIn(cwd, command, timeout), folder, options);
                },
                merge: async (source, folder, request) => {
                    this.#worktreeOwner(source);

                    return await mergePlaceWorktree((cwd, command, timeout) => this.runIn(cwd, command, timeout), folder, request);
                },
            },
            // Each drop-in's own data, kept for each person (PP-706): the loader gives a drop-in its own as `host.data`.
            dataFor: (module) => this.dataFor(module),
            pendingApprovals: pendingApprovalsFor({
                approvals: this.approvals,
                config: this.config,
                requesterOf: (id) => this.attribution.requesterOf(id),
                sessionMeta: (id) => this.sessionMeta(id),
                rootOf: (id) => this.rootOf(id),
                canSee: (user, id) => this.canSee(user, id),
                log: (line) => this.log(line),
            }),
            agentDir: getAgentDir(),
            dataDir: this.dataDir,
            skillPaths: () => {
                try {
                    return this.settings.getSkillPaths();
                } catch {
                    return [];
                }
            },
            skills: (cwd, library) => this.skills(cwd, library),
            librarySkills: (id) => this.librarySkills(id),
            libraryRevision: () => this.library.revision,
            libraryBoard: (personId, key) => this.libraryBoard(this.#libraryPerson(personId), key),
            libraryPinBoard: (personId, key, kind, name, pinned) =>
                this.librarySetPin(this.#libraryPerson(personId), libraryKind(kind), name, "board", key, pinned),
            library: {
                list: (user) => this.libraryList(user),
                versions: (user, kind, name) => this.libraryVersions(user, kind, name),
                files: (user, kind, name, version) => this.libraryVersionFiles(user, kind, name, version),
                save: (user, kind, name, given, note) => this.librarySave(user, kind, name, given, note),
                restore: (user, kind, name, version) => this.libraryRestore(user, kind, name, version),
                remove: (user, kind, name) => this.libraryRemove(user, kind, name),
                setPin: (user, kind, name, pin, pinned) => this.librarySetPin(user, kind, name, pin.scope, pin.target, pinned),
                pinView: (pin) => this.#pinView(pin),
            },
            savedPrompts: this.savedPrompts,
            builtInSkills: () => this.builtInSkills(),
            designSystem: () => this.designSystemPrompt(),
            contextPolicy: (id) => this.contextPolicy(id),
            codemodeOnly: () => this.config.codemodeMode === "only",
            delivery: (kind) => this.config.delivery(kind),
            toolNames: () =>
                registry
                    .snapshot()
                    .tools()
                    .map(({ tool }) => tool.name),
            machineOf: (cwd) => {
                const machine = this.places.machineOf(cwd);

                return machine === undefined
                    ? undefined
                    : {
                          name: machine.name,
                          address: `${machine.user}@${machine.host}${machine.port === undefined ? "" : `:${machine.port}`}`,
                          path: parsePlace(cwd).path,
                          platform: machine.remote === undefined ? "unknown" : `${machine.remote.platform} ${machine.remote.arch}`,
                          tools: machine.tools ?? {},
                      };
            },
            tempFolders: (cwd) => {
                const machine = this.places.machineOf(cwd);

                // A machine not reached yet has no home known here: its /tmp alone (its tools could not run either).
                return machine === undefined ? this.#tempFolders : machine.remote === undefined ? ["/tmp"] : machineTempFolders(machine.remote.home);
            },
            serverBase: () => (this.serverPort === undefined ? undefined : `http://127.0.0.1:${this.serverPort}`),
            machinePort: (cwd, host, port) => this.#machinePort(cwd, host, port),
            render: (url, options) => this.screenshots.render(url, options),
            signedInRender: (cwd, session, url) => this.signedInRender(cwd, session, url),
            browserFor: (cwd, session) => this.browserFor(cwd, session),
            setBrowserPlace: (cwd, session, where) => this.setBrowserPlace(cwd, session, where),
            browserWhere: (place) => this.browserWhere(place),
            attachBrowser: (cwd, session, options, ask) => this.attachBrowser(cwd, session, options, ask),
            detachBrowser: (session) => this.detachBrowser(session),
            browserRelay: () => this.config.browserRelay,
            attachRelay: (session, options, ask) => this.attachRelay(session, options, ask),
            relayReport: (machine) => this.relayReport(machine),
            relayCheck: async (machine) => relayReport(await this.relayConnect(machine)),
            relayOpenFolder: (machine) => this.relayOpenFolder(machine),
            relayDisconnect: (machine) => relayReport(this.relayDisconnect(machine)),
            browserRunModel: (id) => this.sessionMeta(this.rootOf(id))?.browserRunModel ?? this.config.browserRunModel,
            browserTestSites: () => this.config.browserTestSites,
            browserEval: () => this.config.browserEval,
            browserNetwork: () => this.config.browserNetwork,
            hookOn: (id) => this.config.hookOn(id),
            apiKey: async (provider) => (await this.models.getAuth(provider))?.auth.apiKey,
            askSessionModel: async (id, prompt, maxTokens) => (await askSessionModel(this, id, prompt, { maxTokens })).text,
            chargeSession: (id, key, usage) => chargeSession(this, id, key, usage),
            machineSkills: async (cwd, id) => {
                const machine = this.places.machineOf(cwd);

                if (machine?.remote === undefined) {
                    return undefined;
                }

                const reached = { ...machine, remote: machine.remote };
                const tools = this.machineTools.catalog.flatMap((tool) => {
                    const version = machine.tools?.[tool.id];

                    // A tool's skills follow their extension's switch (TLC's statechart: Formal checks).
                    return tool.skills === undefined || version === undefined || (tool.skillsModule !== undefined && !this.loader.enabled(tool.skillsModule))
                        ? []
                        : machineToolSkills(resolve(APP_ROOT, tool.skills), machineSkillsDir(reached.remote.home, tool, version), getAgentDir());
                });
                let own: Skill[] = [];
                let failed: string | undefined;

                try {
                    own = await this.machineSkills.place(reached, this.machineSkillBundle());
                } catch (error) {
                    failed = error instanceof Error ? error.message : String(error);
                    this.log(`Could not copy pi-phone's skills to ${machine.name}: ${failed}`);
                }

                // The owner's library skills pinned to the session (PP-466): a bundle of their own, copied the same way.
                const pinned = this.librarySkills(id).map((path) => dirname(path));
                let library: Skill[] = [];
                let libraryFailed: string | undefined;

                if (pinned.length > 0) {
                    try {
                        library = await this.machineSkills.place(reached, skillBundle(pinned, getAgentDir()));
                    } catch (error) {
                        libraryFailed = error instanceof Error ? error.message : String(error);
                        this.log(`Could not copy the library's skills to ${machine.name}: ${libraryFailed}`);
                    }
                }

                // The first of a name, as on the phone: the library's before the app's.
                const listed = [...library, ...own, ...tools].filter((skill, index, all) => all.findIndex((other) => other.name === skill.name) === index);

                return machineSkillsText(formatSkillsForPrompt(listed, "read").trim(), failed, libraryFailed);
            },
            machines: () =>
                this.machines
                    .sshHosts()
                    .filter(({ machine }) => machine.remote !== undefined)
                    .map(({ machine, alias }) => ({
                        id: machine.id,
                        name: machine.name,
                        alias,
                        address: `${machine.user}@${machine.host}${machine.port === undefined ? "" : `:${machine.port}`}`,
                        home: machine.remote!.home,
                        windows: machine.remote!.platform === "windows",
                        askRun: machine.askRun === true,
                    })),
            home: this.#home,
            resolveModel: (spec) => resolveModel(this.models, spec, this.signInNeeded),
            subagentModels: () => this.config.subagentModels,
            subagentDefaults: (id) => this.subagentDefaults(id),
            modelsReport: (query, available, options) => this.modelsReport(query, available, options),
            docsImages: {
                model: () => this.config.docsImageModel,
                models: () => this.imageModels(),
                choose: (model) => this.setDocsImageModel(this.#person(this.config.users.find((user) => user.role === "owner")!.id), model),
                describe: (mime, data, prompt) => this.describeImage(mime, data, prompt),
            },
            documents: {
                provide: (documents) => {
                    this.#documents = documents;

                    return () => {
                        if (this.#documents === documents) {
                            this.#documents = undefined;
                        }
                    };
                },
                scopes: async (person) => await this.#documentsFor(person).scopes(),
                call: async (person, scope, method, args) => await this.#documentsFor(person).call(String(scope), String(method), Array.isArray(args) ? args : []),
            },
            modelProblem: (ref, fresh) => this.providers.problem(ref, fresh),
            requesterOf: (conversationId) => this.attribution.requesterOf(conversationId),
            roleOf: (personId) => this.config.userById(personId)?.role,
            ready: () => this.#ready,
            people: () => this.config.users.map((user) => ({ id: user.id, name: user.name, role: user.role })),
            devices: (userId) => this.devices(this.#person(userId)),
            signOutDevice: (userId, id) => this.signOutDevice(this.#person(userId), id),
            appSettings: () => appSettings(this),
            person: (userId) => this.#person(userId),
            // From Pi no device is "this one": the owner's phone app signs in again by itself.
            signOutEverywhere: (userId) => this.signOutEverywhere(this.#person(userId)),
            startSession: async ({ userId, cwd, title, message, via, plan }) => {
                const user = this.config.userById(userId);

                if (user === undefined) {
                    throw new HttpError(404, "That person is not in the app.");
                }

                const { id } = await this.commands.createSession(user, { cwd, title });

                if (plan === true) {
                    await this.commands.setPlan(id, user, true);
                }

                await this.commands.submit(id, user, { text: message, requestId: randomUUID() }, via);

                return Number(id);
            },
            sendToSession: async ({ userId, session, message, via }) => {
                const user = this.config.userById(userId);

                if (user === undefined) {
                    throw new HttpError(404, "That person is not in the app.");
                }

                await this.commands.submit(
                    session as unknown as ConversationId,
                    user,
                    { text: message, requestId: randomUUID(), mode: "followUp" },
                    via,
                );
            },
            onSessionEvent: (listener) =>
                this.phoneEvents.subscribe((event) => listener({ kind: event.kind, session: event.session, text: event.text })),
            quietSessions: (test) => this.phoneEvents.quiet(test),
            run: (cwd, command, timeoutSeconds = 120) => this.runIn(cwd, command, timeoutSeconds),
            sessionTitle: (session) => this.sessionMeta(session as unknown as ConversationId)?.title,
            sessionMachine: (session) => (this.sessionMeta(session as unknown as ConversationId) === undefined ? undefined : this.places.machineOf(this.cwdOf(session as unknown as ConversationId))?.name),
            cwdOf: (id) => this.cwdOf(id),
            sharedCopy: {
                export: (session) => this.piHandoff.sessionFile(session as unknown as ConversationId),
                import: async (name, text) => {
                    const owner = this.config.users.find((user) => user.role === "owner")!;
                    const { path } = await this.piSessions.import(owner, name, Buffer.from(text));
                    const { id } = await this.commands.continuePiSession(owner, path, this.defaultCwd);

                    return { id: Number(id) };
                },
            },
            teammates: {
                save: (account) => this.#saveTeammate(account),
                remove: (id) => {
                    if (this.config.userById(id)?.role !== "owner") {
                        this.#forget(id);
                        this.#peopleChanged();
                    }
                },
                exists: (id) => this.config.userById(id) !== undefined,
            },
            sessionState: (session) => this.sessionState(session as unknown as ConversationId),
            lastAnswer: (session, whole) => this.lastAnswer(session as unknown as ConversationId, whole),
            settleSession: async (session, reason, ifUnset = false) => {
                if (this.sessionMeta(session as unknown as ConversationId) === undefined) {
                    return;
                }

                await this.harness.commit(async (tx) => {
                    const meta = (await tx.doc(SessionsDoc)).items[String(session)];

                    if (meta !== undefined && !(ifUnset && meta.settle !== undefined)) {
                        meta.settle = { state: "settled", at: Date.now(), reason };
                    }
                }, context);
            },
            groupSession: async (session, group) => {
                const current = this.sessionMeta(session as unknown as ConversationId);

                if (current === undefined || JSON.stringify(current.group ?? null) === JSON.stringify(group)) {
                    return;
                }

                await this.harness.commit(async (tx) => {
                    const meta = (await tx.doc(SessionsDoc)).items[String(session)];

                    if (meta === undefined) {
                        return;
                    }

                    if (group === null) {
                        delete meta.group;
                    } else {
                        meta.group = group;
                    }
                }, context);
            },
            canSee: (userId, conversationId) => {
                const user = this.config.userById(userId);

                return user !== undefined && this.canSee(user, conversationId);
            },
            runCheck: (conversationId, callContext) => this.runCheck(conversationId, callContext),
            stepCheck: (source, access) => {
                const person = typeof source === "object" ? source.person : this.attribution.requesterOf(source as ConversationId);
                const now = person === undefined ? undefined : this.config.userById(person);

                if (now === undefined || !mayUse(now, access) || (typeof source !== "object" && !this.canSteer(now.id, source as ConversationId))) {
                    throw new HttpError(403, "Your access changed meanwhile: nothing was changed.");
                }
            },
            ask: (request, askContext) => ask(this.approvals, (asked, at) => askedAt(this.harness, asked, at), request, askContext),
            dropIns: {
                replaces: (pkg) => this.dropInReplaces(pkg),
                install: (userId, pkg, replace, options) => this.installDropIn(this.#person(userId), pkg, replace, options),
                remove: (userId, file, options) => this.removeDropIn(this.#person(userId), file, options),
                enabled: (file) => this.loader.enabled(file),
            },
            extensionModules: {
                list: () => this.loader.list(),
                nameClashes: () => this.loader.nameClashes(),
                builtInToolNames: () => this.loader.builtInToolNames(),
                dropInFolder: () => this.loader.dropInFolder,
                browserReports: (file) => this.webs.reports(file),
                browserPlaces: () => this.webs.places(),
            },
            hide: (value) => this.hidden.add(value),
            coreSecrets: this.coreSecrets,
            commandEnv: (provider) => this.commandEnvs.add(provider),
            annotateTurns: (name, annotate) => this.turnNotes.add(name, annotate),
            inbox: Object.freeze({ deliver: (target: ConversationId, delivery: InboxDelivery) => this.inbox.deliver(target, delivery) }),
            notice: (level, message, conversationId) => this.notice(level, message, conversationId),
            heldBack: (conversationId) => this.spend.heldBack(conversationId),
            onLimitsChanged: (listener) => this.spend.onLimitsChanged(listener),
            // The subagents' stall watch (PP-570): a wait for a limit is no stall, and a stuck call stops alone.
            limitWaiting: (conversationId) => this.limits.waiting(Number(conversationId)) !== undefined,
            // The owner's times (PP-583), read at each look.
            stallTimes: () => {
                const { notice, stop } = this.config.subagentStall;

                return { softMs: notice * 60_000, hardMs: stop * 60_000 };
            },
            stopToolCall: async (conversationId, callId) => {
                const slot = (await this.harness.snapshot(LiveDoc, conversationId, context))?.tools?.find((tool) => tool.callId === callId && tool.status === "running");

                if (slot?.taskId === undefined) {
                    return false;
                }

                await this.harness.abortTask(slot.taskId, context);

                return true;
            },
            schedules: this.schedules,
            sessions: this.sessionControl,
            sessionSearch: this.sessionSearch,
            totalRecall: this.totalRecall,
            para: this.para,
            secrets: this.secrets,
            policy: this.policy,
            machineStore: this.machines,
            sshKeys: this.sshKeys,
            machineTools: this.machineTools,
            jobs: this.jobs,
            phone: this.phoneControl,
            computer: this.computerControl,
            rootOf: (conversationId) => Number(this.rootOf(conversationId as unknown as ConversationId)),
            parentOf: (conversationId) => {
                const parent = this.parentOf(conversationId as unknown as ConversationId);

                return parent === undefined ? undefined : Number(parent);
            },
            betterSessionOf: (conversationId) => {
                const session = this.better.sessionOf(conversationId as unknown as ConversationId);

                return session === undefined ? undefined : Number(session);
            },
            web: this.web,
            xSearch: this.xSearch,
            images: this.images,
            videos: this.videos,
            audio: this.audio,
            envOf: (cwd) => this.places.env(cwd),
            teamServer: this.#teamServer,
            syncTeamMachines: () => this.syncTeamMachines(),
            wikiCapture: this.paraCapture,
            setWikiRerankModel: (model) => this.#setWikiRerankModel(model),
            goals: this.goals,
            selfCompact: this.selfCompact,
            coldSubagents: this.coldSubagents,
            subagentRetire: this.subagentRetire,
            text: Object.freeze({ quoted, defang }),
            thinkingLevels: THINKING_LEVELS,
        };

        this.#registry = registry;
        this.#host = host;
        // The owner's drop-ins (the owner's decision, 2026-10-26): modules the owner puts in `<data>/extensions`, each off
        // until turned on. Nothing downloads them. Its `node_modules` leads to the app's, so they import the packages the
        // server runs.
        const dropIn = join(this.dataDir, "extensions");

        prepareDropInFolder(dropIn, join(APP_ROOT, "node_modules"));

        this.loader = new ExtensionLoader(
            registry,
            host,
            // The drop-ins that come with pi-phone (PP-706): in the app's own folder, off until the owner turns them on.
            { builtIn: join(APP_ROOT, "src", "server", "extensions"), bundled: join(APP_ROOT, "src", "extensions-bundled"), dropIn },
            (file) => this.config.extensionChoice(file),
            // What a module's load says can name the server's folders, or quote a provider: the owner's to read.
            { webs: this.webs, notify: (level, message) => this.ownerNotice(level, message) },
        );
        await this.themes.load().catch((error: unknown) => {
            this.#log(`Themes could not be read: ${describe(error)}`);
        });
        await this.#themeDefaultStillHere();
        await this.loader.loadAll();

        // Pi Durable upgrades the database as it opens, one way (1.4: schema 2; 1.8: schema 3), or each conversation's
        // `pi.live` as it next writes it (1.10: version 4): a checked copy first, or no start (PP-134, PP-562, PP-645).
        // Minutes with a large database: each step is in the server's "starting" answer.
        const pending = pendingUpgrade(this.dataDir);
        const upgrading = pending?.schema === true;
        const copyStarted = Date.now();
        let copied: Awaited<ReturnType<typeof safetyCopyBeforeUpgrade>>;

        try {
            copied = await safetyCopyBeforeUpgrade(this.dataDir, { progress: (step) => startupStep(step) });
        } finally {
            startupStep(undefined);
        }

        if (copied.made) {
            this.#log(
                `Kept a copy of the database before Pi ${UPGRADE_PI}'s upgrade: ${copied.file} (${copied.bytes} bytes, ${Math.round((Date.now() - copyStarted) / 1000)} s, removed after ${SAFETY_COPY_DAYS} days).`,
            );
        } else if (copied.removed !== undefined) {
            this.#log(`Removed a copy of the database from before an upgrade (${SAFETY_COPY_DAYS} days old): ${copied.removed}.`);
        }

        if (pending?.live === true) {
            this.#log(`Pi ${UPGRADE_PI} stores each session's state at version ${LIVE_VERSION} as it next writes it: an older pi-phone cannot read it after.`);
        }

        const upgradeStarted = Date.now();

        if (upgrading) {
            startupStep({ stage: "upgrade" });
            this.#log(`Upgrading the database to schema ${UPGRADED_SCHEMA} for Pi ${UPGRADE_PI}: once, it can take minutes.`);
        }

        if (upgrading) {
            // In a worker: on this thread the server could not answer the starting screen meanwhile.
            try {
                await upgradeDatabase(this.dataDir);
            } finally {
                startupStep(undefined);
            }

            this.#log(`Upgraded the database to schema ${UPGRADED_SCHEMA} in ${Math.round((Date.now() - upgradeStarted) / 1000)} s.`);
        }

        // The cleanup the owner scheduled (Menu › Storage, PP-573): before the storage opens, as rows never change behind
        // it. Minutes with a large database, each step on the starting screen.
        try {
            await maintainAtStart(
                this.dataDir,
                (line) => this.#log(line),
                (step) => startupStep("done" in step ? { stage: "cleanup", step: step.stage, done: step.done, total: step.total } : { stage: "cleanup", step: step.stage }),
            );
        } finally {
            startupStep(undefined);
        }

        const storage = await openNodeSqliteStorage(join(this.dataDir, "pocket.sqlite"));

        this.#openingStorage = storage;

        this.harness = await Harness.open(
            storage,
            {
                models: this.models,
                registry,
                settings: this.#harnessSettings(),
                now: this.now,
                // Marks a compaction's summarize phase for `compactionTail` (PP-650); every other span is a no-op.
                telemetry: this.compactionTail.telemetry,
                // The app arms the wake for sleeping tasks itself, so that a clock jump (a suspend) can arm it again
                // (`#armWake`, PP-647).
                onWake: (wake) => this.#armWake(wake.at),
                // Commands' output with secrets' and hidden values replaced as it streams, and what extensions add to
                // each command's environment (`secrets.ts`, `hidden.ts`).
                env: ({ conversationId, cwd }) => this.#wrapped(conversationId, cwd ?? this.defaultCwd),
                conversationCreated: async (tx, conversation) => {
                    // Every conversation gets the app's documents up front, so views can read them from the start.
                    await tx.doc(AuthorsDoc, conversation.id);
                    await tx.doc(ArtifactsDoc, conversation.id);
                    await tx.doc(SubagentsDoc, conversation.id);
                },
                onReport: (report) => this.notice("warning", describe(report.error)),
            },
            context,
        );

        const conversations = await this.#recover(storage);

        await this.spend.load(conversations);
        await this.spend.loadVoice();

        // An observer that throws is detached for good: one commit's error must not stop the app hearing of the rest.
        const commits = this.harness.observeCommits({
            advance: (publication) => {
                try {
                    this.#committed(publication);
                } catch (error) {
                    this.notice("warning", describe(error));
                }
            },
            end: () => {},
        });

        this.#unsubscribeCommits = () => commits.detach();
        // A Stop ends the interviews its run waited on (PP-729): an answer after it would reach nobody.
        this.#unobserveApprovals = this.approvals.observe((change) => {
            if (change.event === "resolved" && change.outcome === "stopped" && change.request.form?.type === "interview") {
                void this.#endStoppedInterview(change.request, change.request.form.callId);
            }
        });
        this.#unsubscribeApprovals = this.approvals.subscribe((id) => {
            // A call that waits for a person: the phone hears of it once, under its session.
            const pending = this.approvals.all();

            for (const request of pending) {
                if (!this.#toldApprovals.has(request.id)) {
                    this.#toldApprovals.add(request.id);
                    const session = this.rootOf(request.conversationId);

                    // Said in the owner's language when the phone fetches it (`inLanguage`, PP-85).
                    const asked: Said =
                        request.form?.type === "secret"
                            ? said("Pi asks for a secret: {name}", { name: request.form.name })
                            : request.form?.type === "ask"
                              ? said("Pi asks you: {title}", { title: request.form.title })
                              : request.form?.type === "extension"
                              ? said("Pi asks to install the extension {module}", { module: request.form.module })
                              : request.form?.type === "creator"
                              ? said("Pi asks to make a drop-in: {title}", { title: request.form.title })
                              : request.form?.type === "interview"
                              ? request.form.count === 1
                                  ? said("Pi has a question: {title}", { title: request.form.title })
                                  : said("Pi has {n} questions: {title}", { n: request.form.count, title: request.form.title })
                              : said("Pi asks to run {tool}: {subject}", { tool: request.tool, subject: request.subject.slice(0, 280) });
                    const title = this.#sessions[String(session)]?.title;

                    this.phoneEvents.add({
                        kind: "approval",
                        session: Number(session),
                        title: title ?? "Session",
                        text: translator("en")(asked.text, asked.vars).slice(0, 300),
                        say: { text: asked, ...(title === undefined ? { title: said("Session") } : {}) },
                    });
                }
            }

            for (const told of this.#toldApprovals) {
                if (!pending.some((request) => request.id === told)) {
                    this.#toldApprovals.delete(told);
                }
            }

            void this.#rooms.get(id)?.then(
                (room) => room.schedule(),
                () => {},
            );
            const root = this.rootOf(id);

            // A subagent's call waits on its session's peek tile too.
            if (root !== id) {
                void this.#rooms.get(root)?.then(
                    (room) => room.schedulePeek(),
                    () => {},
                );
            }

            this.#scheduleSessions();
        });

        // Subagents idle longer than the setting leave their sessions (PP-515), before work resumes: none is at work yet.
        await this.subagentRetire.atStart([...this.#subagents.keys()]);
        // Sessions and settings on a Google Antigravity model's old id go on with its family, before their work resumes.
        await this.upgradeModels().catch((error: unknown) => this.log(`models: old ids not moved: ${describe(error)}`));
        // Work a previous process left unfinished continues now.
        this.harness.resume();
        // From now on the wake for sleeping work resumes the harness, and a clock that jumps ahead wakes it (PP-647).
        this.#resumed = true;
        this.#armWake(this.#wakeAt);
        this.#watchClock();
        // The last cleanup's purge, said in `pocket.deleted`; removals a stop cut short, finished (PP-573).
        await this.storageCleanup.syncLast().catch((error: unknown) => this.log(`storage: the last cleanup not recorded: ${describe(error)}`));
        void this.sessionRemoval.resume().catch((error: unknown) => this.log(`storage: removals not finished: ${describe(error)}`));
        // Messages along lines that wait for their turn or their answer (PP-702).
        this.sessionRoutes.start();
        // Idle sessions' captures into the wiki, from now on.
        this.paraCapture.start();
        // The session search's index (PP-588): opened now, built in small batches once the app has settled.
        this.sessionSearch.start();
        // Machines' pictures that wait on the phone go to their machines (PP-587).
        this.mediaSync.start();
        // What sessions' commands left running before the restart, found again (PP-704).
        this.background.start();
        // Tabs nobody uses cost memory (a WebView, a Chrome tab: 50–150 MB each): closed after a while.
        this.#browserSweep = setInterval(() => void this.sweepBrowsers(Date.now()), BROWSER_SWEEP_MS);
        this.#browserSweep.unref();
    }

    /**
     * Close the tabs of sessions' browsers nobody has used for `BROWSER_IDLE_MS` (not while Pi acts, someone watches, or a
     * person took over), and at once those of sessions archived or deleted. Sign-ins stay: they are the place's profile.
     * A subagent's browser goes with its session: subagents are not in the sessions list, and one counted as gone lost its
     * place and tabs every minute, so it browsed on the phone again between calls (PP-450).
     */
    async sweepBrowsers(now: number): Promise<void> {
        for (const [key, browser] of this.#browsers) {
            const session = this.#sessions[String(this.rootOf(Number(key.slice(key.lastIndexOf("#") + 1)) as ConversationId))];
            const gone = session === undefined || session.archived === true;

            if (gone) {
                this.#browserSizes.set(key, undefined);
                this.#browserSites.forget(key);

                // Its choice of place goes, and a browser it attached to is let go (it runs on).
                const id = Number(key.slice(key.lastIndexOf("#") + 1));

                if (this.#browserPlaces.of(id) !== undefined) {
                    this.#browserPlaces.set(id, undefined);
                    this.#browserPlacesChanged();
                }

                if (this.#attached.get(id)?.place === key.slice(0, key.lastIndexOf("#"))) {
                    await this.detachBrowser(id).catch((error: unknown) => this.#log(`browser: detaching ${key}: ${describe(error)}`));

                    continue;
                }
            }

            if (!browser.hasTabs || (!gone && browser.idleFor(now) < BROWSER_IDLE_MS)) {
                continue;
            }

            try {
                await browser.close();
                this.#log(`browser: closed ${key}'s tabs (${gone ? "session archived or deleted" : "idle"})`);
            } catch (error) {
                this.#log(`browser: closing ${key}'s tabs: ${String(error)}`);
            }
        }
    }

    /**
     * What this process keeps in memory about every conversation, read back from storage at startup: which are busy,
     * their agents, chat, subagents, and who Pi works for in each. Authors a crash kept out of the authors documents are
     * written back, in one commit. Returns every conversation's id.
     */
    async #recover(storage: Storage): Promise<ConversationId[]> {
        this.#sessions = { ...((await this.harness.snapshot(SessionsDoc, context))?.items ?? {}) };
        const conversations: ConversationId[] = [];
        const unrecorded = new Map<ConversationId, Missing[]>();
        let cursor: Cursor | undefined;

        do {
            const page = await this.harness.commit(
                (tx) => tx.scanConversations({}, 256, cursor),
                context,
            );

            for (const { id } of page.items) {
                conversations.push(id);
                const live = await this.harness.snapshot(LiveDoc, id, context);

                if (live?.run !== undefined) {
                    this.#busy.add(id);
                    this.#busySince.set(id, Date.now());
                }

                // A compaction that resumes asks the model too: it may wait for a limit.
                if ((live?.compactions?.length ?? 0) > 0) {
                    this.#compacting.add(id);
                }

                const agent = await this.harness.snapshot(AgentDoc, id, context);

                if (agent !== undefined) {
                    this.#agents.set(id, agent as AgentState);
                }

                this.#noteChat(id, (await this.harness.snapshot(ChatDoc, id, context))?.messages);
                const missing = await this.attribution.recover(
                    storage,
                    id,
                    await this.harness.snapshot(AuthorsDoc, id, context),
                );

                if (missing.length > 0) {
                    unrecorded.set(id, missing);
                }

                this.#noteSubagents(id, await this.harness.snapshot(SubagentsDoc, id, context));
                this.#noteHelper(id, await this.harness.snapshot(BetterHelperDoc, id, context));
            }

            cursor = page.next;
        } while (cursor !== undefined);

        await this.attribution.repair(unrecorded);

        return conversations;
    }

    /** Every commit, as Pi Durable publishes it: what the app keeps in memory follows it, and so do the open views. */
    #committed(publication: CommitPublication): void {
        let sessionsChanged = false;
        let alreadyPaid = false;

        // A cache keeper's warm (PP-209) stores its payer's spend in the same commit as its usage: nothing more is owed.
        for (const change of publication.changes) {
            if (change.type === "document" && change.record.kind === SpendDoc.definition.kind && change.kind === "change") {
                this.spend.countedChanged(change.value as { people: Record<string, number>; team?: Record<string, number> });
                alreadyPaid = true;
            }
        }

        // Usage in a commit is from the work that was going on before it: it is counted before a message the same
        // commit places changes whom Pi works for.
        for (const change of publication.changes) {
            if (
                change.type === "document" &&
                change.record.kind === UsageDoc.definition.kind &&
                change.conversationId !== undefined
            ) {
                this.spend.usageChanged(
                    change.conversationId,
                    change.kind === "change" ? (change.value as UsageState) : null,
                    alreadyPaid,
                );

                // A team's top session with a limit shows the team's spend: it follows a linked session's too.
                const root = this.rootOf(change.conversationId);
                const top = this.spend.teamRoot(root);

                if (top !== root && this.#sessions[String(top)]?.budget !== undefined) {
                    void this.#rooms.get(top)?.then(
                        (room) => room.schedule(),
                        () => {},
                    );
                }
            }
        }

        for (const change of publication.changes) {
            if (change.type === "document") {
                if (this.#documentCommitted(change)) {
                    sessionsChanged = true;
                }
            } else if (change.type === "entry") {
                // The session search's index reads it soon (PP-588).
                this.sessionSearch.entryCommitted(change.value.conversationId);

                // A summary placed: Total Recall's tools are offered from the next request (PP-651).
                if (change.value.kind === "pi.compaction") {
                    const compacted = change.value.conversationId;

                    void this.totalRecall.compacted(compacted).catch((error: unknown) => this.log(`total recall: tools not offered in ${String(compacted)}: ${describe(error)}`));
                }
            } else if (change.type === "submission") {
                this.attribution.submissionCommitted(change.value);

                // A pasted key's card goes under its message once the message is in the transcript (PP-591).
                if (change.value.type === "input" && change.value.entry !== undefined) {
                    this.pastedKeys.placed(Number(change.value.conversationId), change.value.requestId, Number(change.value.entry));
                }

                // A run that failed because its provider's sign-in could not be renewed marks that provider; one that
                // was answered shows its provider works, and a mark it had (signed in again in Pi's terminal app, say)
                // is asked again.
                const ranOn = this.#agents.get(change.value.conversationId)?.model?.provider;

                if (change.value.status === "unanswered" && change.value.reason === "model_error") {
                    this.providers.runFailed(change.value.detail);
                } else if (change.value.status === "done" && ranOn !== undefined) {
                    this.providers.runAnswered(ranOn);
                }

                // A summary Pi wrote for compact_self compacts it now (PP-473); otherwise its context past the session's
                // auto-compact percentage (PP-78) does.
                // Not a `/better` helper's (PP-506): it ends with its answer, and compacting it would cost for nothing.
                if (change.value.status === "done" && this.better.sessionOf(change.value.conversationId) === undefined) {
                    const ended = change.value.conversationId;
                    const ref = this.#agents.get(ended)?.model;
                    const window = ref === undefined ? undefined : this.models.getModel(ref.provider, ref.modelId)?.contextWindow;

                    void this.selfCompact
                        .afterRun(ended)
                        .then((compacting) => (compacting ? undefined : this.autoCompact.afterRun(ended, window)))
                        .catch((error: unknown) => this.log(`auto-compact: ${describe(error)}`));
                }

                // A run spent some of its account's plan: its figures are asked again (`usage-limits.ts`).
                if (ranOn !== undefined && (change.value.status === "done" || change.value.status === "unanswered")) {
                    this.usageLimits.afterRun(ranOn);

                    // A team subscription's (PP-74): asked of the team server, which keeps them a minute; every tab told.
                    if (this.teamAccounts.label(ranOn) !== undefined) {
                        void this.teamAccounts
                            .usage(true)
                            .then((found) => {
                                for (const usage of found.filter((each) => each.provider === ranOn)) {
                                    for (const client of this.#clients) {
                                        client.send("usage", usage);
                                    }
                                }
                            })
                            .catch((error: unknown) => this.log(`team usage not asked: ${describe(error)}`));
                    }
                }

                // Its run failed: the commit that settles it ends the run too, so the list hears of both at once.
                if (
                    change.value.status === "unanswered" &&
                    FAILED_RUN.has(change.value.reason) &&
                    this.#sessions[String(change.value.conversationId)] !== undefined &&
                    !this.#failed.has(change.value.conversationId)
                ) {
                    this.#failed.set(change.value.conversationId, whyUnanswered(change.value.reason, change.value.detail).slice(0, FAILURE_TEXT));
                    sessionsChanged = true;
                }
            }
        }

        if (sessionsChanged) {
            this.#scheduleSessions();
        }
    }

    /**
     * Pi started work in session `id` at `at`: it moves up the list, as a message sent there does, whatever started it
     * (a scheduled message, a subagent's report, a message sent again after a restart). One moved up since `at` (a
     * message through `Commands.submit` moves it too) is left as it is. A commit listener may not commit, so this commits
     * after it.
     */
    #movedUp(id: ConversationId, at: number): void {
        setImmediate(() => {
            this.harness
                .commit(async (tx) => {
                    const meta = (await tx.doc(SessionsDoc)).items[String(id)];

                    if (meta !== undefined && meta.updatedAt < at) {
                        meta.updatedAt = Date.now();
                    }
                }, context)
                .catch((error: unknown) => this.log(`session not moved up: ${describe(error)}`));
        });
    }

    /** A document changed: the views that show it update. True when the session list changed too. */
    #documentCommitted(change: Extract<DocumentCommitChange, { type: "document" }>): boolean {
        const kind = change.record.kind;
        const id = change.conversationId;
        // A retired document reads as none (Pi Durable 1.5 tags a change; before, a retirement's value was null).
        const value = change.kind === "change" ? change.value : null;
        let sessionsChanged = false;

        // A `/better` helper (PP-506): made in this commit, or at work, which its session's rows above the box follow.
        if (id !== undefined) {
            if (kind === BetterHelperDoc.definition.kind) {
                this.#noteHelper(id, value as { parent?: number; at?: number } | null);
            }

            this.better.changed(id);
        }

        if (kind === "pi.live" && id !== undefined) {
            const busy = (value as LiveState | null)?.run !== undefined;

            // A compaction asks the model too (an idle session's manual one has no run): it may wait for a limit.
            if (((value as LiveState | null)?.compactions?.length ?? 0) > 0) {
                this.#compacting.add(id);
            } else {
                this.#compacting.delete(id);
            }

            if (busy !== this.#busy.has(id)) {
                if (busy) {
                    this.#busy.add(id);
                    this.#busySince.set(id, Date.now());
                    this.phoneControl.runStarted(Number(id));
                    this.computerControl.runStarted(Number(id));
                    // A new run starts over: whether it fails is its own to say.
                    this.#failed.delete(id);

                    if (this.#sessions[String(id)] !== undefined) {
                        this.#movedUp(id, Date.now());
                    }
                } else {
                    this.#busy.delete(id);
                    this.#busySince.delete(id);
                }

                sessionsChanged = true;

                if (!busy) {
                    this.spend.runEnded(id);
                    // No request follows the last tool call of a run that ended or was stopped (PP-209).
                    this.cacheKeeper.runEnded(Number(id));
                    // Pi is done: its phone control session ends soon after, unless it goes on (`runEnded`).
                    this.phoneControl.runEnded(Number(id));
                    this.computerControl.runEnded(Number(id));

                    if (this.#sessions[String(id)] !== undefined) {
                        this.#endedAt.set(id, Date.now());
                        this.#tellPhone(id);
                    }
                }

                // A parent shows its subagents' busy state.
                for (const pending of this.#rooms.values()) {
                    void pending.then((room) => {
                        if (
                            Object.values(room.subagents).some(
                                (record) => record.conversationId === id,
                            )
                        ) {
                            room.schedule();
                        }
                    });
                }
            }
        } else if (kind === "pi.agent" && id !== undefined) {
            if (value !== null) {
                this.#agents.set(id, value as AgentState);
            }

            const parent = this.#parents.get(id);

            // A subagent's row in its parent's subagents bar shows its model (PP-492).
            if (parent !== undefined) {
                void this.#rooms.get(parent)?.then(
                    (room) => room.schedule(),
                    () => {},
                );
            }

            sessionsChanged = true;
        } else if (kind === SessionsDoc.definition.kind) {
            this.#sessions = {
                ...((value as { items?: Record<string, SessionMeta> } | null)?.items ?? {}),
            };
            sessionsChanged = true;

            // Views show a session's title, limit, and worktree from here.
            for (const pending of this.#rooms.values()) {
                void pending.then(
                    (room) => room.schedule(),
                    () => {},
                );
            }
        } else if (kind === FolderFavoritesDoc.definition.kind) {
            this.folderFavorites.committed(value as { users: Record<string, string[]> } | null);
        } else if (kind === SessionGroupsDoc.definition.kind) {
            this.sessionGroups.committed(value as { users: Record<string, SessionGroupsOf> } | null);
        } else if (kind === KeptPagesDoc.definition.kind) {
            this.keptPages.committed();
        } else if (ROOM_DOCS.has(kind) && id !== undefined) {
            // A kept page follows its artifact's newest version and title (PP-370).
            if (kind === ArtifactsDoc.definition.kind) {
                void this.keptPages.artifactsChanged(id).catch((error: unknown) => this.log(`kept pages not updated: ${describe(error)}`));
            }

            if (kind === ChatDoc.definition.kind) {
                if (
                    this.#noteChat(
                        id,
                        (value as { messages?: ChatMessage[] } | null)?.messages,
                    )
                ) {
                    sessionsChanged = true;
                }
            } else if (kind === SubagentsDoc.definition.kind) {
                this.#noteSubagents(id, value as SubagentsValue | null);
                // The list counts each session's subagents, and the board lists them.
                sessionsChanged = true;
            }

            void this.#rooms.get(id)?.then(
                (room) => room.setDoc(kind, value as Record<string, unknown> | null),
                () => {},
            );

            if (kind === TurnsDoc.definition.kind) {
                for (const pending of this.#rooms.values()) {
                    void pending.then(
                        (room) => {
                            if (room.id !== id && this.rootOf(room.id) === id) {
                                room.setDoc(kind, value as Record<string, unknown> | null);
                            }
                        },
                        () => {},
                    );
                }
            }
        }

        return sessionsChanged;
    }

    /** How model requests stream here: Pi's timeout and retries. Pi Durable's requests and PiP's summaries use them. */
    streamSettings(): { timeoutMs: number; maxRetryDelayMs?: number; maxRetries?: number } {
        const read = <T>(get: () => T): T | undefined => {
            try {
                return get();
            } catch {
                return undefined;
            }
        };

        const provider = read(() => this.settings.getProviderRetrySettings());
        const idle = read(() => this.settings.getHttpIdleTimeoutMs()) ?? 300_000;

        return {
            timeoutMs: provider?.timeoutMs ?? (idle === 0 ? 2_147_483_647 : idle),
            ...(provider?.maxRetryDelayMs === undefined
                ? {}
                : { maxRetryDelayMs: provider.maxRetryDelayMs }),
            ...(provider?.maxRetries === undefined ? {} : { maxRetries: provider.maxRetries }),
        };
    }

    #harnessSettings(): HarnessSettings {
        const settings = this.settings;

        const safe = <T>(read: () => T): T | undefined => {
            try {
                return read();
            } catch {
                return undefined;
            }
        };

        const registry = () => this.#registry;
        const stream = () => this.streamSettings();
        // Every model Pi knows gets room for its summary when Pi's settings set no reserve (`compaction.ts`, PP-566).
        const compaction = compactionReader(settings, () => this.#knownModels());

        return {
            // Pi Durable 1.4 parks a task cut off 5 times in a row without a change. Android stops the app often, and a
            // phase may wait for hours (a provider's limit, PP-135) without changing: such kills must not park it.
            restartLimit: Infinity,
            // Every installed extension, in install order, but the wiki capture session's own: only it selects that.
            get extensions() {
                return registry()
                    ?.snapshot()
                    .installed()
                    .filter((extension) => extension.name !== CAPTURE_EXTENSION);
            },
            get stream() {
                return stream();
            },
            get compaction() {
                return compaction();
            },
            get retry() {
                return safe(() => settings.getRetrySettings()) ?? {};
            },
            get steeringMode() {
                return safe(() => settings.getSteeringMode());
            },
            get followUpMode() {
                return safe(() => settings.getFollowUpMode());
            },
        } as HarnessSettings;
    }

    /** The models Pi knows, as `#modelCache` keeps them. */
    #knownModels(): readonly ReserveModel[] {
        const now = Date.now();
        const providers = this.models.getProviders();
        const cached = this.#modelCache;

        if (
            cached === undefined ||
            now - cached.at >= 5_000 ||
            providers.length !== cached.providers.length ||
            providers.some((provider, index) => provider !== cached.providers[index])
        ) {
            this.#modelCache = { models: this.models.getModels(), providers, at: now };
        }

        return this.#modelCache!.models;
    }

    /** A provider's models changed (a sign-in, a catalog reload): the next compaction read reads them again. */
    knownModelsChanged(): void {
        this.#modelCache = undefined;
        // A sign-in came or went: x_search follows xAI's (PP-659).
        void this.syncXSearch();
    }

    /**
     * Offer `x_search` while xAI is signed in, and only then (PP-659): when the sign-in came or went since the web module
     * was built, it is built again, for the next request of every session. Done at each sign-in or sign-out in Settings ›
     * Providers, and before each message, which also sees a key set any other way.
     */
    async syncXSearch(): Promise<void> {
        if (this.loader === undefined || !this.xSearch.changed || !this.loader.enabled(WEB_FILE)) {
            return;
        }

        try {
            await this.loader.reload(WEB_FILE);
        } catch (error) {
            // A module's error can name the server's folders: the owner's to read.
            this.ownerNotice("error", `Web access failed to reload: ${describe(error)}`);
        }
    }

    /** Where a conversation's commands run (its goals' checks): its folder, as its other commands run there. */
    envFor(id: ConversationId): ExecutionEnv {
        return this.#wrapped(id, this.cwdOf(id));
    }

    /**
     * A folder's environment for a session: output with the secrets and the session's hidden values replaced as it
     * streams, and what extensions add to each command's environment (`host.commandEnv`).
     */
    #wrapped(id: ConversationId, cwd: string): ExecutionEnv {
        // A command quiet for the owner's limit is stopped, as timed out (`deadline.ts`, PP-569). Each command carries the
        // session's marks, which find what it leaves running (`background.ts`, PP-704).
        return this.background.wrap(
            withQuietLimit(
                this.commandEnvs.wrap(this.secrets.guard(this.places.env(cwd), Number(id)), Number(id), cwd),
                () => this.config.commandQuietMinutes * 60_000,
            ),
            Number(id),
            cwd,
        );
    }

    /** The owner sets how long a command may print nothing before it is stopped (PP-569): minutes, 0 for never. */
    async setCommandQuietMinutes(user: User, minutes: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof minutes !== "number" || !(QUIET_CHOICES as readonly number[]).includes(minutes)) {
            throw new HttpError(400, `commandQuietMinutes must be one of ${QUIET_CHOICES.join(", ")}`);
        }

        if (minutes !== this.config.commandQuietMinutes) {
            this.config.commandQuietMinutes = minutes;
            await this.#refreshClients();
        }
    }

    // ─── Clients ────────────────────────────────────────────────────────────

    notice(
        level: "info" | "warning" | "error",
        message: string,
        conversationId?: ConversationId,
    ): void {
        this.#log(`[${level}] ${message}`);

        for (const client of this.#clients) {
            // Server-wide notices can name other sessions' folders: people invited to one session do not get them. One
            // about PiP reaches the tabs with its panel open too: the panel has no notices of its own.
            const reaches =
                conversationId === undefined
                    ? client.user.sessions === undefined
                    : (client.conversationId === conversationId ||
                          client.pip?.conversationId === conversationId) &&
                      this.canSee(client.user, conversationId);

            if (reaches) {
                this.#sendNotice(client, level, message);
            }
        }
    }

    /**
     * One notice to one tab, unless it just got the same one (PP-728): a burst of the same notice (a loop that warns, the
     * same failure from several places) shows once, not once a change.
     */
    #sendNotice(client: Client, level: "info" | "warning" | "error", message: string): void {
        const key = `${level}\0${message}`;
        const now = Date.now();

        if (client.noticed?.key === key && now - client.noticed.at < NOTICE_FOLD_MS) {
            countWork("notice.folded");

            return;
        }

        client.noticed = { key, at: now };
        countWork("send:notice");
        client.send("notice", { level, message });
    }

    /** A notice for the owner's tabs alone: about what only they may change. */
    ownerNotice(level: "info" | "warning" | "error", message: string): void {
        this.#log(`[${level}] ${message}`);

        for (const client of this.#clients) {
            if (client.user.role === "owner") {
                this.#sendNotice(client, level, message);
            }
        }
    }

    /** Every open view builds itself again: what it shows from outside its documents changed (a model's sign-in). */
    /**
     * A session's run ended: the phone hears how (`phone-events.ts`), with the end of its last answer. After this
     * commit's other changes, so a failure the same commit settles is known.
     */
    #tellPhone(id: ConversationId): void {
        setImmediate(() => {
            void (async () => {
                const named = this.#sessions[String(id)]?.title;
                const title = named ?? "Session";
                // The app's own words are said in the owner's language when the phone fetches them (PP-85); Pi's are Pi's.
                const sayTitle = named === undefined ? { title: said("Session") } : {};

                if (this.#failed.has(id)) {
                    const failed = said("The run failed. Open it to see why.");

                    this.phoneEvents.add({ kind: "failed", session: Number(id), title, text: failed.text, say: { text: failed, ...sayTitle } });

                    return;
                }

                const text = (await this.lastAnswer(id)).slice(0, 300);

                this.phoneEvents.add({
                    kind: "done",
                    session: Number(id),
                    title,
                    text: text || "Done.",
                    say: { ...(text === "" ? { text: said("Done.") } : {}), ...sayTitle },
                });
            })().catch((error: unknown) => this.log(`phone not told: ${describe(error)}`));
        });
    }

    /** Where a session's work is now (the Projects extension's checks on its task sessions). */
    sessionState(id: ConversationId): { busy: boolean; busySince?: number; waiting: boolean; failed: boolean; endedAt?: number } | undefined {
        if (this.#sessions[String(id)] === undefined) {
            return undefined;
        }

        const busySince = this.#busySince.get(id);
        const endedAt = this.#endedAt.get(id);

        return {
            busy: this.#busy.has(id),
            ...(busySince === undefined ? {} : { busySince }),
            waiting: this.approvals.all().some((approval) => this.rootOf(approval.conversationId) === id),
            failed: this.#failed.has(id),
            ...(endedAt === undefined ? {} : { endedAt }),
        };
    }

    /** A session's last answer as one line, or empty; `whole`: as it was written, lines and all (a reviewer's block). */
    async lastAnswer(id: ConversationId, whole = false): Promise<string> {
        const view = await (await this.harness.conversation(id, context))?.context(context);
        const answer = view?.messages.findLast((message) => message.role === "assistant");

        if (answer?.role !== "assistant") {
            return "";
        }

        const text = answer.content.flatMap((part) => (part.type === "text" ? [part.text] : []));

        return whole ? text.join("\n").trim() : text.join(" ").replace(/\s+/g, " ").trim();
    }

    /** Session `id`'s view builds again: something it shows changed outside its documents. */
    refreshView(id: ConversationId): void {
        void this.#rooms.get(id)?.then(
            (room) => room.schedule(),
            () => {},
        );
    }

    refreshViews(): void {
        for (const pending of this.#rooms.values()) {
            void pending.then(
                (room) => room.schedule(),
                () => {},
            );
        }
    }

    // ─── Waiting for a provider's limit (`limit-gate.ts`, PP-135) ───

    /** The conversation whose generation or compaction sends requests under a provider session id: only those wait. */
    async #conversationOfSession(sessionId: string): Promise<number | undefined> {
        for (const id of new Set([...this.#busy, ...this.#compacting])) {
            const mine = await this.harness.snapshot(ProviderDoc, id, context).catch(() => undefined);

            if (mine?.sessionId === sessionId) {
                return Number(id);
            }
        }

        return undefined;
    }

    /** An account's plan windows now (its usage bars), asked afresh: a team account's of the team server. */
    async #usageWindows(provider: string): Promise<UsageWindow[] | undefined> {
        const usage =
            this.teamAccounts.label(provider) !== undefined
                ? (await this.teamAccounts.usage(true)).find((each) => each.provider === provider)
                : await this.usageLimits.get(provider, true);

        return usage === undefined || "error" in usage ? undefined : usage.windows;
    }

    /** The usage bars known now, without asking anyone new: kept ones, and the team's kept a minute on the team server. */
    async #usageKnown(provider: string): Promise<UsageWindow[] | undefined> {
        const usage =
            this.teamAccounts.label(provider) !== undefined
                ? (await this.teamAccounts.usage(false)).find((each) => each.provider === provider)
                : await this.usageLimits.get(provider);

        return usage === undefined || "error" in usage ? undefined : usage.windows;
    }

    /** A wait began, changed, or ended: views, the session list, and the account cards follow. */
    #limitsChanged(): void {
        const waits = this.limits.waits();
        const now = new Set(waits.map((wait) => wait.conversationId));
        // A conversation's own retry after its own failure shows on its live line and peek too (PP-583).
        const retrying = new Set(this.limits.retries().map((retry) => retry.conversationId));
        const changed = new Set([...this.#limitWaiting, ...now, ...this.#ownRetrying, ...retrying]);

        this.#limitWaiting = now;
        this.#ownRetrying = retrying;

        for (const id of this.#limitOffers.keys()) {
            if (!now.has(id)) {
                this.#limitOffers.delete(id);
            }
        }

        for (const wait of waits) {
            this.#considerOffer(wait);
        }

        for (const id of changed) {
            const conversation = id as unknown as ConversationId;

            // A subagent's wait shows in its session too: its subagents bar, and its account card.
            for (const room of new Set([conversation, this.rootOf(conversation)])) {
                void this.#rooms.get(room)?.then(
                    (open) => open.schedule(),
                    () => {},
                );
            }
        }

        if (changed.size > 0) {
            this.#scheduleSessions();
        }
    }

    /**
     * The account card of a waiting conversation (owner's decision of 2026-10-24): its account hit a plan window's limit,
     * and another account of the same provider has room by its usage bars. Made once for each wait (and again when a
     * person said to wait: then none), from the bars known now; the view shows it when it is ready.
     */
    #considerOffer(wait: Waiting): void {
        const { view } = wait;
        const key = `${view.key}|${view.since}|${view.resetAt ?? ""}|${wait.declined}|${wait.modelId}`;

        if (this.#limitOffers.get(wait.conversationId)?.key === key) {
            return;
        }

        this.#limitOffers.set(wait.conversationId, { key });

        if (wait.declined || view.scope !== "account" || view.kind !== "reset" || view.resetAt === undefined) {
            return;
        }

        void this.#makeOffer(wait)
            .then((offer) => {
                const kept = this.#limitOffers.get(wait.conversationId);

                if (kept?.key !== key) {
                    return;
                }

                // None qualifies any more (made again after a refused answer): the view drops the card.
                if (offer === undefined) {
                    delete kept.offer;
                } else {
                    kept.offer = offer;
                }

                const id = wait.conversationId as unknown as ConversationId;

                void this.#rooms.get(this.rootOf(id))?.then(
                    (room) => room.schedule(),
                    () => {},
                );
            })
            .catch((error: unknown) => this.log(`limit card not made: ${describe(error)}`));
    }

    /**
     * Every account the waiting request may move to (owner's decision of 2026-10-24: the person chooses): the person's own
     * first, then the team server's shared ones (marked, as they spend the team's subscription), each the emptiest first.
     */
    async #makeOffer(wait: Waiting): Promise<LimitOffer | undefined> {
        const { view, modelId } = wait;

        if (view.resetAt === undefined) {
            return undefined;
        }

        const accounts: LimitOffer["accounts"] = [];

        for (const provider of this.models.getProviders()) {
            const room = await this.#qualifies(view, modelId, provider.id, false);

            if (!(room instanceof HttpError)) {
                accounts.push({
                    to: provider.id,
                    name: provider.name,
                    ...(this.#teamAccount(provider.id) ? { team: true as const } : {}),
                    used: Math.round(room.used),
                    window: room.window,
                });
            }
        }

        if (accounts.length === 0) {
            return undefined;
        }

        accounts.sort((a, b) => Number(a.team === true) - Number(b.team === true) || a.used - b.used);

        const subagent = this.#subagentName(wait.conversationId as unknown as ConversationId);

        return {
            conversationId: wait.conversationId,
            ...(subagent === undefined ? {} : { subagent }),
            provider: view.provider,
            providerName: this.models.getProvider(view.provider)?.name ?? view.provider,
            ...(view.window === undefined ? {} : { window: view.window }),
            resetAt: view.resetAt,
            until: view.until,
            modelId,
            accounts,
        };
    }

    /**
     * Whether account `to` may take a request that waits at `view`'s limit, for `modelId`: the same base provider, the
     * same model, allowed by the role, signed in, no closed gate of its own, and every plan window under 100% (asked
     * afresh with `fresh`). Its room (the window that ran out here, or its fullest), or why not, as the answer's refusal.
     */
    async #qualifies(view: WaitView, modelId: string, to: string, fresh: boolean): Promise<{ used: number; window: string } | HttpError> {
        const name = this.models.getProvider(to)?.name ?? to;

        if (to === view.provider || baseProvider(to) !== baseProvider(view.provider) || this.models.getProvider(to) === undefined) {
            return new HttpError(409, `${name} is not an account this request can move to.`);
        }

        if (this.models.getModel(to, modelId) === undefined || !this.policy.modelAllowed(to, modelId)) {
            return new HttpError(409, `${name} has no ${modelId} you may use.`);
        }

        if (!this.models.hasConfiguredAuth(to) || this.providers.needsSignIn(to) !== undefined) {
            return new HttpError(409, `${name} is not signed in: sign in to it in Providers, or pick another account.`);
        }

        if (this.limits.closed(to, modelId)) {
            return new HttpError(409, `${name} is waiting for a limit of its own: pick another account, or wait.`);
        }

        // A per-model window of another model (a Gemini Enterprise license's) does not say whether this one has room.
        const known = await (fresh ? this.#usageWindows(to) : this.#usageKnown(to)).catch(() => undefined);
        const windows = known === undefined ? undefined : windowsOf(known, modelId);

        if (windows === undefined || windows.length === 0) {
            return new HttpError(409, `${name}'s usage is not known now: pick another account, or wait.`);
        }

        const full = windows.find((window) => window.usedPercent >= 100);

        if (full !== undefined) {
            return new HttpError(409, `${name} has no room now: its ${full.label} window is full. Pick another account, or wait.`);
        }

        // The bar shown is the one that ran out here, or its fullest.
        const shown = windows.find((window) => window.label === view.window) ?? windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));

        return { used: shown.usedPercent, window: shown.label };
    }

    /**
     * Check, at the moment a person answers the card, that account `to` still qualifies for the waiting conversation's
     * request (its usage asked afresh). Refused: the card is made again from what is known now, and the refusal says why.
     */
    async recheckLimitAccount(conversationId: number, to: string): Promise<void> {
        const wait = this.limits.waiting(conversationId);

        if (wait === undefined) {
            throw new HttpError(409, "That wait is over, or already answered.");
        }

        const room = await this.#qualifies(wait.view, wait.modelId, to, true);

        if (room instanceof HttpError) {
            this.#limitOffers.delete(conversationId);
            this.#considerOffer(wait);

            throw room;
        }
    }

    /** Whether a provider is one of the team server's shared accounts: registered from there, or by its id (not one of the person's own). */
    #teamAccount(provider: string): boolean {
        return this.teamAccounts.label(provider) !== undefined || (isTeamAccount(provider) && this.accounts.get(provider) === undefined);
    }

    /** The name a subagent conversation has in its parent's subagents, if it is one. */
    #subagentName(id: ConversationId): string | undefined {
        const parent = this.parentOf(id);

        return parent === undefined ? undefined : subagentNameOf(this.#subagents.get(parent), id);
    }

    /** The account cards a session shows: its own wait's, and its subagents' (as their approvals show there). */
    limitOffersFor(root: ConversationId): LimitOffer[] {
        const offers: LimitOffer[] = [];

        for (const [id, { offer }] of this.#limitOffers) {
            if (offer !== undefined && this.rootOf(id as unknown as ConversationId) === root && this.limits.waiting(id)?.declined === false) {
                offers.push(offer);
            }
        }

        return offers;
    }

    /** The account card a waiting conversation shows now, if any. */
    limitOffer(id: number): LimitOffer | undefined {
        return this.limits.waiting(id)?.declined === false ? this.#limitOffers.get(id)?.offer : undefined;
    }

    /**
     * A run began to wait a long while for its provider's limit (10 minutes or more): the phone hears it once for the
     * wait, as an app event and a web push, unless the owner turned the notice off (Providers).
     */
    #limitNotice(conversationId: number, view: WaitView): void {
        if (!this.config.limitNotice) {
            return;
        }

        const root = this.rootOf(conversationId as unknown as ConversationId);

        if (this.#sessions[String(root)] === undefined) {
            return;
        }

        const named = this.#sessions[String(root)]?.title;
        const provider = this.models.getProvider(view.provider)?.name ?? view.provider;
        // In this server's zone (on the phone, the owner's); each browser's push says it in that browser's own (`#pushEvent`).
        const time = clockText(view.until);
        const hours = view.window === undefined ? undefined : /^(\d+)-hour$/.exec(view.window)?.[1];
        const text =
            hours !== undefined
                ? said("{provider}'s {n}-hour limit · goes on by itself at {time}", { provider, n: Number(hours), time })
                : view.window !== undefined
                ? said("{provider}'s {window} limit · goes on by itself at {time}", { provider, window: view.window, time })
                : view.scope === "account"
                  ? said("{provider}'s usage limit · goes on by itself at {time}", { provider, time })
                  : said("{provider}'s rate limit · goes on by itself at {time}", { provider, time });

        this.phoneEvents.add({
            kind: "limit",
            session: Number(root),
            title: named ?? "Session",
            text: text.text.replace(/\{(\w+)\}/g, (_, name: string) => String(text.vars?.[name] ?? "")),
            say: { text, ...(named === undefined ? { title: said("Session") } : {}) },
            clock: view.until,
        });
    }

    /**
     * The owner chooses how many hours a run waits for a provider's limit to clear, at most; 0 turns waiting off, and
     * runs that wait now go on at once. Another time cuts each wait to the new longest.
     */
    async setLimitWaitHours(user: User, hours: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof hours !== "number" || !LIMIT_WAIT_CHOICES.includes(hours)) {
            throw new HttpError(400, `limitWaitHours must be one of ${LIMIT_WAIT_CHOICES.join(", ")}`);
        }

        if (hours === this.config.limitWaitHours) {
            return;
        }

        this.config.limitWaitHours = hours;

        if (hours === 0) {
            this.limits.releaseAll();
        } else {
            this.limits.reconsider();
        }

        await this.#refreshClients();
    }

    /** The owner turns the phone notice of a long wait for a limit on or off. */
    async setLimitNotice(user: User, on: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "limitNotice is true or false");
        }

        this.config.limitNotice = on;
        await this.#refreshClients();
    }

    /** The owner turns hiding the secrets' values in output on or off, for every session without its own (PP-657). */
    async setRedactSecrets(user: User, on: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "redactSecrets is true or false");
        }

        this.config.redactSecrets = on;
        await this.#refreshClients();
    }

    /** One session's own choice of hiding the secrets' values in its output: on, off, or "inherit" (the owner's setting). */
    async setSessionRedactSecrets(id: ConversationId, user: User, on: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof on !== "boolean" && on !== "inherit") {
            throw new HttpError(400, "Hiding secrets in a session is true, false, or inherit");
        }

        await this.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(id)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            if (on === "inherit") {
                delete meta.redactSecrets;
            } else {
                meta.redactSecrets = on;
            }
        }, context);
    }

    /**
     * One of the progress board's settings on the phone (PP-283): its rows in the notification, the floating bubble,
     * hiding the bubble when nothing runs, and the floating panel's opacity (PP-286: a percent, 50 to 100 in steps of 5).
     * The phone's service reads them with the board.
     */
    async setProgressBoard(user: User, part: unknown, on: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (part === "opacity") {
            if (typeof on !== "number" || !Number.isInteger(on) || on < 50 || on > 100 || on % 5 !== 0) {
                throw new HttpError(400, "The floating panel's opacity is a percent from 50 to 100, in steps of 5.");
            }

            this.config.setProgressBoard("opacity", on);
            await this.#refreshClients();
            return;
        }

        if (part !== "notification" && part !== "bubble" && part !== "hideIdle") {
            throw new HttpError(400, "The progress board's settings are notification, bubble, hideIdle and opacity.");
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "Send on: true or false.");
        }

        this.config.setProgressBoard(part, on);
        await this.#refreshClients();
    }

    /** The owner changes what the phone's assistant sheet does (PP-146): `patch` names only the settings to change. */
    async setAssistant(user: User, patch: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        this.config.assistant = withAssistant(this.config.assistant, patch);
        await this.#refreshClients();
    }

    /**
     * The owner changes Settings › Voice (PP-185): `patch` names only the settings to change. A live or dictation model, a
     * voice or a language is checked with OpenAI first, with the owner's sign-in; what it refuses is not kept.
     */
    async setVoice(user: User, patch: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        const current = this.config.voice;
        const next = withVoice(current, patch);

        // A newly picked account that is not here (removed, or a typo) is refused whatever the engine.
        for (const [before, account] of [
            [current.codexAccount, next.codexAccount],
            [current.agyAccount, next.agyAccount],
        ] as const) {
            if (before !== account && this.models.getProvider(account) === undefined) {
                throw new HttpError(400, `There is no account ${account}: Settings › Providers lists them.`);
            }
        }

        // Google Antigravity's dictation (PP-557) listens only on its account's sign-in (`voice.agyAccount`).
        if (
            next.engine === "antigravity" &&
            (current.engine !== "antigravity" || current.agyAccount !== next.agyAccount) &&
            (this.models.getProvider(next.agyAccount) === undefined || !this.models.hasConfiguredAuth(next.agyAccount))
        ) {
            throw new HttpError(
                409,
                next.agyAccount === AGY_PROVIDER
                    ? "Dictation by Google Antigravity needs its sign-in: sign in in Settings › Providers first."
                    : `Dictation by Google Antigravity on ${next.agyAccount} needs that account's sign-in: sign in to it in Settings › Providers first.`,
            );
        }

        await this.voice.validate(current, next);
        this.config.voice = next;
        await this.#refreshClients();
    }

    /** Ask OpenAI again which voice models the owner's sign-in has (Settings › Voice's Check again). */
    async checkVoice(user: User): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        await this.voice.check();
        await this.#refreshClients();
    }

    /** Who thinks in a session's voice calls: its own mode, else Settings › Voice's. */
    voiceModeOf(id: ConversationId): VoiceMode {
        return this.sessionMeta(this.rootOf(id))?.voiceMode ?? this.config.voice.mode;
    }

    /** A session's own voice mode (work, chat, think), or "inherit" for Settings › Voice's. Whoever steers it. */
    async setSessionVoiceMode(id: ConversationId, user: User, mode: unknown): Promise<void> {
        this.requireSee(user, id);
        await this.requireDriver(id, user);

        if (mode !== "inherit" && !isVoiceMode(mode)) {
            throw new HttpError(400, "The voice mode is work, chat, think, or inherit.");
        }

        const root = this.rootOf(id);

        await this.commitAs(user, id, "drive", async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(root)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            if (mode === "inherit") {
                delete meta.voiceMode;
            } else {
                meta.voiceMode = mode;
            }
        });

        // A call going on there now follows.
        await this.voiceBridge.modeChanged(Number(root), this.voiceModeOf(root));
    }

    /**
     * Start a voice call in a session (the owner's: it runs on the owner's sign-in). What the page gets sets the call up
     * and never holds the token.
     */
    async startVoiceCall(user: User, id: ConversationId): Promise<CallStart> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Voice runs on the owner's ChatGPT sign-in: only the owner can call.");
        }

        this.requireSee(user, id);
        await this.requireDriver(id, user);
        const root = this.rootOf(id);

        return this.voice.start(user.id, Number(root), await this.voicePlan(root));
    }

    /** How a session's call runs: its mode, the voice's instructions with the session's context, and its tools. */
    async voicePlan(id: ConversationId): Promise<CallPlan> {
        const mode = this.voiceModeOf(id);
        const recent = await this.#voiceContext(id);
        const instructions = voiceInstructions(mode, this.sessionMeta(id)?.title);

        const words = this.voiceWords(id);

        return {
            mode,
            instructions: recent === "" ? instructions : `${instructions}\n\n<startup_context>\nThe session so far, newest last:\n${recent}\n</startup_context>`,
            tools: mode === "work" ? VOICE_TOOLS : [],
            ...(words === "" ? {} : { words }),
        };
    }

    /**
     * The dictation model's hint (PP-293): Settings › Voice's words to listen for, and with `wordsSessions` the names it
     * may hear: the session's title and folder, and the eight sessions used last.
     */
    voiceWords(id?: ConversationId): string {
        const settings = this.config.voice;

        if (!settings.wordsSessions) {
            return wordsHint(settings.words, []);
        }

        const meta = id === undefined ? undefined : this.sessionMeta(id);
        const recent = Object.values(this.#sessions)
            .filter((each) => each.archived !== true && each.pip === undefined && each.title !== undefined)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, 8)
            .map((each) => each.title ?? "");

        return wordsHint(settings.words, [meta?.title ?? "", meta === undefined ? "" : basename(meta.cwd), ...recent]);
    }

    /** The person a call is for. */
    #voiceUser(id: string): User {
        const user = this.config.users.find((each) => each.id === id);

        if (user === undefined) {
            throw new HttpError(404, "There is no such person.");
        }

        return user;
    }

    /**
     * A session's recent talk for a call's start: the owner's messages and Pi's text (no tools, thinking or images), the
     * newest last, about 6000 characters.
     */
    async #voiceContext(id: ConversationId): Promise<string> {
        // The active transcript: since Pi Durable 1.5, a conversation's view holds only a window of the newest entries.
        const { entries } = await (await this.conversation(id)).context(context);
        const lines: string[] = [];

        for (const entry of entries) {
            const shown = projectEntry(entry);

            if (shown?.kind === "user" && shown.text.trim() !== "") {
                lines.push(`Owner: ${shown.text.trim().slice(0, 800)}`);
            } else if (shown?.kind === "assistant") {
                const text = shown.blocks
                    .filter((block) => block.type === "text")
                    .map((block) => (block as { text: string }).text)
                    .join("\n")
                    .trim();

                if (text !== "") {
                    lines.push(`Pi: ${text.slice(0, 800)}`);
                }
            }
        }

        const kept: string[] = [];
        let size = 0;

        for (const line of lines.reverse()) {
            if (size + line.length > 6000) {
                break;
            }

            kept.unshift(line);
            size += line.length;
        }

        return kept.join("\n");
    }

    /** Follow a session for a call: its entries as tabs get them, and whether Pi works there. */
    async #watchVoice(id: ConversationId, listener: (entries: readonly ClientEntry[], busy: boolean) => void): Promise<() => void> {
        // The view's window of the newest entries, then what it adds: a call speaks only what comes after it began.
        const watch = await (await this.conversation(id)).watch(context);
        const emit = (entries: readonly EntryRecord[]) =>
            listener(
                entries.map((entry) => projectEntry(entry)).filter((entry): entry is ClientEntry => entry !== undefined),
                this.isBusy(id),
            );

        watch.start(async (call) => {
            if (call.kind === "value") {
                emit(call.value.entries);
            }
        });
        emit(watch.value.entries);

        return () => {
            void watch.stop();
        };
    }

    /** Every connected tab. */
    /** The home folder: SSH keys, Pi's folder, and a backup's other parts are under it (`backup.ts`). */
    get home(): string {
        return this.#home;
    }

    get clients(): ReadonlySet<Client> {
        return this.#clients;
    }

    /** Tell every browser to reload, after a web file changed. */
    reloadClients(file: string): void {
        for (const client of this.#clients) {
            client.send("reload", { file });
        }
    }

    /**
     * Start sending a tab its events. The tab may close during the waits here (opening a room, or the guard's status
     * right after a restart, when every browser reconnects at once): `detach` has then run, and the tab must not be added.
     */
    async attach(client: Client): Promise<void> {
        const arriving = !this.#online(client.user.id);

        this.#clients.add(client);
        const hello = await this.hello(client.user);

        if (!this.#clients.has(client)) {
            return;
        }

        client.send("hello", this.#helloFor(client, hello));

        // The feeds it follows from its first view (PP-728); older code follows the session list always, holding nothing.
        for (const ref of (client.protocol ?? 1) < FEED_PROTOCOL ? [] : (client.feedsNamed ?? [])) {
            this.references.hold(client, ref);
        }

        // Its first list whole, once: or nothing but the number, when it names the one it holds (`sl`).
        this.#sessionsTo(client, true);

        if (this.#follows(client, "running")) {
            void this.#runningBeat(client.user.id);
        }

        if (client.user.role === "owner" && this.themes.failure !== undefined) {
            client.send("notice", { level: "warning", message: this.themes.failure });
        }

        if (arriving) {
            this.#peopleChanged(client.user.id);
        }

        if (client.conversationId === undefined) {
            return;
        }

        if (!this.canSee(client.user, client.conversationId)) {
            client.send("missing", {
                conversationId: client.conversationId,
                message: "This session is not shared with you.",
            });
            // Keep the tab for app-wide events only: nothing about that conversation reaches it, and it is not "there".
            client.conversationId = undefined;

            return;
        }

        try {
            const id = client.conversationId;
            const room = await this.room(id);

            if (!this.#clients.has(client)) {
                this.releaseRoom(room);

                return;
            }

            room.keepOpen();
            room.clients.add(client);
            room.push(client, true);
            client.send("chat", { conversationId: room.id, full: true, messages: room.chat });
            client.send("notes", { conversationId: room.id, ...room.notes });

            for (const other of room.clients) {
                if (other !== client) {
                    room.push(other, false);
                }
            }

            // The tab holds the session now: its people change, and its tabs hear who is here (`presence`).
            this.references.hold(client, sessionRef(room.id));
            this.#scheduleSessions();
        } catch (error) {
            client.send("missing", {
                conversationId: client.conversationId,
                message: describe(error),
            });
        }
    }

    detach(client: Client): void {
        if (!this.#clients.delete(client)) {
            return;
        }

        // A dropped link is a departure (PP-732): from the session, the page and the board it showed, at once.
        this.references.drop(client);
        client.browserWatch?.stop();
        client.browserWatch = undefined;

        if (client.computerWatch !== undefined) {
            this.computerControl.watch(client.computerWatch, false);
            client.computerWatch = undefined;
        }

        for (const id of client.peeks ?? []) {
            this.#unpeek(client, id);
        }

        client.peeks = undefined;

        for (const id of client.talks ?? []) {
            this.#untalk(client, id);
        }

        client.talks = undefined;

        if (!this.#online(client.user.id)) {
            this.#peopleChanged(client.user.id);
            // A person's own feeds go with their last tab (PP-728): everyone's stay, for the next tab that comes.
            this.#listSnaps.delete(`user:${client.user.id}`);
            this.#boardSnaps.delete(`user:${client.user.id}`);
        }

        if (client.conversationId === undefined) {
            return;
        }

        this.#leaveRoom(client, client.conversationId);
    }

    /** Take a tab out of a conversation's room: the others see it go, and the room closes once no tab is left. */
    #leaveRoom(client: Client, id: ConversationId): void {
        void this.#rooms.get(id)?.then(
            (room) => {
                if (!room.clients.delete(client)) {
                    return;
                }

                if (!room.has(client.user.id)) {
                    room.setTyping(client.user.id, null);
                }

                this.references.release(client, sessionRef(room.id));
                room.schedule();
                this.#scheduleSessions();
                this.releaseRoom(room);
            },
            () => {},
        );
    }

    /**
     * The sessions a connection shows as peek tiles on its screen now, and the subagents its subagents bar shows. Each
     * gets short `peek` updates while it stays there; the rest stop, and their views close as they do when the last tab
     * leaves. Conversations this person may not see are left out. `connection` is the id its `hello` carried. A list
     * numbered `seq` below one already taken arrived late, and is dropped.
     */
    setPeeks(user: User, connection: string, ids: readonly ConversationId[], seq?: number): void {
        // Sessions, and the subagents of sessions: the subagents bar shows what each does now.
        const wanted = new Set(
            ids
                .filter(
                    (id) =>
                        this.#sessions[String(this.rootOf(id))] !== undefined &&
                        this.canSee(user, id),
                )
                .slice(0, MAX_PEEKS),
        );

        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (seq !== undefined) {
                if (seq <= (client.peekSeq ?? -Infinity)) {
                    continue;
                }

                client.peekSeq = seq;
            }

            const had = client.peeks ?? new Set<ConversationId>();

            client.peeks = new Set(wanted);

            for (const id of had) {
                if (!wanted.has(id)) {
                    this.#unpeek(client, id);
                }
            }

            for (const id of wanted) {
                if (!had.has(id)) {
                    void this.#peek(client, id);
                }
            }
        }
    }

    async #peek(client: Client, id: ConversationId): Promise<void> {
        let room: Room;

        try {
            room = await this.room(id);
        } catch {
            // A session that is gone has no tile to show.
            return;
        }

        // The tab left, or scrolled the tile away, while the view opened.
        if (!this.#clients.has(client) || client.peeks?.has(id) !== true) {
            this.releaseRoom(room);

            return;
        }

        // Scrolled away and back while the view opened: the first of the two calls added it already.
        if (room.peekers.has(client)) {
            return;
        }

        room.keepOpen();
        room.peekers.add(client);
        room.pushPeek(client);
    }

    #unpeek(client: Client, id: ConversationId): void {
        void this.#rooms.get(id)?.then(
            (room) => {
                if (room.peekers.delete(client)) {
                    this.releaseRoom(room);
                }
            },
            () => {},
        );
    }

    /**
     * The sessions whose conversation a connection shows in cards on its screen now (PP-712: the Grid's large cards,
     * `pocket.useTalk`). Each gets `talk` updates (its newest items, and what Pi writes now) while it stays there, at the
     * pace of peek tiles; the rest stop, and their views close as they do when the last tab leaves. As `setPeeks`, with a
     * list of its own: sessions and subagents this person may see, at most `MAX_TALKS`.
     */
    setTalks(user: User, connection: string, ids: readonly ConversationId[], seq?: number): void {
        const wanted = new Set(
            ids.filter((id) => this.#sessions[String(this.rootOf(id))] !== undefined && this.canSee(user, id)).slice(0, MAX_TALKS),
        );

        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (seq !== undefined) {
                if (seq <= (client.talkSeq ?? -Infinity)) {
                    continue;
                }

                client.talkSeq = seq;
            }

            const had = client.talks ?? new Set<ConversationId>();

            client.talks = new Set(wanted);

            for (const id of had) {
                if (!wanted.has(id)) {
                    this.#untalk(client, id);
                }
            }

            for (const id of wanted) {
                if (!had.has(id)) {
                    void this.#talk(client, id);
                }
            }
        }
    }

    async #talk(client: Client, id: ConversationId): Promise<void> {
        let room: Room;

        countWork("talk.open");

        try {
            room = await this.room(id);
        } catch {
            // A session that is gone has nothing to show.
            return;
        }

        if (!this.#clients.has(client) || client.talks?.has(id) !== true) {
            this.releaseRoom(room);

            return;
        }

        if (room.talkers.has(client)) {
            return;
        }

        room.keepOpen();
        room.talkers.add(client);
        room.pushTalk(client);
    }

    #untalk(client: Client, id: ConversationId): void {
        void this.#rooms.get(id)?.then(
            (room) => {
                if (room.talkers.delete(client)) {
                    this.releaseRoom(room);
                }
            },
            () => {},
        );
    }

    /**
     * A tab was hidden or shown: hidden tabs show their person as away, and let push notifications through. `pushId`: the
     * push subscription of the tab's browser (PP-127), which gets no push while one of its tabs is visible.
     */
    setVisible(user: User, tab: string, visible: boolean, pushId?: string): void {
        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.id !== tab) {
                continue;
            }

            if (pushId !== undefined) {
                client.pushId = pushId;
            }

            if (client.visible === visible) {
                continue;
            }

            client.visible = visible;
            const id = client.conversationId;

            if (id !== undefined) {
                void this.#rooms.get(id)?.then(
                    (room) => room.pushPresence(),
                    () => {},
                );
            }
        }
    }

    /**
     * What the phone is told (`phone-events.ts`), as a push to each browser that turned notifications on (PP-127): in the
     * owner's language, or the browser's with Auto; not to a browser with a pi-phone tab visible now, which shows it.
     */
    async #pushEvent(event: PhoneEvent): Promise<void> {
        const owner = this.config.users.find((user) => user.role === "owner");

        for (const record of this.webPush.list()) {
            if ([...this.#clients].some((client) => client.pushId === record.id && client.visible !== false)) {
                continue;
            }

            // A moment in the text in the browser's own time zone, when it told it (the limit notice's "at HH:MM").
            const shown = inLanguage(inZone(event, record.zone), translator(resolveLanguage(owner?.language, record.language)));
            const security = event.kind === "security";

            await this.webPush.send(record, {
                title: shown.heading,
                body: shown.text,
                url: security ? "/" : `/s/${event.session}`,
                // One per session: its newest says where it is. Security notices each their own.
                tag: security ? `pi-phone-security-${event.seq}` : `pi-phone-s${event.session}`,
                urgency: event.kind === "approval" || security ? "high" : "normal",
            });
        }
    }

    #online(userId: string): boolean {
        for (const client of this.#clients) {
            if (client.user.id === userId) {
                return true;
            }
        }

        return false;
    }

    /** Is this person looking at this conversation right now, in a visible tab? */
    watching(userId: string, id: ConversationId): boolean {
        for (const client of this.#clients) {
            if (
                client.user.id === userId &&
                (client.conversationId === id || client.pip?.conversationId === id) &&
                client.visible !== false
            ) {
                return true;
            }
        }

        return false;
    }

    /** Change someone's name: shown at once on their messages, in the people lists, and on their avatar. */
    /** The languages the app speaks (`web/i18n.js`); "auto" follows the person's browser. */
    static readonly LANGUAGES = ["auto", "en", "zh-CN", "vi"] as const;

    /** The app's language for `user` (PP-81), on every device of theirs: their tabs load again in it. */
    async setLanguage(user: User, language: unknown): Promise<void> {
        if (typeof language !== "string" || !(PocketApp.LANGUAGES as readonly string[]).includes(language)) {
            throw new HttpError(400, `The language is one of ${PocketApp.LANGUAGES.join(", ")}.`);
        }

        this.config.updateUser(user.id, { language: language === "auto" ? undefined : language });

        for (const client of this.#clients) {
            if (client.user.id === user.id) {
                client.send("language", { language });
            }
        }
    }

    /** `user`'s appearance options that follow them on every device: theirs over the defaults. */
    appearanceOf(user: User): AppearanceOptions {
        return { ...APPEARANCE_DEFAULTS, ...user.appearance };
    }

    /** Turn one of `user`'s appearance options on or off (Appearance, or Pi's `appearance.*` settings); their tabs follow. */
    setAppearance(user: User, option: unknown, on: unknown): void {
        if (typeof option !== "string" || !Object.hasOwn(APPEARANCE_DEFAULTS, option)) {
            throw new HttpError(400, `The appearance option is one of ${Object.keys(APPEARANCE_DEFAULTS).join(", ")}.`);
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "An appearance option is on or off.");
        }

        const stored = this.config.userById(user.id);

        if (stored === undefined) {
            throw new HttpError(404, "No such person.");
        }

        this.config.updateUser(stored.id, { appearance: { ...stored.appearance, [option]: on } });

        for (const client of this.#clients) {
            if (client.user.id === stored.id) {
                client.send("appearance", { appearance: this.appearanceOf(stored) });
            }
        }
    }

    /**
     * The language dictation listens for on every device of `user` (a BCP 47 tag such as "vi-VN"), or "auto" for each
     * device's own. Their tabs hear it (`dictation`).
     */
    setDictationLanguage(user: User, language: unknown): void {
        if (typeof language !== "string" || !(language === "auto" || /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(language))) {
            throw new HttpError(400, "The dictation language is a language tag such as vi-VN or en-US, or auto.");
        }

        this.config.updateUser(user.id, { dictation: language === "auto" ? undefined : language });

        for (const client of this.#clients) {
            if (client.user.id === user.id) {
                client.send("dictation", { dictation: language });
            }
        }
    }

    /**
     * Skills & commands kept as a button on the owner's rail (PP-467, `library.onRail`), or not. Their tabs hear it
     * (`library-rail`). The library is the owner's, and so is its button.
     */
    setLibraryOnRail(user: User, on: unknown): void {
        this.#requireLibrary(user);

        if (typeof on !== "boolean") {
            throw new HttpError(400, "On the rail is true or false.");
        }

        this.config.updateUser(user.id, { libraryOnRail: on ? true : undefined });

        for (const client of this.#clients) {
            if (client.user.id === user.id) {
                client.send("library-rail", { libraryOnRail: on });
            }
        }
    }

    /**
     * What the session list of `user` shows when the app opens (`sessions.listOpens`, Appearance, PP-346): "last" (the
     * view each device last used), "all", "priority", or "recent" (PP-613). Their tabs hear it (`list-opens`).
     */
    setListOpens(user: User, opens: unknown): void {
        if (opens !== "last" && opens !== "all" && opens !== "priority" && opens !== "recent") {
            throw new HttpError(400, "The session list opens on last, all, priority, or recent.");
        }

        this.config.updateUser(user.id, { listOpens: opens === "last" ? undefined : opens });

        for (const client of this.#clients) {
            if (client.user.id === user.id) {
                client.send("list-opens", { listOpens: opens });
            }
        }
    }

    /**
     * Star a model for `user`, or take its star away (Providers, the model picker's Favorites, PP-350): `provider/modelId`.
     * A star allows nothing; it puts the model first in their picker. Their tabs hear it (`model-favorites`).
     */
    setModelFavorite(user: User, model: unknown, favorite: unknown): string[] {
        if (typeof favorite !== "boolean") {
            throw new HttpError(400, "Say whether the model is a favorite: favorite is true or false.");
        }

        const spec = modelSpec(model);
        const now = (this.config.userById(user.id)?.favoriteModels ?? []).filter((each) => each !== spec);

        return this.setModelFavorites(user, favorite ? [...now, spec] : now);
    }

    /** The models `user` starred, all at once (`models.favorites`): `provider/modelId` each, in order; none clears them. */
    setModelFavorites(user: User, models: readonly unknown[]): string[] {
        const specs = [...new Set(models.map(modelSpec))];

        if (specs.length > MAX_FAVORITE_MODELS) {
            throw new HttpError(400, `At most ${MAX_FAVORITE_MODELS} favorite models.`);
        }

        this.config.updateUser(user.id, { favoriteModels: specs });

        for (const client of this.#clients) {
            if (client.user.id === user.id) {
                client.send("model-favorites", { favoriteModels: specs });
            }
        }

        return specs;
    }

    /**
     * The newest release marked big whose What's new card `user` has not seen (PP-235): for the owner, once past the
     * welcome (a new person starts with the welcome, not with what changed).
     */
    whatsNewFor(user: User): WhatsNew | undefined {
        if (user.role !== "owner" || this.welcomeOf(user) === "show") {
            return undefined;
        }

        const newest = newestBig(this.#whatsNewDir);

        return newest === undefined || user.whatsNewSeen === newest.version ? undefined : newest;
    }

    /**
     * The What's new card dismissed (`seen`: the newest big release as seen) or to show again (`show`). Their tabs hear
     * the card as it is now (`whats-new`).
     */
    setWhatsNew(user: User, state: unknown): void {
        if (state !== "show" && state !== "seen") {
            throw new HttpError(400, "What's new is show or seen.");
        }

        this.config.updateUser(user.id, { whatsNewSeen: state === "show" ? undefined : newestBig(this.#whatsNewDir)?.version });

        for (const client of this.#clients) {
            if (client.user.id === user.id) {
                client.send("whats-new", { whatsNew: this.whatsNewFor(user) ?? null });
            }
        }
    }

    /** Where `user` is with the first-run welcome: "show", "done" or "skipped" (PP-234). Guests are never welcomed. */
    welcomeOf(user: User): "show" | WelcomeState {
        return user.role !== "owner" ? "done" : (user.welcome ?? "show");
    }

    /**
     * The welcome finished ("done"), left ("skipped"), or to show again ("show": the next time the app opens, and now in
     * their open tabs). Their tabs hear it (`welcome`).
     */
    setWelcome(user: User, state: unknown): void {
        if (state !== "show" && state !== "done" && state !== "skipped") {
            throw new HttpError(400, "The welcome is show, done, or skipped.");
        }

        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner has the welcome.");
        }

        // Past the welcome, a new person has nothing new to see yet: the newest release counts as seen.
        this.config.updateUser(user.id, {
            welcome: state === "show" ? undefined : state,
            ...(state === "show" || user.whatsNewSeen !== undefined ? {} : { whatsNewSeen: newestBig(this.#whatsNewDir)?.version }),
        });

        for (const client of this.#clients) {
            if (client.user.id === user.id) {
                client.send("welcome", { welcome: state });
            }
        }
    }

    /**
     * The owner's Getting started session (PP-235; Menu › Getting started, the welcome's last step): opened again, back in
     * the active list, when there is one; else made, titled and started in their language (`language`: the page's, for
     * "auto"), on a model there is. `whatsNew`: a version whose notes Pi then walks through (the What's new card).
     */
    async gettingStarted(user: User, { language, whatsNew }: { language?: string; whatsNew?: string } = {}): Promise<ConversationId> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner has Getting started.");
        }

        const t = translator(resolveLanguage(user.language, language));
        const ask = whatsNew === undefined ? t("Show me around.") : t("Show me what's new in {version}.", { version: whatsNew });
        const known = user.guide === undefined ? undefined : (Number(user.guide) as unknown as ConversationId);

        if (known !== undefined && this.sessionMeta(known) !== undefined) {
            await this.commands.updateSession(known, user, { settled: false, archived: false });

            if (whatsNew !== undefined) {
                await this.commands.submit(known, user, { text: ask, requestId: randomUUID() });
            }

            return known;
        }

        const available = this.models.getAvailableSnapshot();

        if (available.length === 0) {
            throw new HttpError(409, "Sign in to a model first: Pi needs one to show you around.");
        }

        const { id } = await this.commands.createSession(user, { title: t("Getting started") });

        // A new pi-phone has no model picked yet: the first there is.
        if ((await this.agentState(id))?.model === undefined) {
            await this.commands.configure(id, user, { model: { provider: available[0]!.provider, modelId: available[0]!.id } });
        }

        this.config.updateUser(user.id, { guide: String(id) });
        await this.commands.submit(id, user, { text: ask, requestId: randomUUID() });

        return id;
    }

    /** Set (bytes) or clear (undefined) someone's picture (PP-353); everyone's lists show it at once. */
    setAvatar(user: User, bytes: Buffer | undefined): void {
        if (bytes === undefined) {
            removeAvatar(this.dataDir, user.id);
            this.config.updateUser(user.id, { avatar: undefined });
        } else {
            saveAvatar(this.dataDir, user.id, bytes);
            this.config.updateUser(user.id, { avatar: Date.now() });
        }

        this.#peopleChanged();

        for (const pending of this.#rooms.values()) {
            void pending.then(
                (room) => room.has(user.id) && room.pushPresence(),
                () => {},
            );
        }
    }

    /** A picture of someone `viewer` may see in the people list (PP-353), or undefined. */
    avatarFor(viewer: User, userId: string): { bytes: Buffer; type: string } | undefined {
        return this.people(viewer).some((each) => each.id === userId) ? readAvatar(this.dataDir, userId) : undefined;
    }

    rename(user: User, name: string): void {
        this.config.updateUser(user.id, { name });
        this.#peopleChanged();

        for (const pending of this.#rooms.values()) {
            void pending.then(
                (room) => room.has(user.id) && room.pushPresence(),
                () => {},
            );
        }
    }

    /** Someone came, went, or changed: remember when they were last here and tell everyone. */
    #peopleChanged(userId?: string): void {
        if (userId !== undefined && this.config.userById(userId) !== undefined) {
            this.config.updateUser(userId, { lastSeen: Date.now() });
        }

        for (const client of this.#clients) {
            client.send("users", this.people(client.user));
        }
    }

    /**
     * The people with access to this server as `viewer` may see them: who is online now, and when the others were last
     * here. People invited to one session see only those who share it, and not which sessions others are limited to.
     */
    people(viewer: User) {
        const scope = viewer.sessions;

        return this.config.users
            .filter(
                (each) =>
                    scope === undefined ||
                    each.sessions === undefined ||
                    each.sessions.some((id) => scope.includes(id)),
            )
            .map((each) => ({
                id: each.id,
                name: each.name,
                role: each.role,
                ...(each.avatar === undefined ? {} : { avatar: each.avatar }),
                online: this.#online(each.id),
                ...(each.lastSeen === undefined ? {} : { lastSeen: each.lastSeen }),
                ...(each.sessions === undefined || scope !== undefined
                    ? {}
                    : { sessions: each.sessions.map(Number) }),
            }));
    }

    // ─── Access ─────────────────────────────────────────────────────────────

    /** A session's conversations: itself and the subagents under it that are known here. */
    conversationsOf(root: ConversationId): ConversationId[] {
        return [
            ...new Set([
                root,
                ...[...this.#agents.keys()].filter((id) => this.rootOf(id) === root),
            ]),
        ];
    }

    /**
     * A conversation's name on the progress board (PP-283): a session's title, a subagent's "session · name"; undefined
     * for a conversation that is neither (the wiki's capture, and the like).
     */
    #progressTitle(id: ConversationId): string | undefined {
        const meta = this.sessionMeta(id);

        if (meta !== undefined) {
            return meta.title ?? "New session";
        }

        const parent = this.parentOf(id);

        if (parent === undefined) {
            return undefined;
        }

        const name = subagentNameOf(this.#subagents.get(parent), id) ?? "subagent";
        const root = this.sessionMeta(this.rootOf(id));

        return `${root?.title ?? "New session"} · ${name}`;
    }

    /** The conversation that spawned a subagent's; undefined for any other conversation. */
    parentOf(id: ConversationId): ConversationId | undefined {
        return this.#parents.get(id);
    }

    /** The session a conversation belongs to: itself, or the session its subagent chain started from. */
    rootOf(id: ConversationId): ConversationId {
        let current = id;

        for (let depth = 0; depth < 32; depth++) {
            const parent = this.#parents.get(current);

            if (parent === undefined) {
                return current;
            }

            current = parent;
        }

        return current;
    }

    /**
     * People invited to one session see only that session and its subagents. A PiP is its own person's alone: its tools
     * act as them, so anyone else who could write to it would act as them too.
     */
    canSee(user: User, id: ConversationId): boolean {
        const root = this.rootOf(id);
        const pip = this.#sessions[String(root)]?.pip;

        if (pip !== undefined && pip !== user.id) {
            return false;
        }

        return user.sessions === undefined || user.sessions.includes(String(root));
    }

    /**
     * Whether someone may still steer Pi in a session: known here, not a viewer, and seeing it (pi-pocket 3c74dadb's
     * `steeringUser`, by Tanner Middleton). Work done for someone who no longer may is stopped (`#cancelRevoked`).
     */
    canSteer(personId: string | undefined, id: ConversationId): boolean {
        const person = personId === undefined ? undefined : this.config.userById(personId);

        return person !== undefined && person.role !== "viewer" && this.canSee(person, id);
    }

    requireSee(user: User, id: ConversationId): void {
        if (!this.canSee(user, id)) {
            throw new HttpError(404, "This session is not shared with you.");
        }
    }

    /**
     * What a teammate in a shared session never does here (PP-57): write or undo files, switch branches, run shell
     * commands. They read the files and changes, and ask the owner for the rest.
     */
    refuseTeammate(user: User, what: string): void {
        if (user.team === true) {
            throw new HttpError(403, `In a shared session you can't ${what}: that is the owner's. Ask them, or ask Pi.`);
        }
    }

    /** Viewers read, chat, and react; they never make Pi do anything. */
    requireSteer(user: User): void {
        if (user.role === "viewer") {
            throw new HttpError(
                403,
                "You can view this session but not steer Pi. Ask the owner for steering rights.",
            );
        }
    }

    /**
     * While take turns is on, only the driver sends to Pi or changes its settings. With the person and their access as
     * they are once the session's turns are read (PP-730): called right before a write outside the store, it is that
     * write's step check.
     */
    async requireDriver(id: ConversationId, user: User): Promise<void> {
        this.requireSteer(user);
        const turns = await this.harness.snapshot(TurnsDoc, this.rootOf(id), context);

        this.rightNow(user, id, "drive", turns ?? { on: false, asks: [] });
    }

    /** The wheel: while take turns is on, only its driver may. */
    #requireWheel(turns: Turns, user: User): void {
        if (!turns.on || turns.driver === user.id) {
            return;
        }

        const driver = turns.driver === undefined ? undefined : this.config.userById(turns.driver);

        throw new HttpError(
            409,
            driver === undefined
                ? "Take turns is on: take the wheel first."
                : `${driver.name} is driving. Ask to drive first.`,
        );
    }

    /**
     * Step check (PP-730, after Chord's design §6 "Step checks"): a right and the write it permits are one decision. A
     * route checks first (`requireSee`, `requireSteer`, `requireDriver`) to answer at once; the commit that writes checks
     * again, last, after its own reads, with the person as they are now. Access taken away in between (a guest's
     * session, steering, the wheel, starting sessions) refuses the write as the first check would have, and nothing of
     * the commit is written. An access change that comes after it finds the write done (`#cancelRevoked`).
     */
    async stepCheck(tx: Tx, user: User, id: ConversationId | undefined, right: Right): Promise<void> {
        const turns = right === "drive" ? ((await tx.doc(TurnsDoc, this.rootOf(this.#rightOf(id, right)))) as Turns) : undefined;

        this.rightNow(user, id, right, turns);
    }

    /**
     * The step check of a tool's write (PP-730): the person the run works for may still steer there, last in the write's
     * commit, and a stopped call writes nothing (PP-649, `stopped`). A run nobody asked for (a schedule's own) has no person
     * to check.
     */
    runCheck(id: ConversationId, call: { readonly abortSignal?: AbortSignal | undefined }): StepCheck {
        return async () => {
            stopped(call);
            const by = this.attribution.requesterOf(id);

            if (by !== undefined && !this.canSteer(by, id)) {
                throw new HttpError(403, `${this.config.userById(by)?.name ?? "The person Pi works for"} can no longer steer here: nothing was changed.`);
            }
        };
    }

    /** `stepCheck` as a commit's check, for a writer that takes one (`Schedules.add`, `Goals.set`, …). */
    checkFor(user: User, id: ConversationId | undefined, right: Right): StepCheck {
        return (tx) => this.stepCheck(tx, user, id, right);
    }

    /** A commit whose writes need `right`: `change`, then its step check, in the one commit. */
    commitAs<T>(user: User, id: ConversationId | undefined, right: Right, change: (tx: Tx) => T | Promise<T>): Promise<T> {
        return this.harness.commit(async (tx) => {
            const result = await change(tx);

            await this.stepCheck(tx, user, id, right);

            return result;
        }, context);
    }

    /** `Conversation.configure` of `target` (by default the session checked) with the step check, in one commit. */
    configureAs(user: User, id: ConversationId, right: Right, change: AgentChange, target: ConversationId = id): Promise<void> {
        return this.commitAs(user, id, right, (tx) => configure(tx, target, change));
    }

    /** `Conversation.submit` with the step check: the admission and the check in one commit. Its submission. */
    async submitAs(user: User, id: ConversationId, right: Right, draft: SubmissionDraft): Promise<Submission> {
        const conversation = await this.conversation(id);
        const admitted = await this.commitAs(user, id, right, (tx) => conversation.admit(tx, draft));
        const submission = await this.harness.submission(admitted, context);

        if (submission === undefined) {
            throw new Error(`Submission ${String(admitted)} of ${String(id)} is not there after its commit`);
        }

        return submission;
    }

    /**
     * `Conversation.reset` with the step check: Pi Durable's write of a `pi.reset` entry that starts a new context, with
     * the handoff as its user message, admitted in the commit that checks.
     */
    async resetAs(user: User, id: ConversationId, right: Right, handoff: string | undefined): Promise<void> {
        const model = handoff === undefined ? {} : { model: [{ role: "user" as const, content: handoff, timestamp: this.now() }] };

        await this.submitAs(user, id, right, { type: "write", entry: { kind: ResetEntry.kind, head: "self", ...model } });
    }

    /**
     * The step check of a write outside the store (a file, a process, an answer to a card, what the app keeps in
     * memory): called right before it, with nothing awaited between. `turns`, for `drive`: the session's, as just read.
     */
    rightNow(user: User, id: ConversationId | undefined, right: Right, turns?: Turns): void {
        const now = this.config.userById(user.id);

        if (now === undefined) {
            throw new HttpError(403, "You are no longer a member here.");
        }

        if (id !== undefined) {
            this.requireSee(now, id);
        }

        if (right === "see") {
            this.#rightOf(id, right);

            return;
        }

        this.requireSteer(now);

        if (right === "start" && now.sessions !== undefined) {
            throw new HttpError(403, "You were invited to one session and cannot start new ones.");
        }

        if (right === "drive") {
            this.#rightOf(id, right);

            if (turns === undefined) {
                throw new Error("A drive check needs the session's take turns");
            }

            this.#requireWheel(turns, now);
        }
    }

    /** The session a right of one session is checked in: `see` and `drive` name it. */
    #rightOf(id: ConversationId | undefined, right: Right): ConversationId {
        if (id === undefined) {
            throw new Error(`A ${right} check names its session`);
        }

        return id;
    }

    #noteChat(id: ConversationId, messages: readonly ChatMessage[] | undefined): boolean {
        const last = messages?.findLast((message) => message.kind !== "event");
        const key = String(id);
        const before = this.#lastChat.get(key);

        if (last === undefined) {
            return this.#lastChat.delete(key);
        }

        if (before?.at === last.at && before.userId === last.userId) {
            return false;
        }

        this.#lastChat.set(key, { at: last.at, userId: last.userId });

        return true;
    }

    /** A `/better` helper is its session's, as a subagent is: its spend, secrets and who it works for (PP-506). */
    #noteHelper(id: ConversationId, doc: { parent?: number; at?: number } | null | undefined): void {
        if (doc?.parent !== undefined) {
            this.#parents.set(id, doc.parent as ConversationId);
            this.better.noteHelper(id, doc);

            // A fork's agent is copied, which commits no change of it: its folder (a machine's, say) is read here.
            if (!this.#agents.has(id)) {
                void this.harness.snapshot(AgentDoc, id, context).then(
                    (agent) => agent !== undefined && !this.#agents.has(id) && this.#agents.set(id, agent as AgentState),
                    (error: unknown) => this.log(`/better helper ${String(id)}: ${describe(error)}`),
                );
            }
        }
    }

    #noteSubagents(id: ConversationId, doc: SubagentsValue | null | undefined): void {
        const agents = doc?.agents ?? {};
        // Retired ones stay this session's (PP-515): their conversations open, and count in its Spend.
        const retired = doc?.retired ?? [];

        for (const record of [...Object.values(agents), ...retired]) {
            this.#parents.set(record.conversationId, id);
        }

        if (Object.keys(agents).length === 0 && retired.length === 0) {
            this.#subagents.delete(id);
        } else {
            this.#subagents.set(id, { agents: { ...agents }, reporting: reportingOf(doc), retired: [...retired] });
        }
    }

    /** Every subagent conversation (retired ones and `/better` helpers too): a session's, for the session search (PP-588). */
    childConversations(): ConversationId[] {
        return [...this.#parents.keys()];
    }

    /** A conversation's subagents, each with its record, or how it was retired (PP-515): for the session search's facts (PP-588). */
    subagentsOf(parent: ConversationId): { name: string; conversationId: ConversationId; record?: SubagentRecord; retired?: RetiredSubagent }[] {
        const known = this.#subagents.get(parent);

        return [
            ...Object.entries(known?.agents ?? {}).map(([name, record]) => ({ name, conversationId: record.conversationId, record })),
            ...(known?.retired ?? []).map((retired) => ({ name: retired.name, conversationId: retired.conversationId, retired })),
        ];
    }

    /** A session's retired subagents (PP-515), newest first: the subagents bar's Retired list. */
    retiredSubagents(user: User, id: ConversationId): RetiredSubagent[] {
        this.requireSee(user, id);

        return [...(this.#subagents.get(id)?.retired ?? [])].reverse();
    }

    /**
     * Retire a session's idle subagents now (PP-515: the subagents bar's "Retire idle subagents", the app action
     * `subagents.retire`), however long they were idle: their conversations are kept. Those retired.
     */
    async retireSubagents(user: User, id: ConversationId): Promise<RetiredSubagent[]> {
        this.requireSee(user, id);
        this.requireSteer(user);

        return this.subagentRetire.retire(id, 0, this.checkFor(user, id, "steer"));
    }

    /** The owner chooses how many days a subagent stays idle before it is retired (PP-515); 0: never. */
    async setSubagentRetireDays(user: User, days: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof days !== "number" || !(RETIRE_DAYS as readonly number[]).includes(days)) {
            throw new HttpError(400, `subagentRetireDays must be one of ${RETIRE_DAYS.join(", ")} (0: never).`);
        }

        if (days === this.config.subagentRetireDays) {
            return;
        }

        this.config.subagentRetireDays = days;
        await this.#refreshClients();
    }

    /**
     * The owner sets one of the stall watch's times (PP-583): `notice`, the minutes with no progress before a subagent's
     * parent hears it is stuck; `stop`, before its stuck call is stopped. 0: never. The watch reads them at each look.
     */
    async setSubagentStall(user: User, part: unknown, minutes: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (part !== "notice" && part !== "stop") {
            throw new HttpError(400, "subagentStall.part must be notice or stop");
        }

        const choices = stallChoices(part as StallPart);

        if (typeof minutes !== "number" || !choices.includes(minutes)) {
            throw new HttpError(400, `subagentStall.minutes must be one of ${choices.join(", ")} (0: never).`);
        }

        if (minutes === this.config.subagentStall[part as StallPart]) {
            return;
        }

        this.config.setSubagentStall(part as StallPart, minutes);
        await this.#refreshClients();
    }

    /**
     * Every subagent, by the session it works in (its parent's, or the session its parent's chain started from), as the
     * subagents board shows it: the subagents bar's view, with the session and the call it waits on, if any.
     */
    #subagentsBySession(): Map<string, SubagentEntry[]> {
        const asks = new Map<ConversationId, ApprovalRequest>();

        for (const approval of this.approvals.all()) {
            if (!asks.has(approval.conversationId)) {
                asks.set(approval.conversationId, approval);
            }
        }

        const sessions = new Map<string, SubagentEntry[]>();
        const limited = new Map(this.limits.waits().map((wait) => [wait.conversationId, wait.view.until]));

        for (const [parent, { agents, reporting }] of this.#subagents) {
            const session = String(this.rootOf(parent));

            if (this.#sessions[session] === undefined) {
                continue;
            }

            const list = sessions.get(session) ?? [];

            for (const [name, record] of Object.entries(agents)) {
                const ask = asks.get(record.conversationId);

                list.push({
                    id: Number(session),
                    ...subagentView(
                        name,
                        record,
                        this.#busy.has(record.conversationId),
                        reporting.has(name),
                        limited.get(Number(record.conversationId)),
                        this.subagentModel(record.conversationId),
                    ),
                    ...(ask === undefined
                        ? {}
                        : {
                              waiting: true,
                              approval: { tool: ask.tool, subject: ask.subject.slice(0, 200) },
                          }),
                });
            }

            sessions.set(session, list);
        }

        return sessions;
    }

    /**
     * The newest activity of each session's subagents at work (PP-753), by session: when it was last asked, answered, said
     * a step, or made progress (the stall watch's `stall.since`, kept each minute while it works). All from the records the
     * app holds: no read. The list shows a session whose subagents work by that, not by its own old update.
     */
    #subagentActivity(): Map<string, number> {
        const newest = new Map<string, number>();

        for (const [parent, { agents }] of this.#subagents) {
            const session = String(this.rootOf(parent));

            for (const record of Object.values(agents)) {
                if (!this.#busy.has(record.conversationId)) {
                    continue;
                }

                const at = Math.max(record.askedAt ?? 0, record.answeredAt ?? 0, record.step?.at ?? 0, record.stall?.since ?? 0);

                if (at > (newest.get(session) ?? 0)) {
                    newest.set(session, at);
                }
            }
        }

        return newest;
    }

    /**
     * Every subagent in the sessions this person can see, for the subagents board, but a session's oldest finished ones
     * past `BOARD_FINISHED`. Archived sessions are left out, unless one of their subagents works or waits there.
     */
    subagents(user?: User): SubagentEntry[] {
        const all: SubagentEntry[] = [];

        for (const [id, list] of this.#subagentsBySession()) {
            if (user?.sessions !== undefined && !user.sessions.includes(id)) {
                continue;
            }

            if (this.#sessions[id]?.archived === true && !list.some((entry) => entry.busy)) {
                continue;
            }

            all.push(...forBoard(list));
        }

        return all;
    }

    /**
     * A tab opened or closed the subagents board: while open, it gets every subagent with each session list. A request
     * numbered `seq` below one already taken arrived late, and is dropped.
     */
    setBoard(user: User, connection: string, on: boolean, seq?: number): void {
        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (seq !== undefined) {
                if (seq <= (client.boardSeq ?? -Infinity)) {
                    continue;
                }

                client.boardSeq = seq;
            }

            client.board = on;
            client.boardSent = undefined;
            // A board that opens has nothing of it yet: its first is the whole.
            forgetFeed(client, "subagents");

            if (on) {
                this.references.hold(client, BOARD_REF);
            } else {
                this.references.release(client, BOARD_REF);
            }

            if (on) {
                this.#sendBoard([client], this.subagents(client.user));
            }
        }
    }

    /**
     * The pages a connection shows now (PP-732): `page:<module>:<id>` references, the whole list each time (none: no
     * page). It holds them until it says another list or its link drops; the modules that follow them (`web.follow`)
     * run their work for the person meanwhile. A list numbered `seq` below one already taken arrived late, and is dropped.
     */
    setReferences(user: User, connection: string, refs: readonly string[], seq?: number, feeds?: readonly string[]): void {
        if (refs.length > MAX_TAB_REFERENCES) {
            throw new HttpError(400, `A tab shows ${MAX_TAB_REFERENCES} pages at most.`);
        }

        for (const ref of refs) {
            if (!REFERENCE.test(ref) || !(ref.startsWith(PAGE_PREFIX) || ref.startsWith(SHEET_PREFIX))) {
                throw new HttpError(400, `Not a page reference: ${JSON.stringify(ref).slice(0, 80)} (page:<module>:<id> or sheet:<module>:<id>).`);
            }
        }

        for (const name of feeds ?? []) {
            if (!isFeed(name)) {
                throw new HttpError(400, `Not a feed: ${JSON.stringify(name).slice(0, 40)} (sessions or running).`);
            }
        }

        // The step check (PP-730), with nothing awaited before the references are held: the person as they are now may
        // still open each module's page (its browser part's access), as the body came in after the route's check.
        const now = this.config.userById(user.id);

        if (now === undefined) {
            throw new HttpError(403, "You are no longer a member here.");
        }

        for (const ref of refs) {
            const access = this.webs.pageAccess(ref.slice(PAGE_PREFIX.length).split(":")[0]!);

            if (access !== undefined && !mayUse(now, access)) {
                throw new HttpError(403, `You can no longer open ${ref}.`);
            }
        }

        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (seq !== undefined) {
                if (seq <= (client.referencesSeq ?? -Infinity)) {
                    continue;
                }

                client.referencesSeq = seq;
            }

            this.references.replace(client, PAGE_PREFIX, refs.filter((ref) => ref.startsWith(PAGE_PREFIX)));
            // The module sheets it shows (PP-728): what `web.send(…, { shown: true })` goes to, besides its pages.
            this.references.replace(client, SHEET_PREFIX, refs.filter((ref) => ref.startsWith(SHEET_PREFIX)));

            if (feeds !== undefined) {
                this.#followFeeds(client, feeds as readonly FeedName[]);
            }
        }
    }

    /**
     * What feeds a tab follows now (PP-728), as it says with what it shows: one it starts following gets what changed
     * since what it has (the session list it kept while hidden) or the whole; one it stops, nothing more.
     */
    #followFeeds(client: Client, feeds: readonly FeedName[]): void {
        const had = new Set(this.references.holds(client).filter((ref) => ref.startsWith(FEED_PREFIX)));

        this.references.replace(client, FEED_PREFIX, feeds.map((name) => feedRef(name)));

        if (!had.has(feedRef("sessions")) && this.#follows(client, "sessions")) {
            this.#scheduleSessions();
        }

        if (had.has(feedRef("running")) && !this.#follows(client, "running")) {
            // Its sheet closed, and with it what it showed: the next time it opens, the whole again.
            forgetFeed(client, "running");
        } else if (!had.has(feedRef("running")) && this.#follows(client, "running")) {
            void this.#runningBeat(client.user.id);
        }
    }

    /**
     * A tab opened or closed the Browser panel of one session's browser at a place (`phone` or `machine:<id>`): while
     * open, it hears of that browser's frames (`browser-frame`: the newest's number and size; the picture itself it
     * fetches, `browserFrame`). `size`: how big it draws them, in device pixels (the frames are made no bigger, PP-200);
     * a tab already watching that says a new size keeps watching at it. The owner's.
     */
    setBrowserWatch(user: User, connection: string, place: string, session: number, on: boolean, size?: FrameSize): void {
        const browser = on ? this.browserAt(place, session) : undefined;

        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (client.browserWatch !== undefined && (!on || client.browserWatch.place !== place || client.browserWatch.session !== session)) {
                client.browserWatch.stop();
                client.browserWatch = undefined;
            }

            if (browser !== undefined && client.browserWatch !== undefined) {
                client.browserWatch.resize(size);

                continue;
            }

            if (browser !== undefined && client.browserWatch === undefined) {
                const watching = browser.watch(size);

                client.browserWatch = { place, session, stop: watching.stop, resize: watching.resize };
                client.send("browser", browser.state());

                // The page's last picture at once: a still page sends no frames, and the cast may already run for another
                // tab (PP-199: a panel opened after Pi stopped browsing stayed on "Waiting for the page…").
                const last = browser.lastFrame();

                if (last !== undefined) {
                    client.send("browser-frame", { seq: last.seq, width: last.width, height: last.height, place, session });
                }
            }
        }
    }

    /**
     * A tab opened or closed the Computer panel of a session (PP-178): while open, it gets that session's pictures
     * (`computer-frame`), read again every few seconds. The owner's.
     */
    setComputerWatch(user: User, connection: string, session: number, on: boolean): void {
        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (client.computerWatch !== undefined && (!on || client.computerWatch !== session)) {
                this.computerControl.watch(client.computerWatch, false);
                client.computerWatch = undefined;
            }

            if (on && client.computerWatch === undefined) {
                client.computerWatch = session;
                this.computerControl.watch(session, true);
                const shown = this.computerControl.panelOfSession(session);

                if (shown !== undefined) {
                    client.send("computer", shown.panel);

                    if (shown.frame !== undefined) {
                        client.send("computer-frame", shown.frame);
                    }
                }
            }
        }
    }

    /** A browser of Pi's, whose state and frames go to the owner's tabs (frames only to tabs that watch it). */
    #makeBrowser(engine: BrowserEngine, place: string, where: string, session: number, attached?: string, direct = false): PiBrowser {
        return new PiBrowser({
            // A browser Pi attached to is one session's alone (PP-274): every tab in it is that session's. A web account's
            // sign-in (`direct`, PP-632) has its own view of its tabs, never in `TabOwners`.
            engine: attached === undefined && !direct ? new SessionEngine(engine, place, session, this.#tabOwners) : engine,
            place,
            where,
            session,
            ...(attached === undefined ? {} : { attached }),
            size: this.#browserSizes.of(`${place}#${session}`),
            sized: (size) => this.#browserSizes.set(`${place}#${session}`, size),
            saw: (url) => this.#browserSites.saw(`${place}#${session}`, url),
            popups: () => this.config.browserPopups,
            permissions: () => this.config.browserPermissions,
            // The session's stealth (PP-665): its own, else the setting for all; a subagent follows its session. Not a web
            // account's sign-in (`direct`), whose browser keeps its own.
            ...(direct ? {} : { stealth: () => this.browserStealthOf(session as unknown as ConversationId) }),
            saveDownload: (name, bytes) => this.#saveDownload(session, name, bytes),
            // The network log (PP-635): not a web account's sign-in browser (`direct`), whose requests are the account's.
            ...(direct ? {} : { network: () => this.config.browserNetwork }),
            redact: (text) => this.secrets.redact(text, session),
            // Only the owner sees Pi's browser: it may be signed in to the owner's accounts.
            changed: (state) => {
                for (const client of this.#clients) {
                    if (client.user.role === "owner") {
                        client.send("browser", state);
                    }
                }
            },
            frame: (frame) => {
                for (const client of this.#clients) {
                    if (client.browserWatch?.place === place && client.browserWatch.session === session) {
                        // Its number and size only: the tab fetches the newest picture when it can draw it (PP-200), never a
                        // queue of old ones in its event stream.
                        client.send("browser-frame", { seq: frame.seq, width: frame.width, height: frame.height, place, session });
                    }
                }
            },
            log: (line) => this.#log(line),
        });
    }

    /**
     * A file a page downloaded in a session's browser (PP-376), kept in the `downloads/` folder where the session works
     * (on its machine, for a session there), by its name, or with " (2)" and on when that is taken: the path.
     */
    async #saveDownload(session: number, name: string, bytes: Uint8Array): Promise<string> {
        const env = this.places.env(this.cwdOf(session as unknown as ConversationId));
        const folder = await env.joinPath([env.cwd, "downloads"], context);

        if (!folder.ok) {
            throw new Error(folder.error.message);
        }

        const made = await env.createDir(folder.value, { recursive: true }, context);

        if (!made.ok) {
            throw new Error(`Could not make ${folder.value}: ${made.error.message}`);
        }

        const dot = name.lastIndexOf(".");
        const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];

        for (let copy = 1; copy <= 100; copy++) {
            const path = await env.joinPath([folder.value, copy === 1 ? name : `${stem} (${copy})${extension}`], context);

            if (!path.ok) {
                throw new Error(path.error.message);
            }

            const taken = await env.exists(path.value, context);

            if (!taken.ok) {
                throw new Error(`Could not look at ${path.value}: ${taken.error.message}`);
            }

            if (taken.value) {
                continue;
            }

            const written = await env.writeFile(path.value, bytes, context);

            if (!written.ok) {
                throw new Error(`Could not save ${path.value}: ${written.error.message}`);
            }

            return path.value;
        }

        throw new Error(`${folder.value} has 100 files named ${name} already.`);
    }

    /**
     * The newest picture of a session's browser after number `after`, for a tab that watches it (`GET
     * /api/browser/frame`): at once when there is one, else the next to come, up to `waitMs`. Taking it lets Chrome send
     * the next (`frameTaken`). Undefined when none came, or for a tab that does not watch it.
     */
    async browserFrame(user: User, connection: string, place: string, session: number, after = 0, waitMs = 0): Promise<BrowserFrame | undefined> {
        const watching = [...this.#clients].some((client) => client.user.id === user.id && client.connection === connection && client.browserWatch?.place === place && client.browserWatch.session === session);

        if (!watching) {
            return undefined;
        }

        const browser = this.browserAt(place, session);
        const frame = await browser.nextFrame(after, waitMs);

        if (frame !== undefined) {
            browser.frameTaken(frame.seq);
        }

        return frame;
    }

    /**
     * A port of a session's machine, here, for the phone's renderer (PP-440, `PocketHost.machinePort`): a forward the
     * owner opened stays theirs; one opened for renders closes once the last of them let go.
     */
    async #machinePort(cwd: string, host: string, port: number): Promise<{ port: number; close: () => void }> {
        const { machineId } = parsePlace(cwd);

        if (machineId === undefined) {
            throw new Error("This session works on this phone, not on a machine.");
        }

        const theirs = this.forwards.list().find((each) => each.machineId === machineId && each.remotePort === port && (each.remoteHost ?? "localhost") === host);

        if (theirs !== undefined && !this.#renderPorts.has(theirs.id)) {
            return { port: theirs.localPort, close: () => {} };
        }

        const forward = await this.forwards.open(machineId, port, host);

        this.#renderPorts.set(forward.id, (this.#renderPorts.get(forward.id) ?? 0) + 1);

        return {
            port: forward.localPort,
            close: () => {
                const left = (this.#renderPorts.get(forward.id) ?? 1) - 1;

                if (left > 0) {
                    this.#renderPorts.set(forward.id, left);

                    return;
                }

                this.#renderPorts.delete(forward.id);

                try {
                    this.forwards.close(forward.id);
                } catch {
                    // Closed already (its ssh ended).
                }
            },
        };
    }

    /**
     * Pi's browser for session `session` working in `cwd`: a browser it attached to (PP-274), else where it chose to
     * browse (the phone, or a machine), else on its machine for a session on one, else the phone's.
     */
    browserFor(cwd: string, session: number): PiBrowser {
        return this.browserAt(this.browserPlaceOf(cwd, session), session);
    }

    /**
     * A render of `url` with the sign-ins of the session's Pi browser (PP-500), when one of its tabs there shows or showed
     * that site (`host.signedInRender`), kept in `browser-sites.json` (PP-504): its tabs closing (the idle sweep) or a
     * server restart leave the sign-ins in the profile. The phone's renders in Pi's browser's WebView profile (`Renderer.java`); a Chrome's
     * (a machine's, or the server edition's) in a tab of its own there, which no session owns while it lives
     * (`renderTabs`), so the session's tabs stay as they are. A browser with a window someone may use, or one Pi
     * attached to, is not rendered in out of sight: an error says so.
     */
    signedInRender(cwd: string, session: number, url: string): { where: string; render(options: RenderOptions): Promise<Shot[]> } | { error: string } | undefined {
        const place = this.browserPlaceOf(cwd, session);

        if (!URL.canParse(url) || !this.#browserSites.has(`${place}#${session}`, new URL(url).origin)) {
            return undefined;
        }

        const where = this.browserWhere(place);
        const tabNote = `the site is open in this session's Pi browser on ${where}, but`;

        if (place.startsWith("attach:")) {
            return { error: `${tabNote} that is a browser Pi attached to, whose tabs screenshot does not open: use browser_screenshot or browser_layout_check in its tab.` };
        }

        if (place === "phone" && this.#phoneWebView !== undefined) {
            return { where, render: (options) => this.screenshots.render(url, { ...options, profile: "pi-browser" }) };
        }

        const engine = place === "phone" ? this.#phoneEngine : this.#machineEngine(place.slice("machine:".length));

        if (engine.visibleOn !== undefined) {
            return {
                error: `${tabNote} it shows a window on ${engine.visibleOn} (window mode), where a new tab would come to the front of the person's window: use browser_screenshot or browser_layout_check in its tab, or set the setting browser.machineMode of ${where} to headless.`,
            };
        }

        return { where, render: (options) => renderInTabs(renderTabs(engine, place, this.#tabOwners), renderRequest(url, options)) };
    }

    /** Where a session's browser is: `phone`, `machine:<id>`, or `attach:<id>:<port>` (PP-274). */
    browserPlaceOf(cwd: string, session: number): string {
        const attached = this.#attached.get(session);

        if (attached !== undefined) {
            return attached.place;
        }

        return this.#browserPlaces.of(session) ?? this.#ownBrowserPlace(cwd);
    }

    /** Where a session working in `cwd` browses unless it chose: its machine for one on a machine, else the phone. */
    #ownBrowserPlace(cwd: string): string {
        const machine = /^machine:([^:]+):/.exec(cwd)?.[1];

        return machine === undefined ? "phone" : `machine:${machine}`;
    }

    /** Each session's browser place that is not where it works: chosen ones, and attached browsers. For the owner's tabs. */
    browserPlaces(): Record<string, string> {
        return {
            ...this.#browserPlaces.all(),
            ...Object.fromEntries([...this.#attached].map(([session, each]) => [String(session), each.place])),
            // A web account's sign-in shows in its session's panel while it is open (PP-632); its tools browse as before.
            ...(this.#webauth?.signIns.places() ?? {}),
            ...(this.#muse?.signIns.places() ?? {}),
            ...(this.#sites?.signIns.places() ?? {}),
        };
    }

    #browserPlacesChanged(): void {
        const places = this.browserPlaces();

        for (const client of this.#clients) {
            if (client.user.role === "owner") {
                client.send("browser-places", { places });
            }
        }
    }

    /** The machines Pi's browser may run on (PP-274): the app's connected ones, or a test's. */
    browserMachines(): BrowserMachineInfo[] {
        if (this.#browserMachinesOption !== undefined) {
            return this.#browserMachinesOption.list();
        }

        return this.machines.list().map((machine) => ({
            id: machine.id,
            name: machine.name,
            connected: machine.remote !== undefined,
            ...(machine.remote === undefined ? {} : { platform: machine.remote.platform }),
            ...(machine.browserMode === undefined ? {} : { browserMode: machine.browserMode }),
            ...(machine.chromeProfile === undefined ? {} : { chromeProfile: machine.chromeProfile }),
            ...(machine.tools?.[RELAY_TOOL.id] === undefined ? {} : { relay: machine.tools[RELAY_TOOL.id] }),
        }));
    }

    /** A connected machine by name or id, for Pi's browser: or why not. */
    #browserMachine(wanted: string): BrowserMachineInfo {
        const machines = this.browserMachines();
        const found = machines.find((each) => each.id === wanted.trim()) ?? machines.find((each) => each.name.toLowerCase() === wanted.trim().toLowerCase());

        if (found === undefined) {
            throw new HttpError(404, `There is no machine ${wanted}. Machines: ${machines.map((each) => each.name).join(", ") || "none"}.`);
        }

        if (!found.connected) {
            throw new HttpError(409, `${found.name} is not connected: connect it in Settings › Machines.`);
        }

        return found;
    }

    /**
     * Where a session browses from now on (PP-274: `browser_open` with machine, the panel's Browse on): `phone`, or a
     * machine by name or id. Its tabs at the place before stay there (and close when idle). Not while it is attached to a
     * browser: detach first. Answers the place.
     */
    setBrowserPlace(cwd: string, session: number, where: string): string {
        if (!Number.isInteger(session) || session <= 0) {
            throw new HttpError(400, "Which session's browser? (session=<number>)");
        }

        if (this.#attached.has(session)) {
            throw new HttpError(409, `This session's browser is attached to ${this.#attached.get(session)!.engine.label}: detach it first (browser_detach, or Detach in the panel).`);
        }

        const place = /^(phone|this phone|the phone)$/i.test(where.trim()) ? "phone" : `machine:${this.#browserMachine(where.replace(/^machine:/, "")).id}`;
        this.#browserPlaces.set(session, place === this.#ownBrowserPlace(cwd) ? undefined : place);
        this.#browserPlacesChanged();

        return place;
    }

    /** A place in words, for Pi: "this phone", or a machine's name. */
    browserWhere(place: string): string {
        const machine = /^(?:machine|attach):([^:]+)/.exec(place)?.[1];

        return machine === undefined ? "this phone" : (this.browserMachines().find((each) => each.id === machine)?.name ?? machine);
    }

    /**
     * One session's browser at a place: `phone`, or `machine:<id>` (a Chrome there, made on first use). Every session at a
     * place shares its engine (one profile: a sign-in serves them all), and sees only its own tabs.
     */
    browserAt(place: string, session: number): PiBrowser {
        if (!Number.isInteger(session) || session <= 0) {
            throw new HttpError(400, "Which session's browser? (session=<number>)");
        }

        const key = `${place}#${session}`;
        const known = this.#browsers.get(key) ?? this.#signInBrowsers.get(key);

        if (known !== undefined) {
            return known;
        }

        if (place.startsWith("webauth:")) {
            throw new HttpError(404, "That web account's sign-in is closed.");
        }

        if (place.startsWith("attach:")) {
            throw new HttpError(404, place.endsWith(":relay") ? "Pi's browser no longer uses that Chrome: use it again (browser_relay)." : "That browser is no longer attached: attach it again (browser_attach).");
        }

        const machine = place === "phone" ? undefined : /^machine:(.+)$/.exec(place)?.[1];

        if (place !== "phone" && machine === undefined) {
            throw new HttpError(400, `No browser at ${place}.`);
        }

        const browser =
            machine === undefined
                ? this.#makeBrowser(this.#phoneEngine, "phone", "the phone", session)
                : this.#makeBrowser(this.#machineEngine(machine), place, this.#browserMachine(machine).name, session);

        this.#browsers.set(key, browser);

        return browser;
    }

    /** A machine's browser engine: a Chrome there, made on first use and shared by its sessions. */
    #machineEngine(id: string): BrowserEngine {
        const known = this.#machineEngines.get(id);

        if (known !== undefined) {
            return known;
        }

        const machine = this.#browserMachine(id);
        const engine = new MachineEngine(this.#machineAccess(id), {
            mode: () => this.#browserMachine(id).browserMode ?? "headless",
            // Your Chrome's profile (`browser.chromeProfile`, PP-621): none, and it refuses with the profiles there.
            chromeProfile: () => this.#browserMachine(id).chromeProfile,
            ...(machine.platform === undefined ? {} : { platform: machine.platform }),
            // Computer control's desktop setup line (Menu › Computer control): DISPLAY and the rest, on Linux.
            prepare: () => this.computerControl.prepareOf(id),
            // The owner's Chrome features (`browser.chromeFeatures`, PP-454), as `--enable-features`.
            features: () => this.config.browserChromeFeatures,
            // Stealth (`browser.stealth`, PP-619).
            stealth: () => this.config.browserStealth,
            log: (line) => this.#log(line),
        });

        this.#machineEngines.set(id, engine);

        return engine;
    }

    /** What Pi's browser needs of a machine (PP-274): run a script, write a file, open a port; a test's, or the app's. */
    #machineAccess(id: string): MachineAccess {
        if (this.#browserMachinesOption !== undefined) {
            return this.#browserMachinesOption.access(id);
        }

        const machine = this.machines.ready(id);
        const remote = machine.remote!;
        // Asked each time: a change to the machine (its name, a setting) forgets its connection (`Places.forget`).
        const env = () => this.places.env(`machine:${id}:${remote.home}`);

        return {
                name: machine.name,
                home: remote.home,
                run: async (script, timeout) => {
                    let out = "";
                    // On Windows the daemon runs a command line with Git Bash; `sh` may not be on Windows' own PATH.
                    const result = await env().exec(remote.platform === "windows" ? script : ["sh", "-c", script], { cwd: remote.home, timeout, onOutput: (chunk) => (out += chunk) }, context);

                    if (!result.ok) {
                        throw new Error(`${machine.name}: ${result.error.message}`);
                    }

                    return { code: result.value.exitCode, out };
                },
                readFile: async (path) => {
                    const read = await env().readBinaryFile(path, context);

                    if (!read.ok) {
                        throw new Error(`Could not read ${path} on ${machine.name}: ${read.error.message}`);
                    }

                    return read.value;
                },
                writeFile: async (path, bytes) => {
                    const folder = path.slice(0, path.lastIndexOf("/"));
                    const made = await env().exec(remote.platform === "windows" ? `mkdir -p '${folder}'` : ["mkdir", "-p", folder], { cwd: remote.home, timeout: 30 }, context);
                    const written = made.ok ? await env().writeFile(path, bytes, context) : made;

                    if (!written.ok) {
                        throw new Error(`Could not copy the file to ${machine.name}: ${written.error.message}`);
                    }
                },
                // A program that keeps running there (the Chrome relay's host, PP-636), through pi-env's daemon: stopping
                // it cancels its command there; the daemon ends what it started when its ssh ends (the server stopped).
                launch: (command, onOutput) => {
                    const abort = new AbortController();
                    let out = "";
                    const ended = env()
                        .exec(remote.platform === "windows" ? command : ["sh", "-c", command], {
                            cwd: remote.home,
                            // As long as pi-phone holds it: the host ends with pi-phone's connection, or when stopped here.
                            timeout: 7 * 86_400,
                            onOutput: (chunk) => {
                                out += chunk;
                                onOutput(chunk);
                            },
                        }, withAbortSignal(abort.signal, context))
                        .then((result) => (result.ok ? { code: result.value.exitCode, out } : { code: -1, out: `${out}\n${result.error.message}` }));

                    return { ended, stop: () => abort.abort() };
                },
                forward: async (port) => {
                    // Chrome's DevTools listens on 127.0.0.1 alone: `localhost` there may be ::1 (Windows).
                    const forward = await this.forwards.open(id, port, "127.0.0.1");

                    return {
                        port: forward.localPort,
                        close: () => {
                            try {
                                this.forwards.close(forward.id);
                            } catch {
                                // Closed already (its ssh ended).
                            }
                        },
                    };
                },
            };
    }

    /**
     * How a machine's Chrome runs (`browser.machineMode`, PP-274): headless, or as a window on its screen. A change starts
     * its Chrome again in the new mode: open tabs there close; sign-ins stay. The owner's.
     */
    async setMachineBrowserMode(user: User, wanted: string, value: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner sets how Pi's browser runs on a machine.");
        }

        if (typeof value !== "string" || !MACHINE_BROWSER_MODES.includes(value as MachineBrowserMode)) {
            throw new HttpError(400, "Pi's browser on a machine is headless, window or user (your Chrome).");
        }

        const machines = this.machines.list();
        const machine = machines.find((each) => each.id === wanted.trim()) ?? machines.find((each) => each.name.toLowerCase() === wanted.trim().toLowerCase());

        if (machine === undefined) {
            throw new HttpError(404, `There is no machine ${wanted}. Machines: ${machines.map((each) => each.name).join(", ") || "none"}.`);
        }

        if (machine.team !== undefined) {
            throw new HttpError(409, `${machine.name} is a team machine: Pi's browser runs headless there.`);
        }

        if (value !== "headless" && machine.remote?.platform === "darwin") {
            throw new HttpError(409, `Pi's browser as a window on macOS is not built yet: ${machine.name} keeps it headless.`);
        }

        if ((machine.browserMode ?? "headless") === value) {
            return;
        }

        await this.machines.edit(machine.id, { browserMode: value });
        const engine = this.#machineEngines.get(machine.id);

        // Its Chrome starts again in the new mode at Pi's next action; the tabs there close now.
        if (engine !== undefined) {
            await engine.close().catch((error: unknown) => this.#log(`browser: stopping Chrome on ${machine.name}: ${describe(error)}`));
        }
    }

    /** One of the owner's own machines by name or id (not a team's), for its browser settings. */
    #ownBrowserMachine(wanted: string): Machine {
        const machines = this.machines.list();
        const machine = machines.find((each) => each.id === wanted.trim()) ?? machines.find((each) => each.name.toLowerCase() === wanted.trim().toLowerCase());

        if (machine === undefined) {
            throw new HttpError(404, `There is no machine ${wanted}. Machines: ${machines.map((each) => each.name).join(", ") || "none"}.`);
        }

        if (machine.team !== undefined) {
            throw new HttpError(409, `${machine.name} is a team machine: Pi's browser runs headless there.`);
        }

        return machine;
    }

    /**
     * Which Chrome profile your Chrome copies on a machine (`browser.chromeProfile`, PP-621): its name as Chrome shows it
     * ("Tuấn") or its folder ("Profile 3"), or none (`none`, empty). The owner's. A change stops its Chrome when it runs
     * as your Chrome: it starts on the new one's copy at Pi's next action. Answers the profile, or "" for none.
     */
    async setMachineChromeProfile(user: User, wanted: string, value: unknown): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner chooses the Chrome profile Pi's browser copies.");
        }

        if (typeof value !== "string") {
            throw new HttpError(400, "A Chrome profile's name as Chrome shows it, or its folder, or none.");
        }

        const machine = this.#ownBrowserMachine(wanted);
        const profile = /^(none|-)?$/i.test(value.trim()) ? "" : value.normalize("NFC").trim();

        if ((machine.chromeProfile ?? "") === profile) {
            return profile;
        }

        await this.machines.edit(machine.id, { chromeProfile: profile });
        const engine = this.#machineEngines.get(machine.id);

        if (engine !== undefined && machine.browserMode === "user") {
            await engine.close().catch((error: unknown) => this.#log(`browser: stopping Chrome on ${machine.name}: ${describe(error)}`));
        }

        return profile;
    }

    /**
     * The Chrome profiles on a machine (PP-621), read there for Settings › Machines: each folder and its name, and the
     * one chosen. Only reads (`readChromeProfiles`). The owner's.
     */
    async machineChromeProfiles(user: User, wanted: string): Promise<{ profiles: ChromeProfile[]; chosen?: string }> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner sees a machine's Chrome profiles.");
        }

        const machine = this.#browserMachine(wanted);

        try {
            const { profiles } = await readChromeProfiles(this.#machineAccess(machine.id), machine.platform === "windows");

            return { profiles, ...(machine.chromeProfile === undefined ? {} : { chosen: machine.chromeProfile }) };
        } catch (error) {
            throw new HttpError(409, describe(error));
        }
    }

    /**
     * The owner's test sites (`browser.testSites`, PP-456, `test-sites.ts`): hosts or `*.suffix` patterns, separated by
     * commas, or none. Where browser_run may take Pi's run model without the owner's card. The owner's.
     */
    setBrowserTestSites(user: User, value: unknown): string {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof value !== "string") {
            throw new HttpError(400, "Test sites are hosts or *.suffix patterns separated by commas, or none.");
        }

        const parsed = parseTestSites(value);

        if ("bad" in parsed) {
            throw new HttpError(400, `A test site is a host like staging.example.com, or *.suffix like *.ts.net: not ${parsed.bad.join(", ")}.`);
        }

        if ("tooMany" in parsed) {
            throw new HttpError(400, `At most ${TEST_SITES_MAX} test sites: ${parsed.tooMany} given.`);
        }

        if (parsed.sites.join(",") === this.config.browserTestSites.join(",")) {
            return "Unchanged.";
        }

        this.config.browserTestSites = parsed.sites;

        return parsed.sites.length === 0 ? "Only the built-in test sites now." : "";
    }

    /**
     * The Chrome features every Chrome Pi's browser starts on a machine gets (`browser.chromeFeatures`, PP-454): names
     * separated by commas, or none. A change stops the machines' Chrome now (open tabs there close, sign-ins stay); each
     * starts with them at its next use. One running from before pi-phone started starts again then too (the launch script
     * compares). The owner's. Answers what changed, for the setting's answer and Settings › Pi's browser.
     */
    async setBrowserChromeFeatures(user: User, value: unknown): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof value !== "string") {
            throw new HttpError(400, "Chrome features are names separated by commas, or none.");
        }

        const parsed = parseChromeFeatures(value);

        if ("bad" in parsed) {
            throw new HttpError(400, `A Chrome feature's name has only letters, digits and underscores, like CanvasDrawElement: not ${parsed.bad.join(", ")}.`);
        }

        if ("tooMany" in parsed) {
            throw new HttpError(400, `At most ${CHROME_FEATURES_MAX} Chrome features: ${parsed.tooMany} given.`);
        }

        const { features } = parsed;

        if (features.join(",") === this.config.browserChromeFeatures.join(",")) {
            return "Unchanged.";
        }

        this.config.browserChromeFeatures = features;
        const stopped: string[] = [];

        const machines = this.browserMachines();

        for (const [id, engine] of this.#machineEngines) {
            const name = machines.find((each) => each.id === id)?.name ?? id;

            await engine.close().then(
                () => stopped.push(name),
                (error: unknown) => this.#log(`browser: stopping Chrome on ${name}: ${describe(error)}`),
            );
        }

        const flag = features.length === 0 ? "without --enable-features" : `with --enable-features=${features.join(",")}`;

        return `${stopped.length === 0 ? "" : `Pi's browser's Chrome on ${stopped.join(", ")} stopped (its tabs closed, sign-ins stay). `}Chrome on each machine starts ${flag} at Pi's browser's next use there.`;
    }

    /**
     * Stealth for Pi's browser (Settings › Pi's browser, PP-619, PP-620): on (the default) or off. The owner's. Each
     * machine's Chrome stops (its flags change), and starts as the setting is at Pi's browser's next use there; the
     * phone's tabs close (each WebView keeps how it was made), and open as the setting is at the next use.
     */
    async setBrowserStealth(user: User, on: unknown): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "Stealth is on (true) or off (false).");
        }

        if (on === this.config.browserStealth) {
            return "Unchanged.";
        }

        this.config.browserStealth = on;
        // The session menu's row says what a session without its own gets (PP-665).
        await this.#refreshClients();

        const stopped: string[] = [];
        const machines = this.browserMachines();

        for (const [id, engine] of this.#machineEngines) {
            const name = machines.find((each) => each.id === id)?.name ?? id;

            await engine.close().then(
                () => stopped.push(name),
                (error: unknown) => this.#log(`browser: stopping Chrome on ${name}: ${describe(error)}`),
            );
        }

        // The phone's WebViews: only while the app's service is there to close them.
        const phone = this.#phoneWebView !== undefined && this.browserRequests.present();

        if (phone) {
            await this.#phoneWebView!.close();
        }

        return `${stopped.length === 0 ? "" : `Pi's browser's Chrome on ${stopped.join(", ")} stopped (its tabs closed, sign-ins stay). `}${phone ? "Pi's browser's tabs on the phone closed (sign-ins stay). " : ""}Pi's browser starts ${on ? "with" : "without"} stealth at its next use.`;
    }

    /** A session's stealth in Pi's browser (PP-665): its own (`browser.sessionStealth`), else `browser.stealth`; a subagent follows its session. */
    browserStealthOf(id: ConversationId): boolean {
        return this.sessionMeta(this.rootOf(id))?.browserStealth ?? this.config.browserStealth;
    }

    /**
     * One session's stealth in Pi's browser (PP-665, `browser.sessionStealth`): on, off, or "inherit" (`browser.stealth`).
     * The owner's. When what the session gets changes, its tabs and its subagents' (on the phone, each machine, a browser
     * it attached to) are set up again and load again, sign-ins kept; other sessions' tabs are not touched. What a Chrome
     * was started with (its flags) stays: only `browser.stealth` starts it again.
     */
    async setSessionBrowserStealth(id: ConversationId, user: User, on: unknown): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof on !== "boolean" && on !== "inherit") {
            throw new HttpError(400, "A session's stealth is true (on), false (off), or inherit.");
        }

        const root = this.rootOf(id);
        const before = this.browserStealthOf(root);

        await this.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(root)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            if (on === "inherit") {
                delete meta.browserStealth;
            } else {
                meta.browserStealth = on;
            }
        }, context);

        const now = this.browserStealthOf(root);
        const saying = on === "inherit" ? `as Settings › Pi's browser (${now ? "on" : "off"})` : now ? "on" : "off";

        if (now === before) {
            return `Stealth in this session's browser: ${saying}; unchanged, no tab loaded again.`;
        }

        let reloaded = 0;

        for (const [key, browser] of [...this.#browsers]) {
            const session = Number(key.slice(key.lastIndexOf("#") + 1)) as unknown as ConversationId;

            if (this.rootOf(session) !== root || !browser.hasTabs) {
                continue;
            }

            reloaded += await browser.stealthChanged().catch((error: unknown) => {
                this.#log(`browser: setting up ${key}'s tabs again for its stealth: ${describe(error)}`);

                return 0;
            });
        }

        return `Stealth in this session's browser: ${saying}. ${reloaded === 0 ? "Its next tab opens so." : `${reloaded} of its tabs loaded again so (sign-ins stay); other sessions' tabs as they were.`}`;
    }

    /**
     * Web account providers (PP-632, `webauth/`): the loopback server, the sites' providers given to Pi in memory, and
     * each site's own Chrome on the machine `webauth.machine` names (a window, stealth on, its profile in
     * `~/.pi/mobile/webauth/<site>`).
     */
    async #startWebAuth(): Promise<void> {
        if (this.#webauth !== undefined) {
            return;
        }

        const webauth = new WebAuth({
            dataDir: this.dataDir,
            engine: (site) => {
                const id = this.#webauthMachine().id;
                const machine = this.#browserMachine(id);

                return new MachineEngine(this.#machineAccess(id), {
                    // Never headless: Google refuses to sign in a headless Chrome.
                    mode: () => "window",
                    ...(machine.platform === undefined ? {} : { platform: machine.platform }),
                    prepare: () => this.computerControl.prepareOf(id),
                    stealth: () => true,
                    dir: webauthDir(site),
                    label: `${site}'s Chrome on ${machine.name}`,
                    log: (line) => this.#log(line),
                });
            },
            machineName: () => this.#webauthMachine().name,
            registrar: {
                register: (id, options) => this.customProviders.registerLoopback(id, options),
                unregister: (id) => this.customProviders.unregisterLoopback(id),
            },
            hide: (token) => this.secrets.hidden.add({ value: token, label: "webauth token" }),
            show: (engine, place, where, session) => this.#showSignIn(engine, place, where, session),
            placesChanged: () => this.#browserPlacesChanged(),
            dailyLimit: () => this.config.webauthDailyLimit ?? DEFAULT_DAILY_LIMIT,
            log: (line) => this.#log(line),
        });

        await webauth.start();
        this.#webauth = webauth;
    }

    /** A web account's sign-in in a session's Browser panel (`webauth:<site>#<session>`), none of it in `#browsers`. */
    #showSignIn(engine: BrowserEngine, place: string, where: string, session: number): SignInBrowser {
        const key = `${place}#${session}`;
        const browser = this.#makeBrowser(engine, place, where, session, undefined, true);

        this.#signInBrowsers.set(key, browser);

        return {
            open: (caller, url) => browser.open(caller, url),
            close: async () => {
                this.#signInBrowsers.delete(key);
                await browser.close();
            },
        };
    }

    /** The machine whose Chrome holds the web accounts (`webauth.machine`): none chosen, refused with the machines. */
    #webauthMachine(): BrowserMachineInfo {
        const id = this.config.webauthMachine;

        if (id === undefined) {
            throw new HttpError(
                409,
                `Web account providers need a machine for their browser: set webauth.machine to one of ${this.browserMachines().map((each) => each.name).join(", ") || "your machines (none is added)"} (a Linux machine with a desktop, or Windows).`,
            );
        }

        return this.#browserMachine(id);
    }

    #requireWebAuth(user: User): WebAuth {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (this.#webauth === undefined) {
            throw new HttpError(409, "Web account providers are off: turn on the setting webauth.providers first.");
        }

        return this.#webauth;
    }

    /** Turn web account providers on or off (`webauth.providers`, PP-632). Off stops all of it; profiles stay. */
    async setWebAuthProviders(user: User, on: boolean): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (on === this.config.webauthProviders) {
            return "Unchanged.";
        }

        this.config.webauthProviders = on;

        if (on) {
            await this.#startWebAuth();

            return `Web account providers are on: ${SITES.map((site) => `webauth-${site}`).join(", ")} serve on 127.0.0.1. ${this.config.webauthMachine === undefined ? "Set webauth.machine, then sign in with app_action webauth.signIn." : "Sign in with app_action webauth.signIn if not done yet."}`;
        }

        const webauth = this.#webauth;

        this.#webauth = undefined;
        await webauth?.stop();
        this.#browserPlacesChanged();

        return "Web account providers are off: their providers, server and browsers stopped. Their profiles stay on the machine (app_action webauth.forget removes one).";
    }

    /** The machine whose Chrome holds the web accounts (`webauth.machine`), by name or id, or none. */
    async setWebAuthMachine(user: User, value: string): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        const id = /^(none|off|-|)$/i.test(value.trim()) ? undefined : this.#browserMachine(value).id;

        if (id === this.config.webauthMachine) {
            return "Unchanged.";
        }

        // The browsers on the old machine stop; their profiles stay there.
        await this.#webauth?.signIns.cancelAll();

        if (this.config.webauthMachine !== undefined) {
            await this.#webauth?.profiles.close(SITES).catch((error: unknown) => this.#log(`webauth: ${describe(error)}`));
        }

        this.config.webauthMachine = id;

        return id === undefined ? "No machine for web accounts." : `Web accounts' browsers run on ${this.#browserMachine(id).name}. Sign in there with app_action webauth.signIn.`;
    }

    async setWebAuthDailyLimit(user: User, limit: number | null): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 10_000)) {
            throw new HttpError(400, "The daily limit is 1 to 10000 requests, or none for the default.");
        }

        this.config.webauthDailyLimit = limit ?? undefined;
    }

    /** Open a web account's sign-in in session `session`'s Browser panel, for the owner to sign in there. */
    async webauthSignIn(user: User, site: string, session: number): Promise<string> {
        const webauth = this.#requireWebAuth(user);

        if (!Number.isInteger(session) || session <= 0 || this.sessionMeta(session as unknown as ConversationId) === undefined) {
            throw new HttpError(404, `There is no session ${session}: give the number of the session whose Browser panel shows the sign-in.`);
        }

        return webauth.signIn(site, session);
    }

    /** Check a web account's sign-in; signed in, its sign-in tab closes. */
    async webauthSignInDone(user: User, site: string): Promise<string> {
        const state = await this.#requireWebAuth(user).signInDone(site);

        return state.signedIn ? `${site} is signed in: its sign-in tab closed, and the profile keeps it.` : `${site} is not signed in yet: ${state.why} Its sign-in tab stays open.`;
    }

    async webauthStatus(user: User): Promise<string> {
        return this.#requireWebAuth(user).status();
    }

    /** Remove a web account's profile from its machine (signed out there): its Chrome stops, its folder goes. */
    async webauthForget(user: User, site: string): Promise<string> {
        const webauth = this.#requireWebAuth(user);
        const found = webauth.site(site);
        const machine = this.#webauthMachine();

        await webauth.signIns.cancel(found.id);
        await webauth.profiles.close([found.id]);

        const removed = await this.#machineAccess(machine.id).run(`rm -rf "$HOME/${webauthDir(found.id)}"`, 60);

        if (removed.code !== 0) {
            throw new HttpError(502, `Could not remove ${webauthDir(found.id)} on ${machine.name}: ${removed.out.trim().slice(0, 300)}`);
        }

        return `${found.name}'s profile is removed from ${machine.name} (~/${webauthDir(found.id)}): it is signed out there.`;
    }

    /**
     * Muse for images, videos and speech (PP-667, `muse/`), while `muse.enabled` is on: the owner's Muse account in a
     * headless Chrome of its own on `muse.machine` (its profile in `~/.pi/mobile/webauth/muse`, through `muse.proxy`), and
     * the relay its proxy runs on (`muse.relay`), started for a request and stopped when idle.
     */
    async #startMuse(): Promise<void> {
        if (this.#muse !== undefined) {
            return;
        }

        const relay = this.#relayOfMuse();

        this.#muse = new Muse({
            engine: () => {
                const machine = this.#museMachine();

                return new MachineEngine(this.#machineAccess(machine.id), {
                    // Headless: Muse signs in and works in a headless Chrome (measured 2026-12-20).
                    mode: () => "headless",
                    ...(machine.platform === undefined ? {} : { platform: machine.platform }),
                    stealth: () => true,
                    dir: webauthDir(MUSE_PROVIDER),
                    proxy: () => this.config.muse.proxy,
                    label: `Muse's Chrome on ${machine.name}`,
                    log: (line) => this.#log(line),
                });
            },
            machineName: () => this.#museMachine().name,
            email: () => this.config.muse.email,
            otpUrl: async () => {
                const name = this.config.muse.otpSecret;

                return name === undefined ? undefined : this.secrets.value(name);
            },
            relay,
            show: (engine, place, where, session) => this.#showSignIn(engine, place, where, session),
            placesChanged: () => this.#browserPlacesChanged(),
            log: (line) => this.#log(line),
        });
    }

    /**
     * The relay (one for the app's life, Muse on or off): made at the start, so one pi-phone started before a restart
     * still stops when its idle time is up.
     */
    #relayOfMuse(): Relay {
        this.#museRelay ??= new Relay({
            spec: () => this.#museRelaySpec(),
            run: (machine, script, timeout) => this.#machineAccess(this.#browserMachine(machine).id).run(script, timeout),
            proxyUp: () => this.#museProxyUp(),
            file: join(this.dataDir, "muse-relay.json"),
            log: (line) => this.#log(line),
        });

        return this.#museRelay;
    }

    /** The relay as set (`muse.relay` and `muse.relayMachine`), with the proxy it serves; undefined unless all are set. */
    #museRelaySpec(): RelaySpec | undefined {
        const settings = this.config.muse;

        if (settings.relay === undefined || settings.relayMachine === undefined || settings.proxy === undefined) {
            return undefined;
        }

        const machine = this.browserMachines().find((each) => each.id === settings.relayMachine);

        return {
            machine: machine?.name ?? settings.relayMachine,
            gcloud: settings.relayGcloud ?? "gcloud",
            ...parseRelay(settings.relay),
            idleMinutes: settings.relayIdleMinutes ?? DEFAULT_IDLE_MINUTES,
        };
    }

    /** Whether Muse's proxy answers, asked from Muse's machine with curl through it. */
    async #museProxyUp(): Promise<boolean> {
        const proxy = this.config.muse.proxy;

        if (proxy === undefined) {
            return true;
        }

        const through = proxy.replace(/^socks5:\/\//, "socks5h://");
        const ran = await this.#machineAccess(this.#museMachine().id).run(`curl -s -m 10 -o /dev/null -w '%{http_code}' --proxy '${through}' https://muse.ai/`, 30);

        return /^[23]\d\d$/.test(ran.out.trim());
    }

    /** The machine whose Chrome holds Muse (`muse.machine`): none chosen, refused with the machines. */
    #museMachine(): BrowserMachineInfo {
        const id = this.config.muse.machine;

        if (id === undefined) {
            throw new HttpError(409, `Muse needs a machine for its browser: set muse.machine to one of ${this.browserMachines().map((each) => each.name).join(", ") || "your machines (none is added)"}.`);
        }

        return this.#browserMachine(id);
    }

    /** Muse while it is on, for its models' requests; off, an error naming the setting. */
    museNow(): Muse {
        if (this.#muse === undefined) {
            throw new HttpError(409, "Muse is off: turn on the setting muse.enabled first.");
        }

        return this.#muse;
    }

    get museOn(): boolean {
        return this.#muse !== undefined;
    }

    /**
     * Site tools (PP-670, `sites/`): each site's Chrome on the machine `sites.<id>.machine` names (in
     * `~/.pi/mobile/sites/<id>` there), through `sites.<id>.proxy`, headless or a window (`sites.<id>.mode`), with
     * stealth unless `sites.<id>.stealth` is off. Made on first use; nothing runs until a site tool is used.
     */
    sitesNow(): Sites {
        if (!this.config.sitesEnabled) {
            throw new HttpError(409, "Site tools are off: turn on the setting sites.enabled first.");
        }

        this.#sites ??= new Sites({
            store: this.siteStore,
            jobs: this.jobs,
            engine: (site) => {
                const machine = this.#siteMachine(site);
                const name = this.siteStore.pack(site)?.name ?? site;

                return new MachineEngine(this.#machineAccess(machine.id), {
                    mode: () => this.config.site(site).mode ?? "headless",
                    ...(machine.platform === undefined ? {} : { platform: machine.platform }),
                    // A window needs the machine's desktop (computer control's setup line).
                    prepare: () => this.computerControl.prepareOf(machine.id),
                    stealth: () => this.config.site(site).stealth ?? true,
                    dir: siteDir(site),
                    proxy: () => this.config.site(site).proxy,
                    label: `${name}'s Chrome on ${machine.name}`,
                    log: (line) => this.#log(line),
                });
            },
            limits: (site) => ({ minSeconds: this.config.site(site).minSeconds ?? DEFAULT_MIN_SECONDS, perHour: this.config.site(site).perHour ?? DEFAULT_PER_HOUR }),
            machineName: (site) => this.#siteMachine(site).name,
            show: (engine, place, where, session) => this.#showSignIn(engine, place, where, session),
            placesChanged: () => this.#browserPlacesChanged(),
            hide: (text) => this.secrets.redact(text),
            log: (line) => this.#log(line),
        });

        return this.#sites;
    }

    /** The machine whose Chrome holds a site (`sites.<id>.machine`): none chosen, refused with the machines. */
    #siteMachine(site: string): BrowserMachineInfo {
        const id = this.config.site(site).machine;

        if (id === undefined) {
            throw new HttpError(409, `The site ${site} needs a machine for its browser: set sites.${site}.machine to one of ${this.browserMachines().map((each) => each.name).join(", ") || "your machines (none is added)"}.`);
        }

        return this.#browserMachine(id);
    }

    /** Where a site's browser runs, in words, for its cards and site_list. */
    #siteWhere(site: string): string {
        const settings = this.config.site(site);
        const machine = settings.machine === undefined ? undefined : this.browserMachines().find((each) => each.id === settings.machine);
        const limits = `at most one call every ${settings.minSeconds ?? DEFAULT_MIN_SECONDS} s and ${settings.perHour ?? DEFAULT_PER_HOUR} an hour`;

        if (settings.machine === undefined) {
            return `no machine chosen yet (sites.${site}.machine), ${limits}`;
        }

        return `its Chrome on ${machine?.name ?? settings.machine} (${settings.mode ?? "headless"}, stealth ${settings.stealth === false ? "off" : "on"}, ${settings.proxy === undefined ? "no proxy" : `proxy ${settings.proxy}`}), profile ~/${siteDir(site)}/profile there, ${limits}`;
    }

    /** Turn site tools on or off (`sites.enabled`, PP-670). Off stops every site's browser; profiles, packs and tools stay. */
    async setSitesEnabled(user: User, on: boolean): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (on === this.config.sitesEnabled) {
            return "Unchanged.";
        }

        this.config.sitesEnabled = on;

        if (!on) {
            const sites = this.#sites;

            this.#sites = undefined;
            await sites?.stop();
            this.#browserPlacesChanged();
        }

        this.#installSites?.();

        return on
            ? `Site tools are on. ${this.siteStore.packs().length === 0 ? "Add a site with site_pack_save (the owner's own pack: none comes with the app), set its machine (sites.<id>.machine), then learn a tool with site_learn." : `Sites: ${this.siteStore.packs().map((each) => each.id).join(", ")}.`}`
            : "Site tools are off: their tools are gone and the sites' Chromes stopped; their profiles, packs and tools stay.";
    }

    /** Change one of a site's settings (`sites.<id>.<key>`, PP-670): checked, kept, and its Chrome stopped to start again with it. */
    async setSiteSetting(user: User, site: string, key: "machine" | "proxy" | "mode" | "stealth" | "minSeconds" | "perHour", value: string): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        this.siteStore.need(site);

        const none = /^(none|null|-|)$/i.test(value.trim());
        let next: string | number | boolean | undefined;

        if (none) {
            next = undefined;
        } else if (key === "machine") {
            next = this.#browserMachine(value.trim()).id;
        } else if (key === "proxy") {
            next = checkProxy(value.trim());
        } else if (key === "mode") {
            if (value.trim() !== "headless" && value.trim() !== "window") {
                throw new HttpError(400, "A site's browser runs headless or as a window.");
            }

            next = value.trim();
        } else if (key === "stealth") {
            if (!/^(on|off)$/i.test(value.trim())) {
                throw new HttpError(400, "Stealth is on or off.");
            }

            next = /^on$/i.test(value.trim()) ? undefined : false;
        } else {
            const number = Number(value.trim());
            const [low, high] = key === "minSeconds" ? [0, 3600] : [1, 10_000];

            if (!Number.isInteger(number) || number < low || number > high) {
                throw new HttpError(400, `A site's ${key} is a whole number from ${low} to ${high}, or none for the default.`);
            }

            next = number;
        }

        if (next === this.config.site(site)[key]) {
            return "Unchanged.";
        }

        this.config.setSite(site, { [key]: next });

        // Where and how its Chrome runs: it stops, and starts again with the new setting at the next use.
        if (key === "machine" || key === "proxy" || key === "mode" || key === "stealth") {
            await this.#sites?.close(site);
        }

        this.#installSites?.();

        return `sites.${site}.${key} is ${next === undefined ? "its default" : String(key === "machine" ? this.#browserMachine(String(next)).name : next)}; ${this.#siteWhere(site)}.`;
    }

    #requireMuse(user: User): Muse {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        return this.museNow();
    }

    /** Change one of Muse's settings (`muse.<key>`, PP-667): checked, kept, and its Chrome or the whole of it started again as needed. */
    async setMuse(user: User, key: keyof MuseSettings, value: string): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        const none = /^(none|off|-|auto|)$/i.test(value.trim());
        const checked = (check: () => string): string | undefined => {
            if (none) {
                return undefined;
            }

            try {
                return check();
            } catch (error) {
                throw new HttpError(400, error instanceof Error ? error.message : String(error));
            }
        };

        if (key === "enabled") {
            if (!/^(on|off)$/i.test(value.trim())) {
                throw new HttpError(400, "Give on or off.");
            }

            const on = value.trim().toLowerCase() === "on";

            if (on === (this.config.muse.enabled === true)) {
                return "Unchanged.";
            }

            this.config.setMuse({ enabled: on });

            if (on) {
                await this.#startMuse();

                return `Muse is on: ${MUSE_IMAGE_ID}, ${MUSE_VIDEO_ID} and audio_speak's model ${MUSE_SPEAK} are listed (never picked by auto). ${this.config.muse.machine === undefined ? "Set muse.machine, then sign in with app_action muse.signIn." : "Sign in with app_action muse.signIn if not done yet."}`;
            }

            const muse = this.#muse;

            this.#muse = undefined;
            await muse?.stop();
            this.#browserPlacesChanged();

            return "Muse is off: its models are gone and its Chrome stopped; its profile stays on the machine. The relay stops when its idle time is up (app_action muse.relayStop stops it now).";
        }

        if (key === "relayIdleMinutes") {
            const minutes = none ? undefined : Number(value);

            if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > 240)) {
                throw new HttpError(400, "The relay's idle time is 1 to 240 minutes, or none for the default (15).");
            }

            this.config.setMuse({ relayIdleMinutes: minutes });

            return `The relay stops after ${minutes ?? DEFAULT_IDLE_MINUTES} minutes unused.`;
        }

        const next =
            key === "machine" || key === "relayMachine"
                ? none
                    ? undefined
                    : this.#browserMachine(value).id
                : key === "proxy"
                  ? checked(() => checkProxy(value))
                  : key === "relay"
                    ? checked(() => {
                          const relay = parseRelay(value);

                          return `${relay.project}/${relay.zone}/${relay.instance}`;
                      })
                    : key === "relayGcloud"
                      ? checked(() => (checkGcloud(value), value.trim()))
                      : key === "email"
                        ? checked(() => {
                              if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
                                  throw new Error(`Not an email: ${value}.`);
                              }

                              return value.trim();
                          })
                        : checked(() => {
                              if (!this.secrets.has(value.trim())) {
                                  throw new Error(`There is no secret ${value.trim()}: save the OTP inbox's address as a secret first (Settings › Secrets).`);
                              }

                              return value.trim();
                          });

        if (next === this.config.muse[key]) {
            return "Unchanged.";
        }

        // Its Chrome on the old machine, or with the old proxy, stops (its profile stays); the next request starts it so.
        if ((key === "machine" || key === "proxy") && this.#muse !== undefined) {
            await this.#muse.signIns.cancelAll();
            await this.#muse.profiles.close([MUSE_PROVIDER]).catch((error: unknown) => this.#log(`muse: ${describe(error)}`));
        }

        this.config.setMuse({ [key]: next });

        return `muse.${key} is ${next ?? "none"}.`;
    }

    async museSignIn(user: User, session: number | undefined): Promise<string> {
        const muse = this.#requireMuse(user);

        if (session !== undefined && (!Number.isInteger(session) || session <= 0 || this.sessionMeta(session as unknown as ConversationId) === undefined)) {
            throw new HttpError(404, `There is no session ${session}: give the number of the session whose Browser panel shows the sign-in.`);
        }

        return muse.signIn(session);
    }

    async museSignInDone(user: User): Promise<string> {
        const state = await this.#requireMuse(user).signInDone();

        return state.signedIn ? "Muse is signed in: its sign-in tab closed, and the profile keeps it." : `Muse is not signed in yet: ${state.why} Its sign-in tab stays open.`;
    }

    async museStatus(user: User): Promise<string> {
        return this.#requireMuse(user).status();
    }

    /** Stop the relay now (it stops by itself when idle). */
    async museRelayStop(user: User): Promise<string> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        const spec = this.#museRelaySpec();

        if (spec === undefined) {
            throw new HttpError(409, "No relay is set: muse.relay, muse.relayMachine and muse.proxy.");
        }

        return this.#relayOfMuse().stop("asked");
    }

    /**
     * Attach a session's browser to a browser on a machine (`browser_attach`, PP-274): its DevTools on the machine's
     * 127.0.0.1, at `port`, or the port a DevToolsActivePort file there names (with neither, a default profile's: what
     * Chrome's `chrome://inspect/#remote-debugging` opt-in writes), reached through the app's ssh forward. Pi owns the
     * tabs it opens there (`tabs: "all"`: the open ones too). A browser that is not pi-phone's own on that machine (its
     * profile) waits for the owner's card (`ask`) first. Answers what Pi is told.
     */
    async attachBrowser(
        _cwd: string,
        session: number,
        options: { machine: string; port?: number; activePort?: string; label?: string; tabs?: "own" | "all" },
        ask: (request: { subject: string; reason: string }) => Promise<{ allow: boolean; by: string }>,
    ): Promise<string> {
        const machine = this.#browserMachine(options.machine);

        if (this.#attached.has(session)) {
            throw new HttpError(409, `This session's browser is attached to ${this.#attached.get(session)!.engine.label} already: detach it first (browser_detach).`);
        }

        if (options.port !== undefined && options.activePort !== undefined) {
            throw new HttpError(400, "Give the browser's DevTools port, or the path of its DevToolsActivePort file, not both.");
        }

        const access = this.#machineAccess(machine.id);
        let port = options.port;
        let profile: string | undefined;
        let path: string | undefined;

        if (options.port === undefined) {
            const read = await access.run(activePortScript(options.activePort), 30);

            if (read.code !== 0) {
                throw new HttpError(
                    404,
                    options.activePort === undefined
                        ? `No Chrome, Chromium, Edge or Brave on ${machine.name} has remote debugging on in its own profile: turn it on there at chrome://inspect/#remote-debugging, or give the port or DevToolsActivePort file of the browser to attach to.`
                        : read.code === 4
                          ? `There is no file ${options.activePort} on ${machine.name}.`
                          : `${options.activePort} on ${machine.name} names no DevTools port.`,
                );
            }

            port = Number(/^port (\d+)\s*$/m.exec(read.out)?.[1]);
            profile = /^dir (.+)$/m.exec(read.out)?.[1]?.trim();
            path = /^ws (\S+)\s*$/m.exec(read.out)?.[1];
        }

        if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
            throw new HttpError(400, "The DevTools port is a whole number from 1 to 65535.");
        }

        const place = `attach:${machine.id}:${port}`;
        const holder = [...this.#attached].find(([, each]) => each.place === place);

        if (holder !== undefined) {
            throw new HttpError(409, `Session ${holder[0]} is attached to that browser: only one session drives it at a time.`);
        }

        // Its 127.0.0.1 only: no other host can be named.
        const forward = await access.forward(port);
        let version: BrowserEndpoint;

        try {
            version = await connectBrowser(forward.port, path);
        } catch (error) {
            forward.close();

            throw new HttpError(
                502,
                `Nothing answers as a browser's DevTools on port ${port} of ${machine.name} (127.0.0.1): ${describe(error)}. If Chrome asked on ${machine.name} to allow remote debugging, allow it there and try again.`,
            );
        }

        const takeAll = options.tabs === "all";
        const open = (await version.cdp.send<{ targetInfos: { type: string }[] }>("Target.getTargets").catch(() => ({ targetInfos: [] }))).targetInfos.filter((each) => each.type === "page").length;

        let processSaid = "";

        if (profile === undefined) {
            processSaid = (await access.run(inspectScript(port, machine.platform === "windows"), 30).catch(() => ({ code: 1, out: "" }))).out;
            profile = profileFromInspect(processSaid);
        }

        const own = isOwnProfile(profile, access.home);
        const label = (options.label ?? "").trim().slice(0, 60) || version.browser;

        if (!own) {
            const answer = await ask({
                subject: [
                    `Attach Pi's browser to a browser on ${machine.name}`,
                    `Machine: ${machine.name}`,
                    `Port: ${port} (127.0.0.1 there, through the app's ssh)`,
                    `Browser: ${version.browser}${version.headless ? " (headless)" : ""}`,
                    `Profile: ${profile ?? (!processKnown(processSaid) ? "not known (the machine did not say which process listens there)" : "its default profile (no --user-data-dir)")}`,
                    `Tabs: ${takeAll ? `its ${open} open tab${open === 1 ? "" : "s"}, and those Pi opens` : `only those Pi opens there (in the background) and windows they open; its ${open} open tab${open === 1 ? " stays" : "s stay"} yours`}`,
                ].join("\n"),
                reason: `This browser carries its profile's sign-ins: Pi could act as you on every site it is signed in to. Detach leaves it running. Label: ${label}.`,
            });

            if (!answer.allow) {
                version.cdp.close();
                forward.close();

                return `${answer.by === "superseded" ? "The request was replaced" : `${answer.by} said no`}: Pi's browser is not attached.`;
            }
        }

        // pi-phone's own browser there (its profile, started with stealth's flags) gets stealth's identity too (PP-619); a
        // person's own browser keeps its window, identity and flags, and gets only Pi's quiet ways. The binary and the
        // facts, as the machine's engine kept them, say its family and what it shows a page.
        const kept = own ? (await access.run(`cat "$HOME/${BROWSER_DIR}/binary" 2>/dev/null; echo; echo "facts $(base64 <"$HOME/${FACTS_FILE}" 2>/dev/null | tr -d '\\n\\r')"; true`, 30)).out : "";
        const binary = kept.split("\n")[0]?.trim() ?? "";
        const facts = /^facts (\S+)\s*$/m.exec(kept)?.[1];
        // Facts kept that are not whole are none: the engine reads the browser itself (PP-619, Build #580).
        const keptFacts = facts === undefined ? undefined : factsOf(Buffer.from(facts, "base64").toString("utf8"));
        // Who owns which tab, by the browser's identity: a browser started again shares its restored tabs again.
        const engine = new AttachedEngine({
            own,
            stealth: {
                on: () => this.config.browserStealth,
                ...(binary === "" ? {} : { binary }),
                ...(keptFacts === undefined ? {} : { facts: keptFacts }),
            },
            log: (line) => this.#log(line),
            name: machine.name,
            home: access.home,
            writeFile: access.writeFile,
            forward,
            endpoint: version,
            remotePort: port,
            label,
            session,
            owners: this.#tabOwners,
            ownerKey: `attach:${machine.id}:${version.id}`,
        });
        const taken = takeAll ? await engine.takeOpen() : 0;
        const browser = this.#makeBrowser(engine, place, machine.name, session, label);

        this.#attached.set(session, { place, engine, machine: machine.id });
        this.#browsers.set(`${place}#${session}`, browser);
        this.#browserPlacesChanged();
        this.#log(`browser: session ${session} attached to ${engine.label} (port ${port})`);

        return `Pi's browser is attached to ${label} on ${machine.name} (port ${port}${profile === undefined ? "" : `, profile ${profile}`}${own ? ", pi-phone's own Chrome there" : ""}). ${
            takeAll ? `Its ${taken} open tab${taken === 1 ? " is" : "s are"} this session's, with those it opens.` : `This session sees only the tabs it opens there (browser_new_tab or browser_open; in the background) and windows their pages open; the ${open} tab${open === 1 ? "" : "s"} open there ${open === 1 ? "stays" : "stay"} the owner's.`
        } Every browser_* tool works there now; browser_detach lets go and leaves it running.`;
    }

    /** Let go of the browser a session attached to (`browser_detach`, the panel's Detach): it runs on, its tabs too. */
    async detachBrowser(session: number): Promise<string> {
        const attached = this.#attached.get(session);

        if (attached === undefined) {
            throw new HttpError(409, "This session's browser is not attached to another browser.");
        }

        const key = `${attached.place}#${session}`;

        await this.#browsers.get(key)?.detach();
        this.#browsers.delete(key);
        this.#attached.delete(session);
        attached.engine.release();
        this.#browserPlacesChanged();
        this.#log(`browser: session ${session} detached from ${attached.engine.label}`);

        // Through the relay (PP-636): the person's tabs are theirs again, and its host ends there with its token.
        if (attached.place === relayPlace(attached.machine)) {
            this.#relays.get(attached.machine)?.stop("Pi's browser let go");

            return `Pi's browser let go of ${attached.engine.label}: every tab there is the person's again, and the relay stopped. This session browses where it did before it attached.`;
        }

        return `Pi's browser let go of ${attached.engine.label}: it runs on, with its tabs. This session browses where it did before it attached.`;
    }

    /** The Chrome relay on a machine (PP-636): only while the setting browser.relay is on. */
    #relayMachine(wanted: string): BrowserMachineInfo {
        if (!this.config.browserRelay) {
            throw new HttpError(409, "The Chrome relay is off: the owner turns it on with the setting browser.relay (Settings › Pi's browser).");
        }

        return this.#browserMachine(wanted);
    }

    /** What the relay needs of a machine: its host started there (output as it comes), a port forwarded, its desktop. */
    #relayAccess(id: string): RelayAccess {
        const access = this.#machineAccess(id);
        const launch = access.launch;

        if (launch === undefined) {
            throw new HttpError(409, `pi-phone cannot start a program that keeps running on ${access.name}.`);
        }

        return {
            name: access.name,
            home: access.home,
            windows: this.#browserMachine(id).platform === "windows",
            run: access.run,
            writeFile: access.writeFile,
            forward: access.forward,
            launch,
        };
    }

    /** The relay's host on a machine: the one running, or started now (its extension may connect after). */
    async #relayHost(id: string): Promise<RelayHost> {
        const running = this.#relays.get(id);

        if (running !== undefined && !running.ended) {
            return running;
        }

        let starting = this.#relayStarts.get(id);

        if (starting === undefined) {
            // One just stopped lets go of its port there first (Disconnect, then Check connection).
            const previous = running?.exited ?? Promise.resolve();

            starting = Promise.race([previous, new Promise((resolve) => setTimeout(resolve, 5000))]).then(() => RelayHost.start(this.#relayAccess(id), (line) => this.#log(line)).then((host) => {
                this.#relays.set(id, host);
                host.onEnd = () => {
                    // A session driving it lets go: its tabs are the person's (they were, the relay is gone).
                    for (const [session, each] of this.#attached) {
                        if (each.place === relayPlace(id)) {
                            void this.detachBrowser(session).catch((error: unknown) => this.#log(`browser: detaching session ${session} from the relay: ${describe(error)}`));
                        }
                    }

                    this.#relayChanged(id);
                };
                const seen = () => {
                    const set = this.#relaySeen.get(id) ?? new Set<string>();

                    for (const each of host.extension.profiles ?? []) {
                        set.add(each.profile);
                    }

                    this.#relaySeen.set(id, set);
                };

                seen();
                host.cdp.on("Relay.extension", () => {
                    seen();
                    this.#relayChanged(id);
                });
                this.#relayChanged(id);

                return host;
            }));
            this.#relayStarts.set(id, starting);
            void starting.finally(() => this.#relayStarts.delete(id)).catch(() => {});
        }

        return starting;
    }

    /** The owner's tabs hear that a machine's relay changed (Settings › Machines › Chrome relay reads it again). */
    #relayChanged(id: string): void {
        for (const client of this.#clients) {
            if (client.user.role === "owner") {
                client.send("relay-changed", { machine: id });
            }
        }
    }

    /**
     * The Chrome relay on a machine (Settings › Machines › Chrome relay, browser_relay status): installed, where its
     * extension's folder is there, whether its host runs and the extension is connected, which session drives it, and the
     * newest commands of its audit.
     */
    relayStatus(wanted: string, auditLimit = 20): RelayStatus {
        const machine = this.#relayMachine(wanted);
        const installed = machine.relay;
        const host = this.#relays.get(machine.id);
        const driver = [...this.#attached].find(([, each]) => each.place === relayPlace(machine.id));

        return {
            machine: machine.name,
            platform: machine.platform ?? "",
            installed: installed ?? null,
            extensionFolder: installed === undefined ? null : extensionFolder(this.#machineAccess(machine.id).home, installed),
            running: host !== undefined && !host.ended,
            // The last host's audit stays after it ended (until the next starts).
            ...(host === undefined ? {} : host.ended ? { audit: host.audit(auditLimit) } : { port: host.port, startedAt: host.startedAt, extension: host.extension, audit: host.audit(auditLimit) }),
            session: driver?.[0] ?? null,
            ...(driver !== undefined && host?.profile !== undefined ? { profile: host.profile.label } : {}),
        };
    }

    /** browser_relay status: the relay's state, with each Chrome profile's tab in front while its host runs (PP-642). */
    async relayReport(wanted: string): Promise<string> {
        const status = this.relayStatus(wanted, 30);
        const host = this.#relays.get(this.#relayMachine(wanted).id);
        const fronts = host !== undefined && !host.ended && host.profilesKnown && (host.extension.profiles?.length ?? 0) > 0 ? await host.profiles() : undefined;

        return relayReport(status, fronts);
    }

    /** Start the relay's host on a machine and wait for the extension (Settings' Check connection, browser_relay connect). */
    async relayConnect(wanted: string): Promise<RelayStatus> {
        const machine = this.#relayMachine(wanted);
        const host = await this.#relayHost(machine.id);

        await host.extensionReady().catch((error: unknown) => {
            throw new HttpError(409, describe(error));
        });

        return this.relayStatus(machine.id);
    }

    /** Stop the relay on a machine (Settings' Disconnect, browser_relay disconnect): a session driving it lets go. */
    relayDisconnect(wanted: string): RelayStatus {
        const machine = this.#relayMachine(wanted);

        this.#relays.get(machine.id)?.stop("disconnected by the owner");

        return this.relayStatus(machine.id);
    }

    /** Open the extension's folder in the machine's file manager, in its desktop (Settings' Open folder). */
    async relayOpenFolder(wanted: string): Promise<string> {
        const status = this.relayStatus(wanted);
        const machine = this.#relayMachine(wanted);

        if (status.extensionFolder === null) {
            throw new HttpError(409, `The Chrome relay is not installed on ${machine.name}: install it there first (Settings › Machines › Install tools).`);
        }

        const { code } = await this.#machineAccess(machine.id).run(openFolderScript(status.extensionFolder, machine.platform ?? "linux", this.computerControl.prepareOf(machine.id)), 60);

        if (code !== 0) {
            throw new HttpError(
                409,
                code === 21
                    ? `Nobody is signed in to a desktop on ${machine.name}: sign in there, or open ${status.extensionFolder} yourself.`
                    : code === 7
                      ? `${machine.name} has no desktop display for pi-phone (the desktop setup line in Menu › Computer control): open ${status.extensionFolder} there yourself.`
                      : `Could not open the folder on ${machine.name} (exit ${code}): open ${status.extensionFolder} there yourself.`,
            );
        }

        return `The extension's folder is open on ${machine.name}: ${status.extensionFolder}.`;
    }

    /**
     * Attach a session's browser to the person's own Chrome on a machine through the Chrome relay (PP-636, browser_relay):
     * its host started there, pi-phone's extension connected from that Chrome, then the owner's card naming the tab in
     * front there (`tab: "active"`, the default) or none (`"none"`: only the tabs Pi opens there). Allowed, that tab and
     * the tabs Pi opens are this session's; the person's other tabs stay theirs. browser_detach lets go (and stops it).
     *
     * Chrome profiles (PP-642): each profile the extension is loaded in connects on its own. `profile` names one (its
     * name from the popup, or its id); with one connected, that one, as before; with several and none named, the card
     * asks the owner to choose, naming each with its tab in front. Profiles seen here before are waited for first.
     */
    async attachRelay(
        session: number,
        options: { machine: string; tab?: "active" | "none"; profile?: string },
        ask: (request: { subject: string; reason: string; form?: RelayProfileForm }) => Promise<ApprovalAnswer>,
    ): Promise<string> {
        const machine = this.#relayMachine(options.machine);
        const place = relayPlace(machine.id);

        if (this.#attached.has(session)) {
            throw new HttpError(409, `This session's browser is attached to ${this.#attached.get(session)!.engine.label} already: detach it first (browser_detach).`);
        }

        const holder = [...this.#attached].find(([, each]) => each.place === place);

        if (holder !== undefined) {
            throw new HttpError(409, `Session ${holder[0]} uses the Chrome relay on ${machine.name}: only one session drives it at a time.`);
        }

        // The Chrome profiles seen on this machine before this use (PP-642), read before its host adds those connecting now.
        const seen = [...(this.#relaySeen.get(machine.id) ?? [])];
        const host = await this.#relayHost(machine.id).catch((error: unknown) => {
            throw new HttpError(502, describe(error));
        });
        let extension: ExtensionState;

        try {
            extension = await host.extensionReady();
        } catch (error) {
            host.stop("the extension did not connect");

            throw new HttpError(409, describe(error));
        }

        if (!host.profilesKnown) {
            host.stop("its host predates Chrome profiles");

            throw new HttpError(
                409,
                `The Chrome relay on ${machine.name} is ${host.version || "older"}, from before Chrome profiles: update it to ${PROFILES_SINCE} or later (Settings › Machines › ${machine.name} › Install tools, or machine_tools update relay), then load its extension again in Chrome there (chrome://extensions, Reload).`,
            );
        }

        // The profiles seen here before connect too (each on its own time), then the one named, or the card's choice.
        if (options.profile !== undefined) {
            const named = options.profile;
            const found = () => findProfile(host.extension.profiles ?? [], named) !== undefined;
            const connected = () => new Set((host.extension.profiles ?? []).map((each) => each.profile));

            // The one named, or every profile seen before (then a moment for one not seen yet): a name that is none of
            // them does not wait the whole time.
            await host.waitFor(() => found() || (seen.length > 0 && seen.every((each) => connected().has(each))), EXTENSION_WAIT_MS);

            if (!found()) {
                await host.waitFor(found, 3000);
            }
        } else {
            // Each use waits a moment for a profile not seen yet: a choice the card does not offer is the wrong one.
            await host.profilesReady(seen, 32_000, 3000);
        }

        // Those that did not come are forgotten: the next use does not wait for them.
        this.#relaySeen.set(machine.id, new Set((host.extension.profiles ?? []).map((each) => each.profile)));

        const choices: ProfileChoice[] = await host.profiles();
        let chosen: ProfileChoice | undefined;

        if (options.profile !== undefined) {
            chosen = findProfile(choices, options.profile);

            if (chosen === undefined) {
                host.stop("the profile named is not connected");

                throw new HttpError(
                    409,
                    `No Chrome profile "${options.profile}" is connected on ${machine.name}; connected: ${choices.map((each) => `"${each.label}"`).join(", ") || "none"}. The person names a profile in the extension's popup (Profile name).`,
                );
            }
        } else if (choices.length === 1) {
            chosen = choices[0];
        }

        if (chosen === undefined && choices.length === 0) {
            host.stop("no profile connected");

            throw new HttpError(409, `pi-phone's Chrome extension is not connected from Chrome on ${machine.name}.`);
        }

        // Several connected, or one named: the card, the panel and the answer name the profile.
        const several = choices.length > 1 || options.profile !== undefined;
        const tabLine = (front: ProfileChoice["front"]) =>
            front === null
                ? options.tab === "none"
                    ? "Tabs: only those Pi opens there; yours stay yours"
                    : "Tabs: only those Pi opens there (the tab in front is no web page); yours stay yours"
                : `Tab: ${front.title.slice(0, 120) || "(untitled)"} — ${front.url.slice(0, 200)}, and those Pi opens there`;
        const reason = "This is your own Chrome with your sign-ins: Pi acts as you on the tab it gets. Chrome shows its debugging bar on a tab while Pi uses it; Cancel there, or Stop in the extension, takes it back.";
        const answer =
            chosen !== undefined
                ? await ask({
                      subject: [
                          `Let Pi's browser use your Chrome on ${machine.name}`,
                          `Machine: ${machine.name}`,
                          `Browser: ${chosen.browser ?? "Chrome"} (pi-phone's relay extension)`,
                          // The profile, so the owner sees which (one that connected late is not listed: Deny, and ask again).
                          ...(several || chosen.legacy !== true ? [`Profile: ${chosen.label}${choices.length > 1 ? ` (of ${choices.length} connected)` : ""}`] : []),
                          tabLine(options.tab === "none" ? null : chosen.front),
                      ].join("\n"),
                      reason,
                  })
                : await ask({
                      subject: [
                          `Let Pi's browser use your Chrome on ${machine.name}: choose the profile`,
                          `Machine: ${machine.name}`,
                          `Chrome profiles connected (${choices.length}):`,
                          ...choices.map((each, i) => `${i + 1}. ${profileLine(options.tab === "none" ? { ...each, front: undefined } : each)}`),
                          options.tab === "none" ? "Tabs: only those Pi opens there; yours stay yours" : "Tab: the chosen profile's tab in front, and those Pi opens there",
                      ].join("\n"),
                      reason,
                      form: {
                          type: "relay-profile",
                          machine: machine.id,
                          machineName: machine.name,
                          tab: options.tab ?? "active",
                          profiles: choices.map((each) => ({
                              id: each.profile,
                              label: each.label,
                              browser: each.browser ?? "Chrome",
                              stopped: each.stopped,
                              legacy: each.legacy === true,
                              front: options.tab === "none" || each.front === null ? null : { title: each.front.title.slice(0, 120), url: each.front.url.slice(0, 200) },
                          })),
                      },
                  });

        if (!answer.allow) {
            host.stop("the owner said no");

            return `${answer.by === "superseded" ? "The request was replaced" : `${answer.by} said no`}: Pi's browser does not use that Chrome.`;
        }

        chosen ??= choices.find((each) => each.profile === answer.values?.profile);

        if (chosen === undefined) {
            host.stop("no profile chosen");

            throw new HttpError(409, "The card's answer chose no Chrome profile that is connected.");
        }

        if (chosen.stopped) {
            host.stop("the profile chosen is stopped");

            throw new HttpError(409, `The person pressed Stop in pi-phone's relay in the Chrome profile "${chosen.label}" on ${machine.name}: Resume is in its popup there.`);
        }

        try {
            await host.select(chosen);
        } catch (error) {
            host.stop("the profile chosen went");

            throw new HttpError(409, `The Chrome profile "${chosen.label}" on ${machine.name} disconnected: ${describe(error)}`);
        }

        host.who = `session ${session}`;
        await host.cdp.send("Relay.who", { who: host.who });

        const front: { targetId?: string } = options.tab === "none" || chosen.front === null ? {} : { targetId: chosen.front.targetId };
        const ownerKey = `relay:${machine.id}:${chosen.profile}`;
        const access = this.#machineAccess(machine.id);

        if (front.targetId !== undefined) {
            await host.cdp.send("Relay.grant", { targetId: front.targetId });
            this.#tabOwners.set(ownerKey, front.targetId, session);
        }

        const label = several ? `Your Chrome (relay: ${chosen.label})` : `Your Chrome (relay)`;
        const engine = new RelayEngine(
            {
                own: false,
                stealth: { on: () => this.config.browserStealth },
                log: (line) => this.#log(line),
                name: machine.name,
                home: access.home,
                writeFile: access.writeFile,
                // The host keeps its forward: it ends with it.
                forward: { port: host.port, close: () => {} },
                endpoint: { cdp: host.cdp, id: chosen.profile, browser: chosen.browser ?? extension.browser ?? "Chrome", userAgent: chosen.userAgent ?? extension.userAgent ?? "", headless: false },
                remotePort: host.port,
                label,
                session,
                owners: this.#tabOwners,
                ownerKey,
            },
            host,
        );
        const browser = this.#makeBrowser(engine, place, machine.name, session, label);

        this.#attached.set(session, { place, engine, machine: machine.id });
        this.#browsers.set(`${place}#${session}`, browser);
        this.#browserPlacesChanged();
        this.#relayChanged(machine.id);
        this.#log(`browser: session ${session} uses the Chrome relay on ${machine.name}, profile ${chosen.label}${front.targetId === undefined ? "" : " (the tab in front, given)"}`);

        return `Pi's browser uses your Chrome on ${machine.name} through the relay${several ? `, in the profile "${chosen.label}"` : ""}. ${
            front.targetId === undefined ? "This session has only the tabs it opens there (browser_new_tab or browser_open)." : "This session has the tab that was in front there, and those it opens; the person's other tabs stay theirs."
        } Every browser_* tool works there now; browser_detach lets go and stops the relay.`;
    }

    /**
     * Send the boards of tabs that see the same their subagents: older code the whole, unless it is what it last got; a
     * tab that takes feeds (PP-728), what changed since what it has, made once for those that have the same.
     */
    #sendBoard(clients: readonly Client[], entries: SubagentEntry[]): void {
        const newer = clients.filter((client) => (client.protocol ?? 1) >= FEED_PROTOCOL);

        if (newer.length > 0) {
            sendFeed("subagents", newer, this.#snapshot(this.#boardSnaps, audienceOf(newer[0]!.user), { subagents: entries }));
        }

        for (const client of clients) {
            if ((client.protocol ?? 1) >= FEED_PROTOCOL) {
                continue;
            }

            const json = JSON.stringify(entries);

            if (json !== client.boardSent) {
                client.boardSent = json;
                client.send("subagents", entries);
            }
        }
    }

    /** A conversation's shared view, opened when no tab has it open. Hand it to `releaseRoom` when done with it. */
    async room(id: ConversationId): Promise<Room> {
        let pending = this.#rooms.get(id);

        if (pending === undefined) {
            pending = (async () => {
                const conversation = await this.harness.conversation(id, context);

                if (conversation === undefined) {
                    throw new HttpError(404, `Conversation ${String(id)} does not exist`);
                }

                const room = new Room(this, id);

                await room.open(conversation);

                return room;
            })();
            this.#rooms.set(id, pending);
            pending.catch(() => this.#rooms.delete(id));
        }

        return pending;
    }

    /** A conversation's shared view if it is open now; undefined otherwise, without opening it. */
    openRoom(id: ConversationId): Promise<Room> | undefined {
        return this.#rooms.get(id);
    }

    /** Close a room shortly after its last tab (or peek tile) left, unless one comes back first. */
    releaseRoom(room: Room): void {
        if (room.clients.size === 0 && room.peekers.size === 0 && room.talkers.size === 0) {
            room.closeLater(() => this.#rooms.delete(room.id));
        }
    }

    /** All signed-in models, with Pi's enabledModels scope marked for the picker. */
    async modelList() {
        // Pi settings are read from JSON; the SDK expects an array of strings.
        const configured = this.settings.getEnabledModels();
        const patterns = Array.isArray(configured)
            ? configured.filter((pattern): pattern is string => typeof pattern === "string")
            : [];
        // The scope asks Pi which models are available, which reads its sign-ins: one that cannot be read leaves the
        // scope out, as in a picker without one, rather than failing `hello` and with it every tab.
        const { scopedModels } =
            patterns.length > 0
                ? await resolveModelScopeWithDiagnostics(patterns, this.models).catch(() => ({
                      scopedModels: [],
                  }))
                : { scopedModels: [] };

        // A role's allow list (PP-22): only its models are offered.
        return modelList(this.models, this.signInNeeded, scopedModels, (provider) => this.accountLabel(provider)).filter((model) => this.policy.modelAllowed(model.provider, model.id));
    }

    /**
     * Which account a provider's models are of, for the menus: an account's name; "Default" for the original of a
     * provider that has more accounts; none otherwise.
     */
    accountLabel(provider: string): string | undefined {
        const account = this.accounts.get(provider);
        // A team account's (PP-69): "Team Work".
        const team = this.teamAccounts.label(provider);

        if (team !== undefined) {
            return team;
        }

        if (account !== undefined) {
            return account.name;
        }

        return this.accounts.list().some((each) => each.provider === provider) ? "Default" : undefined;
    }

    /**
     * A provider's accounts registered here, signed in or not: the original first, then each more account with its name
     * (`accounts.ts`). What uses one asks for its sign-in when it runs.
     */
    accountsOf(base: string): AccountChoice[] {
        return [
            { id: base },
            ...this.accounts
                .list()
                .filter((account) => account.provider === base && this.models.getProvider(account.id) !== undefined)
                .map((account) => ({ id: account.id, name: account.name })),
        ];
    }

    /** A provider's accounts signed in now, the original first when it is. */
    signedInAccounts(base: string): AccountChoice[] {
        return this.accountsOf(base).filter((account) => this.models.getProvider(account.id) !== undefined && this.models.hasConfiguredAuth(account.id));
    }

    /**
     * A ChatGPT (Codex) account's token and its ChatGPT account id, as audio, images and voice send them: the original's
     * (`openai-codex`) or one more account's (`openai-codex~<slug>`), never another's; undefined when it is not signed in.
     */
    async codexAuth(account: string = CODEX_PROVIDER): Promise<{ token: string; account?: string } | undefined> {
        if (!isAccountOf(account, CODEX_PROVIDER) || this.models.getProvider(account) === undefined) {
            return undefined;
        }

        const token = (await this.models.getAuth(account))?.auth.apiKey;

        return token === undefined || token === "" ? undefined : { token, ...withAccount(token) };
    }

    async hello(user: User) {
        return {
            user: {
                id: user.id,
                name: user.name,
                role: user.role,
                ...(user.sessions === undefined ? {} : { sessions: user.sessions.map(Number) }),
                // The app's language for them (PP-81): "auto" follows their browser.
                language: user.language ?? "auto",
                // The first-run welcome (PP-234): "show" until they finish or skip it. Only for this pi-phone's owner (a
                // team member owns their own): the model and the phone's permissions are theirs to set.
                welcome: this.welcomeOf(user),
                // The language dictation listens for on all their devices, or "auto" for each device's own (PP-235).
                dictation: user.dictation ?? "auto",
                // Their appearance options that follow them on every device (PP-345).
                appearance: this.appearanceOf(user),
                // What the session list shows when the app opens (PP-346): last (each device's last view), all, or priority.
                listOpens: user.listOpens ?? "last",
                // Skills & commands kept on their rail (PP-467): the owner's.
                libraryOnRail: user.libraryOnRail === true,
                // The models they starred (PP-350): first in their model picker, and its Favorites filter.
                favoriteModels: user.favoriteModels ?? [],
                // A big release's card they have not seen yet (PP-235), or null.
                whatsNew: this.whatsNewFor(user) ?? null,
            },
            users: this.people(user),
            // Removed people's names, for what they wrote.
            former: this.config.former,
            models: await this.modelList(),
            // The plan limits known now (`usage-limits.ts`), without asking: the top bar's meter has them at once.
            usage: this.usageLimits.known(),
            server: {
                supervised: this.supervised,
                gateway: this.gateway,
                // What the person's role allows (PP-22): the page leaves out what it does not.
                policy: this.policy.get() ?? null,
                startedAt: this.startedAt,
                home: homedir(),
                defaultCwd: this.defaultCwd,
                // Connected machines (`machines.ts`): the folder picker offers them, and places on them show their names.
                // A team machine (PP-82) is marked so, with this person's own folder there, where the picker starts.
                machines: this.machines
                    .list()
                    .filter((machine) => machine.remote !== undefined)
                    .map((machine) => ({
                        id: machine.id,
                        name: machine.name,
                        home: machine.remote!.home,
                        // A new connection (its host key replaced, PP-509): what showed it failing looks again.
                        connectedAt: machine.connectedAt ?? 0,
                        ...(machine.team === undefined ? {} : { team: true, folder: machinePaths(machine.remote).join(machine.remote!.home, machine.team.folder) }),
                    })),
                extensions: this.loader.extensionNames(),
                // OfficeCLI runs here (`officecli.ts`): the Files viewer shows Word, Excel, and PowerPoint files.
                officecli: this.officecli.available(),
                // The browser modules this person's tabs load (`extension-ui.js`), each with the tools its module
                // installs: the only ones whose calls it may describe (`pocket.toolCall`).
                ui: this.#browserModules(user),
                // The commands this person may run: viewers none, guests the ones for conversations.
                extensionCommands: this.webs
                    .commands()
                    .filter(
                        (command) =>
                            user.role === "owner" ||
                            (user.role === "guest" && command.scope === "conversation"),
                    ),
                // Tells the web app this server has people chat and typing indicators.
                chat: true,
                // Manual refresh reloads shared model configuration and catalogs; only the owner may start it.
                refreshModels: user.role === "owner",
                // Tells the web app this server sends peek tiles (`POST /api/peeks`, `peek` events).
                peeks: true,
                // Conversations shown in cards (`POST /api/talks`, `talk` events; PP-712).
                talks: true,
                // This server's clock: peek tiles compare the browser's looks with when runs ended here.
                now: Date.now(),
                // Collaboration features: 2 adds roles, take turns, reactions, pins, notes, mentions, and push.
                collab: 2,
                reactions: REACTIONS,
                approvalRule: this.config.approvalRule,
                // How many messages and new sessions a session may send others in an hour (`session-control.ts`).
                sessionSendLimit: this.config.sessionSendLimit,
                // When sessions compact by themselves: a percentage, or "full" (`auto-compact.ts`).
                compactAt: this.config.compactAt,
                // compact_self, the compact reminder's share, and compacting before the cache expires (PP-473).
                selfCompact: this.config.selfCompact,
                // Total Recall (PP-651): its module on or off, and whether it reads what another provider saw.
                totalRecall: { on: this.totalRecall.enabled(), crossProvider: this.config.crossProviderRecall },
                // How a CI watch's report and an async interview's answers go while Pi works: steer or queue (PP-761).
                delivery: Object.fromEntries(DELIVERY_KINDS.map((kind) => [kind, this.config.delivery(kind)])),
                // How long every session's prompt cache lasts: short or long (PP-475, `cache-retention.ts`).
                cacheRetention: this.config.cacheRetention,
                // Whether the cache keeper warms a 5-minute cache while a tool runs (PP-209, `cache-keeper.ts`).
                cacheKeeper: this.config.cacheKeeper,
                cacheKeeperSubscriptions: this.config.cacheKeeperSubscriptions,
                // What of the wiki, secrets, and skills goes into every session's prompt (`context-policy.ts`).
                contextPolicy: resolveContextPolicy(this.config.contextPolicy, undefined),
                // How Pi calls its tools in every session: on, or only from codemode scripts (PP-379).
                codemodeMode: this.config.codemodeMode,
                // The progress board on the phone (PP-283): the notification's rows, the floating bubble, hidden when idle.
                progressBoard: this.config.progressBoard,
                // The model and thinking level subagents start on in every session (PP-281); a part absent: the session's own.
                subagentDefaults: this.config.subagentDefaults,
                // Days a subagent stays idle before it is retired, 0: never (PP-515).
                subagentRetireDays: this.config.subagentRetireDays,
                // The stall watch's minutes, 0: off (PP-583): when a stuck subagent's parent hears of it, and when its call stops.
                subagentStall: this.config.subagentStall,
                // Minutes idle before a session is captured into the wiki, or null (`para-capture.ts`).
                wikiCaptureMinutes: this.config.wikiCaptureMinutes,
                // The most hours a run waits for a provider's limit to clear; 0: it does not wait (`limit-gate.ts`).
                limitWaitHours: this.config.limitWaitHours,
                // Whether the phone hears of a wait of 10 minutes or more.
                limitNotice: this.config.limitNotice,
                // Whether the secrets' values are hidden in output (PP-657).
                redactSecrets: this.config.redactSecrets,
                // Stealth in Pi's browser for every session without its own (PP-665): the session menu's row says it.
                browserStealth: this.config.browserStealth,
                // Minutes a command may print nothing before it is stopped; 0: never (`deadline.ts`, PP-569).
                commandQuietMinutes: this.config.commandQuietMinutes,
                // What the phone's assistant sheet does (PP-146): the owner's, as only the owner uses the sheet.
                ...(user.role === "owner" ? { assistant: this.config.assistant } : {}),
                // Voice with the owner's ChatGPT sign-in (PP-185): its settings and what the last model check found.
                // `antigravity`: whether Settings › Dictation's Google Antigravity account is signed in, for its dictation
                // (PP-557). `accounts`: the ChatGPT and Antigravity accounts signed in, to pick from when there are more.
                ...(user.role === "owner"
                    ? {
                          voice: {
                              settings: this.config.voice,
                              check: this.config.voiceCheck ?? null,
                              voices: VOICES,
                              antigravity: this.models.getProvider(this.config.voice.agyAccount) !== undefined && this.models.hasConfiguredAuth(this.config.voice.agyAccount),
                              accounts: { codex: this.signedInAccounts(CODEX_PROVIDER), agy: this.signedInAccounts(AGY_PROVIDER) },
                          },
                      }
                    : {}),
                // Pi using a phone (PP-141): the owner's tabs show the session's live line, with Stop.
                phoneControl: user.role === "owner" ? this.phoneControl.view() : [],
                computerControl: user.role === "owner" ? this.computerControl.view() : [],
                // Where sessions browse when not where they work (PP-274): a machine chosen, a browser attached. The owner's.
                browserPlaces: user.role === "owner" ? this.browserPlaces() : {},
                // The machines a session may browse on (the panel's Browse on): connected ones, not the team's.
                browserMachines:
                    user.role === "owner"
                        ? this.browserMachines()
                              .filter((machine) => machine.connected && !this.machines.list().some((each) => each.id === machine.id && each.team !== undefined))
                              .map((machine) => ({ id: machine.id, name: machine.name }))
                        : [],
                // This server runs on a phone (the pi-phone app's), which Menu › Phone control is for.
                onPhone: process.platform === "android",
                // The model and thinking level new sessions start with, or null for the last one picked.
                defaultModel: this.config.defaultModel ?? null,
                // The theme and colors of browsers that have not chosen their own, or null for the app's own.
                themeDefault: this.config.themeDefault ?? null,
                // The design system Pi designs with unless asked otherwise (Menu › Design system), by its id, or null.
                designSystem: this.config.designSystem ?? null,
                // The image model image_generate uses (Menu › Images, PP-275), provider/model, or null for the default.
                imageModel: this.config.imageModel,
                // The model video_ask watches with (Menu › Videos, PP-297), or null for the default.
                videoAskModel: this.config.videoAskModel,
                // The model video_generate makes videos with (Menu › Videos, PP-298), or null for the default.
                videoModel: this.config.videoModel,
                // The models Pi may start subagents on besides their session's own: the owner's to see and change.
                ...(user.role === "owner"
                    ? { subagentModels: [...this.config.subagentModels] }
                    : {}),
            },
            // Read after the guard's wait, so a connecting device does not replace a live update with an older list.
            folderFavorites: await this.folderFavorites.list(user),
            // Their folder groups in the session list (PP-76), on every device.
            sessionGroups: await this.sessionGroups.list(user),
            // The artifacts they keep as pages on their rail (PP-370), and whether pages are on.
            keptPages: await this.keptPages.list(user),
            // Every theme folder, for Appearance and for the look this tab uses (`theme.js`).
            themes: this.themes.list(user.role === "owner"),
        };
    }

    #browserModules(user: User) {
        const modules = this.loader.list();
        const tools = new Map(
            modules.map((each) => [
                each.file.replace(/\.ts$/, ""),
                each.extensions.flatMap((extension) => extension.tools),
            ]),
        );
        // A drop-in's browser part reports what it added once it loads (PP-368, `extension_inspect`); every one reports
        // a failure.
        const dropIns = new Set(modules.filter((each) => each.source !== "built-in").map((each) => each.file.replace(/\.ts$/, "")));

        return this.webs
            .clients(user)
            .map((each) => ({ ...each, tools: tools.get(each.module) ?? [], ...(dropIns.has(each.module) ? { dropIn: true } : {}) }));
    }

    /** A tab's hello: what everyone gets, and the id of its own connection, which its peek lists name. */
    #helloFor(client: Client, hello: Awaited<ReturnType<PocketApp["hello"]>>) {
        return { ...hello, connection: client.connection };
    }

    /** Session lists change from outside their documents (a machine's branch came back): tabs get them again. */
    sessionsChanged(): void {
        this.#scheduleSessions();
    }

    /** A drop-in's own data, kept for each person (PP-706, `host.data`). */
    dataFor(module: string): DropInData {
        return this.#extensionData.of(module);
    }

    #scheduleSessions(): void {
        if (this.#sessionsTimer !== undefined) {
            return;
        }

        this.#sessionsTimer = setTimeout(() => {
            this.#sessionsTimer = undefined;
            countWork("list.beat");
            // Only the tabs that follow the list get it (PP-728): a hidden tab does not, and with none, and no drop-in that
            // listens nor a board open, the beat reads nothing.
            const followers = this.#listFollowers();
            const boards = [...this.#clients].filter((client) => client.board === true);
            const listening = this.sessionFeed.listening() > 0;

            if (followers.length === 0 && boards.length === 0 && !listening) {
                countWork("list.idle");
                // What it would tell of sessions just made is forgotten, as when nobody listens (PP-718).
                this.sessionFeed.changed([]);

                return;
            }

            let all: ReturnType<PocketApp["sessions"]> | undefined;
            const everyone = () => (all ??= this.sessions());
            let told: ReturnType<PocketApp["sessions"]> | undefined;
            // Tabs by who sees the same list: everyone who sees every session, or one person's own (a scoped list needs
            // its own projection, not just a filter over everyone's), each list worked out once a beat.
            const audiences = new Map<string, Client[]>();

            for (const client of followers) {
                const audience = audienceOf(client.user);

                audiences.set(audience, [...(audiences.get(audience) ?? []), client]);
            }

            for (const [audience, tabs] of audiences) {
                const rows = audience === "" ? everyone() : this.sessions(tabs[0]!.user);

                // The owner's list or everyone's has every session: drop-ins hear of those just made from it, read once.
                if (audience === "owner" || audience === "") {
                    told ??= rows;
                }

                const older = tabs.filter((client) => (client.protocol ?? 1) < FEED_PROTOCOL);
                const newer = tabs.filter((client) => (client.protocol ?? 1) >= FEED_PROTOCOL);

                if (older.length > 0) {
                    // Made JSON once a beat for every tab that gets it whole (PP-715), not again by each tab's stream.
                    const json = encodeEvent("sessions", rows);

                    for (const client of older) {
                        this.#sendSessions(client, rows, json);
                    }
                }

                if (newer.length > 0) {
                    sendFeed("sessions", newer, this.#snapshot(this.#listSnaps, audience, { sessions: rows }));
                }
            }

            if (boards.length > 0) {
                const board = this.subagents();
                const byAudience = new Map<string, Client[]>();

                for (const client of boards) {
                    const audience = audienceOf(client.user);

                    byAudience.set(audience, [...(byAudience.get(audience) ?? []), client]);
                }

                for (const tabs of byAudience.values()) {
                    const scope = tabs[0]!.user.sessions;

                    this.#sendBoard(tabs, scope === undefined ? board : board.filter((entry) => scope.includes(String(entry.id))));
                }
            }

            // Drop-ins that listen hear what changed for their person (PP-706), and the sessions just made (PP-718).
            this.sessionFeed.changed(listening ? (told ?? everyone()) : []);
        }, 400);
    }

    /** The feed of `audience` in `snapshots` now: the one it had when nothing changed, so tabs that have it get nothing. */
    #snapshot(snapshots: Map<string, FeedSnapshot>, audience: string, parts: Parameters<typeof snapshotOf>[0]): FeedSnapshot {
        const now = snapshotOf(parts, snapshots.get(audience));

        snapshots.set(audience, now);

        return now;
    }

    /** Whether the tab follows the feed `name` now (PP-728): holds its reference. Older code follows the list always. */
    #follows(client: Client, name: FeedName): boolean {
        return (name === "sessions" && (client.protocol ?? 1) < FEED_PROTOCOL) || this.references.holds(client).includes(feedRef(name));
    }

    /** The tabs that follow the session list now: those that hold it, and older code, which follows it always. */
    #listFollowers(): Client[] {
        const holding = new Set(this.references.holders(feedRef("sessions")));

        return [...this.#clients].filter((client) => (client.protocol ?? 1) < FEED_PROTOCOL || holding.has(client));
    }

    /**
     * Send one tab its session list now, as it connects or its rights change: whole to older code; as a feed to a tab
     * that follows it, what changed since what it has (the whole, the first time on a connection: or, `held`, only the
     * number when it named the snapshot it holds). A tab that does not follow it gets nothing.
     */
    #sessionsTo(client: Client, held = false, user = client.user): void {
        if ((client.protocol ?? 1) < FEED_PROTOCOL) {
            this.#sendSessions(client, this.sessions(user));

            return;
        }

        if (!this.#follows(client, "sessions")) {
            return;
        }

        // The list of its audience, as a beat works it out, and kept as the audience's newest: a tab that connects again
        // holding it gets only the number.
        const audience = audienceOf(user);
        const now = this.#snapshot(this.#listSnaps, audience, { sessions: audience === "" ? this.sessions() : this.sessions(user) });

        sendFeed("sessions", [client], now, held ? (each) => each.sessionsHeld === String(now.rev) : undefined);
    }

    /**
     * Running now for one person (PP-728): worked out once for all their tabs that follow it, each sent what changed
     * since what it has. One at a time per person: a beat asked meanwhile runs once after.
     */
    async #runningBeat(person: string): Promise<void> {
        if (this.#runningBusy.has(person)) {
            this.#runningAgain.add(person);

            return;
        }

        const following = () => this.references.holders(feedRef("running")).filter((client) => client.user.id === person && this.#clients.has(client));
        const user = this.config.userById(person);

        if (user === undefined || following().length === 0) {
            return;
        }

        this.#runningBusy.add(person);

        try {
            countWork("running.beat");
            const board = await runningBoard(this, user);
            const tabs = following();

            if (tabs.length > 0) {
                sendFeed("running", tabs, this.#snapshot(this.#runningSnaps, person, { sessions: board.sessions, schedules: board.schedules, jobs: board.jobs }));
            }
        } catch (error) {
            this.#log(`Running now for ${user.name} failed: ${describe(error)}`);
        } finally {
            this.#runningBusy.delete(person);

            if (this.#runningAgain.delete(person)) {
                void this.#runningBeat(person);
            }
        }
    }

    /**
     * Send a tab its session list, unless it is what the tab last got: the list is large, and changes come often. A tab
     * that connects holding the list as it is (`sessionsHeld`, PP-491) gets null: each session it opens is a new stream.
     */
    #sendSessions(
        client: Client,
        sessions: ReturnType<PocketApp["sessions"]>,
        json = encodeEvent("sessions", sessions),
    ): void {
        if (json === client.sessionsSent) {
            countWork("list.same");

            return;
        }

        const held = client.sessionsSent === undefined && client.sessionsHeld !== undefined && client.sessionsHeld === listHash(json);

        client.sessionsSent = json;
        countWork("send:sessions");
        // The list made JSON once a beat for every tab that gets it (PP-715), not again by each tab's stream.
        client.send("sessions", held ? null : sessions, held ? undefined : json);
    }

    /** The session list, with who is in each session and its newest chat message. Scoped people see only theirs. */
    /**
     * The call each session waits on, by session: the oldest one waiting there or in a subagent of it, cut short (the list
     * goes to every tab), and how many wait. Priority's Needs you answers it in its row (PP-346).
     */
    #oldestAsks(): Map<string, SessionAsk> {
        const asks = new Map<string, SessionAsk>();

        for (const request of this.approvals.all()) {
            const session = String(this.rootOf(request.conversationId));
            const kept = asks.get(session);

            if (kept !== undefined && kept.at <= request.createdAt) {
                kept.count++;

                continue;
            }

            asks.set(session, {
                id: request.id,
                conversationId: Number(request.conversationId),
                tool: request.tool,
                subject: request.subject.slice(0, ASK_SUBJECT),
                reason: request.reason.slice(0, ASK_REASON),
                ...(request.requestedBy === undefined ? {} : { requestedBy: request.requestedBy }),
                ...(request.allowedBy === undefined ? {} : { allowedBy: request.allowedBy }),
                // A card for several people (PP-729) is answered on its card, which says whom it asks.
                ...(request.form === undefined && request.audience === undefined ? {} : { form: true as const }),
                ...(request.step === undefined ? {} : { step: request.step }),
                at: request.createdAt,
                count: (kept?.count ?? 0) + 1,
            });
        }

        return asks;
    }

    sessions(user?: User) {
        countWork("list.read");
        const waiting = new Set(
            this.approvals.all().map((approval) => String(this.rootOf(approval.conversationId))),
        );
        // A decision Pi asks on a card (PP-284): the list says "Pi asks you" with its title.
        const asks = new Map<string, string>();

        for (const approval of this.approvals.all()) {
            if (approval.form?.type === "interview" && !asks.has(String(this.rootOf(approval.conversationId)))) {
                asks.set(String(this.rootOf(approval.conversationId)), approval.form.title);
            }
        }

        const people = new Map<string, Map<string, string>>();
        const subagents = this.#subagentsBySession();
        const agentsAt = this.#subagentActivity();
        const oldest = this.#oldestAsks();
        // What each session's commands left running (PP-704): how many, and the ports they listen on.
        const left = this.background.counts();
        // The sessions in a wait for a provider's limit, their subagents' included: when the next request goes out.
        const limited = new Map<string, number>();

        for (const wait of this.limits.waits()) {
            const session = String(this.rootOf(wait.conversationId as unknown as ConversationId));

            limited.set(session, Math.min(limited.get(session) ?? Infinity, wait.view.until));
        }

        // Who is in each session matters only while two people or more are here: a row shows someone else there. Alone,
        // the list stays the same as you open sessions, and a new connection that holds it gets none again (PP-491).
        const together = new Set([...this.#clients].map((client) => client.user.id)).size >= 2;

        for (const client of this.#clients) {
            if (client.conversationId === undefined || !together) {
                continue;
            }

            const key = String(client.conversationId);
            const here = people.get(key) ?? new Map<string, string>();

            here.set(client.user.id, client.user.name);
            people.set(key, here);
        }

        return Object.entries(this.#sessions)
            .filter(
                ([id, meta]) =>
                    // PiP is not a session people pick: it shows in its own panel (`pip.ts`).
                    meta.pip === undefined &&
                    (user?.sessions === undefined || user.sessions.includes(id)),
            )
            .map(([id, meta]) => {
                countWork("list.rows");
                const model = this.#agents.get(Number(id) as unknown as ConversationId)?.model;
                const busy = this.#busy.has(Number(id) as unknown as ConversationId);
                const busySince = this.#busySince.get(Number(id) as unknown as ConversationId);
                // What its folder has checked out, for the list's third line: the HEAD file here, git's last word on a machine.
                const head = meta.archived === true ? undefined : this.workspace.head(Number(id) as unknown as ConversationId, 10 * 60_000);
                const branch = head === undefined ? undefined : "branch" in head ? head.branch : head.detached.slice(0, 7);
                // On a machine removed, or a team machine no longer shared (PP-581): the list says so.
                const machineId = isRemote(meta.cwd) ? parsePlace(meta.cwd).machineId : undefined;
                const machineGone = machineId !== undefined && this.machines.find(machineId) === undefined;
                const here = [...(people.get(id) ?? new Map<string, string>())].map(
                    ([userId, name]) => ({ id: userId, name }),
                );
                const chat = this.#lastChat.get(id);
                const endedAt = this.#endedAt.get(Number(id) as unknown as ConversationId);
                const counts = countSubagents(subagents.get(id) ?? []);
                const agentsAtHere = agentsAt.get(id);
                const failure = this.#failed.get(Number(id) as unknown as ConversationId);
                const failedAgents = failedSubagents(subagents.get(id) ?? []);
                const ask = oldest.get(id);
                // Which of Pi's sessions it continues is the owner's to know (the Pi sessions sheet), not the list's.
                const { fromPi: _fromPi, piLink, linkedFrom, ...shown } = meta;
                // Linking does not share the origin: do not leak its id to someone who only sees the new chat.
                const origin =
                    linkedFrom === undefined ? undefined : this.#sessions[String(linkedFrom.id)];
                const visibleOrigin =
                    origin !== undefined &&
                    origin.pip === undefined &&
                    (user === undefined ||
                        this.canSee(user, linkedFrom!.id as unknown as ConversationId));

                const linkage: { linkedFrom?: SessionMeta["linkedFrom"]; linkedOrigin?: true } =
                    linkedFrom === undefined
                        ? {}
                        : visibleOrigin
                          ? { linkedFrom }
                          : { linkedOrigin: true };

                return {
                    id: Number(id),
                    ...shown,
                    ...linkage,
                    // Gone to Pi on a machine (`pi-handoff.ts`): the owner's to know, so the session can check on it.
                    ...(piLink !== undefined && user?.role === "owner" ? { inPi: piLink.machineId } : {}),
                    busy,
                    ...(busy && busySince !== undefined ? { busySince } : {}),
                    ...(branch === undefined ? {} : { branch }),
                    ...(machineGone ? { machineGone: true } : {}),
                    waiting: waiting.has(id),
                    ...(asks.has(id) ? { asks: asks.get(id)! } : {}),
                    ...(limited.has(id) ? { limited: limited.get(id)! } : {}),
                    ...(endedAt === undefined ? {} : { endedAt }),
                    ...(failure === undefined ? {} : { failed: true, failure }),
                    ...(failedAgents.length === 0 ? {} : { failedAgents }),
                    ...(ask === undefined ? {} : { approval: ask }),
                    ...(model === undefined ? {} : { model: model.modelId }),
                    ...(here.length === 0 ? {} : { people: here }),
                    ...(chat === undefined ? {} : { chatAt: chat.at, chatBy: chat.userId }),
                    // With `at`, the newest activity of its subagents at work (PP-753), which the row shows as its time.
                    ...(counts === undefined ? {} : { subagents: agentsAtHere === undefined ? counts : { ...counts, at: agentsAtHere } }),
                    ...(left.has(Number(id)) ? { processes: left.get(Number(id))! } : {}),
                };
            })
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /**
     * The model a subagent runs on, for its row in the subagents bar and on the board, and whether it is another model
     * than its parent's; none before its agent is known (PP-492, from pi-pocket 0.28.0).
     */
    subagentModel(id: ConversationId): SubagentModel | undefined {
        const agent = this.#agents.get(id);
        const ref = agent?.model;

        if (ref === undefined) {
            return undefined;
        }

        const parent = this.#parents.get(id);
        const theirs = parent === undefined ? undefined : this.#agents.get(parent)?.model;

        return {
            name: this.models.getModel(ref.provider, ref.modelId)?.name ?? ref.modelId,
            ...(agent?.thinkingLevel === undefined ? {} : { thinking: agent.thinkingLevel }),
            ...(theirs !== undefined && (theirs.provider !== ref.provider || theirs.modelId !== ref.modelId) ? { other: true as const } : {}),
        };
    }

    isBusy(id: ConversationId): boolean {
        return this.#busy.has(id);
    }

    /** The conversations with a run going. */
    busyConversations(): ConversationId[] {
        return [...this.#busy];
    }

    /** The catalogue entry of a session; undefined for subagents and other conversations. */
    sessionMeta(id: ConversationId): SessionMeta | undefined {
        return this.#sessions[String(id)];
    }

    /** Every session's catalogue entry, PiP's included, by id. */
    sessionCatalogue(): Readonly<Record<string, SessionMeta>> {
        return this.#sessions;
    }

    /** When a session's last run ended, since this server started. */
    endedAt(id: ConversationId): number | undefined {
        return this.#endedAt.get(id);
    }

    async conversationTitle(id: ConversationId): Promise<string> {
        const meta = this.#sessions[String(id)];

        if (meta !== undefined) {
            return meta.title ?? "New session";
        }

        return `Conversation ${String(id)}`;
    }

    /** Where a session was forked from; a subagent (PP-697) with its name and the session it is of. */
    #forkSource(from: { id: number; entryId?: number }): { id: number; entryId?: number; subagent?: string; session?: number } {
        const id = from.id as unknown as ConversationId;
        const parent = this.sessionMeta(id) === undefined ? this.parentOf(id) : undefined;
        const name = parent === undefined ? undefined : this.subagentsOf(parent).findLast((each) => each.conversationId === id)?.name;

        return name === undefined ? from : { ...from, subagent: name, session: Number(this.rootOf(id)) };
    }

    conversationInfo(room: Room) {
        const meta = this.#sessions[String(room.id)];
        const agent = (room.value?.docs["pi.agent"] ?? {}) as AgentState;
        const forkedFrom = meta?.forkedFrom;
        const root = this.rootOf(room.id);
        const subagent = meta === undefined && room.parent !== undefined;
        // A subagent shows what it cost itself (PP-339): the session's spend and limit are on the session.
        const budget = subagent ? undefined : this.#sessions[String(root)]?.budget;

        return {
            id: room.id,
            kind:
                meta === undefined
                    ? room.parent === undefined
                        ? "conversation"
                        : "subagent"
                    : "session",
            title:
                meta?.title ??
                room.subagentName ??
                (meta === undefined ? `Conversation ${String(room.id)}` : "New session"),
            cwd: agent.cwd ?? meta?.cwd ?? this.defaultCwd,
            archived: meta?.archived === true,
            // PiP's own conversation, opened as a page: some session things (a PR to watch) are not for it.
            ...(meta?.pip === undefined ? {} : { pip: true }),
            ...(room.parent === undefined ? {} : { parent: room.parent }),
            ...(room.subagentName === undefined ? {} : { subagentName: room.subagentName }),
            // Each browser finds the source's title in its own session list, so only people who can open it get a link.
            ...(forkedFrom === undefined ? {} : { forkedFrom: this.#forkSource(forkedFrom) }),
            // The session's spend with its subagents', and its limit, with what counts against it.
            spend: {
                spent: subagent
                    ? this.spend.conversationSpent(room.id)
                    : budget === undefined
                      ? this.spend.sessionSpent(root)
                      : this.spend.budgetSpent(root),
                ...(budget === undefined ? {} : { budget }),
            },
            ...(meta?.worktree === undefined
                ? {}
                : { worktree: { branch: meta.worktree.branch, source: meta.worktree.source } }),
            // Its own limit on messages to other sessions (`session-control.ts`); absent, the setting for all.
            ...(meta?.sendLimit === undefined ? {} : { sendLimit: meta.sendLimit }),
            // Its own choice of hiding the secrets' values in output (PP-657); absent, the setting for all.
            ...(meta?.redactSecrets === undefined ? {} : { redactSecrets: meta.redactSecrets }),
            // Its own stealth in Pi's browser (PP-665); absent, the setting for all.
            ...(meta?.browserStealth === undefined ? {} : { browserStealth: meta.browserStealth }),
            // Its own auto-compact (`auto-compact.ts`); absent, the setting for all.
            ...(meta?.compactAt === undefined ? {} : { compactAt: meta.compactAt }),
            // Its own prompt cache (`cache-retention.ts`); absent, the setting for all.
            ...(meta?.cacheRetention === undefined ? {} : { cacheRetention: meta.cacheRetention }),
            // Its own choices of what goes into its prompt (`context-policy.ts`); absent, the setting for all.
            ...(meta?.contextPolicy === undefined ? {} : { contextPolicy: meta.contextPolicy }),
            // Its own subagents' model and thinking (PP-281); absent, the setting for all.
            ...(meta?.subagentDefaults === undefined ? {} : { subagentDefaults: meta.subagentDefaults }),
            // Who thinks in its voice calls (`voice.ts`); absent, Settings › Voice's mode.
            ...(meta?.voiceMode === undefined ? {} : { voiceMode: meta.voiceMode }),
            // Whether a fork could get a worktree of its own.
            ...(meta === undefined
                ? {}
                : { inRepository: this.workspace.inRepository(agent.cwd ?? meta.cwd) }),
        };
    }

    /** What a conversation runs with: its model, thinking level, folder, and instructions. */
    async agentState(id: ConversationId): Promise<AgentState | undefined> {
        return (
            this.#agents.get(id) ??
            ((await this.harness.snapshot(AgentDoc, id, context)) as AgentState | undefined)
        );
    }

    /**
     * A conversation's prompt sections as its next request renders them, in order, each as the request sends it (tagged
     * unless the section says not): what the System prompt editor starts from (PP-560). Rendered as Pi Durable renders
     * them, with what the transcript shows now; a section that fails is left out.
     */
    async promptSections(id: ConversationId): Promise<{ key: string; text: string }[]> {
        const conversation = await this.conversation(id);
        const agent = await conversation.agent(context);
        const view = await conversation.context(context);
        const shown = Object.fromEntries(
            Object.entries(getCurrentSystemMessage(view.messages)?.sections ?? {}).flatMap(([key, text]) => (text === null ? [] : [[key, text]])),
        );
        const input = { conversationId: id, agent, env: this.#wrapped(id, agent.cwd ?? this.defaultCwd), shown, read: this.harness };
        const rendered: { key: string; text: string }[] = [];

        for (const section of agent.sections) {
            let text: string | undefined;

            try {
                text = await section.render(input, context);
            } catch (error) {
                this.notice("warning", `The ${section.key} section did not render: ${describe(error)}`);
                continue;
            }

            if (text !== undefined) {
                rendered.push({ key: section.key, text: section.tag === false ? text : `<${section.key}>\n${text}\n</${section.key}>` });
            }
        }

        return rendered;
    }

    /**
     * Sessions, subagents and settings kept on a Google Antigravity model's old id (`model-upgrade.ts`: one per effort,
     * `gemini-4-carbon-medium`) moved to its family at that effort's thinking level, and kept so: every conversation's
     * after the app opens and after each model refresh, `only`'s before a message to it is sent. One whose account's
     * catalog has no such family stays as it is.
     */
    async upgradeModels(only?: ConversationId): Promise<void> {
        for (const id of only === undefined ? [...this.#agents.keys()] : [only]) {
            const ref = (await this.agentState(id))?.model;
            const upgraded = ref === undefined ? undefined : upgradedModel(this.models, ref.provider, ref.modelId);

            if (ref !== undefined && upgraded !== undefined) {
                await (await this.conversation(id)).configure({ model: { provider: ref.provider, modelId: upgraded.modelId }, thinkingLevel: upgraded.thinkingLevel }, context);
                // As the commit's observer will: what reads it next (the message being sent) finds the family.
                this.#agents.set(id, (await this.harness.snapshot(AgentDoc, id, context)) as AgentState);
                this.log(`model of ${String(id)}: ${ref.provider}/${ref.modelId} is ${upgraded.modelId} at ${upgraded.thinkingLevel} now`);
            }
        }

        if (only === undefined) {
            await this.#upgradeSettings();
        }
    }

    /** The settings that name a model (`upgradeModels`): the defaults, subagents', favorites and the wiki's capture model. */
    async #upgradeSettings(): Promise<void> {
        const changed: string[] = [];
        const choice = (was: ModelChoice | undefined, name: string): ModelChoice | undefined => {
            const upgraded = was === undefined ? undefined : upgradedModel(this.models, was.provider, was.modelId);

            if (was === undefined || upgraded === undefined) {
                return was;
            }

            changed.push(`${name} ${was.provider}/${was.modelId}`);

            return { ...was, modelId: upgraded.modelId, thinkingLevel: upgraded.thinkingLevel };
        };
        const specs = (was: readonly string[], name: string): string[] | undefined => {
            const now = [...new Set(was.map((spec) => upgradedSpec(this.models, spec).spec))];

            return now.length === was.length && now.every((spec, index) => spec === was[index]) ? undefined : (changed.push(name), now);
        };
        const defaultModel = choice(this.config.defaultModel, "models.default");
        const lastModel = choice(this.config.lastModel, "the last model picked");
        const allowed = specs(this.config.subagentModels, "models.subagents");
        const subagents = this.config.subagentDefaults.model === undefined ? undefined : upgradedSpec(this.models, this.config.subagentDefaults.model);

        if (defaultModel !== this.config.defaultModel) {
            this.config.defaultModel = defaultModel;
        }

        if (lastModel !== this.config.lastModel) {
            this.config.lastModel = lastModel;
        }

        if (allowed !== undefined) {
            this.config.subagentModels = allowed;
        }

        if (subagents?.thinkingLevel !== undefined) {
            this.config.setSubagentDefault("model", subagents.spec);
            this.config.setSubagentDefault("thinking", subagents.thinkingLevel);
            changed.push("subagents.model");
        }

        for (const user of this.config.users) {
            const favorites = specs(user.favoriteModels ?? [], `${user.name}'s favorite models`);

            if (favorites !== undefined) {
                this.config.updateUser(user.id, { favoriteModels: favorites });
            }
        }

        // Each session's own subagent model (`subagents.sessionModel`).
        const sessions = Object.entries(this.#sessions).filter(([, meta]) => meta.subagentDefaults?.model !== undefined && upgradedSpec(this.models, meta.subagentDefaults.model).thinkingLevel !== undefined);

        if (sessions.length > 0) {
            await this.harness.commit(async (tx) => {
                for (const [key] of sessions) {
                    const meta = (await tx.doc(SessionsDoc)).items[key];
                    const upgraded = meta?.subagentDefaults?.model === undefined ? undefined : upgradedSpec(this.models, meta.subagentDefaults.model);

                    if (meta !== undefined && upgraded?.thinkingLevel !== undefined) {
                        meta.subagentDefaults = { ...meta.subagentDefaults, model: upgraded.spec, thinking: upgraded.thinkingLevel };
                    }
                }
            }, context);
            changed.push(`subagents.sessionModel of ${sessions.length} session(s)`);
        }

        const capture = (await this.para.settings()).captureModel;
        const upgradedCapture = capture === "auto" ? undefined : upgradedSpec(this.models, capture);

        if (upgradedCapture?.thinkingLevel !== undefined) {
            await this.para.updateSettings({ captureModel: upgradedCapture.spec });
            changed.push("wiki.captureModel");
        }

        if (changed.length > 0) {
            this.log(`models: old Google Antigravity ids moved to their families in ${changed.join(", ")}`);
            await this.#refreshClients();
        }
    }

    /** A conversation's handle; 404 when it does not exist. */
    async conversation(id: ConversationId): Promise<Conversation> {
        const conversation = await this.harness.conversation(id, context);

        if (conversation === undefined) {
            throw new HttpError(404, `Conversation ${String(id)} does not exist`);
        }

        return conversation;
    }

    /**
     * Why this person may not allow a call, or undefined when they may. With the "others" rule, a guest cannot allow a
     * call their own message led to; the owner always can. Denying is open to anyone who can steer.
     */
    cannotAllow(user: User, request: ApprovalRequest): string | undefined {
        if (user.role === "viewer") {
            return "You can view this session but not steer Pi.";
        }

        // What someone asked for who can no longer steer here goes on for nobody (PP-577 S4, from pi-pocket 3c74dadb).
        if (request.requestedBy !== undefined && !this.canSteer(request.requestedBy, request.conversationId)) {
            return "Whoever asked for this can no longer steer here, so it cannot be allowed.";
        }

        // A card for several people (PP-729): the people it asks answer it, each once, and nobody else.
        if (request.audience !== undefined) {
            return request.audience.people.includes(user.id)
                ? undefined
                : `This card asks ${request.audience.people.map((each) => this.config.userById(each)?.name ?? "someone no longer here").join(", ")}.`;
        }

        // An ask (`host.ask`) is answered by the person Pi works for: what it asks for is theirs. With nobody known, the
        // owner answers it. Anyone who can steer can decline it (pi-pocket 0.22.0).
        if (request.form?.type === "ask") {
            const answerer = request.requestedBy ?? this.config.users.find((each) => each.role === "owner")?.id;

            return answerer === user.id ? undefined : "Only the person Pi works for here can answer this.";
        }

        // A call one person must allow (Pi resumes their pause, PP-574): theirs or the owner's, before the rules below.
        if (request.allowedBy !== undefined) {
            if (user.id === request.allowedBy || user.role === "owner") {
                return undefined;
            }

            const name = this.config.userById(request.allowedBy)?.name;

            return name === undefined ? "Only the owner can allow this." : `Only ${name} or the owner can allow this.`;
        }

        // Removing sessions for good is the owner's (PP-573), whoever else may allow calls.
        if (request.tool === "session_remove" && user.role !== "owner") {
            return "Only the owner removes sessions for good.";
        }

        // In a session shared through the team server, only its owner allows calls (PP-57).
        if (user.team === true) {
            return "Waiting for the owner: in a shared session only they allow Pi's calls.";
        }

        if (this.config.approvalRule !== "others" || user.role === "owner") {
            return undefined;
        }

        // Not knowing who asked is not knowing that it was someone else.
        if (request.requestedBy === undefined) {
            return "Nobody is known to have asked for this call, so only the owner can allow it.";
        }

        return request.requestedBy === user.id
            ? "Someone else has to allow a call that your message led to."
            : undefined;
    }

    /**
     * Answer `secret_request`'s card: the value goes into Settings > Secrets, never into the conversation, and the call
     * goes on. The owner's alone: secrets are theirs.
     */
    async answerSecretRequest(id: string, value: unknown, user: User, step?: number): Promise<boolean> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner keeps secrets.");
        }

        const request = this.#cardAt(id, step, user);

        if (request?.form?.type !== "secret") {
            return false;
        }

        const form = request.form;

        return this.#holding(id, step, user, (hold) => {
            const known = this.secrets.get(form.name);

            try {
                this.secrets.set(form.name, {
                    value,
                    ...(known === undefined ? { description: form.description.slice(0, 300) } : {}),
                });
            } catch (error) {
                throw new HttpError(400, error instanceof Error ? error.message : String(error));
            }

            return this.answerApproval(id, true, user, true, undefined, { step, hold });
        });
    }

    /**
     * The card `id` as the tab that answers saw it, at `step` (PP-729): undefined when `user` knows of no such card, a
     * 409 that says why when its step is gone.
     */
    #cardAt(id: string, step: number | undefined, user: User): ApprovalRequest | undefined {
        return this.approvals.waiting(id, step, (request) => this.canSee(user, request.conversationId));
    }

    /**
     * Run the work of `user`'s answer to card `id` (a secret kept, a sign-in typed into a page) holding its step, so a
     * second answer meanwhile (another tab, another person) is refused and the work runs once (PP-729). A failure lets
     * the card be answered again.
     */
    async #holding<T>(id: string, step: number | undefined, user: User, work: (hold: StepHold) => Promise<T>): Promise<T> {
        const hold = this.approvals.hold(id, step, user.name);

        try {
            return await work(hold);
        } finally {
            hold.release();
        }
    }

    /**
     * Answer an extension's question (`host.ask`): what the person typed, each field filled in, goes to the extension that
     * asked, never into the conversation or the request tabs see. The person Pi works for answers it (`cannotAllow`).
     */
    async answerAsk(id: string, values: unknown, user: User, step?: number): Promise<boolean> {
        const request = this.#cardAt(id, step, user);

        if (request?.form?.type !== "ask") {
            return false;
        }

        return this.answerApproval(id, true, user, true, checkValues(request.form.fields, values), { step });
    }

    /**
     * Answer one of Pi's browser's cards (`extensions/browser.ts`): what the owner typed (or a sign-in kept in Secrets)
     * goes into the page's fields, never into the conversation, and the call goes on; "do" cards answer done or not.
     * A sign-in kept with Remember is saved in Secrets, asking before any use outside the browser. The owner's.
     */
    async answerBrowserAsk(
        id: string,
        body: { values?: unknown; remember?: unknown; useSaved?: unknown; done?: unknown },
        user: User,
        step?: number,
    ): Promise<boolean> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner answers Pi's browser: it may be signed in as them.");
        }

        const request = this.#cardAt(id, step, user);

        if (request?.form?.type !== "browser") {
            return false;
        }

        const form = request.form;

        if (form.kind === "do") {
            return this.answerApproval(id, body.done === true, user, true, undefined, { step });
        }

        return this.#holding(id, step, user, (hold) => this.#fillBrowserAsk(request, form, body, user, { step, hold }));
    }

    /** The fields of Pi's browser's card filled in, as `answerBrowserAsk` was given them, holding the card's step. */
    async #fillBrowserAsk(
        request: ApprovalRequest,
        form: Extract<NonNullable<ApprovalRequest["form"]>, { type: "browser" }>,
        body: { values?: unknown; remember?: unknown; useSaved?: unknown },
        user: User,
        flow: { step: number | undefined; hold: StepHold },
    ): Promise<boolean> {
        const id = request.id;

        let values: Record<string, string>;

        if (body.useSaved === true) {
            const saved = form.secret === undefined ? undefined : this.secrets.value(form.secret);

            if (saved === undefined) {
                throw new HttpError(409, `No sign-in for ${form.site} is kept in Secrets.`);
            }

            try {
                values = savedSignIn(saved, form.site);
            } catch (error) {
                throw new HttpError(409, error instanceof Error ? error.message : String(error));
            }
        } else {
            values = typeof body.values === "object" && body.values !== null ? (body.values as Record<string, string>) : {};
        }

        // What the person typed stays out of what Pi reads of the page afterwards, the username too (`cardFills`).
        const fields = cardFills(form, values);

        if (fields.some((field) => typeof field.value !== "string" || field.value === "")) {
            throw new HttpError(400, `Fill in ${form.fields.map((field) => field.label).join(" and ")}.`);
        }

        try {
            await this.browserAt(form.place ?? "phone", Number(request.conversationId)).fillFields(Number(request.conversationId), fields as { index: number; value: string; hide: boolean | string }[]);
        } catch (error) {
            throw new HttpError(409, error instanceof Error ? error.message : String(error));
        }

        if (body.remember === true && form.kind === "sign-in" && form.secret !== undefined && body.useSaved !== true) {
            this.secrets.set(form.secret, {
                value: JSON.stringify(Object.fromEntries(form.fields.map((field) => [field.name, values[field.name]]))),
                description: `Sign-in for ${form.site}, kept by Pi's browser`,
                ask: true,
            });
        }

        return this.answerApproval(id, true, user, true, undefined, flow);
    }

    /**
     * Answer a computer_sign_in card (PP-183): what the owner typed (or a sign-in kept in Secrets) goes into the window's
     * elements through ocu (`ComputerControl.fill`), never into the conversation, and the call goes on. Only while the
     * session that asked still controls the machine, in its apps. A sign-in kept with Remember is saved in Secrets,
     * asking before any use. The owner's.
     */
    async answerComputerSignIn(id: string, body: { values?: unknown; remember?: unknown; useSaved?: unknown }, user: User, step?: number): Promise<boolean> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner signs in on their computer.");
        }

        const request = this.#cardAt(id, step, user);

        if (request?.form?.type !== "computer-sign-in") {
            return false;
        }

        const form = request.form;

        return this.#holding(id, step, user, (hold) => this.#fillComputerSignIn(request, form, body, user, { step, hold }));
    }

    /** The elements of a computer_sign_in card filled in, as `answerComputerSignIn` was given them, holding its step. */
    async #fillComputerSignIn(
        request: ApprovalRequest,
        form: Extract<NonNullable<ApprovalRequest["form"]>, { type: "computer-sign-in" }>,
        body: { values?: unknown; remember?: unknown; useSaved?: unknown },
        user: User,
        flow: { step: number | undefined; hold: StepHold },
    ): Promise<boolean> {
        const id = request.id;
        const where = `${form.app.label} on ${form.machineName}`;
        let values: Record<string, unknown>;

        if (body.useSaved === true) {
            const saved = form.secret === undefined ? undefined : this.secrets.value(form.secret);

            if (saved === undefined || form.fields.some((field) => field.name === "code")) {
                throw new HttpError(409, "No sign-in for this window is kept in Secrets.");
            }

            try {
                values = savedSignIn(saved, where, "Pi's computer");
            } catch (error) {
                throw new HttpError(409, error instanceof Error ? error.message : String(error));
            }
        } else {
            values = typeof body.values === "object" && body.values !== null ? (body.values as Record<string, unknown>) : {};
        }

        const fields = form.fields.map((field) => ({ name: field.name, index: field.index, value: values[field.name] }));
        const filled = fields.filter((field): field is typeof field & { value: string } => typeof field.value === "string" && field.value !== "");

        if (filled.length !== fields.length) {
            throw new HttpError(400, `Fill in ${form.fields.map((field) => field.label).join(" and ")}.`);
        }

        try {
            await this.computerControl.fill(this.computerControl.sessionFor(form.machine, Number(request.conversationId)), form.app.name, filled);
        } catch (error) {
            throw new HttpError(409, error instanceof Error ? error.message : String(error));
        }

        if (body.remember === true && form.secret !== undefined && body.useSaved !== true) {
            this.secrets.set(form.secret, {
                value: JSON.stringify(Object.fromEntries(filled.filter((field) => field.name !== "code").map((field) => [field.name, field.value]))),
                description: `Sign-in for ${where}, kept by Pi's computer`,
                ask: true,
            });
        }

        return this.answerApproval(id, true, user, true, undefined, flow);
    }

    /**
     * Answer Pi's Chrome Remote Desktop connect card (PP-263): Google's pasted command and the PIN go to the machine
     * (`ChromeRemoteDesktop.connect`), never into the conversation, the approval, or a log; the card stays open when it
     * fails (an expired code: the owner pastes a new one), with a message that holds neither. The owner's.
     */
    async answerCrdConnect(id: string, body: { command?: unknown; pin?: unknown; confirm?: unknown }, user: User, step?: number): Promise<boolean> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner connects Chrome Remote Desktop: it is their Google account.");
        }

        const request = this.#cardAt(id, step, user);

        if (request?.form?.type !== "crd-connect") {
            return false;
        }

        const machine = request.form.machine;

        return this.#holding(id, step, user, async (hold) => {
            await this.crdConnect(machine, body);

            return this.answerApproval(id, true, user, true, undefined, { step, hold });
        });
    }

    /** Connect Chrome Remote Desktop on a machine (the card, or the machine's row): its errors as the owner reads them. */
    async crdConnect(machine: string, body: { command?: unknown; pin?: unknown; confirm?: unknown }): Promise<void> {
        try {
            await this.machineTools.crd.connect(machine, body.command, body.pin, body.confirm);
        } catch (error) {
            // A CrdError's words are without the values; anything else is not shown, as it might hold them.
            throw new HttpError(409, error instanceof CrdError ? error.message : "Chrome Remote Desktop could not be connected.");
        }

        this.log(`Chrome Remote Desktop: ${this.machines.get(machine).name} is connected to the owner's Google account.`);
    }

    /** What was typed and picked in one of a conversation's interactive answers (`openui.ts`), or null. */
    async answerState(id: ConversationId, key: string, user: User): Promise<Record<string, unknown> | null> {
        this.requireSee(user, id);

        if (!ANSWER_KEY.test(key)) {
            throw new HttpError(400, "Not an answer's key");
        }

        return (await this.harness.snapshot(OpenUiStateDoc, id, context))?.items[key]?.state ?? null;
    }

    /** Keep what was typed and picked in an interactive answer; the oldest go past `MAX_ANSWER_STATES`. */
    async saveAnswerState(id: ConversationId, key: string, user: User, state: unknown): Promise<void> {
        this.requireSteer(user);
        this.requireSee(user, id);

        if (!ANSWER_KEY.test(key)) {
            throw new HttpError(400, "Not an answer's key");
        }

        if (typeof state !== "object" || state === null || Array.isArray(state)) {
            throw new HttpError(400, "state is an object");
        }

        if (Buffer.byteLength(JSON.stringify(state)) > MAX_ANSWER_STATE_BYTES) {
            throw new HttpError(413, "This answer's state is too large to keep");
        }

        await this.commitAs(user, id, "steer", async (tx) => {
            const doc = await tx.doc(OpenUiStateDoc, id);

            doc.items[key] = { state: JSON.parse(JSON.stringify(state)) as { [key: string]: JsonValue }, at: Date.now() };
            const keys = Object.keys(doc.items);

            if (keys.length > MAX_ANSWER_STATES) {
                for (const old of keys.sort((a, b) => doc.items[a]!.at - doc.items[b]!.at).slice(0, keys.length - MAX_ANSWER_STATES)) {
                    delete doc.items[old];
                }
            }
        });
    }

    /** An interview Pi asked in a conversation, by its call: questions, the draft so far, and how it ended. */
    async interview(id: ConversationId, callId: string, user: User): Promise<Interview> {
        this.requireSee(user, id);
        const found = (await this.harness.snapshot(InterviewsDoc, id, context))?.items[callId];

        if (found === undefined) {
            throw new HttpError(404, "No such interview");
        }

        // Stopped, and not marked yet (`#endStoppedInterview` is on its way): as it will be, so a sheet that reads it
        // again when its card goes says so at once (PP-729).
        const stopped = found.status === "waiting" ? this.#stoppedInterviewCard(id, callId) : undefined;

        if (stopped !== undefined) {
            const ended = structuredClone(found);

            markStopped(ended, stopped.by, stopped.at);

            return ended;
        }

        return found;
    }

    /** The card of interview `callId` when a Stop ended it and no card waits for it now (PP-729). */
    #stoppedInterviewCard(id: ConversationId, callId: string): EndedStep | undefined {
        const interviewCard = (request: ApprovalRequest) => request.conversationId === id && request.form?.type === "interview" && request.form.callId === callId;

        if (this.approvals.forConversation(id).some(interviewCard)) {
            return undefined;
        }

        const ended = this.approvals.endedWhere(interviewCard);

        return ended?.outcome === "stopped" ? ended : undefined;
    }

    /**
     * Save a person's answers to an interview as they go; `submit` ends it with them, `cancel` without (what is
     * answered still reaches Pi). The waiting call goes on once it ends.
     */
    async answerInterview(
        id: ConversationId,
        callId: string,
        user: User,
        body: { draft?: unknown; action?: unknown },
    ): Promise<Interview> {
        this.requireSteer(user);
        this.requireSee(user, id);
        const action = body.action ?? "save";

        if (action !== "save" && action !== "submit" && action !== "cancel") {
            throw new HttpError(400, "action is save, submit, or cancel");
        }

        // The answers reach Pi as the words of the person it works for, and it goes on with their rights: so they end it,
        // or the owner, never someone with fewer rights (PP-577 S4; an ask is answered so too, `cannotAllow`). With nobody
        // known, the owner. Anyone who can steer helps with the draft.
        const asked = this.approvals.forConversation(id).find((request) => request.form?.type === "interview" && request.form.callId === callId);

        if (action !== "save" && asked !== undefined && user.role !== "owner" && asked.requestedBy !== user.id) {
            throw new HttpError(403, "Only the person Pi works for here, or the owner, can send or cancel this interview.");
        }

        // Its run stopped (PP-729): the interview is marked so (`#endStoppedInterview`), and until then nobody's answer goes
        // in, as it would reach nobody.
        const stopped = this.#stoppedInterviewCard(id, callId);

        const draft = body.draft === undefined ? undefined : await this.#placeInterviewPhotos(id, callId, body.draft);

        const saved = await this.commitAs(user, id, "steer", async (tx) => {
            const item = (await tx.doc(InterviewsDoc, id)).items[callId];

            if (item === undefined) {
                throw new HttpError(404, "No such interview");
            }

            if (item.status !== "waiting") {
                throw new HttpError(409, interviewEndedText(item));
            }

            if (stopped !== undefined) {
                throw new HttpError(409, endedText(stopped));
            }

            if (draft !== undefined) {
                try {
                    item.draft = checkDraft(draft, item.questions.questions);
                } catch (error) {
                    throw new HttpError(400, error instanceof Error ? error.message : String(error));
                }
            }

            if (action !== "save") {
                item.status = action === "submit" ? "completed" : "cancelled";
                item.by = user.name;
                item.at = Date.now();
            }

            return JSON.parse(JSON.stringify(item)) as Interview;
        });

        if (action !== "save") {
            const waiting = this.approvals
                .forConversation(id)
                .find((request) => request.form?.type === "interview" && request.form.callId === callId);

            if (waiting !== undefined) {
                this.approvals.answer(waiting.id, { allow: action === "submit", by: user.name });
            }
        }

        return saved;
    }

    /** Mark an interview whose run was stopped as ended so, saying who stopped it (PP-729): its sheet shows it, answers are refused. */
    #endStoppedInterview(request: ApprovalRequest, callId: string): Promise<void> {
        const ended = this.approvals.endedWhere((each) => each.id === request.id);
        const by = ended?.by;

        this.endingInterview = this.harness
            .commit(async (tx) => {
                const item = (await tx.doc(InterviewsDoc, request.conversationId)).items[callId];

                if (item?.status === "waiting") {
                    markStopped(item, by, ended?.at ?? Date.now());
                }
            }, context)
            .catch((error: unknown) => this.#log(`a stopped interview was not marked: ${describe(error)}`));

        return this.endingInterview;
    }

    /**
     * In a session on a machine, the photos and files a person adds to an interview are uploaded to the phone: copy each
     * one to the machine as it is saved, and keep its path there, so Pi's tools read it and the form shows it from there.
     * Paths that are not this session's uploads stay as they are.
     */
    async #placeInterviewPhotos(id: ConversationId, callId: string, draft: unknown): Promise<unknown> {
        if (this.workspace.remoteOf(id) === undefined) {
            return draft;
        }

        const item = (await this.harness.snapshot(InterviewsDoc, id, context))?.items[callId];

        if (item === undefined) {
            throw new HttpError(404, "No such interview");
        }

        let checked;

        try {
            checked = checkDraft(draft, item.questions.questions);
        } catch (error) {
            throw new HttpError(400, error instanceof Error ? error.message : String(error));
        }

        const images = new Set(item.questions.questions.filter((question) => question.type === "image").map((question) => question.id));
        const place = async (paths: readonly string[]): Promise<string[]> => {
            const local = paths.filter((path) => this.workspace.isUpload(id, path));
            const placed = await this.workspace.placeUploads(id, local);

            return paths.map((path) => (local.includes(path) ? placed[local.indexOf(path)]! : path));
        };

        return Promise.all(
            checked.map(async (response) => ({
                ...response,
                ...(images.has(response.id) && typeof response.value === "string" ? { value: (await place([response.value]))[0]! } : {}),
                ...(images.has(response.id) && Array.isArray(response.value) && response.value.every((each) => typeof each === "string")
                    ? { value: await place(response.value as string[]) }
                    : {}),
                ...(response.attachments === undefined ? {} : { attachments: await place(response.attachments) }),
            })),
        );
    }

    /**
     * `values`: what was typed on an ask's card (`answerAsk`), for the asker alone. `flow.step`: the card's step the tab
     * saw (PP-729), every tab's answer names it, and one to a step that is gone is a 409 that says why; `flow.hold`: the
     * step held while the answer's work ran (`#holding`). False when no such card is known to `user`.
     */
    async answerApproval(
        id: string,
        allow: boolean,
        user: User,
        formAnswered = false,
        values?: Record<string, string>,
        flow: { step?: number | undefined; hold?: StepHold } = {},
    ): Promise<boolean> {
        this.requireSteer(user);
        const request = this.#cardAt(id, flow.step, user);

        if (request === undefined) {
            return false;
        }

        // Pi's machine_add card (PP-139) is answered by Approve itself, and only by the owner: it adds a machine.
        if (allow && request.form?.type === "machine" && user.role !== "owner") {
            throw new HttpError(403, "Adding a machine is the owner's.");
        }

        // Its ticked tools (PP-177): only tools the card offered.
        if (request.form?.type === "machine" && values?.tools !== undefined) {
            const offered = request.form.tools.map((tool) => tool.id);
            const wrong = values.tools.split(",").filter((id) => id !== "" && !offered.includes(id));

            if (wrong.length > 0) {
                throw new HttpError(400, `The card offers no tool ${wrong.join(", ")}.`);
            }
        }

        // Pi's phone_control card (PP-141): Approve starts the session, and only the owner may give Pi the phone.
        if (allow && request.form?.type === "phone" && user.role !== "owner") {
            throw new HttpError(403, "Controlling the phone is the owner's.");
        }

        // Pi's computer_control card (PP-178): the same, for a computer.
        // computer_control setup's card (PP-230): a shell line kept and run on the machine, the owner's too.
        if (allow && (request.form?.type === "computer" || request.tool === "computer_control") && user.role !== "owner") {
            throw new HttpError(403, "Controlling a computer is the owner's.");
        }

        // Pi's extension_install card (PP-173): Install copies a module into the drop-in folder, and only the owner may.
        if (allow && request.form?.type === "extension" && user.role !== "owner") {
            throw new HttpError(403, "Installing an extension is the owner's.");
        }

        // Pi's extension_create card (PP-369): Make it starts writing a drop-in for this app, the owner's alone.
        if (allow && (request.form?.type === "creator" || request.tool === "extension_made") && user.role !== "owner") {
            throw new HttpError(403, "Making a drop-in is the owner's.");
        }

        // Pi's machine_tools card (PP-325): Approve installs, updates or removes programs on a machine, the owner's alone.
        if (allow && request.form?.type === "machine-tools" && user.role !== "owner") {
            throw new HttpError(403, "Changing a machine's tools is the owner's.");
        }

        // Pi's machine_rekey card (PP-509): Approve trusts another host key for a machine, the owner's alone.
        if (allow && request.form?.type === "machine-rekey" && user.role !== "owner") {
            throw new HttpError(403, "Replacing a machine's host key is the owner's.");
        }

        // A click or step that may pay, send, book or delete (PP-455): Approve once is the owner's alone.
        if (allow && request.form?.type === "risky" && user.role !== "owner") {
            throw new HttpError(403, "Approving a step that may pay, send, book or delete is the owner's.");
        }

        // Pi's library cards (PP-468): saving, pinning, undoing or deleting the owner's skills and commands is theirs.
        if (allow && request.form?.type === "library" && user.role !== "owner") {
            throw new HttpError(403, "The library of skills and commands is the owner's.");
        }

        // Pi's set_mcp_server card (PP-527): what runs as the owner, on the phone or a machine, is the owner's to approve.
        if (allow && request.form?.type === "mcp-server" && user.role !== "owner") {
            throw new HttpError(403, "The MCP servers are the owner's.");
        }

        // Site tools (PP-670): a site's pack, its tools and its sign-in are the owner's account.
        if (allow && request.form?.type === "site" && user.role !== "owner") {
            throw new HttpError(403, "Site tools use the owner's own accounts: only the owner approves them.");
        }

        // Pi sets a session's own system prompt (PP-560): the owner's alone.
        if (allow && request.form?.type === "system-prompt" && user.role !== "owner") {
            throw new HttpError(403, "A session's system prompt is the owner's.");
        }

        // Pi's run model on a real site (PP-456): sending its pages to another provider is the owner's to approve.
        if (allow && request.form?.type === "run-model" && user.role !== "owner") {
            throw new HttpError(403, "Sending a real site's pages to another run model is the owner's to approve.");
        }

        // The Chrome relay's profile card (PP-642): the owner's own Chrome, and one of the profiles the card names.
        if (allow && request.form?.type === "relay-profile") {
            if (user.role !== "owner") {
                throw new HttpError(403, "Choosing a profile of the owner's Chrome is the owner's.");
            }

            const chosen = values?.profile;

            if (chosen === undefined || !request.form.profiles.some((each) => each.id === chosen)) {
                throw new HttpError(400, "Choose one of the card's Chrome profiles.");
            }
        }

        if (
            allow &&
            request.form !== undefined &&
            request.form.type !== "machine" &&
            request.form.type !== "risky" &&
            request.form.type !== "library" &&
            request.form.type !== "mcp-server" &&
            request.form.type !== "system-prompt" &&
            request.form.type !== "site" &&
            request.form.type !== "run-model" &&
            request.form.type !== "relay-profile" &&
            request.form.type !== "phone" &&
            request.form.type !== "computer" &&
            request.form.type !== "extension" &&
            request.form.type !== "creator" &&
            request.form.type !== "machine-tools" &&
            request.form.type !== "machine-rekey" &&
            !formAnswered
        ) {
            throw new HttpError(
                400,
                request.form.type === "secret"
                    ? "This asks for a secret: type it into the card's field."
                    : request.form.type === "ask"
                      ? "This is a question: fill in its card, then send it."
                      : request.form.type === "computer-sign-in"
                        ? "This asks you to sign in: type it on the card."
                        : request.form.type === "crd-connect"
                          ? "This connects Chrome Remote Desktop: paste Google's command and choose a PIN on the card."
                          : "This is an interview: answer it in its form, then submit.",
            );
        }

        // A card for several people (PP-729) is answered, yes or no, by the people it asks alone.
        const refused = allow || request.audience !== undefined ? this.cannotAllow(user, request) : undefined;

        if (refused !== undefined) {
            throw new HttpError(403, refused);
        }

        // The step check (PP-730): the person as they are now, with nothing awaited before the answer.
        this.rightNow(user, request.conversationId, "steer");
        const decided = this.approvals.settle(
            id,
            flow.step,
            { allow, by: user.name, userId: user.id, ...(allow && values !== undefined ? { values } : {}) },
            flow.hold,
        );

        if (decided === undefined) {
            return false;
        }

        const asked = request.form?.type === "ask";

        const conversationId = request.conversationId;

        // One answer of several on a card for several people (PP-729): the card waits for the others.
        if (!decided) {
            await this.collab.activity(conversationId, user, `answered ${allow ? "yes" : "no"} on the ${request.tool} call, which waits for others: ${snippet(request.subject, 120)}`);

            return true;
        }

        if (request.callId !== undefined) {
            const callId = request.callId;

            await this.harness
                .commit(async (tx) => {
                    (await tx.doc(DecisionsDoc, conversationId)).calls[callId] = {
                        allow,
                        by: user.name,
                        userId: user.id,
                        at: Date.now(),
                        ...(asked ? { ask: true as const } : {}),
                    };
                }, context)
                .catch((error: unknown) => this.#log(`decision not recorded: ${describe(error)}`));
        }

        await this.collab.activity(
            conversationId,
            user,
            asked
                ? `${allow ? "answered" : "declined"} a question: ${snippet(request.subject, 120)}`
                : `${allow ? "allowed" : "denied"} the ${request.tool} call: ${snippet(request.subject, 120)}`,
        );

        return true;
    }

    /** The owner changes what someone may do: their role, or which session they may open. */
    setAccess(owner: User, userId: string, patch: { role?: unknown; sessions?: unknown }): void {
        if (owner.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        const target = this.config.userById(userId);

        if (target === undefined) {
            throw new HttpError(404, "No such person");
        }

        if (target.role === "owner") {
            throw new HttpError(400, "The owner can do everything");
        }

        const change: { role?: "guest" | "viewer"; sessions?: string[] | undefined } = {};

        if (patch.role !== undefined) {
            if (patch.role !== "guest" && patch.role !== "viewer") {
                throw new HttpError(400, "role must be guest or viewer");
            }

            change.role = patch.role;
        }

        if (patch.sessions !== undefined) {
            if (patch.sessions === null) {
                change.sessions = undefined;
            } else if (
                Array.isArray(patch.sessions) &&
                patch.sessions.every((each) => this.#sessions[String(each)] !== undefined)
            ) {
                change.sessions = patch.sessions.map(String);
            } else {
                throw new HttpError(400, "sessions must be null or a list of session ids");
            }
        }

        this.config.updateUser(userId, change);
        const updated = this.config.userById(userId);

        for (const client of [...this.#clients]) {
            if (client.user.id !== userId || updated === undefined) {
                continue;
            }

            if (
                client.conversationId !== undefined &&
                !this.canSee(updated, client.conversationId)
            ) {
                this.#evict(client, "This session is no longer shared with you.");
            }

            for (const id of client.peeks ?? []) {
                if (!this.canSee(updated, id)) {
                    client.peeks?.delete(id);
                    this.#unpeek(client, id);
                }
            }
        }

        void this.#refreshUser(userId);
        this.#peopleChanged();
        this.#accessChanged(userId);
    }

    removeUser(owner: User, userId: string): void {
        if (owner.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (this.config.userById(userId)?.role === "owner") {
            throw new HttpError(400, "The owner cannot be removed");
        }

        this.#forget(userId);
    }

    /**
     * Signed-in devices (Settings › People › Devices; `StoredDevice`): the owner sees everyone's, others their own. Each
     * with whose it is, its name, where it was last seen, when it signed in and was last active, whether a tab of it is
     * open now (and in front), and whether it is the one asking. Open ones first, then the most recently active.
     */
    devices(viewer: User, current?: string) {
        const open = new Map<string, { visible: boolean }>();

        for (const client of this.#clients) {
            const id = client.device?.id;

            if (id !== undefined) {
                open.set(id, { visible: (open.get(id)?.visible ?? false) || client.visible !== false });
            }
        }

        return this.config
            .devices(viewer.role === "owner" ? undefined : viewer.id)
            .flatMap((device) => {
                const user = this.config.userById(device.userId);

                return user === undefined
                    ? []
                    : [
                          {
                              id: device.id,
                              user: { id: user.id, name: user.name, role: user.role },
                              name: device.name,
                              createdAt: device.createdAt,
                              ...(device.lastSeen === undefined ? {} : { lastSeen: device.lastSeen }),
                              ...(device.address === undefined ? {} : { address: device.address }),
                              ...(device.app === true ? { app: true } : {}),
                              open: open.has(device.id),
                              ...(open.get(device.id)?.visible === false ? { background: true } : {}),
                              ...(device.id === current ? { current: true } : {}),
                          },
                      ];
            })
            .sort((a, b) => Number(b.open) - Number(a.open) || (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
    }

    /** Close the open tabs of devices `which` picks, now: their next request finds them signed out. */
    #closeDevices(which: (client: Client) => boolean): void {
        for (const client of [...this.#clients]) {
            if (which(client)) {
                client.send("closing", {});
                this.detach(client);
                client.close?.();
            }
        }
    }

    /** A person by id, for what Pi does as them. */
    #person(userId: string): User {
        const user = this.config.userById(userId);

        if (user === undefined) {
            throw new HttpError(404, "That person is not here any more.");
        }

        return user;
    }

    /** The owner, when `source` (a session, or a person) means the owner, for a worktree (PP-723); otherwise a 403. */
    #worktreeOwner(source: SessionSource): User {
        const user = this.sessionFeed.person(source);

        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner makes, merges and closes worktrees.");
        }

        return user;
    }

    /** The documents the Documents extension handed over (`host.documents.provide`), while it is on. */
    #documents: DocumentsProvider | undefined;

    /** Documents for a drop-in, for a person (PP-702): this pi-phone's person only, as the Documents page has it. */
    #documentsFor(person: string): DocumentsProvider {
        if (this.#person(person).role !== "owner") {
            throw new HttpError(403, "Documents are this pi-phone's person's, not a guest's.");
        }

        if (this.#documents === undefined) {
            throw new HttpError(409, "Documents are not running: turn on Documents in Settings › Extensions.");
        }

        return this.#documents;
    }

    /** Sign one device out: the owner any, others only their own. Its tabs close; the phone's app signs in again. */
    signOutDevice(viewer: User, id: string): void {
        const device = this.config.deviceById(id);

        if (device === undefined || (viewer.role !== "owner" && device.userId !== viewer.id)) {
            throw new HttpError(device === undefined ? 404 : 403, device === undefined ? "There is no such device." : "That device is someone else's.");
        }

        this.config.removeDevices((each) => each.id === id);
        this.#closeDevices((client) => client.device?.id === id);
        // Its notifications end with it: forgotten now (`WebPush.list`), from the file too (PP-564).
        this.webPush.list();
    }

    /**
     * Sign out every other device of `user`'s (Settings › People): each device but `keep` (the one asking), and their
     * tabs. Their own token is replaced too, so an old-style sign-in holding it stops: the owner's (`rotateOwnerToken`,
     * which drops unused owner invites; the phone's service and app read it afresh), or another's. Invited people's
     * devices stay: the owner signs them out one by one, or removes the person.
     */
    signOutEverywhere(user: User, keep?: string): void {
        if (user.role === "owner") {
            this.config.rotateOwnerToken();
            // The new one is hidden at once; the old one stays hidden too.
            this.coreSecrets.sync();
        } else {
            this.config.rotateUserToken(user.id);
        }

        this.config.removeDevices((device) => device.userId === user.id && device.id !== keep);
        this.#closeDevices((client) => client.user.id === user.id && (keep === undefined || client.device?.id !== keep));
        // The other devices' notifications end with them (PP-564).
        this.webPush.list();
    }

    /**
     * How other devices reach this server, from the launcher. People who signed in through another Cloudflare quick
     * tunnel can never sign in again (its address is gone, and their cookie works only there), so they are removed.
     */
    setReach(access: AccessInfo | undefined): void {
        this.access = access;
        let current: string | undefined;

        try {
            current = access?.url === undefined ? undefined : new URL(access.url).host;
        } catch {}

        for (const user of [...this.config.users]) {
            if (user.role !== "owner" && user.tunnel !== undefined && user.tunnel !== current) {
                this.#forget(user.id);
            }
        }
    }

    /** A teammate's scoped account (PP-55), made or changed; its open pages hear of the change at once. */
    #saveTeammate(account: { id?: string; name: string; role: "guest" | "viewer"; sessions: string[]; budget?: number | null }): { id: string; token?: string } {
        const sessions = account.sessions.filter((id) => this.#sessions[id] !== undefined);
        const budget = account.budget === null || account.budget === undefined ? undefined : account.budget;
        const known = account.id === undefined ? undefined : this.config.userById(account.id);

        if (known !== undefined && known.role !== "owner") {
            this.config.updateUser(known.id, { name: account.name, role: account.role, sessions, budget });
            void this.#refreshUser(known.id);
            this.#peopleChanged();
            this.#accessChanged(known.id);

            return { id: known.id };
        }

        const made = this.config.addUser(account.name, account.role, sessions);

        this.config.updateUser(made.user.id, { team: true, ...(budget === undefined ? {} : { budget }) });

        this.#peopleChanged();

        return { id: made.user.id, token: made.token };
    }

    #forget(userId: string): void {
        const name = this.config.userById(userId)?.name;

        this.config.removeUser(userId);
        removeAvatar(this.dataDir, userId);
        this.#accessChanged(userId, name);

        // Their open tabs end now; reconnecting fails, so they land on the sign-in screen.
        for (const client of [...this.#clients]) {
            if (client.user.id !== userId) {
                continue;
            }

            client.send("closing", {});
            this.detach(client);
            client.close?.();
        }

        this.#peopleChanged();
    }

    /**
     * Someone's access changed (a role, the sessions they may open, or they were removed): what they set going where they
     * can no longer steer stops, in the background (`#cancelRevoked`).
     */
    #accessChanged(userId: string, name = this.config.userById(userId)?.name): void {
        this.revoking = this.#cancelRevoked(userId, name ?? "Someone").catch((error: unknown) =>
            this.#log(`Cannot stop the work of someone whose access changed: ${describe(error)}`),
        );
    }

    /**
     * Stop what someone set going where they can no longer steer (PP-577 S4; pi-pocket 3c74dadb by Tanner Middleton,
     * `#cancelRevoked`): their messages waiting in a queue (held by a Stop too) are withdrawn, the calls waiting for an
     * approval they asked for are declined, and a run Pi does for them stops, whose other people's waiting messages stay,
     * held as a person's Stop holds them. Otherwise the work goes on with their name, and an approval of another person
     * lets their call through. A schedule of theirs is cancelled when it is due (`Schedules`).
     */
    async #cancelRevoked(userId: string, name: string): Promise<void> {
        const storage = this.#openingStorage;

        // Not open yet (a sign-in dropped at startup): nothing runs, and nothing is answered.
        if (storage === undefined || this.harness === undefined) {
            return;
        }

        // The runs first, at once (PP-649, from pi-pocket 0.34.0 #580): a call whose hooks let it through while this
        // looked for queued messages would start for someone who may no longer steer.
        const revoked = (id: ConversationId) => this.attribution.requesterOf(id) === userId && !this.canSteer(userId, id);
        const stopping = new Set(this.busyConversations().filter(revoked));
        const stops = [...stopping].map((id) => this.commands.stopFor(id, `${name} can no longer steer here`));
        const queued: { id: SubmissionId; conversationId: ConversationId }[] = [];
        let cursor: Cursor | undefined;

        // A commit whose step check passed just before the change (PP-730) may not be published yet: an empty commit
        // after it is delivered once it is, so what it admitted is found below, and a run it started is stopped too.
        await this.harness.commit(() => undefined, context);

        for (const id of this.busyConversations()) {
            if (!stopping.has(id) && revoked(id)) {
                stopping.add(id);
                stops.push(this.commands.stopFor(id, `${name} can no longer steer here`));
            }
        }

        do {
            const page = await storage.scanSubmissions({ status: "queued" }, 256, cursor, context);

            for (const record of page.items) {
                if (requestPerson(record.requestId)?.userId === userId && !this.canSteer(userId, record.conversationId)) {
                    queued.push({ id: record.id, conversationId: record.conversationId });
                }
            }

            cursor = page.next;
        } while (cursor !== undefined);

        for (const each of queued) {
            await this.harness.abortSubmission(each.id, context, each.conversationId);
        }

        for (const request of this.approvals.all()) {
            if (request.requestedBy === userId && !this.canSteer(userId, request.conversationId)) {
                this.approvals.answer(request.id, { allow: false, by: `${name} can no longer steer here` });
            }
        }

        await Promise.all(stops);
    }

    /** Take a tab out of a conversation it may no longer see; it keeps app-wide events. */
    #evict(client: Client, message: string): void {
        const id = client.conversationId;

        if (id === undefined) {
            return;
        }

        client.conversationId = undefined;
        client.send("missing", { conversationId: id, message });
        this.#leaveRoom(client, id);
    }

    /** Someone's rights changed: their tabs get a fresh hello and session list. */
    async #refreshUser(userId: string): Promise<void> {
        const user = this.config.userById(userId);

        if (user === undefined) {
            return;
        }

        for (const client of this.#clients) {
            if (client.user.id !== userId) {
                continue;
            }

            client.send("hello", this.#helloFor(client, await this.hello(user)));
            this.#sessionsTo(client, false, user);

            // An open board too: it must not keep subagents of sessions no longer shared.
            if (client.board === true) {
                client.boardSent = undefined;
                this.#sendBoard([client], this.subagents(user));
            }
        }
    }

    /**
     * Every artifact in the sessions this person can see, for All artifacts and `artifacts_list` (PP-349): one entry for
     * each, with its current (latest) version and how many versions it has. Archived sessions are left out. Newest first.
     */
    async artifactOverview(user: User): Promise<ArtifactOverviewEntry[]> {
        const one = async (session: string, meta: SessionMeta): Promise<ArtifactOverviewEntry[]> => {
            const id = Number(session) as unknown as ConversationId;

            if (meta.archived === true || meta.pip !== undefined || !this.canSee(user, id)) {
                return [];
            }

            const index = await this.harness.snapshot(ArtifactsDoc, id, context);
            const entries: ArtifactOverviewEntry[] = [];

            for (const [artifact, item] of Object.entries(index?.items ?? {})) {
                const current = item.versions.at(-1);

                if (current !== undefined) {
                    entries.push({
                        session: Number(session),
                        sessionTitle: meta.title ?? "",
                        id: artifact,
                        title: item.title,
                        type: item.type,
                        current: current.version,
                        versions: item.versions.length,
                        size: current.size,
                        updatedAt: current.createdAt,
                    });
                }
            }

            return entries;
        };

        const sessions = Object.entries(this.#sessions);
        const found: ArtifactOverviewEntry[] = [];

        // A few sessions at a time: a person with many sessions does not make the server read all of them at once.
        for (let from = 0; from < sessions.length; from += OVERVIEW_BATCH) {
            const batch = sessions.slice(from, from + OVERVIEW_BATCH);

            found.push(...(await Promise.all(batch.map(([id, meta]) => one(id, meta)))).flat());
        }

        // The person as they are now: a share removed while this ran takes its entries out.
        const now = this.config.userById(user.id);

        return found
            .filter((entry) => now !== undefined && this.canSee(now, entry.session as unknown as ConversationId))
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    async artifactBody(id: ConversationId, artifact: string, version: number | undefined) {
        const index = await this.harness.snapshot(ArtifactsDoc, id, context);
        const meta = index?.items[artifact] as ArtifactMeta | undefined;

        if (meta === undefined) {
            throw new HttpError(404, "No such artifact");
        }

        const chosen =
            version === undefined
                ? meta.versions.at(-1)
                : meta.versions.find((each) => each.version === version);

        if (chosen === undefined) {
            throw new HttpError(404, "No such version");
        }

        const body = await this.harness.snapshot(
            ArtifactBodyDoc,
            id,
            `${artifact}@${chosen.version}`,
            context,
        );

        if (body === undefined) {
            throw new HttpError(404, "Artifact content is missing");
        }

        return { meta, version: chosen.version, content: body.content, inline: chosen.inline === true };
    }


    /** The folder a conversation works in. */
    cwdOf(id: ConversationId): string {
        return this.#agents.get(id)?.cwd ?? this.#sessions[String(id)]?.cwd ?? this.defaultCwd;
    }

    /** How many sessions (archived ones left out) work in a folder on a machine: what removing it leaves behind (PP-581). */
    sessionsOnMachine(machineId: string): number {
        return Object.values(this.#sessions).filter(
            (meta) => meta.pip === undefined && meta.archived !== true && isRemote(meta.cwd) && parsePlace(meta.cwd).machineId === machineId,
        ).length;
    }

    /**
     * Where a conversation's pictures are kept (PP-587): the phone's media folder, or its machine, with the file a tool
     * call's picture may already be there (what `read` read). A machine gone from pi-phone: the phone.
     */
    mediaPlace(id: ConversationId, call?: { name: string; arguments: unknown }): MediaPlace {
        const place = parsePlace(this.cwdOf(id));

        if (place.machineId === undefined) {
            return {};
        }

        let machine;

        try {
            machine = this.machines.get(place.machineId);
        } catch {
            return {};
        }

        const paths = machinePaths(machine.remote);
        const home = machine.remote?.home;
        const path =
            call === undefined || typeof call.arguments !== "object" || call.arguments === null
                ? undefined
                : candidateOnMachine(
                      call.name,
                      call.arguments as Record<string, unknown>,
                      (value) => {
                          const expanded = home === undefined ? value : paths.expandHome(value, home);

                          return paths.isAbsolute(expanded) ? paths.normal(expanded) : paths.resolve(place.path, expanded);
                      },
                      this.#machineTempFolders,
                  );

        return { machine: { id: machine.id, name: machine.name }, ...(path === undefined ? {} : { path }) };
    }

    /**
     * What the maintenance's step that moves pictures out of the database needs to know of places (PP-587, with
     * PP-573's cleanup): each session's and subagent's folder on a machine, and the machines pi-phone has. Written into
     * the cleanup's plan when the owner schedules it; the worker at the next start has no app to ask.
     */
    mediaMovePlan(): MediaMovePlan {
        const places: Record<string, string> = {};

        for (const id of new Set([...Object.keys(this.#sessions), ...[...this.#agents.keys()].map(String)])) {
            const cwd = this.cwdOf(Number(id) as unknown as ConversationId);

            if (isRemote(cwd)) {
                places[id] = cwd;
            }
        }

        const machines: MediaMovePlan["machines"] = {};

        for (const machine of this.machines.list()) {
            if (machine.remote !== undefined) {
                machines[machine.id] = { name: machine.name, home: machine.remote.home, windows: machine.remote.platform === "windows" };
            }
        }

        return { places, machines };
    }

    /**
     * The phone's room for the Menu's line (PP-587): the database, its copies, the pictures here, the cache, and what
     * waits to go to machines, with the push's progress. The owner's.
     */
    storageUse(user: User) {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner sees the phone's storage.");
        }

        return this.mediaSync.usage();
    }

    /** When Pi's settings were last read: Pi's CLI, or a person, can change them while Pi Pocket runs. */
    #settingsReadAt = Date.now();

    /**
     * What says where Pi's skills are, besides a session's folder: Pi's folder and settings, and the home folder. Pi's
     * settings are read again when the copy is older than `SETTINGS_STALE_MS`, in the background: a change (such as
     * `defaultProjectTrust`) counts from the request after.
     */
    #skillSources(): SkillSources {
        if (Date.now() - this.#settingsReadAt >= SETTINGS_STALE_MS) {
            this.#settingsReadAt = Date.now();
            this.settings.reload().catch(() => {
                // Unreadable now: the last good settings stay.
            });
        }

        let settingsPaths: string[] = [];
        let defaultProjectTrust: SkillSources["defaultProjectTrust"] = "ask";

        try {
            settingsPaths = this.settings.getSkillPaths();
            defaultProjectTrust = this.settings.getDefaultProjectTrust();
        } catch {
            // Unreadable settings: the default folders still count, and no project is trusted unasked.
        }

        return { agentDir: getAgentDir(), home: this.#home, settingsPaths, defaultProjectTrust, builtIn: this.builtInSkills() };
    }

    /**
     * The app's skill folders, after Pi's own places, so a skill of the owner's by the same name comes first: pi-phone's
     * own (`src/skills/`: getting-started, ui-verify), Effective HTML's (artifacts), the Design & video extension's while it is on
     * (PP-247: design-system, OpenDesign's deck templates and GSAP, Motion Video Kit's business-motion-film, heydamir's unslop), Formal
     * checks' while it is on (PP-316: pstack's statechart), Extension builder's while it is on (PP-367:
     * extension-builder), pstack commands' while it is on (PP-550: slash commands only, none in the prompt), and
     * OfficeCLI's where it runs (`third_party/`).
     */
    builtInSkills(): string[] {
        return [
            APP_SKILLS,
            EFFECTIVE_HTML_SKILLS,
            ...(this.loader.enabled(DESIGN_MODULE) ? DESIGN_SKILLS : []),
            ...(this.loader.enabled(FORMAL_MODULE) ? FORMAL_SKILLS : []),
            ...(this.loader.enabled(BUILDER_MODULE) ? BUILDER_SKILLS : []),
            ...(this.loader.enabled(PSTACK_MODULE) ? PSTACK_SKILLS : []),
            ...(this.officecli.available() ? [this.officecli.skillsDir] : []),
        ];
    }

    /**
     * The app's skills that work on a machine, as `machine-skills.ts` copies them: pi-phone's own and Effective HTML's,
     * and Design & video's while it is on (but those that use the phone's design systems). Hashed again only when the
     * folders change (an extension turned on or off), as the app's files change only with an update.
     */
    machineSkillBundle(): SkillBundle {
        const folders = [APP_SKILLS, EFFECTIVE_HTML_SKILLS, ...(this.loader.enabled(DESIGN_MODULE) ? DESIGN_MACHINE_SKILLS : [])];
        const key = folders.join("\n");

        if (this.#skillBundle?.folders !== key) {
            this.#skillBundle = { folders: key, bundle: skillBundle(folders, getAgentDir()) };
        }

        return this.#skillBundle.bundle;
    }

    /** A shell command in `cwd`, where it is (the phone, or a machine): its exit code and output. */
    async runIn(cwd: string, command: string, timeoutSeconds = 120): Promise<{ code: number; stdout: string; stderr: string }> {
        const folder = await this.workspace.checkPlace(cwd);
        let stdout = "";
        let stderr = "";
        const result = await this.places.env(folder).exec(
            command,
            {
                timeout: timeoutSeconds,
                onOutput: (text, _context, info) => {
                    if (info.stream === "stdout") {
                        stdout += text;
                    } else {
                        stderr += text;
                    }
                },
            },
            context,
        );

        if (!result.ok) {
            return { code: -1, stdout, stderr: `${stderr}${result.error.message}` };
        }

        return { code: result.value.exitCode ?? -1, stdout, stderr };
    }

    /**
     * What `/review`'s sheet offers for a session (PP-357): the open pull requests of its repository (gh where it works;
     * why not, when gh cannot), its recent commits, and whether it has REVIEW_GUIDELINES.md. Branches come from
     * `GET .../branches`.
     */
    async reviewTargets(id: ConversationId, user: User) {
        this.requireSee(user, id);
        this.requireSteer(user);

        return reviewTargets((command) => this.runIn(this.cwdOf(id), command, 60));
    }

    /**
     * Review's state for a session (PP-358): its checkpoint and unsent comments, and with `since`, what changed after the
     * checkpoint (HEAD before the first): the snapshot tree it was compared with (the diffs' `current`) and the files.
     */
    async reviewLoop(id: ConversationId, user: User, since: boolean) {
        this.requireSee(user, id);
        this.requireSteer(user);

        const state = (await this.harness.snapshot(ReviewLoopDoc, id, context)) ?? { comments: [] };

        if (!since) {
            return state;
        }

        const run = (command: string) => this.runIn(this.cwdOf(id), command, 60);
        const base = state.checkpoint?.sha ?? "HEAD";
        const current = await snapshotTree(run);

        return { ...state, since: { base, current, files: await changedSince(run, base, current) } };
    }

    /** One file's diff from the checkpoint (or HEAD) to the snapshot `current` (PP-358). */
    async reviewLoopDiff(id: ConversationId, user: User, base: string, current: string, path: string): Promise<string> {
        this.requireSee(user, id);
        this.requireSteer(user);

        return diffSince((command) => this.runIn(this.cwdOf(id), command, 60), base, current, path);
    }

    /** Add, change (`body`), or remove (`body` null) a comment of Review's (PP-358); the comments after it. */
    async reviewComment(id: ConversationId, user: User, change: { add: unknown } | { id: string; body: string | null }) {
        this.requireSee(user, id);
        this.requireSteer(user);

        const added = "add" in change ? newComment(change.add) : undefined;

        if ("add" in change && added === undefined) {
            throw new HttpError(400, "A comment needs a file, a side (new, old, or file), a line for a line's comment, and words.");
        }

        return this.commitAs(user, id, "steer", async (tx) => {
            const state = await tx.doc(ReviewLoopDoc, id);

            if (added !== undefined) {
                state.comments.push(added);
            } else if ("id" in change) {
                const index = state.comments.findIndex((each) => each.id === change.id);

                if (index === -1) {
                    throw new HttpError(404, "There is no such comment.");
                }

                if (change.body === null || change.body.trim() === "") {
                    state.comments.splice(index, 1);
                } else {
                    state.comments[index]!.body = change.body.trim().slice(0, 4000);
                }
            }

            return state.comments.map((each) => ({ ...each }));
        });
    }

    /**
     * Send review (PP-358): the comments as feedback for the message box (not sent), a checkpoint of the folder now, and
     * no comments left. With none, only the checkpoint: everything counts as reviewed.
     */
    async sendReview(id: ConversationId, user: User): Promise<{ text: string; checkpoint: { sha: string; at: number } }> {
        this.requireSee(user, id);
        this.requireSteer(user);

        const sha = await makeCheckpoint((command) => this.runIn(this.cwdOf(id), command, 60));
        const checkpoint = { sha, at: Date.now() };
        const text = await this.commitAs(user, id, "steer", async (tx) => {
            const state = await tx.doc(ReviewLoopDoc, id);
            const feedback = composeFeedback(state.comments);

            state.comments = [];
            state.checkpoint = checkpoint;

            return feedback;
        });

        return { text, checkpoint };
    }

    /**
     * Pi's skills for a session working in `cwd`, from the places Pi looks (`skills.ts`), with the library skills pinned
     * to it (`library`, their SKILL.md files: `librarySkills`).
     */
    skills(cwd: string, library: readonly string[] = []): Skill[] {
        return loadSessionSkills(cwd, { ...this.#skillSources(), library });
    }

    // ─── The library (PP-466) ───────────────────────────────────────────────

    /**
     * What a conversation's library pins come from: the conversations up its subagent chain, and its board (board mode on
     * with a project, its own or the nearest parent's, as the board tools find it). Undefined for a session that is not
     * the owner's: the library is the owner's alone.
     */
    libraryPlace(id: ConversationId): PinPlace | undefined {
        const root = this.rootOf(id);
        const creator = this.sessionMeta(root)?.createdBy;
        const owner = this.config.users.find((user) => user.role === "owner")!.id;

        if (creator !== undefined && creator !== owner) {
            return undefined;
        }

        const sessions: string[] = [];

        for (let current: ConversationId | undefined = id; current !== undefined && sessions.length < 32; current = this.parentOf(current)) {
            sessions.push(String(current));
        }

        const boards = this.#boardsStore();
        const mode = sessions.map((each) => boards.boardMode(each)).find((each) => each !== undefined);

        return mode?.on === true && mode.project !== null ? { sessions, board: mode.project.key } : { sessions };
    }

    /** The library items a conversation has, each with the pin that gives it. */
    libraryPinned(id: ConversationId): PinnedItem[] {
        const place = this.libraryPlace(id);

        return place === undefined ? [] : this.library.pinned(place);
    }

    /** The SKILL.md files of the library skills pinned to a conversation, by name. */
    librarySkills(id: ConversationId): string[] {
        return this.libraryPinned(id)
            .filter((item) => item.kind === "skill")
            .map((item) => item.path);
    }

    /** The library commands pinned to a conversation, as prompt templates. */
    libraryCommands(id: ConversationId): PromptTemplate[] {
        return this.libraryPinned(id).flatMap((item) => {
            const template = item.kind === "command" ? readTemplate(item.path) : undefined;

            return template === undefined ? [] : [{ ...template, library: true as const }];
        });
    }

    /** The boards' store, opened when first needed. */
    #boardsStore(): Projects {
        if (this.#boards === undefined) {
            this.#boards = new Projects(this.dataDir, () => this.config.users.map((user) => ({ id: user.id, name: user.name, role: user.role })));
            // A task's state and checklist are in its sessions' entries (PP-724, the Grid's sectors): a change is a new list.
            this.#boards.onChange(() => this.sessionsChanged());
        }

        return this.#boards;
    }

    #requireLibrary(user: User): void {
        if (user.role !== "owner") {
            throw new HttpError(403, "The library of skills and commands is the owner's.");
        }
    }

    /** A pin's session or board, for the list: its title or name; `gone` when it is no longer there. */
    #pinView(pin: LibraryPin): PinView {
        if (pin.scope === "session") {
            const meta = this.sessionMeta(Number(pin.target) as ConversationId);

            return meta === undefined ? { ...pin, gone: true } : { ...pin, label: meta.title ?? "New session" };
        }

        if (pin.scope === "board") {
            const board = this.#boardsStore().allProjects().find((project) => project.key === pin.target);

            return board === undefined ? { ...pin, gone: true } : { ...pin, label: board.name };
        }

        return pin;
    }

    /** Every item of the library, with where each is pinned. */
    libraryList(user: User): (Omit<LibraryItem, "pins"> & { pins: PinView[] })[] {
        this.#requireLibrary(user);

        return this.library.list().map((item) => ({ ...item, pins: item.pins.map((pin) => this.#pinView(pin)) }));
    }

    /** One item and its current files (a command's as `content`). */
    libraryGet(user: User, kind: LibraryKind, name: string): { item: LibraryItem; files?: LibraryFiles; content?: string } {
        this.#requireLibrary(user);

        const item = this.library.item(kind, name);
        const files = this.library.files(kind, name);

        return kind === "skill" ? { item, files } : { item, content: files[`${name}.md`]! };
    }

    /** Save an item, new or as its next version: a skill's `files`, a command's `content`. */
    librarySave(user: User, kind: LibraryKind, name: string, given: { files?: unknown; content?: unknown }, note: unknown): LibraryItem {
        this.#requireLibrary(user);

        if (note !== undefined && typeof note !== "string") {
            throw new HttpError(400, "A note is text.");
        }

        return this.library.save(kind, name, libraryFiles(kind, name, given), note ?? "");
    }

    libraryVersions(user: User, kind: LibraryKind, name: string): { current: number; versions: LibraryVersion[] } {
        this.#requireLibrary(user);

        return { current: this.library.item(kind, name).version, versions: this.library.versions(kind, name) };
    }

    libraryVersionFiles(user: User, kind: LibraryKind, name: string, n: number): LibraryFiles {
        this.#requireLibrary(user);

        return this.library.versionFiles(kind, name, n);
    }

    libraryRestore(user: User, kind: LibraryKind, name: string, n: unknown): LibraryItem {
        this.#requireLibrary(user);

        if (typeof n !== "number" || !Number.isInteger(n)) {
            throw new HttpError(400, "n is the version's number.");
        }

        return this.library.restore(kind, name, n);
    }

    libraryUndo(user: User, kind: LibraryKind, name: string): LibraryItem {
        this.#requireLibrary(user);

        return this.library.undo(kind, name);
    }

    libraryRemove(user: User, kind: LibraryKind, name: string): void {
        this.#requireLibrary(user);
        this.library.remove(kind, name);
    }

    /** Pin an item to a session, a board, or every session (`pinned`), or take the pin away; its pins after. */
    /** A person by id, for the board's routes: unknown is refused as the library is. */
    #libraryPerson(personId: string): User {
        const user = this.config.userById(personId);

        if (user === undefined) {
            throw new HttpError(403, "The library of skills and commands is the owner's.");
        }

        return user;
    }

    /** Every library item, and whether it is pinned to the board `key` (the board's settings, PP-467). */
    libraryBoard(user: User, key: string): { kind: LibraryKind; name: string; description: string; pinned: boolean }[] {
        this.#requireLibrary(user);

        return this.library.list().map(({ kind, name, description, pins }) => ({
            kind,
            name,
            description,
            pinned: pins.some((pin) => pin.scope === "board" && pin.target === key),
        }));
    }

    librarySetPin(user: User, kind: LibraryKind, name: string, scope: unknown, target: unknown, pinned: unknown): PinView[] {
        this.#requireLibrary(user);

        if (typeof pinned !== "boolean") {
            throw new HttpError(400, "pinned is true or false.");
        }

        const pin = libraryPin(scope, target);

        // A new pin names a session or board that is there; an old one goes even when it is not.
        if (pinned && this.#pinView(pin).gone === true) {
            throw new HttpError(404, pin.scope === "session" ? `There is no session ${pin.target}.` : `There is no board ${pin.target}.`);
        }

        return this.library.setPin(kind, name, pin, pinned).map((each) => this.#pinView(each));
    }

    /**
     * What a session has of the library: its board, and each pinned item with the pin that gives it; a skill another of
     * its skills shadows (one of the owner's or the project's by the same name, first-wins) names the one that wins.
     */
    sessionLibrary(user: User, id: ConversationId) {
        this.#requireLibrary(user);
        this.requireSee(user, id);

        const place = this.libraryPlace(id);
        const pinned = place === undefined ? [] : this.library.pinned(place);
        const cwd = this.cwdOf(id);
        // On a machine, only the library's and the app's are listed, the library's first: none shadows one there.
        const winners =
            this.places.machineOf(cwd) === undefined
                ? new Map(this.skills(cwd, this.librarySkills(id)).map((skill) => [skill.name, skill.filePath]))
                : new Map<string, string>();
        const templates = new Map(this.promptTemplates(id).map((template) => [template.name, template.path]));

        return {
            owner: place !== undefined,
            board: place?.board ?? null,
            items: pinned.map((item) => {
                const winner = item.kind === "skill" ? winners.get(item.name) : templates.get(item.name);

                return { ...item, ...(winner === undefined || winner === item.path ? {} : { shadowedBy: winner }) };
            }),
        };
    }

    /** A library command as typed (`/name arguments`), filled in for the message box; undefined when it is not one. */
    libraryCommandText(user: User, id: ConversationId, text: string): string | undefined {
        this.requireSee(user, id);

        const name = /^\/(\S+)/.exec(text)?.[1];
        const template = this.promptTemplates(id).find((each) => each.name === name);

        return template?.library === true ? expandPromptTemplate(text, [template]) : undefined;
    }

    /**
     * Whether Pi trusts the project a conversation works in, and the project skills that wait for it. The owner's: the
     * skills may be in folders above the session's, which someone invited to it cannot see.
     */
    projectTrust(id: ConversationId, user: User): ProjectTrust {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner decides which projects Pi trusts.");
        }

        return readProjectTrust(this.cwdOf(id), this.#skillSources());
    }

    /** The owner's answer to "trust this project?", saved where Pi's CLI keeps its own, as its `/trust` does. */
    setProjectTrust(id: ConversationId, user: User, choice: TrustChoice): ProjectTrust {
        // Before anything is saved: only the owner may read it, or answer.
        const now = this.projectTrust(id, user);

        if (now.unreadable) {
            throw new HttpError(
                409,
                "Pi's trust store (~/.pi/agent/trust.json) cannot be read, so no answer can be saved. Mend or delete it first.",
            );
        }

        if (choice === "trust-parent" && now.parent === undefined) {
            throw new HttpError(400, "This folder has no folder above it.");
        }

        saveProjectTrust(this.cwdOf(id), getAgentDir(), choice);

        return this.projectTrust(id, user);
    }

    /** Pi's skills in a conversation's folder and the library's pinned to it, to run as `/skill:name`. */
    skillCommands(id: ConversationId): SkillCommand[] {
        try {
            return this.skills(this.cwdOf(id), this.librarySkills(id)).map((skill) => ({
                name: skill.name,
                description: skill.description,
                path: skill.filePath,
                baseDir: skill.baseDir,
            }));
        } catch {
            return [];
        }
    }

    /**
     * Pi's prompt templates, as a conversation in its folder offers them, then the library's commands pinned to it
     * (`library` set): the first of a name wins, as among Pi's own.
     */
    promptTemplates(id: ConversationId): PromptTemplate[] {
        let paths: string[] = [];

        try {
            paths = this.settings.getPromptTemplatePaths();
        } catch {
            // Unreadable settings: the default folders still count.
        }

        const cwd = this.cwdOf(id);

        // A project told "Don't trust" offers none of its own, as its .pi/skills.
        const own = loadPromptTemplates(cwd, getAgentDir(), paths, {
            project: !projectDistrusted(cwd, this.#skillSources()),
        });

        return [...own, ...this.libraryCommands(id).filter((command) => !own.some((each) => each.name === command.name))];
    }

    // ─── Extensions ─────────────────────────────────────────────────────────

    /** The extension modules, as this person may see them: where the server keeps files is for the owner only. */
    async extensions(
        user: User,
    ): Promise<{ modules: ExtensionInfo[]; dropIns?: string; nameClashes?: { file: string; path: string }[] }> {
        const owner = user.role === "owner";
        // A load error can name the server's folders too.
        // Modules' routes are the owner's to know: others see only whose tabs load a browser module.
        const modules = this.loader.list().map(({ path, error, web, ...module }) =>
            owner
                ? {
                      ...module,
                      ...(path === undefined ? {} : { path }),
                      ...(web === undefined ? {} : { web }),
                      ...(error === undefined ? {} : { error }),
                  }
                : {
                      ...module,
                      ...(web?.client === undefined || !mayUse(user, web.client)
                          ? {}
                          : { web: { routes: [], client: web.client } }),
                      ...(error === undefined ? {} : { error: "It failed to load." }),
                  },
        );

        return {
            modules,
            // Where drop-ins go, and those never loaded for a built-in module's file name: the owner's to know.
            ...(owner ? { dropIns: join(this.dataDir, "extensions"), nameClashes: this.loader.nameClashes() } : {}),
        };
    }

    /** Turn an extension module on or off for every session, now and after restarts. */
    /**
     * Take a role's policy from the server edition's gateway (PP-22): kept, and applied now. The extensions that are a
     * permission's whole feature are turned off without it (and on again with it); the rest is checked where it is used.
     */
    async applyPolicy(user: User, given: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the gateway (as this pi-phone's owner) sets its policy.");
        }

        const policy = checkPolicy(given);

        this.policy.set(policy);
        // The team accounts and machines the role may use come with the policy's change (PP-69, PP-82).
        await this.syncTeamAccounts();
        await this.syncTeamMachines();

        for (const [file, permission] of Object.entries(POLICY_EXTENSIONS)) {
            if (this.loader.list().some((each) => each.file === file)) {
                await this.setExtensionEnabled(user, file, policy.permissions.includes(permission), { byPolicy: true });
            }
        }

        for (const client of this.#clients) {
            client.send("reload", {});
        }
    }

    /**
     * The team accounts this person may use, as providers here (`team-accounts.ts`, PP-69): at start, when the role's
     * policy comes, and after one is signed in, out, or removed. A team server that does not answer leaves them as they
     * were, and says so in the log; their sessions then fail with the reason until the next try.
     */
    async syncTeamAccounts(tell = true): Promise<void> {
        try {
            await this.teamAccounts.sync(this.models);
        } catch (error) {
            this.log(`Team accounts not listed: ${describe(error)}`);
        }

        // Tabs get the models again; not while the app opens (nothing is drawn yet).
        if (tell) {
            this.providers.modelsChanged();
        }
    }

    /**
     * The team machines this person may use (PP-82): at start, with the role's policy, and when Machines opens. A team
     * server that does not answer leaves them as they were, and says so in the log.
     */
    async syncTeamMachines(): Promise<void> {
        try {
            await this.teamMachines.sync();
        } catch (error) {
            this.log(`Team machines not listed: ${describe(error)}`);
        }
    }

    /** Team accounts a teammate signed in, out, renamed or removed (PP-74): the models follow, and tabs hear of them. */
    async refreshTeamAccounts(): Promise<void> {
        try {
            if (await this.teamAccounts.refresh(this.models)) {
                this.providers.modelsChanged();
            }
        } catch (error) {
            this.log(`Team accounts not listed: ${describe(error)}`);
        }
    }

    /**
     * What installing a drop-in would replace in the drop-in folder (empty: nothing). A built-in module's name is refused:
     * that drop-in would never load.
     */
    dropInReplaces(pkg: DropInPackage): string[] {
        if (this.loader.builtInFiles().includes(pkg.module)) {
            throw new HttpError(409, `${pkg.module} is a built-in module's name: rename the module.`);
        }

        return replacedBy(pkg, this.#dropInFolder());
    }

    /**
     * Install a drop-in (PP-173), from Settings › Extensions' upload or `extension_install` after the owner's card: the
     * owner's alone. It lands switched off, and one it replaces is switched off first, so no new code runs until the owner
     * turns it on. What it would replace needs `replace`; without it, the answer says what (and nothing is written).
     */
    async installDropIn(
        user: User,
        pkg: DropInPackage,
        replace: boolean,
        { creator = false }: { creator?: boolean } = {},
    ): Promise<{ file: string; installed: boolean; replaces: string[] }> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner installs extensions.");
        }

        // made-<name> is the Creator's (PP-369): its versions are kept there, so nothing else installs one.
        if (!creator && pkg.module.startsWith(MADE_PREFIX)) {
            throw new HttpError(400, `${pkg.module}: names starting with made- are for drop-ins Pi makes with extension_create. Rename the module.`);
        }

        const replaces = this.dropInReplaces(pkg);

        if (replaces.length > 0 && !replace) {
            return { file: pkg.module, installed: false, replaces };
        }

        this.config.setExtensionEnabled(pkg.module, false);

        if (this.loader.files().includes(pkg.module)) {
            await this.loader.apply(pkg.module);
        }

        writePackage(pkg, this.#dropInFolder());
        await this.#refreshClients();
        this.notice("info", `${user.name} installed the drop-in ${pkg.module} (off until turned on).`);

        return { file: pkg.module, installed: true, replaces };
    }

    /**
     * Remove a drop-in (PP-372: Settings › Extensions' Remove, `app_action extensions.remove`; PP-369's Undo past a made
     * drop-in's first version): switched off and uninstalled first, then its module `<name>.ts`, the files named for it
     * (`<name>.js`) and its folder `<name>/` are deleted from the drop-in folder. Its data in
     * `<data>/extension-data/<name>/` stays unless `data` (then it goes too). The owner's; never a built-in module (a
     * drop-in named like one, never loaded, can be removed). Answers what went, and where its data is.
     */
    async removeDropIn(
        user: User,
        given: string,
        { data = false }: { data?: boolean } = {},
    ): Promise<{ file: string; removed: string[]; data: { folder: string; kept: boolean; existed: boolean } }> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner removes extensions.");
        }

        const file = given.trim().endsWith(".ts") ? given.trim() : `${given.trim()}.ts`;
        const name = file.slice(0, -".ts".length);
        const module = this.loader.list().find((each) => each.file === file);
        const clash = this.loader.nameClashes().some((each) => each.file === file);

        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name) || (module?.source !== "drop-in" && !clash)) {
            throw new HttpError(404, `There is no drop-in ${file}.`);
        }

        if (module !== undefined) {
            this.config.setExtensionEnabled(file, false);
            await this.loader.apply(file);
        }

        const removed = removeModule(file, this.#dropInFolder());
        const folder = join(this.dataDir, "extension-data", name);
        const existed = existsSync(folder);

        if (data && existed) {
            rmSync(folder, { recursive: true, force: true });
            this.#extensionData.forget(name);
        }

        await this.#refreshClients();
        this.notice("info", `${user.name} removed the drop-in ${file}.`);

        return { file, removed, data: { folder, kept: existed && !data, existed } };
    }

    #dropInFolder(): string {
        const folder = this.loader.dropInFolder;

        if (folder === undefined) {
            throw new HttpError(409, "This pi-phone has no drop-in folder.");
        }

        return folder;
    }

    async setExtensionEnabled(user: User, file: string, enabled: boolean, { byPolicy = false }: { byPolicy?: boolean } = {}): Promise<void> {
        const module = this.loader.list().find((each) => each.file === file);

        if (module === undefined) {
            throw new HttpError(404, `There is no extension module ${file}`);
        }

        // A role's policy (PP-22): who may turn extensions on and off, and which stay off without their permission.
        if (!byPolicy) {
            const refusal = this.policy.refusal("extensions.manage") ?? (enabled && POLICY_EXTENSIONS[file] !== undefined ? this.policy.refusal(POLICY_EXTENSIONS[file]!) : undefined);

            if (refusal !== undefined) {
                throw new HttpError(403, refusal);
            }
        }

        if (module.required && !enabled) {
            throw new HttpError(400, `${module.title} is required and cannot be turned off`);
        }

        if (module.enabled === enabled) {
            return;
        }

        this.config.setExtensionEnabled(file, enabled);

        try {
            await this.loader.apply(file);
        } catch (error) {
            if (error instanceof Refused) {
                throw new HttpError(409, `${module.title} is on but refused: ${describe(error)}`);
            }

            throw new HttpError(
                500,
                `${module.title} is on but failed to load: ${describe(error)}`,
            );
        } finally {
            await this.#refreshClients();
        }

        this.notice(
            enabled ? "info" : "warning",
            `${user.name} turned ${module.title} ${enabled ? "on" : "off"}.`,
        );
    }

    async reloadExtension(file: string): Promise<void> {
        const module = this.loader.list().find((each) => each.file === file);

        if (module === undefined) {
            throw new HttpError(404, `There is no extension module ${file}`);
        }

        if (!module.enabled) {
            throw new HttpError(409, `${module.title} is off`);
        }

        try {
            await this.loader.reload(file);
        } catch (error) {
            if (error instanceof Refused) {
                throw new HttpError(409, `${module.title} is refused: ${describe(error)}`);
            }

            throw new HttpError(500, `${module.title} failed to load: ${describe(error)}`);
        } finally {
            await this.#refreshClients();
        }
    }

    /** The owner changes who may allow risky calls. */
    /** The owner's hourly limit for every session's messages to other sessions: a number, or null for none. */
    async setSessionSendLimit(user: User, limit: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        this.config.sessionSendLimit = checkSendLimit(limit);
        await this.#refreshClients();
    }

    /** Minutes a session is idle before it is captured into the wiki, or null: only when asked (`para-capture.ts`). */
    async setWikiCaptureMinutes(user: User, minutes: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (minutes !== null && (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
            throw new HttpError(400, "Capture after a whole number of idle minutes from 1 to 1440, or null for only when asked.");
        }

        this.config.wikiCaptureMinutes = minutes;
        await this.#refreshClients();
    }

    /**
     * The Jev model that ranks the wiki's search (PP-312, Menu › Wiki): one of the Jev models OpenRouter offers, "off"
     * (the search's own order), or "default" (typesafe/jev-1.14 when OpenRouter is signed in). The owner's.
     */
    async setWikiRerankModel(user: User, model: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        await this.#setWikiRerankModel(model);
    }

    async #setWikiRerankModel(model: unknown): Promise<void> {
        if (model === "off" || model === null) {
            this.config.wikiRerankModel = null;

            return;
        }

        if (model === "default") {
            this.config.wikiRerankModel = undefined;

            return;
        }

        if (typeof model !== "string" || !JEV_ID.test(model)) {
            throw new HttpError(400, "Rank with Jev takes a Jev model's OpenRouter id (typesafe/jev-1.14), off, or default.");
        }

        if ((await this.models.getAuth("openrouter"))?.auth.apiKey === undefined) {
            throw new HttpError(400, "Sign in to OpenRouter first (Settings › Providers): Jev runs on its key.");
        }

        const listed = await this.jevModels.list().catch((error: unknown) => {
            throw new HttpError(502, error instanceof Error ? error.message : String(error));
        });

        if (!listed.some((each) => each.id === model)) {
            throw new HttpError(400, `${model} is not one of the Jev models OpenRouter offers (${listed.map((each) => each.id).join(", ")}).`);
        }

        this.config.wikiRerankModel = model;
    }

    /**
     * The model that describes images in documents (PP-49): one of the person's signed-in models that reads images, or
     * none. Nobody's model is used for it unless chosen here.
     */
    /** The design systems Pi may design with (Menu › Design system): the person's own first, then OpenDesign's. */
    designSystems(): DesignSystems {
        this.#designOn();

        return listDesignSystems(this.dataDir);
    }

    /** Design systems are the Design & video extension's (PP-247): with it off, there is no setting to change. */
    #designOn(): void {
        if (!this.loader.enabled(DESIGN_MODULE)) {
            throw new HttpError(409, "Design & video is off: turn it on in Settings › Extensions first.");
        }
    }

    /** The design system Pi uses unless asked otherwise (`design.default`), by its id, or null for none. */
    async setDesignSystem(user: User, id: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        this.#designOn();

        if (id !== null && (typeof id !== "string" || !DESIGN_SYSTEM_ID.test(id))) {
            throw new HttpError(400, "A design system is named by its id (lowercase letters, digits and hyphens), or null for none.");
        }

        if (id !== null && findDesignSystem(this.dataDir, id) === undefined) {
            throw new HttpError(404, `There is no design system "${id}".`);
        }

        this.config.designSystem = id ?? undefined;
        await this.#refreshClients();
    }

    /** What Pi's prompt says of the default design system, or undefined for none. */
    designSystemPrompt(): string | undefined {
        return designSystemPrompt(this.dataDir, this.config.designSystem);
    }

    async setDocsImageModel(user: User, model: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (model === null) {
            this.config.docsImageModel = null;

            return;
        }

        const ref = (() => {
            try {
                return resolveModel(this.models, String(model), this.signInNeeded);
            } catch (error) {
                throw new HttpError(400, error instanceof Error ? error.message : String(error));
            }
        })();

        if (!this.models.getModel(ref.provider, ref.modelId)?.input.includes("image")) {
            throw new HttpError(400, `${ref.provider}/${ref.modelId} does not read images.`);
        }

        this.config.docsImageModel = `${ref.provider}/${ref.modelId}`;
    }

    /** The image model `image_generate` uses (Settings › Images, PP-275): one of the signed-in image models, or null for the default. */
    async setImageModel(user: User, model: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (model !== null && (typeof model !== "string" || model.trim() === "")) {
            throw new HttpError(400, "The image model is provider/model, or null for the default.");
        }

        this.config.imageModel = await this.images.check(model === null ? null : model.trim());
        await this.#refreshClients();
    }

    /** The model `video_generate` makes videos with (Menu › Videos, PP-298): one OpenRouter lists, or null for the default. */
    async setVideoModel(user: User, model: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (model !== null && typeof model !== "string") {
            throw new HttpError(400, "The video model is an OpenRouter model id, or null for the default.");
        }

        try {
            this.config.videoModel = await this.videos.checkMake(model);
        } catch (error) {
            throw new HttpError(400, error instanceof Error ? error.message : String(error));
        }

        await this.#refreshClients();
    }

    /**
     * A voice's sample for Menu › Audio's play button (PP-307): a sentence in the person's language read by the speaking
     * model set now, made once as an m4a under the data folder and kept (`audio-samples/<model>-<voice>-<language>.m4a`).
     */
    async audioSample(user: User, voice: string): Promise<string> {
        if (!ALL_VOICES.includes(voice)) {
            throw new HttpError(400, `${voice} is not a voice: ${ALL_VOICES.join(", ")}.`);
        }

        const language = resolveLanguage(user.language, this.config.voice.language === "auto" ? undefined : this.config.voice.language);
        const { model, account } = this.audio.speakChoice({ voice });

        // Muse (PP-667) reads in the voice audio_speak's style describes: OpenAI's voices have no sample of it.
        if (model === MUSE_SPEAK) {
            throw new HttpError(409, "Muse reads in the voice audio_speak's style describes: its voices have no samples here.");
        }

        const file = join(this.dataDir, "audio-samples", `${model}-${voice}-${language}.m4a`);

        if (existsSync(file)) {
            return file;
        }

        const engine = localEngine();

        if (engine === undefined) {
            throw new HttpError(409, "This server has no ffmpeg to make the sample with.");
        }

        const text = AUDIO_SAMPLES[language];
        const read = await this.audio.speakPart(text, { model, voice, account });
        // xAI's voice may send mp3 (PP-666): ffmpeg reads it as it is.
        const wav = read.encoded === undefined ? `${file}.wav` : `${file}.${read.encoded.mimeType.includes("mpeg") ? "mp3" : "audio"}`;

        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(wav, read.encoded === undefined ? wavOf(read.pcm) : read.encoded.data);

        try {
            await promisify(execFile)(engine.ffmpeg, m4aArgs(wav, file), { timeout: 60_000 });
        } finally {
            rmSync(wav, { force: true });
        }

        return file;
    }

    /** Menu › Audio (PP-307): the transcription model, the speaking model or the default voice; null for the default. */
    async setAudioChoice(user: User, key: "transcribeModel" | "speakModel" | "voice", value: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        // Google Antigravity's transcription is one only while it is signed in (PP-557).
        // Another ChatGPT or Antigravity account's (`openai-codex~work/gpt-4o-transcribe`) while it is signed in.
        const allowed: readonly string[] = key === "transcribeModel" ? await this.audio.transcribeModels() : key === "speakModel" ? await this.audio.speakModels() : ALL_VOICES;

        if (value !== null && (typeof value !== "string" || !allowed.includes(value))) {
            throw new HttpError(400, `Choose one of: ${allowed.join(", ")}, or none for the default.`);
        }

        this.config.setAudioChoice(key === "transcribeModel" ? "audioTranscribeModel" : key === "speakModel" ? "audioSpeakModel" : "audioVoice", value);
        await this.#refreshClients();
    }

    /** The model `video_ask` watches with (Menu › Videos, PP-297): one OpenRouter lists as taking video, or null for the default. */
    async setVideoAskModel(user: User, model: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (model !== null && typeof model !== "string") {
            throw new HttpError(400, "The video model is an OpenRouter model id, or null for the default.");
        }

        try {
            this.config.videoAskModel = await this.videos.checkAsk(model);
        } catch (error) {
            throw new HttpError(400, error instanceof Error ? error.message : String(error));
        }

        await this.#refreshClients();
    }

    /** The signed-in models that read images, for the Documents page's choice (provider/modelId). */
    imageModels(): string[] {
        return modelList(this.models, this.signInNeeded)
            .filter((model) => model.signIn !== true && this.models.getModel(model.provider, model.id)?.input.includes("image"))
            .map((model) => `${model.provider}/${model.id}`);
    }

    /** Describe an image with the chosen model (none chosen: undefined); its cost counts in Spend with the wiki's search. */
    async describeImage(mime: string, data: string, prompt: string): Promise<{ model: string; text: string } | undefined> {
        const chosen = this.config.docsImageModel;

        if (chosen === null) {
            return undefined;
        }

        const ref = resolveModel(this.models, chosen, this.signInNeeded);
        const model = this.models.getModel(ref.provider, ref.modelId);

        if (model === undefined) {
            throw new Error(`${chosen} is not available.`);
        }

        const reply = await this.models.completeSimple(
            model,
            { messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image", data, mimeType: mime }], timestamp: Date.now() }] },
            // A picture's description for search never waits for a provider's limit (`limit-gate.ts`).
            noWait({ maxTokens: 400, cacheRetention: "none" as const }),
        );

        this.spend.wikiUsed({ model: chosen, tokens: reply.usage.totalTokens, cost: reply.usage.cost.total });

        if (reply.stopReason === "error" || reply.stopReason === "aborted") {
            throw new Error(reply.errorMessage ?? reply.stopReason);
        }

        return { model: chosen, text: reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("").trim() };
    }

    /**
     * What Pi's browser does when a page asks for a permission (Settings › Pi's browser › Permissions, PP-376): deny or
     * ask. The owner's.
     */
    setBrowserPermissions(user: User, mode: unknown): void {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (!PERMISSION_MODES.includes(mode as PermissionMode)) {
            throw new HttpError(400, "Permissions pages ask for are deny or ask.");
        }

        this.config.browserPermissions = mode as PermissionMode;
    }

    /**
     * How Pi calls its tools in every session (PP-379): on (directly, or from codemode scripts) or only (from scripts
     * alone). The owner's; tabs hear of it, and each session's next request follows it.
     */
    async setCodemodeMode(user: User, mode: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (!CODEMODE_MODES.includes(mode as CodemodeMode)) {
            throw new HttpError(400, `How Pi calls its tools is ${CODEMODE_MODES.join(" or ")}.`);
        }

        this.config.codemodeMode = mode as CodemodeMode;
        await this.#refreshClients();
    }

    /** Whether browser_eval runs scripts that read the page (Settings › Pi's browser, PP-244). The owner's. */
    setBrowserEval(user: User, on: unknown): void {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "Scripts that read the page are on (true) or off (false).");
        }

        this.config.browserEval = on;
    }

    /**
     * Whether Pi's browser's tabs keep a network log (Settings › Pi's browser › Network, PP-635): on, every open tab
     * records from now; off, every tab's Network is turned off and its log forgotten. The owner's.
     */
    async setBrowserNetwork(user: User, on: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "The network recorder is on (true) or off (false).");
        }

        if (on === this.config.browserNetwork) {
            return;
        }

        this.config.browserNetwork = on;

        for (const browser of this.#browsers.values()) {
            await browser.networkChanged().catch((error: unknown) => this.#log(`browser: network recorder ${on ? "on" : "off"}: ${describe(error)}`));
        }
    }

    /**
     * The Chrome relay (Settings › Pi's browser, PP-636, the setting browser.relay): off stops every relay (a session
     * using one lets go) and hides its machine tool. The owner's.
     */
    setBrowserRelay(user: User, on: unknown): void {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "The Chrome relay is on (true) or off (false).");
        }

        this.config.browserRelay = on;

        if (!on) {
            for (const host of this.#relays.values()) {
                host.stop("the setting browser.relay is off");
            }
        }
    }

    /** Settings › Hooks (PP-419, `hooks.ts`): each hook, on or off, and the built-in behaviours beside them. The owner's. */
    hooksView(user: User): HooksView {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        return {
            hooks: HOOKS.map((hook) => ({ id: hook.id, title: hook.title, does: hook.does, when: hook.when, default: hook.default, on: this.config.hookOn(hook.id) })),
            builtIn: [
                { id: "wikiCapture", setting: "wiki.captureMinutes", minutes: this.config.wikiCaptureMinutes },
                { id: "autoCompact", setting: "sessions.compactAt", at: this.config.compactAt },
                { id: "compactBeforeExpiry", setting: "sessions.compactBeforeExpiry", on: this.config.selfCompact.beforeExpiry },
                { id: "askBeforeRisky", setting: null },
            ],
        };
    }

    /** Turn one hook on or off (Settings › Hooks, `setting_change hooks.<id>`). The owner's. */
    setHook(user: User, id: string, on: unknown): void {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (!isHookId(id)) {
            throw new HttpError(404, `No hook ${id}: the hooks are ${HOOK_IDS.join(", ")}.`);
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "A hook is on (true) or off (false).");
        }

        this.config.setHookOn(id, on);
    }

    /**
     * What Pi's browser on the phone does when a page opens a window (Settings › Pi's browser, PP-249): allow, ask or off.
     * The phone's WebView is told at once. The owner's.
     */
    setBrowserPopups(user: User, mode: unknown): void {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (!POPUP_MODES.includes(mode as PopupMode)) {
            throw new HttpError(400, "Windows pages open are allow, ask or off.");
        }

        this.config.browserPopups = mode as PopupMode;
        void this.#phoneWebView?.popupsChanged().catch((error: unknown) => this.#log(`browser: telling the phone popups is ${String(mode)}: ${String(error)}`));
    }

    /**
     * The phone's WebView says a page asks to open a window (`POST /api/phone/browser-window`, PiBrowser.java): the
     * browser whose tab asked decides (PP-249).
     */
    phoneBrowserWindow(body: { opener?: unknown; tab?: unknown; gesture?: unknown }): void {
        if (this.#phoneWebView === undefined) {
            throw new HttpError(409, "Pi's browser here is not the phone's.");
        }

        if (typeof body.opener !== "string" || typeof body.tab !== "string" || !/^pi-browser-[0-9a-f-]{36}$/.test(body.tab) || typeof body.gesture !== "boolean") {
            throw new HttpError(400, "A window is asked for with opener, tab and gesture.");
        }

        this.#phoneWebView.windowAsked({ opener: body.opener, tab: body.tab, gesture: body.gesture });
    }

    /** The run model for `browser_run` (Settings › Browser), for every session, or one session's own ("inherit": none). */
    async setBrowserRunModel(user: User, model: unknown, id?: ConversationId): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (!(model === "session" || (id !== undefined && model === "inherit") || (typeof model === "string" && JEV_ID.test(model)))) {
            throw new HttpError(400, "The run model is \"session\" (the session's own model) or a Jev model's OpenRouter id, like typesafe/jev-1.13.");
        }

        if (id === undefined) {
            this.config.browserRunModel = model as string;

            return;
        }

        await this.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(id)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            if (model === "inherit") {
                delete meta.browserRunModel;
            } else {
                meta.browserRunModel = model as string;
            }
        }, context);
    }

    /** Self-compaction for every session (PP-473): `tool`, `remindAt` or `beforeExpiry`. The owner's. */
    async setSelfCompact(user: User, part: unknown, value: unknown): Promise<void> {
        this.selfCompact.set(user, String(part), value);
        await this.#refreshClients();
    }

    /** How long a session's prompt cache lasts (PP-475): its own setting, else the setting for all; a subagent follows its session. */
    cacheRetentionOf(id: ConversationId): CacheRetentionChoice {
        return this.sessionMeta(this.rootOf(id))?.cacheRetention ?? this.config.cacheRetention;
    }

    /** How long every session's prompt cache lasts (PP-475): short or long. The owner's. */
    async setCacheRetention(user: User, value: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        this.config.cacheRetention = checkCacheRetention(value, false);
        await this.#refreshClients();
    }

    /**
     * Whether Total Recall reads entries recorded while a session ran on another provider, and sends them to the one it
     * runs on now (PP-651): on (the default) or off. The owner's: it decides where a session's words go.
     */
    async setCrossProviderRecall(user: User, value: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof value !== "boolean") {
            throw new HttpError(400, "crossProviderRecall is true or false");
        }

        this.config.crossProviderRecall = value;
        await this.#refreshClients();
    }

    /**
     * How a CI watch's report or an async interview's answers go while Pi works (PP-761, `deliver.ts`): steer, into the
     * running turn at its next step (the default), or queue, after the run. The owner's. A report on its way keeps how it
     * was sent; the next send goes the new way.
     */
    async setDelivery(user: User, kind: unknown, mode: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (!DELIVERY_KINDS.includes(kind as DeliveryKind)) {
            throw new HttpError(400, "What is delivered is ciWatch or interview.");
        }

        if (!DELIVERY_MODES.includes(mode as DeliveryMode)) {
            throw new HttpError(400, "A delivery is steer or queue.");
        }

        this.config.setDelivery(kind as DeliveryKind, mode as DeliveryMode);
        await this.#refreshClients();
    }

    /** Whether the cache keeper warms a 5-minute prompt cache while a tool runs (PP-209): on or off. The owner's: it spends. */
    async setCacheKeeper(user: User, value: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof value !== "boolean") {
            throw new HttpError(400, "The cache keeper is on (true) or off (false).");
        }

        this.config.cacheKeeper = value;
        await this.#refreshClients();
    }

    /** Whether the cache keeper warms subscription (OAuth) accounts too (PP-209). The owner's: it uses their plans. */
    async setCacheKeeperSubscriptions(user: User, value: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof value !== "boolean") {
            throw new HttpError(400, "Warming subscription accounts is on (true) or off (false).");
        }

        this.config.cacheKeeperSubscriptions = value;
        await this.#refreshClients();
    }

    /** One session's own prompt cache: short, long, or "inherit" (the setting for all). The owner's: it changes what Pi spends. */
    async setSessionCacheRetention(id: ConversationId, user: User, value: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        const retention = checkCacheRetention(value, true);
        const root = this.rootOf(id);

        await this.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(root)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            if (retention === "inherit") {
                delete meta.cacheRetention;
            } else {
                meta.cacheRetention = retention;
            }
        }, context);
    }

    /**
     * The session each task session runs a task for (PP-718): the one that ran it with task_run and hears its reports
     * (the run's `reportTo`), by session id. Read from the boards' runs, once for a whole session list.
     */
    taskRunReporters(): Map<number, number> {
        return new Map([...this.#boardsStore().runReporters()].map(([session, reportTo]) => [Number(session), Number(reportTo)]));
    }

    /** The board task each session works on, by its id (PP-724: the Grid's sectors say how far and what waits). */
    sessionTasks(): Map<number, { ref: string; title: string; state: TaskState; blocked?: string; done: number; of: number }> {
        return new Map([...this.#boardsStore().workerTasks()].map(([session, task]) => [Number(session), task]));
    }

    /** A session's board tasks in `states` (PP-473: what its self-compaction keeps). */
    boardTasksOf(conversationId: string, states: readonly TaskState[]): Task[] {
        return this.#boardsStore().tasksOfSession(conversationId, states);
    }

    /** When every session compacts by itself (PP-78): a percentage, or "full". The owner's. */
    async setCompactAt(user: User, value: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        this.config.compactAt = checkCompactAt(value, false);
        await this.#refreshClients();
    }

    /** One session's own auto-compact: a percentage, "full", or "inherit" (the setting for all). Whoever steers it. */
    async setSessionCompactAt(id: ConversationId, user: User, value: unknown): Promise<void> {
        this.requireSee(user, id);
        await this.requireDriver(id, user);
        const at = checkCompactAt(value, true);
        const root = this.rootOf(id);

        await this.commitAs(user, id, "drive", async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(root)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            if (at === "inherit") {
                delete meta.compactAt;
            } else {
                meta.compactAt = at;
            }
        });
    }

    /**
     * What of the wiki comes with a person's message (PP-276, the wiki `relevant`, which the owner picks): the pages that
     * match it, as one text part (`WIKI_BLOCK`); undefined when there is none, or the wiki is not `relevant` for this
     * session. What other sessions write is not this session's business: no word of it comes. A wiki that cannot answer adds nothing and says why
     * in the log: the message goes all the same.
     */
    async wikiFor(id: ConversationId, message: string): Promise<string | undefined> {
        if (this.contextPolicy(id).wiki !== "relevant") {
            return undefined;
        }

        try {
            const cwd = this.cwdOf(id);
            const pages = message.trim() === "" ? [] : await this.para.relevant(message, cwd.startsWith("machine:") ? this.defaultCwd : cwd);

            if (pages.length === 0) {
                return undefined;
            }

            const lines = pages.map((page) =>
                [`- ${page.path}: ${page.title} (${page.freshness}). ${page.line}`, ...page.questions.map((question) => `  Open: ${question.slice(6)}`)].join("\n"),
            );

            return [
                `${WIKI_BLOCK}${pages.map((page) => page.path).join(" ")}">`,
                "Wiki pages that match this message (the app's search, not the person's words; read one with wiki_read):",
                ...lines,
                "</wiki-pages>",
            ].join("\n");
        } catch (error) {
            this.#log(`wiki pages for a message: ${describe(error)}`);

            return undefined;
        }
    }

    /** What of the wiki, secrets, and skills goes into a session's prompt (PP-276): its own choices over every session's. */
    contextPolicy(id: ConversationId): ContextPolicy {
        return resolveContextPolicy(this.config.contextPolicy, this.sessionMeta(this.rootOf(id))?.contextPolicy);
    }

    /**
     * One part of what goes into the prompt (`context-policy.ts`), for every session, or one session's own ("inherit": the
     * setting for every session). The owner's. A change shows from the session's next request; what its context already
     * holds stays until it is compacted.
     */
    async setContextPart(user: User, part: ContextPart, value: unknown, id?: ConversationId): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (!CONTEXT_PARTS.includes(part)) {
            throw new HttpError(400, `The prompt's parts are ${CONTEXT_PARTS.join(", ")}.`);
        }

        if (id !== undefined && value === "inherit") {
            await this.#setSessionContextPart(id, part, undefined);

            return;
        }

        let mode: string;

        try {
            mode = contextMode(part, value);
        } catch (error) {
            throw new HttpError(400, `${describe(error)}${id === undefined ? "" : " Or inherit, the setting for every session."}`);
        }

        if (id === undefined) {
            this.config.setContextPart(part, mode);
            await this.#refreshClients();

            return;
        }

        await this.#setSessionContextPart(id, part, mode);
    }

    /**
     * A session's selection of extensions as its `tools` says (PP-276): `all` leaves the deferred tools' extension out, so
     * every tool is offered; `load` keeps it. Done before each message, and when the session's own choice changes. A
     * session with an explicit list of extensions (the wiki's capture) keeps it.
     */
    async syncTools(id: ConversationId): Promise<void> {
        const all = this.contextPolicy(id).tools === "all";
        const stored = (await this.harness.snapshot(AgentDoc, id, context))?.extensions;

        if (Array.isArray(stored) || all === (stored?.remove?.includes(DEFERRED_EXTENSION) ?? false)) {
            return;
        }

        await this.harness.commit(async (tx) => {
            const agent = await tx.doc(AgentDoc, id);
            const now = agent.extensions;

            if (Array.isArray(now)) {
                return;
            }

            const remove = (now?.remove ?? []).filter((name) => name !== DEFERRED_EXTENSION);
            const next = { ...(now?.add === undefined ? {} : { add: now.add }), ...(all ? { remove: [...remove, DEFERRED_EXTENSION] } : remove.length === 0 ? {} : { remove }) };

            if (Object.keys(next).length === 0) {
                delete agent.extensions;
            } else {
                agent.extensions = next;
            }
        }, context);
    }

    /** The model and thinking level Pi starts a conversation's subagents on (PP-281): its session's own over every session's. */
    subagentDefaults(id: ConversationId): ResolvedSubagentDefaults {
        return resolveSubagentDefaults(this.config.subagentDefaults, this.sessionMeta(this.rootOf(id))?.subagentDefaults);
    }

    /**
     * One part of the model and thinking level Pi starts subagents on (PP-281), for every session ("session": each
     * session's own model or level, as before) or one session's own ("inherit": every session's; "session": its own model
     * or level). The owner's. Subagents already running keep theirs.
     */
    async setSubagentDefault(user: User, part: SubagentPart, value: unknown, id?: ConversationId): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (!SUBAGENT_PARTS.includes(part)) {
            throw new HttpError(400, `The subagents' parts are ${SUBAGENT_PARTS.join(", ")}.`);
        }

        const plain = (word: string) => (id === undefined ? word === SESSION : word === "inherit");
        let chosen: string | undefined;

        if (typeof value !== "string") {
            throw new HttpError(400, part === "model" ? "Send a model as provider/modelId, or session." : `Send a thinking level: ${THINKING_LEVELS.join(", ")}, or session.`);
        }

        if (plain(value)) {
            chosen = undefined;
        } else if (value === SESSION) {
            chosen = SESSION;
        } else if (part === "model") {
            const slash = value.indexOf("/");
            const found = slash > 0 ? this.models.getModel(value.slice(0, slash), value.slice(slash + 1)) : undefined;

            if (found === undefined) {
                throw new HttpError(400, `${value} is not a model Pi knows (provider/modelId).`);
            }

            chosen = `${found.provider}/${found.id}`;
        } else if (isThinkingLevel(value)) {
            chosen = value;
        } else {
            throw new HttpError(
                400,
                id === undefined
                    ? `Thinking is one of ${THINKING_LEVELS.join(", ")}, or session.`
                    : `Thinking is one of ${THINKING_LEVELS.join(", ")}, session, or inherit.`,
            );
        }

        if (id === undefined) {
            this.config.setSubagentDefault(part, chosen);
            await this.#refreshClients();

            return;
        }

        const root = this.rootOf(id);

        await this.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(root)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            const next = withPart(meta.subagentDefaults, part, chosen);

            if (next === undefined) {
                delete meta.subagentDefaults;
            } else {
                meta.subagentDefaults = next;
            }
        }, context);
    }

    /**
     * The models Pi may use, in words, for its `models` tool (PP-281): by provider, with the account's plan windows (as
     * Settings › Providers shows them, asked afresh), then each model: whether it can be used now, its context, highest
     * thinking, price, and whether subagents may use it. At most 40 models: a query narrows them.
     */
    async modelsReport(query: string | undefined, available: boolean, options: { caller?: ConversationId; favorites?: boolean } = {}): Promise<string> {
        const words = (query ?? "").toLowerCase().split(/\s+/).filter((word) => word !== "");
        const allowed = this.config.subagentModels;
        const defaults = this.config.subagentDefaults;
        // The person the calling session works for: their starred models (PP-350).
        const requester = options.caller === undefined ? undefined : this.attribution.requesterOf(options.caller);
        const person = requester === undefined ? undefined : this.config.userById(requester);
        const starred = new Set(person?.favoriteModels ?? []);

        if (options.favorites === true && person === undefined) {
            throw new Error("Nobody asked for this work, so there are no favorites to list.");
        }

        const listed = (await this.modelList()).filter(
            (model) =>
                (options.favorites !== true || starred.has(`${model.provider}/${model.id}`)) &&
                words.every((word) => `${model.provider}/${model.id} ${model.name}`.toLowerCase().includes(word)),
        );
        const rows: { provider: string; line: string }[] = [];

        for (const model of listed) {
            const problem = await this.providers.problem({ provider: model.provider, modelId: model.id });

            if (available && problem !== undefined) {
                continue;
            }

            const full = this.models.getModel(model.provider, model.id);
            const spec = `${model.provider}/${model.id}`;
            const price =
                full === undefined || (full.cost.input === 0 && full.cost.output === 0) ? "" : `, $${String(full.cost.input)} in / $${String(full.cost.output)} out per M tokens`;
            const marks = [
                ...(starred.has(spec) ? [`a favorite of ${person!.name}`] : []),
                ...(defaults.model === spec ? ["the subagents' model"] : []),
                ...(allowed.includes(spec) ? ["allowed for subagents"] : []),
            ];

            rows.push({
                provider: model.provider,
                line: `- ${spec} (${model.name}): ${problem === undefined ? "ready" : `not usable now: ${problem}`}; ${String(Math.round(model.contextWindow / 1000))}k context; thinking up to ${model.levels.at(-1) ?? "off"}${price}${marks.length === 0 ? "" : `; ${marks.join(", ")}`}`,
            });
        }

        if (rows.length === 0) {
            if (options.favorites === true) {
                return `${person!.name} has starred no model${words.length === 0 ? "" : ` that matches ${query ?? ""}`}${available ? " that is ready now" : ""}: Settings › Providers › Favorite models, or the setting models.favorites.`;
            }

            return words.length === 0 ? "No models: sign in to a provider in Settings › Providers." : `No models match ${query ?? ""}.`;
        }

        const shown = rows.slice(0, 40);
        const lines: string[] = [];

        for (const provider of [...new Set(shown.map((row) => row.provider))]) {
            const windows = await this.#usageWindows(provider).catch(() => undefined);
            const plan =
                windows === undefined || windows.length === 0
                    ? ""
                    : `: ${windows.map((each) => `${each.label} ${String(Math.round(each.usedPercent))}% used${each.resetsAt === undefined ? "" : `, resets in ${untilText(each.resetsAt - Date.now())}`}`).join("; ")}`;

            lines.push(`${provider}${plan}`, ...shown.filter((row) => row.provider === provider).map((row) => row.line));
        }

        return [
            ...lines,
            ...(rows.length > shown.length ? [`And ${String(rows.length - shown.length)} more: narrow with query.`] : []),
            `Subagents start on ${defaults.model ?? "their session's model"}${defaults.thinking === undefined ? "" : `, thinking ${defaults.thinking}`} unless a session has its own (Menu › Subagents).`,
        ].join("\n");
    }

    async #setSessionContextPart(id: ConversationId, part: ContextPart, mode: string | undefined): Promise<void> {
        const root = this.rootOf(id);

        await this.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(root)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            const own: Record<string, string> = { ...meta.contextPolicy };

            if (mode === undefined) {
                delete own[part];
            } else {
                own[part] = mode;
            }

            if (Object.keys(own).length === 0) {
                delete meta.contextPolicy;
            } else {
                meta.contextPolicy = own as Partial<ContextPolicy>;
            }
        }, context);

        if (part === "tools") {
            await this.syncTools(root);
        }
    }

    /** One session's own limit: a number, null for none, or "inherit" for the owner's setting. */
    async setSendLimit(id: ConversationId, user: User, limit: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        const value = limit === "inherit" ? undefined : checkSendLimit(limit);

        await this.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(id)];

            if (meta === undefined) {
                throw new HttpError(404, "There is no such session.");
            }

            if (value === undefined) {
                delete meta.sendLimit;
            } else {
                meta.sendLimit = value;
            }
        }, context);
    }

    async setApprovalRule(user: User, rule: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (rule !== "anyone" && rule !== "others") {
            throw new HttpError(400, "approvalRule must be anyone or others");
        }

        if (rule === this.config.approvalRule) {
            return;
        }

        this.config.approvalRule = rule;
        await this.#refreshClients();
        this.notice(
            "info",
            rule === "others"
                ? `${user.name} made approvals need someone other than who asked.`
                : `${user.name} let anyone who can steer allow risky calls.`,
        );
    }

    /**
     * The theme and colors browsers start with until their person chooses (`config.themeDefault`): the owner's to set,
     * or `null` for the app's own. Everyone's tabs hear it in `hello`.
     */
    async setThemeDefault(user: User, choice: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner sets the default theme");
        }

        if (choice === null) {
            this.config.themeDefault = undefined;
        } else {
            const { look, colors } = (choice ?? {}) as { look?: unknown; colors?: unknown };

            if (
                typeof look !== "string" ||
                typeof colors !== "string" ||
                !THEME_ID.test(look) ||
                !THEME_ID.test(colors.replace(/@(dark|light)$/, ""))
            ) {
                throw new HttpError(
                    400,
                    "The default is { look, colors }: a theme's id and colors' id, or null",
                );
            }

            if (!this.themes.list().some((each) => each.id === look && each.usable)) {
                throw new HttpError(404, "No such theme");
            }

            // Colors that are not here (the desktop's, on a machine without Omarchy) would leave new browsers on none.
            if (!(await this.themes.hasColors(colors))) {
                throw new HttpError(404, "No such colors here");
            }

            this.config.themeDefault = { look, colors };
        }

        await this.#refreshClients();
    }

    /**
     * The owner's default after a theme went (removed in Appearance or the gallery, or its folder deleted): a theme that
     * is gone gives way to Pocket, and colors that went with it (its own) to the desktop's; with both gone, no default.
     * Everyone's tabs hear it.
     */
    async #themeDefaultStillHere(): Promise<void> {
        const before = this.config.themeDefault;

        // When the owner's themes could not be read at the start, they are not gone: keep the default for the next start.
        if (before === undefined || this.themes.failure !== undefined) {
            return;
        }

        try {
            const lookGone =
                before.look !== BASE_THEME &&
                !this.themes.list().some((each) => each.id === before.look);
            // The desktop's colors are the app's own default: they never go.
            const colorsGone =
                before.colors !== "desktop" && !(await this.themes.hasColors(before.colors));

            if (!lookGone && !colorsGone) {
                return;
            }

            const look = lookGone ? BASE_THEME : before.look;
            const colors = colorsGone ? "desktop" : before.colors;

            this.config.themeDefault =
                look === BASE_THEME && colors === "desktop" ? undefined : { look, colors };
            await this.#refreshClients();
        } catch (error) {
            this.#log(`The default theme could not be checked: ${describe(error)}`);
        }
    }

    /**
     * The owner picks the model and thinking level new sessions start with: a signed-in model, its level kept to one it
     * has. Null leaves it to the last model picked, as before there was a choice.
     */
    async setDefaultModel(user: User, choice: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (choice === null) {
            if (this.config.defaultModel !== undefined) {
                this.config.defaultModel = undefined;
                await this.#refreshClients();
            }

            return;
        }

        const asked = (typeof choice === "object" ? choice : {}) as {
            provider?: unknown;
            modelId?: unknown;
            thinkingLevel?: unknown;
        };

        if (
            typeof asked.provider !== "string" ||
            typeof asked.modelId !== "string" ||
            (asked.thinkingLevel !== undefined && !isThinkingLevel(asked.thinkingLevel))
        ) {
            throw new HttpError(
                400,
                `defaultModel must be null, or { provider, modelId, thinkingLevel? } with thinkingLevel one of ${THINKING_LEVELS.join(", ")}`,
            );
        }

        const model = this.models
            .getAvailableSnapshot()
            .find((each) => each.provider === asked.provider && each.id === asked.modelId);

        if (model === undefined) {
            throw new HttpError(
                400,
                `Model ${asked.provider}/${asked.modelId} is not available: sign in to its provider first.`,
            );
        }

        const thinkingLevel = clampThinkingLevel(
            model,
            (asked.thinkingLevel ?? "off") as ModelThinkingLevel,
        );
        const before = this.config.defaultModel;

        if (
            before?.provider === model.provider &&
            before.modelId === model.id &&
            before.thinkingLevel === thinkingLevel
        ) {
            return;
        }

        this.config.defaultModel = { provider: model.provider, modelId: model.id, thinkingLevel };
        await this.#refreshClients();
    }

    /**
     * Whether a provider's sign-in expired and needs a person to sign in again: the model menu and a session's model chip
     * mark its models, and subagents on another model are refused them (`resolveModel`). A session's own run still tries.
     */
    readonly signInNeeded = (provider: string): boolean =>
        this.providers.needsSignIn(provider) !== undefined;

    /**
     * The owner picks the models Pi may start subagents on besides their session's own (`provider/modelId`, models Pi
     * knows). Empty, the default: none, and the subagent tool offers Pi no choice of model at all. The tool is rebuilt
     * to match, so its description and parameters say what Pi may do. This replaces the whole list; the Providers sheet
     * changes one model at a time (`allowSubagentModel`).
     */
    async setSubagentModels(user: User, models: unknown): Promise<void> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (
            !Array.isArray(models) ||
            models.length > MAX_SUBAGENT_MODELS ||
            models.some((each) => typeof each !== "string")
        ) {
            throw new HttpError(
                400,
                `subagentModels must be a list of at most ${String(MAX_SUBAGENT_MODELS)} models, each provider/modelId`,
            );
        }

        const chosen: string[] = [];

        for (const spec of models as string[]) {
            const slash = spec.indexOf("/");
            const model =
                slash > 0
                    ? this.models.getModel(spec.slice(0, slash), spec.slice(slash + 1))
                    : undefined;

            if (model === undefined) {
                throw new HttpError(400, `${spec} is not a model Pi knows (provider/modelId).`);
            }

            const key = `${model.provider}/${model.id}`;

            if (!chosen.includes(key)) {
                chosen.push(key);
            }
        }

        await this.#saveSubagentModels(chosen);
    }

    /**
     * The owner allows one model for subagents, or stops allowing it, and keeps the rest as they are now: what the
     * Providers sheet sends, so two quick taps, or two tabs, never undo each other. The list is read and written with no
     * wait between, so changes that come together all count. A model stopped need not be one Pi still knows. Returns the
     * list as it is then.
     */
    async allowSubagentModel(
        user: User,
        model: unknown,
        allowed: unknown,
    ): Promise<readonly string[]> {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can do that");
        }

        if (typeof model !== "string" || typeof allowed !== "boolean") {
            throw new HttpError(400, "Send model (provider/modelId) and allowed (true or false).");
        }

        const current = this.config.subagentModels;
        let chosen = current.filter((each) => each !== model);

        if (allowed) {
            const slash = model.indexOf("/");
            const found =
                slash > 0
                    ? this.models.getModel(model.slice(0, slash), model.slice(slash + 1))
                    : undefined;

            if (found === undefined) {
                throw new HttpError(400, `${model} is not a model Pi knows (provider/modelId).`);
            }

            const key = `${found.provider}/${found.id}`;

            chosen = current.includes(key) ? [...current] : [...current, key];

            if (chosen.length > MAX_SUBAGENT_MODELS) {
                throw new HttpError(
                    400,
                    `At most ${String(MAX_SUBAGENT_MODELS)} models can be allowed for subagents.`,
                );
            }
        }

        await this.#saveSubagentModels(chosen);

        return this.config.subagentModels;
    }

    /**
     * Keep the models for subagents, rebuild the subagent tool to match, and tell the owner's tabs, the only ones whose
     * hello carries the list.
     */
    async #saveSubagentModels(chosen: readonly string[]): Promise<void> {
        const before = this.config.subagentModels;

        if (JSON.stringify(before) === JSON.stringify(chosen)) {
            return;
        }

        this.config.subagentModels = chosen;

        // The tool offers a model only while some are allowed: rebuilt now, for the next request of every session.
        if (this.loader.enabled(SUBAGENTS_FILE)) {
            try {
                await this.loader.reload(SUBAGENTS_FILE);
            } catch (error) {
                // A module's error can name the server's folders: the owner's to read.
                this.ownerNotice("error", `Subagents failed to reload: ${describe(error)}`);
            }
        }

        await this.#refreshClients((user) => user.role === "owner");
        // What changed: the checklist shows the rest.
        const added = chosen.filter((each) => !before.includes(each));
        const removed = before.filter((each) => !chosen.includes(each));
        const said = [
            ...(added.length === 0 ? [] : [`${added.join(", ")} allowed for subagents`]),
            ...(removed.length === 0
                ? []
                : [`${removed.join(", ")} no longer allowed for subagents`]),
        ];

        if (said.length > 0) {
            this.ownerNotice("info", `${said.join("; ")}.`);
        }
    }

    /** Send clients a fresh hello, every one or those of the people `to` names: what it carries changed. */
    async #refreshClients(to: (user: User) => boolean = () => true): Promise<void> {
        for (const client of this.#clients) {
            if (to(client.user)) {
                client.send("hello", this.#helloFor(client, await this.hello(client.user)));
            }
        }
    }

    // ─── Browser ────────────────────────────────────────────────────────────

    // ─── Shutdown ───────────────────────────────────────────────────────────

    /**
     * The PATH of commands on the phone: `officecli` when installed, ffmpeg and ffprobe the app carries (the media
     * tool's, PP-296), and `pi-ssh` (the app's machines, through its agent) first.
     */
    /**
     * Why Pi may not use the owner's MCP servers for what was asked last in session `id` (PP-527): they run as the owner,
     * so only for the owner's own messages (and the app's, with nobody asking), or a teammate's whose share lets Pi use
     * the machines; never for a local guest's.
     */
    #mcpRefusal(id: number): string | undefined {
        const requester = this.attribution.requesterOf(id as never);

        if (requester === undefined || this.config.userById(requester)?.role === "owner" || (this.#host !== undefined && teammateMayUseMachines(this.#host, id))) {
            return undefined;
        }

        return "Not for a guest's or a teammate's message: Pi uses the owner's MCP servers only for the owner (a share that allows the machines allows them too).";
    }

    /** Settings › MCP servers (PP-528): its methods, as the page, Pi's settings and the tests call them. */
    readonly mcpPage = {
        view: (): McpView => mcpView(this.#mcpHost()),
        save: (name: unknown, entry: unknown) => mcpSave(this.#mcpHost(), name, entry),
        enable: (name: string, enabled: boolean) => mcpEnable(this.#mcpHost(), name, enabled),
        remove: async (name: string) => {
            if (!this.mcpServers.remove(name)) {
                throw new HttpError(404, `There is no MCP server ${name}.`);
            }

            await this.mcp.reconnect(name);
        },
        importBlock: (text: unknown, replace: boolean) => mcpImport(this.#mcpHost(), text, replace),
        test: async (name: string, folder: unknown) => {
            const result = await mcpTest(this.#mcpHost(), name, folder);

            this.#mcpChanged();

            return result;
        },
        reconnect: async (name: string) => {
            await this.mcp.reconnect(name);
            this.#mcpChanged();
        },
        stop: async (name: string) => {
            await this.mcp.stop(name);
            this.#mcpChanged();
        },
        // OAuth (PP-530): a new sign-in stops the instances that used the old tokens.
        signIn: async (name: string) => {
            const started = await this.mcpOAuth.start(name);

            if (started.kind === "authorized") {
                await this.mcp.reconnect(name);
            }

            return started;
        },
        completeSignIn: async (name: string, pasted: unknown) => {
            await this.mcpOAuth.complete(name, pasted);
            await this.mcp.reconnect(name);
        },
        signOut: async (name: string) => {
            this.mcpOAuth.signOut(name);
            await this.mcp.reconnect(name);
        },
    };

    #mcpHost(): McpPageHost {
        return {
            servers: this.mcpServers,
            manager: this.mcp,
            cache: this.mcpTools,
            oauth: this.mcpOAuth,
            machines: () => this.machines.list().map((machine) => ({ id: machine.id, name: machine.name })),
            redact: (text) => this.secrets.redact(text),
        };
    }

    /** The owner's tabs hear that the MCP servers changed, and read them again. */
    #mcpChanged(): void {
        for (const client of this.#clients) {
            if (client.user.role === "owner") {
                client.send("mcp-servers", { at: Date.now() });
            }
        }
    }

    /** Where an MCP server runs (PP-524): the phone's daemon with the app's PATH, or a machine's; not Windows yet. */
    #mcpWhere(machineId: string | undefined): McpWhere {
        if (machineId === undefined) {
            return { connection: this.places.processConnection(undefined), home: this.#home, path: this.#toolPath() };
        }

        const machine = this.machines.ready(machineId);

        if (machine.remote!.platform === "windows") {
            throw new Error(`MCP servers do not run on Windows machines yet (${machine.name}): run it on the phone or a Linux or macOS machine.`);
        }

        // What bash gets in a session there: the tools pi-phone installed first on the PATH, and their variables.
        return {
            connection: this.places.processConnection(machineId),
            home: machine.remote!.home,
            pathFirst: `$HOME/${TOOLS_BIN}`,
            sessionEnv: sessionEnvOf(machine, this.machineTools.catalog),
        };
    }

    #toolPath(): string {
        const office = this.officecli.available() ? `${this.officecli.binDir}:` : "";
        const media = localEngine();

        return `${office}${media === undefined ? "" : `${dirname(media.ffmpeg)}:`}${join(this.machines.piSsh, "..")}:${process.env.PATH ?? ""}`;
    }

    /**
     * Resume the harness at `at`, its earliest sleep not yet due (PP-647, from pi-pocket 0.34.0 #561). The delay is
     * counted on the monotonic clock, so a clock jump makes it wrong: `#watchClock` arms it again.
     */
    #armWake(at: number | undefined): void {
        clearTimeout(this.#wakeTimer);
        this.#wakeTimer = undefined;
        this.#wakeAt = at;

        // The harness calls `onWake` from its open on: startup's work comes before any sleep runs, and startup's own
        // resume arms the wake.
        if (at === undefined || this.#closing !== undefined || !this.#resumed) {
            return;
        }

        // A delay longer than a timer holds is waited for in steps.
        const delay = Math.min(Math.max(0, at - this.now()), 2_147_483_647);

        this.#wakeTimer = setTimeout(() => {
            this.#wakeTimer = undefined;

            if (this.now() < at) {
                this.#armWake(at);

                return;
            }

            this.#resumeHarness();
        }, delay);
    }

    #resumeHarness(): void {
        if (this.#closing !== undefined || !this.#resumed) {
            return;
        }

        try {
            this.harness.resume();
        } catch (error) {
            this.#log(`Sleeping work could not be resumed: ${describe(error)}`);
        }
    }

    /**
     * Wake durable work whose time came while the device slept, and keep the wake for the rest on time (PP-647). Timers
     * run on the monotonic clock, which stops during a suspend on Linux and Android (a phone in Doze without the
     * battery exemption, a laptop's lid closed): a sleep's timer fires that much later than its wall-clock time, so a
     * scheduled message due during or after a night's suspend would wait for hours. When the clock moved further than
     * the timers did, the harness looks again for sleeps that are due, and the wake for the next one is armed again
     * from the clock.
     */
    #watchClock(): void {
        let wall = this.now();
        let monotonic = performance.now();

        this.#clockTimer = setInterval(() => {
            const jumped = this.now() - wall - (performance.now() - monotonic) > 1_000;

            wall = this.now();
            monotonic = performance.now();

            if (jumped) {
                this.#log(`clock: the clock moved ahead of the timers (a suspend): due work wakes now`);
                this.#armWake(this.#wakeAt);
                this.#resumeHarness();
            }
        }, this.#clockCheckMs);
        this.#clockTimer.unref();
    }

    close(): Promise<void> {
        this.#closing ??= (async () => {
            clearTimeout(this.#sessionsTimer);
            // Running now's beats stop for everyone who has it open (PP-728).
            this.#runningFollow();
            clearInterval(this.#browserSweep);
            clearInterval(this.#clockTimer);
            clearTimeout(this.#wakeTimer);
            // Web accounts' server and providers stop; their Chromes run on, as Pi's browser's do (PP-632).
            await this.#webauth?.stop({ browsers: false }).catch(() => {});
            // Muse's Chrome runs on too; its relay's timer goes (the kept times stop it after a restart).
            await this.#muse?.stop({ browsers: false }).catch(() => {});
            this.#museRelay?.close();
            // The sites' Chromes run on too (PP-670); their learning runs and sign-ins go.
            await this.#sites?.stop({ browsers: false, restarting: true }).catch(() => {});
            // Background work still running is recorded interrupted, its output kept (PP-731): the next start finds it so.
            await this.jobs.close();
            this.#antigravity.close();
            // First: a look at idle sessions that fired while the rest closes read a closed storage ("Session is closed").
            this.paraCapture.stop();
            this.sessionRoutes.close();
            // The last lines kept for the Grid are written down (PP-739), while the sessions are still known.
            this.sessionFeed.close();
            // The session search's build stops, its batch that runs ends, before the storage closes (PP-588).
            const searchClosed = this.sessionSearch.close();
            this.mediaSync.close();
            this.background.close();
            this.phoneControl.close();
            this.computerControl.close();
            this.#drivers.close();

            // The Chrome relay's hosts end with pi-phone, their tokens with them (PP-636).
            for (const host of this.#relays.values()) {
                host.stop("pi-phone's server stopped");
            }
            this.voice.endAll();
            // Each call's connection closed (bounded: one that OpenAI does not answer is ended) and what was said kept,
            // before the storage closes: a stopping server waits for no socket (PP-198).
            await this.voiceBridge.closeAll();
            await this.spend.voiceStored();
            this.themes.close();
            // No warm goes out after this; one on its way is counted before the storage closes (PP-209).
            await this.cacheKeeper.close();
            this.spend.close();
            this.limits.close();
            this.library.close();
            this.#boards?.close();
            this.#unsubscribeCommits?.();
            this.#unsubscribeApprovals?.();
            this.#unobserveApprovals?.();

            // Modules' cleanups may wait (closing a connection), but not for long: the rest must close too.
            const cleaned = this.loader?.close();

            // After the loader: its last changes could set it again.
            clearTimeout(this.#websTimer);

            for (const client of this.#clients) {
                client.send("closing", {});
            }

            for (const pending of this.#rooms.values()) {
                void pending.then(
                    (room) => room.close(),
                    () => {},
                );
            }

            this.providers.close();
            this.github.cancel();
            await searchClosed;

            // A timer that holds the process: with nothing else to do, Node would end it here, before the rest closed.
            let limit: NodeJS.Timeout | undefined;

            await Promise.race([
                cleaned,
                new Promise<void>((resolve) => {
                    limit = setTimeout(resolve, CLEANUP_LIMIT_MS);
                }),
            ]);
            clearTimeout(limit);

            let storageClosed = false;

            try {
                // Close writes no outcome: running work resumes when the next process opens the storage.
                if (this.harness !== undefined) {
                    await this.harness.close(context);
                } else {
                    await this.#openingStorage?.close(context);
                }

                storageClosed = true;
                // Pi's model runtime, one for every session, retires last (Pi 1.11's `dispose`, PP-684): it starts no new
                // OAuth refresh, and close waits for the credential writes under way, so a refresh token rotated as the
                // server stops is saved, not lost with the process (Pi's #11692).
                await this.models?.dispose();
                this.forwards.closeAll();
                await this.para.close();
                await this.mcp.close();
                await this.mcpOAuth.close();
                await this.places.close(context);
                await this.teamMachines.close();
                this.sshAgent.stop();
                this.sshKeys.close();
            } finally {
                // Never while the storage may still be open: another process would open it beside this one.
                if (storageClosed) {
                    this.#releaseLock?.();
                }
            }
        })();

        return this.#closing;
    }
}
