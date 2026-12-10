/**
 * Pi's browser on a machine (owner's decisions of 2026-10-20): for a session working there, a headless Chrome on that
 * machine, reached through an ssh forward of its DevTools port (`forwards.ts`, as the Ports sheet opens ports). The
 * machine's own Chrome or Chromium (or Edge on Windows) when it has one, else the "Chrome (headless)" machine tool
 * (`machine-tools.ts`). Its profile stays in `~/.pi/mobile/browser` (sign-ins last, as on the phone), and Chrome keeps
 * running between Pi's actions and across server restarts. It may open the machine's own addresses (its dev servers):
 * it has no pi-phone sign-in to misuse.
 *
 * Window mode (PP-274, the machine's setting `browser.machineMode`): the same Chrome and profile, started without
 * `--headless`, as a window on the machine's screen that the owner can watch and use there. On Linux in the desktop the
 * machine's desktop setup line names (computer control's, `DISPLAY` and the rest); on Windows in the owner's signed-in
 * desktop session (sshd's commands run in session 0, which has no screen) through a one-shot scheduled task, as
 * computer control's bridge (PP-179) gets there; macOS later.
 *
 * Chrome features (PP-454, the owner's setting `browser.chromeFeatures`): feature names every Chrome started here gets as
 * `--enable-features`, such as CanvasDrawElement (HTML-in-Canvas, Chrome 155). pi-phone passes no other
 * `--enable-features` here, and Chrome takes only the last one given, so this is the whole list. A Chrome running with
 * other features (the setting changed while pi-phone was away) starts again, as one in the other mode does.
 */
import http from "node:http";
import { encodePowerShell } from "../computer-windows.ts";
import { Cdp } from "./cdp.ts";
import type { BrowserPage, PictureOptions, StealthOptions } from "./page.ts";
import { shellFlags, STEALTH_FLAGS } from "./stealth/flags.ts";
import { type BrowserFacts, type BrowserFamily, desktopIdentity, factsOf, familyOf, probeEndpoint } from "./stealth/identity.ts";
import { workerPreload } from "./stealth/preload.ts";
import { coverWorkers } from "./stealth/workers.ts";
import type { BrowserEngine, EngineDownloads } from "./pi-browser.ts";

/** What the engine needs of the machine: run a script there, write a file there, and open one of its ports here. */
export type MachineAccess = {
    /** The machine's name, for messages. */
    name: string;
    /** Its home, as its paths are written (`/home/me`, `C:/Users/me`). */
    home: string;
    /** Run a script there with sh (Git Bash on Windows): its exit code and output. */
    run(script: string, timeoutSeconds: number): Promise<{ code: number; out: string }>;
    writeFile(path: string, bytes: Uint8Array): Promise<void>;
    /** Read a file there (a download, PP-376): the app's access has it; without it, downloads are not kept. */
    readFile?(path: string): Promise<Uint8Array>;
    /** Port `port` of the machine, open here: the port here, and how to close it. */
    forward(port: number): Promise<{ port: number; close(): void }>;
};

/**
 * The machine's window mode setting, its system, and its desktop setup line, as they are now (PP-274); and the Chrome
 * features its Chrome starts with (`browser.chromeFeatures`, PP-454).
 */
export type WindowOptions = {
    mode?: () => MachineBrowserMode;
    platform?: string;
    prepare?: () => string;
    features?: () => readonly string[];
    /** The setting `browser.stealth` now (PP-619): Chrome starts with stealth's flags when it is on; without it, never. */
    stealth?: () => boolean;
    /** The server's log: what stealth could not read, once (its browser works on without that part). */
    log?: (line: string) => void;
};

/** Where the browser keeps its things on the machine, under its home. */
export const BROWSER_DIR = ".pi/mobile/browser";

/**
 * Stop every Chrome started on the browser's profile (`$P/profile`, pi-phone's own), and forget its port: by its
 * command line, not a pid file (on Windows, Git Bash cannot see a pid an earlier shell started). Then its locks go.
 */
