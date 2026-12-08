// The wiki (`Para`) in a Node of its own, beside an HTTP server whose `GET /` answers at once (PP-615): wiki-worker.test.ts
// asks it every 50 ms while the wiki opens, refreshes and searches a large wiki in the home given, so a wiki that holds
// the event loop shows as a slow answer. Prints `{"port"}` when it listens, then `{"steps"}` (each step's ms, and the
// process's RSS after it, and its most) when done.
import "../../src/server/para-env.ts";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
// pi-para's modules loaded before the clock starts: loading code is not what is measured.
import "pi-para/store";
import "pi-para/scheduler";
import "pi-para/config";
import "pi-para/wiki";
import { Para } from "../../src/server/para.ts";

const home = process.argv[2]!;
const changed = Number(process.argv[3] ?? 0);
const para = new Para({
    home,
    apiKey: async () => undefined,
    models: () => [],
    remote: () => undefined,
    spent: () => {},
    log: (message) => process.stderr.write(`wiki-loop: ${message}\n`),
    rerankModel: () => null,
    jevModels: async () => [],
    fetch,
});
const server = createServer((_request, response) => response.end("ok"));

// The test's connections are kept for the whole run: one closed by the server as it is reused would fail its request.
server.keepAliveTimeout = 600_000;

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
process.stdout.write(`${JSON.stringify({ port: (server.address() as { port: number }).port, rss: process.memoryUsage().rss })}\n`);
await sleep(500);
const steps: { name: string; ms: number; rss: number }[] = [];
const step = async (name: string, work: () => Promise<unknown>) => {
    const start = performance.now();

    await work();
    steps.push({ name, ms: Math.round(performance.now() - start), rss: process.memoryUsage().rss });
};

await step("open", () => para.ready());
// A refresh: some pages changed on disk, then the index is brought up to them, as after a capture or a sync.
const { wikiDir, store } = await para.open();

for (let index = 0; index < changed; index++) {
    const file = join(wikiDir, "resources", `page-${index}.md`);

    await writeFile(file, `${await readFile(file, "utf8")}\nChanged once more: ${index}.\n`);
}

await step("refresh", () => store.update());
await step("status", () => para.status());
await step("keywords", () => para.searchKeywords("lorem quartz"));
await step("search", () => para.search("quartz harbour lantern"));
// wiki_query as Pi calls it, Jev off: pi-para's own query, in the session's scope.
await step("wiki_query", () => para.query({ query: "quartz harbour lantern", limit: 10 }, home, true));
await step("tree", () => para.tree());
await step("close", () => para.close());
process.stdout.write(`${JSON.stringify({ steps, maxRss: process.resourceUsage().maxRSS * 1024 })}\n`);
// The test stops asking once it reads the steps: the answers it waits for still come.
await sleep(300);
server.close();
server.closeAllConnections();
