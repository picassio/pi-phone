// The wiki's store in a worker thread (PP-615): qmd's SQLite (its index, refresh, embedding checks and searches) runs
// off the server's main thread, so a large wiki never holds the event loop. On the phone it held it for about 460 s in
// 9 hours (PP-612's slow-call lines).
import "../src/server/para-env.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { SLOW_CALLS } from "../src/server/slow-calls-shared.ts";
import { WIKI_THREAD, WikiThread } from "../src/server/wiki-thread.ts";

// About 8 MB in 1,000 pages: on the devbox, opening it took about 4 s of qmd's SQL on the main thread before PP-615.
const PAGES = Number(process.env.WIKI_LOOP_PAGES ?? 1000);
const WORDS = Number(process.env.WIKI_LOOP_WORDS ?? 1000);
const CHANGED = Number(process.env.WIKI_LOOP_CHANGED ?? 200);

/** Words to write pages of: a few common ones (every page has them) and many rare ones. */
const vocabulary = Array.from({ length: 5000 }, (_, index) => `w${index.toString(36)}x${((index * 7919) % 997).toString(36)}`);
const common = ["lorem", "quartz", "harbour", "lantern", "deploy", "socket", "wiki", "phone"];

/** A large wiki: `PAGES` pages of about `WORDS` words each, made as pi-para writes them (its frontmatter). */
function makeWiki(home: string, pages = PAGES): void {
    const wikiDir = join(home, ".pi", "wiki");
    let seed = 1;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);

    for (const category of ["projects", "areas", "resources", "archives", "raw"]) {
        mkdirSync(join(wikiDir, category), { recursive: true });
    }

    for (let index = 0; index < pages; index++) {
        const words: string[] = [];

        for (let word = 0; word < WORDS; word++) {
            words.push(word % 50 === 0 ? common[next() % common.length]! : vocabulary[next() % vocabulary.length]!);

            if (word % 15 === 14) {
                words.push(".\n");
            }
        }

        writeFileSync(
            join(wikiDir, "resources", `page-${index}.md`),
            [
                "---",
                `title: Synthetic page ${index}`,
                "para: resources",
                "scope:",
                "  - global",
                "tags:",
                "  - synthetic",
                "created: 2026-12-01",
                "updated: 2026-12-01",
                "---",
                "",
                `# Synthetic page ${index}`,
                "",
                "## Key facts",
                "",
                words.join(" "),
                "",
            ].join("\n"),
        );
    }
}

