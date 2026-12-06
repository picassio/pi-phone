/**
 * Artifacts: HTML pages, Markdown documents, and SVG images the agent publishes for the user to open in the app.
 * Every call with the same id adds a version. The index and the bodies are durable documents committed together with
 * the call, so a replayed call finds the version it already wrote instead of writing another.
 */
import { arr, bool, obj, opt, str, union } from "@earendil-works/pi-schema";
import { literal } from "../tool-schema.ts";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { nextVersion } from "../artifact-delete.ts";
import { ArtifactBodyDoc, type ArtifactMeta, ArtifactsDoc, type ArtifactType } from "../docs.ts";
import type { PocketHost } from "../host.ts";
import { embedLocalImages, INLINE_MAX_BYTES, pageBytes } from "../inline-artifact.ts";
import { describeLayout } from "../layout-check.ts";
import { DEFAULT_WIDTHS } from "../screenshots.ts";

const MAX_BYTES = 2_000_000;
/** The artifact check's wait for each width (PP-421): past it the publish answers without that width's numbers. */
const CHECK_TIMEOUT_MS = 40_000;
/** Artifacts the check renders: those the phone lays out as a page. Markdown is text to read. */
const CHECKED: ReadonlySet<ArtifactType> = new Set(["html", "svg", "openui"]);
const HOOK_HEAD = 'Layout check (the hook "Check artifacts on publish", Settings › Hooks; screenshot shows the pictures):';
/**
 * An inline artifact is always rendered on publish (PP-255, as T3 Code's html_preview): at a phone's width when the hook
 * is off, for the height the chat's frame takes and what the page threw or logged as errors.
 */
const INLINE_HEAD = "Inline check (an inline artifact is rendered at 390 px on publish; screenshot shows the pictures):";

/**
 * The "Check artifacts on publish" hook (PP-421, Settings › Hooks): the version just published, rendered at the
 * screenshot widths as the screenshot tool renders it, each width a request of its own so one that is slow costs only
 * its own numbers. What the layout check found, in the screenshot tool's words, without the pictures; a width that
 * could not be rendered says why, and the publish stands. An inline artifact's page also says its height at each width,
 * the layout check's notes the errors it threw and logged.
 */
async function checkArtifact(
    host: PocketHost,
    conversation: string,
    id: string,
    version: number,
    timeoutMs: number,
    widths: readonly number[] = DEFAULT_WIDTHS,
    head = HOOK_HEAD,
    heights = false,
): Promise<string> {
    const base = host.serverBase();

    if (base === undefined) {
        return `${head} not run: this server has no address for the phone to render from.`;
    }

    const url = `${base}/a/${conversation}/${encodeURIComponent(id)}/${version}`;
    const results = await Promise.allSettled(widths.map((width) => host.render(url, { widths: [width], fullPage: true, timeoutMs })));
    const whys = results.map((result) => (result.status === "rejected" ? (result.reason instanceof Error ? result.reason.message : String(result.reason)) : undefined));

    // Every width failed alike (no phone renders now): said once.
    if (whys.every((why) => why !== undefined && why === whys[0])) {
        return `${head} not run. ${whys[0]} The artifact is published; look with screenshot once the phone renders.`;
    }

    const lines = results.map((result, index) => {
        const width = widths[index]!;

        if (result.status === "rejected") {
            const why = result.reason instanceof Error ? result.reason.message : String(result.reason);

            return `Layout check at ${width} px: not measured. ${why} The artifact is published; look with screenshot.`;
        }

        const layout = result.value[0]?.layout;
        const height = heights && layout?.contentHeight !== undefined ? `Height at ${width} px: ${layout.contentHeight} px (the chat's frame fits it).\n` : "";

        return height + (layout === undefined ? `Layout check at ${width} px: not measured (an older app).` : describeLayout(layout));
    });

    return `${head}\n${lines.join("\n")}`;
}

export function slugify(value: string): string {
    return value
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);
}

