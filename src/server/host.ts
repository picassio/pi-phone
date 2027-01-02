import type { Context } from "@earendil-works/chord/context";
import type { RenderOptions, Shot } from "./screenshots.ts";
import type { HookId } from "./hooks.ts";
import type { PiBrowser } from "./browser/pi-browser.ts";
import type { AppAction, Setting, TargetKind } from "./settings-registry.ts";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { awaitWithContext } from "@earendil-works/chord/context";
import type { Skill } from "@earendil-works/pi-coding-agent";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
    ConversationId,
    DocumentReader,
    Extension,
    ModelRef,
    TaskId,
    Tx,
} from "@earendil-works/pi-durable";
import type { Role, User } from "./config.ts";
import type { ContextPolicy } from "./context-policy.ts";
import type { DeliveryKind, DeliveryMode } from "./deliver.ts";
import type { ResolvedSubagentDefaults } from "./subagent-defaults.ts";
import type { Goals } from "./goals.ts";
import type { SelfCompact } from "./self-compact.ts";
import type { ColdSubagents } from "./cold-subagent.ts";
import type { SubagentRetirement } from "./subagent-retire.ts";
import type { Schedules } from "./schedules.ts";
import type { SessionControl } from "./session-control.ts";
import type { SessionSource } from "./session-feed.ts";
import type { DropInData } from "./extension-data.ts";
import type { SessionSearch } from "./session-search.ts";
import type { TotalRecall } from "./total-recall.ts";
import type { Para } from "./para.ts";
import type { ParaCapture } from "./para-capture.ts";
import type { Secrets } from "./secrets.ts";
import type { CoreSecrets } from "./core-secrets.ts";
import type { PolicyStore } from "./policy.ts";
import type { Machines } from "./machines.ts";
import type { MachineTools, ToolOffer } from "./machine-tools.ts";
import type { JobPhase, Jobs, JobView } from "./jobs.ts";
import type { SshKeys } from "./ssh-keys.ts";
import type { PhoneApp, PhoneControl } from "./phone-control.ts";
import type { ComputerApp, ComputerControl } from "./computer-control.ts";
import type { WebSearch } from "./web/access.ts";
import type { XSearch } from "./web/x-search.ts";
import type { ImageGen } from "./image-gen.ts";
import type { Videos } from "./video-gen.ts";
import type { Audio } from "./audio.ts";
import type { CommandEnvProvider, HiddenValue } from "./hidden.ts";
import type { DropInPackage } from "./drop-in-install.ts";
import type { LibraryFiles, LibraryItem, LibraryKind, LibraryPin, LibraryVersion, PinView } from "./library.ts";
import type { SavedPrompts } from "./saved-prompts.ts";
import type { BrowserReport, PlacesReport } from "./extension-web.ts";
import type { ExtensionInfo } from "./reload.ts";
import type { McpServerForm } from "./mcp/admin.ts";
import type { SystemPromptForm } from "./system-prompt.ts";
import type { ApprovalTransition, PendingApprovalsApi, ResolvedApproval } from "./pending-approvals.ts";
import { HttpError } from "./errors.ts";
import type { TurnAnnotator } from "./turn-notes.ts";
import type { InboxApi } from "./inbox.ts";
import type { StepCheck } from "./step-check.ts";
import type { WorktreeState } from "./place-worktrees.ts";

export type { CommandEnvProvider, CommandRun, HiddenValue } from "./hidden.ts";

/** One tool on a machine_tools card (PP-325). */
export type MachineToolChange = { id: string; name: string; from?: string; to?: string; size: string; needed?: boolean; note?: string };

export interface ApprovalRequest {
    id: string;
    conversationId: ConversationId;
    taskId: TaskId;
    /** The model's tool call id, to show the decision on the call's card afterwards. */
    callId?: string;
    tool: string;
    subject: string;
    reason: string;
    score?: number;
    /**
     * What the person answers besides allow or deny: a secret's value, typed into a hidden field (`secret_request`), or
     * an interview's questions, answered in its sheet (`interview`, by its call's id).
     */
    form?:
        | { type: "secret"; name: string; description: string }
        | { type: "interview"; callId: string; title: string; count: number }
        /**
         * Pi adds a machine (`machine_add`, PP-139): what Approve does, shown whole. The host key as scanned now, and
         * whether it is the one Pi was given (`expected`, read on the machine itself), when Pi gave one.
         */
        | {
              type: "machine";
              name: string;
              address: string;
              key: { name: string; fingerprint: string; new: boolean };
              hostKeys: string[];
              expected?: string;
              matches?: boolean;
              /** The tools offered to install once it is connected, every one ticked (PP-177); the answer names those kept. */
              tools: ToolOffer[];
          }
        /**
         * Pi asks to control a phone (`phone_control`, PP-141): the device, the apps the session may touch (with the home
         * screen), and for how long. Approve starts it, and only the owner approves.
         */
        | { type: "phone"; device: string; deviceName: string; apps: PhoneApp[]; minutes: number; follow: boolean }
        /**
         * Pi asks to control a computer (`computer_control`, PP-178): the machine, the apps (by their window titles and
         * names), and the minutes Pi asked for. Approve starts it, and only the owner approves.
         */
        | {
              type: "computer";
              machine: string;
              machineName: string;
              platform: string;
              /** ocu's version on Linux, the computer-use driver's on Windows and macOS (PP-692); empty for the other. */
              ocu: string;
              driver: string;
              apps: ComputerApp[];
              minutes: number;
              follow: boolean;
              /** Pi asks for clicks the person at the computer may notice too (the real-mouse mode). */
              realMouse: boolean;
          }
        /**
         * Pi asks the owner to sign in in a window of its computer control session (`computer_sign_in`, PP-183): the
         * machine, the app, and the elements (by Pi's numbers) the username, password or code go into, named in the
         * app's own words (`label`), never the window's. What the owner types goes into the window through ocu, never to
         * Pi; a sign-in may be kept in Secrets as `secret` and used again from there.
         */
        | {
              type: "computer-sign-in";
              machine: string;
              machineName: string;
              app: ComputerApp;
              fields: { name: "username" | "password" | "code"; index: number; label: string }[];
              secret?: string;
              saved?: boolean;
          }
        /**
         * Pi asks the owner to connect Chrome Remote Desktop on a Windows machine to their Google account
         * (`computer_control setup` with crd: connect, PP-263): the card shows Google's steps; the command the owner
         * pastes and the PIN they choose go to the machine through the server (`answerCrdConnect`), never to Pi.
         */
        | { type: "crd-connect"; machine: string; machineName: string }
        /**
         * Pi's click, key or run step that may pay, send, book or delete (PP-455, `risky.ts`): the control in the page's or
         * app's words, why it counts (the word, found in its name, its form's submit button or its form's address), and
         * where it is (the page's title and address, or the app and its window). Approve once lets that one action go
         * ahead; only the owner approves.
         */
        | { type: "risky"; control: string; word: string; found: "name" | "button" | "address"; where: string; place: "browser" | "computer" }
        /**
         * browser_run or computer_run with a run model other than the setting's on a real site (PP-456,
         * `run-model-card.ts`): the site (or the app and machine), the setting's model, the one Pi asked for, and who
         * gets the page then (`provider`). Approve once is for this run; Deny runs with the setting's model. The owner's.
         */
        | { type: "run-model"; site: string; setting: string; asked: string; provider: "openrouter" | "session"; place: "browser" | "computer" }
        /**
         * Pi installs, updates or removes tools pi-phone puts on a machine (`machine_tools`, PP-325): the machine and each
         * tool with its version from (installed, if any) and to (the catalog's, absent when removed), its size, whether it
         * comes as another's need (`needed`), and a note (what needs it). Approve runs what Settings › Machines runs;
         * only the owner approves.
         */
        /**
         * Pi replaces a machine's changed host key (`machine_rekey`, PP-509): the machine, the key accepted before, the
         * keys it presents now, and the one Pi read on the machine itself (which matched: a mismatch never makes a card).
         * Approve replaces the key and, when pi-env is there with its hash, connects again; only the owner approves.
         */
        | { type: "machine-rekey"; machine: string; name: string; address: string; old: string; hostKeys: string[]; expected: string }
        /**
         * browser_relay with several Chrome profiles connected on a machine and none named (PP-642): the owner chooses the
         * profile Pi uses, each named (the popup's Profile name) with its Chrome and its tab in front; the answer's
         * `values.profile` is the id chosen. The owner's to approve.
         */
        | RelayProfileForm
        | {
              type: "machine-tools";
              machine: string;
              machineName: string;
              platform: string;
              action: "install" | "update" | "remove";
              tools: MachineToolChange[];
          }
        /**
         * Pi's browser asks the person (`extensions/browser.ts`): to sign in (a username and a password, typed into the
         * page's fields `fields` name), for a one-time code, or to do something on the page themselves. What they type
         * goes into the page, never to Pi; a sign-in may be kept in Secrets as `secret` and used again from there.
         */
        | {
              type: "browser";
              kind: "sign-in" | "code" | "do";
              site: string;
              fields: { name: "username" | "password" | "code"; index: number; label: string }[];
              instruction?: string;
              /** The Secrets name a sign-in for this site is kept under, and whether one is kept there now. */
              secret?: string;
              saved?: boolean;
              /** Which browser the page is in: `phone`, or `machine:<id>` (absent: the phone's). */
              place?: string;
          }
        /**
         * An extension's question (`host.ask`, pi-pocket 0.22.0): what the card asks, and its fields. Only the person Pi
         * works for answers it; anyone who can steer can decline it. Its values go to the asker, never here.
         */
        | AskForm
        /**
         * Pi installs a drop-in extension (`extension_install`, PP-173): what Install copies into the drop-in folder, shown
         * first: where it comes from, its size, its files and what is left out, what it replaces, and the module's first
         * lines. The owner's to approve.
         */
        | {
              type: "extension";
              path: string;
              module: string;
              bytes: number;
              files: string[];
              leftOut: string[];
              replaces: string[];
              head: string;
          }
        /**
         * Pi asks to make a drop-in (`extension_create`, PP-369): its name (`made-<name>`), title, a paragraph of what it
         * will be, and where it shows; `next` when it is a new version of one Pi made. Make it starts the subagent that
         * writes it; nothing is installed until the install card. The owner's to answer.
         */
        | { type: "creator"; module: string; title: string; brief: string; places: string[]; next: boolean }
        /** Pi changes the owner's library of skills and commands (`extensions/library.ts`, PP-468): what Approve does. */
        | LibraryForm
        /** Pi changes the owner's MCP servers (`set_mcp_server`, PP-527): the whole entry, its diff, the owner's to approve. */
        | McpServerForm
        /** Pi sets a session's own system prompt (PP-560): the text whole and its diff, the owner's to approve. */
        | SystemPromptForm
        /** Site tools (PP-670, `sites/`): a pack or a tool saved, turned on, undone or removed, or a QR code to sign in. */
        | SiteForm;
    createdAt: number;
    /** Who Pi was working for when the call asked: set by `Approvals`, not by the asker. */
    requestedBy?: string;
    /** Only this person, or the owner, may allow it (Pi resumes a schedule this person paused, PP-574); anyone who can steer may deny it. */
    allowedBy?: string;
    /**
     * The card's step (PP-729, Chord's flows kept by their owner): set by `Approvals` each time the card is asked, never
     * by the asker. A tab's answer names it, so an answer to a card answered elsewhere, asked again, ended or stopped is
     * refused with why. Counted on from the clock at start, so no step comes again after a restart.
     */
    step?: number;
    /** Several people asked at once (PP-729, Chord's Questions service): who, and how their answers decide. */
    audience?: ApprovalAudience;
    /** The answers given so far on a card for several people: set by `Approvals`. */
    votes?: ApprovalVote[];
}