test("the wiki's opening, refresh and searches of a large wiki never hold the server's loop: GET / answers within 150 ms throughout", { timeout: 600_000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), "pi-phone-wiki-loop-"));

    try {
        makeWiki(home);
        const child = spawn(process.execPath, [join(import.meta.dirname, "support", "wiki-loop.ts"), home, String(CHANGED)], {
            env: { ...process.env, HOME: home },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stderr = "";

        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
        const lines = createInterface({ input: child.stdout });
        const said: Record<string, unknown>[] = [];
        const done = new Promise<{ steps: { name: string; ms: number; rss: number }[]; maxRss: number }>((resolve, reject) => {
            lines.on("line", (line) => {
                const message = JSON.parse(line) as Record<string, unknown>;

                said.push(message);

                if ("steps" in message) {
                    resolve(message as never);
                }
            });
            child.on("exit", (code) => reject(new Error(`The wiki's process ended (${code}) before its steps: ${stderr}`)));
        });
        const port = await new Promise<number>((resolve) => {
            const look = () => (said.length > 0 ? resolve(said[0]!.port as number) : setTimeout(look, 10));

            look();
        });
        const answers: { at: number; ms: number }[] = [];
        const failures: string[] = [];
        const asked: Promise<void>[] = [];
        let finished = false;
        // Every 50 ms, whether or not the last answer came: a held loop shows as answers that wait.
        const asking = (async () => {
            const start = performance.now();

            for (let tick = 0; !finished; tick++) {
                const sent = performance.now();

                asked.push(
                    fetch(`http://127.0.0.1:${port}/`).then(
                        async (response) => {
                            await response.text();
                            answers.push({ at: Math.round(sent - start), ms: performance.now() - sent });
                        },
                        (error: unknown) => {
                            failures.push(`${Math.round(sent - start)} ms: ${String(error)}`);
                        },
                    ),
                );
                await new Promise((resolve) => setTimeout(resolve, Math.max(0, start + (tick + 1) * 50 - performance.now())));
            }
        })();
        const { steps, maxRss } = await done;

        finished = true;
        await asking;
        await Promise.all(asked);
        await new Promise((resolve) => child.once("exit", resolve));

        const slowest = Math.max(...answers.map((each) => each.ms));
        const slow = answers.filter((each) => each.ms > 150).map((each) => `${Math.round(each.ms)} ms at ${each.at} ms`);
        const longest = Math.max(...steps.filter((each) => each.name !== "close").map((each) => each.ms));

        console.log(`steps: ${steps.map((each) => `${each.name} ${each.ms} ms (rss ${Math.round(each.rss / 1048576)} MB)`).join(", ")}; most rss ${Math.round(maxRss / 1048576)} MB; ${answers.length} answers, slowest ${Math.round(slowest)} ms`);
        assert.ok(longest > 1000, `the wiki's work must take over 1 s to prove anything: ${JSON.stringify(steps)}`);
        assert.ok(answers.length >= 20, `${answers.length} answers`);
        assert.deepEqual(failures, []);
        assert.deepEqual(slow, [], `GET / waited over 150 ms while the wiki worked (${JSON.stringify(steps)})`);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("the wiki's worker: the store's calls go to it; a worker that stops starts again, said in the log; its slow calls say they were in it; close ends it", { timeout: 120_000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), "pi-phone-wiki-thread-"));
    const logs: string[] = [];
    const dirty: number[] = [];
    const stderr: string[] = [];
    const write = process.stderr.write.bind(process.stderr);

    // The worker's stderr comes through this thread's; its slow lines are kept here, not shown.
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
        stderr.push(String(chunk));

        return String(chunk).startsWith("pi-phone slow:") || write(chunk, ...rest);
    }) as typeof process.stderr.write;

    try {
        makeWiki(home, 20);
        const { loadParaConfig } = await import("pi-para/config");
        const config = await loadParaConfig({ homeDir: home, migrate: true });
        const thread = new WikiThread(
            {
                apiKey: async () => undefined,
                usage: () => {},
                markDirty: () => dirty.push(Date.now()),
                log: (message) => logs.push(message),
            },
            { wikiDir: config.paths.wikiDir, paraConfig: config.config, secretsPath: config.paths.secretsPath, scheduler: null },
            // Every timed call is slow: each writes its line.
            { ...WIKI_THREAD, restartMs: 50, slow: { ...SLOW_CALLS, slowMs: -1, perHour: 1000 } },
        );

        await thread.start();
        const store = thread.store();
        const found = await store.searchLex("quartz", { limit: 5, collection: "wiki" });

        assert.ok(found.length > 0, "found in the worker's index");
        assert.throws(() => store.internal, /in the wiki's worker thread/);
        assert.ok((await thread.searchWiki("quartz", { limit: 3 })).length > 0, "pi-para's search, in the worker");
        await until(() => stderr.some((line) => /^pi-phone slow: \S+ \d+ ms in the wiki's worker: sqlite /m.test(line)), "a slow line from the worker");

        // A tool that writes: it runs there, and the wiki's change comes back.
        const scope = { name: "global", include: ["global"], exclude: [], source: "config" as const };
        const wrote = await thread.tool<{ content: { text: string }[] }>(
            "wiki_write",
            { pages: [{ category: "resources", slug: "worker-note", title: "Worker note", scope: ["global"], tags: [], body: "## Key facts\n\nWritten in the worker.\n", mode: "create" }] },
            { scope },
        );

        assert.match(wrote.content.map((part) => part.text).join("\n"), /worker-note/);
        await until(() => dirty.length > 0, "markDirty from the worker");

        // A failure in the worker comes back as an error with its message.
        await assert.rejects(thread.call("store", ["close", []]), /close is not a method of the wiki's store the main thread may call/);

        await thread.crashForTest();
        await until(() => logs.some((line) => /the wiki's worker stopped \(exit code 1\); it starts again in 0\.05 s/.test(line)), "the stop in the log");
        await until(() => logs.includes("the wiki's worker started again, its store open"), "the start in the log");
        assert.ok((await store.searchLex("quartz", { limit: 5, collection: "wiki" })).length > 0, "found again after the start");

        await thread.close();
        await assert.rejects(store.getStatus(), /The wiki is closed/);
        assert.ok(!logs.some((line) => /did not close/.test(line)), logs.join("\n"));
    } finally {
        process.stderr.write = write;
        rmSync(home, { recursive: true, force: true });
    }
});

async function until(check: () => boolean, what: string, ms = 20_000): Promise<void> {
    const end = Date.now() + ms;

    while (!check()) {
        if (Date.now() > end) {
            throw new Error(`Not seen in ${ms} ms: ${what}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}
