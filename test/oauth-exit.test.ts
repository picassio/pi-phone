// A sign-in's OAuth refresh under way as the server stops is saved, not lost (PP-684, Pi 1.11's `ModelRuntime.dispose`,
// Pi's #11692): close retires Pi's model runtime, one for every session, last, and waits for its credential writes. A
// provider rotates its refresh token at each refresh, so a refresh whose answer is not saved leaves auth.json with a
// token the provider no longer takes: the person must sign in again.
import { cleanUp, home, root, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { OAuthCredential, Provider } from "@earendil-works/pi-ai";
import { localAnthropic } from "./support/fake-anthropic.ts";

const { PocketApp } = await import("../src/server/app.ts");

const ID = "slow-oauth";
const auth = join(root, "agent", "auth.json");

after(() => cleanUp());

test("close waits for an OAuth refresh under way, and its rotated token is in auth.json after", async () => {
    mkdirSync(join(root, "agent"), { recursive: true });
    // Expired: the next request's auth refreshes it.
    writeFileSync(auth, JSON.stringify({ [ID]: { type: "oauth", access: "old-access", refresh: "old-refresh", expires: Date.now() - 60_000 } }));

    let started: () => void = () => {};
    const refreshing = new Promise<void>((resolve) => (started = resolve));
    let refreshed = 0;
    const base = localAnthropic("http://127.0.0.1:9", ID);
    const provider = {
        ...base,
        auth: {
            oauth: {
                name: "Slow OAuth (test)",
                login: async () => {
                    throw new Error("no sign-in in tests");
                },
                // The provider's token endpoint, slow: the rotated pair comes 2 s after the request.
                refresh: async (credential: OAuthCredential): Promise<OAuthCredential> => {
                    started();
                    await new Promise((resolve) => setTimeout(resolve, 2000));
                    refreshed = Date.now();

                    return { ...credential, access: "new-access", refresh: "new-refresh", expires: Date.now() + 86_400_000 };
                },
                toAuth: async (credential: OAuthCredential) => ({ apiKey: credential.access }),
            },
        },
    } as unknown as Provider;
    const app = await PocketApp.open({
        dataDir: join(root, "oauth-exit"),
        defaultCwd: work,
        supervised: false,
        log: () => {},
        home,
        configureModels: (models) => models.registerNativeProvider(provider),
        officecli: { runs: false },
    });

    // A request's auth starts the refresh; the server stops while it waits for the provider.
    void app.models.getAuth(ID).catch(() => undefined);
    await refreshing;
    await app.close();

    const closed = Date.now();
    const saved = (JSON.parse(readFileSync(auth, "utf8")) as Record<string, { access: string; refresh: string }>)[ID];

    assert.ok(refreshed > 0 && refreshed <= closed, `close returned ${refreshed === 0 ? "before the refresh ended" : "after it"}`);
    assert.equal(saved?.refresh, "new-refresh", "the rotated refresh token is saved");
    assert.equal(saved?.access, "new-access");
});
