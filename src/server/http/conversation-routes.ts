/** `/api/c/:id`: one conversation's routes, for people the API has checked may see it. */
import { randomUUID } from "node:crypto";
import { createWriteStream, rmSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Attachment, SubmitRequest } from "../commands.ts";
import type { ContextPart } from "../context-policy.ts";
import type { SubagentPart } from "../subagent-defaults.ts";
import { stopWatches } from "../extensions/ci-watch.ts";
import { describe } from "../errors.ts";
import { HttpError } from "../errors.ts";
import type { CommandRequest } from "../extension-commands.ts";
import { prepareModelImage } from "../model-images.ts";
import { parsePlace } from "../places.ts";
import { stopLeftProcess } from "../running.ts";
import { serveImage, serveLocalVideo, serveVideo, TYPES, VIDEO_TYPES } from "./assets.ts";
import { type ApiRequest, json, readJson, send } from "./io.ts";

const MAX_UPLOAD = 50 * 1024 * 1024;

const ENTRY_IMAGE_TYPES = new Set([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/bmp",
]);

function safeName(name: string): string {
    const base = basename(name)
        .replace(/[^\w.\- ()]+/g, "_")
        .trim();

    return base === "" || base.startsWith(".") ? `upload${base}` : base.slice(0, 120);
}

/**
 * An upload's type: what the browser said, or the one its name gives when the browser said nothing useful. A HEIC photo
 * can arrive as `application/octet-stream` from a browser that does not know it (PP-348).
 */
export function uploadMime(name: string, header: string | undefined): string {
    const declared = String(header ?? "").split(";")[0]!.trim();
    const mime = declared === "" || declared === "application/octet-stream" ? TYPES[extname(name).toLowerCase()] : declared;

    return (mime ?? "application/octet-stream").split(";")[0]!.trim();
}