/** How the answers of several people decide a card (PP-729). */
export type ApprovalPolicy = "first" | "quorum" | "all";

/**
 * The people a card asks (their user ids), and how their answers decide it: `first`, the first answer; `quorum`, that
 * many allows (more than half of them without `quorum`) allow it, and it is denied once they can no longer come; `all`,
 * every one of them allows, and one deny denies it. Only they answer it. `quorum` and `all` take yes or no alone: no form.
 */
export type ApprovalAudience = { people: string[]; policy: ApprovalPolicy; quorum?: number };

/** One person's answer on a card for several people. */
export type ApprovalVote = { userId: string; by: string; allow: boolean; at: number };

/** One person's answer to a card's step (`Approvals.settle`): `userId` counts it on a card for several people. */
export type StepAnswer = { allow: boolean; by: string; userId?: string; values?: Record<string, string> };

/** A card held while the work of its answer runs (`Approvals.hold`): nobody else answers it meanwhile. */
export type StepHold = { readonly by: string; release(): void };

/**
 * A library card (PP-468), the owner's alone to approve. `save`: the files as they will be (`files`, whole), and for an
 * edit the change (`diff`, unified) and the version it replaces (`from`); `pin`: the pin taken or given; `undo`: the
 * version now (`from`), the one it goes back to (`to`) and the change; `delete`: how many versions go with it. `pins`:
 * where the item is pinned now, so the owner sees which sessions a change reaches.
 */
export type LibraryForm = {
    type: "library";
    action: "save" | "pin" | "undo" | "delete";
    kind: LibraryKind;
    name: string;
    files?: { path: string; text: string }[];
    diff?: string;
    from?: number;
    to?: number;
    pin?: PinView & { pinned: boolean };
    pins: PinView[];
    versions?: number;
    note?: string;
};

/**
 * A site tools card (PP-670, PP-679), the owner's alone to approve: `pack` a site pack saved (`text` whole with each
 * signer's script, `signers` in a line each, `requests` of the tools it brings, `diff` for an edit, `terms`),
 * `pack-undo` its version made current (`from` → `to`, `diff`), `pack-remove` one removed with its tools; `tool` a tool saved (`text` whole, what it `requests`, its
 * `effect`, `diff` and `from` for a new version, `sample` from a try), `on`, `undo` (`from` → `to`), `remove`; `qr` a
 * QR code to scan with the site's app (`image`, a data URL, for `seconds`), which the site's answer closes by itself.
 * `where`: where the site's browser runs, in words.
 */
export type SiteForm = {
    type: "site";
    action: "pack" | "pack-undo" | "pack-remove" | "tool" | "on" | "undo" | "remove" | "qr";
    site: string;
    siteName: string;
    tool?: string;
    text?: string;
    diff?: string;
    requests?: string[];
    signers?: string[];
    effect?: string;
    from?: number;
    to?: number;
    sample?: string;
    image?: string;
    seconds?: number;
    terms?: string;
    where?: string;
    note?: string;
};

/** The owner's library, for Pi's tools (`extensions/library.ts`, PP-468): the screens' own methods, each the owner's alone. */
export interface LibraryHost {
    list(user: User): (Omit<LibraryItem, "pins"> & { pins: PinView[] })[];
    versions(user: User, kind: LibraryKind, name: string): { current: number; versions: LibraryVersion[] };
    files(user: User, kind: LibraryKind, name: string, version: number): LibraryFiles;
    /** A skill's `files`, a command's `content`, checked again as the page's save does. */
    save(user: User, kind: LibraryKind, name: string, given: { files?: unknown; content?: unknown }, note: string): LibraryItem;
    restore(user: User, kind: LibraryKind, name: string, version: number): LibraryItem;
    remove(user: User, kind: LibraryKind, name: string): void;
    setPin(user: User, kind: LibraryKind, name: string, pin: LibraryPin, pinned: boolean): PinView[];
    /** A pin's session title or board name, or `gone`. */
    pinView(pin: LibraryPin): PinView;
}

/** The Chrome relay's card for choosing a Chrome profile (PP-642). */
export type RelayProfileForm = {
    type: "relay-profile";
    machine: string;
    machineName: string;
    /** `active`: the chosen profile's tab in front is given too; `none`: only the tabs Pi opens there. */
    tab: "active" | "none";
    profiles: { id: string; label: string; browser: string; stopped: boolean; legacy: boolean; front: { title: string; url: string } | null }[];
};

/** What an ask's card shows (`ApprovalRequest.form`). */
export type AskForm = { type: "ask"; title: string; text?: string; fields: AskField[]; submit: string };

/** The answer to an approval; an ask's also carries what the person typed, which no one else sees. */
export type ApprovalAnswer = { allow: boolean; by: string; values?: Record<string, string> };

/** One field of an ask's card. */
export interface AskField {
    /** The value's key in the answer: letters, digits, and _, starting with a letter. */
    name: string;
    /** What the card says above the field. */
    label: string;
    /** A hidden input, as for a password. */
    secret?: boolean;
    /** What the field shows while empty. */
    placeholder?: string;
    /** A hint for the browser and the phone's keyboard: `username`, `current-password`, `one-time-code`, … */
    autocomplete?: string;
}

/** A question for the person Pi works for, on a card in the session (`host.ask`). */
export interface AskRequest {
    readonly conversationId: ConversationId;
    /** Unique while it waits, and the same when the call asks again: `${api.taskId}:${api.callId}`. */
    readonly id: string;
    /** The task that asks, so the card shows on its call. */
    readonly taskId: TaskId;
    /** The model's tool call id, to show the answer on the call's card. */
    readonly callId?: string;
    /** One line: what is asked, such as "Sign in to example.com". */
    readonly title: string;
    /** More words, such as what to do first. */
    readonly text?: string;
    /** Up to 6 fields; none for a question answered with the button alone ("Done"). */
    readonly fields?: readonly AskField[];
    /** The button's words: "Send" by default, or "Done" with no fields. */
    readonly submit?: string;
}

