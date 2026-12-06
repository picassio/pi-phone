// The app lets go of old app trees: switching sessions 50 times leaves no detached transcript alive (from pi-pocket
// 0.28, e82d5fef and 583bfd26, whose leak pi-phone never had: PP-485). With LEAK_LOG set, each case prints its heap
// after 50 switches and after 50 more. That figure is only printed: after a gc() it still holds, now and then, a few
// MB the next memory pressure frees; heap snapshots (which collect all of it) showed no more JavaScript objects after
// the 50 more, only compiled code.
import { type App, cleanUp, cleanUpAll, newSession, openApp, root, say, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import { createHandler } from "../src/server/http.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser" : false } as const;
const host = "127.0.0.1";
const ids: number[] = [];
let app: App;
let server: Server;
let browsers: Browsers;
let base = "";

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel());

    for (const at of [0, 1, 2]) {
        ids.push(Number(await newSession(app)));
        await say(app, ids[at] as never, `hello ${at}`);
    }

    const handler = createHandler({ app, listen: { host, port: 0 }, restart() {} });

    server = createServer((request, response) => {
        void handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    base = `http://${host}:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: join(root, "leak"),
        load: async () => undefined,
        save() {},
        args: ["--js-flags=--expose-gc", "--enable-precise-memory-info"],
    });
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

for (const [at, start] of ["a session", "the list"].entries()) {
    test(`switching sessions 50 times after a start on ${start} frees the transcripts`, real, async () => {
        const page = await browsers.open(at + 1);

        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await page.navigate(`${base}${at === 0 ? `/s/${ids[0]}` : "/"}`);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        // Each step its own evaluation: what one long evaluation allocates stays until it ends, and would count.
        const step = async (body: string) =>
            JSON.parse(
                await page.evaluate(
                    `
                        const { navigate } = await import("/store.js");
                        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
                        const switches = async (count, each = () => {}) => {
                            for (let at = 0; at < count; at++) {
                                navigate([${ids}][at % 3]);
                                await wait(150);
                                each();
                            }
                        };
                        const heap = async () => {
                            // All the garbage, as under memory pressure.
                            for (const ms of [300, 300]) {
                                await wait(ms);
                                gc({ type: "major", execution: "sync", flavor: "last-resort" });
                            }

                            return performance.memory.usedJSHeapSize;
                        };
                        ${body}
                    `,
                    { timeoutMs: 60_000 },
                ),
            ) as number;

        // Switches first, so each module, template and history entry is there before the first measure.
        await step(`await switches(50); return "0";`);
        const first = await step(`return JSON.stringify(await heap());`);

        await step(`await switches(50); return "0";`);
        const last = await step(`return JSON.stringify(await heap());`);
        // Then each transcript, held weakly: old ones must go.
        const alive = await step(`
            const refs = [];

            await switches(51, () => refs.push(new WeakRef(document.querySelector("main.scroller") ?? {})));
            await heap();
            const old = refs.map((ref) => ref.deref()).filter((each) => each?.isConnected === false);

            return JSON.stringify(new Set(old).size);
        `);
        const result = { alive, first, last };

        // Pages of one site share their heap: the next case measures its own.
        await browsers.close(at + 1);

        if (process.env.LEAK_LOG) {
            console.log(`leak ${start}: ${JSON.stringify(result)}`);
        }

        assert.ok(result.alive <= 2, `${result.alive} old transcripts are still in memory`);
    });
}