function applyEdits(
    content: string,
    edits: readonly { oldText: string; newText: string }[],
): string {
    let next = content;

    for (const [index, edit] of edits.entries()) {
        if (edit.oldText === "") {
            throw new Error(`Edit ${index + 1}: oldText is empty.`);
        }

        const first = next.indexOf(edit.oldText);

        if (first === -1) {
            throw new Error(`Edit ${index + 1}: oldText was not found in the latest version.`);
        }

        if (next.indexOf(edit.oldText, first + 1) !== -1) {
            throw new Error(
                `Edit ${index + 1}: oldText matches more than once; include more context.`,
            );
        }

        next = next.slice(0, first) + edit.newText + next.slice(first + edit.oldText.length);
    }

    return next;
}

const GUIDE = `Use artifact for what the user should see rendered, not read: interactive demos, games, charts, diagrams, formatted reports; not for plain answers or project files (write those).
- HTML runs in a sandboxed frame on the user's device (often a phone), with no way into this app: make it self-contained, responsive (viewport meta tag) and touch-friendly.
- Libraries from a CDN by full URL, such as https://esm.sh; for bare ES module imports (three.js addons import "three"), an import map: <script type="importmap">{"imports":{"three":"https://esm.sh/three@0.170.0","three/addons/":"https://esm.sh/three@0.170.0/examples/jsm/"}}</script>
- Show loading and error states in the page (window.onerror).
- Reuse the id for a new version; for small fixes, send edits.
- inline: true puts a small HTML page (a chart, a comparison, a mockup) in the chat above your reply, in the app's theme; long pages stay cards. Do not restate it. Inline: no page background or outer card, fluid width, fixed chart heights, no vh or height:100%; colors only as var() of shadcn/ui's theme variables (--background, --foreground, --primary, --muted-foreground, --border, --chart-1 to 6…) and --success, --warning. Local images by absolute path are embedded; 512 KB at most.
- The person can keep one as a page on their rail (app_action pages.keep, after a card). Its one way into the app: parent.postMessage({ type: "pi-compose", text }, "*") puts text in their message box (openui: @ToAssistant).`;

