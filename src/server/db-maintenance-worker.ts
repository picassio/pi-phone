// A worker of its own for the database's maintenance and its estimates (`db-maintenance.ts`, PP-573): they hold the
// thread they run on for minutes with the phone's database, and the server must go on answering meanwhile (the
// starting screen at a start; Menu › Storage while it runs).
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { conversationBytes, liveBytes, type MaintenancePlan, ownedConversations, runMaintenance, slimImages } from "./db-maintenance.ts";

export type MaintenanceJob =
    | { job: "run"; dataDir: string; plan: MaintenancePlan }
    | { job: "estimate"; file: string }
    | { job: "sizes"; file: string; ids: number[] };

const job = workerData as MaintenanceJob;

try {
    if (job.job === "run") {
        const record = runMaintenance(job.dataDir, job.plan, { progress: (step) => parentPort!.postMessage({ step }) });

        parentPort!.postMessage({ result: record });
    } else {
        const database = new DatabaseSync(job.file, { readOnly: true, timeout: 5000 });

        try {
            if (job.job === "estimate") {
                const pages = (pragma: string) => Number((database.prepare(`PRAGMA ${pragma}`).get() as Record<string, unknown>)[pragma]);

                parentPort!.postMessage({
                    result: { live: liveBytes(database), free: pages("freelist_count") * pages("page_size"), slim: slimImages(database, { write: false }) },
                });
            } else {
                const owned = ownedConversations(database, job.ids);
                const bytes = conversationBytes(database, [...job.ids, ...Object.values(owned).flat()]);

                parentPort!.postMessage({
                    result: Object.fromEntries(job.ids.map((id) => [id, [id, ...(owned[id] ?? [])].reduce((sum, each) => sum + (bytes[each] ?? 0), 0)])),
                });
            }
        } finally {
            database.close();
        }
    }
} catch (error) {
    parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
