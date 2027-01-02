// The open sheet: which component shows it. The sheets themselves are in web/sheets/, and one beside its feature
// (chat.js).
import { ChatSheet } from "./chat.js";
import { ExtensionSheet, onExtensionsGone } from "./extension-ui.js";
import { AppearanceSheet } from "./sheets/appearance.js";
import { BranchPicker } from "./sheets/branch.js";
import { ReviewSheet } from "./sheets/review.js";
import { ExtensionsSheet } from "./sheets/extensions.js";
import { FileSheet } from "./sheets/file.js";
import { FindSheet } from "./sheets/find.js";
import { PiSessionSheet, PiSessionsSheet, piSessionsAvailable } from "./sheets/pi-sessions.js";
import { GitHubSheet } from "./sheets/github.js";
import { MachinesSheet } from "./sheets/machines.js";
import { SshKeysSheet } from "./sheets/ssh-keys.js";
import { SecretsSheet } from "./sheets/secrets.js";
import { McpSheet } from "./sheets/mcp.js";
import { InterviewSheet } from "./sheets/interview.js";
import { WebAccessSheet } from "./sheets/web-access.js";
import { DesignSystemSheet } from "./sheets/design-system.js";
import { ImagesSheet } from "./sheets/images.js";
import { VideosSheet } from "./sheets/videos.js";
import { AudioSheet } from "./sheets/audio.js";
import { HooksSheet } from "./sheets/hooks.js";
import { AccessSheet } from "./sheets/access.js";
import { DictationSheet } from "./sheets/dictation.js";
import { SchedulesSheet } from "./sheets/schedules.js";
import { TerminalSheet } from "./terminal.js";
import { PiHandoffSheet } from "./sheets/pi-handoff.js";
import { ForwardsSheet } from "./sheets/forwards.js";
import { PhoneSheet } from "./sheets/phone.js";
import { PhoneControlSheet } from "./sheets/phone-control.js";
import { ComputerControlSheet } from "./sheets/computer-control.js";
import { AssistantSheet } from "./sheets/assistant.js";
import { VoiceSheet } from "./sheets/voice.js";
import { NotificationsSheet } from "./sheets/notifications.js";
import { SendLimitSheet } from "./sheets/send-limit.js";
import { SystemPromptSheet } from "./sheets/system-prompt.js";
import { SystemPromptsSheet } from "./sheets/system-prompts.js";
import { BrowserSheet } from "./sheets/browser.js";
import { UpdateSheet } from "./sheets/update.js";
import { CwdSheet } from "./sheets/folder.js";
import { MenuSheet, PlacesSheet } from "./sheets/menu.js";
import { MessageSheet } from "./sheets/message.js";
import { AroundSheet } from "./sheets/around.js";
import { SubagentSettingsSheet } from "./sheets/subagent-settings.js";
import { ReportsSheet } from "./sheets/reports.js";
import { ModelPicker } from "./sheets/model.js";
import { InviteSheet, MyPhoto, PeopleSheet } from "./sheets/people.js";
import { AuthDialog, ProvidersSheet } from "./sheets/providers.js";
import { RunningSheet } from "./sheets/running.js";
import { SessionSheet } from "./sheets/session.js";
import { CompactSheet } from "./sheets/compact.js";
import { GroupSheet, MoveSheet } from "./sheets/session-groups.js";
import { ShortcutsSheet } from "./sheets/shortcuts.js";
import { SpendSheet } from "./sheets/spend.js";
import { RemoveSessionsSheet, StorageSheet } from "./sheets/storage.js";
import { TextSheet } from "./sheets/text.js";
import { ArtifactsSheet, ArtifactViewer, ImageViewer } from "./sheets/viewers.js";
import { AllArtifactsSheet } from "./sheets/all-artifacts.js";
import { PagesSheet } from "./sheets/pages.js";
import { LibrarySessionSheet } from "./library.js";
import { WorktreeSheet } from "./sheets/worktree.js";
import { TrustSheet } from "./trust.js";
import { addLayer, goBack, removeLayer } from "./back.js";
import { actions, api, navigate, notify, signOut, store } from "./store.js";
import { Boundary, html, Icon, SheetBack, SheetInfo, usePresence } from "./ui.js";
import { t } from "./i18n.js";

