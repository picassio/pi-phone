/**
 * How a subagent's run ended, in the words its record keeps: shared by the subagent tool's reports of Pi's work
 * (`extensions/subagents.ts`) and a person's own messages to a failed subagent (`commands.ts`). And what makes a
 * conversation a subagent's in its agent, which a subagent made a session of its own (PP-697, `commands.ts`) loses.
 */
import type { AgentState } from "@earendil-works/pi-durable";
import { STOPPED } from "./docs.ts";

/** The subagents' own tool (PP-600): only a subagent is offered it, from its spawn on. */
export const STEP_TOOL = "subagent_step";
/** The extensions a subagent runs without: it spawns no subagents of its own, and no agent teams. */
export const SUBAGENT_TOOLS_EXTENSION = "pocket-subagents";
export const AGENT_TEAMS_EXTENSION = "pocket-agent-teams";

/**
 * A subagent's agent as a session's (PP-697), in place: the instructions of the session it worked for (`instructions`,
 * or none) in place of "You are the subagent …", the subagent tool and agent teams no longer left out, and its step tool
 * gone. Its model, thinking level, folder and tool list stay.
 */
export function asSessionAgent(agent: AgentState, instructions: string | undefined): void {
    if (instructions === undefined) {
        delete agent.instructions;
    } else {
        agent.instructions = instructions;
    }

    const extensions = agent.extensions;

    if (extensions !== undefined && !Array.isArray(extensions)) {
        const remove = (extensions.remove ?? []).filter((name) => name !== SUBAGENT_TOOLS_EXTENSION && name !== AGENT_TEAMS_EXTENSION);
        const next = { ...(extensions.add === undefined ? {} : { add: extensions.add }), ...(remove.length === 0 ? {} : { remove }) };

        if (Object.keys(next).length === 0) {
            delete agent.extensions;
        } else {
            agent.extensions = next;
        }
    }

    if (Array.isArray(agent.tools)) {
        agent.tools = agent.tools.filter((name) => name !== STEP_TOOL);
    }

    const offered = agent.modelTools;

    if (Array.isArray(offered)) {
        agent.modelTools = offered.filter((name) => name !== STEP_TOOL);
    } else if (offered?.add !== undefined) {
        const add = offered.add.filter((name) => name !== STEP_TOOL);
        const next = { ...(offered.remove === undefined ? {} : { remove: offered.remove }), ...(add.length === 0 ? {} : { add }) };

        if (Object.keys(next).length === 0) {
            delete agent.modelTools;
        } else {
            agent.modelTools = next;
        }
    }
}

/** Why a subagent did not answer, for its report and its row: what went wrong, in a line, or that it was stopped. */
export function whyUnanswered(reason: string, detail: unknown): string {
    if (reason === "aborted") {
        return STOPPED;
    }

    if (reason === "no_model") {
        return "its model is not available here";
    }

    const text = typeof detail === "string" && detail.trim() !== "" ? detail : reason;

    // One line, and no "]", which ends a report's head.
    return text.replace(/\s+/g, " ").replace(/]/g, ")").trim().slice(0, 200);
}
