/**
 * Pi's browser against public bot detectors (PP-619), on the computer this runs on, as a machine's: the machine engine
 * (`MachineEngine`) with its real launch script, run here with sh, in a home of its own, seen through a session's view of
 * it (`SessionEngine`) as the app's `browser_open machine:` is (PP-625: the engine alone passed while the app's pages had
 * no stealth). Stealth on or off, headless or as a window (on a display: Xvfb's), at a desktop's size or a phone's (the
 * app's default). For each detector: a picture of the whole page and its text.
 *
 *   node scripts/stealth-detectors.ts --stealth on --mode headless --size phone --out docs/stealth/after-headless
 *   DISPLAY=:99 node scripts/stealth-detectors.ts --stealth off --mode window --out docs/stealth/before-window
 *   DISPLAY=:99 node scripts/stealth-detectors.ts --stealth on --mode user --out docs/stealth/user
 *
 * `--mode user` (PP-621, your Chrome): the home gets a person's Google Chrome profile first, made by Google Chrome itself
 * (a window for a few seconds, then closed), which Pi's browser copies as it would a person's.
 *
 * Detectors: bot.sannysoft.com and arh.antoinevastel.com/bots/areyouheadless by default; --sites a,b for others
 * (creepjs, browserleaks-webrtc).
 */
import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type MachineAccess, MachineEngine } from "../src/server/browser/machine-engine.ts";
import { PiBrowser } from "../src/server/browser/pi-browser.ts";
import { SessionEngine, TabOwners } from "../src/server/browser/session-engine.ts";

const SITES: Record<string, { url: string; wait: number }> = {
    sannysoft: { url: "https://bot.sannysoft.com/", wait: 8 },
    areyouheadless: { url: "https://arh.antoinevastel.com/bots/areyouheadless", wait: 6 },
    creepjs: { url: "https://abrahamjuliot.github.io/creepjs/", wait: 10 },
    "browserleaks-webrtc": { url: "https://browserleaks.com/webrtc", wait: 8 },
    // Cloudflare Turnstile with a real sitekey (PP-618: the demo's always-pass key tells nothing).
    "turnstile-managed": { url: "https://peet.ws/turnstile-test/managed.html", wait: 12 },
    "turnstile-noninteractive": { url: "https://peet.ws/turnstile-test/non-interactive.html", wait: 12 },
};

const { values } = parseArgs({
    options: {
        stealth: { type: "string", default: "on" },
        mode: { type: "string", default: "headless" },
        out: { type: "string" },
        sites: { type: "string", default: "sannysoft,areyouheadless" },
        size: { type: "string", default: "desktop" },
    },
});

if (values.out === undefined || !["on", "off"].includes(values.stealth) || !["headless", "window", "user"].includes(values.mode) || !["phone", "desktop"].includes(values.size)) {
    throw new Error("Give --out <folder>, --stealth on|off, --mode headless|window|user and --size phone|desktop.");
}

const out = values.out;
const home = mkdtempSync(join(tmpdir(), "pi-stealth-home-"));
const access: MachineAccess = {
    name: "this computer",
    home,
    run: (script, timeoutSeconds) =>
        new Promise((resolve) => {
            execFile("sh", ["-c", script], { env: { ...process.env, HOME: home }, timeout: timeoutSeconds * 1000 }, (error, stdout, stderr) => {
                resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, out: `${stdout}${stderr}` });
            });
        }),
    writeFile: async (path, bytes) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
    },
    readFile: async (path) => readFileSync(path),
    forward: async (port) => ({ port, close: () => {} }),
};
// Your Chrome (PP-621): a person's profile where Google Chrome keeps it, made by Google Chrome on a folder of its own (it
// refuses DevTools on its default one, but this needs none), past its first run, then moved there.
if (values.mode === "user") {
    const made = join(home, "made");

    mkdirSync(made, { recursive: true });
    writeFileSync(join(made, "First Run"), "");
    const chrome = spawn("google-chrome", [`--user-data-dir=${made}`, "about:blank"], { env: { ...process.env, HOME: home }, stdio: "ignore" });

    await new Promise((resolve) => setTimeout(resolve, 6000));
    chrome.kill("SIGTERM");
    await new Promise((resolve) => chrome.once("exit", resolve));
    rmSync(join(home, ".config/google-chrome"), { recursive: true, force: true });
    mkdirSync(join(home, ".config"), { recursive: true });
    renameSync(made, join(home, ".config/google-chrome"));
}

const engine = new MachineEngine(access, {
    mode: () => values.mode as "headless" | "window" | "user",
    platform: "linux",
    prepare: () => (process.env.DISPLAY === undefined ? "" : `export DISPLAY=${process.env.DISPLAY}`),
    stealth: () => values.stealth === "on",
    // Your Chrome copies the profile chosen, never one it picks: the one Google Chrome made above, by its folder.
    chromeProfile: () => "Default",
});
// As the app's `#makeBrowser` makes it for `browser_open machine:`.
const browser = new PiBrowser({
    engine: new SessionEngine(engine, "machine:here", 1, new TabOwners(undefined)),
    place: "machine:here",
    where: "this computer",
    session: 1,
    changed: () => {},
    frame: () => {},
    log: (line) => console.error(line),
});

mkdirSync(out, { recursive: true });

try {
    await browser.resize(1, values.size as "phone" | "desktop");

    for (const name of values.sites.split(",")) {
        const site = SITES[name];

        if (site === undefined) {
            throw new Error(`No detector ${name}: ${Object.keys(SITES).join(", ")}.`);
        }

        await browser.open(1, site.url);
        await browser.wait(1, { seconds: site.wait });

        const text = await browser.text(1, 60_000);
        const shot = await browser.screenshot(1, { png: true, full: true });

        writeFileSync(join(out, `${name}.txt`), "text" in text ? text.text : text.withheld);

        if ("data" in shot) {
            writeFileSync(join(out, `${name}.png`), Buffer.from(shot.data, "base64"));
        }

        console.log(`${name}: saved`);
    }
} finally {
    await browser.close();
    await engine.close();
}