/** What the person did: answered, with the values they typed, or declined. */
export type AskAnswer =
    | { readonly answered: true; readonly by: string; readonly values: Readonly<Record<string, string>> }
    | { readonly answered: false; readonly by: string };

/** How many ended cards `Approvals` keeps, to tell a late answer why its card is gone. */
const ENDED_KEPT = 500;

/** A card waiting: its request as it is now (votes come in), whose answer ends the call's wait, and who holds it. */
type Waiting = { request: ApprovalRequest; resolve: (answer: ApprovalAnswer) => void; hold?: StepHold };

/** How a card ended (PP-729): kept a while, so a late or second answer is told why it is refused. */
export type EndedStep = { request: ApprovalRequest; outcome: ResolvedApproval["outcome"]; by?: string; at: number };

/** Why an answer to a card that ended is refused, in the words a tab shows. */
export function endedText(ended: EndedStep): string {
    const why =
        ended.outcome === "superseded"
            ? "it was asked again: answer the card as it shows now."
            : ended.outcome === "stopped"
              ? `${ended.by ?? "someone"} stopped the session before anyone answered.`
              : ended.outcome === "cancelled"
                ? "its call ended before anyone answered."
                : ended.by === "pi"
                  ? "Pi took it back."
                  : ended.by === "timeout" || ended.by?.includes("timed out") === true
                    ? "it timed out before anyone answered."
                    : `${ended.by ?? "someone"} answered it already (${ended.outcome === "allowed" ? "yes" : "no"}).`;

    return `This card is no longer waiting: ${why}`;
}

/** Whether a card for several people is decided by these votes: true allowed, false denied, undefined not yet. */
function decision(audience: ApprovalAudience, votes: readonly ApprovalVote[]): boolean | undefined {
    const allows = votes.filter((vote) => vote.allow).length;
    const denies = votes.length - allows;
    const asked = audience.people.length;

    if (audience.policy === "first") {
        return votes[0]?.allow;
    }

    if (audience.policy === "all") {
        return denies > 0 ? false : allows === asked ? true : undefined;
    }

    const needed = audience.quorum ?? Math.floor(asked / 2) + 1;

    return allows >= needed ? true : asked - denies < needed ? false : undefined;
}

/** A card's audience as given, checked: an asker's mistake fails the request, before any card shows. */
function checkAudience(request: ApprovalRequest): void {
    const audience = request.audience;

    if (audience === undefined) {
        return;
    }

    const { people, policy, quorum } = audience;

    if (!Array.isArray(people) || people.length === 0 || people.some((each) => typeof each !== "string" || each === "") || new Set(people).size !== people.length) {
        throw new Error("An approval's audience names one or more people, each once, by their user ids.");
    }

    if (policy !== "first" && policy !== "quorum" && policy !== "all") {
        throw new Error("An approval's audience policy is first, quorum or all.");
    }

    if (quorum !== undefined && (policy !== "quorum" || !Number.isInteger(quorum) || quorum < 1 || quorum > people.length)) {
        throw new Error(`An approval's quorum goes with the quorum policy, a whole number from 1 to ${people.length}.`);
    }

    if (policy !== "first" && request.form !== undefined) {
        throw new Error(`An approval for several people with the ${policy} policy takes yes or no alone: no form.`);
    }
}

/**
 * Tool calls waiting for a human. In memory on purpose: the guard hook runs before a call's intent is stored, so after
 * a restart the hook runs again and asks again, unless its memo already holds the answer.
 *
 * Each card is a flow with numbered steps (PP-729, Chord's §20): asking it again makes a new step, and a tab's answer
 * names the step it saw (`waiting`, `hold`, `settle`), so a late or second answer is refused with why (`endedText`),
 * never taken as an answer to whatever waits now. `answer` is the asker's own: it ends whatever step waits.
 */
export class Approvals {
    readonly #pending = new Map<string, Waiting>();
    readonly #ended = new Map<string, EndedStep>();
    /** Conversations a person stops now, by who: their cards end as stopped, not as a call that ended. */
    readonly #stopping = new Map<ConversationId, { by: string; count: number }>();
    readonly #listeners = new Set<(conversationId: ConversationId) => void>();
    readonly #observers = new Set<(change: ApprovalTransition) => void>();
    readonly #gates = new Set<(request: ApprovalRequest) => string | undefined>();
    readonly #requesterOf: (conversationId: ConversationId) => string | undefined;
    #step = Date.now();

    /** `requesterOf`: who Pi works for in a conversation right now. */
    constructor(requesterOf: (conversationId: ConversationId) => string | undefined) {
        this.#requesterOf = requesterOf;
    }

    request(asked: ApprovalRequest, context: Context): Promise<ApprovalAnswer> {
        // Who asked is fixed now: someone writing to Pi while the call waits does not become its requester. The step and
        // the votes are this card's own.
        const { requestedBy: _ignored, step: _step, votes: _votes, ...rest } = asked;
        const requestedBy = this.#requesterOf(asked.conversationId);

        try {
            checkAudience(rest);
        } catch (error) {
            return Promise.reject(error);
        }

        const request: ApprovalRequest = {
            ...rest,
            ...(requestedBy === undefined ? {} : { requestedBy }),
            step: ++this.#step,
            ...(rest.audience === undefined ? {} : { votes: [] }),
        };

        // A gate may refuse it before any card shows (a codemode script past its approvals, PP-648).
        for (const gate of this.#gates) {
            const refused = gate(request);

            if (refused !== undefined) {
                return Promise.reject(new Error(refused));
            }
        }

        const existing = this.#pending.get(request.id);

        if (existing !== undefined) {
            existing.resolve({ allow: false, by: "superseded" });
            this.#end(existing.request, "superseded");
            this.#changed({ event: "resolved", request: existing.request, outcome: "superseded" });
        }

        let resolve!: (answer: ApprovalAnswer) => void;
        const answered = new Promise<ApprovalAnswer>((done) => {
            resolve = done;
        });
        const entry: Waiting = { request, resolve };

        this.#pending.set(request.id, entry);
        this.#ended.delete(request.id);
        this.#emit(request.conversationId);
        this.#changed({ event: "created", request });

        return awaitWithContext(answered, context).finally(() => {
            if (this.#pending.get(request.id) === entry) {
                const stop = this.#stopping.get(request.conversationId);
                const outcome = stop === undefined ? "cancelled" : "stopped";

                this.#pending.delete(request.id);
                this.#end(entry.request, outcome, stop?.by);
                this.#emit(request.conversationId);
                this.#changed({ event: "resolved", request: entry.request, outcome });
            }
        });
    }

    /** The asker's own answer (a timeout, Pi taking it back, a site's done): it ends whatever step waits. */
    answer(id: string, answer: ApprovalAnswer): boolean {
        const pending = this.#pending.get(id);

        if (pending === undefined) {
            return false;
        }

        this.#decide(pending, answer);

        return true;
    }

    /**
     * The card `id` waiting at `step` (any step without one), or undefined when no card of that id is known. A step
     * that is gone (answered elsewhere, asked again, timed out, its call ended or its session stopped) is a 409 that says
     * why.
     */
    waiting(id: string, step?: number, may: (request: ApprovalRequest) => boolean = () => true): ApprovalRequest | undefined {
        const entry = this.#pending.get(id);

        if (entry !== undefined) {
            // Someone who may not see the card hears nothing of it.
            if (!may(entry.request)) {
                return undefined;
            }

            if (step !== undefined && entry.request.step !== step) {
                throw new HttpError(409, "This card was asked again since you saw it: answer it as it shows now.");
            }

            return entry.request;
        }

        const ended = this.#ended.get(id);

        // Nor of how it ended.
        if (ended === undefined || !may(ended.request)) {
            return undefined;
        }

        throw new HttpError(409, endedText(ended));
    }