export default function createArtifacts(host: PocketHost) {
    const artifact = defineTool({
        name: "artifact",
        description:
            "Publish a viewable artifact (self-contained HTML page, Markdown document, SVG image, or an interactive answer in OpenUI Lang: call openui_guide first) that the user opens in the app's artifact viewer. " +
            "Calling again with the same id publishes a new version. Give either the full content or edits against the latest version.",
        parameters: obj({
            id: str({
                description:
                    "Stable kebab-case id, for example solar-system. Reuse it for new versions.",
            }),
            title: str({ description: "Short human-readable title." }),
            type: opt(union([literal("html"), literal("markdown"), literal("svg"), literal("openui")], {
                    description: "Default html, or the type of the existing artifact.",
                })),
            content: opt(str({ description: "The complete content of the new version." })),
            inline: opt(bool()),
            edits: opt(arr(obj({ oldText: str(), newText: str() }, { open: true }), {
                    description:
                        "Exact, unique replacements applied to the latest version instead of sending content.",
                })),
        }, { open: true }),
        // The commit below is idempotent per call, so a rerun after a crash is harmless.
        replay: "safe",
        execute: async (args, api, context) => {
            const id = slugify(args.id);

            if (id === "") {
                throw new Error("The id must contain letters or digits.");
            }

            const index = (await api.snapshot(ArtifactsDoc, api.conversationId, context)) ?? {
                items: {},
            };
            const previous = Object.hasOwn(index.items, id)
                ? (index.items[id] as ArtifactMeta)
                : undefined;
            // A replay of this very call, not another call of the same task (codemode makes several in one).
            const mine = (version: { taskId: unknown; callId?: string }) =>
                version.taskId === api.taskId && (version.callId ?? api.callId) === api.callId;
            const replayed = previous?.versions.find(mine);
            let version = replayed?.version;

            if (version === undefined) {
                let content: string;

                if (args.content !== undefined) {
                    content = args.content;
                } else if (args.edits !== undefined && args.edits.length > 0) {
                    const latest = previous?.versions.at(-1);

                    if (latest === undefined) {
                        throw new Error(`There is no artifact ${id} to edit yet; send content.`);
                    }

                    const body = await api.snapshot(
                        ArtifactBodyDoc,
                        api.conversationId,
                        `${id}@${latest.version}`,
                        context,
                    );

                    content = applyEdits(body?.content ?? "", args.edits);
                } else {
                    throw new Error("Give either content or edits.");
                }

                const type: ArtifactType = args.type ?? previous?.type ?? "html";
                // Inline (PP-255): as asked, else as its latest version was.
                const inline = args.inline ?? previous?.versions.at(-1)?.inline === true;

                if (inline) {
                    if (type !== "html") {
                        throw new Error(`Only an HTML artifact shows inline; this one is ${type}. Leave inline out, or publish HTML.`);
                    }

                    if (pageBytes(content) > INLINE_MAX_BYTES) {
                        throw new Error(`An inline artifact is at most ${INLINE_MAX_BYTES} bytes (embedded images not counted); this one is ${pageBytes(content)}. Make it smaller, or publish it as a card (inline: false).`);
                    }

                    content = (await embedLocalImages(content, host.envOf((await api.agent(context)).cwd ?? ""), context as never)).html;
                }

                if (Buffer.byteLength(content) > MAX_BYTES) {
                    throw new Error(`Artifacts are limited to ${MAX_BYTES} bytes${inline ? ", embedded images included" : ""}.`);
                }

                version = await api.commit(async (tx) => {
                    const doc = await tx.doc(ArtifactsDoc, api.conversationId);
                    const current = Object.hasOwn(doc.items, id) ? doc.items[id] : undefined;
                    const again = current?.versions.find(mine);

                    if (again !== undefined) {
                        return again.version;
                    }

                    // Past a deleted artifact's last version too (`artifact-delete.ts`): a number never names two pages.
                    const next = nextVersion(doc, id);
                    const record = {
                        version: next,
                        taskId: api.taskId,
                        callId: api.callId,
                        size: content.length,
                        createdAt: Date.now(),
                        ...(inline ? { inline: true as const } : {}),
                    };

                    if (current === undefined) {
                        doc.items[id] = { title: args.title, type, versions: [record] };
                    } else {
                        current.title = args.title;
                        current.type = type;
                        current.versions.push(record);
                    }

                    const body = await tx.doc(
                        ArtifactBodyDoc,
                        api.conversationId,
                        `${id}@${next}`,
                        { content },
                    );

                    if (body.content !== content) {
                        body.content = content;
                    }

                    return next;
                }, context);
            }

            const meta = (await api.snapshot(ArtifactsDoc, api.conversationId, context))?.items[id];
            const type = meta?.type;
            const inline = meta?.versions.find((each) => each.version === version)?.inline === true;
            const published = inline
                ? `Published "${args.title}" inline in the chat as artifact ${id}, version ${version}: the user sees it above your reply, so do not restate it.`
                : `Published "${args.title}" as artifact ${id}, version ${version}. The user opens it from the artifact card.`;
            const hook = host.hookOn("artifactCheck");
            // The hook (PP-421): the numbers come with the publish, so Pi cannot skip looking at them. An inline page is
            // always checked (PP-255), at the phone's width when the hook is off: its height and its errors.
            const checked =
                type === undefined || !CHECKED.has(type)
                    ? undefined
                    : hook
                      ? await checkArtifact(host, String(api.conversationId), id, version, CHECK_TIMEOUT_MS, DEFAULT_WIDTHS, HOOK_HEAD, inline)
                      : inline
                        ? await checkArtifact(host, String(api.conversationId), id, version, CHECK_TIMEOUT_MS, [DEFAULT_WIDTHS[0]!], INLINE_HEAD, true)
                        : undefined;

            return {
                output: [
                    {
                        type: "text",
                        text: checked === undefined ? published : `${published}\n\n${checked}`,
                    },
                ],
                details: { id, title: args.title, version, ...(inline ? { inline: true } : {}) },
            };
        },
    });

    return defineExtension({
        name: "pocket-artifacts",
        tools: [artifact],
        sections: [section("artifacts", () => GUIDE)],
    });
}
