/**
 * What people ask of Pi: start and rename sessions, send messages (steer or queue), stop, withdraw, and change the
 * model, thinking level, or folder of a conversation; compact or reset its context and set its instructions; fork it,
 * or send a message again; set plan mode; and remove a session's worktree. Every
 * command checks who may do it, and changes others should know about become activity lines in the session's chat.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
    clampThinkingLevel,
    type ImageContent,
    type ModelThinkingLevel,
    type TextContent,
} from "@earendil-works/pi-ai";
import {
    type AgentChange,
    AgentDoc,
    configure,
    type ConversationCreateOptions,
    type ConversationId,
    defineTask,
    type EntryId,
    InboxDoc,
    type InputSubmissionDraft,
    LiveDoc,
    type ModelRef,
    type SettledSubmissionRecord,
    type SubmissionId,
    type Task,
    type TaskRuntime,
    type Tx,
    type UserInput,
} from "@earendil-works/pi-durable";
import { baseProvider } from "./accounts.ts";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";
import { retireArtifacts } from "./artifact-delete.ts";
import { afterStops, StopGate } from "./stop-gate.ts";
import type { StepCheck } from "./step-check.ts";
import {
    ArtifactsDoc,
    AuthorsDoc,
    ChatDoc,
    NotesDoc,
    PinsDoc,
    PlanDoc,
    type Schedule,
    SessionsDoc,
    STOPPED,
    type SubagentRecord,
    SubagentsDoc,
} from "./docs.ts";
import {
    ATTACHMENTS_HEADING,
    FILE_BLOCK,
    FROM_PREFIX,
    NOTE_ENTRY,
    splitAttachments,
    VOICE_ENTRY,
    VOICE_PREFIX,
    type VoiceData,
} from "./entry-format.ts";
import { documentKind, toMarkdown } from "./documents.ts";
import { describe, HttpError, optionalText } from "./errors.ts";
import { homePath } from "./paths.ts";
import { forModel, MAX_INLINE_IMAGE, modelImage } from "./model-images.ts";
import { mentionedPaths, viewFile } from "./files.ts";
import { isThinkingLevel, THINKING_LEVELS } from "./models.ts";
import { PiSessionError, writeFromPi, writePiEntries } from "./pi-sessions.ts";
import { isRemote } from "./places.ts";
import type { SavedPrompt, SavedPromptItem } from "./saved-prompts.ts";
import {
    activeOverride,
    copyOf,
    INSTRUCTIONS_SECTION,
    keeps,
    SystemPromptDoc,
    type SystemPromptMode,
    type SystemPromptOverride,
    type SystemPromptSource,
} from "./system-prompt.ts";
import { describeMoment, describeRepeat, knownZone } from "./when.ts";
import { snippet } from "./projection.ts";
import { globalModelSettings, projectModelDefault } from "./project-model.ts";
import { expandPromptTemplate, expandSkillCommand, unwrapSkill } from "./prompts.ts";
import { expandReviewCommand } from "./review.ts";
import { SECRET_NAME } from "./secrets.ts";
import { expandCreatorCommand } from "./creator-commands.ts";
import { BUILDER_EXTENSION } from "./extension-builder.ts";
import { clientKey, ownRequest, requestFor, requestPerson } from "./requests.ts";
import { type Resend, resendContent, resendRequest, ResendTask, userContent } from "./resend.ts";
import { asSessionAgent, whyUnanswered } from "./subagent-runs.ts";
import { wantsTitle, writeTitle } from "./titles.ts";
import {
    createWorktree,
    discardWorktree,
    inWorktree,
    removeWorktree,
    sourceFolders,
    type Worktree,
} from "./worktrees.ts";

const context = BACKGROUND_CONTEXT;

export type Attachment = { path: string; name: string; mime: string; size: number };

/**
 * A file in a message's list of attached files (`- path (name, type, size bytes)`, as `submit` writes it, with a
 * document's ` → as Markdown: …` after it), when it is one of the session's uploads in `uploads`: on a machine the
 * list names the copy there, which has the same file name (`Workspace.placeUploads`). A name can hold " (", so the
 * path is the part that ends with "-name".
 */
function attachedFile(line: string, uploads: string): Attachment[] {
    const plain = line.replace(/ → as Markdown: .* \(\d+ bytes\)$/, "");
    const tail = /, ([^,]+), (\d+) bytes\)$/.exec(plain);

    if (!plain.startsWith("- ") || tail === null) {
        return [];
    }

    const head = plain.slice(2, tail.index);

    for (let at = head.indexOf(" ("); at !== -1; at = head.indexOf(" (", at + 1)) {
        const name = head.slice(at + 2);
        // A Windows machine's copy is named with backslashes.
        const path = join(uploads, head.slice(0, at).split(/[\\/]/).pop()!);

        if (basename(path).endsWith(`-${name}`) && existsSync(path)) {
            return [{ path, name, mime: tail[1] === "unknown type" ? "" : tail[1]!, size: Number(tail[2]) }];
        }
    }

    return [];
}

export interface SubmitRequest {
    text: string;
    attachments?: Attachment[];
    /**
     * `steer` joins the running work after its current tool round; `interrupt` stops the run at once (as Stop does) and
     * sends the message to the idle conversation; anything else queues a follow-up while busy.
     */
    mode?: "steer" | "followUp" | "interrupt";
    /** Client-generated, so a retried POST does not submit twice. */
    requestId: string;
    /** Send the files the message mentions with `@` along with it, so Pi need not read them first. */
    inlineFiles?: boolean;
}

/** How many `@` mentioned files go along with a message, and how much of them. */
const MAX_MENTIONED = 10;
const MAX_MENTIONED_FILE = 100_000;
const MAX_MENTIONED_TOTAL = 300_000;
const IMAGE_MIME: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".heic": "image/heic",
    ".heif": "image/heif",
};
const MAX_TITLE = 120;
/** A title as stored: one line, so it cannot pass for more lines where it is quoted (PiP's lists, reports). */
const oneLine = (title: string): string => title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
/**
 * What a subagent's name drops where it is quoted, to keep its letters, marks, and digits, in every script ("हिन्दी",
 * "サーバー"), its spaces, and ". _ -": no mark of its own then closes the quotes. Every quote mark goes, and every other
 * sign or symbol ("″", "´"); every control, those that turn the text around, hide, or end its isolate too; and the
 * modifier letters that are quote marks or apostrophes in form ("ʺ", "ʼ", "ˮ", the Greek "ʹ", NKo's "ߴ", the saltillo
 * "ꞌ").
 */
const UNQUOTED = /[^\p{L}\p{M}\p{N}\s._-]|[\u02B0-\u02FF\u0374\u07F4\u07F5\uA78B\uA78C]/gu;
/** A mark with no letter or digit under it (first, or after a space), which would sit on the quote beside it. */
const UNBORNE = /(?<![\p{L}\p{M}\p{N}])\p{M}+/gu;

/**
 * A person's activity line when they dealt with a subagent's failure, in its parent session: Pi named it, so quoted, and
 * isolated (U+2068 … U+2069), so a name that ends in right-to-left letters keeps the closing quote and what follows (the
 * line's clock) after it. It cannot end the isolate itself: such controls are among what it drops.
 */
export const dealtWith = (name: string): string => {
    const shown = snippet(name.replace(UNQUOTED, "").replace(UNBORNE, ""), 60);

    return `dealt with the failure of subagent “\u2068${shown}\u2069”`;
};

/** What dismissing a subagent's failure came to: `newer` when it failed again since the failure seen. */
type Dismissal = { dismissed: boolean; newer?: true };
/** The extension that makes plan mode block changes; without it, plan mode would do nothing. */
const PLAN_EXTENSION = "pocket-plan";
/** What Pi is told when someone approves its plan. */
const PLAN_APPROVED = "The plan is approved. Go ahead and carry it out.";
/** Longest handoff note for a new context, and longest instructions for Pi. */
const MAX_HANDOFF = 20_000;
const MAX_INSTRUCTIONS = 8000;

/**
 * What the System prompt editor shows (`Commands.systemPrompt`): what requests send (`mode`, `text`; null for Pi's
 * own), the session's copy kept while Pi's own prompt is chosen (`copy`, PP-661), the saved prompt it came from
 * (`from`), and the owner's saved prompts (`saved`, without their texts).
 */
export type SystemPromptView = {
    mode: SystemPromptMode | null;
    text: string | null;
    copy: SystemPromptOverride | null;
    from: SystemPromptSource | null;
    saved: SavedPromptItem[];
    whole: string;
    own: string;
    kept: string[];
};

/** A request's override: `{ mode, text }` with a text, or null to clear it. */
function systemPromptOverride(value: unknown): SystemPromptOverride | null {
    if (value === null) {
        return null;
    }

    const { mode, text } = (typeof value === "object" ? value : {}) as { mode?: unknown; text?: unknown };

    if (mode !== "base" && mode !== "full") {
        throw new HttpError(400, "The mode is base or full.");
    }

    if (typeof text !== "string" || text.trim() === "") {
        throw new HttpError(400, "Give the system prompt's text, or clear it.");
    }

    return { mode, text };
}

/** Where a new session works: a folder, and the worktree it is in when the session has one of its own. */
type Place = { cwd: string; worktree?: Worktree; skipped: string[]; refused: string[] };

/** An entry id from a request, or a 400. */
function entryIdOf(value: unknown): number {
    const id = Number(value);

    if (!Number.isInteger(id) || id < 0) {
        throw new HttpError(400, "entryId must be a message id");
    }

    return id;
}

/** A request's model, when it names one, must name a provider and a model id. */
function checkModel(asked: { provider?: unknown; modelId?: unknown } | undefined): void {
    if (
        asked !== undefined &&
        (typeof asked !== "object" ||
            asked === null ||
            typeof asked.provider !== "string" ||
            typeof asked.modelId !== "string")
    ) {
        throw new HttpError(400, "model must name a provider and a model id");
    }
}

/** A person's message to a failed subagent (`subagent`, its conversation), followed to its end; `failure`, its own then. */
type Followed = { subagent: number; requestId: string; failure: number; by: string };

/**
 * What a person's run of subagent `id` came to, on its record in its parent's `doc`, kept as its reports keep what Pi's
 * work came to: answered, it is done and needs nobody; unanswered, it failed again (or was stopped), which is its
 * failure now, and needs someone even if the one before was dismissed. Not while its record holds a failure newer than
 * `failure`, the one they wrote to: nobody saw that one. The subagent's name when this cleared its failure.
 */
function settle(
    doc: { agents: Record<string, SubagentRecord> },
    id: ConversationId,
    failure: number,
    result: { status: string; reason?: string; detail?: unknown },
): string | undefined {
    const name = Object.keys(doc.agents).find((each) => doc.agents[each]!.conversationId === id);
    const record = name === undefined ? undefined : doc.agents[name]!;

    if (record === undefined || (record.failed === true && (record.answeredAt ?? 0) !== failure)) {
        return undefined;
    }

    const cleared = record.failed === true && result.status !== "unanswered" ? name : undefined;

    record.answeredAt = Date.now();
    record.failed = result.status === "unanswered";

    if (result.status === "unanswered") {
        record.error = whyUnanswered(result.reason ?? "", result.detail);
    } else {
        delete record.error;
    }

    return cleared;
}

/**
 * What a person's message (`requestId`) to subagent `id` came to; undefined when it is not there, or is left in the
 * subagent's queue with no run to take it. Pi Durable leaves a failed run's queue alone, so a message sent while a run
 * went on, which then failed, waits for the next one someone sends, if anyone does: its follow ends then, and the
 * message stays where it is. Its known request id gives back the message sent, as it is now: nothing is sent again.
 */
async function followed(
    runtime: TaskRuntime<Followed, { phase: "wait" }, null, object>,
    id: ConversationId,
    requestId: string,
    context: Context,
): Promise<SettledSubmissionRecord | undefined> {
    // Where it is: gone, left (queued with no run), or sent. One commit reads both, and writes nothing.
    const where = async () => {
        let found = "gone" as "gone" | "left" | "sent";

        await runtime.commit(async (tx) => {
            const record = await tx.submissionByRequest(id, requestId);

            if (record !== undefined) {
                found =
                    record.status === "queued" && (await tx.doc(LiveDoc, id)).run === undefined
                        ? "left"
                        : "sent";
            }
        }, context);

        return found;
    };

    if ((await where()) !== "sent") {
        return undefined;
    }

    const submission = await (
        await runtime.conversation(id, context)
    )?.submit({ type: "input", content: "", requestId }, context);
    const watch = await runtime.watchDoc(LiveDoc, id, context);
    let leave!: () => void;
    const left = new Promise<undefined>((resolve) => {
        leave = () => resolve(undefined);
    });
    // The look under way, if any: one the watch started may still be going when it stops.
    let looking: Promise<void> = Promise.resolve();

    // Each time the subagent has no run, a look at whether this message is left behind. A failed one is reported.
    const look = (live: { run?: unknown } | null) => {
        if (live !== null && live.run === undefined) {
            looking = where().then(
                (found) => (found === "left" ? leave() : undefined),
                (error: unknown) => runtime.report(error),
            );
        }

        return looking;
    };

    if (submission === undefined) {
        await watch?.stop();

        return undefined;
    }

    try {
        if (watch !== undefined) {
            // A listener is never called inline, so the value it started on is this one's to look at.
            await look(watch.value);
            watch.start(async (call) => {
                if (call.kind === "value") {
                    await look(call.value);
                }
            });
        }

        return await Promise.race([submission.wait(context), left]);
    } finally {
        // On every way out, so no watch outlives the phase, nor a look its commit.
        await watch?.stop();
        await looking;
    }
}

