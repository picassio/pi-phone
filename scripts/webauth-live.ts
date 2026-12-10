/**
 * Live checks of a web account site on this computer (PP-632's evidence), without the app: the site's own Chrome as
 * the app starts it on a machine (`MachineEngine`, a window, stealth's flags, `~/.pi/mobile/webauth/<site>`), on this
 * computer's display (`DISPLAY`, or an Xvfb it starts on :99), and the site's provider in its work tab.
 *
 *   node scripts/webauth-live.ts check            whether the profile is signed in (loads gemini.google.com)
 *   node scripts/webauth-live.ts chat "<text>"     one chat, its text as it streams, with times
 *   node scripts/webauth-live.ts stop "<text>"     a chat stopped after its first text: the tab's request is aborted
 *   node scripts/webauth-live.ts close            stop the site's Chrome (its profile stays)
 *
 * It signs nobody in: the owner signs in through the app (app_action webauth.signIn), on the machine the setting
 * webauth.machine names. Run it there, as that user, after that.
 */
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { MachineEngine } from "../src/server/browser/machine-engine.ts";
import { WebAuthProfiles, webauthDir } from "../src/server/webauth/profiles.ts";
import { GeminiSite } from "../src/server/webauth/providers/gemini.ts";

const [action = "check", text = "Say hello in five words."] = process.argv.slice(2);
const display = process.env.DISPLAY ?? ":99";

if (process.env.DISPLAY === undefined && spawnSync("sh", ["-c", "[ -e /tmp/.X11-unix/X99 ]"]).status !== 0) {
    spawn("Xvfb", [":99", "-screen", "0", "1366x900x24"], { detached: true, stdio: "ignore" }).unref();
    await new Promise((resolve) => setTimeout(resolve, 1000));
}

const profiles = new WebAuthProfiles(
    (site) =>
        new MachineEngine(
            {
                name: "this computer",
                home: homedir(),
                run: async (script, timeout) => {
                    const done = spawnSync("sh", ["-c", script], { cwd: homedir(), encoding: "utf8", timeout: timeout * 1000 });

                    return { code: done.status ?? 1, out: `${done.stdout ?? ""}${done.stderr ?? ""}` };
                },
                writeFile: async (path, bytes) => {
                    mkdirSync(dirname(path), { recursive: true });
                    writeFileSync(path, bytes);
                },
                forward: async (port) => ({ port, close: () => {} }),
            },
            { mode: () => "window", prepare: () => `export DISPLAY=${display}`, stealth: () => true, dir: webauthDir(site), log: (line) => console.error(line) },
        ),
);
const site = new GeminiSite(() => profiles.workTab("gemini"));
const started = Date.now();
const at = () => `${((Date.now() - started) / 1000).toFixed(2)}s`;

try {
    if (action === "check") {
        console.log(JSON.stringify(await site.check()));
    } else if (action === "chat" || action === "stop") {
        const stop = new AbortController();
        let chars = 0;

        try {
            for await (const event of site.chat([{ role: "user", content: text }], { tools: [], signal: stop.signal })) {
                if (event.type === "text") {
                    chars += event.text.length;
                    console.log(`${at()} +${event.text.length} ${JSON.stringify(event.text.slice(0, 80))}`);

                    if (action === "stop") {
                        stop.abort(new Error("stopped by the probe"));
                    }
                } else {
                    console.log(`${at()} tools ${JSON.stringify(event.calls)}`);
                }
            }

            console.log(`${at()} done, ${chars} characters`);
        } catch (error) {
            console.log(`${at()} ended: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
        }

        if (action === "stop") {
            // What the tab still has of the request: nothing, once it is aborted and forgotten.
            const tab = await profiles.workTab("gemini");
            const left = await tab.evaluate<string[]>("Object.keys(globalThis).filter((key) => key.startsWith('__piWebAuth'))");

            console.log(`requests left in the tab: ${JSON.stringify(left)}`);
        }
    } else if (action === "close") {
        await profiles.close(["gemini"]);
        console.log("closed");
    } else {
        throw new Error(`No action ${action}: check, chat, stop or close.`);
    }
} finally {
    process.exit(0);
}