    /** How the newest card that `match` picks ended, of those still kept. */
    endedWhere(match: (request: ApprovalRequest) => boolean): EndedStep | undefined {
        return [...this.#ended.values()].findLast((ended) => match(ended.request));
    }

    /**
     * Hold the card at `step` for `by` while the work of their answer runs (a secret saved, a sign-in typed into a page):
     * a second answer meanwhile is refused, so that work runs once. `release` lets it be answered again (the work
     * failed); `settle` with the hold ends it. A 409 says why when it is gone or held; a 404 when no such card is known.
     */
    hold(id: string, step: number | undefined, by: string): StepHold {
        if (this.waiting(id, step) === undefined) {
            throw new HttpError(404, "That card is no longer waiting.");
        }

        const entry = this.#pending.get(id)!;

        if (entry.hold !== undefined) {
            throw new HttpError(409, `${entry.hold.by} is answering this card now.`);
        }

        const hold: StepHold = Object.freeze({
            by,
            release: () => {
                if (entry.hold === hold) {
                    delete entry.hold;
                }
            },
        });

        entry.hold = hold;

        return hold;
    }

    /**
     * A person's answer to the card at `step`: decided (true), counted on a card for several people that waits for
     * more (false), or undefined when no such card is known. Refused with why (`waiting`) when the step is gone, while
     * someone else holds it, and on a card for several people when they are not asked or answered already.
     */
    settle(id: string, step: number | undefined, answer: StepAnswer, hold?: StepHold): boolean | undefined {
        const request = this.waiting(id, step);

        if (request === undefined) {
            return undefined;
        }

        const entry = this.#pending.get(id)!;

        if (entry.hold !== undefined && entry.hold !== hold) {
            throw new HttpError(409, `${entry.hold.by} is answering this card now.`);
        }

        const audience = request.audience;

        if (audience === undefined) {
            this.#decide(entry, { allow: answer.allow, by: answer.by, ...(answer.values === undefined ? {} : { values: answer.values }) });

            return true;
        }

        if (answer.userId === undefined || !audience.people.includes(answer.userId)) {
            throw new HttpError(403, "This card asks other people: you are not one of them.");
        }

        const given = request.votes?.find((vote) => vote.userId === answer.userId);

        if (given !== undefined) {
            throw new HttpError(409, `You answered this card already (${given.allow ? "yes" : "no"}).`);
        }

        const votes = [...(request.votes ?? []), { userId: answer.userId, by: answer.by, allow: answer.allow, at: Date.now() }];
        const decided = decision(audience, votes);

        if (decided === undefined) {
            // The same step, with one more answer: every tab shows who answered.
            entry.request = { ...request, votes };
            entry.hold?.release();
            this.#emit(request.conversationId);

            return false;
        }

        entry.request = { ...request, votes };
        this.#decide(entry, {
            allow: decided,
            by: votes.filter((vote) => vote.allow === decided).map((vote) => vote.by).join(", "),
            ...(audience.policy === "first" && answer.values !== undefined ? { values: answer.values } : {}),
        });

        return true;
    }

    /**
     * `by` stops conversation `id` now: its cards that end until the function this answers is called ended because they
     * stopped it, which a late answer is told.
     */
    stopping(id: ConversationId, by: string): () => void {
        const now = this.#stopping.get(id);

        this.#stopping.set(id, { by, count: (now?.count ?? 0) + 1 });

        let done = false;

        return () => {
            if (done) {
                return;
            }

            done = true;
            const left = this.#stopping.get(id);

            if (left !== undefined && left.count > 1) {
                this.#stopping.set(id, { by: left.by, count: left.count - 1 });
            } else {
                this.#stopping.delete(id);
            }
        };
    }

    #decide(entry: Waiting, answer: ApprovalAnswer): void {
        const { request } = entry;

        this.#pending.delete(request.id);
        entry.resolve(answer);
        this.#end(request, answer.allow ? "allowed" : "denied", answer.by);
        this.#emit(request.conversationId);
        this.#changed({ event: "resolved", request, outcome: answer.allow ? "allowed" : "denied" });
    }

    #end(request: ApprovalRequest, outcome: EndedStep["outcome"], by?: string): void {
        this.#ended.delete(request.id);
        this.#ended.set(request.id, { request, outcome, ...(by === undefined ? {} : { by }), at: Date.now() });

        if (this.#ended.size > ENDED_KEPT) {
            this.#ended.delete(this.#ended.keys().next().value!);
        }
    }

    forConversation(conversationId: ConversationId): ApprovalRequest[] {
        return [...this.#pending.values()]
            .map((pending) => pending.request)
            .filter((request) => request.conversationId === conversationId);
    }

    all(): ApprovalRequest[] {
        return [...this.#pending.values()].map((pending) => pending.request);
    }

    subscribe(listener: (conversationId: ConversationId) => void): () => void {
        this.#listeners.add(listener);

        return () => this.#listeners.delete(listener);
    }

    /**
     * `check` sees each request before its card is made (PP-648, from pi-pocket 0.34.0 #583): a text refuses the request
     * with that error, and no card shows; undefined lets it ask. Gates run at once, so a gate counts requests made in
     * parallel. Answers the function that takes the gate away.
     */
    gate(check: (request: ApprovalRequest) => string | undefined): () => void {
        this.#gates.add(check);

        return () => this.#gates.delete(check);
    }

    /** Each card as it comes and goes, with its whole request: for `pendingApprovals` (PP-579), which redacts it. */
    observe(listener: (change: ApprovalTransition) => void): () => void {
        this.#observers.add(listener);

        return () => this.#observers.delete(listener);
    }

    #changed(change: ApprovalTransition): void {
        for (const observer of this.#observers) {
            try {
                observer(change);
            } catch {
                // An observer never stops a card.
            }
        }
    }

    #emit(conversationId: ConversationId): void {
        for (const listener of this.#listeners) {
            listener(conversationId);
        }
    }
}

/** What a command gives back: a notice for the person who ran it alone, or a card of plain text for everyone here. */
export type CommandResult =
    | { type: "toast"; level: "info" | "warning" | "error"; message: string }
    | { type: "card"; output: string };

/** Who ran a command and where, with the durable task that runs it: read and change documents through it. */
export interface CommandContext {
    readonly user: Readonly<Pick<User, "id" | "name" | "role">>;
    readonly conversationId: ConversationId;
    readonly cwd: string;
    readonly signal: AbortSignal;
    readonly snapshot: DocumentReader["snapshot"];
    readonly context: Context;
    /** Change documents in one commit; answers what `change` returns. */
    commit<T>(change: (tx: Tx) => T | Promise<T>): Promise<T>;
}

/**
 * A command people run from the message box (`web.command(name, command)`), without asking Pi. `scope` says who may run
 * it: `"conversation"`, whoever may drive the session; `"global"`, the owner alone. Either way it runs in the session it
 * was typed in, and its card goes there.
 */
export interface ExtensionCommand {
    description: string;
    args?: string;
    scope: "conversation" | "global";
    handler(args: string, context: CommandContext): CommandResult | Promise<CommandResult>;
}

/** What browsers know about a command: no handler, and no file. The id changes with each version of its module. */
export type CommandInfo = Omit<ExtensionCommand, "handler"> & { id: string; name: string };

/** What the app gives its extensions. Extensions are reloaded on edit; the host is not. */
/**
 * What `host.sessions.start` takes (PP-380): `title`, `cwd` (a folder, the app's default without one), `model`
 * (`provider/modelId`, or a new session's), `thinking` (any level; one the model lacks becomes its nearest lower one),
 * and `message`, the first message, sent as the person's own words.
 */
export type SessionStart = { title?: string; cwd?: string; model?: string; thinking?: string; message?: string };

/**
 * Ordinary sessions an extension starts (`extension-sessions.ts`, PP-380, from pi-pocket 0.28.0), for the person Pi
 * works for in `source`, with their checks. A call again with the same `key` returns the session the first made, and
 * sends its message once.
 */
export interface SessionsApi {
    /** Start an ordinary session for the person Pi works for in `source`, like New session. */
    start(source: ConversationId, request: SessionStart, key: string): Promise<{ session: ConversationId }>;
}

/** A process tree a session's command left running (PP-704, `background.ts`), with its session's title. */
export type LeftProcessView = {
    key: string;
    session: number;
    title: string;
    subagent?: string;
    machine?: string;
    pid: number;
    count: number;
    command: string;
    since: number;
    ports: number[];
    file?: string;
    tail?: string;
};

/** A background job as Pi's `jobs` tool shows it (PP-733): its view, with the session it works for and its title. */
export type JobEntry = JobView & { session?: number; title?: string };

/** Background jobs for Pi's `jobs` (PP-733), as the person Pi works for may see them: the owner every one, others their sessions'. */
export interface JobsHost {
    /** The newest first, of `phase` when given. */
    list(source: SessionSource, filter: { phase?: JobPhase }): JobEntry[];
    /** One job; an error when there is none the person may see. */
    get(source: SessionSource, id: string): JobEntry;
}

/** What sessions' commands left running, for Pi's `background_processes` (PP-704), as the person Pi works for may see it. */
export interface ProcessesHost {
    /** Looked at now: what this session left running, or (`all`) every session the person may see; and the places that could not be looked at. */
    list(source: SessionSource, all: boolean): Promise<{ processes: LeftProcessView[]; problems: string[] }>;
    /** The tree `key`, when the person may steer its session; an error says why not. */
    find(source: SessionSource, key: string): LeftProcessView;
    /**
     * Stop it: SIGTERM, then SIGKILL to what is still there. Its step check (PP-730) is `find`'s again, right before: the
     * card that may come between takes a while.
     */
    stop(source: SessionSource, key: string): Promise<{ stopped: boolean; left: number }>;
}