export class Commands {
    readonly #app: PocketApp;
    /** Admissions wait for a Stop under way (PP-646, `stop-gate.ts`): every Stop and Interrupt here goes through it. */
    readonly stops: StopGate;
    /**
     * Follows a person's message to a failed subagent to its end and settles the failure by it (`settle`): a task of the
     * parent's, beside its work, so a restart before the run ends still settles it, as the subagent's reports do Pi's
     * work. It finds the message by its request id, and never sends one (`followed`). Answered, the parent's activity
     * says who dealt with the failure. A message left in the queue by a run that failed ends it, settling nothing.
     */
    readonly followTask: Task<Followed, { phase: "wait" }, null, object>;

    constructor(app: PocketApp) {
        this.#app = app;
        this.stops = new StopGate(() => app.harness, context);
        this.followTask = defineTask<Followed, { phase: "wait" }, null>({
            name: "pocket.follow-failure",
            version: 1,
            initial: () => ({ phase: "wait" }),
            phases: {
                wait: async (task, runtime, context) => {
                    const { subagent, requestId, failure, by } = task.input;
                    const id = subagent as unknown as ConversationId;
                    const settled = await followed(runtime, id, requestId, context);
                    let cleared: string | undefined;

                    await runtime.commit(async (tx) => {
                        if (settled !== undefined) {
                            cleared = settle(
                                await tx.doc(SubagentsDoc, runtime.conversationId),
                                id,
                                failure,
                                settled,
                            );
                        }

                        return {
                            status: "terminal",
                            outcome: { status: "completed", result: null },
                        };
                    }, context);

                    const user = app.config.userById(by);

                    if (cleared !== undefined && user !== undefined) {
                        await app.collab.activity(runtime.conversationId, user, dealtWith(cleared));
                    }
                },
            },
            abort: (_task, runtime, context) =>
                runtime.commit(
                    () => ({ status: "terminal", outcome: { status: "aborted" } }),
                    context,
                ),
        });
    }

