// A stopped call of pi-phone's own tools writes nothing (PP-649, from pi-pocket 0.34.0 #584): their writes go to stores
// outside the call's own commit, which a Stop does not refuse (src/server/stopped.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import createSchedules from "../src/server/extensions/schedules.ts";
import createSessions from "../src/server/extensions/sessions.ts";
import type { PocketHost } from "../src/server/host.ts";

const stopped = withAbortSignal(AbortSignal.abort(), BACKGROUND_CONTEXT);
const api = { conversationId: 7, taskId: 3, callId: "call-1", agent: async () => ({ cwd: "/work" }) } as never;

type Tools = { tools?: readonly { name: string; execute: (args: never, api: never, context: never) => Promise<unknown> }[] };
const toolOf = (extension: unknown, name: string) => (extension as Tools).tools!.find((each) => each.name === name)!;

test("a stopped schedule call adds, cancels, pauses and resumes nothing", async () => {
    const writes: string[] = [];
    const item = { id: "s1", text: "x", next: 0, zone: "UTC", runs: 0, createdAt: 0, taskId: 1 };
    const host = {
        requesterOf: () => "alex",
        person: () => ({ name: "Alex" }),
        schedules: {
            list: async () => [item],
            add: async () => {
                writes.push("add");

                return item;
            },
            cancel: async () => {
                writes.push("cancel");

                return true;
            },
            pause: async () => {
                writes.push("pause");

                return { schedule: item, changed: true };
            },
        },
    } as unknown as PocketHost;
    const tool = toolOf(createSchedules(host), "schedule");

    for (const args of [{ action: "add", when: "in 30m", message: "check" }, { action: "cancel", id: "s1" }, { action: "pause", id: "s1" }, { action: "resume", id: "s1" }]) {
        await assert.rejects(tool.execute(args as never, api, stopped as never), { name: "AbortError" }, JSON.stringify(args));
    }

    assert.deepEqual(writes, []);
});

test("a stopped call of the session tools starts, sends, stops, archives and regroups nothing", async () => {
    const writes: string[] = [];
    const wrote =
        (what: string, value: unknown = {}) =>
        async () => {
            writes.push(what);

            return value;
        };
    const groups = { groups: [{ id: "g1", name: "Work", pinned: false, folded: false }], members: {} };
    const host = {
        text: { quoted: (text: string) => text },
        approvals: { request: async () => ({ allow: true, by: "Alex" }) },
        processes: {
            find: () => ({ key: "m1.42.7", session: 9, title: "t", machine: "devbox", pid: 42, count: 1, command: "vite", since: 0, ports: [] }),
            stop: wrote("processes stop", { stopped: true, left: 0 }),
        },
        sessions: {
            status: () => "",
            startLinked: wrote("start", { id: 9 }),
            send: wrote("send", 1),
            unsend: wrote("unsend", { text: "x", attachments: [] }),
            stop: wrote("stop"),
            update: wrote("update", { repeating: 0 }),
            checkRescue: async () => "#9",
            checkFork: () => "#9",
            fork: wrote("fork", { id: 10 }),
            newContext: wrote("newContext"),
            compact: wrote("compact"),
            removalPlan: async () => [{ id: 9, title: "t", dbBytes: 0, uploadBytes: 0, schedules: 0 }],
            remove: wrote("remove", []),
            groups: async (_id: unknown, change: { action?: string }) => {
                if (change.action !== undefined) {
                    writes.push(`groups ${change.action}`);
                }

                return { ...groups, group: groups.groups[0] };
            },
        },
    } as unknown as PocketHost;
    const extension = createSessions(host);
    const calls: [string, Record<string, unknown>][] = [
        ["session_start", { folder: "/work", message: "go" }],
        ["session_send", { session: 9, message: "go" }],
        ["session_unsend", { session: 9, message: 1 }],
        ["session_stop", { session: 9 }],
        ["session_settle", { session: 9, settled: true }],
        ["session_archive", { session: 9, archived: true }],
        ["session_remove", { sessions: [9], reason: "done" }],
        ["session_fork", { session: 9, message: 1, reason: "stuck" }],
        ["session_fork", { session: 9, reason: "to its end" }],
        ["session_new_context", { session: 9, reason: "stuck" }],
        ["session_compact", { session: 9, reason: "big" }],
        ["session_group_create", { name: "Next" }],
        ["session_group_rename", { group: "g1", name: "Later" }],
        ["session_group_pin", { group: "g1", pinned: true }],
        ["session_group_fold", { group: "all", folded: true }],
        ["session_group_order", { groups: ["g1"] }],
        ["session_group_move", { sessions: [9], group: "g1" }],
        ["session_group_delete", { group: "g1", reason: "unused" }],
        ["background_processes", { action: "stop", id: "m1.42.7", reason: "done" }],
    ];

    for (const [name, args] of calls) {
        await assert.rejects(toolOf(extension, name).execute(args as never, api, stopped as never), { name: "AbortError" }, name);
    }

    assert.deepEqual(writes, []);
});
