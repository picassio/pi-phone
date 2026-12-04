// A worker of its own for the long steps of an upgrade (`storage-upgrade.ts`, PP-562): SQLite's check of the safety
// copy and Pi Durable's migration hold the thread they run on, for minutes with the phone's 9.6 GB database (the check
// took 126 s on the devbox), and the server must go on answering the app's starting screen meanwhile.
import { parentPort, workerData } from "node:worker_threads";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { copyFault, type UpgradeJob } from "./storage-upgrade.ts";

const job = workerData as UpgradeJob;

try {
    if (job.job === "check") {
        parentPort!.postMessage({ fault: copyFault(job.file, job.version) });
    } else {
        // Pi Durable migrates as it opens, in one transaction; the server opens it again after, with nothing left to do.
        const storage = await openNodeSqliteStorage(job.file);

        await storage.close(BACKGROUND_CONTEXT);
        parentPort!.postMessage({});
    }
} catch (error) {
    parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