export async function conversationRoutes(
    api: ApiRequest,
    id: ConversationId,
    parts: string[],
): Promise<void> {
    const { app, request, response, url, user } = api;
    const method = request.method ?? "GET";
    const [, , third, fourth, fifth] = parts;

    // Its limit for messages to other sessions (`session-control.ts`): what it is, and how much of it went this hour.
    if (third === "send-limit" && method === "GET") {
        const root = app.rootOf(id);

        return json(response, 200, {
            ...app.sessionControl.limitOf(root),
            used: app.sessionControl.used(root),
            global: app.config.sessionSendLimit,
        });
    }

    // The run model for this session's browser_run: its own ("session" or a Jev model), or "inherit" the owner's.
    if (third === "browser-run-model" && method === "GET") {
        return json(response, 200, { own: app.sessionMeta(id)?.browserRunModel ?? null, global: app.config.browserRunModel });
    }

    if (third === "browser-run-model" && method === "POST") {
        await app.setBrowserRunModel(user, (await readJson<{ model?: unknown }>(request)).model, id);

        return json(response, 200, { own: app.sessionMeta(id)?.browserRunModel ?? null, global: app.config.browserRunModel });
    }

    // When this session compacts by itself (PP-78): its own, "full", or "inherit" the setting for all.
    if (third === "compact-at" && method === "POST") {
        await app.setSessionCompactAt(id, user, (await readJson<{ at?: unknown }>(request)).at);

        return json(response, 200, { ok: true });
    }

    // How long this session's prompt cache lasts (PP-475): short, long, or "inherit" the setting for all.
    if (third === "cache-retention" && method === "POST") {
        await app.setSessionCacheRetention(id, user, (await readJson<{ retention?: unknown }>(request)).retention);

        return json(response, 200, { ok: true });
    }

    // What of the wiki, secrets, and skills goes into this session's prompt (PP-276): { part, mode }, mode "inherit" too.
    // This session's own subagents' model and thinking (PP-281): { part, value }, "inherit" for every session's.
    if (third === "subagent-defaults" && method === "POST") {
        const body = await readJson<{ part?: unknown; value?: unknown }>(request);

        await app.setSubagentDefault(user, body.part as SubagentPart, body.value, id);

        return json(response, 200, { ok: true });
    }

    if (third === "context-policy" && method === "POST") {
        const body = await readJson<{ part?: unknown; mode?: unknown }>(request);

        await app.setContextPart(user, body.part as ContextPart, body.mode, id);

        return json(response, 200, { ok: true });
    }

    // Whether the secrets' values are hidden in this session's output (PP-657): true, false, or "inherit" the setting for all.
    if (third === "redact-secrets" && method === "POST") {
        await app.setSessionRedactSecrets(app.rootOf(id), user, (await readJson<{ on?: unknown }>(request)).on);

        return json(response, 200, { ok: true });
    }

    // Stealth in this session's Pi's browser (PP-665): true, false, or "inherit" the setting for all; its tabs load again.
    if (third === "browser-stealth" && method === "POST") {
        const note = await app.setSessionBrowserStealth(app.rootOf(id), user, (await readJson<{ on?: unknown }>(request)).on);

        return json(response, 200, { own: app.sessionMeta(app.rootOf(id))?.browserStealth ?? null, global: app.config.browserStealth, note });
    }

    if (third === "send-limit" && method === "POST") {
        const body = await readJson<{ limit?: unknown }>(request);

        await app.setSendLimit(id, user, body.limit);

        return json(response, 200, { ok: true });
    }

    // Whether the session's machine answers (`places.ts`): the dock says so when it does not.
    if (third === "machine" && method === "GET") {
        const place = parsePlace(app.cwdOf(id));

        // Removed, or a team machine no longer shared (PP-581): the dock says that, not "There is no such machine."
        if (place.machineId !== undefined && app.machines.find(place.machineId) === undefined) {
            throw new HttpError(404, "This session's machine was removed, or is no longer shared with you: the session can no longer run there.");
        }

        const machine = app.places.machineOf(app.cwdOf(id));

        if (machine === undefined) {
            return json(response, 200, { machine: null });
        }

        return json(response, 200, { machine: { id: machine.id, name: machine.name, ...(await app.places.reach(machine.id)) } });
    }

    if (third === "submit" && method === "POST") {
        const body = await readJson<SubmitRequest>(request);

        if (typeof body.text !== "string" || typeof body.requestId !== "string") {
            throw new HttpError(400, "text and requestId are required");
        }

        if (body.attachments !== undefined && !Array.isArray(body.attachments)) {
            throw new HttpError(400, "attachments must be a list");
        }

        const attachments = (body.attachments ?? []).filter((file): file is Attachment => {
            // Only files this server stored for this conversation.
            return (
                typeof file?.path === "string" &&
                resolve(file.path).startsWith(app.workspace.uploadDirectory(id) + sep)
            );
        });

        return json(response, 200, await app.commands.submit(id, user, { ...body, attachments }));
    }

    if (third === "extension-commands" && fourth === undefined && method === "POST") {
        const body = await readJson<CommandRequest>(request);
        const gone = new AbortController();

        // The browser stopped waiting: so does this request. The run goes on, and a retry finds it.
        response.on("close", () => gone.abort());

        return json(response, 200, await app.extensionCommands.run(id, user, body, gone.signal));
    }

    if (third === "extension-commands" && parts[4] === "stop" && method === "POST") {
        await app.extensionCommands.stop(id, user, Number(fourth));

        return json(response, 200, { ok: true });
    }

    if (third === "chat" && method === "POST") {
        const body = await readJson<{
            text?: unknown;
            requestId?: unknown;
            quote?: { entryId?: unknown };
        }>(request);

        if (typeof body.text !== "string" || typeof body.requestId !== "string") {
            throw new HttpError(400, "text and requestId are required");
        }

        const quote =
            typeof body.quote === "object" && body.quote !== null
                ? { entryId: body.quote.entryId }
                : undefined;

        return json(
            response,
            200,
            await app.collab.postChat(id, user, {
                text: body.text,
                requestId: body.requestId,
                ...(quote === undefined ? {} : { quote }),
            }),
        );
    }

    if (third === "react" && method === "POST") {
        const body = await readJson<{ entryId?: unknown; emoji?: unknown }>(request);

        await app.collab.react(id, user, Number(body.entryId), String(body.emoji ?? ""));

        return json(response, 200, { ok: true });
    }

    if (third === "pin" && method === "POST") {
        return json(response, 200, await app.collab.pin(id, user, await readJson(request)));
    }

    if (third === "notes" && method === "POST") {
        const body = await readJson<{ text?: unknown; rev?: unknown }>(request);

        if (typeof body.text !== "string" || typeof body.rev !== "number") {
            throw new HttpError(400, "text and rev are required");
        }

        return json(response, 200, await app.collab.saveNotes(id, user, body.text, body.rev));
    }

    if (third === "turns" && method === "POST") {
        await app.collab.turns(id, user, await readJson(request));

        return json(response, 200, { ok: true });
    }

    if (third === "typing" && method === "POST") {
        const body = await readJson<{ where?: unknown }>(request);

        app.collab.setTyping(id, user, body.where);

        return json(response, 200, { ok: true });
    }

    // A person's Stop: the queue's messages are held until someone sends them (PP-567).
    if (third === "abort" && method === "POST") {
        await app.commands.abort(id, user, { hold: true });

        return json(response, 200, { ok: true });
    }

    // Send what waits in an idle session's queue: held by a Stop, or left by a failed run (PP-567).
    if (third === "send-held" && method === "POST") {
        await app.commands.sendHeld(id, user);

        return json(response, 200, { ok: true });
    }

    // A run waiting for its provider's limit tries now, rather than at its time.
    if (third === "limit" && fourth === "retry" && method === "POST") {
        return json(response, 200, { ok: await app.commands.retryLimit(id, user) });
    }

    // The account card of a wait: keep waiting, or move the request to the other account (PP-135).
    if (third === "limit" && fourth === "answer" && method === "POST") {
        await app.commands.answerLimit(id, user, await readJson<{ conversationId?: unknown; choice?: unknown; to?: unknown }>(request));

        return json(response, 200, { ok: true });
    }

    // A pasted key's card (PP-591): save it in Secrets under a name, or dismiss it.
    if (third === "pasted-key" && method === "POST") {
        return json(response, 200, await app.commands.answerPastedKey(id, user, await readJson<{ key?: unknown; action?: unknown; name?: unknown }>(request)));
    }

    // This session's retired subagents, newest first (PP-515): the subagents bar's Retired list.
    if (third === "retired-subagents" && method === "GET") {
        return json(response, 200, { retired: app.retiredSubagents(user, id) });
    }

    // Retire this session's idle subagents now (PP-515): their conversations are kept.
    if (third === "retire-subagents" && method === "POST") {
        return json(response, 200, { retired: (await app.retireSubagents(user, id)).map((each) => each.name) });
    }

    // A failed subagent dealt with: `at` says which failure the person saw.
    if (third === "dismiss" && method === "POST") {
        const body = await readJson<{ at?: unknown }>(request);

        return json(response, 200, await app.commands.dismissSubagent(id, user, body.at));
    }

    if (third === "withdraw" && method === "POST") {
        const body = await readJson<{ submissionId?: number }>(request);

        return json(response, 200, {
            result: await app.commands.withdraw(id, user, Number(body.submissionId)),
        });
    }

    // One's own queued message, taken back to change it (PP-344): its words and files, for the message box.
    if (third === "edit-queued" && method === "POST") {
        const body = await readJson<{ submissionId?: number }>(request);

        return json(response, 200, await app.commands.editQueued(id, user, Number(body.submissionId)));
    }

    if (third === "configure" && method === "POST") {
        await app.commands.configure(id, user, await readJson(request));

        return json(response, 200, { ok: true });
    }

    if (third === "reset" && method === "POST") {
        const body = await readJson<{ note?: unknown }>(request);

        await app.commands.reset(id, user, body.note);

        return json(response, 200, { ok: true });
    }

    if (third === "instructions" && method === "POST") {
        const body = await readJson<{ text?: unknown }>(request);

        await app.commands.setInstructions(id, user, body.text);

        return json(response, 200, { ok: true });
    }

    // A session's own system prompt (PP-560), the owner's: what it is, and the prompt it replaces.
    if (third === "system-prompt" && method === "GET") {
        return json(response, 200, await app.commands.systemPrompt(id, user));
    }

    // Set it ({ override: { mode, text }, from? }) or go back to Pi's own ({ override: null }, the copy kept); `from` the
    // saved prompt it is a copy of ({ id, version }, PP-661), or null. The text has no limit of its own: the body may be
    // as big as an upload.
    if (third === "system-prompt" && method === "POST") {
        const body = await readJson<{ override?: unknown; from?: unknown }>(request, MAX_UPLOAD);

        await app.commands.setSystemPrompt(id, user, body.override, body.from);

        return json(response, 200, { ok: true });
    }

    // Stop watching a GitHub Actions run (`extensions/ci-watch.ts`): its task sees it gone at its next look, and a report
    // of it still in the queue is withdrawn. `{ all: true }` stops every watch here (the CI list's Stop watching all).
    if (third === "ci-watch" && fourth === "stop" && method === "POST") {
        app.requireSteer(user);
        const body = await readJson<{ repo?: unknown; runId?: unknown; all?: unknown }>(request);

        if (body.all === true) {
            await app.commitAs(user, id, "steer", (tx) => stopWatches(tx, id, () => true));

            return json(response, 200, { ok: true });
        }

        if (typeof body.repo !== "string" || typeof body.runId !== "number") {
            throw new HttpError(400, "repo and runId, or all, are required");
        }

        const repo = body.repo;
        const runId = body.runId;

        await app.commitAs(user, id, "steer", (tx) => stopWatches(tx, id, (watch) => watch.repo === repo && watch.runId === runId));

        return json(response, 200, { ok: true });
    }

    // Delete an artifact with all its versions (PP-573): the viewer's and the Artifacts sheet's bin.
    if (third === "artifacts" && fourth !== undefined && method === "DELETE") {
        return json(response, 200, await app.commands.deleteArtifact(id, user, decodeURIComponent(fourth)));
    }

    // What was typed and picked in an interactive answer (`openui.ts`), by its key.
    if (third === "answer-state" && fourth !== undefined && method === "GET") {
        return json(response, 200, { state: await app.answerState(id, fourth, user) });
    }

    if (third === "answer-state" && fourth !== undefined && method === "PUT") {
        const body = await readJson<{ state?: unknown }>(request);

        await app.saveAnswerState(id, fourth, user, body.state);

        return json(response, 200, { ok: true });
    }

    // An interview's helpers on the session's model (`interview-helpers.ts`): more options, a review, asking about one.
    if (third === "interview-helpers" && fourth === undefined && method === "POST") {
        app.requireSteer(user);
        app.requireSee(user, id);
        const body = await readJson<{ callId?: unknown; action?: unknown; question?: unknown; option?: unknown; prompt?: unknown; review?: unknown }>(request);

        if (typeof body.callId !== "string" || typeof body.question !== "string") {
            throw new HttpError(400, "Say which interview and question");
        }

        const helpers = app.interviewHelpers;
        const check = app.checkFor(user, id, "steer");

        if (body.action === "more") {
            return json(response, 200, { interview: await helpers.moreOptions(id, body.callId, body.question, check) });
        }

        if (body.action === "review") {
            return json(response, 200, { review: await helpers.review(id, body.callId, body.question) });
        }

        if (body.action === "use-review") {
            return json(response, 200, { interview: await helpers.useReview(id, body.callId, body.question, body.review, check) });
        }

        if (body.action === "ask" && typeof body.option === "string" && typeof body.prompt === "string") {
            return json(response, 200, { interview: await helpers.ask(id, body.callId, body.question, body.option, body.prompt, check) });
        }

        throw new HttpError(400, "action is more, review, use-review, or ask (with option and prompt)");
    }

    // An interview Pi asked (`interviews.ts`): its questions and draft, and the person's answers as they go.
    if (third === "interviews" && fourth !== undefined && method === "GET") {
        return json(response, 200, await app.interview(id, parts.slice(3).join("/"), user));
    }

    if (third === "interviews" && fourth !== undefined && method === "POST") {
        const body = await readJson<{ draft?: unknown; action?: unknown }>(request);

        return json(response, 200, await app.answerInterview(id, parts.slice(3).join("/"), user, body));
    }

    // Voice (PP-185): the session's own voice mode (`{ mode: "chat" }`, or "inherit"), and starting a call in it.
    if (third === "voice" && fourth === undefined && method === "POST") {
        await app.setSessionVoiceMode(id, user, (await readJson<{ mode?: unknown }>(request)).mode);

        return json(response, 200, { ok: true });
    }

    if (third === "voice" && fourth === "call" && method === "POST") {
        return json(response, 200, await app.startVoiceCall(user, id));
    }

    if (third === "plan" && method === "POST") {
        const body = await readJson<{ on?: unknown; approve?: unknown }>(request);

        if (body.approve === true) {
            return json(response, 200, await app.commands.approvePlan(id, user));
        }

        await app.commands.setPlan(id, user, body.on);

        return json(response, 200, { ok: true });
    }

    if (third === "schedules" && fourth === undefined && method === "POST") {
        return json(response, 200, await app.commands.schedule(id, user, await readJson(request)));
    }

    // Pause or resume one (PP-574): `{ paused: true | false }`.
    if (third === "schedules" && fourth !== undefined && parts[4] === "pause" && method === "POST") {
        const body = await readJson<{ paused?: unknown }>(request);

        return json(response, 200, await app.commands.pauseSchedule(id, user, fourth, body.paused));
    }

    if (
        third === "schedules" &&
        fourth !== undefined &&
        parts[4] === "cancel" &&
        method === "POST"
    ) {
        await app.commands.cancelSchedule(id, user, fourth);

        return json(response, 200, { ok: true });
    }

    if (third === "goal" && method === "POST") {
        const body = await readJson<{ command?: unknown; clear?: unknown }>(request);

        if (body.clear === true) {
            await app.commands.clearGoal(id, user);
        } else {
            await app.commands.setGoal(id, user, body.command);
        }

        return json(response, 200, { ok: true });
    }

    if (third === "worktree" && method === "POST") {
        const body = await readJson<{ remove?: unknown; force?: unknown }>(request);

        if (body.remove !== true) {
            throw new HttpError(400, "Only removing a worktree is asked for here");
        }

        await app.commands.removeWorktree(id, user, body.force);

        return json(response, 200, { ok: true });
    }

    // Whether Pi trusts the session's project, which its own skills wait for; only the owner answers.
    if (third === "trust" && method === "GET") {
        return json(response, 200, app.projectTrust(id, user));
    }

    if (third === "trust" && method === "POST") {
        const body = await readJson<{ choice?: unknown }>(request);

        if (
            body.choice !== "trust" &&
            body.choice !== "trust-parent" &&
            body.choice !== "distrust"
        ) {
            throw new HttpError(400, "choice must be trust, trust-parent, or distrust");
        }

        return json(response, 200, app.setProjectTrust(id, user, body.choice));
    }

    if (third === "fork" && method === "POST") {
        return json(response, 200, await app.commands.fork(id, user, await readJson(request)));
    }

    // The whole history to its end, as a new session; a subagent's: "Make it a session" (PP-697).
    if (third === "fork-end" && method === "POST") {
        return json(response, 200, await app.commands.forkToEnd(id, user, await readJson(request)));
    }

    if (third === "resend" && method === "POST") {
        return json(response, 200, await app.commands.resend(id, user, await readJson(request)));
    }

    if (third === "compact" && method === "POST") {
        const body = await readJson<{ instructions?: unknown }>(request);

        if (
            body.instructions !== undefined &&
            body.instructions !== null &&
            typeof body.instructions !== "string"
        ) {
            throw new HttpError(400, "instructions must be text");
        }

        await app.commands.compact(
            id,
            user,
            (body.instructions as string | null | undefined)?.trim() || undefined,
        );

        return json(response, 200, { ok: true });
    }

    if (third === "image" && fourth !== undefined && method === "GET") {
        const image = await app.transcripts.entryImage(id, Number(fourth), Number(parts[4] ?? 0));

        if (image === undefined || !ENTRY_IMAGE_TYPES.has(image.mimeType)) {
            throw new HttpError(404, "No such image");
        }

        // Stored entries never change.
        return send(response, 200, image.data, image.mimeType, {
            "cache-control": "private, max-age=31536000, immutable",
        });
    }

    if (third === "file" && method === "GET") {
        const requested = url.searchParams.get("path") ?? "";

        if (requested.trim() === "") {
            throw new HttpError(400, "path is required");
        }

        // On a machine (`places.ts`): read there through its environment; it may change, so it is not cached.
        const remote = await app.workspace.remoteImage(user, id, requested);

        if (remote !== undefined) {
            return send(response, 200, remote.data, remote.type, { "cache-control": "private, no-store" });
        }

        return serveImage(request, response, app.workspace.conversationFile(user, id, requested));
    }

    // A video the session made or holds (PP-298), for the chat's player: ranges answered, here or on its machine.
    if (third === "video" && method === "GET") {
        const requested = url.searchParams.get("path") ?? "";

        if (requested.trim() === "") {
            throw new HttpError(400, "path is required");
        }

        const type = VIDEO_TYPES[extname(requested).toLowerCase()];

        if (type === undefined) {
            throw new HttpError(415, "Only mp4, webm, mov, m4a, wav and mp3 play here");
        }

        const remote = await app.workspace.remoteVideo(user, id, requested);

        if (remote !== undefined) {
            return serveVideo(request, response, type, remote.size, (start, end) => remote.read(start, end));
        }

        return serveLocalVideo(request, response, app.workspace.conversationFile(user, id, requested));
    }

    if (third === "entry" && fourth !== undefined && method === "GET") {
        const entry = await app.transcripts.fullEntry(id, Number(fourth));

        if (entry === undefined) {
            throw new HttpError(404, "No such entry");
        }

        return json(response, 200, entry);
    }

    if (third === "export" && method === "GET") {
        const { filename, markdown } = await app.transcripts.exportMarkdown(id, user);

        return send(response, 200, markdown, "text/markdown; charset=utf-8", {
            "content-disposition": `attachment; filename="${filename}"`,
        });
    }

    if (third === "changes" && fourth === undefined && method === "GET") {
        return json(response, 200, await app.workspace.changes(id, user));
    }

    if (third === "changes" && fourth === "diff" && method === "GET") {
        return send(
            response,
            200,
            await app.workspace.changeDiff(id, user, url.searchParams.get("path") ?? ""),
            "text/plain; charset=utf-8",
        );
    }

    // The folder's files for `@` mentions. A browser that has the newest list says so with `since` and gets only
    // that; a whole list goes compressed when the browser takes it so.
    if (third === "files" && method === "GET") {
        const listing = await app.workspace.fileList(id, user);

        if (url.searchParams.get("since") === listing.version) {
            return json(response, 200, { version: listing.version, same: true });
        }

        if (!/\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""))) {
            return send(response, 200, listing.json, "application/json");
        }

        return send(response, 200, await listing.gzipped(), "application/json", {
            "content-encoding": "gzip",
            vary: "accept-encoding",
        });
    }

    // What the session has of the owner's library (PP-466): its board, and each pinned item with the pin that gives it.
    if (third === "library" && fourth === undefined && method === "GET") {
        return json(response, 200, app.sessionLibrary(user, id));
    }

    // A library command as typed, `/name arguments`, filled in for the message box (PP-466).
    if (third === "library-command" && fourth === undefined && method === "POST") {
        const { text } = await readJson<{ text?: unknown }>(request);

        if (typeof text !== "string") {
            throw new HttpError(400, "text is the command as typed: /name arguments.");
        }

        const filled = app.libraryCommandText(user, id, text);

        if (filled === undefined) {
            throw new HttpError(404, "That is not a library command pinned to this session.");
        }

        return json(response, 200, { text: filled });
    }

    // `/better <prompt>` (PP-506): a read-only helper deepens it in the background; its rewrite comes to the message box.
    if (third === "better" && fourth === undefined && method === "POST") {
        const { text } = await readJson<{ text?: unknown }>(request);

        if (typeof text !== "string") {
            throw new HttpError(400, "text is the prompt to deepen, or nothing for the task in progress.");
        }

        await app.better.start(id, user, text);

        return json(response, 200, { ok: true });
    }

    if (third === "better" && fourth === "stop" && method === "POST") {
        await app.better.stop(id, user);

        return json(response, 200, { ok: true });
    }

    // Prompt templates and skills, for the message box's slash commands.
    if (third === "prompts" && method === "GET") {
        const templates = app.promptTemplates(id).map(({ name, description, argumentHint, library }) => ({
            name,
            description,
            ...(argumentHint === undefined ? {} : { argumentHint }),
            ...(library === true ? { library } : {}),
        }));
        const skills = app.skillCommands(id).map(({ name, description }) => ({
            name: `skill:${name}`,
            description,
            argumentHint: "[what to do]",
            skill: true,
        }));

        return json(response, 200, [...templates, ...skills]);
    }

    // A file to save on the device: as an attachment, by its name (the app saves it to Downloads, `MainActivity`).
    if (third === "download" && method === "GET") {
        const { name, data } = await app.workspace.downloadFile(id, user, url.searchParams.get("path") ?? "");

        response.writeHead(200, {
            "content-type": TYPES[extname(name).toLowerCase()] ?? "application/octet-stream",
            "content-length": data.length,
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            "cache-control": "no-store",
        });
        response.end(data);

        return;
    }

    if (third === "view" && method === "GET") {
        const requested = url.searchParams.get("path") ?? "";

        if (requested.trim() === "") {
            throw new HttpError(400, "path is required");
        }

        return json(response, 200, await app.workspace.viewFile(id, user, requested));
    }

    if (third === "changes" && fourth === "revert" && method === "POST") {
        const body = await readJson<{ path?: unknown }>(request);

        if (typeof body.path !== "string" || body.path === "") {
            throw new HttpError(400, "path is required");
        }

        await app.workspace.revertChange(id, user, body.path);

        return json(response, 200, { ok: true });
    }

    // `/review`'s sheet (PP-357): open pull requests, recent commits, review guidelines.
    if (third === "review-targets" && fourth === undefined && method === "GET") {
        return json(response, 200, await app.reviewTargets(id, user).catch((error: unknown) => {
            throw new HttpError(409, describe(error));
        }));
    }

    // Review's comments and checkpoints (PP-358).
    if (third === "review-loop") {
        const fail = (error: unknown) => {
            throw error instanceof HttpError ? error : new HttpError(409, describe(error));
        };

        if (fourth === undefined && method === "GET") {
            return json(response, 200, await app.reviewLoop(id, user, url.searchParams.get("since") === "1").catch(fail));
        }

        if (fourth === "diff" && method === "GET") {
            const text = await app
                .reviewLoopDiff(id, user, url.searchParams.get("base") ?? "", url.searchParams.get("current") ?? "", url.searchParams.get("path") ?? "")
                .catch(fail);

            return send(response, 200, text, "text/plain; charset=utf-8");
        }

        if (fourth === "comments" && method === "POST") {
            return json(response, 200, { comments: await app.reviewComment(id, user, { add: await readJson(request) }) });
        }

        if (fourth === "comments" && fifth !== undefined && method === "PUT") {
            const body = ((await readJson(request)) ?? {}) as { body?: unknown };

            return json(response, 200, { comments: await app.reviewComment(id, user, { id: fifth, body: typeof body.body === "string" ? body.body : null }) });
        }

        if (fourth === "comments" && fifth !== undefined && method === "DELETE") {
            return json(response, 200, { comments: await app.reviewComment(id, user, { id: fifth, body: null }) });
        }

        if (fourth === "send" && method === "POST") {
            return json(response, 200, await app.sendReview(id, user).catch(fail));
        }
    }

    if (third === "branches" && fourth === undefined && method === "GET") {
        return json(response, 200, await app.workspace.branches(id, user));
    }

    if (third === "branch" && fourth === undefined && method === "POST") {
        return json(
            response,
            200,
            await app.workspace.switchBranch(id, user, (await readJson(request)) ?? {}),
        );
    }

    if (third === "shell" && fourth === undefined && method === "POST") {
        return json(response, 200, await app.shell.start(id, user, await readJson(request)));
    }

    // A process tree the session's commands left running (PP-704): `{ key, confirm? }`, confirm for one on a machine.
    if (third === "processes" && fourth === "stop" && method === "POST") {
        return json(response, 200, await stopLeftProcess(app, user, id, (await readJson<{ key?: unknown; confirm?: unknown }>(request)) ?? {}));
    }

    if (third === "shell" && fourth !== undefined && parts[4] === "stop" && method === "POST") {
        await app.shell.stop(id, user, Number(fourth));

        return json(response, 200, { ok: true });
    }

    // The entries around one (PP-651): where a summary's e#id leads when the tab's transcript does not hold it.
    if (third === "around" && method === "GET") {
        const found = await app.transcripts.around(id, Number(url.searchParams.get("entry")));

        if (found === undefined) {
            throw new HttpError(404, "That message is not in this session's history.");
        }

        return json(response, 200, found);
    }

    if (third === "history" && method === "GET") {
        return json(
            response,
            200,
            await app.transcripts.history(
                id,
                Number(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER),
            ),
        );
    }

    // A file into the session's folder, from the Files panel: the body is the file.
    if (third === "put" && method === "POST") {
        if (Number(request.headers["content-length"] ?? 0) > MAX_UPLOAD) {
            throw new HttpError(413, "Files can be up to 50 MB");
        }

        const chunks: Buffer[] = [];
        let size = 0;

        for await (const chunk of request) {
            size += (chunk as Buffer).length;

            if (size > MAX_UPLOAD) {
                throw new HttpError(413, "Files can be up to 50 MB");
            }

            chunks.push(chunk as Buffer);
        }

        return json(
            response,
            200,
            await app.workspace.putFile(
                id,
                user,
                url.searchParams.get("dir") ?? ".",
                safeName(url.searchParams.get("name") ?? "upload"),
                Buffer.concat(chunks),
            ),
        );
    }

    if (third === "upload" && method === "POST") {
        app.requireSteer(user);

        if (Number(request.headers["content-length"] ?? 0) > MAX_UPLOAD) {
            throw new HttpError(413, "Files can be up to 50 MB");
        }

        await app.conversation(id);
        // The step check (PP-730): the file is made at once after it, as the body streams in.
        app.rightNow(user, id, "steer");
        const name = safeName(url.searchParams.get("name") ?? "upload");
        const directory = app.workspace.uploadDirectory(id);
        // Unique, and never written over: pasted images all arrive as image.png, often at once.
        const file = join(
            directory,
            `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}-${name}`,
        );
        let size = 0;

        request.on("data", (chunk: Buffer) => {
            size += chunk.length;

            if (size > MAX_UPLOAD) {
                request.destroy(new HttpError(413, "Files can be up to 50 MB"));
            }
        });

        try {
            await pipeline(request, createWriteStream(file, { mode: 0o600, flags: "wx" }));
        } catch (error) {
            // A cut-off or oversized upload leaves nothing behind (and a name already taken was never this upload's).
            // Cut off is the client's doing, not a server error.
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
                rmSync(file, { force: true });
            }

            if (error instanceof HttpError || request.complete) {
                throw error;
            }

            throw new HttpError(400, "The upload stopped before it finished");
        }

        const attachment: Attachment = {
            path: file,
            name,
            mime: uploadMime(name, request.headers["content-type"]),
            size,
        };

        // Made ready for the model while the person still writes: their message then goes at once (PP-347).
        prepareModelImage(file, attachment.mime, size);

        return json(response, 200, attachment);
    }

    throw new HttpError(404, "Unknown API route");
}
