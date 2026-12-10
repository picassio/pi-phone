// Your Chrome (PP-621, browser.machineMode "user"): pi-phone starts the machine's Google Chrome as a window on a copy of
// the Chrome profile used last there (its sign-ins; no caches, sessions or locks; a Local State that knows only that
// profile), with nothing on its command line but --remote-debugging-port=<a free fixed port> (port 0 makes Chrome 157
// set navigator.webdriver), --user-data-dir and about:blank: no headless, no automation flag, no stealth flag, no
// Chrome features. The person's own profile is only read; the copy goes
// when Pi's browser there stops. With a real Chrome (the devbox, CI): no --enable-automation or --headless in its
// process's command line, navigator.webdriver false, and a cookie of the person's profile is there.
import { cleanUp, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { Cdp } from "../src/server/browser/cdp.ts";
import {
    COPY_EXCLUDES,
    chooseChromeProfile,
    chromeProfileScript,
    chromeProfilesOf,
    copyLocalState,
    profileNames,
    profileProblem,
    LAUNCH_EXIT,
    launchScript,
    type MachineAccess,
    MachineEngine,
    USER_COPY,
} from "../src/server/browser/machine-engine.ts";
import { FakeCdp } from "./support/fake-cdp.ts";

const fakes: FakeCdp[] = [];
const cleanups: (() => void)[] = [];

after(async () => {
    for (const fake of fakes) {
        await fake.close();
    }

    for (const each of cleanups) {
        each();
    }

    cleanUp();
});

const TOOLS = ["sh", "printf", "mkdir", "head", "sleep", "kill", "rm", "find", "cat", "tail", "grep", "pkill", "setsid", "tr", "dirname", "tar", "base64", "mv", "sed", "du", "cut", "id", "env"];

/** Every file under `dir`, relative, with its size and change time: what the person's profile looks like. */
function listing(dir: string): string[] {
    const out: string[] = [];
    const walk = (at: string) => {
        for (const name of readdirSync(at)) {
            const path = join(at, name);
            const stat = statSync(path);

            if (stat.isDirectory()) {
                walk(path);
            } else {
                out.push(`${relative(dir, path)}\t${stat.size}\t${stat.mtimeMs}`);
            }
        }
    };

    walk(dir);

    return out.sort();
}

/**
 * A machine of the test's own: a home with a Chrome profile of the person's (`~/.config/google-chrome`, last used
 * "Profile 2", with caches, sessions and locks), a PATH of the tools the scripts use, and a stand-in Google Chrome that
 * writes the arguments it got, "listens" on its DevTools port (a stand-in curl answers there), then waits. `chrome`:
 * which Chrome it has; `root`: its `id` says 0; `curl`: whether it has curl.
 */
function machine({ chrome = "google-chrome", root = false, curl = true }: { chrome?: string; root?: boolean; curl?: boolean } = {}) {
    const home = mkdtempSync(join(tmpdir(), "pi-yours-home-"));
    const bin = join(home, "bin");
    const log = join(home, "chrome-args");
    const source = join(home, ".config/google-chrome");
    const profile = join(source, "Profile 2");

    mkdirSync(bin);

    for (const tool of TOOLS) {
        if (tool === "id" && root) {
            writeFileSync(join(bin, "id"), "#!/bin/sh\necho 0\n");
            chmodSync(join(bin, "id"), 0o755);
            continue;
        }

        try {
            symlinkSync(execFileSync("sh", ["-c", `command -v ${tool}`]).toString().trim(), join(bin, tool));
        } catch {
            // Not on this computer: the test says what is missing.
        }
    }

    writeFileSync(
        join(bin, chrome),
        [
            `#!${join(bin, "sh")}`,
            `for a in "$@"; do echo "$a"; done > ${JSON.stringify(log)}`,
            `for a in "$@"; do case "$a" in --remote-debugging-port=*) : > ${JSON.stringify(home)}/listening-"\${a#--remote-debugging-port=}";; esac; done`,
            "i=0; while [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done",
        ].join("\n"),
    );
    chmodSync(join(bin, chrome), 0o755);

    if (curl) {
        // curl: 0 where the stand-in Chrome listens, 7 (could not connect) elsewhere.
        writeFileSync(
            join(bin, "curl"),
            [`#!${join(bin, "sh")}`, 'for a in "$@"; do case "$a" in http://*) U="$a";; esac; done', 'P=${U#http://127.0.0.1:}; P=${P%%/*}', `[ -e ${JSON.stringify(home)}/listening-"$P" ] && exit 0`, "exit 7"].join("\n"),
        );
        chmodSync(join(bin, "curl"), 0o755);
    }

    const files: Record<string, string> = {
        "Local State": JSON.stringify({
            os_crypt: { encrypted_key: "RFBBUEk=", app_bound_encrypted_key: "QVBQQg==" },
            profile: {
                // Used last: Default, a client's; the owner chooses his own (PP-621: never the one used last).
                last_used: "Default",
                profiles_order: ["Default", "Profile 2", "Profile 3"],
                info_cache: { Default: { name: "Work" }, "Profile 2": { name: "Tuấn", user_name: "tuan@example.com" }, "Profile 3": { name: "Gấu" } },
                show_picker_on_startup: true,
            },
            variations_seed: "x".repeat(2000),
        }),
        SingletonLock: "lock",
        lockfile: "lock",
        "Default/Cookies": "work cookies",
        "Profile 2/Cookies": "my cookies",
        "Profile 2/Network/Cookies": "my network cookies",
        "Profile 2/Login Data": "my passwords",
        "Profile 2/Preferences": '{"profile":{"exit_type":"Crashed","exited_cleanly":false,"name":"Tuấn"}}',
        "Profile 3/Cookies": "bear cookies",
        "Profile 2/Local Storage/leveldb/000003.log": "storage",
        "Profile 2/Local Storage/leveldb/LOCK": "",
        "Profile 2/Cache/Cache_Data/data_0": "cache",
        "Profile 2/Code Cache/js/index": "cache",
        "Profile 2/GPUCache/data_1": "cache",
        "Profile 2/Service Worker/CacheStorage/abc/index": "cache",
        "Profile 2/Service Worker/Database/000001.log": "registrations",
        "Profile 2/Sessions/Session_1": "tabs",
        "Profile 2/Current Session": "tabs",
    };

    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(source, path, ".."), { recursive: true });
        writeFileSync(join(source, path), text);
    }

    return { home, path: bin, source, profile, args: () => readFileSync(log, "utf8").trim().split("\n") };
}

