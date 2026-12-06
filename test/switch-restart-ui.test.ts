// A session switched to while the server restarts shows once the server is back (pi-pocket 0.28's beta 7 fix,
// 895fccb2): on the event stream (the app's own 127.0.0.1) and on long polling (another address that polls).
import { type App, cleanUp, cleanUpAll, newSession, openApp, root, say, scriptedModel, until } from "./helpers.ts";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { createHandler } from "../src/server/http.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser" : false } as const;
const host = "127.0.0.1";
const dataDir = join(root, "switch-restart-data");
const ids: number[] = [];
const model = scriptedModel();
let app: App;
let server: Server;
let browsers: Browsers;
let port = 0;

/** The server on `port` (0: any), with a handler of its own: a restarted server knows no earlier stream or poll. */
async function serve(): Promise<void> {
    const handler = createHandler({ app, listen: { host, port }, restart() {} });

    server = createServer((request, response) => {
        void handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(port, host, resolve));
    port = (server.address() as AddressInfo).port;
}

async function stop(): Promise<void> {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await app.close();
}

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(model, dataDir);

    for (const at of [0, 1]) {
        ids.push(Number(await newSession(app)));
        await say(app, ids[at] as never, `hello ${at}`);
    }

    await serve();
    browsers = new Browsers({
        dataDir: join(root, "switch-restart"),
        load: async () => undefined,
        save() {},
        // An address that is not this machine's own name, so the app may poll there.
        args: ["--host-resolver-rules=MAP pi-phone.test 127.0.0.1"],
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

const shows = (page: BrowserPage, id: number, words: string) =>
    until(
        async () =>
            JSON.parse(
                await page.evaluate(`
                    const { store } = await import("/store.js");

                    return JSON.stringify(
                        store.state.conversationId === ${id} &&
                            store.state.view.conversation?.id === ${id} &&
                            store.state.connection === "open" &&
                            (document.querySelector("main.scroller")?.textContent ?? "").includes(${JSON.stringify(words)}),
                    );
                `),
            ) as boolean,
        `session ${id} with "${words}"`,
        30_000,
    );

for (const [at, transport] of ["stream", "poll"].entries()) {
    test(`a switch made while the server restarts shows its session (${transport})`, real, async () => {
        const origin = `http://${transport === "poll" ? "pi-phone.test" : host}:${port}`;
        const page = await browsers.open(at + 1);

        await page.navigate(`${origin}/login?token=${encodeURIComponent(app.config.ownerToken)}`);

        if (transport === "poll") {
            // As after a stream that stalled on this address (`pollHere`).
            await page.evaluate(`localStorage.setItem("pocket.transport", "poll:" + Date.now());`);
        }

        await page.navigate(`${origin}/s/${ids[0]}`);
        await shows(page, ids[0]!, "hello 0");

        if (transport === "poll") {
            await until(
                async () =>
                    JSON.parse(
                        await page.evaluate(
                            `return JSON.stringify(performance.getEntriesByType("resource").some((entry) => entry.name.includes("/api/poll?")))`,
                        ),
                    ) as boolean,
                "the tab polling",
            );
        }

        // The server goes down; the person switches meanwhile; it comes back as a new process on the same port.
        await stop();
        await page.evaluate(`
            const { navigate } = await import("/store.js");

            navigate(${ids[1]});
        `);
        await new Promise((resolve) => setTimeout(resolve, 800));
        app = await openApp(model, dataDir);
        await serve();

        await shows(page, ids[1]!, "hello 1");
    });
}