// ─── Back ─────────────────────────────────────────────────────────────────────────

/** What tells sheets apart: the same one changing (its query, say) stays one step back. */
const sheetKey = (sheet) => `${sheet.type}:${sheet.entryId ?? sheet.id ?? ""}`;

/**
 * The sheets opened one from another, oldest first (the menu, then the model picker it opened): each is a step back,
 * so back from one shows the sheet before it. `{ key, sheet, layer }`.
 */
const trail = [];
/** The conversation the trail's sheets were opened in: another one (a notice's link, with its sheet) starts afresh. */
let trailIn = store.state.conversationId;

store.subscribe(({ sheet, conversationId }) => {
    if (!sheet || conversationId !== trailIn) {
        trailIn = conversationId;

        for (const step of trail.splice(0)) {
            removeLayer(step.layer);
        }
    }

    if (!sheet) {
        return;
    }

    const key = sheetKey(sheet);
    const at = trail.findIndex((step) => step.key === key);

    // The same sheet, or one opened before it, shown again: the steps after it are gone.
    if (at !== -1) {
        for (const step of trail.splice(at + 1)) {
            removeLayer(step.layer);
        }

        trail[at].sheet = sheet;

        return;
    }

    const step = { key, sheet, layer: null };

    step.layer = addLayer(() => {
        const index = trail.indexOf(step);

        if (index !== -1) {
            trail.splice(index);
        }

        store.set({ sheet: trail.at(-1)?.sheet ?? null });
    });
    trail.push(step);
});

// A module turned off: its sheets under the one open come out of the trail, with their steps back, so back never shows
// one of a module that is gone. Its sheet that is open closes (`extension-ui.js`), and the whole trail with it.
onExtensionsGone((gone) => {
    const went = trail.filter((each) => each.sheet.type === "ext" && gone(each.sheet.module));

    for (const step of went) {
        trail.splice(trail.indexOf(step), 1);
        removeLayer(step.layer);
    }
});

// ─── Focus ────────────────────────────────────────────────────────────────────────

/** What had focus when a sheet opened over the app: it has it again when the last sheet closes. */
let opener = null;
/** What last had focus outside the sheets and the launcher: a sheet the launcher opens goes back there. */
let lastFocus = null;

addEventListener("focusin", (event) => {
    if (!event.target.closest?.(".sheet-host, .launcher-overlay")) {
        lastFocus = event.target;
    }
});

store.subscribe(({ sheet, launcher }) => {
    if (sheet && !opener) {
        const active = document.activeElement;

        opener = active?.closest(".launcher-overlay") ? lastFocus : active;
    } else if (!sheet && opener) {
        const back = opener;
        const active = document.activeElement;

        opener = null;

        // Unless something else took focus meanwhile (a session the sheet opened), or a phone's keyboard would pop up.
        if (
            (active === null || active === document.body || active.closest(".sheet-host")) &&
            !launcher &&
            back.isConnected &&
            !back.closest(".sheet-host") &&
            !(
                matchMedia("(pointer: coarse)").matches &&
                back.matches("input, textarea, [contenteditable]")
            )
        ) {
            back.focus({ preventScroll: true });
        }
    }
});

/**
 * The open sheet, if any. A sheet that closes stays a moment longer, marked as leaving, so it can animate out; one sheet
 * replacing another swaps at once.
 */