/** What the Documents extension hands drop-ins (`host.documents.provide`): its scopes, and one call on a scope. */
export type DocumentsProvider = {
    scopes(): Promise<{ id: string; name: string; write: boolean }[]>;
    call(scope: string, method: string, args: unknown[]): Promise<unknown>;
};

export interface PocketHost {
    readonly approvals: Approvals;
    /** What sessions' commands left running (PP-704). */
    readonly processes: ProcessesHost;
    /** Background jobs as the person Pi works for may see them (PP-733), for `jobs`. */
    readonly runningJobs: JobsHost;
    /**
     * Git worktrees at a place (PP-723, `place-worktrees.ts`; the Grid's sectors): `make` one of the repository at `place`
     * on `branch`, in `.worktrees/<name>` (found again when made before), and `close` one (its folder goes, its branch
     * stays; refused while it has uncommitted changes). The owner's alone, for whom `source` means. PP-724: `make` copies the
     * git-ignored files `copy` names (`.env*`) and, with `carry`, the project's uncommitted changes into a new one; `state`
     * says how its branch stands (`full`: with the files and commits a merge would bring); `merge` merges it into the
     * project's branch, refused while either side has uncommitted work or it would conflict, naming the files.
     */
    readonly worktrees: {
        make(
            source: SessionSource,
            place: string,
            request: { branch: string; name: string; copy?: readonly string[]; carry?: boolean },
        ): Promise<{ folder: string; branch: string; base: string; root: string; copied: string[]; carried: boolean; problem: string }>;
        close(source: SessionSource, folder: string): Promise<{ branch: string; root: string }>;
        state(source: SessionSource, folder: string, options?: { full?: boolean }): Promise<WorktreeState>;
        merge(source: SessionSource, folder: string, request: { squash: boolean; message?: string }): Promise<{ commit: string; into: string; branch: string; files: number; added: number; removed: number }>;
    };
    /**
     * A drop-in's own data, kept for each person (PP-706, `extension-data.ts`): the loader gives each drop-in its own as
     * `host.data`; built-in modules keep theirs in the app's documents.
     */
    dataFor(module: string): DropInData;
    /**
     * What waits for a person, read-only (PP-579, pi-pocket 0.30's #351): `list(source)` the cards waiting now that the
     * person Pi works for in `source` and everyone who sees it may see, `on(source, "created" | "resolved", fn)` as they
     * come and go. The kind of action only, never its arguments, reasons, fields or answers.
     *
     * @experimental As in pi-pocket 0.30.
     */
    readonly pendingApprovals: PendingApprovalsApi;
    readonly agentDir: string;
    readonly dataDir: string;
    /** Pi's configured extra skill paths, from its settings. */
    skillPaths(): string[];
    /**
     * Pi's skills for a session working in `cwd`, from the places Pi looks (`skills.ts`), with the library skills pinned
     * to it (`library`: their SKILL.md files, from `librarySkills`).
     */
    skills(cwd: string, library?: readonly string[]): Skill[];
    /** The SKILL.md files of the owner's library skills pinned to a conversation (`library.ts`, PP-466). */
    librarySkills(conversationId: ConversationId): string[];
    /** A number that changes with every change to the library: an edit of a pinned skill loads again at once. */
    libraryRevision(): number;
    /**
     * The owner's library items for a board's settings (PP-467), each with whether it is pinned to the board `key`; the
     * owner's alone (a 403 for anyone else).
     */
    libraryBoard(personId: string, key: string): { kind: string; name: string; description: string; pinned: boolean }[];
    /** Pin a library item to the board `key`, or take the pin away (the owner's alone). */
    libraryPinBoard(personId: string, key: string, kind: unknown, name: string, pinned: unknown): unknown;
    /** The library itself, for Pi's tools to list and change it on the owner's cards (PP-468). */
    readonly library: LibraryHost;
    /** Each person's saved system prompts (`saved-prompts.ts`, PP-661), for Pi's tools on the owner's cards. */
    readonly savedPrompts: SavedPrompts;
    /** The app's own skill folders now: those of extensions that are on (Design & video's) among them. */
    builtInSkills(): string[];
    /** What the prompt says of the person's default design system (`design-systems.ts`), or undefined for none. */
    designSystem(): string | undefined;
    /** What of the wiki, secrets, and skills goes into a session's prompt (`context-policy.ts`, PP-276). */
    contextPolicy(id: ConversationId): ContextPolicy;
    /** Whether Pi calls its tools only from codemode scripts, in every session (PP-379, setting `codemode.mode`). */
    codemodeOnly(): boolean;
    /**
     * How a background task's message goes while Pi works (PP-761, `deliver.ts`): steer, into the running turn, or
     * queue, after it. Settings `ciWatch.delivery` and `interview.delivery`.
     */
    delivery(kind: DeliveryKind): DeliveryMode;
    /** The names of the tools the modules that are on install now, built-in and drop-in (PP-379). */
    toolNames(): string[];
    /**
     * The connected machines, each with the short alias Pi names it by (machine_run, machine_copy), and whether Pi asks
     * before each machine_run command there (`askRun`, PP-230).
     */
    machines(): { id: string; name: string; alias: string; address: string; home: string; windows: boolean; askRun: boolean }[];
    /** The phone's home folder. */
    readonly home: string;
    /** The machine a session's cwd is on (`places.ts`), with what the prompt says about it; undefined on this phone. */
    machineOf(cwd: string): { name: string; address: string; path: string; platform: string; tools: Record<string, string> } | undefined;
    /** The temp folders of the place a session in `cwd` works on (PP-446, `ui-reminder.ts`): absolute paths there. */
    tempFolders(cwd: string): readonly string[];
    /** The app's own address for the phone's WebView (`http://127.0.0.1:<port>`), once it listens. */
    serverBase(): string | undefined;
    /**
     * A port on the machine a session in `cwd` works on, at `host` there (`localhost`, `127.0.0.1`), opened here for the
     * phone's renderer (PP-440, `forwards.ts`): its port here, and `close`, which closes it once the last user let go,
     * unless it was open before (the owner's, in Ports). Fails for a session on this phone.
     */
    machinePort(cwd: string, host: string, port: number): Promise<{ port: number; close: () => void }>;
    /** Pictures of a page, rendered by the app's service on the phone (`screenshots.ts`). */
    /** `check`: the script the page runs before it is pictured, whose answer comes back (default the layout check). */
    /** `timeoutMs`: how long the phone may take to answer (default 90 s); `steps`: run in the page first (PP-423). */
    render(url: string, options: RenderOptions): Promise<Shot[]>;
    /**
     * A render of `url` with the sign-ins of the session's Pi browser (PP-500), when one of its tabs there shows or showed
     * that site (PP-501: its tabs closed for idleness too): on the phone, in its WebView profile; in a Chrome (a machine's,
     * the server edition's), in a background tab of it. `where` is the place in words. Undefined when no tab of the
     * session showed the site; an error when its browser
     * cannot render out of sight (a window someone may use, a browser Pi attached to).
     */
    signedInRender(cwd: string, session: number, url: string): { where: string; render(options: RenderOptions): Promise<Shot[]> } | { error: string } | undefined;
    /**
     * Pi's browser for a session working in `cwd` (`browser/pi-browser.ts`): the phone's, or for a session on a machine,
     * a Chrome on that machine (`browser/machine-engine.ts`). The pages Pi reads and acts on, which the owner watches.
     */
    browserFor(cwd: string, session: number): PiBrowser;
    /**
     * Where a session browses from now on (PP-274): "phone", or a machine by name or id. Answers its place
     * (`phone`, `machine:<id>`); refused while it is attached to a browser.
     */
    setBrowserPlace(cwd: string, session: number, where: string): string;
    /** A place in words ("this phone", a machine's name). */
    browserWhere(place: string): string;
    /**
     * Attach a session's browser to a browser's DevTools on a machine's 127.0.0.1 (`browser_attach`, PP-274), asking the
     * owner first (`ask`) unless it is pi-phone's own there; and let go of it (`browser_detach`). What Pi is told.
     */
    attachBrowser(
        cwd: string,
        session: number,
        options: { machine: string; port?: number; activePort?: string; label?: string; tabs?: "own" | "all" },
        ask: (request: { subject: string; reason: string }) => Promise<{ allow: boolean; by: string }>,
    ): Promise<string>;
    detachBrowser(session: number): Promise<string>;
    /** Whether the Chrome relay is on (setting `browser.relay`, PP-636). */
    browserRelay(): boolean;
    /**
     * The Chrome relay (PP-636, browser_relay): attach a session's browser to the person's own Chrome on a machine, after
     * the owner's card (`ask`) naming the tab in front there; its state, words for Pi; and Disconnect.
     */
    attachRelay(
        session: number,
        options: { machine: string; tab?: "active" | "none"; profile?: string },
        ask: (request: { subject: string; reason: string; form?: RelayProfileForm }) => Promise<ApprovalAnswer>,
    ): Promise<string>;
    relayReport(machine: string): Promise<string>;
    relayCheck(machine: string): Promise<string>;
    relayOpenFolder(machine: string): Promise<string>;
    relayDisconnect(machine: string): string;
    /** The run model for a session's `browser_run`: "session", or a Jev model's OpenRouter id (the session's own, else the owner's). */
    browserRunModel(conversationId: ConversationId): string;
    /** The owner's test sites besides the built-in ones (`browser.testSites`, PP-456, `test-sites.ts`). */
    browserTestSites(): readonly string[];
    /** Whether browser_eval runs scripts that read the page (setting `browser.eval`, Settings › Pi's browser; PP-244). */
    browserEval(): boolean;
    /** Whether Pi's browser's tabs keep a network log (setting `browser.network`, Settings › Pi's browser; PP-635). */
    browserNetwork(): boolean;
    /** Whether a hook runs now (Settings › Hooks, setting `hooks.<id>`; PP-419, `hooks.ts`). */
    hookOn(id: HookId): boolean;
    /** A provider's API key from the app's sign-ins (OpenRouter's, for Jev), or undefined when it is not signed in. */
    apiKey(provider: string): Promise<string | undefined>;
    /** Ask a session's own model a prompt alone (no history, no tools): its reply's text; it counts as the session's spend. */
    askSessionModel(conversationId: ConversationId, prompt: string, maxTokens: number): Promise<string>;
    /** Count a request made for a session elsewhere (Jev's decisions) in its Spend, under `key`. */
    chargeSession(conversationId: ConversationId, key: string, usage: { input: number; output: number; cost: number }): Promise<void>;
    /**
     * The skills of a session on a machine, formatted for the prompt: those of tools pi-phone installed there, and the
     * app's own, copied there first (`machine-skills.ts`, PP-441), and the library's pinned to the conversation
     * (PP-466), copied the same way; undefined for none.
     */
    machineSkills(cwd: string, conversationId: ConversationId): Promise<string | undefined>;
    /**
     * `provider/modelId` (or a bare model id) to a signed-in model whose sign-in has not expired, or an error that says
     * it is not available. The error names no other models: models are a person's to choose.
     */
    resolveModel(spec: string): ModelRef;
    /**
     * The models Pi may start subagents on besides their session's own, as the owner allowed them (`provider/modelId`).
     * Empty, the default: none.
     */
    subagentModels(): readonly string[];
    /**
     * The model and thinking level Pi starts a conversation's subagents on (PP-281): its session's own choices over every
     * session's, and where each comes from. A part absent: the session's own model or level.
     */
    subagentDefaults(conversationId: ConversationId): ResolvedSubagentDefaults;
    /**
     * The models Pi may use, for its `models` tool (PP-281): each with its provider, whether it can be used now, its
     * context, highest thinking, price, and its account's plan windows; `query` words to match, `available` only those
     * that can be used now. With `caller`, the models the person it works for starred are marked (PP-350), and with
     * `favorites` only those are listed.
     */
    modelsReport(query: string | undefined, available: boolean, options?: { caller?: ConversationId; favorites?: boolean }): Promise<string>;
    /**
     * People's documents for drop-ins (PP-702: the Grid's notes are pages): the Documents extension hands its own over
     * as it loads (`provide`, which answers how to take them back); a drop-in reads and writes them for a person, this
     * pi-phone's person only, as the Documents page does: `scopes`, and `call` with one of its methods (tree, page,
     * byTitle, write, edit, remove, restore, …) and their arguments after the scope.
     */
    readonly documents: {
        provide(documents: DocumentsProvider): () => void;
        scopes(person: string): Promise<{ id: string; name: string; write: boolean }[]>;
        call(person: string, scope: string, method: string, args: unknown[]): Promise<unknown>;
    };
    /** Images in documents (PP-49): the model the person chose to describe them (provider/modelId) or null, the ones they may choose, and a description. */
    readonly docsImages: {
        model(): string | null;
        models(): string[];
        choose(model: string | null): Promise<void>;
        describe(mime: string, data: string, prompt: string): Promise<{ model: string; text: string } | undefined>;
    };
    /**
     * Why Pi may not use a model now, in words for Pi to pass on (not known here, its provider not signed in, or its
     * sign-in expired), or undefined when it may. `fresh` asks the provider's sign-in again first.
     */
    modelProblem(ref: ModelRef, fresh?: boolean): Promise<string | undefined>;
    /** Who Pi works for in a conversation now: whose message led to its current work. */
    requesterOf(conversationId: ConversationId): string | undefined;
    /** The role of a person by id (owner, guest or viewer), as the app decides it; undefined for an id that is no person here (PP-343). */
    roleOf(personId: string): Role | undefined;
    /**
     * Start a session in `cwd` (here, or `machine:<id>:<path>`) as a person, with a first message sent for them
     * (`via` says by what): the Projects extension's main and task sessions. Answers its id.
     */
    /** `plan`: in plan mode from its first message (it reads and reports, and nothing it does changes a file: PP-359's reviewer). */
    startSession(request: { userId: string; cwd: string; title: string; message: string; via: string; plan?: boolean }): Promise<number>;
    /** Send a session a message for a person, after its current work (`via` says by what): a task session's report. */
    sendToSession(request: { userId: string; session: number; message: string; via: string }): Promise<void>;
    /** Hear sessions' runs end, fail, or wait for approval, as the phone does; returns how to stop. */
    onSessionEvent(listener: (event: { kind: string; session: number; text: string }) => void): () => void;
    /** Keep the ends of the sessions `test` names from the phone (approvals and failures still reach it). */
    quietSessions(test: (session: number) => boolean): () => void;
    /** Run a command in a folder here or on a machine; never throws for its exit code. */
    run(cwd: string, command: string, timeoutSeconds?: number): Promise<{ code: number; stdout: string; stderr: string }>;
    /**
     * Settle a session (out of the active list until something happens there): a task session whose run ended. `ifUnset`:
     * only when nothing settled or un-settled it before (a backfill must not undo a person's Un-settle).
     */
    settleSession(session: number, reason: string, ifUnset?: boolean): Promise<void>;
    /** Put a session in a group the list shows together (a project's team), or take it out (null). */
    groupSession(session: number, group: { id: string; title: string; role: "lead" | "task" } | null): Promise<void>;
    /** A session's title, or undefined when there is no such session. */
    sessionTitle(session: number): string | undefined;
    /** The machine a session works on (its name), or undefined when it works here or there is no such session. */
    sessionMachine(session: number): string | undefined;
    /** A conversation's folder (`machine:<id>:<path>` on a machine), where its bash starts. */
    cwdOf(conversationId: ConversationId): string;
    /**
     * Teammates' scoped accounts in this pi-phone (PP-55: sessions shared through the team server). `save` makes one
     * (answering its token, once) or changes one: Can write is `guest`, Can watch is `viewer`, each limited to
     * `sessions`; `budget` is their spend limit (null: none). `remove` ends it, and its open pages, at once.
     */
    readonly sharedCopy: {
        /** A session as a Pi session file (PP-59), for the gateway to hand to a teammate. */
        export(session: number): Promise<{ title: string; text: string }>;
        /** A Pi session file from a teammate's shared session, continued here as a new session in the default folder. */
        import(name: string, text: string): Promise<{ id: number }>;
    };
    readonly teammates: {
        save(account: { id?: string; name: string; role: "guest" | "viewer"; sessions: string[]; budget?: number | null }): { id: string; token?: string };
        remove(id: string): void;
        exists(id: string): boolean;
    };
    /**
     * Where a session's work is now: working (since when), waiting for an approval, or ended (failed or not, and when, if
     * this process saw it end). Undefined when there is no such session.
     */
    sessionState(session: number): { busy: boolean; busySince?: number; waiting: boolean; failed: boolean; endedAt?: number } | undefined;
    /** A session's last answer, as one line (empty when it has none): what a run that ended unheard said. */
    lastAnswer(session: number, whole?: boolean): Promise<string>;
    /**
     * Resolves once the app has opened: its sessions read back and the harness up. Extensions load before that, so what
     * they do with sessions as they start waits for it.
     */
    ready(): Promise<void>;
    /** Everyone in the app now, by id, name, and role (the Projects extension's sharing). */
    people(): { id: string; name: string; role: Role }[];
    /**
     * Signed-in devices as `userId` sees them (Settings › People › Devices): the owner everyone's, others their own; and
     * signing one out, or every other one of theirs (the owner's also replaces the owner token).
     */
    devices(userId: string): { id: string; user: { id: string; name: string; role: Role }; name: string; createdAt: number; lastSeen?: number; address?: string; app?: boolean; open: boolean }[];
    signOutDevice(userId: string, id: string): void;
    /** Every app setting and action Pi may use (`settings-registry.ts`), as `userId` may: the `settings` tools' source. */
    appSettings(): { settings: Setting[]; actions: AppAction[]; targets: Record<TargetKind, () => Promise<string[]> | string[]> };
    /** A person by id, for what Pi does as them. */
    person(userId: string): User;
    signOutEverywhere(userId: string): void;
    /** Whether a person may see a session, as the app decides it for them (`canSee`). */
    canSee(userId: string, conversationId: ConversationId): boolean;
    /**
     * The step check of a tool's write (PP-730), for a writer that takes one (`schedules.add`, `pause`, `cancel`): last in
     * its commit, it refuses the write once the person the run works for can no longer steer there, or the call stopped.
     */
    runCheck(conversationId: ConversationId, context: { readonly abortSignal?: AbortSignal | undefined }): StepCheck;
    /**
     * A drop-in's step check (PP-730) right before a write of its own (`host.data.set`) that comes after a wait: throws a
     * 403 once the person `source` means (`{ person }`, or the one a session works for) may no longer use a part of the
     * module open to `access`, as `web.route`'s `access` decided before the wait.
     */
    stepCheck(source: SessionSource, access: WebAccess): void;
    /**
     * Ask the person Pi works for on a card in the session, as an approval asks: their answer, with the values they
     * typed, goes to the extension, never to Pi or into the transcript. Do not keep the values in a memo or a document.
     * (pi-pocket 0.22.0's extension point.)
     *
     * @experimental As in pi-pocket 0.22: it can change in a minor release.
     */
    ask(request: AskRequest, context: Context): Promise<AskAnswer>;
    /**
     * The owner's drop-in extensions (`drop-in-install.ts`, PP-173): what a package would replace (it throws for a
     * built-in module's name), and installing one as a person (the owner alone), switched off.
     */
    readonly dropIns: {
        replaces(pkg: DropInPackage): string[];
        /** `creator`: a made drop-in's version (PP-369), the only way a `made-` module installs. */
        install(
            userId: string,
            pkg: DropInPackage,
            replace: boolean,
            options?: { creator?: boolean },
        ): Promise<{ file: string; installed: boolean; replaces: string[] }>;
        /**
         * Take a drop-in away (PP-372; PP-369's Undo): switched off, then its files removed; its data in
         * extension-data stays unless `data`. The owner's.
         */
        remove(userId: string, file: string, options?: { data?: boolean }): Promise<unknown>;
        /** Whether a module is switched on now. */
        enabled(file: string): boolean;
    };
    /**
     * The extension modules, for `extension_inspect` (PP-368): each as the Extensions sheet has it (on or off, loaded,
     * failed or refused and why, what it added), the drop-ins never loaded for a built-in module's file name, the tool
     * names a drop-in may not take, the drop-in folder, the newest reports tabs made on a module's browser part, and on
     * the places browser parts share (PP-371: docks, colours).
     */
    readonly extensionModules: {
        list(): ExtensionInfo[];
        nameClashes(): { file: string; path: string }[];
        builtInToolNames(): Set<string>;
        dropInFolder(): string | undefined;
        browserReports(file: string): { ready?: BrowserReport; failed?: BrowserReport };
        browserPlaces(): PlacesReport | undefined;
    };
    /**
     * Hide a value from what Pi and people read: command output as it streams, every tool's result, and people's
     * messages to Pi. It shows as `[label]`, as the owner's secrets show as `[secret NAME]`. Returns how to stop; pass
     * that to `web.onDispose`. (pi-pocket 0.22.0's extension point.)
     *
     * @experimental As in pi-pocket 0.22: it can change in a minor release.
     */
    hide(value: HiddenValue): () => void;
    /** The app's own secrets (owner token, push private key, Pi's sign-ins), hidden in every session (`core-secrets.ts`). */
    readonly coreSecrets: CoreSecrets;
    /**
     * Add environment variables to the commands Pi and people run in sessions (bash, `!` commands, goal checks), chosen
     * for each command. What the app sets itself (PATH, the owner's secrets a command names) is not replaced. Returns
     * how to stop; pass that to `web.onDispose`. (pi-pocket 0.22.0's extension point.)
     *
     * @experimental As in pi-pocket 0.22: it can change in a minor release.
     */
    commandEnv(provider: CommandEnvProvider): () => void;
    /**
     * Add a note for the model right after a person's message, as an entry of its own (PP-579, pi-pocket 0.30's
     * `annotateTurns`): `annotate` gets the turn and returns the note's text, or undefined for none. Only a message placed
     * at once (Pi idle there, nothing queued) gets notes; all annotators have 2 s together, and a note is at most 4,000
     * characters. `name` (1 to 60 letters, digits, `.`, `_`, `:`, `-`) shows with each note. Returns how to stop; pass
     * that to `web.onDispose`.
     *
     * @experimental As in pi-pocket 0.30.
     */
    annotateTurns(name: string, annotate: TurnAnnotator): () => void;
    /**
     * Outside data (a chat message, a feed's item, a service's event) to a session as a message for a person (PP-579,
     * pi-pocket 0.29's `inbox.deliver`, with 0.32's `mode`): fenced as data, once per `key`, capped per `limit.bucket`.
     * Throws an error whose `status` says why it did not go: 400, 410, 429, or 409 (try again later, same key).
     *
     * @experimental As in pi-pocket 0.29.
     */
    readonly inbox: InboxApi;
    /** Report something odd to the log and the connected clients: with `conversationId`, to that session's tabs only. */
    notice(
        level: "info" | "warning" | "error",
        message: string,
        conversationId?: ConversationId,
    ): void;
    /**
     * Why work Pi would start in a conversation with nobody asking (a subagent's report, say) may not start now: the
     * spend limit its session or whoever pays there reached. Undefined when it may.
     */
    heldBack(conversationId: ConversationId): string | undefined;
    /** Call `listener` whenever the owner changes a spend limit; returns how to stop. */
    onLimitsChanged(listener: () => void): () => void;
    /** Whether a conversation's model request waits for a provider's limit now (`limit-gate.ts`): no stall (PP-570). */
    limitWaiting?(conversationId: ConversationId): boolean;
    /** The stall watch's times (PP-583, the owner's settings): no progress for `softMs` tells the parent, `hardMs` stops; 0: off. */
    stallTimes?(): { softMs: number; hardMs: number };
    /**
     * Stop one running tool call of a conversation's current round, by its call id, as a stop of that call alone: the
     * run goes on with its result (the stall watch, PP-570). Whether there was one to stop.
     */
    stopToolCall?(conversationId: ConversationId, callId: string): Promise<boolean>;
    /** The PARA wiki (`para.ts`): pi-para's, opened on the para module's first load. */
    readonly para: Para;
    /** The owner's secrets (`secrets.ts`): what Pi may use where, and values for commands, never for the model. */
    readonly secrets: Secrets;
    /** A role's policy from the server edition's gateway (`policy.ts`, PP-22): everything allowed without one. */
    readonly policy: PolicyStore;
    /** The app's machines and SSH keys, as the Machines sheet changes them: for Pi's `machine_add` (PP-139). */
    readonly machineStore: Machines;
    readonly sshKeys: SshKeys;
    /** The tools pi-phone installs on machines (`machine-tools.ts`): `machine_add` installs those its card kept ticked. */
    readonly machineTools: MachineTools;
    /** Background work in one job shape (`jobs.ts`, PP-731): its records, output tails and interruptions. */
    readonly jobs: Jobs;
    /** Pi controls phones (`phone-control.ts`, PP-141): control sessions, the Never list, the phone's service. */
    readonly phone: PhoneControl;
    /** Pi controls computers (`computer-control.ts`, PP-178): sessions on machines through ocu, the Never list, the panel. */
    readonly computer: ComputerControl;
    /** The session a conversation belongs to: itself, or a subagent's session. */
    rootOf(conversationId: number): number;
    /** The conversation that spawned a subagent's; undefined for any other conversation. */
    parentOf(conversationId: number): number | undefined;
    /**
     * The session a `/better` helper reads for (PP-506), undefined for any other conversation: a helper's sections say what
     * its session's say, so its request starts as the session's does.
     */
    betterSessionOf(conversationId: number): number | undefined;
    /** Image generation (`image-gen.ts`, PP-275): its providers and models, as Settings › Images has them. */
    readonly images: ImageGen;
    /** Videos through OpenRouter (PP-297): the models that watch them, and asking one. */
    readonly videos: Videos;
    /** Audio on the Codex sign-in (PP-261): transcribing files. */
    readonly audio: Audio;
    /** Web search's provider and keys (`web/access.ts`), as Settings › Web access has them. */
    readonly web: WebSearch;
    /** X search on the owner's xAI sign-in (`web/x-search.ts`, PP-659): the `x_search` tool's, offered while it is there. */
    readonly xSearch: XSearch;
    /**
     * The team server's gateway (PP-40): its internal address, and this pi-phone's token there, for the services
     * pi-phones share (the team's boards). Undefined on the phone and a single-owner server.
     */
    readonly teamServer: { url: string; token: string } | undefined;
    /** The team machines this person may use, asked of the team server again (PP-82): after Pi changed them. */
    syncTeamMachines(): Promise<void>;
    /** Where commands run for a session in `cwd`, its output not redacted: for `secret_save` to read a value. */
    envOf(cwd: string): ExecutionEnv;
    /** Capture of idle sessions into the wiki (`para-capture.ts`). */
    readonly wikiCapture: Pick<ParaCapture, "capture" | "status" | "setMinutes" | "renew">;
    /** The Jev model that ranks the wiki's search (Menu › Wiki, `wiki.rerankModel`): a listed Jev id, "off", or "default". */
    setWikiRerankModel(model: unknown): Promise<void>;
    /**
     * Other sessions, as the person a session works for (`session-control.ts`): the sessions tools; and `start`, an
     * ordinary session an extension starts (`SessionsApi`, PP-380).
     */
    readonly sessions: SessionsApi &
        Pick<
        SessionControl,
        | "list"
        | "on"
        | "relations"
        | "lastLines"
        | "artifacts"
        | "status"
        | "read"
        | "start"
        | "startLinked"
        | "send"
        | "lineTo"
        | "repliesByDefault"
        | "unsend"
        | "routes"
        | "connect"
        | "cut"
        | "release"
        | "withdraw"
        | "create"
        | "stop"
        | "wait"
        | "approvals"
        | "deny"
        | "piSessions"
        | "importPiSession"
        | "continueInPi"
        | "bringBack"
        | "update"
        | "groups"
        | "checkRescue"
        | "checkFork"
        | "fork"
        | "newContext"
        | "compact"
        | "removalPlan"
        | "remove"
        | "freeze"
        | "frozen"
        | "queued"
        | "used"
        | "limitOf"
        | "isHeld"
    >;
    /** Old sessions searched and read, as the person a session works for (`session-search.ts`, PP-588). */
    readonly sessionSearch: Pick<SessionSearch, "search" | "entries" | "sketch" | "facts">;
    /** This session's own history after a compaction (`total-recall.ts`, PP-651): transcript_search and transcript_read. */
    readonly totalRecall: Pick<TotalRecall, "search" | "read">;
    /** Messages to Pi for later: the schedule tool sets up Pi's own, and pauses and resumes them (PP-574). */
    readonly schedules: Pick<Schedules, "add" | "cancel" | "list" | "pause" | "task">;
    /** Sessions' goals: the goals extension runs their checks and counts them. */
    readonly goals: Pick<Goals, "get" | "run" | "record" | "mayContinue">;
    /** Self-compaction (PP-473): compact_self queues one; the generation's and the compaction's hooks run it. */
    readonly selfCompact: Pick<SelfCompact, "queue" | "refused" | "onYield" | "apply" | "summaryFor">;
    /**
     * Subagents' context and cache (PP-511): their figures for status, and compacting a cold one before new work; and one
     * that finished its work, while its cache is warm (PP-513).
     */
    readonly coldSubagents: Pick<ColdSubagents, "figures" | "check" | "compact" | "finished" | "finish">;
    /** Idle subagents retired from their session (PP-515): at each subagent call; and which status lists without all. */
    readonly subagentRetire: Pick<SubagentRetirement, "auto" | "recent">;
    /**
     * Text from elsewhere made safe for Pi to read (`fence.ts`): `quoted` gives one line, cut to `max`, without
     * invisible characters or any tag, in quotes it cannot close; `defang` keeps the lines, but no closing tag survives,
     * for text put between tags of your own. Tell Pi in the same place that it is data.
     */
    readonly text: { quoted(text: string, max?: number): string; defang(text: string): string };
    /** The thinking levels, lowest first, as a model and a session name them. */
    readonly thinkingLevels: readonly ModelThinkingLevel[];
}

