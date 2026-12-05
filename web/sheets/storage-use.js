// The phone's room (PP-587, src/server/media-sync.ts): in one line as Menu › Storage's hint, and each part of it at the
// top of Storage (PP-573's sheet): the database, the copies beside it, the pictures kept on the phone, the cache of
// machines' pictures, and the pictures that wait to go to their machines, with the push's progress.
import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n.js";
import { api, attempt } from "../store.js";
import { html, Loader } from "../ui.js";

/** Bytes as the Storage sheet writes them (1024-based, as `formatBytes`): MB under a gigabyte, GB from there. */
export function sizeOf(bytes) {
    const mb = bytes / 1024 ** 2;

    return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : mb >= 10 || mb === 0 ? `${Math.round(mb)} MB` : `${Math.max(0.1, mb).toFixed(1)} MB`;
}

const waiting = (use) => use.outbox.reduce((sum, each) => sum + each.bytes, 0);
const copies = (use) => use.copies.reduce((sum, each) => sum + each.bytes, 0);
const percent = (push) => (push.totalBytes > 0 ? Math.floor((push.doneBytes / push.totalBytes) * 100) : 0);

/** The phone's room, read now and again every few seconds while pictures go to a machine; again when `refresh` changes. */
export function useStorageUse(refresh) {
    const [use, setUse] = useState(null);

    useEffect(() => {
        let timer;
        let gone = false;
        const read = async () => {
            try {
                const next = await api("media/usage");

                if (!gone) {
                    setUse(next);
                    timer = setTimeout(read, next.push.running ? 3000 : 30000);
                }
            } catch {}
        };

        void read();

        return () => {
            gone = true;
            clearTimeout(timer);
        };
    }, [refresh]);

    return [use, setUse];
}

/** The menu row's hint: the database, the pictures, the cache, the copies, and the push while it runs. */
export function StorageUseHint() {
    const [use] = useStorageUse();

    if (!use) {
        return t("database, pictures, copies");
    }

    const parts = [
        t("database {size}", { size: sizeOf(use.database) }),
        t("pictures {size}", { size: sizeOf(use.media.bytes + waiting(use)) }),
        t("cache {size}", { size: sizeOf(use.cache.bytes) }),
        ...(use.copies.length > 0 ? [t("copies {size}", { size: sizeOf(copies(use)) })] : []),
    ];

    if (use.push.running) {
        parts.push(t("to machines {n}%", { n: percent(use.push) }));
    }

    return html`<span data-part="storage-use-hint">${parts.join(" · ")}</span>`;
}

/** A machine's waiting pictures, and why they wait when its last push failed. */
function problemNote(each, problem) {
    if (!problem) {
        return t("{n} pictures", { n: each.files });
    }

    return problem.error === "not connected"
        ? t("{n} pictures; the machine is not connected", { n: each.files })
        : t("{n} pictures; {error}", { n: each.files, error: problem.error });
}

function Row({ label, value, note, part }) {
    return html`<div class="provider" data-part=${part}>
        <div>
            <div>${label}</div>
            ${note && html`<div class="muted small">${note}</div>`}
        </div>
        <div class="muted">${value}</div>
    </div>`;
}

/** The parts of the phone's room, and what waits to go to machines: the top of Storage (PP-573). */
export function StorageUseList({ refresh }) {
    const [use, setUse] = useStorageUse(refresh);
    const [busy, setBusy] = useState(false);
    const push = () =>
        attempt(async () => {
            setBusy(true);

            try {
                setUse(await api("media/push", {}));
            } finally {
                setBusy(false);
            }
        });

    return html`<p class="muted small">${t("What pi-phone keeps on this phone. Pictures of sessions on a machine are kept on that machine; the phone keeps a small cache of the ones seen lately.")}</p>
        ${!use && html`<${Loader} label=${t("Loading")} />`}
        ${
            use &&
            html`<div class="sheet-list" data-part="storage-use">
                    <${Row} part="storage-media" label=${t("Pictures on this phone")} value=${sizeOf(use.media.bytes)} note=${t("{n} files, of sessions on this phone", { n: use.media.files })} />
                    <${Row}
                        part="storage-cache"
                        label=${t("Cache of machines' pictures")}
                        value=${sizeOf(use.cache.bytes)}
                        note=${t("{n} files, at most {limit}; the oldest go first", { n: use.cache.files, limit: sizeOf(use.cache.limit) })}
                    />
                    ${use.copies.map((copy) => html`<${Row} part="storage-copy" label=${t("Safety copy")} value=${sizeOf(copy.bytes)} note=${copy.name} />`)}
                </div>
                ${
                    use.outbox.length > 0 &&
                    html`<div class="label">${t("Waiting to go to their machines")}</div>
                        <div class="sheet-list" data-part="storage-outbox">
                            ${use.outbox.map(
                                (each) => html`<${Row}
                                    part="storage-outbox-machine"
                                    label=${each.name}
                                    value=${sizeOf(each.bytes)}
                                    note=${problemNote(each, use.push.problems[each.machine])}
                                />`,
                            )}
                        </div>
                        <p class="muted small" data-part="storage-push">
                            ${use.push.running
                                ? t("Sending: {done} of {total} pictures ({n}%)", { done: use.push.done, total: use.push.total, n: percent(use.push) })
                                : t("They go when their machine answers, and are kept on this phone until then.")}
                        </p>
                        <button class="button small" disabled=${busy || use.push.running} onClick=${push}>${t("Send now")}</button>`
                }`
        }`;
}
