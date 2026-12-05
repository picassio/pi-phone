/**
 * Measure the session search's index build (PP-588) on a copy of a real `pocket.sqlite`: how long it takes unpaced, how
 * big the index gets, the longest read of the storage and write of the index, the CPU it uses, and how fast searches
 * are once it is built. It reads the storage through Pi Durable's API, as the app does (never SQL on it), and opening the
 * storage moves an older copy to the current schema: run it on a copy, never on the phone's file or a backup.
 *
 *   node scripts/session-index-bench.ts <copy of pocket.sqlite> <index file to write> [batch]
 */
import { existsSync, rmSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Cursor, EntryId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ftsQuery, indexPace, type IndexTarget, SessionIndex, SessionIndexer, termsOf } from "../src/server/session-index.ts";

const [database, indexFile, batch] = process.argv.slice(2);

if (database === undefined || indexFile === undefined) {
    throw new Error("usage: node scripts/session-index-bench.ts <copy of pocket.sqlite> <index file to write> [batch]");
}

const context = BACKGROUND_CONTEXT;
const opening = performance.now();
const storage = await openNodeSqliteStorage(database);

console.log(`storage opened in ${((performance.now() - opening) / 1000).toFixed(1)} s`);

const targets: IndexTarget[] = [];
let cursor: Cursor | undefined;

do {
    const page = await storage.scanConversations({}, 256, cursor, context);

    for (const conversation of page.items) {
        targets.push({ id: Number(conversation.id), folder: "", start: 0, order: Number(conversation.id) });
    }

    cursor = page.next;
} while (cursor !== undefined);

const reads: number[] = [];

for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${indexFile}${suffix}`, { force: true });
}

indexPace.startMs = 1e9;
indexPace.batch = Number(batch ?? indexPace.batch);

const index = new SessionIndex(indexFile, (line) => console.log(line));
const indexer = new SessionIndexer(
    index,
    {
        conversations: () => targets,
        entries: async (id, after, limit) => {
            const started = performance.now();
            const page = await storage.scanEntries({ conversationId: id as unknown as ConversationId, minEntryId: (after + 1) as unknown as EntryId, order: "ascending" }, limit, undefined, context);

            reads.push(performance.now() - started);
            const last = page.items.at(-1);

            return { items: page.items.filter((entry) => Number(entry.conversationId) === id), last: last === undefined ? undefined : Number(last.id), more: page.next !== undefined && page.items.length >= limit };
        },
        authors: async () => ({}),
        busy: () => false,
    },
    (line) => console.log(line),
);

indexer.start();

const cpu = process.cpuUsage();
const began = performance.now();
let peak = 0;
const sampler = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
    const { done, total } = indexer.progress();

    if (process.env.BENCH_PROGRESS === "1") {
        console.log(`  ${done}/${total} conversations, ${indexer.stats.entries} entries, ${((performance.now() - began) / 1000).toFixed(0)} s`);
    }
}, 30_000);

await indexer.drain();

const wall = performance.now() - began;
const used = process.cpuUsage(cpu);
const tidying = performance.now();

index.tidy();

const tidyMs = performance.now() - tidying;

clearInterval(sampler);
peak = Math.max(peak, process.memoryUsage().rss);

const sorted = [...reads].sort((a, b) => a - b);
const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0;
const { stats } = indexer;

console.log(
    JSON.stringify(
        {
            conversations: targets.length,
            batch: indexPace.batch,
            batches: stats.batches,
            entries: stats.entries,
            rows: stats.rows,
            indexedTextMB: +(stats.textChars / 1e6).toFixed(1),
            wallS: +(wall / 1000).toFixed(1),
            cpuS: +((used.user + used.system) / 1e6).toFixed(1),
            readMsTotal: Math.round(stats.readMs),
            writeMsTotal: Math.round(stats.writeMs),
            longestReadMs: +stats.longestReadMs.toFixed(1),
            readP50Ms: +pct(50).toFixed(2),
            readP99Ms: +pct(99).toFixed(1),
            longestWriteMs: +stats.longestWriteMs.toFixed(1),
            slowReads: stats.slowReads,
            slowWrites: stats.slowWrites,
            slowOverMs: indexPace.readMs,
            tidyS: +(tidyMs / 1000).toFixed(1),
            indexMB: +(index.bytes() / 1e6).toFixed(1),
            peakRssMB: Math.round(peak / 1e6),
        },
        null,
        2,
    ),
);

// Searches on the built index.
for (const query of ["purge", "session_remove", "zerohop route53", '"database is locked"', "PP-588", "tiếng việt"]) {
    const fts = ftsQuery(termsOf(query))!;
    const started = performance.now();
    const hits = index.search({ fts, limit: 20 });

    console.log(`search ${JSON.stringify(query)}: ${hits.length} hits in ${(performance.now() - started).toFixed(1)} ms`);
}

await indexer.close();
await storage.close(context);
console.log(`index kept at ${indexFile} (${existsSync(indexFile)})`);