/**
 * Who may use a module's web part: the owner alone (the default), anyone who can steer, or anyone who can view. People
 * invited to one session never may: a web part belongs to the whole app.
 */
export type WebAccess = "owner" | "steer" | "view";

export type WebMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A request to a module's route, as its handler gets it. */
export interface WebRequest {
    readonly method: WebMethod;
    /** The path's `:name` parts, by name. */
    readonly params: Readonly<Record<string, string>>;
    readonly query: URLSearchParams;
    /** The JSON object the browser sent; empty for GET and DELETE. */
    readonly body: Readonly<Record<string, unknown>>;
    /** Who asked. */
    readonly user: { readonly id: string; readonly name: string; readonly role: Role };
    /** Aborted when the browser stops waiting for the answer. */
    readonly signal: AbortSignal;
}

/**
 * What a route answers: a value sent as JSON (undefined sends `{}`), or a Web `Response`, streamed for a file or a long
 * answer (PP-579, pi-pocket 0.32): only its `content-type`, `content-disposition`, `cache-control` and `x-*` headers go
 * through, and a 3xx is refused. An error made with `web.error` answers with its status and words; any other throw is
 * a 500, whose words only the owner sees.
 */
export type WebHandler = (request: WebRequest) => unknown;

/**
 * A module's own part of the app, the second argument of its default export: routes under `/api/x/<module>/`, a browser
 * module that adds to the app's screens, events from here to that browser module, and commands for the message box.
 * Routes, the browser module, and commands are registered while the module loads; they go with it when it reloads or
 * is turned off.
 */
