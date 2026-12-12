// The Google AI Ultra plan signs in only with Pi's own Google client, which Google approved for Pi alone (Pi 1.9, PP-645,
// from pi-pocket's #589): pi-phone takes the provider out of Pi's runtime, refuses its sign-in, says why in the
// Providers sheet, and leaves a sign-in that Pi itself stored untouched and unused.
import { type App, cleanUp, cleanUpAll, fakeTab, home, openApp, owner, pastWelcome, root, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { HttpError } from "../src/server/errors.ts";
import { createHandler } from "../src/server/http.ts";
import { PI_ONLY_PROVIDERS, withoutPiOnlyProviders } from "../src/server/pi-only-providers.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const ULTRA = "google-ai-ultra";
const REASON = "pi-phone cannot use Pi's Google sign-in. Google approved it for Pi only.";
const authFile = join(process.env.PI_CODING_AGENT_DIR!, "auth.json");

after(cleanUp);

const refused = (error: unknown) => error instanceof HttpError && error.status === 400 && error.message.includes(REASON);

test("Pi's runtime has the Google AI Ultra plan, and pi-phone's has not, also after a refresh", async () => {
    assert.equal(PI_ONLY_PROVIDERS[ULTRA]?.reason, REASON);
    const runtime = await ModelRuntime.create({ refreshOnCreate: false });

    assert.ok(runtime.getProvider(ULTRA)?.auth.oauth, "Pi adds it with its own client");
    withoutPiOnlyProviders(runtime);
    assert.equal(runtime.getProvider(ULTRA), undefined);
    await runtime.refresh({ allowNetwork: false });
    assert.equal(runtime.getProvider(ULTRA), undefined, "a refresh does not bring it back");
    assert.deepEqual(runtime.getModels(ULTRA), []);
    assert.ok(runtime.getProvider("google"), "Google's API-key provider stays");
});

test("the Google AI Ultra sign-in is hidden and refused, and an OpenAI-compatible provider cannot take its id", async () => {
    const app = await openApp(scriptedModel(), join(root, "pi-only-data"));
    const user = owner(app);
    const tab = fakeTab(undefined, user);

    await app.attach(tab.client);

    try {
        assert.equal(app.models.getProvider(ULTRA), undefined);
        assert.equal(app.models.getAllModels().filter((model) => model.provider === ULTRA).length, 0);
        const row = app.providers.list(true).find((provider) => provider.id === ULTRA) as Record<string, unknown> | undefined;

        assert.deepEqual(
            { oauth: row?.oauth, apiKey: row?.apiKey, configured: row?.configured, piOnly: row?.piOnly, source: row?.source },
            { oauth: null, apiKey: false, configured: false, piOnly: REASON, source: null },
        );
        assert.equal(app.providers.list(true).filter((provider) => "piOnly" in provider).length, 1, "only that provider");
        assert.throws(() => app.providers.startLogin(user, ULTRA, "oauth"), refused);
        assert.throws(() => app.providers.startLogin(user, ULTRA, "api_key"), refused);
        assert.equal(tab.last("auth"), undefined, "no sign-in started");
        // A key under its id would take the place of Pi's sign-in in auth.json.
        await assert.rejects(
            app.customProviders.save(ULTRA, { name: "Google AI Ultra", baseUrl: "http://127.0.0.1:9/v1", key: { kind: "none" }, models: [{ id: "m" }] } as never, true),
            (error: unknown) => error instanceof HttpError && error.status === 409,
        );
    } finally {
        await app.close();
    }
});

test("a Google AI Ultra sign-in that Pi stored is shown, never used, renewed, or removed", async () => {
    const stored = JSON.stringify({
        [ULTRA]: {
            type: "oauth",
            access: "pi-access",
            refresh: "pi-refresh",
            // Expired: a provider that could renew it would try at once.
            expires: Date.now() - 60_000,
        },
    });
    const calls: string[] = [];
    const realFetch = globalThis.fetch;

    writeFileSync(authFile, stored, { mode: 0o600 });
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        calls.push(String(input instanceof Request ? input.url : input));

        return realFetch(input, init);
    }) as typeof fetch;

    const app = await openApp(scriptedModel(), join(root, "pi-only-stored"));
    const user = owner(app);

    try {
        await app.providers.checkAll(3_000);
        const row = app.providers.list(true).find((provider) => provider.id === ULTRA) as Record<string, unknown> | undefined;

        assert.equal(row?.source, "stored");
        assert.equal(row?.configured, false);
        assert.equal(row?.oauth, null);
        assert.equal(row?.piOnly, REASON);
        assert.equal(await app.providers.problem({ provider: ULTRA, modelId: "gemini-4-neon" }), `${ULTRA}/gemini-4-neon is not a model known here`);
        await assert.rejects(app.providers.logout(ULTRA), (error: unknown) => refused(error) && (error as Error).message.endsWith("Sign out in Pi."));
        assert.deepEqual(calls.filter((url) => /google/.test(url)), [], "no call to Google's token endpoint");
        assert.equal(readFileSync(authFile, "utf8"), stored, "Pi's sign-in is as Pi left it");
        assert.throws(() => app.providers.startLogin(user, ULTRA, "oauth"), refused);
    } finally {
        globalThis.fetch = realFetch;
        await app.close();

        if (existsSync(authFile)) {
            rmSync(authFile);
        }
    }
});

