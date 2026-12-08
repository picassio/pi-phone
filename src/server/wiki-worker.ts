/**
 * The wiki's worker thread (PP-615): qmd's store (its own node:sqlite connection, sqlite-vec), pi-para's scheduler,
 * pi-para's tools that write or search through the store (wiki_query's own search, wiki_write, wiki_edit, wiki_move,
 * wiki_lint, and the index's refreshes and embeddings they start) or read every page (wiki_migrate, the Wiki page's
 * tree and backlinks, the prompt's context, the open questions) run here, off the server's main thread. On the phone,
 * qmd's SQL held the main thread's loop about 460 s in 9 hours (PP-612): reading every page's length for its embedding
 * check, a vector cleanup of 68 s, vector searches of up to 5.5 s. Here they hold only this thread.
 *
 * The main thread asks over the worker's port (`wiki-rpc.ts`, `WikiThread` in `wiki-thread.ts`); what this thread needs
 * of the app goes back the same way: a provider's API key (`apiKey`), what an embedding cost (`usage`, to Spend), that
 * the wiki changed (`markDirty`), and lines for the log (`log`).
 *
 * Its synchronous calls are timed as the main thread's are (`slow-calls.ts`): a slow one writes a `pi-phone slow:` line
 * that says it was in the wiki's worker.
 */
import "./para-env.ts";
import { parentPort, workerData } from "node:worker_threads";
import type { LoadedParaConfig } from "pi-para/config";
import { buildContext, type ContextOptions } from "pi-para/context";
import { serializeFrontmatter } from "pi-para/frontmatter";
import { extractWikilinks } from "pi-para/link-utils";
import { collectOpenQuestions, formatOpenQuestions } from "pi-para/questions";
import { formatFreshness } from "pi-para/query";
import { startWikiScheduler, stopWikiScheduler } from "pi-para/scheduler";
import type { ProjectScope } from "pi-para/scope";
import { closeStore, onApiUsage, openStore, searchWiki, type QMDStore, type WikiSearchOptions } from "pi-para/store";
import { createEditExecute } from "pi-para/tools/edit-read";
import { createLintExecute } from "pi-para/tools/lint";
import { createMigrateExecute } from "pi-para/tools/migrate";
import { createMoveExecute } from "pi-para/tools/move";
import { createQueryExecute } from "pi-para/tools/query";
import { createWriteExecute } from "pi-para/tools/write";
import { listPages, PARA_CATEGORIES, readPage, type ParaCategory } from "pi-para/wiki";
import type { PageSummary, WikiPage } from "./para.ts";
import { SLOW_CALLS } from "./slow-calls-shared.ts";
import { timeSlowCalls } from "./slow-calls.ts";
import { Rpc } from "./wiki-rpc.ts";

/** How the main thread opens the wiki here: its folder, pi-para's config, and the scheduler's settings (or none). */
export type WikiOpenOptions = {
    wikiDir: string;
    paraConfig: LoadedParaConfig["config"];
    secretsPath: string;
    scheduler: { intervalMs: number; embedEnabled: boolean } | null;
};

/**
 * pi-para's tools that run here: those that take the store, and wiki_migrate, which rewrites every page. Not
 * wiki_summarize: its module loads pi's coding agent (`pi-para/summarize`), about 110 MB more here (measured).
 */
export type WikiWorkerTool = "wiki_query" | "wiki_write" | "wiki_edit" | "wiki_move" | "wiki_lint" | "wiki_migrate";

/** What a tool needs besides its arguments: the session's scope, and wiki_query's graph boost or wiki_lint's settings. */
export type WikiToolExtra = { scope: ProjectScope; graphBoost?: boolean; lint?: LoadedParaConfig["config"]["lint"] };

if (parentPort === null) {
    throw new Error("wiki-worker.ts runs as a worker thread (WikiThread), not on its own.");
}

timeSlowCalls((workerData as { slow: typeof SLOW_CALLS }).slow, "the wiki's worker");

let opened: { wikiDir: string; store: QMDStore } | undefined;

const need = () => {
    if (opened === undefined) {
        throw new Error("The wiki's store is not open in its worker.");
    }

    return opened;
};
const log = (message: string) => rpc.notify("log", [message]);
const markDirty = () => rpc.notify("markDirty", []);