export interface ExtensionWeb {
    /** The version of this API (`POCKET_API` in `extension-web.ts`). */
    readonly api: number;
    /** The module's name: its file's, without `.ts`. Its routes are under `/api/x/<module>/`. */
    readonly module: string;
    /** Answer `method` requests to `/api/x/<module>/<path>`. A part of `path` written `:name` matches any one part. */
    route(
        method: WebMethod,
        path: string,
        handle: WebHandler,
        /** `maxBytes`: the largest JSON body it takes, up to 16 MB (1 MB unless said). */
        options?: { access?: WebAccess; maxBytes?: number },
    ): void;
    /**
     * The browser module that adds to the app: a `.js` file beside this module, or a folder with an `index.js` and the
     * files it imports. Browsers of the people `access` lets in load it.
     */
    client(entry: string, options?: { access?: WebAccess }): void;
    /**
     * Send the browser module an event (`pocket.on(event, …)` there): to everyone it loads for, or to one person. `shown`:
     * only to the tabs that show one of its pages or sheets now (PP-728): for what only those listen to, such as a board
     * that reads itself again; a page or sheet that opens later reads what it shows as it opens. Never throws: an event it
     * cannot send (not JSON, too large) goes to the server's log instead.
     */
    send(event: string, data?: unknown, options?: { to?: string; shown?: boolean }): void;
    /** An error for a route to throw: whoever asked gets `status` (400 to 599) and `message` as they are. */
    error(status: number, message: string): Error;
    /**
     * Work for a person only while one of their tabs shows one of the module's pages (PP-732, presence from references):
     * `listen(person)` runs as the first such tab opens the page (people already on it: at once) and answers the
     * functions that stop the work, which run as the last one closes it or its link to the server drops; no pings or
     * leases. Only for people its browser part's access lets in. It goes with this version of the module. A page that
     * comes back after its link dropped misses what was sent meanwhile: `pocket.onConnect` tells it to read again.
     */
    follow(listen: (person: string) => readonly (() => void)[]): void;
    /**
     * Run `dispose` when this version of the module goes: replaced by an edit, turned off, or the server stopping. It
     * may return a promise: a stopping server waits for it, up to 3 s.
     */
    onDispose(dispose: () => unknown): void;
    /**
     * A command people run from the message box as `/name`, while the module loads. It goes with this version of the
     * module, as routes do. `scope: "conversation"` is for whoever may drive the session; `"global"` is the owner's.
     */
    command(name: string, command: ExtensionCommand): void;
}

/** The shape of every module in `src/server/extensions/`: a default export building one or more extensions. */
export type ExtensionModule = {
    /** Builds the module's extensions; a module that only adds to the app returns nothing. It may be async. */
    default: (
        host: PocketHost,
        web: ExtensionWeb,
    ) => Extension | readonly Extension[] | void | Promise<Extension | readonly Extension[] | void>;
    /** The version of the extension API the module needs, when it says: a newer one than the app's is not loaded. */
    pocketApi?: unknown;
};