export function Sheets() {
    const [sheet, leaving] = usePresence(store.state.sheet, 200);
    const auth = store.state.auth && sheet?.type !== "providers" ? html`<${AuthDialog} />` : null;

    if (!sheet) {
        return auth;
    }

    const key = `${sheet.type}:${sheet.entryId ?? sheet.id ?? sheet.pipId ?? ""}`;

    return html`<div class=${`sheet-host ${leaving ? "leaving" : ""}`} inert=${leaving}>
        <${SheetBack.Provider} value=${trail.length > 1 ? goBack : null}>
            <${SheetInfo.Provider} value=${{ type: sheet.type, closing: Boolean(leaving) }}>
                <${Boundary} key=${key} reset=${sheet}>${sheetBody(sheet)}<//>
            <//>
        <//>
    </div>
    ${auth}`;
}

function sheetBody(sheet) {
    const { view, me } = store.state;
    let body = null;

    switch (sheet.type) {
        case "appearance":
            body = html`<${AppearanceSheet} />`;
            break;
        case "shortcuts":
            body = html`<${ShortcutsSheet} />`;
            break;
        case "model":
            body = html`<${ModelPicker} />`;
            break;
        case "branch":
            body = view.conversation ? html`<${BranchPicker} />` : null;
            break;
        case "review":
            body = view.conversation ? html`<${ReviewSheet} />` : null;
            break;
        case "cwd":
            body = html`<${CwdSheet} mode=${sheet.mode} start=${sheet.start} title=${sheet.title} />`;
            break;
        case "artifacts":
            body = html`<${ArtifactsSheet} />`;
            break;
        // Every artifact in every session (PP-349).
        case "all-artifacts":
            body = html`<${AllArtifactsSheet} />`;
            break;
        // Settings › Pages: artifacts kept as pages on the rail (PP-370).
        case "pages":
            body = html`<${PagesSheet} />`;
            break;
        case "viewer":
            body = view.conversation
                ? html`<${ArtifactViewer} id=${sheet.id} version=${sheet.version} />`
                : null;
            break;
        case "providers":
            body = html`<${ProvidersSheet} />`;
            break;
        case "machines":
            body = html`<${MachinesSheet} />`;
            break;
        case "ssh-keys":
            body = html`<${SshKeysSheet} />`;
            break;
        case "interview":
            body = html`<${InterviewSheet} key=${sheet.callId} conversationId=${sheet.conversationId} callId=${sheet.callId} />`;
            break;
        case "dictation":
            body = html`<${DictationSheet} />`;
            break;
        case "access":
            body = html`<${AccessSheet} />`;
            break;
        case "web-access":
            body = html`<${WebAccessSheet} />`;
            break;
        case "design-system":
            body = html`<${DesignSystemSheet} />`;
            break;
        case "images":
            body = store.state.me?.role === "owner" ? html`<${ImagesSheet} />` : null;
            break;
        case "videos":
            body = store.state.me?.role === "owner" ? html`<${VideosSheet} />` : null;
            break;
        case "hooks":
            body = store.state.me?.role === "owner" ? html`<${HooksSheet} />` : null;
            break;
        case "audio":
            body = store.state.me?.role === "owner" ? html`<${AudioSheet} />` : null;
            break;
        // The subagents' model and thinking (PP-281): every session's, or this session's own.
        case "subagent-settings":
            body = store.state.me?.role === "owner" ? html`<${SubagentSettingsSheet} own=${sheet.own === true} />` : null;
            break;
        // How CI reports and async interview answers reach Pi while it works (PP-761): the owner's.
        case "reports":
            body = store.state.me?.role === "owner" ? html`<${ReportsSheet} />` : null;
            break;
        case "secrets":
            body = html`<${SecretsSheet} />`;
            break;
        // Settings › MCP servers (PP-528): the owner's.
        case "mcp-servers":
            body = store.state.me?.role === "owner" ? html`<${McpSheet} />` : null;
            break;
        case "github":
            body = html`<${GitHubSheet} />`;
            break;
        case "extensions":
            body = html`<${ExtensionsSheet} />`;
            break;
        case "ext":
            body = html`<${ExtensionSheet} sheet=${sheet} />`;
            break;
        // A shell, full screen (terminal.js): the owner's, as it reaches everything.
        case "terminal":
            body = store.state.me?.role === "owner" ? html`<${TerminalSheet} key=${sheet.place} place=${sheet.place} run=${sheet.run} />` : null;
            break;
        // A session's own skills and commands from the library (PP-467): the owner's.
        case "library-session":
            body = store.state.me?.role === "owner" ? html`<${LibrarySessionSheet} id=${sheet.id ?? store.state.conversationId} />` : null;
            break;
        case "send-limit":
            body = html`<${SendLimitSheet} />`;
            break;
        // A session's own system prompt (PP-560): the owner's.
        case "system-prompt":
            body = view.conversation && store.state.me?.role === "owner" ? html`<${SystemPromptSheet} />` : null;
            break;
        // Settings › System prompts, the owner's saved ones (PP-661).
        case "system-prompts":
            body = store.state.me?.role === "owner" ? html`<${SystemPromptsSheet} />` : null;
            break;
        case "update":
            body = html`<${UpdateSheet} offer=${sheet.offer} />`;
            break;
        case "browser":
            body = store.state.me?.role === "owner" ? html`<${BrowserSheet} />` : null;
            break;
        case "phone":
            body = html`<${PhoneSheet} />`;
            break;
        case "phone-control":
            body = html`<${PhoneControlSheet} />`;
            break;
        case "computer-control":
            body = store.state.me?.role === "owner" ? html`<${ComputerControlSheet} />` : null;
            break;
        case "assistant":
            body = store.state.me?.role === "owner" ? html`<${AssistantSheet} />` : null;
            break;
        case "voice":
            body = store.state.me?.role === "owner" ? html`<${VoiceSheet} />` : null;
            break;
        case "notifications":
            body = store.state.me?.role === "owner" ? html`<${NotificationsSheet} />` : null;
            break;
        case "forwards":
            body = html`<${ForwardsSheet} machineId=${sheet.machineId} />`;
            break;
        case "pi-handoff":
            body = html`<${PiHandoffSheet} />`;
            break;
        case "image":
            body = html`<${ImageViewer} src=${sheet.src} alt=${sheet.alt} />`;
            break;
        case "invite":
            body = html`<${InviteSheet} session=${sheet.session ?? null} />`;
            break;
        case "people":
            body = html`<${PeopleSheet} />`;
            break;
        case "menu":
            body = html`<${MenuSheet} places=${!sheet.fromPlaces} />`;
            break;
        case "session":
            body = store.state.sessions.some((each) => each.id === sheet.id)
                ? html`<${SessionSheet} id=${sheet.id} />`
                : null;
            break;
        // Folder groups (PP-76): moving sessions to one, and a group's menu.
        case "session-move":
            body = html`<${MoveSheet} ids=${sheet.ids} />`;
            break;
        case "session-group":
            body = store.state.sessionGroups.groups.some((each) => each.id === sheet.id) ? html`<${GroupSheet} key=${sheet.id} id=${sheet.id} />` : null;
            break;
        case "places":
            body = view.conversation ? html`<${PlacesSheet} />` : null;
            break;
        case "chat":
            body = view.conversation ? html`<${ChatSheet} />` : null;
            break;
        case "rename":
            body = html`<${TextSheet}
                title=${t("Rename")}
                label=${t("Session title")}
                initial=${view.conversation?.title ?? ""}
                submit=${(value) => actions.updateSession(view.conversation.id, { title: value })}
            />`;
            break;
        case "worktree":
            body = html`<${WorktreeSheet} />`;
            break;
        case "trust":
            body = view.conversation ? html`<${TrustSheet} />` : null;
            break;
        case "pi-sessions":
            body = piSessionsAvailable() ? html`<${PiSessionsSheet} />` : null;
            break;
        case "pi-session":
            body = piSessionsAvailable()
                ? html`<${PiSessionSheet} key=${sheet.id} path=${sheet.id} model=${sheet.model} />`
                : null;
            break;
        case "file":
            // Another session's file (PP-742, a card's on the Grid) needs no session open here.
            body =
                view.conversation || sheet.conversationId !== undefined
                    ? html`<${FileSheet} key=${`${sheet.conversationId ?? ""}:${sheet.id}`} path=${sheet.id} line=${sheet.line} refresh=${sheet.n} conversationId=${sheet.conversationId} />`
                    : null;
            break;
        case "find":
            body = view.conversation
                ? html`<${FindSheet} key=${view.conversation.id} initial=${sheet.query ?? ""} />`
                : null;
            break;
        // Menu › Storage (PP-573): the owner's.
        case "storage":
            body = store.state.me?.role === "owner" ? html`<${StorageSheet} />` : null;
            break;
        case "storage-remove":
            body = store.state.me?.role === "owner" ? html`<${RemoveSessionsSheet} key=${(sheet.ids ?? []).join(",")} ids=${sheet.ids} />` : null;
            break;
        case "spend":
            body = html`<${SpendSheet} />`;
            break;
        case "schedules":
            body = view.conversation ? html`<${SchedulesSheet} />` : null;
            break;
        case "running":
            body = html`<${RunningSheet} />`;
            break;
        case "message":
            body = view.conversation
                ? html`<${MessageSheet} key=${sheet.entryId} entryId=${sheet.entryId} />`
                : null;
            break;
        // A summary's e#id beyond the history a jump joins (PP-651): the messages around it.
        case "around":
            body = view.conversation ? html`<${AroundSheet} key=${sheet.entryId} entryId=${sheet.entryId} />` : null;
            break;
        case "reset":
            body = html`<${TextSheet}
                title=${t("New context")}
                hint=${t("Pi starts fresh: it no longer sees the messages so far, though everyone here still does.")}
                label=${t("Handoff note (optional)")}
                placeholder=${t("e.g. We fixed the login bug; next is the signup form.")}
                multiline=${true}
                button=${t("Start a new context")}
                submit=${(value) => actions.reset(value)}
            />`;
            break;
        // A subagent made a session of its own (PP-697): its whole history, to its end; the subagent stays as it is.
        case "split-subagent":
            body =
                view.conversation?.kind === "subagent"
                    ? html`<${TextSheet}
                          title=${t("Make it a session")}
                          hint=${t("A new session with this subagent's whole history, in its folder, on its model, with its tools. It no longer reports to the session it worked for; the subagent stays as it is. Not while it works: wait, or stop it.")}
                          label=${t("Title")}
                          initial=${`${store.state.sessions.find((each) => each.id === view.conversation.parent)?.title ?? t("New session")} · ${view.conversation.subagentName ?? view.conversation.title}`}
                          button=${t("Make it a session")}
                          submit=${async (value) => {
                              const made = await actions.forkEnd(value);

                              navigate(made.id);
                              notify("info", t("Opened the new session. The subagent is unchanged."));
                          }}
                      />`
                    : null;
            break;
        case "instructions":
            body = html`<${TextSheet}
                title=${t("Instructions for Pi")}
                hint=${t("Pi gets these with every message in this session, after its own instructions. Everyone here can see them. Leave empty for none.")}
                label=${t("Instructions")}
                initial=${view.agent?.instructions ?? ""}
                placeholder=${t("e.g. Use pnpm, not npm. Ask before adding dependencies.")}
                multiline=${true}
                submit=${(value) => actions.setInstructions(value)}
            />`;
            break;
        // Compact now, and when the session compacts by itself (PP-78).
        case "compact":
            body = html`<${CompactSheet} />`;
            break;
        case "name":
            body = html`<${TextSheet}
                title=${t("Your name")}
                label=${t("Shown on your messages to others")}
                initial=${me?.name ?? ""}
                header=${html`<${MyPhoto} />`}
                footer=${html`<button class="button ghost wide sheet-footer signout" onClick=${signOut}>
                    <${Icon} name="logout" size=${16} /> ${t("Sign out")}
                </button>`}
                submit=${async (value) => {
                    await api("me", { name: value });
                    const hello = await api("me");

                    store.set({ me: hello.user, users: hello.users });
                }}
            />`;
            break;
    }

    return body;
}
