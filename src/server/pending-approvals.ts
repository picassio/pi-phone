/**
 * What waits for a person, for an extension to read (PP-579, from pi-pocket 0.30's #351 by nohj, @vitalNohj): read-only
 * copies of the approval cards and questions waiting now, and events as they come and go, filtered for the person Pi
 * works for in a source session and everyone who sees it. Never an answer, an argument, a reason, a field or who
 * answered: `host.approvals` itself (which answers) stays the built-in modules'.
 */
import type { ConversationId } from "@earendil-works/pi-durable";
import type { User } from "./config.ts";
import { HttpError } from "./errors.ts";
import type { ApprovalRequest } from "./host.ts";

/** A card waiting now. Its words are the kind of action only: everything a call holds stays out. */
export interface PendingApproval {
    readonly id: string;
    /** The conversation that waits: a subagent's too. */
    readonly conversationId: ConversationId;
    /** The session it is in. */
    readonly session: ConversationId;
    readonly createdAt: number;
    readonly tool: "bash" | "write" | "edit" | "ask" | "tool";
    readonly summary: string;
    readonly state: "pending";
}

export interface ResolvedApproval extends Omit<PendingApproval, "state"> {
    readonly state: "resolved";
    /**
     * `cancelled`: its run ended without an answer; `stopped`: so, as someone stopped its session (PP-729); `superseded`:
     * the same card was asked again.
     */
    readonly outcome: "allowed" | "denied" | "cancelled" | "stopped" | "superseded";
}

export interface ApprovalEvents {
    created: PendingApproval;
    resolved: ResolvedApproval;
}

export interface PendingApprovalsApi {
    list(source: ConversationId): readonly PendingApproval[];
    on<E extends keyof ApprovalEvents>(source: ConversationId, event: E, listener: (approval: ApprovalEvents[E]) => unknown): () => void;
}

/** What `Approvals` tells its observers, with the whole request: only the facade below reaches extensions. */
export type ApprovalTransition =
    | { event: "created"; request: ApprovalRequest }
    | { event: "resolved"; request: ApprovalRequest; outcome: ResolvedApproval["outcome"] };

/** The parts of the app the facade reads. */
export interface ApprovalsAudience {
    readonly approvals: { all(): ApprovalRequest[]; observe(listener: (change: ApprovalTransition) => void): () => void };
    readonly config: { readonly users: readonly User[]; userById(id: string): User | undefined };
    requesterOf(id: ConversationId): string | undefined;
    sessionMeta(id: ConversationId): { pip?: string } | undefined;
    rootOf(id: ConversationId): ConversationId;
    canSee(user: User, id: ConversationId): boolean;
    log(line: string): void;
}

const SUMMARIES = {
    bash: "Run a command (arguments redacted)",
    write: "Write a file (arguments redacted)",
    edit: "Edit a file (arguments redacted)",
    ask: "Answer a question (contents redacted)",
    tool: "Run a tool (arguments redacted)",
} as const;

function described(app: ApprovalsAudience, request: ApprovalRequest): PendingApproval {
    // No text of the call at all: a command, a path or a reason can hold anything, and no pattern finds every secret.
    const tool =
        request.form?.type === "ask" || request.form?.type === "interview"
            ? "ask"
            : request.tool === "bash" || request.tool === "write" || request.tool === "edit"
              ? request.tool
              : "tool";

    return Object.freeze({
        id: request.id,
        conversationId: request.conversationId,
        session: app.rootOf(request.conversationId),
        createdAt: request.createdAt,
        tool,
        summary: SUMMARIES[tool],
        state: "pending",
    });
}

export function pendingApprovalsFor(app: ApprovalsAudience): PendingApprovalsApi {
    /** The person Pi works for in `source`, who must see it; a PiP or a session nobody asks in is refused. */
    function person(source: ConversationId): string {
        const meta = app.sessionMeta(source);
        const by = app.requesterOf(source);
        const user = by === undefined ? undefined : app.config.userById(by);

        if (meta === undefined || meta.pip !== undefined || user === undefined) {
            throw new HttpError(403, "Approval observations need a session where Pi works for someone.");
        }

        if (!app.canSee(user, source)) {
            throw new HttpError(404, "This session is not shared with you.");
        }

        return user.id;
    }

    /**
     * Whether a card may show to `source`: its person sees it, and so does everyone who sees `source`, so a tool there
     * cannot copy a private session's waits into a shared transcript. Never a PiP's.
     */
    function visible(source: ConversationId, by: string, request: ApprovalRequest): boolean {
        const user = app.config.userById(by);
        const meta = app.sessionMeta(source);
        const target = app.sessionMeta(app.rootOf(request.conversationId));

        return (
            user !== undefined &&
            meta !== undefined &&
            meta.pip === undefined &&
            target !== undefined &&
            target.pip === undefined &&
            app.canSee(user, source) &&
            app.canSee(user, request.conversationId) &&
            app.config.users.filter((each) => app.canSee(each, source)).every((each) => app.canSee(each, request.conversationId))
        );
    }

    return Object.freeze({
        list(source: ConversationId): readonly PendingApproval[] {
            const by = person(source);

            return Object.freeze(app.approvals.all().filter((request) => visible(source, by, request)).map((request) => described(app, request)));
        },
        on<E extends keyof ApprovalEvents>(source: ConversationId, event: E, listener: (approval: ApprovalEvents[E]) => unknown): () => void {
            const by = person(source);

            if (event !== "created" && event !== "resolved") {
                throw new Error(`host.pendingApprovals.on: no event ${String(event)}`);
            }

            if (typeof listener !== "function") {
                throw new Error("host.pendingApprovals.on: give it a function");
            }

            // A listener's error can hold what it read: the log gets only that it failed.
            const failed = () => app.log(`host.pendingApprovals.on(${event}): a listener failed`);
            let active = true;
            const off = app.approvals.observe((change) => {
                if (change.event !== event) {
                    return;
                }

                const pending = described(app, change.request);
                const value = change.event === "created" ? pending : Object.freeze({ ...pending, state: "resolved" as const, outcome: change.outcome });

                // After the change, off the approval's own path; access is checked when it goes, not when it came.
                queueMicrotask(() => {
                    if (!active || !visible(source, by, change.request)) {
                        return;
                    }

                    try {
                        Promise.resolve(listener(value as ApprovalEvents[E])).catch(failed);
                    } catch {
                        failed();
                    }
                });
            });

            return () => {
                active = false;
                off();
            };
        },
    });
}