type Box = ReturnType<typeof machine>;

const run = (script: string, box: Box, env: Record<string, string> = {}): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => {
        const child = spawn(join(box.path, "sh"), ["-c", script], { env: { HOME: box.home, PATH: box.path, ...env } });
        let out = "";

        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.on("close", (code) => resolve({ code: code ?? 1, out }));
    });

/** The machine as the engine reaches it: its scripts run here with its home and PATH; DevTools' port is `cdp`'s. */
function access(box: Box, cdp: FakeCdp | undefined, env: Record<string, string> = {}): MachineAccess {
    return {
        name: "devbox",
        home: box.home,
        run: (script) => run(script, box, env),
        writeFile: async (path, bytes) => {
            mkdirSync(join(path, ".."), { recursive: true });
            writeFileSync(path, bytes);
        },
        forward: async () => ({ port: cdp?.port ?? 1, close: () => {} }),
    };
}

const stop = (box: Box) => run(`pkill -f -- "$HOME/.pi/mobile/browser/profile"; true`, box);

test("your Chrome: the profile the owner chose (not the one used last) is copied without caches, sessions or locks, and Google Chrome starts on the copy with only DevTools' port and the copy; another chosen, it starts again on that one's copy; the person's profile is only read, and the copy goes when it stops", async () => {
    const box = machine();
    const cdp = new FakeCdp();

    fakes.push(cdp);
    await cdp.listen();
    cleanups.push(() => void stop(box));

    const before = listing(box.source);
    // Stealth on and Chrome features set: neither reaches your Chrome's command line.
    // Its name as typed on a phone's keyboard may come decomposed (NFD): the same name.
    let chosen = "Tuấn".normalize("NFD");
    const engine = new MachineEngine(access(box, cdp), { mode: () => "user", platform: "linux", prepare: () => "export DISPLAY=:99", features: () => ["CanvasDrawElement"], chromeProfile: () => chosen });

    await engine.tabs();
    assert.equal(engine.visibleOn, "devbox", "a window someone at the machine may use");

    const copy = join(box.home, ".pi/mobile/browser", USER_COPY);

    const args = box.args();

    assert.equal(args.length, 3, args.join(" "));
    assert.match(args[0]!, /^--remote-debugging-port=([2-5]\d{4})$/, "a fixed port: port 0 sets navigator.webdriver");
    assert.deepEqual(args.slice(1), [`--user-data-dir=${copy}`, "about:blank"], "nothing but DevTools' port and the copy");
    assert.equal(readFileSync(join(box.home, ".pi/mobile/browser/user-port"), "utf8").trim(), args[0]!.split("=")[1]);

    const copied = listing(copy).map((line) => line.split("\t")[0] ?? "");

    for (const kept of ["Profile 2/Cookies", "Profile 2/Network/Cookies", "Profile 2/Login Data", "Profile 2/Preferences", "Profile 2/Local Storage/leveldb/000003.log", "Profile 2/Service Worker/Database/000001.log", "Local State", "First Run"]) {
        assert.ok(copied.includes(kept), `${kept} copied: ${copied.join(", ")}`);
    }

    for (const left of copied) {
        assert.ok(!/(^|\/)(Cache|Code Cache|GPUCache|CacheStorage|Sessions|Current Session|LOCK|SingletonLock|lockfile)(\/|$)/.test(left), `${left} left out`);
        assert.ok(!left.startsWith("Default/") && !left.startsWith("Profile 3/"), "only the profile chosen");
    }

    assert.ok(COPY_EXCLUDES.includes("Singleton*"));
    assert.deepEqual(JSON.parse(readFileSync(join(copy, "Local State"), "utf8")), {
        os_crypt: { encrypted_key: "RFBBUEk=", app_bound_encrypted_key: "QVBQQg==" },
        profile: { last_used: "Profile 2", last_active_profiles: ["Profile 2"], profiles_order: ["Profile 2"], info_cache: { "Profile 2": { name: "Tuấn", user_name: "tuan@example.com" } } },
    });
    assert.deepEqual(JSON.parse(readFileSync(join(copy, "Profile 2/Preferences"), "utf8")), { profile: { exit_type: "Normal", exited_cleanly: true, name: "Tuấn" } }, "no Restore pages? bubble");
    assert.equal(readFileSync(join(copy, "Profile 2/Cookies"), "utf8"), "my cookies");
    assert.ok(!existsSync(join(box.home, ".pi/mobile/browser/local-state.json")), "the staged Local State went into the copy");
    assert.deepEqual(listing(box.source), before, "the person's profile is only read");

    // Kept while it runs: no second copy.
    writeFileSync(join(copy, "Profile 2/marker"), "still the same copy");
    await new MachineEngine(access(box, cdp), { mode: () => "user", platform: "linux", prepare: () => "export DISPLAY=:99", chromeProfile: () => "Tuấn" }).tabs();
    assert.ok(existsSync(join(copy, "Profile 2/marker")));
    assert.ok(!existsSync(join(box.home, ".pi/mobile/browser/local-state.json")));

    // Another chosen (by its folder): Chrome there stops, and starts again on that one's copy.
    chosen = "Profile 3";
    await engine.tabs();
    assert.equal(readFileSync(join(copy, "Profile 3/Cookies"), "utf8"), "bear cookies");
    assert.ok(!existsSync(join(copy, "Profile 2")), "the copy before went");
    assert.equal(JSON.parse(readFileSync(join(copy, "Local State"), "utf8")).profile.last_used, "Profile 3");

    await engine.close();
    assert.ok(!existsSync(copy), "the copy goes when Pi's browser there stops");
    assert.deepEqual(listing(box.source), before);
});

