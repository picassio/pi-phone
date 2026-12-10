/**
 * Pi's browser against public bot detectors (PP-619), on the computer this runs on, as a machine's: the machine engine
 * (`MachineEngine`) with its real launch script, run here with sh, in a home of its own, seen through a session's view of
 * it (`SessionEngine`) as the app's `browser_open machine:` is (PP-625: the engine alone passed while the app's pages had
 * no stealth). Stealth on or off, headless or as a window (on a display: Xvfb's), at a desktop's size or a phone's (the
 * app's default). For each detector: a picture of the whole page and its text.
 *
 *   node scripts/stealth-detectors.ts --stealth on --mode headless --size phone --out docs/stealth/after-headless
 *   DISPLAY=:99 node scripts/stealth-detectors.ts --stealth off --mode window --out docs/stealth/before-window
 *
 * Detectors: bot.sannysoft.com and arh.antoinevastel.com/bots/areyouheadless by default; --sites a,b for others
 * (creepjs, browserleaks-webrtc).
 */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

if (values.out === undefined || !["on", "off"].includes(values.stealth) || !["headless", "window"].includes(values.mode) || !["phone", "desktop"].includes(values.size)) {
    throw new Error("Give --out <folder>, --stealth on|off and --mode headless|window.");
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
const engine = new MachineEngine(access, {
    mode: () => values.mode as "headless" | "window",
    platform: "linux",
    prepare: () => (process.env.DISPLAY === undefined ? "" : `export DISPLAY=${process.env.DISPLAY}`),
    stealth: () => values.stealth === "on",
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