const STOP = [
    "if command -v powershell.exe >/dev/null 2>&1; then",
    `  powershell.exe -NoProfile -Command 'Get-CimInstance Win32_Process | Where-Object { $_.Name -match "chrome|msedge" -and $_.CommandLine -like "*mobile*browser*profile*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }' >/dev/null 2>&1 && sleep 1`,
    "else",
    '  pkill -f -- "user-data-dir=$P/profile" 2>/dev/null && sleep 1',
    "fi",
    'rm -f "$P/profile/DevToolsActivePort" "$P/chrome.pid" "$P/profile/SingletonLock" "$P/profile/SingletonSocket" "$P/profile/SingletonCookie"',
];

/** The script that stops the browser's Chrome on the machine (its profile stays). */
export function stopScript(): string {
    return [`P="$HOME/${BROWSER_DIR}"`, ...STOP, 'rm -f "$P/mode" "$P/features" "$P/stealth" "$P/binary" "$P/agent" "$P/facts.json"', "true"].join("\n");
}

/** At most this many Chrome features (`browser.chromeFeatures`, PP-454). */
export const CHROME_FEATURES_MAX = 10;

/**
 * The Chrome features the owner wrote (`browser.chromeFeatures`, PP-454): names separated by commas or spaces, each of
 * letters, digits and underscores (so they go into the launch script as they are), at most `CHROME_FEATURES_MAX`, each
 * once; empty or none for none. Or what is wrong: the names that are not names, or too many.
 */
export function parseChromeFeatures(value: string): { features: string[] } | { bad: string[] } | { tooMany: number } {
    const text = value.trim();

    if (/^(none|null|off|-|)$/i.test(text)) {
        return { features: [] };
    }

    const names = [...new Set(text.split(/[\s,]+/).filter((each) => each !== ""))];
    const bad = names.filter((each) => !/^[A-Za-z0-9_]+$/.test(each));

    if (bad.length > 0) {
        return { bad };
    }

    return names.length > CHROME_FEATURES_MAX ? { tooMany: names.length } : { features: names };
}

/** Chrome's flag for `features`, with the space before it, or "" for none. */
const featuresFlag = (features: readonly string[]): string => (features.length === 0 ? "" : ` --enable-features=${features.join(",")}`);

/** How a machine's Chrome runs (`browser.machineMode`): headless (the default), or as a window on its screen. */
export type MachineBrowserMode = "headless" | "window";
export const MACHINE_BROWSER_MODES: readonly MachineBrowserMode[] = ["headless", "window"];

/**
 * Flags that keep a window's page drawing and its timers running while the window is covered or minimised: the panel's
 * frames come from it.
 */
export const WINDOW_FLAGS = "--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling";

/** How the launch script ends when window mode cannot start, besides 5 (no Chrome) and 6 (Chrome did not start). */
export const LAUNCH_EXIT = { noDisplay: 7, shellOnly: 8, notLoggedOn: 21, locked: 23 } as const;

/** The one-shot task that starts Chrome in the owner's desktop session on Windows; removed once Chrome runs. */
export const WINDOWS_BROWSER_TASK = "pi-phone browser";

/**
 * The PowerShell that starts Chrome as a window in the owner's signed-in desktop session on Windows (PP-274): a
 * scheduled task as the user, Interactive ("only when the user is logged on": no password) and Limited (never elevated),
 * started once and unregistered as soon as Chrome wrote its DevTools port. Chrome's path, its profile and its flags come
 * in `PI_CHROME`, `PI_PROFILE` and `PI_FLAGS`. Exits 21 when nobody is signed in to a desktop, 23 when it is locked.
 */