const rpc: Rpc = new Rpc(
    parentPort,
    {
        open: async (options: WikiOpenOptions) => {
            if (opened !== undefined) {
                throw new Error("The wiki's store is open already in its worker.");
            }

            const store = await openStore(options.wikiDir, {
                paraConfig: options.paraConfig,
                secretsPath: options.secretsPath,
                authStorage: { getApiKey: (provider) => rpc.call<string | undefined>("apiKey", [provider], 60_000) },
                backgroundEmbed: false,
            });

            opened = { wikiDir: options.wikiDir, store };

            if (options.scheduler !== null) {
                startWikiScheduler({
                    wikiDir: options.wikiDir,
                    enabled: true,
                    intervalMs: options.scheduler.intervalMs,
                    storeProvider: () => opened?.store ?? null,
                    markDirty,
                    handlers: {},
                    embedEnabled: options.scheduler.embedEnabled,
                });
            }

            return { dbPath: store.dbPath };
        },
        /** One of the store's own methods (searchLex, update, embed, getStatus, …), with plain arguments. */
        store: (method: string, args: unknown[]) => {
            const { store } = need();
            const run: unknown = Reflect.get(store, method);

            if (method === "close" || typeof run !== "function") {
                throw new Error(`${method} is not a method of the wiki's store the main thread may call.`);
            }

            return Reflect.apply(run, store, args);
        },
        searchWiki: (query: string, options: WikiSearchOptions) => searchWiki(need().store, query, options),
        // What reads every page, here so the main thread does not parse them all (the Wiki page, the prompt's context).
        tree: async () => {
            const { wikiDir } = need();
            const categories: Record<string, PageSummary[]> = {};

            for (const category of PARA_CATEGORIES) {
                const pages: PageSummary[] = [];

                for (const ref of await listPages(wikiDir, category)) {
                    const page = await readPage(wikiDir, ref.category, ref.slug);

                    if (page !== null) {
                        pages.push(summaryOf(page));
                    }
                }

                categories[category] = pages.sort((a, b) => b.updated.localeCompare(a.updated));
            }

            return categories;
        },
        page: async (category: ParaCategory, slug: string): Promise<WikiPage | null> => {
            const { wikiDir } = need();
            const page = await readPage(wikiDir, category, slug);

            if (page === null) {
                return null;
            }

            const backlinks: PageSummary[] = [];

            for (const ref of await listPages(wikiDir)) {
                if (ref.slug === slug) {
                    continue;
                }

                const other = await readPage(wikiDir, ref.category, ref.slug);

                if (other !== null && (extractWikilinks(other.body).includes(slug) || other.frontmatter.links.includes(slug))) {
                    backlinks.push(summaryOf(other));
                }
            }

            return {
                ...summaryOf(page),
                body: page.body,
                raw: serializeFrontmatter(page.frontmatter, page.body),
                freshness: formatFreshness(page.frontmatter.updated, Date.now()),
                backlinks,
            };
        },
        pageCount: async () => (await listPages(need().wikiDir)).length,
        context: (scope: ProjectScope, options: ContextOptions) => buildContext(need().wikiDir, need().store, scope, options),
        openQuestions: async (max: number) => {
            const open = await collectOpenQuestions(need().wikiDir);

            return open.length === 0 ? "" : formatOpenQuestions(open, { max });
        },
        tool: (name: WikiWorkerTool, args: unknown, extra: WikiToolExtra) => {
            const { wikiDir, store } = need();
            const scope = () => extra.scope;

            switch (name) {
                case "wiki_query":
                    return createQueryExecute(wikiDir, store, scope, () => extra.graphBoost ?? false)(args as never);
                case "wiki_write":
                    return createWriteExecute(wikiDir, store, scope, markDirty)(args as never);
                case "wiki_edit":
                    return createEditExecute(wikiDir, store, markDirty)(args as never);
                case "wiki_move":
                    return createMoveExecute(wikiDir, store, markDirty)(args as never);
                case "wiki_lint":
                    return createLintExecute(wikiDir, store, markDirty, extra.lint === undefined ? undefined : () => extra.lint!)(args as never);
                case "wiki_migrate":
                    return createMigrateExecute(wikiDir)();
                default:
                    throw new Error(`${String(name)} is not a wiki tool the worker runs.`);
            }
        },
        /** Stop the scheduler (waiting for its task) and close the store; the main thread ends the worker after. */
        close: async () => {
            if (opened === undefined) {
                return;
            }

            const { wikiDir, store } = opened;

            opened = undefined;
            await stopWikiScheduler(wikiDir);
            await closeStore(store);
        },
    },
    {
        other: "the server's main thread",
        noteFailed: (method, error) => log(`the wiki's worker could not take the note ${method}: ${error instanceof Error ? error.message : String(error)}`),
    },
);

function summaryOf(page: { category: string; slug: string; frontmatter: { title: string; updated: string; scope: string[]; tags: string[] } }): PageSummary {
    return {
        path: `${page.category}/${page.slug}`,
        category: page.category,
        slug: page.slug,
        title: page.frontmatter.title || page.slug,
        updated: page.frontmatter.updated,
        scope: page.frontmatter.scope,
        tags: page.frontmatter.tags,
    };
}

// As on the main thread (main.ts): a promise nobody waited for is said, and the worker goes on. An uncaught exception
// ends it, and `WikiThread` starts it again.
process.on("unhandledRejection", (error) => log(`the wiki's worker had an unhandled rejection: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`));

// What search by meaning costs: every embedding request qmd sends here, indexing and queries, goes to Spend.
onApiUsage((usage) => rpc.notify("usage", [{ model: usage.model, promptTokens: usage.promptTokens, ...(usage.cost === undefined ? {} : { cost: usage.cost }) }]));
