/**
 * Scheduled messages go to Pi later, or on repeat: people set them up with /schedule, and Pi with its schedule tool,
 * to check back on something slow or for a regular job. While this is off, no scheduled message goes out; they wait
 * until it is on again.
 */
import { obj, opt, str, union } from "@earendil-works/pi-schema";
import { literal } from "../tool-schema.ts";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import type { Schedule } from "../docs.ts";
import type { PocketHost } from "../host.ts";
import { SCHEDULED_PREFIX, SCHEDULES_EXTENSION } from "../schedules.ts";
import { describeMoment, describeRepeat, WHEN_HELP } from "../when.ts";

const GUIDE = `Messages that start with "${SCHEDULED_PREFIX.trim()}" were set up earlier, by a person or by you with the schedule tool, and arrive at their time. Nobody may be watching when one arrives: do the work, then end with a short summary that stands on its own.`;

export default function createSchedules(host: PocketHost) {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const schedule = defineTool({
        name: "schedule",
        description:
            "Send yourself a message in this conversation later, or on repeat: to check back on something slow, or for a regular job. " +
            `Actions: add (when, message), list, cancel (id). ${WHEN_HELP} Clock times are in ${zone}.`,
        parameters: obj({
            action: union([literal("add"), literal("list"), literal("cancel")]),
            when: opt(str({
                    description:
                        "add: when it goes out, such as in 30m, tomorrow 9:00, or every weekday 8:00",
                })),
            message: opt(str({
                    description: "add: what you get then; write it so it stands on its own",
                })),
            id: opt(str({ description: "cancel: the schedule's id, from add or list" })),
        }, { open: true }),
        // Safe to run again: an add finds the schedule this very call made, list only reads, and a cancel of a schedule
        // that is gone changes nothing.
        replay: "safe",
        execute: async (args, api) => {
            const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });
            const line = (item: Schedule) =>
                `${item.id}: ${item.every === undefined ? describeMoment(item.next, item.zone) : `${describeRepeat(item.every)}, next ${describeMoment(item.next, item.zone)}`}${item.skipped === undefined ? "" : `, skipped ${item.skipped} time${item.skipped === 1 ? "" : "s"} while its last message waited`} · ${item.text}`;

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

                return reply(
                    (await host.schedules.cancel(api.conversationId, args.id))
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
            };
            const added = await host.schedules.add(api.conversationId, request);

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