test("the Providers sheet says why the Google AI Ultra sign-in is not offered, with no button", real, async () => {
    let app: App | undefined;
    let server: Server | undefined;
    let browsers: Browsers | undefined;

    try {
        const { PocketApp } = await import("../src/server/app.ts");

        app = await PocketApp.open({ dataDir: join(root, "pi-only-ui-data"), defaultCwd: work, supervised: false, log: () => {}, home, officecli: { runs: false } });
        pastWelcome(app);
        server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
        await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

        browsers = new Browsers({ dataDir: mkdtempSync(join(root, "pi-only-ui-")), load: async () => undefined, save: () => {} });
        const page = await browsers.open(1);
        const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
        const row = `[...document.querySelectorAll(".provider")].find((each) => each.innerText.includes("Google AI Ultra plan"))`;
        const until = async (check: () => Promise<boolean>, what: string) => {
            const started = Date.now();

            while (!(await check())) {
                if (Date.now() - started > 20_000) {
                    throw new Error(`Timed out waiting for ${what}: ${await page.evaluate(`return JSON.stringify(document.body.innerText.slice(0, 1500))`)}`);
                }

                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        };

        await page.setViewport(VIEWPORTS.mobile);
        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await until(async () => (await inPage<string | null>(`return JSON.stringify((await import("/store.js")).store.state.me?.role ?? null)`)) === "owner", "the app");
        await inPage(`const { openSheet } = await import("/store.js"); openSheet({ type: "providers" }); return "1"`);
        await until(async () => (await inPage<boolean>(`return JSON.stringify(Boolean(${row}))`)) === true, "the Google AI Ultra plan row");
        const shown = await inPage<{ note: string | null; line: string; buttons: string[] }>(`
            const found = ${row};

            return JSON.stringify({
                note: found.querySelector(".provider-pi-only")?.textContent ?? null,
                line: found.querySelector(".muted.small")?.textContent.trim() ?? "",
                buttons: [...found.querySelectorAll(".provider-actions button")].map((each) => each.textContent.trim()),
            });
        `);

        assert.equal(shown.note, REASON);
        assert.match(shown.line, /^not offered in pi-phone/);
        assert.deepEqual(shown.buttons, [], "no sign-in, key, or log-out button");
    } finally {
        await cleanUpAll(
            () => browsers?.closeAll({ final: true }),
            () => server?.closeAllConnections(),
            () => server?.close(),
            () => app?.close(),
        );
    }
});