test("your Chrome's launch script: no flag of stealth, automation, headless or first run, also with stealth on; on Windows the one-shot task gets only DevTools' port and the copy", () => {
    const script = launchScript({ mode: "user", stealth: true, source: "/home/me/.config/google-chrome", profile: "Default", ports: [40001, 40002] });
    const start = script.split("\n").find((line) => line.includes('"$C" --remote-debugging-port='));

    assert.equal(start, '( $S "$C" --remote-debugging-port=$PORT --user-data-dir="$U" about:blank >"$P/chrome.log" 2>&1 </dev/null & echo $! >"$P/chrome.pid" )');
    assert.match(script, /for p in 40001 40002; do/);
    assert.doesNotMatch(script, /--headless|--enable-automation|--disable-blink-features|--enable-unsafe-swiftshader|--window-size|--no-first-run|--no-sandbox|--user-agent|--enable-features|--disable-gpu|--remote-debugging-port=0|--screen-info/);
    assert.match(script, /^STEALTH=on2$/m, "stealth stays in the page's world only");
    assert.throws(() => launchScript({ mode: "user", features: ["CanvasDrawElement"], source: "/s", profile: "Default", ports: [40001] }), /no Chrome features/);
    assert.throws(() => launchScript({ mode: "user", ports: [40001] }), /needs where it is and which/);
    assert.throws(() => launchScript({ mode: "user", source: "/s", profile: "Default" }), /fixed DevTools port/);
    assert.throws(() => launchScript({ mode: "user", source: "/s", profile: "Default", ports: [0] }), /fixed DevTools port/);

    const windows = launchScript({ mode: "user", windows: true, source: "/c/Users/me/AppData/Local/Google/Chrome/User Data", profile: "Default", ports: [40001] });
    const powershell = Buffer.from(/-EncodedCommand (\S+)/.exec(windows)?.[1] ?? "", "base64").toString("utf16le");

    assert.match(powershell, /\$arguments = \('--remote-debugging-port=\{1\} --user-data-dir="\{0\}" about:blank' -f \$env:PI_PROFILE, \$env:PI_PORT\)/);
    assert.match(powershell, /Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 -Uri \$url/, "waits for the fixed port to answer");
    assert.doesNotMatch(powershell, /PI_FLAGS|--no-first-run/);
    assert.match(windows, /PI_PORT="\$PORT"/);
    assert.doesNotMatch(windows, /PI_FLAGS=/);
    assert.match(windows, new RegExp(`cygpath -w "\\$P/${USER_COPY}"`));
    assert.match(chromeProfileScript(true), /AppData\/Local\/Google\/Chrome\/User Data/);
});

