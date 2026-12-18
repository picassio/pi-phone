// What a machine's Chrome shows a page, with stealth (PP-619), when its kept facts are gone or not whole (Build #580):
// pi-phone's server starts again while the Chrome it started headless runs on with its user agent (`--user-agent`,
// which blanks Client Hints' full versions), and `facts.json` was never kept (a machine whose file write fails; the
// test's machine of screenshot-signed-in.test.ts, PP-504, writes nothing), or is cut short. Pi's browser works there
// with the same identity, Chrome kept running (its sign-ins with it), and says in the log what it read again, once.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BROWSER_DIR, FACTS_FILE, MachineEngine, stopScript } from "../src/server/browser/machine-engine.ts";
import type { StealthOptions } from "../src/server/browser/page.ts";
import { desktopIdentity, factsOf } from "../src/server/browser/stealth/identity.ts";
import { findBrowser } from "./support/browser/discovery.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;

/** This computer as a machine, its home a folder of the test's; `writes`: whether its file writes land (or do nothing). */
function localMachine(writes: boolean) {
    const home = mkdtempSync(join(tmpdir(), "pi-stealth-facts-"));
    const run = (script: string): Promise<{ code: number; out: string }> =>
        new Promise((resolve) => {
            const child = spawn("sh", ["-c", script], { env: { ...process.env, HOME: home } });
            let out = "";

            child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
            child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
            child.on("close", (code) => resolve({ code: code ?? 1, out }));
        });

    return {
        home,
        run,
        access: {
            name: "box",
            home,
            run,
            writeFile: async (path: string, bytes: Uint8Array) => {
                if (writes) {
                    mkdirSync(dirname(path), { recursive: true });
                    writeFileSync(path, bytes);
                }
            },
            forward: async (remote: number) => ({ port: remote, close: () => {} }),
        },
    };
}

const pid = (home: string) => readFileSync(join(home, BROWSER_DIR, "chrome.pid"), "utf8").trim();

/** The identity a page is given, from an engine's stealth: user agent and Client Hints. */
function identityOf(stealth: StealthOptions | undefined) {
    assert.ok(stealth !== undefined && "facts" in stealth, "stealth with facts");

    return desktopIdentity(stealth.facts, stealth.family);
}

test("the server started again while its headless Chrome runs on with its user agent and no facts kept: Pi's browser works, with the same identity, Chrome kept running (Build #580)", real, async () => {
    const machine = localMachine(false);
    const logs: string[] = [];
    const options = { stealth: () => true, log: (line: string) => logs.push(line) };

    try {
        const first = new MachineEngine(machine.access, options);

        await first.tabs();

        const before = identityOf(await first.stealth());
        const running = pid(machine.home);

        // The server again: a new engine, the same Chrome there (its user agent given), no facts.json.
        const again = new MachineEngine(machine.access, options);

        assert.ok((await again.tabs()).length >= 1, "its tabs listed (Build #580 threw here)");

        const after = identityOf(await again.stealth());

        assert.equal(pid(machine.home), running, "the same Chrome, kept running");
        assert.equal(after.userAgent, before.userAgent);
        assert.equal(after.userAgentMetadata.fullVersion, before.userAgentMetadata.fullVersion);
        assert.deepEqual(after.userAgentMetadata.brands, before.userAgentMetadata.brands);
        assert.deepEqual(after.userAgentMetadata.fullVersionList, before.userAgentMetadata.fullVersionList, "as Chrome wrote it with its hints");
        assert.equal(after.userAgentMetadata.platformVersion, before.userAgentMetadata.platformVersion);
        assert.equal(after.acceptLanguage, before.acceptLanguage);
        assert.deepEqual(logs, [], "nothing went wrong to say");

        // A page in it is given that identity.
        const tab = await again.newTab();
        const page = await again.connect(tab);

        try {
            await page.send("Emulation.setUserAgentOverride", after);
            await page.send("Page.navigate", { url: "file:///" });
            await new Promise((resolve) => setTimeout(resolve, 500));

            const seen = await page.send<{ result: { value: { ua: string; version: string } } }>("Runtime.evaluate", {
                expression: "navigator.userAgentData.getHighEntropyValues(['fullVersionList']).then((v) => ({ ua: navigator.userAgent, version: v.fullVersionList.find((b) => b.brand === 'Chromium').version }))",
                awaitPromise: true,
                returnByValue: true,
            });

            assert.equal(seen.result.value.ua, before.userAgent);
            assert.equal(seen.result.value.version, before.userAgentMetadata.fullVersion);
        } finally {
            page.close();
        }
    } finally {
        await machine.run(stopScript());
    }
});

test("facts kept that are not whole are read again, said once in the log, and kept anew; Pi's browser works (PP-619, Build #580)", real, async () => {
    const machine = localMachine(true);
    const logs: string[] = [];
    const options = { stealth: () => true, log: (line: string) => logs.push(line) };
    const file = join(machine.home, FACTS_FILE);

    try {
        const first = new MachineEngine(machine.access, options);

        await first.tabs();

        const before = identityOf(await first.stealth());
        const kept = readFileSync(file, "utf8");

        assert.ok(factsOf(kept) !== undefined, "kept whole");
        writeFileSync(file, kept.slice(0, 120));

        const again = new MachineEngine(machine.access, options);

        assert.ok((await again.tabs()).length >= 1);
        assert.equal(identityOf(await again.stealth()).userAgent, before.userAgent);
        await again.tabs();
        assert.equal(logs.length, 1, logs.join("\n"));
        assert.match(logs[0]!, /browser on box: the facts kept in .*facts\.json are not whole; Chrome is read again/);
        assert.ok(factsOf(readFileSync(file, "utf8")) !== undefined, "kept anew");
    } finally {
        await machine.run(stopScript());
    }
});

test("a session with stealth on a machine's Chrome started without it (the setting off): what it shows a page is read once as it runs, no restart; inherit and off get none (PP-665)", real, async () => {
    const machine = localMachine(true);
    const logs: string[] = [];
    const engine = new MachineEngine(machine.access, { stealth: () => false, log: (line: string) => logs.push(line) });

    try {
        await engine.tabs();

        const running = pid(machine.home);

        assert.equal(await engine.stealth("t"), undefined, "inherit: the setting, off");
        assert.equal(await engine.stealth("t", false), undefined);

        const identity = identityOf(await engine.stealth("t", true));

        assert.doesNotMatch(identity.userAgent, /Headless/, "the page's part of stealth: a person's Chrome");
        assert.equal(identityOf(await engine.stealth("t", true)).userAgent, identity.userAgent, "read once");
        assert.equal(pid(machine.home), running, "the same Chrome, not started again: its flags stay as it started");
        assert.deepEqual(logs, []);
    } finally {
        await machine.run(stopScript());
    }
});