export function windowsWindowCommands(): string {
    return [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        "$desks = @(Get-CimInstance Win32_Process -Filter \"Name='explorer.exe'\" | Where-Object { $_.SessionId -gt 0 -and (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User -eq $env:USERNAME })",
        "$sessions = @($desks | ForEach-Object { $_.SessionId })",
        `if ($sessions.Count -eq 0) { exit ${LAUNCH_EXIT.notLoggedOn} }`,
        `if (@(Get-Process LogonUI -ErrorAction SilentlyContinue | Where-Object { $sessions -contains $_.SessionId }).Count -gt 0) { exit ${LAUNCH_EXIT.locked} }`,
        "$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name",
        "$arguments = ('--remote-debugging-port=0 --user-data-dir=\"{0}\" --no-first-run --no-default-browser-check {1} about:blank' -f $env:PI_PROFILE, $env:PI_FLAGS)",
        "$action = New-ScheduledTaskAction -Execute $env:PI_CHROME -Argument $arguments",
        "$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited",
        "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew",
        `Register-ScheduledTask -TaskName '${WINDOWS_BROWSER_TASK}' -Description 'pi-phone: starts Pi''s browser as a window in your desktop session, once; removed right after.' -Action $action -Principal $principal -Settings $settings -Force | Out-Null`,
        "try {",
        `  Start-ScheduledTask -TaskName '${WINDOWS_BROWSER_TASK}'`,
        "  $port = Join-Path $env:PI_PROFILE 'DevToolsActivePort'",
        "  for ($i = 0; $i -lt 100 -and -not (Test-Path -LiteralPath $port); $i++) { Start-Sleep -Milliseconds 200 }",
        "} finally {",
        `  Unregister-ScheduledTask -TaskName '${WINDOWS_BROWSER_TASK}' -Confirm:$false -ErrorAction SilentlyContinue`,
        "}",
    ].join("\n");
}

/**
 * How the launch script is made: the mode, the machine's system, its desktop setup line (Linux, window mode), and the
 * Chrome features (PP-454, checked by `parseChromeFeatures`).
 */
export type LaunchOptions = {
    mode?: MachineBrowserMode;
    windows?: boolean;
    prepare?: string;
    features?: readonly string[];
    stealth?: boolean;
    /**
     * With stealth, headless (PP-619): the user agent Chrome starts with (`--user-agent`), so its service and shared
     * workers, which no DevTools override reaches (measured), say it too. Without it, a Chrome running in this mode is
     * kept whatever its user agent; a fresh one starts with none, for its facts to be read (Chrome blanks Client Hints'
     * high-entropy values with the flag: measured), and the script prints `facts <base64>` of those kept with it.
     */
    agent?: string;
};

