// Scheduled messages of this session.
import { useState } from "preact/hooks";
import { actions, attempt, canSteer, closeSheet, store } from "../store.js";
import { formatWhen, html, Icon, Sheet, StateTag } from "../ui.js";
import { t, tn } from "../i18n.js";

/** Messages that go to Pi later or on repeat: set one up, see what is coming, cancel one. */
export function SchedulesSheet() {
    const { view, users, me } = store.state;
    const [when, setWhen] = useState("");
    const steer = canSteer();
    // Archiving cancels no schedule (PP-338): each one says the session is archived, as its reports land there.
    const archived = store.state.sessions.some((session) => session.id === store.state.conversationId && session.archived);
    const setBy = (id) =>
        id === undefined
            ? t("set by Pi")
            : id === me?.id
              ? t("set by you")
              : users.find((user) => user.id === id)?.name !== undefined
                ? t("set by {name}", { name: users.find((user) => user.id === id).name })
                : t("set by someone");
    const add = () =>
        attempt(async () => {
            await actions.schedule(when);
            setWhen("");
        });

    return html`<${Sheet} title=${t("Scheduled messages")} onClose=${closeSheet}>
        <p class="muted small">
            ${t("Pi gets these at their time, also when nobody is here, and the people in this session get a notification when it is done.")}
        </p>
        ${
            steer &&
            html`<div class="row">
                <input
                    placeholder=${t("in 2h check the deploy")}
                    value=${when}
                    onInput=${(event) => setWhen(event.currentTarget.value)}
                    onKeyDown=${(event) => event.key === "Enter" && add()}
                />
                <button class="button primary" disabled=${when.trim() === ""} onClick=${add}>
                    ${t("Add")}
                </button>
            </div>
            <p class="muted small">
                ${t("Start with when: in 30m, 7:00, tomorrow 9am, fri 17:30, every 2h, every weekday 8:00. Then what Pi gets.")}
            </p>`
        }
        ${view.schedules.length === 0 && html`<p class="muted">${t("Nothing is scheduled.")}</p>`}
        ${
            view.schedules.length > 0 &&
            html`<div class="sheet-list">
                ${view.schedules.map(
                    (schedule) => html`<div class="schedule" key=${schedule.id}>
                        <${Icon} name="clock" size=${16} />
                        <div class="grow">
                            <div>
                                <span>${schedule.text}</span>
                                ${
                                    archived &&
                                    html`<${StateTag}
                                        tone="warn"
                                        label=${t("Session archived")}
                                        title=${t("Archiving cancels no schedule: it still goes out here.")}
                                    />`
                                }
                            </div>
                            <div class="muted small">
                                ${schedule.repeat ? t("{repeat} · next {when}", { repeat: schedule.repeat, when: formatWhen(schedule.next) }) : formatWhen(schedule.next)} · ${setBy(schedule.by)}
                            </div>
                            ${
                                // Times skipped while its last message waited in the queue (PP-571).
                                schedule.skipped > 0 &&
                                html`<div class="muted small" data-part="schedule-skipped">
                                    ${tn(schedule.skipped, "Skipped {n} time: its last message still waited.", "Skipped {n} times: its last message still waited.")}
                                </div>`
                            }
                        </div>
                        ${
                            steer &&
                            html`<button
                                class="button small ghost"
                                onClick=${() => attempt(() => actions.cancelSchedule(schedule.id))}
                            >
                                ${t("Cancel")}
                            </button>`
                        }
                    </div>`,
                )}
            </div>`
        }
    <//>`;
}