test("your Chrome's profile: the one chosen by its name (any capitals, composed or not) or folder, never one picked; none, none by that name, or two by it refused with the profiles there; its Local State knows only it, with its keys", () => {
    const state = JSON.stringify({
        os_crypt: { encrypted_key: "K" },
        profile: {
            last_used: "Profile 9",
            profiles_order: ["Profile 9", "Default"],
            info_cache: { Default: { name: "Tuấn" }, "Profile 9": { name: "Khách A" }, "Profile 4": { name: "Gấu" }, "Profile 5": { name: "Shop" }, "Profile 6": { name: "Shop" }, "Profile 7": {} },
        },
    });
    const profiles = chromeProfilesOf(state);

    assert.deepEqual(profiles, [
        { folder: "Profile 9", name: "Khách A" },
        { folder: "Default", name: "Tuấn" },
        { folder: "Profile 4", name: "Gấu" },
        { folder: "Profile 5", name: "Shop" },
        { folder: "Profile 6", name: "Shop" },
        { folder: "Profile 7", name: "Profile 7" },
    ]);

    const folder = (wanted: string | undefined) => {
        const chosen = chooseChromeProfile(profiles, wanted);

        return "profile" in chosen ? chosen.profile.folder : chosen.problem;
    };

    assert.equal(folder("Tuấn"), "Default");
    assert.equal(folder(" Tuấn ".normalize("NFD")), "Default", "decomposed, with spaces");
    assert.equal(folder("tuấn"), "Default", "other capitals");
    assert.equal(folder("Profile 4"), "Profile 4", "by its folder");
    assert.equal(folder(undefined), "none", "never the one used last");
    assert.equal(folder(""), "none");
    assert.equal(folder("Tuan"), "unknown");
    assert.equal(folder("Shop"), "twice");
    assert.equal(folder("Profile 6"), "Profile 6", "one of two by its folder");

    const none = chooseChromeProfile(profiles, undefined);
    const twice = chooseChromeProfile(profiles, "Shop");

    assert.ok(!("profile" in none) && !("profile" in twice));
    assert.equal(
        profileProblem("laptop", undefined, none),
        'Pi\'s browser as your Chrome on laptop copies one Chrome profile, and none is chosen: Pi\'s browser does not pick one itself. Choose it in Settings › Machines › laptop › Chrome profile, or the setting browser.chromeProfile with target laptop. Its Chrome profiles: "Khách A", "Tuấn", "Gấu", "Shop" (Profile 5), "Shop" (Profile 6), "Profile 7".',
    );
    assert.match(profileProblem("laptop", "Shop", twice), /^laptop has 2 Chrome profiles named "Shop" \(Profile 5, Profile 6\): choose one by its folder/);
    assert.match(profileProblem("laptop", "Tuan", chooseChromeProfile(profiles, "Tuan") as typeof none), /^laptop has no Chrome profile "Tuan": choose one of its profiles in .*Its Chrome profiles: "Khách A", "Tuấn"/);
    assert.match(profileNames(Array.from({ length: 45 }, (_, i) => ({ folder: `Profile ${i}`, name: `P${i}` }))), /"P39", and 5 more$/);

    assert.deepEqual(JSON.parse(copyLocalState(state, "Default").localState), {
        os_crypt: { encrypted_key: "K" },
        profile: { last_used: "Default", last_active_profiles: ["Default"], profiles_order: ["Default"], info_cache: { Default: { name: "Tuấn" } } },
    });
    assert.throws(() => copyLocalState(state, "../x"), /folder has a name Pi's browser does not copy/);
    assert.throws(() => copyLocalState(state, "a'b"), /folder has a name/);
    assert.throws(() => copyLocalState("{", "Default"), /not JSON/);
    assert.throws(() => chromeProfilesOf("{"), /not JSON/);
});

test("your Chrome says what is missing: a profile chosen (with the profiles there), Google Chrome itself (not Chromium), a Chrome profile, a copy that cannot be read, a root user", async () => {
    // null: none chosen.
    const said = async (box: Box, chromeProfile: string | null = "Tuấn") =>
        new MachineEngine(access(box, undefined), { mode: () => "user", platform: "linux", prepare: () => "export DISPLAY=:99", chromeProfile: () => chromeProfile ?? undefined }).tabs().then(() => "", (error: Error) => error.message);

    // None chosen, or none by that name: refused before anything is copied or started, with the profiles there.
    const unchosen = machine();

    assert.match(await said(unchosen, null), /^Pi's browser as your Chrome on devbox copies one Chrome profile, and none is chosen: .* Its Chrome profiles: "Work", "Tuấn", "Gấu"\.$/);
    assert.match(await said(unchosen, "Khách"), /^devbox has no Chrome profile "Khách": .* Its Chrome profiles: "Work", "Tuấn", "Gấu"\.$/);
    assert.ok(!existsSync(join(unchosen.home, ".pi/mobile/browser", USER_COPY)), "nothing copied");
    assert.ok(!existsSync(join(unchosen.home, ".pi/mobile/browser/local-state.json")), "nothing staged");
    assert.throws(() => unchosen.args(), /ENOENT/, "Chrome never started");

    const chromium = machine({ chrome: "chromium" });

    assert.match(await said(chromium), /devbox has no Google Chrome, which Pi's browser as your Chrome runs: install Google Chrome there/);

    const empty = machine();

    execFileSync("rm", ["-rf", empty.source]);
    assert.match(await said(empty), /devbox has no Google Chrome profile to copy \(.*\.config\/google-chrome\): open Google Chrome there once/);
    assert.equal((await run(chromeProfileScript(false), empty)).code, LAUNCH_EXIT.noProfile);

    const locked = machine();

    chmodSync(join(locked.profile, "Login Data"), 0o000);

    if (process.getuid?.() !== 0) {
        assert.match(await said(locked), /could not copy your Chrome profile on devbox: .*Login Data.*close it there/);
        assert.ok(!existsSync(join(locked.home, ".pi/mobile/browser", USER_COPY)), "no half copy left");
    }

    chmodSync(join(locked.profile, "Login Data"), 0o644);

    const root = machine({ root: true });

    assert.match(await said(root), /does not run as root on devbox: Chrome needs --no-sandbox/);

    assert.match(await said(machine({ curl: false })), /needs curl on devbox, to find a free port/);

    const headless = machine();
    const noDisplay = await new MachineEngine(access(headless, undefined), { mode: () => "user", platform: "linux", chromeProfile: () => "Tuấn" }).tabs().then(() => "", (error: Error) => error.message);

    assert.match(noDisplay, /devbox has no display for Pi's browser's window/);
    assert.ok(!existsSync(join(headless.home, ".pi/mobile/browser", USER_COPY)), "nothing copied without a screen to show it on");
    assert.ok(!existsSync(join(headless.home, ".pi/mobile/browser/local-state.json")), "the staged Local State does not stay behind");
});

// A real Google Chrome on a virtual screen (Xvfb): the person's profile made by Chrome itself, a cookie in it, then
// Pi's browser as your Chrome on that machine.
const google = (() => {
    try {
        execFileSync("which", ["google-chrome"], { stdio: "ignore" });
        execFileSync("which", ["Xvfb"], { stdio: "ignore" });

        return true;
    } catch {
        return false;
    }
})();

test("with Google Chrome: your Chrome runs with no --enable-automation or --headless, navigator.webdriver is false, and the person's cookie is there", { skip: google ? false : "no Google Chrome and Xvfb here (the devbox runs it)" }, async () => {
    const number = [...Array(40).keys()].map((each) => 140 + each).find((each) => !existsSync(`/tmp/.X11-unix/X${each}`) && !existsSync(`/tmp/.X${each}-lock`));
    const display = `:${number}`;
    const xvfb: ChildProcess = spawn("Xvfb", [display, "-screen", "0", "1920x1080x24", "-nolisten", "tcp"], { stdio: "ignore" });

    cleanups.push(() => xvfb.kill());
    await until(() => existsSync(`/tmp/.X11-unix/X${number}`), "the virtual screen", 10_000);

    const home = mkdtempSync(join(tmpdir(), "pi-yours-real-"));
    const source = join(home, ".config/google-chrome");
    const env = { ...process.env, HOME: home, DISPLAY: display } as Record<string, string>;

    delete env.XDG_CONFIG_HOME;
    delete env.CHROME_CONFIG_HOME;
    const server: Server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>Probe</title><p>hello</p>");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => server.close());

    const site = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;

    // The person's own Chrome, once: its profile, signed in to the site (a cookie), closed as a person closes it.
    // Chrome refuses DevTools on its default user data dir ("DevTools remote debugging requires a non-default data
    // directory", Chrome 157, measured), so the person's profile is made elsewhere and moved to where Chrome keeps it.
    // Used before: past its first run (Chrome 157 with a window on a fresh profile opens no DevTools port until its
    // welcome is through, measured).
    const made = join(home, "made");

    mkdirSync(made, { recursive: true });
    writeFileSync(join(made, "First Run"), "");
    const own = spawn("google-chrome", ["--remote-debugging-port=0", `--user-data-dir=${made}`, "about:blank"], { env, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";

    own.stderr?.on("data", (chunk: Buffer) => (said += chunk.toString()));
    await until(() => existsSync(join(made, "DevToolsActivePort")) && readFileSync(join(made, "DevToolsActivePort"), "utf8").includes("\n"), "the person's Chrome", 30_000).catch((error: Error) => {
        throw new Error(`${error.message}: ${said.slice(-800)}`);
    });
    const ownPort = Number(readFileSync(join(made, "DevToolsActivePort"), "utf8").split("\n")[0]);
    const ownBrowser = await Cdp.connect({ url: ((await (await fetch(`http://127.0.0.1:${ownPort}/json/version`)).json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl });

    await ownBrowser.send("Storage.setCookies", { cookies: [{ name: "pi_session", value: "signed-in", domain: "127.0.0.1", path: "/", expires: Math.floor(Date.now() / 1000) + 86_400 }] });
    await ownBrowser.send("Browser.close").catch(() => {});
    await new Promise((resolve) => own.once("exit", resolve));
    // Chrome made only its crash reports there.
    rmSync(source, { recursive: true, force: true });
    mkdirSync(join(source, ".."), { recursive: true });
    renameSync(made, source);

    for (const lock of ["SingletonLock", "SingletonSocket", "SingletonCookie", "DevToolsActivePort"]) {
        rmSync(join(source, lock), { force: true });
    }

    assert.ok(existsSync(join(source, "Default/Cookies")), "Chrome wrote its cookies");
    const before = listing(source);

    const machineAccess: MachineAccess = {
        name: "devbox",
        home,
        run: (script) =>
            new Promise((resolve) => {
                const child = spawn("sh", ["-c", script], { env });
                let out = "";

                child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
                child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
                child.on("close", (code) => resolve({ code: code ?? 1, out }));
            }),
        writeFile: async (path, bytes) => {
            mkdirSync(join(path, ".."), { recursive: true });
            writeFileSync(path, bytes);
        },
        forward: async (port) => ({ port, close: () => {} }),
    };
    // Not chosen: refused, naming the profiles Chrome made (its first, in Default).
    const refused = await new MachineEngine(machineAccess, { mode: () => "user", platform: "linux", prepare: () => `export DISPLAY=${display}` }).tabs().then(() => "", (error: Error) => error.message);

    assert.match(refused, /none is chosen: .*Its Chrome profiles: "[^"]+"\.$/, refused);
    // Chosen by its folder.
    const engine = new MachineEngine(machineAccess, { mode: () => "user", platform: "linux", prepare: () => `export DISPLAY=${display}`, stealth: () => true, chromeProfile: () => "Default" });

    cleanups.push(() => void engine.close().catch(() => {}));

    try {
        const [tab] = await engine.tabs();
        // Chrome's browser process: the oldest on the copy (its renderers and GPU process come after it).
        const pid = execFileSync("pgrep", ["-o", "-f", `user-data-dir=${home}/.pi/mobile/browser/${USER_COPY}`]).toString().trim();
        const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim();

        assert.doesNotMatch(command, /--enable-automation|--headless|--remote-debugging-pipe|--disable-blink-features|--no-sandbox/, command);
        assert.match(command, new RegExp(`--remote-debugging-port=[1-9]\\d{4} --user-data-dir=${home}/\\.pi/mobile/browser/${USER_COPY} about:blank$`), command);

        const page = await engine.connect(tab!);

        try {
            await page.send("Page.enable");
            await page.send("Page.navigate", { url: site });
            await new Promise((resolve) => setTimeout(resolve, 1500));

            const seen = (await page.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "JSON.stringify([navigator.webdriver, document.cookie, navigator.userAgent])", returnByValue: true })).result.value;
            const [webdriver, cookie, agent] = JSON.parse(seen) as [boolean, string, string];

            assert.equal(webdriver, false, seen);
            assert.equal(cookie, "pi_session=signed-in", "the person's sign-in came with the copy");
            assert.doesNotMatch(agent, /Headless/);
        } finally {
            page.close();
        }
    } finally {
        await engine.close();
    }

    assert.ok(!existsSync(join(home, ".pi/mobile/browser", USER_COPY)), "the copy went");
    // Chrome on Linux keeps every Chrome's crash reports (its Crashpad database) in ~/.config/google-chrome/Crash
    // Reports, whatever its user data dir: Chrome's own, not the profile.
    const profileOnly = (lines: string[]) => lines.filter((line) => !line.startsWith("Crash Reports/"));

    assert.deepEqual(profileOnly(listing(source)), profileOnly(before), "the person's profile was only read");
});