/** A shell word: the text in single quotes. */
const word = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** Where the facts read of the running Chrome are kept on the machine (`facts.json`, `probeBrowser`'s), under its home. */
export const FACTS_FILE = `${BROWSER_DIR}/facts.json`;

/**
 * The script that finds Chrome on the machine and starts it with a DevTools port, unless it runs already in this mode:
 * its last line is `port <n>`, or it exits 5 with `nochrome` when the machine has none, or 6 with the end of Chrome's
 * log; in window mode, with one of `LAUNCH_EXIT` when it cannot show a window.
 */
export function launchScript({ mode = "headless", windows = false, prepare = "", features = [], stealth = false, agent }: LaunchOptions = {}): string {
    const window = mode === "window";
    // With stealth (PP-619): its flags, and no --disable-gpu (it makes WebGL software, which no person's Chrome has).
    const flag = `${featuresFlag(features)}${stealth ? ` ${shellFlags(STEALTH_FLAGS)}` : ""}`;
    const gpu = stealth ? "" : " --disable-gpu";

    return [
        `P="$HOME/${BROWSER_DIR}"`,
        `MODE=${mode}`,
        `FEATURES="${features.join(",")}"`,
        `STEALTH=${stealth ? "on" : "off"}`,
        agent === undefined ? 'AGENT_MODE=keep; AGENT=""' : `AGENT_MODE=set; AGENT=${word(agent)}`,
        'mkdir -p "$P/profile" "$P/uploads" "$P/downloads"',
        // Running already when its DevTools answer on the port it wrote. Not by its pid: on Windows, Git Bash cannot see
        // a pid an earlier shell started, and a second Chrome on the profile then aborts ("Lock file can not be
        // created", laptop-01, 2026-10-20 and 2026-10-26). Without curl, by the pid, as before.
        "alive() {",
        '  [ -s "$P/profile/DevToolsActivePort" ] || return 1',
        '  D=$(head -n 1 "$P/profile/DevToolsActivePort")',
        '  if command -v curl >/dev/null 2>&1; then curl -sf -m 3 "http://127.0.0.1:$D/json/version" >/dev/null 2>&1; return $?; fi',
        '  [ -f "$P/chrome.pid" ] && kill -0 "$(cat "$P/chrome.pid")" 2>/dev/null',
        "}",
        // Running in the other mode, or with other features (a setting changed while pi-phone was away): stopped, and
        // started as they are now.
        // With stealth, also with another user agent than the one asked for (one asked for at all).
        'if alive && [ "$(cat "$P/mode" 2>/dev/null || echo headless)" = "$MODE" ] && [ "$(cat "$P/features" 2>/dev/null)" = "$FEATURES" ] && [ "$(cat "$P/stealth" 2>/dev/null || echo off)" = "$STEALTH" ] && { [ "$AGENT_MODE" = keep ] || [ "$(cat "$P/agent" 2>/dev/null)" = "$AGENT" ]; }; then',
        '  echo "binary $(cat "$P/binary" 2>/dev/null)"',
        '  if [ -s "$P/facts.json" ] && [ -s "$P/agent" ]; then echo "facts $(base64 <"$P/facts.json" | tr -d "\\n\\r")"; fi',
        '  echo "port $D"; exit 0',
        "fi",
        // A Chrome still holding this profile whose DevTools do not answer (its port file lost, or stuck) is stopped: a new
        // one could not take the profile.
        ...STOP,
        'rm -f "$P/mode" "$P/features" "$P/stealth" "$P/binary" "$P/agent" "$P/facts.json"',
        // Uploads a day old go.
        'find "$P/uploads" -mindepth 1 -maxdepth 1 -mtime +0 -exec rm -rf {} + 2>/dev/null || true',
        // Linux, window mode: the desktop the machine's setup line names (computer control's), before Chrome is looked
        // for, as it may set PATH too; it must give a display.
        ...(window && !windows && prepare.trim() !== "" ? [prepare.trim()] : []),
        'C=""',
        'for c in google-chrome google-chrome-stable chromium chromium-browser; do',
        '  if command -v "$c" >/dev/null 2>&1; then C=$(command -v "$c"); break; fi',
        "done",
        'if [ -z "$C" ]; then',
        '  for c in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" "/Applications/Chromium.app/Contents/MacOS/Chromium" \\',
        '    "/c/Program Files/Google/Chrome/Application/chrome.exe" "/c/Program Files (x86)/Google/Chrome/Application/chrome.exe" \\',
        '    "$HOME/AppData/Local/Google/Chrome/Application/chrome.exe" \\',
        '    "/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" "/c/Program Files/Microsoft/Edge/Application/msedge.exe"; do',
        '    if [ -x "$c" ]; then C="$c"; break; fi',
        "  done",
        "fi",
        // The machine tool's headless shell, run from among its files (not through its wrapper, so the pid is Chrome's).
        'if [ -z "$C" ]; then',
        '  for c in "$HOME"/.pi/mobile/tools/chrome/*/files/*/chrome-headless-shell "$HOME"/.pi/mobile/tools/chrome/*/files/*/chrome-headless-shell.exe; do',
        '    if [ -f "$c" ] && [ -x "$c" ]; then C="$c"; fi',
        "  done",
        "fi",
        'if [ -z "$C" ]; then echo nochrome; exit 5; fi',
        // The headless shell has no window to show.
        ...(window ? [`case "$C" in *chrome-headless-shell*) echo "shellonly $C"; exit ${LAUNCH_EXIT.shellOnly};; esac`] : []),
        ...(window && windows
            ? [
                  // Windows: in the owner's desktop session, through a one-shot task (sshd's session 0 has no screen).
                  'if ! command -v cygpath >/dev/null 2>&1 || ! command -v powershell.exe >/dev/null 2>&1; then echo "A window on Windows starts through Git Bash and Windows PowerShell, which this machine lacks."; exit 6; fi',
                  `export PI_CHROME="$(cygpath -w "$C")" PI_PROFILE="$(cygpath -w "$P/profile")" PI_FLAGS="${WINDOW_FLAGS}${flag}"`,
                  `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodePowerShell(windowsWindowCommands())} >"$P/chrome.log" 2>&1 </dev/null`,
                  "W=$?",
                  `if [ $W -eq ${LAUNCH_EXIT.notLoggedOn} ]; then echo notloggedon; exit ${LAUNCH_EXIT.notLoggedOn}; fi`,
                  `if [ $W -eq ${LAUNCH_EXIT.locked} ]; then echo locked; exit ${LAUNCH_EXIT.locked}; fi`,
                  'if [ $W -ne 0 ] || [ ! -s "$P/profile/DevToolsActivePort" ]; then echo "Chrome ($C) did not start in your desktop session (exit $W):"; tail -n 6 "$P/chrome.log"; exit 6; fi',
                  // Still there once its task is gone, and answering.
                  "sleep 1",
                  'if ! alive; then echo "Chrome ($C) started in your desktop session, but its DevTools do not answer:"; tail -n 6 "$P/chrome.log"; exit 6; fi',
              ]
            : [
                  ...(window ? [`if [ -z "$DISPLAY" ] && [ -z "$WAYLAND_DISPLAY" ]; then echo nodisplay; exit ${LAUNCH_EXIT.noDisplay}; fi`] : []),
                  // Chrome refuses to run as root with its sandbox; the headless shell is headless already.
                  'F=""; [ "$(id -u 2>/dev/null)" = "0" ] && F="--no-sandbox"',
                  window ? `H="${WINDOW_FLAGS}${flag}"` : `case "$C" in *chrome-headless-shell*) H="${gpu.trim()}${flag}";; *) H="--headless=new${gpu}${flag}";; esac`,
                  'S=""; command -v setsid >/dev/null 2>&1 && S=setsid',
                  "start() {",
                  '  ( $S "$C" $H $F --remote-debugging-port=0 --user-data-dir="$P/profile" --no-first-run --no-default-browser-check ${AGENT:+"--user-agent=$AGENT"} about:blank >"$P/chrome.log" 2>&1 </dev/null & echo $! >"$P/chrome.pid" )',
                  "  i=0",
                  '  while [ $i -lt 200 ] && [ ! -s "$P/profile/DevToolsActivePort" ] && kill -0 "$(cat "$P/chrome.pid")" 2>/dev/null; do sleep 0.2; i=$((i+1)); done',
                  "}",
                  "start",
                  // Ubuntu 23.10+ lets only Chrome installed as a package (with its AppArmor profile) use its sandbox; the
                  // headless shell from the machine tools then runs without it, and says so.
                  'if [ ! -s "$P/profile/DevToolsActivePort" ] && grep -q "No usable sandbox" "$P/chrome.log" 2>/dev/null; then F="--no-sandbox"; echo nosandbox; start; fi',
                  'if [ ! -s "$P/profile/DevToolsActivePort" ]; then echo "Chrome ($C) did not start:"; tail -n 6 "$P/chrome.log"; exit 6; fi',
              ]),
        'echo "$MODE" >"$P/mode"',
        'echo "$FEATURES" >"$P/features"',
        'echo "$STEALTH" >"$P/stealth"',
        'printf "%s" "$AGENT" >"$P/agent"',
        'echo "$C" >"$P/binary"',
        'echo "binary $C"',
        'echo "port $(head -n 1 "$P/profile/DevToolsActivePort")"',
    ].join("\n");
}

/** Why a launch failed, from its exit and output: for Pi and the panel, naming what to do. */
export function launchProblem(name: string, code: number, out: string): string {
    if (code === 5) {
        return `${name} has no Chrome: install "Chrome (headless)" in Settings › Machines › ${name} › Install tools, or Google Chrome there.`;
    }

    if (code === LAUNCH_EXIT.shellOnly) {
        return `${name} has only the headless Chrome (the "Chrome (headless)" machine tool), which cannot show a window: install Google Chrome, Chromium or Edge there, or set Pi's browser on ${name} to headless in Settings › Machines.`;
    }

    if (code === LAUNCH_EXIT.noDisplay) {
        return `${name} has no display for Pi's browser's window: give its desktop setup line in Menu › Computer control (it sets DISPLAY, as for computer control), sign in to its desktop, or set Pi's browser on ${name} to headless in Settings › Machines.`;
    }

    if (code === LAUNCH_EXIT.notLoggedOn) {
        return `Nobody is signed in to ${name}'s desktop, so Pi's browser cannot open a window there: sign in on the computer first, or set Pi's browser on ${name} to headless in Settings › Machines.`;
    }

    if (code === LAUNCH_EXIT.locked) {
        return `${name}'s screen is locked, so Pi's browser's window would open where nobody sees it: unlock it first (with Chrome Remote Desktop from your phone, if it is set up), or set Pi's browser on ${name} to headless in Settings › Machines.`;
    }

    return `Could not start Chrome on ${name}: ${out.trim() || `exit ${code}`}`;
}

/** An HTTP request to a Chrome's DevTools on `port` here (a forward's end): its answer's body. */
export const request = (port: number, path: string, method = "GET"): Promise<string> =>
    new Promise((resolve, reject) => {
        const sent = http.request({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}` }, timeout: 8000 }, (response) => {
            let body = "";

            response.on("data", (chunk: Buffer) => (body += chunk.toString()));
            response.on("end", () => resolve(body));
        });

        sent.on("error", reject);
        sent.on("timeout", () => sent.destroy(new Error("Chrome did not answer in time.")));
        sent.end();
    });

export class MachineEngine implements BrowserEngine {
    readonly label: string;
    readonly popups = true;
    readonly asksWindows = false;
    readonly local = true;
    readonly actAsPhone = true;
    readonly oopif = true;
    readonly wholePage = true;
    readonly grantsPermissions = true;
    readonly reopensToResize = false;
    readonly #machine: MachineAccess;
    readonly #window: WindowOptions;
    /** The forward of Chrome's DevTools port, while it lasts, and the mode and features Chrome was started with. */
    #forward:
        | { port: number; remote: number; mode: MachineBrowserMode; features: string; stealth: boolean; facts: BrowserFacts | undefined; family: BrowserFamily; close(): void }
        | undefined;
    #starting: Promise<number> | undefined;
    /** What was logged already: each problem once while the engine lasts. */
    readonly #logged = new Set<string>();

    /**
     * Downloads (PP-376): saved by Chrome in `~/.pi/mobile/browser/downloads` there (the launch script makes it), shared
     * by the sessions browsing there, each file named by its id; taken (read, then removed) for the session's folder.
     */
    readonly downloads: EngineDownloads | undefined;

    /** `window`: the machine's setting `browser.machineMode` now, its system, and its desktop setup line (PP-274). */
    constructor(machine: MachineAccess, window: WindowOptions = {}) {
        this.#machine = machine;
        this.#window = window;
        this.label = `Chrome on ${machine.name}`;

        const read = machine.readFile;

        this.downloads =
            read === undefined
                ? undefined
                : {
                      dir: async () => `${machine.home}/${BROWSER_DIR}/downloads`,
                      take: async (path) => {
                          const bytes = await read.call(machine, path);

                          await machine.run(`rm -f '${path.replace(/'/g, "'\\''")}'`, 30);

                          return bytes;
                      },
                      drop: async (path) => {
                          await machine.run(`rm -f '${path.replace(/'/g, "'\\''")}'`, 30);
                      },
                  };
    }

    #mode(): MachineBrowserMode {
        return this.#window.mode?.() ?? "headless";
    }

    /**
     * Stealth (PP-619): when the setting is on, what its Chrome (started with stealth) shows a page, and its family.
     * When that could not be read (logged at the start), none: its pages are set up as without stealth, and work.
     */
    async stealth(): Promise<StealthOptions | undefined> {
        if (this.#window.stealth?.() !== true) {
            return undefined;
        }

        await this.#port();

        const forward = this.#forward;

        return forward?.facts === undefined ? undefined : { facts: forward.facts, family: forward.family };
    }

    /** Log `line` once while the engine lasts. */
    #logOnce(line: string): void {
        if (!this.#logged.has(line)) {
            this.#logged.add(line);
            this.#window.log?.(line);
        }
    }

    /** In window mode, the machine whose screen shows it: someone there may use the window (PP-274). */
    get visibleOn(): string | undefined {
        return this.#mode() === "window" ? this.#machine.name : undefined;
    }

    /** Chrome asks about no window: it opens one a click opens, and blocks one without. */
    watchWindows(): () => void {
        return () => {};
    }

    /** Chrome's DevTools port here: started on the machine if it is not running, and forwarded. */
    #port(): Promise<number> {
        this.#starting ??= (async () => {
            const mode = this.#mode();
            const features = this.#window.features?.() ?? [];
            const stealth = this.#window.stealth?.() === true;

            // A Chrome started in the other mode, or with other features or stealth, is started again as they are now (the
            // launch script stops it).
            if (this.#forward !== undefined && (this.#forward.mode !== mode || this.#forward.features !== features.join(",") || this.#forward.stealth !== stealth)) {
                this.#forward.close();
                this.#forward = undefined;
            }

            if (this.#forward !== undefined) {
                try {
                    await request(this.#forward.port, "/json/version");

                    return this.#forward.port;
                } catch {
                    this.#forward.close();
                    this.#forward = undefined;
                }
            }

            if (mode === "window" && this.#window.platform === "darwin") {
                throw new Error(`Pi's browser as a window on macOS is not built yet: set Pi's browser on ${this.#machine.name} to headless in Settings › Machines.`);
            }

            /** Start Chrome there (or keep the one running as asked), and forward its DevTools port. */
            const launch = async (agent?: string) => {
                const script = launchScript({
                    mode,
                    windows: this.#window.platform === "windows",
                    prepare: mode === "window" ? (this.#window.prepare?.() ?? "") : "",
                    features,
                    stealth,
                    ...(agent === undefined ? {} : { agent }),
                });
                const { code, out } = await this.#machine.run(script, 90);
                const port = Number(/^port (\d+)\s*$/m.exec(out)?.[1]);

                if (code !== 0 || !Number.isInteger(port) || port <= 0) {
                    throw new Error(launchProblem(this.#machine.name, code, out));
                }

                const forward = await this.#machine.forward(port);

                // Chrome answers through the forward, or this says where it broke (not a bare "socket hang up" later).
                try {
                    await request(forward.port, "/json/version");
                } catch (error) {
                    forward.close();

                    throw new Error(
                        `Chrome runs on ${this.#machine.name} (DevTools port ${port}), but it did not answer through the ssh forward: ${error instanceof Error ? error.message : String(error)}`,
                    );
                }

                return { out, port, forward };
            };
            const endpoint = async (local: number) =>
                `ws://127.0.0.1:${local}${new URL(String((JSON.parse(await request(local, "/json/version")) as { webSocketDebuggerUrl?: string }).webSocketDebuggerUrl)).pathname}`;
            let started = await launch();
            const family = familyOf(/^binary (.*)$/m.exec(started.out)?.[1]?.trim());
            let facts: BrowserFacts | undefined;
            let cover: Cdp | undefined;

            // With stealth (PP-619): what this Chrome shows a page, read before anything else may list its tabs (kept on
            // the machine with it, `FACTS_FILE`). Headless, Chrome then starts again with the user agent it would have with
            // a window (`--user-agent`: its service and shared workers say it too); read before, as the flag blanks Client
            // Hints' high-entropy values. Its own workers are covered while the forward lasts (`coverWorkers`).
            // None of it stops the browser (Build #580): facts kept that are not facts are read again; a Chrome that
            // cannot be read works on without stealth's identity (its flags stay), said in the log once.
            if (stealth) {
                const saved = /^facts (\S+)\s*$/m.exec(started.out)?.[1];

                facts = saved === undefined ? undefined : factsOf(Buffer.from(saved, "base64").toString("utf8"));

                if (saved !== undefined && facts === undefined) {
                    this.#logOnce(`browser on ${this.#machine.name}: the facts kept in ${FACTS_FILE} are not whole; Chrome is read again`);
                }

                if (facts === undefined) {
                    // A Chrome kept running with its user agent given (the server started again, its facts gone) gives no
                    // full versions in its Client Hints: its version is its product's then (`fullVersionOf`), the rest as
                    // it shows them; started with the same user agent, the launch script keeps it running.
                    try {
                        facts = await probeEndpoint(await endpoint(started.forward.port));

                        if (mode === "headless") {
                            const agent = desktopIdentity(facts, family).userAgent;

                            started.forward.close();
                            started = await launch(agent);
                        }
                    } catch (error) {
                        facts = undefined;
                        this.#logOnce(`browser on ${this.#machine.name}: stealth could not read what Chrome shows a page, so its pages go without stealth's identity: ${error instanceof Error ? error.message : String(error)}`);
                    }

                    if (facts !== undefined) {
                        await this.#machine
                            .writeFile(`${this.#machine.home}/${FACTS_FILE}`, new TextEncoder().encode(JSON.stringify(facts)))
                            .catch((error: unknown) => this.#logOnce(`browser on ${this.#machine.name}: could not keep ${FACTS_FILE}: ${error instanceof Error ? error.message : String(error)}`));
                    }
                }

                if (facts !== undefined) {
                    try {
                        cover = await Cdp.connect({ url: await endpoint(started.forward.port) });
                        await coverWorkers(cover, desktopIdentity(facts, family), workerPreload(facts));
                    } catch (error) {
                        cover?.close();
                        cover = undefined;
                        this.#logOnce(`browser on ${this.#machine.name}: its service and shared workers are not covered by stealth: ${error instanceof Error ? error.message : String(error)}`);
                    }
                }
            }

            const { forward, port } = started;
            const kept = cover;

            this.#forward = {
                port: forward.port,
                remote: port,
                mode,
                features: features.join(","),
                stealth,
                facts,
                family,
                close: () => {
                    kept?.close();
                    forward.close();
                },
            };

            return forward.port;
        })().finally(() => {
            this.#starting = undefined;
        });

        return this.#starting;
    }

    async #list(): Promise<{ id: string; type: string }[]> {
        const port = await this.#port();

        return JSON.parse(await request(port, "/json/list")) as { id: string; type: string }[];
    }

    async tabs(): Promise<string[]> {
        // Chrome lists the newest first.
        return (await this.#list())
            .filter((each) => each.type === "page")
            .map((each) => each.id)
            .reverse();
    }

    async newTab(): Promise<string> {
        const port = await this.#port();

        return (JSON.parse(await request(port, "/json/new?about:blank", "PUT")) as { id: string }).id;
    }

    async connect(id: string): Promise<Cdp> {
        return Cdp.connect({ url: `ws://127.0.0.1:${await this.#port()}/devtools/page/${id}` });
    }

    async closeTab(id: string): Promise<void> {
        await request(await this.#port(), `/json/close/${id}`);

        // Chrome closes it a moment later: until then it is still listed, and would be taken for a tab a page opened.
        const until = Date.now() + 5000;

        while (Date.now() < until && (await this.#list()).some((each) => each.id === id)) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }

    /** Stop Chrome on the machine (its profile stays) and the forward. */
    async close(): Promise<void> {
        this.#forward?.close();
        this.#forward = undefined;
        await this.#machine.run(stopScript(), 30);
    }

    async pdf(_id: string, page: BrowserPage): Promise<Buffer> {
        const printed = await page.cdp.send<{ data: string }>("Page.printToPDF", { printBackground: true });

        return Buffer.from(printed.data, "base64");
    }

    picture(_id: string, page: BrowserPage, quality: number, timeoutMs?: number, options?: PictureOptions): Promise<string> {
        return page.screenshot(quality, timeoutMs, options);
    }

    /** On the machine, where its Chrome reads it. */
    async stage(name: string, bytes: Uint8Array): Promise<string> {
        const path = `${this.#machine.home}/${BROWSER_DIR}/uploads/${crypto.randomUUID()}/${name.replace(/[/\\]/g, "_")}`;

        await this.#machine.writeFile(path, bytes);

        return path;
    }
}
