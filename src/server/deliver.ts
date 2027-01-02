/**
 * A background task's message to its conversation, sent once: the CI watch's report (`ci-watch.ts`), an async
 * interview's answers (`interview.ts`). When the conversation is idle it starts Pi's next turn. While a run goes on it
 * goes as the owner's setting for its kind says (PP-761, `ciWatch.delivery`, `interview.delivery`): steer (the default)
 * joins the running turn at its next step, so Pi works on with it; queue waits behind the run, as a follow-up. Its
 * request id makes a send made before a restart found again, not made twice.
 */
import type { Context } from "@earendil-works/chord/context";
import { LiveDoc, type TaskRuntime } from "@earendil-works/pi-durable";

const SEND_CHECK_MS = 2_000;

/** What sends its messages this way, as its setting names it. */
export const DELIVERY_KINDS = ["ciWatch", "interview"] as const;
export type DeliveryKind = (typeof DELIVERY_KINDS)[number];
/** steer: into the running turn, at its next step; queue: after the run. */
export const DELIVERY_MODES = ["steer", "queue"] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];
export const DEFAULT_DELIVERY: DeliveryMode = "steer";

/**
 * Send `text` and wait until it is in the transcript: "delivered" (a steer the run took at a step counts so too). A send
 * can be withdrawn without reaching it, a steer as a follow-up (a run aborted takes the input queued on it, and a failed
 * run leaves it queued for good, withdrawn here once the conversation is idle twice in a row): "withdrawn", for the
 * caller to send again under a new request id.
 */
export async function deliver<I, S, R, E extends object>(
    runtime: TaskRuntime<I, S, R, E>,
    text: string,
    requestId: string,
    mode: DeliveryMode,
    context: Context,
): Promise<"delivered" | "withdrawn"> {
    const conversation = (await runtime.conversation(runtime.conversationId, context))!;
    const whenBusy = mode === "steer" ? "steer" : "followUp";
    const submission = await conversation.submit({ type: "input", content: text, whenBusy, requestId }, context);
    let idleChecks = 0;

    for (;;) {
        const record = await submission.status(context);

        if (record.entry !== undefined) {
            return "delivered";
        }

        if (record.status === "unanswered") {
            return "withdrawn";
        }

        const live = await runtime.snapshot(LiveDoc, runtime.conversationId, context);

        idleChecks = live?.run === undefined ? idleChecks + 1 : 0;

        if (idleChecks >= 2 && (await submission.abort(context)) === "aborted") {
            return "withdrawn";
        }

        await new Promise((resolve) => setTimeout(resolve, SEND_CHECK_MS));
    }
}