    /** Start a session in a folder; with `worktree`, in a git worktree of its own made from that folder. */
    async createSession(
        user: User,
        request: { cwd?: string; title?: string; worktree?: unknown },
        {
            projectDefaults = true,
            linkedFrom,
            model,
            thinkingLevel,
            init,
        }: {
            projectDefaults?: boolean;
            /** The session that started this one (Pi's session_start, PP-157): it shows under that one. Never from a request body. */
            linkedFrom?: ConversationId;
            /** The model it starts on, instead of a new session's (an extension's `host.sessions.start`, PP-380). */
            model?: ModelRef;
            /** The thinking level it starts on; with `model` absent, for a new session's model. */
            thinkingLevel?: ModelThinkingLevel;
            /** More of the commit that makes it, after its agent and its row in the list: a throw makes nothing. */
            init?: (tx: Tx, id: ConversationId) => Promise<void>;
        } = {},
    ): Promise<{ id: ConversationId }> {
        const app = this.#app;

        app.requireSteer(user);

        if (user.sessions !== undefined) {
            throw new HttpError(403, "You were invited to one session and cannot start new ones.");
        }

        const given = optionalText(request.title, "title");
        const title = (given === undefined ? undefined : oneLine(given)) || undefined;
        const folder = await app.workspace.checkPlace(
            optionalText(request.cwd, "cwd") ?? app.defaultCwd,
        );
        const now = Date.now();

        if (request.worktree === true && isRemote(folder)) {
            throw new HttpError(400, "A worktree of its own is for folders on this phone; on a machine, start the session in a folder there.");
        }

        return this.#inPlace(
            folder,
            request.worktree === true,
            title ?? basename(folder),
            async ({ cwd, worktree }) => {
                // An internal caller about to apply a person's explicit model keeps its previous starting pair.
                const defaults = this.#defaultModel(undefined, projectDefaults ? cwd : undefined);
                const initial = {
                    model: model ?? defaults.model,
                    thinkingLevel: thinkingLevel ?? defaults.thinkingLevel,
                };
                const conversation = await app.harness.createConversation(
                    {
                        ownership: { kind: "ownerless" },
                        agent: {
                            cwd,
                            ...(initial.model === undefined ? {} : { model: initial.model }),
                            ...(initial.thinkingLevel === undefined
                                ? {}
                                : { thinkingLevel: initial.thinkingLevel }),
                        },
                        init: async (tx, id) => {
                            const sessions = await tx.doc(SessionsDoc);

                            sessions.items[String(id)] = {
                                cwd,
                                createdAt: now,
                                updatedAt: now,
                                createdBy: user.id,
                                ...(title === undefined ? {} : { title }),
                                ...(worktree === undefined ? {} : { worktree }),
                                ...(linkedFrom === undefined ? {} : { linkedFrom: { id: Number(linkedFrom) } }),
                            };
                            await init?.(tx, id);
                            // Still one who may start sessions, as the session is made (PP-730).
                            await app.stepCheck(tx, user, undefined, "start");
                        },
                    },
                    context,
                );

                return { id: conversation.id };
            },
        );
    }

    /**
     * Attachments where the session's tools can open them: as they are for a session on this phone; for one on a
     * machine (`places.ts`), copied to `~/.pi/mobile/uploads/<server id>/<session>/` there (beside pi-env's own folder, out of the
     * project and its git status), with their paths there. A copy that fails stops the message, naming the file.
     */
    /**
     * Each attached document's Markdown, by markit, saved beside it (`report.pdf.md`). One that cannot be read says so
     * as a notice, and goes as it is.
     */
    async #convertDocuments(
        id: ConversationId,
        attachments: readonly Attachment[],
    ): Promise<{ from: Attachment; markdown: Attachment }[]> {
        const done: { from: Attachment; markdown: Attachment }[] = [];

        for (const file of attachments) {
            const kind = documentKind(file.name, file.mime);

            if (kind === undefined) {
                continue;
            }

            try {
                const { markdown } = await toMarkdown(readFileSync(file.path), file.name, file.mime);
                const path = `${file.path}.md`;

                writeFileSync(path, markdown, { mode: 0o600 });
                done.push({ from: file, markdown: { path, name: `${file.name}.md`, mime: "text/markdown", size: Buffer.byteLength(markdown) } });
            } catch (error) {
                this.#app.notice("warning", `Could not read ${file.name} as a document: ${describe(error)}`, id);
            }
        }

        return done;
    }

    async #placeAttachments(id: ConversationId, attachments: readonly Attachment[]): Promise<Attachment[]> {
        const placed = await this.#app.workspace.placeUploads(
            id,
            attachments.map((file) => file.path),
        );

        return attachments.map((file, index) => ({ ...file, path: placed[index]! }));
    }

    /**
     * Continue one of Pi's sessions here: a new session with its history, in its folder (or `folder`, for a session
     * whose folder is not on this machine, such as one imported from elsewhere), with its model when that one is signed
     * in here (`pi-sessions.ts`). The owner's, as Pi's own files are.
     *
     * One converted from Claude Code starts with this app's default model instead (PP-498): Claude Code's model on
     * whichever account "anthropic" is here is nobody's choice. `model` (`provider/id`, signed in here) is the card's
     * choice of another, for any session.
     *
     * A session of any size (PP-486): its messages are read from the file as they are written, in commits of a few
     * megabytes, and the session joins the list with the last commit, whole. One that fails on the way stays out of the
     * list, with what it had written.
     */
    async continuePiSession(user: User, path: string, folder?: string, model?: string): Promise<{ id: ConversationId }> {
        const app = this.#app;
        const chosen = model === undefined ? undefined : this.#signedIn(model);
        const copy = await app.piSessions.open(user, path);

        try {
            const session = copy.index;
            let cwd: string;

            try {
                cwd = await app.workspace.checkPlace(folder ?? session.cwd);
            } catch {
                throw new HttpError(
                    400,
                    folder === undefined
                        ? `The folder this Pi session worked in is not on this phone: ${session.cwd}. Choose a folder for it.`
                        : `There is no folder ${folder}`,
                );
            }

            const start =
                chosen !== undefined
                    ? this.#defaultModel({ model: chosen, thinkingLevel: session.thinkingLevel })
                    : app.piSessions.claudeKept(path) !== undefined
                      ? this.#defaultModel()
                      : this.#defaultModel(session);
            const conversation = await app.harness.createConversation(
                {
                    ownership: { kind: "ownerless" },
                    agent: {
                        cwd,
                        ...(start.model === undefined ? {} : { model: start.model }),
                        ...(start.thinkingLevel === undefined
                            ? {}
                            : { thinkingLevel: start.thinkingLevel }),
                    },
                },
                context,
            );
            const id = conversation.id;
            const made = new Map<string, EntryId>();

            try {
                for await (const batch of copy.batches()) {
                    await conversation.commit((tx) => writePiEntries(tx, id, batch, made, { keep: (from) => copy.wanted(from) }), context);
                }

                const now = Date.now();

                await conversation.commit(async (tx) => {
                    (await tx.doc(SessionsDoc)).items[String(id)] = {
                        cwd,
                        title: copy.title.slice(0, MAX_TITLE),
                        createdAt: now,
                        updatedAt: now,
                        createdBy: user.id,
                        fromPi: { session: session.id, count: session.count },
                    };
                    await writeFromPi(tx, id, copy.edits, { session: session.id, title: copy.title, file: path }, (from) => made.get(from));
                }, context);
            } catch (error) {
                app.log(`continuing the Pi session ${path} stopped: ${describe(error)}; conversation ${id} stays out of the list`);

                if (error instanceof PiSessionError) {
                    throw new HttpError(400, error.message);
                }

                throw error;
            }

            return { id };
        } finally {
            await copy.close();
        }
    }

    /**
     * Run `create` with the folder a new session works in: `cwd` itself, or, when `isolated`, the matching folder in a
     * new git worktree made from it, named after `label`. A worktree whose session `create` did not make is discarded.
     */
    async #inPlace<T>(
        cwd: string,
        isolated: boolean,
        label: string,
        create: (place: Place) => Promise<T>,
    ): Promise<T> {
        if (!isolated) {
            return create({ cwd, skipped: [], refused: [] });
        }

        const made = await createWorktree(cwd, join(this.#app.dataDir, "worktrees"), label);

        if (made.refused.length > 0) {
            const names = made.refused.slice(0, 5).join(", ") + (made.refused.length > 5 ? ", …" : "");

            this.#app.notice(
                "warning",
                `New files not copied into the worktree on ${made.worktree.branch}, as a folder on their way is a symbolic link or a file in the last commit, or something is in their place: ${names}`,
            );
        }

        try {
            return await create(made);
        } catch (error) {
            await discardWorktree(made.worktree).catch((cleanup: unknown) =>
                this.#app.log(`worktree ${made.worktree.path} left behind: ${describe(cleanup)}`),
            );

            throw error;
        }
    }

    /** Remove a session's worktree folder; its branch stays. One with uncommitted changes stays too, unless `force`. */
    async removeWorktree(id: ConversationId, user: User, force: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        const worktree = app.sessionMeta(id)?.worktree;

        if (worktree === undefined) {
            throw new HttpError(404, "This session has no worktree");
        }

        const inside = (cwd: string) => inWorktree(worktree, cwd);

        // Anything at work there would lose its folder: this session's runs, its subagents', or another session's.
        if (app.busyConversations().some((busy) => inside(app.cwdOf(busy)))) {
            throw new HttpError(409, "Pi is working in the worktree: stop it first.");
        }

        // A fork made without a worktree of its own works in this one.
        const sharing = app
            .sessions()
            .find(
                (session) =>
                    session.id !== Number(id) &&
                    inside(app.cwdOf(session.id as unknown as ConversationId)),
            );

        if (sharing !== undefined) {
            throw new HttpError(
                409,
                `“${sharing.title ?? "New session"}” works in this worktree too. Move it to another folder first.`,
            );
        }

        const back = await sourceFolders(worktree);
        const moves = app
            .conversationsOf(id)
            .filter((each) => inside(app.cwdOf(each)))
            .map((each) => ({ id: each, cwd: back(app.cwdOf(each)) }));

        // The step check (PP-730): the folder goes at once after it; what follows only records that it went.
        await app.requireDriver(id, user);
        await removeWorktree(worktree, force === true);

        // The session and its subagents go back to the folders the worktree came from.
        for (const move of moves) {
            await (await app.conversation(move.id)).configure({ cwd: move.cwd }, context);
        }

        const cwd = app.cwdOf(id);

        await app.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(id)];

            if (meta === undefined) {
                return;
            }

            delete meta.worktree;
            meta.cwd = cwd;
        }, context);
        await app.collab.activity(
            id,
            user,
            `removed the worktree; the branch ${worktree.branch} stays, and Pi works in ${homePath(cwd)} again`,
        );
    }

    /** The model and thinking level a new session starts with now. */
    defaultModel(): { model?: ModelRef; thinkingLevel?: ModelThinkingLevel } {
        return this.#defaultModel();
    }

    /** A model named `provider/id` that is signed in here, or a 400 that says it is not. */
    #signedIn(spec: string): { provider: string; modelId: string } {
        const slash = spec.indexOf("/");
        const provider = spec.slice(0, slash);
        const modelId = spec.slice(slash + 1);
        const found =
            slash > 0 && this.#app.models.getAvailableSnapshot().some((each) => each.provider === provider && each.id === modelId);

        if (!found) {
            throw new HttpError(400, `${spec} is not a model signed in here. Choose another.`);
        }

        return { provider, modelId };
    }

    /**
     * The model a new session starts with, always one a person chose: `prefer` (with its thinking level) when it is
     * signed in here, or else the owner's default, even when it is not signed in now: the session then shows that, and
     * its first message fails in sight, where another model would spend on what nobody chose for it. Without an owner's
     * default, ordinary sessions consult trusted project defaults in their final cwd, then the last picked model,
     * then Pi's global default. A no-cwd caller (imports and PiP itself) keeps the legacy default selection. Never
     * the first model there is: with none chosen, the session starts without a model, and someone picks one.
     */
    #defaultModel(
        prefer?: {
            model: { provider: string; modelId: string } | null;
            thinkingLevel: string;
        },
        cwd?: string,
    ): {
        model?: ModelRef;
        thinkingLevel?: ModelThinkingLevel;
    } {
        const { models, config, settings } = this.#app;
        const available = models.getAvailableSnapshot();
        const pick = (provider: string | undefined, id: string | undefined) =>
            provider === undefined || id === undefined
                ? undefined
                : available.find((model) => model.provider === provider && model.id === id);
        const last = config.lastModel;
        const preferred = pick(prefer?.model?.provider, prefer?.model?.modelId);
        const chosen = config.defaultModel;
        const owners =
            chosen === undefined ? undefined : models.getModel(chosen.provider, chosen.modelId);
        const defaults =
            chosen === undefined && cwd !== undefined ? globalModelSettings(cwd) : settings;
        const project =
            chosen === undefined && cwd !== undefined
                ? projectModelDefault(cwd, defaults, models)
                : undefined;
        const lastPicked =
            chosen === undefined && project === undefined
                ? pick(last?.provider, last?.modelId)
                : undefined;
        // Ordinary sessions must not inherit a different project's settings from the server's starting folder.
        // Imported sessions and PiP's own conversation keep their existing selection behavior.
        const global = cwd === undefined ? undefined : defaults.getGlobalSettings();
        const pis =
            chosen === undefined && project === undefined && lastPicked === undefined
                ? pick(
                      cwd === undefined ? settings.getDefaultProvider() : global?.defaultProvider,
                      cwd === undefined ? settings.getDefaultModel() : global?.defaultModel,
                  )
                : undefined;
        const model = preferred ?? owners ?? project?.model ?? lastPicked ?? pis;

        if (model === undefined) {
            return {};
        }

        const level = ((preferred !== undefined
            ? prefer?.thinkingLevel
            : owners !== undefined
              ? chosen?.thinkingLevel
              : project !== undefined
                ? project.thinkingLevel
                : lastPicked !== undefined
                  ? last?.thinkingLevel
                  : cwd === undefined
                    ? settings.getDefaultThinkingLevel()
                    : global?.defaultThinkingLevel) ?? "off") as ModelThinkingLevel;

        return {
            model: { provider: model.provider, modelId: model.id },
            thinkingLevel: clampThinkingLevel(model, level),
        };
    }

    async updateSession(
        id: ConversationId,
        user: User,
        patch: { title?: string; archived?: boolean; settled?: boolean },
    ): Promise<{ repeating: number }> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);
        optionalText(patch.title, "title");

        if (patch.archived !== undefined && typeof patch.archived !== "boolean") {
            throw new HttpError(400, "archived must be true or false");
        }

        if (patch.settled !== undefined && typeof patch.settled !== "boolean") {
            throw new HttpError(400, "settled must be true or false");
        }

        const before = app.sessionMeta(id);

        await app.commitAs(user, id, "steer", async (tx) => {
            const sessions = await tx.doc(SessionsDoc);
            const meta = sessions.items[String(id)];

            if (meta === undefined) {
                throw new HttpError(404, "Not a session");
            }

            // A rename moves the session up the list. Archiving does not: brought back, or undone, it returns to where it was.
            if (patch.title !== undefined) {
                meta.title = oneLine(patch.title) || undefined;
                meta.updatedAt = Date.now();
            }

            if (patch.archived !== undefined) {
                meta.archived = patch.archived;
            }

            // Settled by hand: out of the active list until something happens there. Un-settled: back, for a day at least.
            if (patch.settled !== undefined) {
                meta.settle = patch.settled ? { state: "settled", at: Date.now(), reason: "settled by hand" } : { state: "active", at: Date.now() };
            }
        });
        const title = patch.title === undefined ? undefined : oneLine(patch.title);

        if (title !== undefined && title !== "" && title !== before?.title) {
            await app.collab.activity(id, user, `renamed the session to “${title}”`);
        }

        if (patch.archived !== undefined && patch.archived !== (before?.archived === true)) {
            await app.collab.activity(
                id,
                user,
                patch.archived
                    ? "archived the session"
                    : "brought the session back from the archive",
            );
        }

        // Archiving leaves its repeating schedules running (PP-338): the person, or Pi, is told how many.
        const repeating = patch.archived === true ? (await app.schedules.list(id)).filter((item) => item.every !== undefined).length : 0;

        return { repeating };
    }

    /**
     * Delete one of a conversation's artifacts with all its versions (PP-573, `artifact-delete.ts`): for whoever sees the
     * conversation and steers; viewers cannot.
     */
    async deleteArtifact(id: ConversationId, user: User, artifact: unknown): Promise<{ versions: number; title: string }> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);

        if (typeof artifact !== "string" || artifact === "") {
            throw new HttpError(400, "Name the artifact by its id.");
        }

        const title = (await app.harness.snapshot(ArtifactsDoc, id, context))?.items[artifact]?.title ?? artifact;
        const versions = await app.commitAs(user, id, "steer", (tx) => retireArtifacts(tx, id, artifact));

        await app.collab.activity(id, user, `deleted the artifact “${title}” (${versions === 1 ? "its one version" : `its ${versions} versions`})`);

        return { versions, title };
    }

    /**
     * Send a message to Pi as `user`. With `via`, an assistant (PiP) sends it for them: it is marked as sent through it,
     * and is theirs to pay for and steer, but not their own words (`requestFor`). Only server code passes `via`.
     */
    async submit(
        id: ConversationId,
        user: User,
        request: SubmitRequest,
        via?: string,
    ): Promise<{ submissionId: SubmissionId; requestId: string }> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        // A message sent for a person (a report, a line's word) to a frozen session waits until it is unfrozen (PP-723,
        // `session-freeze.ts`); the person's own words go.
        if (via !== undefined && (request.attachments ?? []).length === 0 && request.mode !== "interrupt" && app.freeze.isFrozen(id)) {
            const held = app.freeze.hold({ kind: "submit", to: Number(id), by: user.id, text: request.text, key: request.requestId, mode: request.mode ?? "followUp", via });

            return { submissionId: held as unknown as SubmissionId, requestId: request.requestId };
        }

        const conversation = await app.conversation(id);
        // A known secret's value pasted into a message stays out of the conversation: its name takes its place. So does a
        // value an extension hides here (`host.hide`): its label does.
        const typed = app.secrets.redact(request.text.trim(), id);
        // `/skill:name request` sends the skill with the request; `/name arguments`, Pi's prompt template of that name;
        // `/review …` (PP-357), unless a template of that name is there, asks Pi to start the review tool; `/make …` and
        // `/page …` (PP-428) ask for a drop-in through the Creator flow, and for an artifact kept as a page.
        const template = typed.startsWith("/") && !typed.startsWith("/skill:") ? expandPromptTemplate(typed, app.promptTemplates(id)) : undefined;
        const review = template === undefined ? expandReviewCommand(typed) : undefined;

        if (typeof review === "object") {
            throw new HttpError(400, "That is not a target /review takes: changes, branch <base>, commit <sha>, pr <number or link>, or folder <paths>, then --extra and a focus.");
        }

        const extensions = app.loader.extensionNames();
        const creator =
            template === undefined
                ? expandCreatorCommand(typed, {
                      builder: extensions.includes(BUILDER_EXTENSION),
                      pages: extensions.includes("pocket-artifacts") && app.config.artifactPages,
                      conversation: Number(id),
                  })
                : undefined;

        if (typeof creator === "object") {
            if (creator.error === "off") {
                throw new HttpError(
                    409,
                    creator.command === "make"
                        ? "/make needs the Extension builder: turn it on in Settings › Extensions."
                        : "/page needs artifacts kept as pages: turn them on in Settings › Pages.",
                );
            }

            throw new HttpError(
                400,
                creator.command === "make" ? "Say what to make, such as /make a pomodoro timer in the side rail." : "Say what to make, such as /page a currency converter VND/USD.",
            );
        }

        const text = typed.startsWith("/skill:") ? (expandSkillCommand(typed, app.skillCommands(id)) ?? typed) : (template ?? review ?? creator ?? typed);
        const attachments = request.attachments ?? [];

        if (text === "" && attachments.length === 0) {
            throw new HttpError(400, "Nothing to send");
        }

        // A Google Antigravity model saved by its old id goes on with its family (`model-upgrade.ts`).
        await app.upgradeModels(id);
        const agent = await app.agentState(id);
        const model =
            agent?.model === undefined
                ? undefined
                : app.models.getModel(agent.model.provider, agent.model.modelId);

        if (agent?.model !== undefined && model === undefined) {
            throw new HttpError(409, `This session's model, ${agent.model.provider}/${agent.model.modelId}, is not offered now. Pick another model for this session; nothing was sent.`);
        }

        if (model === undefined) {
            throw new HttpError(409, "Pick a model for this conversation first.");
        }

        // A role's allow list (PP-22): a session that picked a model before it came is held to it too.
        if (!app.policy.modelAllowed(model.provider, model.id)) {
            throw new HttpError(403, `${app.policy.get()?.role ?? "Your role"} does not include ${model.provider}/${model.id}: pick one of its models for this session.`);
        }

        app.spend.check(user, id);

        // On a machine, the agent's tools are there: the files go there first, and the message names their paths there.
        // A document (PDF, Word, …) gets its Markdown beside it, which goes with it to a machine: Pi reads that.
        const converted = await this.#convertDocuments(id, attachments);
        const placed = await this.#placeAttachments(id, [...attachments, ...converted.map((each) => each.markdown)]);
        // Most were made ready as they were uploaded (`model-images.ts`, PP-347); the rest are made now, in their order.
        const images = model.input.includes("image") ? attachments.filter((file) => forModel(file.mime, file.size)) : [];
        const made = await Promise.allSettled(images.map((file) => modelImage(file.path, file.mime)));
        // What differs between a file and the image the model gets (a HEIC photo as JPEG, PP-348) goes on the file's line.
        const notes = new Map<Attachment, string>();

        made.forEach((result, index) => {
            if (result.status === "fulfilled" && result.value.note !== undefined) {
                notes.set(images[index]!, result.value.note);
            }
        });

        const lines = placed.slice(0, attachments.length).map((file, index) => {
            const original = attachments[index]!;
            const done = converted.find((each) => each.from === original);
            const markdown = done === undefined ? undefined : placed[attachments.length + converted.indexOf(done)]!;
            const note = notes.get(original);

            return `- ${file.path} (${file.name}, ${file.mime || "unknown type"}, ${file.size} bytes)${markdown === undefined ? "" : ` → as Markdown: ${markdown.path} (${markdown.size} bytes)`}${note === undefined ? "" : ` ${note}`}`;
        });
        // The heading whole, with files alone too: what reads the message splits it there.
        const written =
            lines.length === 0 ? text : `${text}${ATTACHMENTS_HEADING}${lines.join("\n")}`;
        const body = this.messageText(
            user,
            via === undefined ? written : `[via ${via}] ${written}`,
        );
        const mentioned =
            request.inlineFiles === true
                ? await this.#mentionedFiles(id, user, typed, model.input.includes("image"))
                : [];
        // The wiki's pages that match a person's own message come with it (PP-276, the wiki `relevant`), as a part of their
        // own: the transcript shows their names, not as the person's words.
        const wiki = via === undefined ? await app.wikiFor(id, typed) : undefined;
        // A file's text that a message brings along is redacted as the message is (pi-pocket 0.22.0, cdef41e).
        const parts: (TextContent | ImageContent)[] = [
            { type: "text", text: body },
            ...mentioned.map((part) => (part.type === "text" ? { ...part, text: app.secrets.redact(part.text, id) } : part)),
            ...(wiki === undefined ? [] : [{ type: "text" as const, text: app.secrets.redact(wiki, id) }]),
        ];

        made.forEach((result, index) => {
            if (result.status === "fulfilled") {
                parts.push(result.value.image);
            } else {
                app.notice("warning", `Could not attach ${images[index]!.name}: ${describe(result.reason)}`, id);
            }
        });

        // The pictures become files before the message is committed (PP-587): beside the database, or on the session's
        // machine. A full disk keeps them in the message, as before.
        let kept: (TextContent | ImageContent)[] | undefined;

        try {
            kept = app.media.stash(parts, app.mediaPlace(id)) as (TextContent | ImageContent)[] | undefined;
        } catch (error) {
            app.log(`The pictures of a message in session ${String(id)} stay in the database: ${describe(error)}`);
        }

        const content = parts.length === 1 ? body : (kept ?? parts);
        const requestId =
            via === undefined
                ? ownRequest(user.id, clientKey(request.requestId))
                : requestFor(user.id, clientKey(request.requestId));
        // A failed subagent's failure as the person writes to it: what their message comes to settles it.
        const failure = await this.#failureOf(id);
        // Interrupt: stop the run now, rather than waiting for its tool round or turn to end. What waits in the queue
        // stays (PP-567, from pi-pocket #299): everyone's messages, in their order, after this one, and subagents'
        // reports, which their courier sends again. Only a person's own message interrupts, never one sent for them
        // (`via`). A retried request finds its first submission: it must not stop the run that the first one started.
        // An Interrupt waits for a Stop under way: after it, the run it would stop has ended (PP-646).
        if (request.mode === "interrupt" && via === undefined) {
            await this.stops.stopped(id);
        }

        const interrupting =
            request.mode === "interrupt" &&
            via === undefined &&
            app.isBusy(id) &&
            (await app.harness.commit((tx) => tx.submissionByRequest(id, requestId), context)) === undefined;

        // An Interrupt is a Stop whose own message goes first: what comes meanwhile waits until it is in (PP-646).
        const interrupted = interrupting ? this.stops.begin(id) : undefined;
        // The sender's right, in each commit that writes for the message (PP-730).
        const check = app.checkFor(user, id, "drive");

        if (interrupting) {
            try {
                await this.#keepQueue(id, true, check);
                await conversation.abort(context);
                await app.collab.activity(id, user, "interrupted the run");
            } catch (error) {
                interrupted?.();
                throw error;
            }
        }

        // The tools it is offered, as its `tools` says (PP-276): every tool, or the rarer ones when Pi loads them.
        await app.syncTools(id);
        // And x_search as xAI's sign-in is now, however its key came or went (PP-659).
        await app.syncXSearch();

        // A key the owner pasted, found by its shape (PP-591): the message goes hidden, and the value waits in memory for
        // its card's Save or Dismiss. Held before the message is placed, so the placing finds it.
        const pasted =
            via === undefined && user.role === "owner"
                ? app.pastedKeys.hold(Number(id), user.id, requestId, app.secrets.keysIn(request.text, id), (name) => app.secrets.has(name))
                : 0;

        const draft = { type: "input" as const, content, whenBusy: request.mode === "steer" ? ("steer" as const) : ("followUp" as const), requestId };
        // Notes extensions add for Pi (`host.annotateTurns`, PP-579) go in the same commit, when the message is placed at
        // once; never on a PiP's conversation.
        // Each commit that admits it checks for a Stop under way first, and goes again after it (PP-646, `stop-gate.ts`).
        const admit = async () => {
            const noted =
                interrupting || app.turnNotes.size === 0 || app.sessionMeta(app.rootOf(id))?.pip !== undefined
                    ? undefined
                    : await app.turnNotes.submit(conversation, draft, { by: user.id, ...(via === undefined ? {} : { via }), text, at: app.now() }, context, (tx) => this.stops.check(tx, id), check);

            return interrupting
                ? (await app.harness.submission(await this.#firstAhead(id, { type: "input", content, requestId }, check), context))!
                : noted !== undefined
                  ? (await app.harness.submission(noted, context))!
                  : (await app.harness.submission(await this.#admit(id, draft, check), context))!;
        };
        // A message that did not go leaves no card.
        const submission = await afterStops(admit)
            .catch((error: unknown) => {
                if (pasted > 0) {
                    app.pastedKeys.drop(Number(id), requestId);
                }

                throw error;
            })
            .finally(() => interrupted?.());

        app.collab.setTyping(id, user, null);
        // A spoken request's title is its words, not its voice mark.
        await this.#touched(id, typed.startsWith(VOICE_PREFIX) ? typed.slice(VOICE_PREFIX.length) : typed, text === typed ? undefined : text);

        this.#reportUnanswered(id, submission.wait(context));

        if (failure !== undefined) {
            await this.#followFailure(id, user, failure, requestId);
        }

        return { submissionId: submission.id, requestId };
    }

    /** When a subagent (`id`, its conversation) failed, if it is failed now (not stopped); undefined otherwise. */
    async #failureOf(id: ConversationId): Promise<number | undefined> {
        const parent = this.#app.parentOf(id);

        if (parent === undefined) {
            return undefined;
        }

        const agents = (await this.#app.harness.snapshot(SubagentsDoc, parent, context))?.agents;
        const record = Object.values(agents ?? {}).find((each) => each.conversationId === id);

        return record?.failed === true && record.error !== STOPPED
            ? (record.answeredAt ?? 0)
            : undefined;
    }

    /**
     * Follow a person's message (`requestId`) to failed subagent `id` to its end, in a task of its parent's (`followTask`).
     * The message went: a failure to start following it is logged, not answered.
     */
    async #followFailure(
        id: ConversationId,
        user: User,
        failure: number,
        requestId: string,
    ): Promise<void> {
        const app = this.#app;
        const parent = app.parentOf(id);

        if (parent === undefined) {
            return;
        }

        try {
            await app.harness.commit(async (tx) => {
                await tx.createTask(
                    this.followTask,
                    { subagent: Number(id), requestId, failure, by: user.id },
                    {
                        ownership: { kind: "conversation" },
                        background: true,
                        conversationId: parent,
                    },
                );
            }, context);
        } catch (error) {
            app.log(`not following a message to ${String(id)}: ${describe(error)}`);
        }
    }

    /**
     * A person dealt with a failed subagent (`id`, its conversation): seen or dismissed, it needs nobody now, on the
     * board, the rail, or the session list, until it fails again. `at` is the failure they saw (its `answeredAt`): a
     * newer one still needs them, and `newer` says so. Not dismissed either when it has no failure, or someone dealt
     * with it already.
     */
    async dismissSubagent(id: ConversationId, user: User, at: unknown): Promise<Dismissal> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);

        if (typeof at !== "number" || !Number.isFinite(at)) {
            throw new HttpError(400, "at must be the time of the failure seen");
        }

        if (app.parentOf(id) === undefined) {
            throw new HttpError(404, "Not a subagent");
        }

        return this.#dismissFailure(id, user, at);
    }

    /**
     * Mark a subagent's failure, the one at `at`, dealt with by `user`, as the parent's activity says: as
     * `dismissSubagent` answers.
     */
    async #dismissFailure(id: ConversationId, user: User, at: number): Promise<Dismissal> {
        const parent = this.#app.parentOf(id);
        let name: string | undefined;

        if (parent === undefined) {
            return { dismissed: false };
        }

        const answer = await this.#app.commitAs(user, id, "steer", async (tx): Promise<Dismissal> => {
            const agents = (await tx.doc(SubagentsDoc, parent)).agents;

            name = Object.keys(agents).find((each) => agents[each]!.conversationId === id);
            const record = name === undefined ? undefined : agents[name]!;
            // Its failure is known by when it failed; a failure from before that was recorded has none.
            const failure = record?.answeredAt ?? 0;

            if (
                record === undefined ||
                record.failed !== true ||
                record.error === STOPPED ||
                record.dealtAt === failure
            ) {
                return { dismissed: false };
            }

            if (at !== failure) {
                return { dismissed: false, newer: true };
            }

            record.dealtAt = failure;

            return { dismissed: true };
        });

        if (answer.dismissed && name !== undefined) {
            await this.#app.collab.activity(parent, user, dealtWith(name));
        }

        return answer;
    }

    /**
     * The files a message mentions with `@`, for Pi: text files as `<file>` blocks, as Pi's terminal app sends files
     * given on its command line, and images as images when the model takes them. Only files this person may load
     * through the session; anything else stays a mention, which Pi can read itself.
     */
    async #mentionedFiles(
        id: ConversationId,
        user: User,
        text: string,
        images: boolean,
    ): Promise<(TextContent | ImageContent)[]> {
        const app = this.#app;
        const parts: (TextContent | ImageContent)[] = [];
        let total = 0;

        for (const mention of mentionedPaths(text).slice(0, MAX_MENTIONED)) {
            let file: string | undefined;

            for (const candidate of mention.candidates) {
                try {
                    const resolved = app.workspace.readableFile(user, id, candidate);

                    if (statSync(resolved).isFile()) {
                        file = resolved;
                        break;
                    }
                } catch {
                    // Not there, or not this person's to load.
                }
            }

            if (file === undefined) {
                continue;
            }

            try {
                const mime = IMAGE_MIME[extname(file).toLowerCase()];

                if (mime !== undefined) {
                    if (images && statSync(file).size <= MAX_INLINE_IMAGE) {
                        parts.push((await modelImage(file, mime)).image);
                    }

                    continue;
                }

                const view = await viewFile(file);

                if (view.kind !== "text" || total >= MAX_MENTIONED_TOTAL) {
                    continue;
                }

                const room = Math.min(MAX_MENTIONED_FILE, MAX_MENTIONED_TOTAL - total);
                const content = view.text.slice(0, room);

                total += content.length;
                const cut =
                    view.truncated || view.text.length > room
                        ? "\n… (the rest of the file is left out)"
                        : "";

                parts.push({
                    type: "text",
                    text: `${FILE_BLOCK}${file}">\n${content}${cut}\n</file>`,
                });
            } catch (error) {
                app.notice("warning", `Could not send ${mention.written}: ${describe(error)}`, id);
            }
        }

        return parts;
    }

    /** A message to Pi as the model gets it: with more than one person on this server, it says who is talking. */
    messageText(user: Pick<User, "name">, text: string): string {
        return this.#app.config.users.length > 1
            ? `[from: ${user.name.replace(/[[\]]/g, "")}] ${text}`
            : text;
    }

    /**
     * A session just got a message: it moves up the list, and its first message names it. A long first message gets a
     * short title written for it afterwards (`titles.ts`), and so does a command (`/skill:name`, a prompt template),
     * whose name says little: written from the command and what it `expanded` to, which says what it asks (a skill's
     * instructions without the paths of its files, which would pull the title toward a folder's name).
     */
    async #touched(id: ConversationId, text: string, expanded?: string): Promise<void> {
        if (this.#app.sessionMeta(id) === undefined) {
            return;
        }

        let provisional: string | undefined;

        await this.#app.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(id)];

            if (meta === undefined) {
                return;
            }

            meta.updatedAt = Date.now();

            if (meta.title === undefined && text !== "") {
                meta.title = provisional = text.replace(/\s+/g, " ").slice(0, 80);
            }
        }, context);

        if (provisional !== undefined && (expanded !== undefined || wantsTitle(text))) {
            void writeTitle(
                this.#app,
                id,
                expanded === undefined ? text : `${text}\n\n${unwrapSkill(expanded)}`,
                provisional,
            );
        }
    }

    /**
     * A line in the transcript about something a person did that Pi should know about, such as undoing a file's
     * changes. Pi gets it too, with its next message; while Pi works, it waits for a place in the conversation.
     */
    async note(id: ConversationId, user: User, text: string): Promise<void> {
        const conversation = await this.#app.conversation(id);
        const model = [
            {
                role: "user" as const,
                content: [{ type: "text" as const, text: `[note] ${user.name} ${text}` }],
                timestamp: Date.now(),
            },
        ];

        // The person's, as their messages are: Pi works for them from there.
        await conversation.submit(
            {
                type: "write",
                entry: { kind: NOTE_ENTRY, data: { text, by: user.id, name: user.name }, model },
                requestId: ownRequest(user.id, `note-${randomUUID()}`),
            },
            context,
        );
    }

    /**
     * What was said in a voice call and did not go to Pi as a message (PP-188): the owner's words and the voice's, a row
     * marked voice in the transcript. In "Chat only" (`chat`) Pi gets them too, with its next message, as a short note;
     * otherwise they are for people only (Pi had the request, and its own words).
     */
    async voiceTurns(id: ConversationId, user: User, turns: readonly { speaker: "you" | "voice"; text: string }[], chat: boolean, live: string): Promise<void> {
        const app = this.#app;
        const kept = turns
            .map((turn) => ({ speaker: turn.speaker, text: app.secrets.redact(turn.text.trim(), id).slice(0, 4000) }))
            .filter((turn) => turn.text !== "");

        if (kept.length === 0) {
            return;
        }

        const data: VoiceData = { turns: kept, chat, live, by: user.id };
        const note = kept.map((turn) => `${turn.speaker === "you" ? user.name : "Voice"}: ${turn.text}`).join("\n");
        const model = chat
            ? [
                  {
                      role: "user" as const,
                      content: [{ type: "text" as const, text: `[voice chat, before this message] ${note}` }],
                      timestamp: Date.now(),
                  },
              ]
            : undefined;

        await (await app.conversation(id)).submit(
            {
                type: "write",
                entry: { kind: VOICE_ENTRY, data, ...(model === undefined ? {} : { model }) },
                requestId: ownRequest(user.id, `voice-${randomUUID()}`),
            },
            context,
        );
    }

    /** A message Pi could not answer, other than one someone stopped, shows as an error to the people there. */
    #reportUnanswered(
        id: ConversationId,
        settled: Promise<{ status: string; reason?: string; detail?: unknown }>,
    ): void {
        const app = this.#app;

        void settled.then(
            (result) => {
                if (result.status === "unanswered" && result.reason !== "aborted") {
                    const detail =
                        result.detail === undefined
                            ? ""
                            : `: ${JSON.stringify(result.detail).slice(0, 400)}`;

                    app.notice("error", `No answer (${result.reason})${detail}`, id);
                }
            },
            (error: unknown) => app.notice("error", describe(error), id),
        );
    }

    /**
     * Send the request of a run that waits for a provider's limit now, rather than at its time (`limit-gate.ts`): of
     * this conversation, or of its subagents. The request goes whether or not the limit has cleared: the provider
     * rejects it at no cost, or answers. Who may see and steer the session may. False: nothing there waits, or a try
     * went less than 30 seconds ago.
     */
    async retryLimit(id: ConversationId, user: User): Promise<boolean> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);

        let sent = app.limits.retryNow(Number(id));

        for (const wait of app.limits.waits()) {
            if (wait.conversationId !== Number(id) && app.rootOf(wait.conversationId as unknown as ConversationId) === id) {
                sent = app.limits.retryNow(wait.conversationId) || sent;
            }
        }

        if (sent) {
            await app.collab.activity(id, user, "tried again without waiting for the limit");
        }

        return sent;
    }

    /**
     * Answer the account card of a wait for a limit (PP-135), shown in session `id` for it or one of its subagents
     * (`waiting`): `wait` keeps waiting and puts the card away; `move` sends the waiting request through the account the
     * person chose (`to`, any the card lists, checked again now) in the same stream, and sets the waiting conversation's model to the same model there, so what follows uses
     * that account too. A subagent's move moves its session too (owner's decision of 2026-10-24): the session's own model
     * id under the other account, when the session is on an account of the same provider and that account has it.
     */
    /**
     * A pasted key's card (PP-591): save the key in Secrets under `name`, and tell Pi the name with a note, never the value;
     * or dismiss it, and it is lost as before. The person who pasted it alone, the owner (secrets are theirs).
     */
    async answerPastedKey(id: ConversationId, user: User, body: { key?: unknown; action?: unknown; name?: unknown }): Promise<{ name?: string }> {
        const app = this.#app;

        app.requireSee(user, id);

        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner keeps secrets.");
        }

        if (body.action !== "save" && body.action !== "dismiss") {
            throw new HttpError(400, "action is save or dismiss");
        }

        const key = typeof body.key === "string" ? app.pastedKeys.get(Number(id), user.id, body.key) : undefined;

        if (key === undefined) {
            throw new HttpError(409, "That key is gone: dismissed, saved, or forgotten when the app restarted.");
        }

        if (body.action === "dismiss") {
            app.pastedKeys.forget(body.key as string);

            return {};
        }

        const name = typeof body.name === "string" ? body.name.trim() : "";

        if (!SECRET_NAME.test(name)) {
            throw new HttpError(400, "A secret's name is an environment variable's: capital letters, digits, and _, not starting with a digit (NPM_TOKEN).");
        }

        if (app.secrets.has(name)) {
            throw new HttpError(409, `There is a secret ${name} already: pick another name.`);
        }

        try {
            app.secrets.set(name, { value: key.value, description: `Pasted into a message in session #${String(app.rootOf(id))} (${key.kind})` });
        } catch (error) {
            throw new HttpError(400, error instanceof Error ? error.message : String(error));
        }

        app.pastedKeys.forget(body.key as string);
        await this.note(id, user, `saved the [hidden ${key.kind}] from their message in Secrets as $${name}`);

        return { name };
    }

    async answerLimit(id: ConversationId, user: User, body: { conversationId?: unknown; choice?: unknown; to?: unknown }): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);

        const waiting = body.conversationId === undefined ? Number(id) : Number(body.conversationId);

        if (!Number.isInteger(waiting) || app.rootOf(waiting as unknown as ConversationId) !== id) {
            throw new HttpError(400, "That wait is not this session's.");
        }

        const offer = app.limitOffer(waiting);

        if (offer === undefined) {
            throw new HttpError(409, "That wait is over, or already answered.");
        }

        if (body.choice === "wait") {
            app.limits.decline(waiting);
            await app.collab.activity(id, user, "chose to wait for the limit");

            return;
        }

        if (body.choice !== "move") {
            throw new HttpError(400, "choice is wait or move");
        }

        if (typeof body.to !== "string" || body.to === "") {
            throw new HttpError(400, "Name the account to move to (to: its provider id).");
        }

        // The person chose it (owner's decision of 2026-10-24): it must still qualify now, its usage asked afresh. If not,
        // the card is made again, and the refusal says why.
        const to = body.to;

        await app.recheckLimitAccount(waiting, to);

        const name = app.models.getProvider(to)?.name ?? to;
        // A subagent's session goes to the other account too: checked before anything moves.
        const own = waiting === Number(id) ? undefined : (await app.agentState(id))?.model;
        const session = own !== undefined && own.provider !== to && baseProvider(own.provider) === baseProvider(to) ? own.modelId : undefined;

        if (session !== undefined && (app.models.getModel(to, session) === undefined || !app.policy.modelAllowed(to, session))) {
            throw new HttpError(409, `${name} has no ${session} for this session to move to.`);
        }

        await app.conversation(waiting as unknown as ConversationId);
        // Both models and the step check in one commit (PP-730).
        await app.commitAs(user, id, "steer", async (tx) => {
            await configure(tx, waiting as unknown as ConversationId, { model: { provider: to, modelId: offer.modelId } });

            if (session !== undefined) {
                await configure(tx, id, { model: { provider: to, modelId: session } });
            }
        });

        if (!app.limits.move(waiting, to)) {
            throw new HttpError(409, "That wait is over.");
        }

        await app.collab.activity(id, user, `moved the waiting request to ${name}`);
    }

    /**
     * Stop the run. Anyone who can steer may, even while someone else drives: stopping is the safe direction. `hold`
     * (a person's Stop, PP-567, from pi-pocket 53f1a942): people's waiting messages stay in the queue, held until
     * someone sends them (`sendHeld`), edits or withdraws them; without it (`session_stop`, whose words say so) they are
     * withdrawn. Subagents' reports go either way: a person meant the work stopped.
     */
    async abort(id: ConversationId, user: User, { hold = false }: { hold?: boolean } = {}): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);
        // Until the run has ended, a message sent waits for it, and goes in after the Stop (PP-646). Its cards end as
        // stopped by this person, which a late answer is told (PP-729).
        const stopping = this.stops.begin(id);
        const cards = app.approvals.stopping(id, user.name);
        const ended = () => {
            cards();
            stopping();
        };
        let held: number;
        let busy: boolean;

        try {
            const conversation = await app.conversation(id);

            busy = app.isBusy(id);
            // Without hold, what an earlier stop held goes too. The Stop's step check is in it (PP-730).
            held = await this.#keepQueue(id, hold, app.checkFor(user, id, "steer"));
            await this.#discardReports(id);
            void conversation
                .abort(context)
                .catch((error: unknown) => app.notice("error", `Abort failed: ${describe(error)}`, id))
                .finally(ended);
        } catch (error) {
            ended();
            throw error;
        }

        if (busy) {
            await app.collab.activity(
                id,
                user,
                held === 0 ? "stopped the run" : `stopped the run; ${held} queued ${held === 1 ? "message waits" : "messages wait"} to be sent`,
            );
        }
    }

    /**
     * Stop a run whose person can no longer steer here (PP-577 S4, `PocketApp.#cancelRevoked`): as a Stop that holds, so
     * other people's waiting messages stay for someone to send, edit or withdraw. The activity line says why, as the
     * owner's, who changed the access.
     */
    async stopFor(id: ConversationId, why: string): Promise<void> {
        const app = this.#app;
        // The Stop is known from here until its run ended (PP-646): what comes meanwhile goes in after it. Its cards end as
        // stopped, by the owner who changed the access (PP-729).
        const stopping = this.stops.begin(id);
        const cards = app.approvals.stopping(id, app.config.users.find((each) => each.role === "owner")?.name ?? "the owner");
        const ended = () => {
            cards();
            stopping();
        };
        let held: number;

        try {
            // The abort follows the queue's keep without waiting for it (PP-649, from pi-pocket 0.34.0 #580): commits go
            // in the order they are asked for, so the messages still stay, and a call the run would start meanwhile does
            // not.
            const keeping = this.#keepQueue(id, true);
            const conversation = await app.conversation(id);

            [held] = await Promise.all([keeping, conversation.abort(context)]);
        } finally {
            ended();
        }

        const owner = app.config.users.find((each) => each.role === "owner");

        if (owner !== undefined) {
            await app.collab.activity(
                id,
                owner,
                `stopped Pi's run: ${why}${held === 0 ? "" : `; ${held} queued ${held === 1 ? "message waits" : "messages wait"} to be sent`}`,
                false,
            );
        }
    }

    /**
     * Mark the messages waiting in `id`'s queue to stay through the abort that follows (Pi Durable's `onAbort: "keep"`),
     * in one commit, or with `keep` false to go with it. A batch of subagents' reports is never kept: withdrawn, it
     * goes back to its courier, which sends it again unless a person discarded it (`#discardReports`). Writes stay by
     * themselves. How many messages stay. Pi-phone's way to upstream's handoff task and held list (pi-pocket #299,
     * 53f1a942), which took them out and sent copies: Pi Durable 1.8 keeps them in place, each still its submission.
     */
    async #keepQueue(id: ConversationId, keep: boolean, check?: StepCheck): Promise<number> {
        return await this.#app.harness.commit(async (tx) => {
            const items = (await tx.doc(InboxDoc, id)).items;
            // Every table read comes before the commit's first table write.
            const sending = (await tx.doc(SubagentsDoc, id)).sending;
            const batch = sending === undefined ? undefined : await tx.submissionByRequest(id, sending.request);
            let kept = 0;

            for (const item of items) {
                if (item.mode === "write") {
                    continue;
                }

                if (keep && item.id !== batch?.id) {
                    item.onAbort = "keep";
                    kept++;
                } else if (item.onAbort !== undefined) {
                    delete item.onAbort;
                }
            }

            await check?.(tx);

            return kept;
        }, context);
    }

    /**
     * Admit `input` to stopped session `id` ahead of what the stop kept in its queue (`#keepQueue`), in one commit, so
     * Interrupt's message is answered first and the kept ones after it, in their order, each still its submission (its
     * sender, Edit, `session_unsend`). Pi Durable places a queue's items by their place in `InboxDoc.items`
     * (`applyBoundary` picks by index), and an idle conversation places what waits as an input comes; so the kept
     * items leave the list while it is admitted and come back after it, without their keep, so a later stop treats
     * them as any other. Its submission.
     */
    /**
     * Admit a message in a commit that checks for a Stop under way first (PP-646): one sent while a Stop ends the run goes
     * in after it, not into the stopped run's queue, where the abort would withdraw it or leave it waiting. A retry of the
     * request finds its first submission.
     */
    async #admit(id: ConversationId, draft: InputSubmissionDraft & { requestId: string }, check: StepCheck): Promise<SubmissionId> {
        const conversation = await this.#app.conversation(id);

        return await this.#app.harness.commit(async (tx) => {
            const known = await tx.submissionByRequest(id, draft.requestId);

            if (known !== undefined) {
                return known.id;
            }

            await this.stops.check(tx, id);
            const admitted = await conversation.admit(tx, draft);

            await check(tx);

            return admitted;
        }, context);
    }

    async #firstAhead(id: ConversationId, input: { type: "input"; content: UserInput; requestId: string }, check: StepCheck): Promise<SubmissionId> {
        const conversation = await this.#app.conversation(id);

        return await this.#app.harness.commit(async (tx) => {
            // Every table read comes before the commit's first table write.
            const known = await tx.submissionByRequest(id, input.requestId);
            const items = (await tx.doc(InboxDoc, id)).items;

            if (known !== undefined) {
                return known.id;
            }

            // Out of the queue while it is admitted (an idle conversation places what waits at once), then back behind
            // it, as they were but for the keep.
            const kept = items.flatMap((item) => (item.mode === "write" ? [] : [JSON.parse(JSON.stringify(item)) as typeof item]));

            for (let at = items.length - 1; at >= 0; at--) {
                if (items[at]!.mode !== "write") {
                    items.splice(at, 1);
                }
            }

            const first = await conversation.admit(tx, input);

            for (const item of kept) {
                delete item.onAbort;
                items.push(item);
            }

            await check(tx);

            return first;
        }, context);
    }

    /**
     * Send what waits in an idle session's queue (PP-567): messages a Stop held, or that a failed run left. One run
     * places them all, in their order, each still its author's. Sending is sending to Pi: it takes the wheel and the
     * spend limit, as a message does.
     */
    /** The words of the messages that wait in a session's queue, oldest first (PP-723: a Kill names what it withdraws). */
    async queuedTexts(id: ConversationId): Promise<string[]> {
        const items = (await this.#app.harness.snapshot(InboxDoc, id, context))?.items ?? [];

        return items.flatMap((item) => {
            if (item.mode === "write") {
                return [];
            }

            const content = item.content as unknown;

            return [
                typeof content === "string"
                    ? content
                    : Array.isArray(content)
                      ? content.flatMap((part: { type?: unknown; text?: unknown }) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join(" ")
                      : "",
            ];
        });
    }

    async sendHeld(id: ConversationId, user: User): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);
        await app.requireDriver(id, user);
        app.spend.check(user, id);

        if (app.isBusy(id)) {
            throw new HttpError(409, "Pi is working: the waiting messages go after this run.");
        }

        const waiting = ((await app.harness.snapshot(InboxDoc, id, context))?.items ?? []).filter((item) => item.mode !== "write");

        if (waiting.length === 0) {
            throw new HttpError(409, "No message waits to be sent.");
        }

        await app.submitAs(user, id, "drive", { type: "continue", requestId: ownRequest(user.id, `held-${String(waiting[0]!.id)}`) });
        await app.collab.activity(id, user, `sent the ${waiting.length === 1 ? "held message" : `${waiting.length} held messages`}`);
    }

    /**
     * Mark the batch of subagents' reports in `id`'s queue (or, given `submissionId`, only if that is it) as a person's
     * to withdraw: the courier then lets it go instead of sending it again, as it does with one a spend limit's stop
     * withdrew.
     */
    async #discardReports(id: ConversationId, submissionId?: number, check?: StepCheck): Promise<void> {
        await this.#app.harness.commit(async (tx) => {
            const state = await tx.doc(SubagentsDoc, id);
            const sending = state.sending;

            if (sending === undefined || sending.discarded === true) {
                return;
            }

            if (submissionId !== undefined) {
                const record = await tx.submissionByRequest(id, sending.request);

                if (record === undefined || Number(record.id) !== submissionId) {
                    return;
                }
            }

            state.sending = { ...sending, discarded: true };
            await check?.(tx);
        }, context);
    }

    /** Take back a queued message. Anyone may take back their own; someone else's needs the right to drive. */
    async withdraw(id: ConversationId, user: User, submissionId: number): Promise<string> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);
        const by = app.attribution.knownSubmitter(submissionId);
        const right = by === user.id ? "steer" : "drive";

        if (right === "drive") {
            await app.requireDriver(id, user);
        }

        await this.#discardReports(id, submissionId, app.checkFor(user, id, right));

        // Pi Durable takes it back in a commit of its own: the step check right before it is asked for (PP-730).
        if (right === "drive") {
            await app.requireDriver(id, user);
        } else {
            app.rightNow(user, id, "steer");
        }

        const result = await app.harness.abortSubmission(
            submissionId as unknown as SubmissionId,
            context,
            id,
        );

        if (by !== undefined && by !== user.id) {
            const author = app.config.userById(by)?.name ?? "someone";

            await app.collab.activity(id, user, `withdrew ${author}’s queued message`);
        }

        return result;
    }

    /**
     * Take one's own queued message back to change it (PP-344, from pi-pocket #194): it leaves the queue, as with
     * `withdraw`, and its words and attached files come back for the message box. Only its sender may: the person who
     * wrote it, or, with `via`, the session that sent it for them (`session_send`, taken back with `session_unsend`). A
     * `/skill:` or prompt template message comes back as it was sent, expanded.
     */
    async editQueued(
        id: ConversationId,
        user: User,
        submissionId: number,
        via?: ConversationId,
    ): Promise<{ text: string; attachments: Attachment[] }> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);

        if (!Number.isInteger(submissionId) || submissionId <= 0) {
            throw new HttpError(400, "Say which queued message to edit.");
        }

        const found = (await app.harness.snapshot(InboxDoc, id, context))?.items.find((entry) => Number(entry.id) === submissionId);
        // A message, not a command's card written while Pi works.
        const item = found === undefined || found.mode === "write" ? undefined : found;
        const submission = item === undefined ? undefined : await app.harness.submission(submissionId as unknown as SubmissionId, context);
        const sender = requestPerson((await submission?.status(context))?.requestId);
        const content = item?.content ?? "";
        const first = typeof content === "string" ? content : (content.find((part) => part.type === "text")?.text ?? "");
        const body = first.replace(FROM_PREFIX, "");
        const own = via === undefined ? sender?.wrote === true : sender?.wrote === false && body.startsWith(`[via session #${String(via)} `);

        if (item !== undefined && (sender?.userId !== user.id || !own)) {
            throw new HttpError(403, "Only its sender can edit a queued message.");
        }

        // Taken back only if Pi has not read it yet: then what it says is the message as it was queued. Pi Durable takes it
        // back in a commit of its own: the step check right before it is asked for (PP-730).
        app.rightNow(user, id, "steer");
        const result = item === undefined ? "not_found" : await app.harness.abortSubmission(submissionId as unknown as SubmissionId, context, id);

        if (result !== "aborted") {
            throw new HttpError(409, "That message has already gone to Pi.");
        }

        // A message a session sent says so first: `[via session #12 “Title”] ` (`SessionControl`, `quoted`).
        const words = via === undefined ? body : body.replace(/^\[via session #\d+ “[^”]*”\] /, "");
        const [written, files] = splitAttachments(words);
        const uploads = app.workspace.uploadDirectory(id);

        return {
            text: written,
            attachments: (files ?? "").split("\n").flatMap((line) => attachedFile(line, uploads)),
        };
    }

    async configure(
        id: ConversationId,
        user: User,
        request: {
            model?: { provider: string; modelId: string };
            thinkingLevel?: string;
            cwd?: string;
            pipPanel?: boolean;
        },
    ): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        const asked = request.model as { provider?: unknown; modelId?: unknown } | undefined;

        checkModel(asked);

        // A role's allow list (PP-22): no other model, however it is asked for.
        if (asked !== undefined && !app.policy.modelAllowed(String(asked.provider), String(asked.modelId))) {
            throw new HttpError(403, `${app.policy.get()?.role ?? "Your role"} does not include ${String(asked.provider)}/${String(asked.modelId)}: pick one of its models.`);
        }

        if (
            optionalText(request.thinkingLevel, "thinkingLevel") !== undefined &&
            !isThinkingLevel(request.thinkingLevel)
        ) {
            throw new HttpError(400, `thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}`);
        }

        optionalText(request.cwd, "cwd");

        // Someone invited to one session sees files in its folder only: moving it would move what they see.
        if (request.cwd !== undefined && user.sessions !== undefined) {
            throw new HttpError(
                403,
                "You were invited to one session and cannot move it to another folder.",
            );
        }

        await app.conversation(id);
        const current = await app.agentState(id);
        const ref = request.model ?? current?.model;
        const model =
            ref === undefined ? undefined : app.models.getModel(ref.provider, ref.modelId);

        if (request.model !== undefined && model === undefined) {
            throw new HttpError(
                400,
                `Unknown model ${request.model.provider}/${request.model.modelId}`,
            );
        }

        const wanted = (request.thinkingLevel ??
            current?.thinkingLevel ??
            "off") as ModelThinkingLevel;
        const thinkingLevel = model === undefined ? wanted : clampThinkingLevel(model, wanted);
        const cwd =
            request.cwd === undefined ? undefined : await app.workspace.checkPlace(request.cwd);

        const change = {
            ...(request.model === undefined
                ? {}
                : { model: { provider: request.model.provider, modelId: request.model.modelId } }),
            thinkingLevel,
            ...(cwd === undefined ? {} : { cwd }),
        };

        if (request.pipPanel === true) {
            // Check and save together: a turn may have started while the picker was open.
            await app.commitAs(user, id, "drive", async (tx) => {
                const live = await tx.doc(LiveDoc, id);

                if (live.run !== undefined || (live.compactions?.length ?? 0) > 0) {
                    throw new HttpError(409, "PiP is working. Change its model when it is idle.");
                }

                Object.assign(await tx.doc(AgentDoc, id), change);
            });
        } else {
            await app.configureAs(user, id, "drive", change);
        }

        if (cwd !== undefined && app.sessionMeta(id) !== undefined) {
            await app.harness.commit(async (tx) => {
                const meta = (await tx.doc(SessionsDoc)).items[String(id)];

                if (meta !== undefined) {
                    meta.cwd = cwd;
                }
            }, context);
        }

        if (ref !== undefined && request.pipPanel !== true) {
            app.config.lastModel = { provider: ref.provider, modelId: ref.modelId, thinkingLevel };
        }

        const changes: string[] = [];
        const modelChanged =
            request.model !== undefined &&
            (request.model.provider !== current?.model?.provider ||
                request.model.modelId !== current?.model?.modelId);

        if (modelChanged) {
            changes.push(`switched the model to ${model?.name ?? request.model!.modelId}`);
        }

        if (
            request.thinkingLevel !== undefined &&
            thinkingLevel !== (current?.thinkingLevel ?? "off")
        ) {
            changes.push(`set thinking to ${thinkingLevel}`);
        }

        if (cwd !== undefined && cwd !== current?.cwd) {
            changes.push(`moved the session to ${homePath(cwd)}`);
        }

        if (changes.length > 0) {
            await app.collab.activity(id, user, changes.join(" and "));
        }
    }

    /** Start a new context: Pi no longer sees what came before, though everyone still can. An optional note carries over. */
    async reset(id: ConversationId, user: User, note: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        const handoff = optionalText(note, "note")?.trim() || undefined;

        if (handoff !== undefined && handoff.length > MAX_HANDOFF) {
            throw new HttpError(413, `Handoff notes are limited to ${MAX_HANDOFF} characters`);
        }

        await app.resetAs(user, id, "drive", handoff);
        await app.collab.activity(
            id,
            user,
            handoff === undefined
                ? "started a new context"
                : "started a new context with a handoff note",
        );
    }

    /**
     * Set what Pi is told in every request of a session, after its own system prompt: ground rules everyone here shares.
     * Empty text clears them. Subagents keep theirs: they say who the subagent is.
     */
    async setInstructions(id: ConversationId, user: User, text: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        if (app.sessionMeta(id) === undefined) {
            throw new HttpError(400, "Only sessions have instructions for Pi");
        }

        const instructions = (optionalText(text, "instructions") ?? "").trim();

        if (instructions.length > MAX_INSTRUCTIONS) {
            throw new HttpError(413, `Instructions are limited to ${MAX_INSTRUCTIONS} characters`);
        }

        const before = (await app.agentState(id))?.instructions ?? "";

        if (instructions === before) {
            return;
        }

        await app.configureAs(user, id, "drive", { instructions: instructions === "" ? null : instructions });
        await app.collab.activity(
            id,
            user,
            instructions === ""
                ? "cleared the instructions for Pi"
                : "changed the instructions for Pi",
        );
    }

    /**
     * A session's own system prompt (PP-560), the owner's alone: what it is now, the session's prompt as its next request
     * renders it without one (`whole`, and `own`: the part a base override replaces), and the sections a base override
     * keeps there. Neither text holds the agent's instructions, which both modes keep. Subagents run on their session's.
     */
    async systemPrompt(id: ConversationId, user: User): Promise<SystemPromptView> {
        const app = this.#app;
        const session = this.#systemPromptSession(id, user);
        const own = await app.harness.snapshot(SystemPromptDoc, session, context);
        const sections = await app.promptSections(session);
        const join = (keep: (key: string) => boolean) =>
            sections
                .filter((each) => keep(each.key))
                .map((each) => each.text)
                .join("\n\n");

        const active = activeOverride(own);

        return {
            mode: active?.mode ?? null,
            text: active?.text ?? null,
            copy: copyOf(own),
            from: own?.from ?? null,
            saved: app.savedPrompts.list(user.id),
            // The agent's instructions are left out: both modes keep them after the text.
            whole: join((key) => key !== INSTRUCTIONS_SECTION),
            own: join((key) => !keeps("base", key)),
            kept: sections.filter((each) => keeps("base", each.key)).map((each) => each.key),
        };
    }

    /**
     * Set a session's own system prompt (PP-560), or go back to Pi's own with `null`: the owner's alone. No length limit;
     * an empty text is refused. Every request from then on sends it, the session's subagents' too.
     *
     * Pi's own prompt keeps the session's copy for later (PP-661). `from` names the saved prompt the text is a copy of
     * (`{ id, version }`, the version copied), `null` for a text of the session's own; left out, it stays as it was.
     */
    async setSystemPrompt(id: ConversationId, user: User, override: unknown, from?: unknown): Promise<void> {
        const app = this.#app;
        const session = this.#systemPromptSession(id, user);
        const next = systemPromptOverride(override);
        const source = from === undefined || from === null || next === null ? from : this.#systemPromptSource(user, from);

        await app.harness.commit(async (tx) => {
            const doc = await tx.doc(SystemPromptDoc, session);

            if (next === null) {
                // Nothing to keep: as before, nothing at all.
                if (doc.mode === undefined) {
                    delete doc.off;
                } else {
                    doc.off = true;
                }
            } else {
                doc.mode = next.mode;
                doc.text = next.text;
                delete doc.off;

                if (source === null) {
                    delete doc.from;
                } else if (source !== undefined) {
                    doc.from = source as SystemPromptSource;
                }
            }

            doc.by = user.id;
            doc.at = Date.now();
        }, context);
    }

    /**
     * Copy one of the owner's saved prompts (PP-661, by id or name) into a session, as it is now: the session runs on the
     * copy from its next message, and a later edit of the saved one does not reach it.
     */
    async useSavedPrompt(id: ConversationId, user: User, key: number | string): Promise<SavedPrompt> {
        this.#systemPromptSession(id, user);
        const saved = this.#app.savedPrompts.get(user.id, key);

        await this.setSystemPrompt(id, user, { mode: saved.mode, text: saved.text }, { id: saved.id, version: saved.version });

        return saved;
    }

    /** The saved prompt a copy names, `{ id, version }`, checked: one of the person's, at a version it has had. */
    #systemPromptSource(user: User, value: unknown): SystemPromptSource {
        const { id, version } = (typeof value === "object" && value !== null ? value : {}) as { id?: unknown; version?: unknown };

        if (typeof id !== "number" || typeof version !== "number" || !Number.isInteger(version) || version < 1) {
            throw new HttpError(400, "Name the saved prompt as { id, version }.");
        }

        const saved = this.#app.savedPrompts.get(user.id, id);

        if (version > saved.version) {
            throw new HttpError(400, `${saved.name} has no version ${version} yet.`);
        }

        return { id: saved.id, name: saved.name, version };
    }

    /** The session whose system prompt `id` runs on, for the owner; refused for anyone else. */
    #systemPromptSession(id: ConversationId, user: User): ConversationId {
        const app = this.#app;

        if (user.role !== "owner") {
            throw new HttpError(403, "A session's system prompt is the owner's.");
        }

        app.requireSee(user, id);
        const session = app.rootOf(id);

        if (app.sessionMeta(session) === undefined) {
            throw new HttpError(400, "Only sessions have a system prompt of their own");
        }

        return session;
    }

    /** Turn plan mode on or off: while it is on, Pi reads and proposes a plan, and anything that changes something is blocked. */
    async setPlan(id: ConversationId, user: User, on: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        if (typeof on !== "boolean") {
            throw new HttpError(400, "on must be true or false");
        }

        this.#requireSession(id);

        if (on && !app.loader.extensionNames().includes(PLAN_EXTENSION)) {
            throw new HttpError(409, "Plan mode is turned off in Extensions.");
        }

        if (await this.#switchPlan(id, user, on)) {
            await app.collab.activity(
                id,
                user,
                on ? "turned on plan mode" : "turned off plan mode",
            );
        }
    }

    /** Approve Pi's plan: plan mode goes off, and Pi is told to carry the plan out. */
    async approvePlan(id: ConversationId, user: User): Promise<{ submissionId: SubmissionId }> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        this.#requireSession(id);

        if (!(await this.#switchPlan(id, user, false))) {
            throw new HttpError(409, "Plan mode is not on.");
        }

        await app.collab.activity(id, user, "approved the plan");

        return this.submit(id, user, { text: PLAN_APPROVED, requestId: randomUUID() });
    }

    /** Plan mode is set for a whole session, not for one of its subagents. */
    #requireSession(id: ConversationId): void {
        if (this.#app.parentOf(id) !== undefined) {
            throw new HttpError(
                400,
                "Plan mode is set for the whole session, in its main conversation.",
            );
        }
    }

    /** Set plan mode for a session and the subagents under it; true when that changed it. */
    #switchPlan(id: ConversationId, user: User, on: boolean): Promise<boolean> {
        return this.#app.commitAs(user, id, "drive", async (tx) => {
            if ((await tx.doc(PlanDoc, id)).on === on) {
                return false;
            }

            // Subagents follow their session: one already at work stops changing things too.
            const conversations = [id];

            for (let index = 0; index < conversations.length; index++) {
                const subagents = await tx.doc(SubagentsDoc, conversations[index]!);

                // Retired ones too (PP-515): a person may still talk to one.
                for (const agent of [...Object.values(subagents.agents), ...(subagents.retired ?? [])]) {
                    conversations.push(agent.conversationId);
                }
            }

            const at = Date.now();

            for (const each of conversations) {
                Object.assign(await tx.doc(PlanDoc, each), { on, by: user.id, at });
            }

            return true;
        });
    }

    /** Set up a message to Pi for later, or on repeat: `when` is when, then what it says (`in 2h check the deploy`). */
    async schedule(
        id: ConversationId,
        user: User,
        request: { when?: unknown; zone?: unknown; compactBefore?: unknown },
    ): Promise<Schedule> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        const zone = optionalText(request.zone, "zone");

        if (zone !== undefined && !knownZone(zone)) {
            throw new HttpError(400, `Unknown time zone ${zone}`);
        }

        // Compact before each sending (PP-574): only true or false.
        if (request.compactBefore !== undefined && typeof request.compactBefore !== "boolean") {
            throw new HttpError(400, "compactBefore must be true or false");
        }

        app.spend.check(user, id);
        const schedule = await app.schedules.add(id, {
            when: optionalText(request.when, "when") ?? "",
            by: user,
            ...(zone === undefined ? {} : { zone }),
            ...(request.compactBefore === true ? { compactBefore: true } : {}),
        }, app.checkFor(user, id, "drive"));
        const when =
            schedule.every === undefined
                ? `for ${describeMoment(schedule.next, schedule.zone)}`
                : describeRepeat(schedule.every);

        await app.collab.activity(id, user, `scheduled “${snippet(schedule.text, 60)}” ${when}`);

        return schedule;
    }

    /**
     * Pause a scheduled message, or resume it (PP-574, from pi-pocket 0.29's #303, vitalNohj): paused, it sends nothing
     * until someone resumes it. Says so in the chat only when this call changed it.
     */
    async pauseSchedule(id: ConversationId, user: User, scheduleId: string, paused: unknown): Promise<Schedule> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        if (typeof paused !== "boolean") {
            throw new HttpError(400, "paused must be true or false");
        }

        if (!paused) {
            app.spend.check(user, id);
        }

        const { schedule, changed } = await app.schedules.pause(id, scheduleId, paused, user, app.checkFor(user, id, "drive"));

        if (changed) {
            await app.collab.activity(id, user, `${paused ? "paused" : "resumed"} the scheduled “${snippet(schedule.text, 60)}”`);
        }

        return schedule;
    }

    async cancelSchedule(id: ConversationId, user: User, scheduleId: string): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        const schedule = await app.schedules.cancel(id, scheduleId, app.checkFor(user, id, "drive"));

        if (schedule === undefined) {
            throw new HttpError(404, "No such scheduled message");
        }

        await app.collab.activity(
            id,
            user,
            `cancelled the scheduled “${snippet(schedule.text, 60)}”`,
        );
    }

    /** Pi keeps working until `command` passes, checked after each of its answers. */
    async setGoal(id: ConversationId, user: User, command: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        if (app.sessionMeta(id) === undefined) {
            throw new HttpError(400, "Only sessions can have a goal");
        }

        const goal = await app.goals.set(id, user.id, optionalText(command, "command") ?? "", app.checkFor(user, id, "drive"));

        await app.collab.activity(
            id,
            user,
            `set a goal: keep going until \`${snippet(goal.command, 80)}\` passes`,
        );
    }

    /** Drop the goal: Pi stops checking. Anyone who can steer may, as with stopping a run. */
    async clearGoal(id: ConversationId, user: User): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);
        const goal = await app.goals.get(id);

        if (!(await app.goals.clear(id, app.checkFor(user, id, "steer"))) || goal === undefined) {
            return;
        }

        if (goal.status === "working") {
            await app.collab.activity(
                id,
                user,
                `dropped the goal \`${snippet(goal.command, 80)}\``,
            );
        }
    }

    /** A new session with this session's history through `entryId`, which then goes its own way. */
    async fork(
        id: ConversationId,
        user: User,
        request: { entryId?: unknown; worktree?: unknown },
    ): Promise<{ id: ConversationId }> {
        this.#requireForkable(id, user);
        const entryId = entryIdOf(request.entryId);
        const entry = await this.#app.transcripts.visibleEntry(id, entryId);

        if (entry === undefined) {
            throw new HttpError(404, "No such message");
        }

        // A fork goes on from one of Pi's replies. One that called tools would leave the fork waiting for their results.
        const reply = entry.model?.[0];

        if (
            entry.kind !== "pi.assistant" ||
            (reply?.role === "assistant" && reply.stopReason === "toolUse")
        ) {
            throw new HttpError(400, "Fork from one of Pi's finished replies.");
        }

        return {
            id: await this.#branch(id, user, {
                at: entryId,
                label: "fork",
                worktree: request.worktree === true,
            }),
        };
    }

    /**
     * A new session whose history ends just before one of the person messages here, counted from the newest (1 is the
     * latest), as an edit's fork does, but sending nothing: for `session_fork`, to get a session past a message that
     * stopped it (PP-99).
     */
    async forkBefore(id: ConversationId, user: User, nth: number, title?: string): Promise<{ id: ConversationId }> {
        this.#requireForkable(id, user);

        if (!Number.isInteger(nth) || nth < 1) {
            throw new HttpError(400, "Which message: 1 is the person's latest, 2 the one before it, and so on.");
        }

        const messages = (await this.#app.transcripts.allEntries(id, false)).filter((entry) => entry.kind === "user");
        const message = messages.at(-nth);

        if (message === undefined) {
            throw new HttpError(
                404,
                messages.length === 1 ? "The session has 1 message from people." : `The session has ${messages.length} messages from people.`,
            );
        }

        const previous = (
            await (
                await this.#app.conversation(id)
            ).entries({ maxEntryId: (message.id - 1) as unknown as EntryId }, 1, undefined, context)
        ).items[0];

        return {
            id: await this.#branch(id, user, {
                at: previous?.id as unknown as number | undefined,
                label: "fork",
                worktree: false,
                ...(title === undefined || title.trim() === "" ? {} : { title: title.trim().slice(0, MAX_TITLE) }),
            }),
        };
    }

    /**
     * A new session with the whole history of a session or a subagent, to its end (PP-697): nothing is lost, its last
     * answer included; `title` names it. Refused while it works (the owner's decision: no settled point is guessed), as
     * its run goes on there and its newest entry may be a call still waiting for its result. A subagent becomes an
     * ordinary session (`#split`); a session's fork is as `fork`'s. The original stays as it is.
     */
    async forkToEnd(id: ConversationId, user: User, request: { title?: unknown }): Promise<{ id: ConversationId }> {
        const app = this.#app;
        const subagent = this.#requireForkable(id, user, true);
        const title = optionalText(request.title, "title")?.trim().slice(0, MAX_TITLE) || undefined;

        if (app.isBusy(id) && subagent === undefined) {
            throw new HttpError(409, "The session is working: wait until it is idle, or stop it, then fork it.");
        }

        if (app.isBusy(id)) {
            throw new HttpError(409, `The subagent ${subagent!.name} is working: wait until it is idle, or stop it, then fork it.`);
        }

        const last = (await (await app.conversation(id)).entries({}, 1, undefined, context)).items[0];
        const at = last === undefined ? undefined : Number(last.id);

        if (subagent === undefined) {
            // The agent as it is now: a fork rewinds it to its entry, before a model picked since.
            const source = await app.agentState(id);
            const agent: AgentChange = {
                ...(source?.model === undefined ? {} : { model: source.model }),
                ...(source?.thinkingLevel === undefined ? {} : { thinkingLevel: source.thinkingLevel }),
            };

            return { id: await this.#branch(id, user, { at, label: "fork", agent, worktree: false, ...(title === undefined ? {} : { title }) }) };
        }

        if (at === undefined) {
            throw new HttpError(400, `The subagent ${subagent.name} has no history yet.`);
        }

        return { id: await this.#split(id, user, subagent.name, at, title) };
    }

    /**
     * A subagent made a session of its own (PP-697): a fork of its conversation through `at`, listed as a session, in its
     * folder (a machine's, its own worktree), on its model and thinking level, with its tools, its full context (a
     * compaction's summary too), the library items it had pinned to it, and its session's own system prompt. Its agent
     * loses what makes it a subagent (`asSessionAgent`): it runs with its session's Instructions for Pi, and reports to
     * nobody. The subagent stays its session's, as it was.
     */
    async #split(id: ConversationId, user: User, name: string, at: number, title: string | undefined): Promise<ConversationId> {
        const app = this.#app;
        const root = app.rootOf(id);
        const rootTitle = app.sessionMeta(root)?.title ?? "New session";
        const named = title ?? `${rootTitle} · ${name}`.slice(0, MAX_TITLE);
        const cwd = app.cwdOf(id);
        const instructions = (await app.agentState(root))?.instructions;
        // Its agent as it is now: a fork rewinds it to its entry, before a model or level set since.
        const current = structuredClone((await app.harness.snapshot(AgentDoc, id, context)) ?? {}) as Record<string, unknown>;
        const prompt = await app.harness.snapshot(SystemPromptDoc, root, context);
        const now = Date.now();
        const forked = await (
            await app.conversation(id)
        ).fork(
            at as unknown as EntryId,
            {
                ownership: { kind: "ownerless" },
                init: async (tx, made) => {
                    const sessions = await tx.doc(SessionsDoc);

                    sessions.items[String(made)] = {
                        cwd,
                        title: named,
                        createdAt: now,
                        updatedAt: now,
                        createdBy: user.id,
                        forkedFrom: { id: Number(id), entryId: at },
                    };
                    const agent = await tx.doc(AgentDoc, made);
                    const fields = agent as Record<string, unknown>;

                    for (const key of Object.keys(fields)) {
                        if (!Object.hasOwn(current, key)) {
                            delete fields[key];
                        }
                    }

                    Object.assign(fields, current);
                    asSessionAgent(agent, instructions);
                    // Its chat is the subagent's conversation's, not this one's.
                    (await tx.doc(ChatDoc, made)).messages.splice(0);

                    if (prompt !== undefined && Object.keys(prompt).length > 0) {
                        Object.assign(await tx.doc(SystemPromptDoc, made), structuredClone(prompt));
                    }

                    // Still one who may start sessions from it, as the session is made (PP-730).
                    await app.stepCheck(tx, user, id, "start");
                },
            },
            context,
        );

        // The library items it had through its session or board, pinned to the new session itself.
        for (const item of app.libraryPinned(id)) {
            if (item.pin.scope !== "all") {
                app.library.setPin(item.kind, item.name, { scope: "session", target: String(forked.id) }, true);
            }
        }

        await app.collab.activity(forked.id, user, `made this a session of its own from the subagent “${name}” of “${rootTitle}”`, false);
        await app.collab.activity(id, user, `made “${named}” a session of its own from this subagent`, false);

        return forked.id;
    }

    /**
     * Send one of this session's messages again in a fork that ends just before it: edited (`text`), or as it was, maybe
     * to another model (`model`). The original stays as it is.
     */
    async resend(
        id: ConversationId,
        user: User,
        request: { entryId?: unknown; text?: unknown; model?: unknown; worktree?: unknown },
    ): Promise<{ id: ConversationId }> {
        const app = this.#app;

        this.#requireForkable(id, user);
        const entryId = entryIdOf(request.entryId);
        const typed = optionalText(request.text, "text")?.trim();
        // A known secret's value pasted into the edited message stays out of the conversation, as in `submit` (PP-92).
        const edited = typed === undefined ? undefined : app.secrets.redact(typed, id);
        const asked = request.model as { provider?: unknown; modelId?: unknown } | undefined;

        checkModel(asked);

        const entry = await app.transcripts.visibleEntry(id, entryId);

        if (entry?.kind !== "pi.user") {
            throw new HttpError(404, "No such message to Pi");
        }

        app.spend.check(user, id);
        const source = await app.agentState(id);
        const ref =
            asked === undefined
                ? source?.model
                : { provider: asked.provider as string, modelId: asked.modelId as string };
        const model =
            ref === undefined ? undefined : app.models.getModel(ref.provider, ref.modelId);

        if (ref === undefined || model === undefined) {
            throw new HttpError(
                400,
                ref === undefined
                    ? "Pick a model first."
                    : `Unknown model ${ref.provider}/${ref.modelId}`,
            );
        }

        const original = userContent(entry.model?.[0]);
        // Who sent it comes first, then the heading, whole or (from before 0.14.0) without its blank line.
        const [written, files] = splitAttachments(original.text.replace(FROM_PREFIX, ""));
        // An edit that changes nothing is the same as sending the message again.
        const edit = edited !== undefined && edited !== written.trim() ? edited : undefined;

        if (edit === "" && files === undefined) {
            throw new HttpError(400, "Nothing to send");
        }

        // Sent again, edited or not, the message is from whoever sent it again, with the original's files attached: what
        // Pi does next is on them.
        const body = edit ?? written.trim();
        const text = this.messageText(
            user,
            files === undefined ? body : `${body}${ATTACHMENTS_HEADING}${files}`,
        );
        const author =
            (await app.harness.snapshot(AuthorsDoc, id, context))?.entries[String(entryId)] ??
            user.id;
        const images = model.input.includes("image") ? original.images : [];
        const resend: Resend = {
            text,
            by: user.id,
            ...(images.length === 0 ? {} : { images: { entry: entryId as unknown as EntryId } }),
        };

        const previous = (
            await (
                await app.conversation(id)
            ).entries({ maxEntryId: (entryId - 1) as unknown as EntryId }, 1, undefined, context)
        ).items[0];
        const agent: AgentChange = {
            model: ref,
            thinkingLevel: clampThinkingLevel(
                model,
                (source?.thinkingLevel ?? "off") as ModelThinkingLevel,
            ),
        };
        const label = edit !== undefined ? "edit" : asked !== undefined ? model.name : "retry";
        const forked = await this.#branch(id, user, {
            at: previous?.id as unknown as number | undefined,
            label,
            agent,
            worktree: request.worktree === true,
            resend,
        });
        const submission = await (
            await app.conversation(forked)
        ).submit(
            {
                type: "input",
                content: resendContent(text, images),
                requestId: resendRequest(resend),
            },
            context,
        );
        const whose =
            author === user.id
                ? "a message"
                : `${app.config.userById(author)?.name ?? "someone"}’s message`;
        const line =
            edit !== undefined
                ? "edited a message and sent it again"
                : asked !== undefined
                  ? `sent ${whose} again to ${model.name}`
                  : `sent ${whose} again`;

        await app.collab.activity(forked, user, line, false);
        this.#reportUnanswered(forked, submission.wait(context));

        return { id: forked };
    }

    /**
     * Forks are new sessions: who may start one may fork, from a session they can see. With `subagents`, a subagent of
     * such a session too (PP-697): answers its name then.
     */
    #requireForkable(id: ConversationId, user: User, subagents = false): { name: string } | undefined {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);

        if (user.sessions !== undefined) {
            throw new HttpError(403, "You were invited to one session and cannot start new ones.");
        }

        // A fork would carry PiP's tools and none of PiP: they act as PiP's person, which a fork is not.
        if (app.sessionMeta(app.rootOf(id))?.pip !== undefined) {
            throw new HttpError(400, "PiP's conversation cannot be forked. Start fresh instead.");
        }

        if (app.sessionMeta(id) !== undefined) {
            return undefined;
        }

        const parent = app.parentOf(id);
        // A subagent, retired ones too; not a `/better` helper, which is no subagent.
        const found = !subagents || parent === undefined ? undefined : app.subagentsOf(parent).findLast((each) => each.conversationId === id);

        if (found === undefined) {
            throw new HttpError(400, subagents ? "Only sessions and subagents can be forked" : "Only sessions can be forked");
        }

        return { name: found.name };
    }

    /**
     * Start a session from this one's history through entry `at`, or from none of it, named after this one with
     * `label`; in a git worktree of its own when asked.
     */
    async #branch(
        id: ConversationId,
        user: User,
        branch: {
            at: number | undefined;
            label: string;
            agent?: AgentChange;
            worktree: boolean;
            resend?: Resend;
            /** Its title, in place of the source's with `label`. */
            title?: string;
        },
    ): Promise<ConversationId> {
        const app = this.#app;
        const meta = app.sessionMeta(id)!;
        const source = await app.agentState(id);
        const sourceTitle = meta.title ?? "New session";
        const title = branch.title ?? `${sourceTitle} · ${branch.label}`.slice(0, MAX_TITLE);

        return this.#inPlace(source?.cwd ?? meta.cwd, branch.worktree, title, (place) =>
            this.#fork(id, user, { ...branch, title, sourceTitle, place }),
        );
    }

    /**
     * Make the fork in `place`. It starts its own chat, with the pins of messages it inherited; both sessions get an
     * activity line about it. With `resend`, the fork comes with the task that sends that message.
     */
    async #fork(
        id: ConversationId,
        user: User,
        fork: {
            at: number | undefined;
            title: string;
            sourceTitle: string;
            agent?: AgentChange;
            place: Place;
            resend?: Resend;
        },
    ): Promise<ConversationId> {
        const app = this.#app;
        const source = await app.agentState(id);
        const { at, title, place } = fork;
        const agent: AgentChange = {
            ...fork.agent,
            ...(place.worktree === undefined ? {} : { cwd: place.cwd }),
        };
        const now = Date.now();
        // A new session rather than a fork gets plan mode and the notes by hand.
        const plan =
            at === undefined ? await app.harness.snapshot(PlanDoc, id, context) : undefined;
        const notes =
            at === undefined ? await app.harness.snapshot(NotesDoc, id, context) : undefined;

        const fill = async (tx: Tx, forked: ConversationId): Promise<void> => {
            const sessions = await tx.doc(SessionsDoc);

            sessions.items[String(forked)] = {
                cwd: place.cwd,
                title,
                createdAt: now,
                updatedAt: now,
                createdBy: user.id,
                forkedFrom: { id: Number(id), ...(at === undefined ? {} : { entryId: at }) },
                ...(place.worktree === undefined ? {} : { worktree: place.worktree }),
            };

            if (fork.resend !== undefined) {
                await tx.createTask(ResendTask, fork.resend, {
                    ownership: { kind: "conversation" },
                    background: true,
                    conversationId: forked,
                });
            }

            if (at === undefined) {
                if (plan !== undefined) {
                    Object.assign(await tx.doc(PlanDoc, forked), structuredClone(plan));
                }

                if (notes !== undefined) {
                    Object.assign(await tx.doc(NotesDoc, forked), structuredClone(notes));
                }

                return;
            }

            // A fork copies its parent's documents. The chat is the parent's conversation, not this one's.
            const chat = await tx.doc(ChatDoc, forked);

            chat.messages.splice(0);
            const pins = await tx.doc(PinsDoc, forked);

            for (let index = pins.items.length - 1; index >= 0; index--) {
                const pin = pins.items[index]!;

                if (pin.entryId === undefined || pin.entryId > at) {
                    pins.items.splice(index, 1);
                }
            }

            // Authors of the parent's later messages did not take part here.
            const authors = await tx.doc(AuthorsDoc, forked);

            for (const entryId of Object.keys(authors.entries)) {
                if (Number(entryId) > at) {
                    delete authors.entries[entryId];
                }
            }
        };
        // Still one who may start sessions from this one, as the fork is made (PP-730).
        const init: ConversationCreateOptions["init"] = async (tx, forked) => {
            await fill(tx, forked);
            await app.stepCheck(tx, user, id, "start");
        };

        const ownership = { kind: "ownerless" } as const;
        const forked =
            at === undefined
                ? // Before the first message there is nothing to fork: a new session that runs like this one.
                  await app.harness.createConversation(
                      {
                          ownership,
                          agent: {
                              ...(source?.model === undefined ? {} : { model: source.model }),
                              ...(source?.thinkingLevel === undefined
                                  ? {}
                                  : { thinkingLevel: source.thinkingLevel }),
                              ...(source?.instructions === undefined
                                  ? {}
                                  : { instructions: source.instructions }),
                              cwd: place.cwd,
                              ...agent,
                          },
                          init,
                      },
                      context,
                  )
                : await (
                      await app.conversation(id)
                  ).fork(at as unknown as EntryId, { ownership, agent, init }, context);
        const where =
            place.worktree === undefined
                ? ""
                : ` into a worktree on ${place.worktree.branch}${place.skipped.length === 0 ? "" : ` (${place.skipped.length} big new files were not copied)`}${place.refused.length === 0 ? "" : ` (${place.refused.length} new files were not copied: their place there is not safe to write)`}`;

        await app.collab.activity(
            forked.id,
            user,
            `forked this from “${fork.sourceTitle}”${where}`,
            false,
        );
        await app.collab.activity(id, user, `forked “${title}” from this session${where}`, false);

        return forked.id;
    }

    async compact(id: ConversationId, user: User, instructions: string | undefined): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        // Compacting asks the model for a summary, which costs like any other request.
        app.spend.check(user, id);
        const conversation = await app.conversation(id);
        // Pi Durable starts it in a commit of its own: the step check right before it is asked for (PP-730).
        await app.requireDriver(id, user);
        const taskId = await conversation.compact(instructions, context);
        app.notice("info", "Compacting…", id);
        await app.collab.activity(id, user, "started compacting the context", false);
        void app.harness.waitForTask(taskId, context).then(
            (receipt) => {
                const outcome = receipt.state.outcome;

                if (outcome.status === "completed") {
                    const { entryId, submissionId } = outcome.result;
                    app.notice(
                        "info",
                        entryId === undefined && submissionId === undefined
                            ? "Nothing to compact: the context fits in the recent window."
                            : "Compacted.",
                        id,
                    );
                } else if (outcome.status === "aborted") {
                    app.notice("info", "Compaction aborted.", id);
                } else {
                    const why = "error" in outcome ? outcome.error?.message : undefined;

                    app.notice("error", `Compaction ${outcome.status}${why ? `: ${why}` : ""}`, id);
                }
            },
            (error: unknown) => app.notice("error", describe(error), id),
        );
    }
}
