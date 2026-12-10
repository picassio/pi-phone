// Web account providers in the app (PP-632): off by default, and then nothing of it exists (no provider, no server, no
// panel place, its actions refused); on, webauth-gemini is Pi's with its server on 127.0.0.1 behind the token; without
// a machine for its browser, it says which setting is missing; off again, all of it goes.
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { type App, cleanUp, openApp, owner, scriptedModel } from "./helpers.ts";
import { appSettings } from "../src/server/settings-registry.ts";

let app: App | undefined;

after(async () => {
    await app?.close();
    cleanUp();
});

const status = (port: number): Promise<number | string> =>
    new Promise((resolve) => {
        const request = http.request({ host: "127.0.0.1", port, path: "/v1/models", agent: false, headers: { host: `127.0.0.1:${port}` } }, (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
        });

        request.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
        request.end();
    });

test("web account providers: off by default and absent; on, Pi has webauth-gemini behind its token; off, it all goes", async () => {
    app = await openApp(scriptedModel());

    const registry = appSettings(app);
    const setting = registry.settings.find((each) => each.id === "webauth.providers")!;
    const action = (id: string) => registry.actions.find((each) => each.id === id)!;

    assert.equal(await setting.read(undefined), "off");
    assert.equal(app.models.getModel("webauth-gemini", "gemini"), undefined, "no provider while off");
    assert.ok(!Object.values(app.browserPlaces()).some((place) => place.startsWith("webauth:")));
    await assert.rejects(action("webauth.signIn").run(owner(app), { site: "gemini", session: "1" }), /turn on the setting webauth\.providers/);
    await assert.rejects(action("webauth.status").run(owner(app), {}), /turn on the setting webauth\.providers/);

    await setting.apply(owner(app), "on", undefined);
    assert.equal(await setting.read(undefined), "on");

    const model = app.models.getModel("webauth-gemini", "gemini");

    assert.ok(model !== undefined, "webauth-gemini/gemini is Pi's");

    const port = Number(/^http:\/\/127\.0\.0\.1:(\d+)\/v1$/.exec(model.baseUrl ?? "")?.[1]);

    assert.ok(port > 0, model.baseUrl);
    assert.equal(await status(port), 401, "the server wants its token");

    const token = (await app.models.getAuth("webauth-gemini"))?.auth.apiKey ?? "";

    assert.ok(token.length >= 40, "its key is the server's token, given in memory");
    assert.ok(!Object.values(process.env).includes(token), "and in no environment variable");
    // Hidden in every session, as the app's own secrets are.
    assert.equal(app.secrets.redact(`token ${token}`, 7), "token [webauth token]", "hidden from what Pi and people read");

    // No machine for its browser: the status says which setting to set.
    assert.match(await action("webauth.status").run(owner(app), {}), /Gemini \(webauth-gemini\): not checked: .*set webauth\.machine/);

    await setting.apply(owner(app), "off", undefined);
    assert.equal(app.models.getModel("webauth-gemini", "gemini"), undefined, "taken away");
    assert.equal(await status(port), "ECONNREFUSED", "its server stopped");
});
