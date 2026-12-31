/**
 * Scheduled messages go to Pi later, or on repeat: people set them up with /schedule, and Pi with its schedule tool,
 * to check back on something slow or for a regular job. While this is off, no scheduled message goes out; they wait
 * until it is on again.
 */
import { bool, obj, opt, str, union } from "@earendil-works/pi-schema";
import { literal } from "../tool-schema.ts";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import type { Schedule } from "../docs.ts";
import type { PocketHost } from "../host.ts";
import { SCHEDULED_PREFIX, SCHEDULES_EXTENSION } from "../schedules.ts";
import { stopped } from "../stopped.ts";
import { describeMoment, describeRepeat, WHEN_HELP } from "../when.ts";

// Shorter since PP-574 (as pi-pocket 0.30's), to make room for the tool's pause, resume and compact_before.
const GUIDE = `A "${SCHEDULED_PREFIX.trim()}" message was set up earlier. Nobody may be watching: do the work, then end with a summary that stands alone.`;

export default function createSchedules(host: PocketHost) {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const schedule = defineTool({
        name: "schedule",
        description:
            "Send yourself a message here later, or on repeat: to check back later, or for a regular job. " +
            `Actions: add (when, message), list, cancel, pause, resume (id). ${WHEN_HELP} Clock times are in ${zone}.`,
        parameters: obj({
            action: union([literal("add"), literal("list"), literal("cancel"), literal("pause"), literal("resume")]),
            // When it goes out: the description's WHEN_HELP says how.
            when: opt(str()),
            message: opt(str({
                    description: "add: what you get, written to stand alone",
                })),
            id: opt(str({ description: "its id, from add or list" })),
            // PP-574, from pi-pocket 0.30's #342 (zahradil).
            compact_before: opt(bool({
                    description: "add, a repeat: compact before each sending, keeping its last run",
                })),
        }, { open: true }),
        // Safe to run again: an add finds the schedule this very call made, list only reads, and a cancel of a schedule
        // that is gone, or a pause of one paused, changes nothing; a resume's card (in memory) asks again after a restart.
        replay: "safe",
        execute: async (args, api, context) => {
            const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });
            const who = (userId: string) => {
                try {
                    return host.person(userId).name;
                } catch {
                    return "someone no longer here";
                }
            };
            const when = (item: Schedule) =>
                item.paused !== undefined
                    ? `paused by ${item.paused.by === "pi" ? "you" : `${who(item.paused.by)} (resuming asks them)`} · ${item.every === undefined ? "once" : describeRepeat(item.every)}`
                    : item.every === undefined
                      ? describeMoment(item.next, item.zone)
                      : `${describeRepeat(item.every)}, next ${describeMoment(item.next, item.zone)}`;
            const line = (item: Schedule) =>
                `${item.id}: ${when(item)}${item.compactBefore === true ? ", compacts first" : ""}${item.skipped === undefined ? "" : `, skipped ${item.skipped} time${item.skipped === 1 ? "" : "s"} while its last message waited`}${item.spendSkipped === undefined ? "" : `, skipped ${item.spendSkipped} time${item.spendSkipped === 1 ? "" : "s"} for a spend limit`} · ${item.text}`;

            if (args.action === "pause" || args.action === "resume") {
                if (args.id === undefined) {
                    throw new Error(`${args.action} needs the schedule's id.`);
                }

                const paused = args.action === "pause";
                const found = (await host.schedules.list(api.conversationId)).find((item) => item.id === args.id);

                if (found === undefined) {
                    return reply(`There is no schedule ${args.id}.`);
                }

                // A person's pause is theirs: Pi pauses any, resumes its own, and a person's only once they or the
                // owner allow it on a card (PP-574, the owner's call); anyone who can steer may deny it.
                const theirs = found.paused;

                if (!paused && theirs !== undefined && theirs.by !== "pi") {
                    const at = new Intl.DateTimeFormat("en-US", { timeZone: found.zone, hourCycle: "h23", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
                        .format(theirs.at)
                        .replace(",", "");
                    const answer = await host.approvals.request(
                        {
                            id: `schedule-${String(api.conversationId)}-${String(api.callId)}`,
                            conversationId: api.conversationId as never,
                            taskId: api.taskId as never,
                            ...(api.callId === undefined ? {} : { callId: api.callId }),
                            tool: "schedule",
                            subject: `Resume “${found.text}” (${found.every === undefined ? "once" : describeRepeat(found.every)}), paused by ${who(theirs.by)}, ${at}`,
                            reason: `Pi asks to resume a schedule ${who(theirs.by)} paused: they or the owner allow it.`,
                            allowedBy: theirs.by,
                            createdAt: Date.now(),
                        },
                        context as never,
                    );

                    if (!answer.allow) {
                        return reply(`${answer.by} said no: ${args.id} stays paused.`);
                    }

                    const now = (await host.schedules.list(api.conversationId)).find((item) => item.id === args.id);

                    if (now?.paused?.by !== theirs.by || now.paused.at !== theirs.at) {
                        return reply(`${args.id} changed while the card waited, so nothing was done: ${now === undefined ? "it is gone" : line(now)}`);
                    }

                    stopped(context);
                    const { schedule: item } = await host.schedules.pause(api.conversationId, args.id, false, { id: "pi" }, host.runCheck(api.conversationId, context));

                    return reply(`Resumed, ${answer.by} allowed it: ${line(item)}`);
                }

                stopped(context);
                const { schedule: item, changed } = await host.schedules.pause(api.conversationId, args.id, paused, { id: "pi" }, host.runCheck(api.conversationId, context));

                return reply(`${changed ? (paused ? "Paused" : "Resumed") : paused ? "Already paused:" : "Not paused:"} ${line(item)}`);
            }

            if (args.action === "list") {
                const items = await host.schedules.list(api.conversationId);

                return reply(
                    items.length === 0 ? "Nothing is scheduled." : items.map(line).join("\n"),
                );
            }

            if (args.action === "cancel") {
                if (args.id === undefined) {
                    throw new Error("cancel needs the schedule's id.");
                }

                stopped(context);

                return reply(
                    (await host.schedules.cancel(api.conversationId, args.id, host.runCheck(api.conversationId, context)))
                        ? `Cancelled ${args.id}.`
                        : `There is no schedule ${args.id}.`,
                );
            }

            if (args.when === undefined || args.message === undefined) {
                throw new Error("add needs when and message.");
            }

            const requestedBy = host.requesterOf(api.conversationId);
            const key = `${api.taskId}:${api.callId}`;
            const request = {
                when: args.when,
                text: args.message,
                key,
                ...(requestedBy === undefined ? {} : { requestedBy }),
                ...(args.compact_before === true ? { compactBefore: true } : {}),
            };
            stopped(context);
            const added = await host.schedules.add(api.conversationId, request, host.runCheck(api.conversationId, context));

            return reply(`Scheduled ${line(added)}`);
        },
    });

    return defineExtension({
        name: SCHEDULES_EXTENSION,
        tasks: [host.schedules.task],
        tools: [schedule],
        sections: [section("schedules", () => GUIDE)],
    });
}
