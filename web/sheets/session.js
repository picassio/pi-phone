// A session's actions from its row in the session list, for touch screens, which cannot hover to show them.
import { t, tn } from "../i18n.js";
import { groupOf } from "../session-groups.js";
import { selectFromList, setArchived, setSettled, settledOf } from "../sessions.js";
import { canSteer, isUnread, openSheet, scoped, setUnread, store, closeSheet } from "../store.js";
import { isPinned, togglePin } from "../theme.js";
import { html, item, Sheet } from "../ui.js";

/**
 * What a finger held on a row offers: settle it (or bring it back), pin it, mark it unread (or read), archive it or bring it back, or select it to
 * act on more at once.
 */
export function SessionSheet({ id }) {
    const session = store.state.sessions.find((each) => each.id === id);
    const steer = canSteer();

    const then = (run) => () => {
        closeSheet();
        run();
    };

    const settled = settledOf(session);

    return html`<${Sheet} title=${session.title ?? "New session"} onClose=${closeSheet}>
        <div class="sheet-list">
        ${
            steer &&
            !session.archived &&
            item(
                settled ? "Un-settle" : "Settle",
                then(() => setSettled(id, !settled)),
                settled ? `settled: ${settled}` : "out of the active list",
            )
        }
        ${
            !session.archived &&
            item(
                isPinned(id) ? "Unpin from the top" : "Pin to the top",
                then(() => togglePin(id)),
                "this browser",
            )
        }
        ${
            !session.archived &&
            item(
                isUnread(id) ? "Mark read" : "Mark unread",
                then(() => setUnread(id, !isUnread(id))),
                "this browser",
            )
        }
        ${
            steer &&
            !scoped() &&
            !session.archived &&
            item("Move to group…", () => openSheet({ type: "session-move", ids: [id] }), groupOf(id)?.name ?? "not in a group")
        }
        ${
            steer &&
            item(
                session.archived ? "Unarchive" : "Archive",
                then(() => setArchived([id], !session.archived)),
            )
        }
        ${
            // For good (PP-573): the owner's, from the archive.
            store.state.me?.role === "owner" &&
            session.archived &&
            item("Remove for good…", () => openSheet({ type: "storage-remove", ids: [id] }), "its rows go at the next cleanup")
        }
        ${item(
            "Select",
            then(() => selectFromList(id)),
            "then tap others to add them",
        )}
        </div>
    <//>`;
}
