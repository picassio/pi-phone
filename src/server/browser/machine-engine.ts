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
 *
 * Your Chrome (PP-621, `browser.machineMode` "user"): the machine's Google Chrome as a window, on a copy of the profile
 * its owner chose there (`browser.chromeProfile`; none chosen, refused with the profiles there, never one picked;
 * `USER_COPY`: their sign-ins, without caches, sessions or locks), started with nothing but
 * `--remote-debugging-port=<a free port>` and `--user-data-dir`: no headless, no automation flag, no other flag at all
 * (stealth, when on, is in the page's world only). A fixed port, as port 0 sets `navigator.webdriver` (Chrome 157,
 * measured). Chrome refuses DevTools on its default user data dir ("DevTools remote debugging requires a non-default
 * data directory", measured), so a copy it is; the person's own profile is only read. The copy is made again at each start (their newest sign-ins) and removed when
 * Pi's browser there stops.
 */
import http from "node:http";
import { encodePowerShell } from "../computer-windows.ts";
import { Cdp } from "./cdp.ts";
import type { BrowserPage, PictureOptions, StealthOptions } from "./page.ts";
import { HEADLESS_STEALTH_FLAGS, shellFlags, STEALTH_FLAGS, STEALTH_MARK } from "./stealth/flags.ts";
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
    /**
     * Run a command there that keeps running (the Chrome relay's host, PP-636), its output as it comes: `stop` ends it,
     * `ended` says how it ended.
     */
    launch?(command: string, onOutput: (text: string) => void): { ended: Promise<{ code: number; out: string }>; stop(): void };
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
    /**
     * Your Chrome's profile to copy (PP-621, the machine's setting `browser.chromeProfile`): its name as Chrome shows it
     * ("Tuấn"), or its folder ("Profile 3"); none, and your Chrome refuses, naming the profiles there.
     */
    chromeProfile?: () => string | undefined;
    /**
     * The browser's folder under the machine's home: `BROWSER_DIR` (Pi's browser), or a web account's (PP-632,
     * `.pi/mobile/webauth/<site>`): a Chrome of its own on a profile of its own, which Pi's browser's never touches.
     */
    dir?: string;
    /** A proxy for every request of its Chrome (PP-667: Muse's `muse.proxy`), as `checkProxy` takes it; none by default. */
    proxy?: () => string | undefined;
    /** Its label, for messages ("Chrome on devbox" by default). */
    label?: string;
};

/** Where the browser keeps its things on the machine, under its home. */
export const BROWSER_DIR = ".pi/mobile/browser";

/**
 * The user data dir of your Chrome's copy (PP-621), under `BROWSER_DIR`: its name starts with `profile`, so stopping the
 * browser's Chrome by its command line stops this one too.
 */
export const USER_COPY = "profile-copy";

/**
 * What the copy of your Chrome profile leaves out (tar's `--exclude`, any part of a path): caches Chrome makes again,
 * the last session's tabs (none come back), and lock files (LevelDB's `LOCK`; `Singleton*`, `lockfile`,
 * `DevToolsActivePort` and `RunningChromeVersion` live beside the profiles and are never copied).
 */
export const COPY_EXCLUDES: readonly string[] = [
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GraphiteDawnCache",
    "GrShaderCache",
    "ShaderCache",
    "CacheStorage",
    "ScriptCache",
    "blob_storage",
    "Sessions",
    "Current Session",
    "Current Tabs",
    "Last Session",
    "Last Tabs",
    "LOCK",
    "lockfile",
    "Singleton*",
    "DevToolsActivePort",
    "RunningChromeVersion",
];

/**
 * Stop every Chrome started on the browser's profiles (`$P/profile`, pi-phone's own, and `$P/profile-copy`, your
 * Chrome's copy), and forget its port: by its command line, not a pid file (on Windows, Git Bash cannot see a pid an
 * earlier shell started). Then their locks go.
 */
const stopLines = (dir: string): string[] => [
    "if command -v powershell.exe >/dev/null 2>&1; then",
    `  powershell.exe -NoProfile -Command 'Get-CimInstance Win32_Process | Where-Object { $_.Name -match "chrome|msedge" -and $_.CommandLine -like "*${dirPattern(dir)}*profile*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }' >/dev/null 2>&1 && sleep 1`,
    "else",
    '  pkill -f -- "user-data-dir=$P/profile" 2>/dev/null && sleep 1',
    "fi",
    'rm -f "$P/chrome.pid" "$P/user-port"',
    `for d in "$P/profile" "$P/${USER_COPY}"; do rm -f "$d/DevToolsActivePort" "$d/SingletonLock" "$d/SingletonSocket" "$d/SingletonCookie"; done`,
];

/**
 * A browser folder under the machine's home (`BROWSER_DIR`, or a web account's, PP-632: `.pi/mobile/webauth/<site>`):
 * letters, digits, `.`, `_`, `-` and `/`, no `..`. Another is refused, as it goes into shell scripts.
 */
export function checkBrowserDir(dir: string): string {
    if (!/^[A-Za-z0-9._/-]+$/.test(dir) || dir.split("/").some((part) => part === "" || part === "..")) {
        throw new Error(`Not a browser folder under the home: ${dir}`);
    }

    return dir;
}

/** The folder's words as Windows' `-like` matches a command line: `mobile*browser` for `.pi/mobile/browser`. */
const dirPattern = (dir: string): string =>
    checkBrowserDir(dir)
        .split("/")
        .filter((part) => !part.startsWith("."))
        .join("*");

/**
 * The script that stops the browser's Chrome on the machine: its profile stays; your Chrome's copy goes (PP-621).
 * `dir`: the browser's folder under the home (a web account's has its own, PP-632).
 */
export function stopScript(dir: string = BROWSER_DIR): string {
    return [
        `P="$HOME/${checkBrowserDir(dir)}"`,
        ...stopLines(dir),
        'rm -f "$P/mode" "$P/features" "$P/stealth" "$P/proxy" "$P/copied" "$P/binary" "$P/agent" "$P/facts.json" "$P/local-state.json"',
        `rm -rf "$P/${USER_COPY}" 2>/dev/null`,
        "true",
    ].join("\n");
}

/**
 * Where your Chrome keeps its profiles on the machine (PP-621): Windows' `%LOCALAPPDATA%\Google\Chrome\User Data`,
 * macOS's `~/Library/Application Support/Google/Chrome`, Linux's `~/.config/google-chrome` (or under
 * `$CHROME_CONFIG_HOME` or `$XDG_CONFIG_HOME`, as Chrome reads them). The script prints `source <dir>` and `localstate
 * <base64>` of its `Local State` (its profiles and their names, and its keys), or exits `LAUNCH_EXIT.noProfile` with
 * `noprofile <dir>`. It only reads.
 */
export function chromeProfileScript(windows: boolean): string {
    return [
        windows
            ? 'R="$HOME/AppData/Local/Google/Chrome/User Data"; [ -n "$LOCALAPPDATA" ] && command -v cygpath >/dev/null 2>&1 && R="$(cygpath -u "$LOCALAPPDATA")/Google/Chrome/User Data"'
            : 'if [ -d "$HOME/Library/Application Support/Google/Chrome" ]; then R="$HOME/Library/Application Support/Google/Chrome"; else R="${CHROME_CONFIG_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}}/google-chrome"; fi',
        `if [ ! -s "$R/Local State" ]; then echo "noprofile $R"; exit ${LAUNCH_EXIT.noProfile}; fi`,
        'echo "source $R"',
        'echo "localstate $(base64 <"$R/Local State" | tr -d "\\n\\r")"',
    ].join("\n");
}

type LocalState = { os_crypt?: unknown; profile?: { profiles_order?: unknown; info_cache?: Record<string, unknown> } };

function parseLocalState(text: string): LocalState {
    try {
        return JSON.parse(text) as LocalState;
    } catch {
        throw new Error("its Chrome's Local State is not JSON");
    }
}

/** A Chrome profile on a machine (PP-621): its folder under the user data dir, and its name as Chrome shows it. */
export type ChromeProfile = { folder: string; name: string };

/**
 * The Chrome profiles a `Local State` knows (PP-621), in Chrome's own order (`profiles_order`, then the rest): each
 * folder with the name Chrome shows for it (the folder's own when it has none). Throws when the file is not JSON.
 */
export function chromeProfilesOf(text: string): ChromeProfile[] {
    const state = parseLocalState(text);
    const cache = state.profile?.info_cache ?? {};
    const order = Array.isArray(state.profile?.profiles_order) ? state.profile.profiles_order.filter((each): each is string => typeof each === "string" && each in cache) : [];
    const folders = [...new Set([...order, ...Object.keys(cache)])];

    return folders.map((folder) => {
        const name = (cache[folder] as { name?: unknown } | undefined)?.name;

        return { folder, name: typeof name === "string" && name.trim() !== "" ? name.trim() : folder };
    });
}

/** A profile's name as the owner may write it: Unicode composed ("Tuấn" typed or pasted alike), its spaces trimmed. */
const profileKey = (text: string): string => text.normalize("NFC").trim();

/**
 * Which of `profiles` the owner chose (PP-621, `browser.chromeProfile`): the one with that name as Chrome shows it, else
 * the one in that folder, else the one with that name in other capitals. None chosen, none of them, or two with that
 * name: why, and the profiles there to choose from; Pi's browser never picks one itself.
 */
export function chooseChromeProfile(
    profiles: readonly ChromeProfile[],
    wanted: string | undefined,
): { profile: ChromeProfile } | { problem: "none" | "unknown"; profiles: readonly ChromeProfile[] } | { problem: "twice"; profiles: readonly ChromeProfile[]; same: ChromeProfile[] } {
    const key = profileKey(wanted ?? "");

    if (key === "") {
        return { problem: "none", profiles };
    }

    for (const same of [
        profiles.filter((each) => profileKey(each.name) === key),
        profiles.filter((each) => each.folder === key),
        profiles.filter((each) => profileKey(each.name).toLocaleLowerCase() === key.toLocaleLowerCase()),
    ]) {
        if (same.length === 1) {
            return { profile: same[0]! };
        }

        if (same.length > 1) {
            return { problem: "twice", profiles, same };
        }
    }

    return { problem: "unknown", profiles };
}

/** The profiles as a message names them: each name, with its folder where two share a name; at most 40. */
export function profileNames(profiles: readonly ChromeProfile[]): string {
    const shared = (profile: ChromeProfile) => profiles.filter((each) => profileKey(each.name) === profileKey(profile.name)).length > 1;
    const names = profiles.slice(0, 40).map((each) => (shared(each) ? `"${each.name}" (${each.folder})` : `"${each.name}"`));

    return names.length === 0 ? "none" : `${names.join(", ")}${profiles.length > 40 ? `, and ${profiles.length - 40} more` : ""}`;
}

/**
 * Your Chrome's `Local State` for its copy of the profile in `folder` (PP-621): a `Local State` that knows only that one
 * (so Chrome opens it without a profile picker and without `--profile-directory`) with the keys its cookies and
 * passwords are encrypted with (`os_crypt`). Throws when the file is not JSON or the folder's name is one no shell word
 * could hold.
 */
export function copyLocalState(text: string, folder: string): { profile: string; localState: string } {
    const state = parseLocalState(text);

    if (!/^[A-Za-z0-9 _.-]+$/.test(folder) || folder === "." || folder === "..") {
        throw new Error(`the Chrome profile's folder has a name Pi's browser does not copy: ${JSON.stringify(folder)}`);
    }

    const info = state.profile?.info_cache?.[folder];

    return {
        profile: folder,
        localState: JSON.stringify({
            ...(state.os_crypt === undefined ? {} : { os_crypt: state.os_crypt }),
            profile: { last_used: folder, last_active_profiles: [folder], profiles_order: [folder], info_cache: { [folder]: info ?? { name: folder } } },
        }),
    };
}

/**
 * Your Chrome's profiles on a machine (PP-621), read there (`chromeProfileScript`): where they are, their `Local State`,
 * and the profiles it knows. Throws what is missing (no profile there, or a file it cannot read).
 */
export async function readChromeProfiles(machine: MachineAccess, windows: boolean): Promise<{ source: string; localState: string; profiles: ChromeProfile[] }> {
    const { code, out } = await machine.run(chromeProfileScript(windows), 60);

    if (code !== 0) {
        throw new Error(launchProblem(machine.name, code, out));
    }

    const source = /^source (.+)$/m.exec(out)?.[1]?.trim();
    const encoded = /^localstate (\S+)\s*$/m.exec(out)?.[1];

    if (source === undefined || encoded === undefined) {
        throw new Error(`Pi's browser could not read your Chrome's profiles on ${machine.name}: ${out.trim().slice(0, 300) || `exit ${code}`}`);
    }

    const localState = Buffer.from(encoded, "base64").toString("utf8");

    try {
        return { source, localState, profiles: chromeProfilesOf(localState) };
    } catch (error) {
        throw new Error(`Pi's browser could not read your Chrome's profiles on ${machine.name}: ${error instanceof Error ? error.message : String(error)}.`);
    }
}

/**
 * Why your Chrome does not start on `name` for `chosen` (PP-621): no profile chosen, none by that name, or two by it;
 * with the profiles there and where to choose.
 */
export function profileProblem(name: string, wanted: string | undefined, chosen: Exclude<ReturnType<typeof chooseChromeProfile>, { profile: ChromeProfile }>): string {
    const where = `Settings › Machines › ${name} › Chrome profile, or the setting browser.chromeProfile with target ${name}`;
    const list = `Its Chrome profiles: ${profileNames(chosen.profiles)}.`;

    if (chosen.problem === "none") {
        return `Pi's browser as your Chrome on ${name} copies one Chrome profile, and none is chosen: Pi's browser does not pick one itself. Choose it in ${where}. ${list}`;
    }

    if (chosen.problem === "twice") {
        return `${name} has ${chosen.same.length} Chrome profiles named "${profileKey(wanted ?? "")}" (${chosen.same.map((each) => each.folder).join(", ")}): choose one by its folder in ${where}. ${list}`;
    }

    return `${name} has no Chrome profile "${profileKey(wanted ?? "")}": choose one of its profiles in ${where}. ${list}`;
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

/**
 * How a machine's Chrome runs (`browser.machineMode`): headless (the default), as a window on its screen, or user: the
 * machine's Google Chrome as a window on a copy of your Chrome profile, with no flag but DevTools' port (PP-621).
 */
export type MachineBrowserMode = "headless" | "window" | "user";
export const MACHINE_BROWSER_MODES: readonly MachineBrowserMode[] = ["headless", "window", "user"];

/**
 * Flags that keep a window's page drawing and its timers running while the window is covered or minimised: the panel's
 * frames come from it.
 */
export const WINDOW_FLAGS = "--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling";

/**
 * How the launch script ends when window mode cannot start, besides 5 (no Chrome) and 6 (Chrome did not start); and
 * user mode (PP-621): no Google Chrome, the copy failed, no Chrome profile, run as root, no curl (it finds a free port).
 */
export const LAUNCH_EXIT = { noDisplay: 7, shellOnly: 8, notLoggedOn: 21, locked: 23, noGoogleChrome: 24, copyFailed: 25, noProfile: 26, root: 27, noCurl: 28 } as const;

/** The one-shot task that starts Chrome in the owner's desktop session on Windows; removed once Chrome runs. */
export const WINDOWS_BROWSER_TASK = "pi-phone browser";

/**
 * The PowerShell that starts Chrome as a window in the owner's signed-in desktop session on Windows (PP-274): a
 * scheduled task as the user, Interactive ("only when the user is logged on": no password) and Limited (never elevated),
 * started once and unregistered as soon as Chrome wrote its DevTools port. Chrome's path, its profile and its flags come
 * in `PI_CHROME`, `PI_PROFILE` and `PI_FLAGS`. Exits 21 when nobody is signed in to a desktop, 23 when it is locked.
 * `user` (PP-621, your Chrome): its arguments are DevTools' fixed port (`PI_PORT`) and the user data dir only, and it
 * waits for that port to answer (Chrome writes no DevToolsActivePort for a fixed port).
 */
export function windowsWindowCommands(user = false): string {
    return [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        "$desks = @(Get-CimInstance Win32_Process -Filter \"Name='explorer.exe'\" | Where-Object { $_.SessionId -gt 0 -and (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User -eq $env:USERNAME })",
        "$sessions = @($desks | ForEach-Object { $_.SessionId })",
        `if ($sessions.Count -eq 0) { exit ${LAUNCH_EXIT.notLoggedOn} }`,
        `if (@(Get-Process LogonUI -ErrorAction SilentlyContinue | Where-Object { $sessions -contains $_.SessionId }).Count -gt 0) { exit ${LAUNCH_EXIT.locked} }`,
        "$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name",
        user
            ? "$arguments = ('--remote-debugging-port={1} --user-data-dir=\"{0}\" about:blank' -f $env:PI_PROFILE, $env:PI_PORT)"
            : "$arguments = ('--remote-debugging-port=0 --user-data-dir=\"{0}\" --no-first-run --no-default-browser-check {1} about:blank' -f $env:PI_PROFILE, $env:PI_FLAGS)",
        "$action = New-ScheduledTaskAction -Execute $env:PI_CHROME -Argument $arguments",
        "$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited",
        "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew",
        `Register-ScheduledTask -TaskName '${WINDOWS_BROWSER_TASK}' -Description 'pi-phone: starts Pi''s browser as a window in your desktop session, once; removed right after.' -Action $action -Principal $principal -Settings $settings -Force | Out-Null`,
        "try {",
        `  Start-ScheduledTask -TaskName '${WINDOWS_BROWSER_TASK}'`,
        ...(user
            ? [
                  "  $url = 'http://127.0.0.1:{0}/json/version' -f $env:PI_PORT",
                  "  for ($i = 0; $i -lt 100; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 -Uri $url | Out-Null; break } catch { Start-Sleep -Milliseconds 200 } }",
              ]
            : [
                  "  $port = Join-Path $env:PI_PROFILE 'DevToolsActivePort'",
                  "  for ($i = 0; $i -lt 100 -and -not (Test-Path -LiteralPath $port); $i++) { Start-Sleep -Milliseconds 200 }",
              ]),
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
    /**
     * User mode (PP-621): your Chrome's user data dir on the machine and the profile folder to copy from it
     * (`chromeProfileScript`, `copyLocalState`); the copy's `Local State` waits in `$P/local-state.json`.
     */
    source?: string;
    profile?: string;
    /**
     * User mode: DevTools' port, the first of these free on the machine's 127.0.0.1. A fixed port, not 0: Chrome 157
     * started with `--remote-debugging-port=0` tells every page `navigator.webdriver` true; with a fixed port, false
     * (measured on devbox-01, a window, nothing attached).
     */
    ports?: readonly number[];
    /** The browser's folder under the home: `BROWSER_DIR`, or a web account's (PP-632), with a profile of its own. */
    dir?: string;
    /**
     * A proxy every request of this Chrome goes through (PP-667, a web account's own: Muse's `muse.proxy`), as
     * `--proxy-server` takes it (`checkProxy`): names too are resolved there with socks5. A Chrome running with another
     * (or none) starts again. Not for your Chrome, which takes no flag.
     */
    proxy?: string;
};

/**
 * A proxy for `--proxy-server` (PP-667): `socks5://host:port`, `socks4://`, `http://` or `https://`, a host of letters,
 * digits, dots and dashes (or an IPv4 address) and a port; anything else is refused, as it goes into a shell line.
 */
export function checkProxy(proxy: string): string {
    const match = /^(socks5|socks4|http|https):\/\/([A-Za-z0-9.-]+):(\d{1,5})$/.exec(proxy.trim());

    if (match === null || Number(match[3]) < 1 || Number(match[3]) > 65535) {
        throw new Error(`Not a proxy Chrome takes: ${proxy}. Give socks5://host:port (or socks4://, http://, https://).`);
    }

    return proxy.trim();
}

/** A shell word: the text in single quotes. */
const word = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** Where the facts read of the running Chrome are kept on the machine (`facts.json`, `probeBrowser`'s), under its home. */
export const FACTS_FILE = `${BROWSER_DIR}/facts.json`;

/**
 * The script that finds Chrome on the machine and starts it with a DevTools port, unless it runs already in this mode:
 * its last line is `port <n>`, or it exits 5 with `nochrome` when the machine has none, or 6 with the end of Chrome's
 * log; in window mode, with one of `LAUNCH_EXIT` when it cannot show a window.
 */
export function launchScript({ mode = "headless", windows = false, prepare = "", features = [], stealth = false, agent, source, profile, ports = [], dir: browserDir = BROWSER_DIR, proxy }: LaunchOptions = {}): string {
    // User mode (PP-621) is a window too: your Chrome, on its copy, with no flag but DevTools' port and the copy.
    const user = mode === "user";
    const window = mode !== "headless";
    const through = proxy === undefined ? "" : checkProxy(proxy);

    if (user && through !== "") {
        throw new Error("Your Chrome starts with no flag but DevTools' port and its copy: no proxy.");
    }

    if (user && (source === undefined || profile === undefined)) {
        throw new Error("Your Chrome starts on a copy of its profile: the launch script needs where it is and which (chromeProfileScript).");
    }

    if (user && (features.length > 0 || agent !== undefined)) {
        throw new Error("Your Chrome starts with no flag but DevTools' port and its copy: no Chrome features, no user agent.");
    }

    if (user && (ports.length === 0 || ports.some((port) => !Number.isInteger(port) || port < 1024 || port > 65535))) {
        throw new Error("Your Chrome starts on a fixed DevTools port: the launch script needs ports to choose from (1024 to 65535).");
    }

    // With stealth (PP-619): its flags, and no --disable-gpu (it makes WebGL software, which no person's Chrome has).
    const flag = `${featuresFlag(features)}${stealth && !user ? ` ${shellFlags(STEALTH_FLAGS)}` : ""}${through === "" ? "" : ` --proxy-server=${through}`}`;
    // Without it (PP-664): WebGL in software asked for, as stealth's flags ask for it. Measured on a machine with no GPU,
    // --disable-gpu alone gave Chrome 159 headless no WebGL at all (157 still fell back to SwiftShader, deprecated), and a
    // window none on 157 or 159; a real GPU is used as it is.
    const software = stealth ? "" : " --enable-unsafe-swiftshader";
    const gpu = stealth ? "" : ` --disable-gpu${software}`;
    // A headless one's screen too, for every frame (PP-630).
    const headless = stealth ? ` ${shellFlags(HEADLESS_STEALTH_FLAGS)}` : "";
    // The user data dir Chrome runs on: pi-phone's own profile, or your Chrome's copy.
    const dir = user ? `$P/${USER_COPY}` : "$P/profile";
    // Where its DevTools port is written: by Chrome for port 0; by the script for your Chrome's fixed port (Chrome
    // writes no DevToolsActivePort then, measured).
    const portFile = user ? "$P/user-port" : `${dir}/DevToolsActivePort`;
    // User mode: your Chrome's profile copied, without caches, sessions or locks; tar exits 1 when only a file changed
    // while it was read (your Chrome running), which a copy takes as it is; anything else (on Windows, Chrome locks its
    // cookies while it runs) stops it. Then the Local State that knows only that profile, no first-run page, and the
    // profile marked as closed cleanly (no "Restore pages?").
    const copy = user
        ? [
              `SRC=${word(source ?? "")}; NAME=${word(profile ?? "")}`,
              `if [ ! -d "$SRC/$NAME" ]; then echo "noprofile $SRC/$NAME"; exit ${LAUNCH_EXIT.noProfile}; fi`,
              `if ! command -v tar >/dev/null 2>&1; then echo copyfailed; echo "Copying your Chrome profile needs tar, which this machine lacks."; exit ${LAUNCH_EXIT.copyFailed}; fi`,
              'rm -rf "$U" "$P/copy.failed"; mkdir -p "$U"',
              `{ tar -C "$SRC" -cf - ${COPY_EXCLUDES.map((each) => `--exclude=${word(each)}`).join(" ")} "$NAME" 2>"$P/copy.log"; T=$?; if [ $T -ne 0 ] && { [ $T -ge 2 ] || grep -qv "file changed as we read it" "$P/copy.log"; }; then echo $T >"$P/copy.failed"; fi; } | tar -C "$U" -xf - 2>>"$P/copy.log" || echo x >>"$P/copy.failed"`,
              `if [ -e "$P/copy.failed" ] || [ ! -s "$P/local-state.json" ]; then echo copyfailed; tail -n 4 "$P/copy.log"; [ -s "$P/local-state.json" ] || echo "no Local State for the copy"; rm -rf "$U" "$P/copy.failed" "$P/local-state.json"; exit ${LAUNCH_EXIT.copyFailed}; fi`,
              'mv "$P/local-state.json" "$U/Local State"',
              ': >"$U/First Run"',
              'if [ -f "$U/$NAME/Preferences" ]; then sed -e "s/\\"exit_type\\":\\"Crashed\\"/\\"exit_type\\":\\"Normal\\"/" -e "s/\\"exited_cleanly\\":false/\\"exited_cleanly\\":true/" "$U/$NAME/Preferences" >"$U/Preferences.tmp" && mv "$U/Preferences.tmp" "$U/$NAME/Preferences"; fi',
              'echo "copied $(du -sk "$U" 2>/dev/null | cut -f1) KB"',
              // DevTools' fixed port: the first that nothing answers on (curl: 7, could not connect).
              `if ! command -v curl >/dev/null 2>&1; then echo nocurl; exit ${LAUNCH_EXIT.noCurl}; fi`,
              `PORT=""; for p in ${ports.join(" ")}; do curl -s -m 1 -o /dev/null "http://127.0.0.1:$p/"; if [ $? -eq 7 ]; then PORT=$p; break; fi; done`,
              `if [ -z "$PORT" ]; then echo "Chrome did not start: none of the ports ${ports.join(", ")} is free on 127.0.0.1."; exit 6; fi`,
          ]
        : [];

    return [
        `P="$HOME/${checkBrowserDir(browserDir)}"`,
        `MODE=${mode}`,
        `FEATURES="${features.join(",")}"`,
        `STEALTH=${stealth ? STEALTH_MARK : "off"}`,
        `PROXY="${through}"`,
        // Your Chrome: the profile folder its copy is of; another chosen, it starts again on that one's copy.
        `COPIED=${word(user ? (profile ?? "") : "")}`,
        agent === undefined ? 'AGENT_MODE=keep; AGENT=""' : `AGENT_MODE=set; AGENT=${word(agent)}`,
        `U="${dir}"`,
        `PF="${portFile}"`,
        // Your Chrome: the Local State staged for its copy (its keys) never stays behind, however the script ends.
        ...(user ? [`trap 'rm -f "$P/local-state.json"' EXIT`] : []),
        'mkdir -p "$P/profile" "$P/uploads" "$P/downloads"',
        // Running already when its DevTools answer on the port it wrote. Not by its pid: on Windows, Git Bash cannot see
        // a pid an earlier shell started, and a second Chrome on the profile then aborts ("Lock file can not be
        // created", laptop-01, 2026-10-20 and 2026-10-26). Without curl, by the pid, as before.
        "alive() {",
        '  [ -s "$PF" ] || return 1',
        '  D=$(head -n 1 "$PF")',
        '  if command -v curl >/dev/null 2>&1; then curl -sf -m 3 "http://127.0.0.1:$D/json/version" >/dev/null 2>&1; return $?; fi',
        '  [ -f "$P/chrome.pid" ] && kill -0 "$(cat "$P/chrome.pid")" 2>/dev/null',
        "}",
        // Running in the other mode, or with other features (a setting changed while pi-phone was away): stopped, and
        // started as they are now.
        // With stealth, also with another user agent than the one asked for (one asked for at all).
        'if alive && [ "$(cat "$P/mode" 2>/dev/null || echo headless)" = "$MODE" ] && [ "$(cat "$P/features" 2>/dev/null)" = "$FEATURES" ] && [ "$(cat "$P/stealth" 2>/dev/null || echo off)" = "$STEALTH" ] && [ "$(cat "$P/proxy" 2>/dev/null)" = "$PROXY" ] && [ "$(cat "$P/copied" 2>/dev/null)" = "$COPIED" ] && { [ "$AGENT_MODE" = keep ] || [ "$(cat "$P/agent" 2>/dev/null)" = "$AGENT" ]; }; then',
        '  echo "binary $(cat "$P/binary" 2>/dev/null)"',
        '  if [ -s "$P/facts.json" ] && [ -s "$P/agent" ]; then echo "facts $(base64 <"$P/facts.json" | tr -d "\\n\\r")"; fi',
        '  echo "port $D"; exit 0',
        "fi",
        // A Chrome still holding this profile whose DevTools do not answer (its port file lost, or stuck) is stopped: a new
        // one could not take the profile.
        ...stopLines(browserDir),
        'rm -f "$P/mode" "$P/features" "$P/stealth" "$P/proxy" "$P/copied" "$P/binary" "$P/agent" "$P/facts.json"',
        // A copy of your Chrome's profile goes with the Chrome that used it (user mode makes a new one below).
        `rm -rf "$P/${USER_COPY}" 2>/dev/null`,
        // Uploads a day old go.
        'find "$P/uploads" -mindepth 1 -maxdepth 1 -mtime +0 -exec rm -rf {} + 2>/dev/null || true',
        // Linux, window mode: the desktop the machine's setup line names (computer control's), before Chrome is looked
        // for, as it may set PATH too; it must give a display.
        ...(window && !windows && prepare.trim() !== "" ? [prepare.trim()] : []),
        'C=""',
        ...(user
            ? [
                  // Your Chrome: Google Chrome itself, nothing else.
                  'for c in google-chrome google-chrome-stable; do',
                  '  if command -v "$c" >/dev/null 2>&1; then C=$(command -v "$c"); break; fi',
                  "done",
                  'if [ -z "$C" ]; then',
                  '  for c in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\',
                  '    "/c/Program Files/Google/Chrome/Application/chrome.exe" "/c/Program Files (x86)/Google/Chrome/Application/chrome.exe" \\',
                  '    "$HOME/AppData/Local/Google/Chrome/Application/chrome.exe"; do',
                  '    if [ -x "$c" ]; then C="$c"; break; fi',
                  "  done",
                  "fi",
                  `if [ -z "$C" ]; then echo nogooglechrome; exit ${LAUNCH_EXIT.noGoogleChrome}; fi`,
              ]
            : [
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
              ]),
        // The headless shell has no window to show.
        ...(window && !user ? [`case "$C" in *chrome-headless-shell*) echo "shellonly $C"; exit ${LAUNCH_EXIT.shellOnly};; esac`] : []),
        ...(window && windows
            ? [
                  // Windows: in the owner's desktop session, through a one-shot task (sshd's session 0 has no screen).
                  'if ! command -v cygpath >/dev/null 2>&1 || ! command -v powershell.exe >/dev/null 2>&1; then echo "A window on Windows starts through Git Bash and Windows PowerShell, which this machine lacks."; exit 6; fi',
                  ...copy,
                  user
                      ? `export PI_CHROME="$(cygpath -w "$C")" PI_PROFILE="$(cygpath -w "${dir}")" PI_PORT="$PORT"`
                      : `export PI_CHROME="$(cygpath -w "$C")" PI_PROFILE="$(cygpath -w "${dir}")" PI_FLAGS="${WINDOW_FLAGS}${software}${flag}"`,
                  `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodePowerShell(windowsWindowCommands(user))} >"$P/chrome.log" 2>&1 </dev/null`,
                  "W=$?",
                  `if [ $W -eq ${LAUNCH_EXIT.notLoggedOn} ]; then echo notloggedon; exit ${LAUNCH_EXIT.notLoggedOn}; fi`,
                  `if [ $W -eq ${LAUNCH_EXIT.locked} ]; then echo locked; exit ${LAUNCH_EXIT.locked}; fi`,
                  ...(user ? ['if [ $W -eq 0 ] && curl -sf -m 3 -o /dev/null "http://127.0.0.1:$PORT/json/version"; then echo "$PORT" >"$PF"; fi'] : []),
                  'if [ $W -ne 0 ] || [ ! -s "$PF" ]; then echo "Chrome ($C) did not start in your desktop session (exit $W):"; tail -n 6 "$P/chrome.log"; exit 6; fi',
                  // Still there once its task is gone, and answering.
                  "sleep 1",
                  'if ! alive; then echo "Chrome ($C) started in your desktop session, but its DevTools do not answer:"; tail -n 6 "$P/chrome.log"; exit 6; fi',
              ]
            : [
                  ...(window ? [`if [ -z "$DISPLAY" ] && [ -z "$WAYLAND_DISPLAY" ]; then echo nodisplay; exit ${LAUNCH_EXIT.noDisplay}; fi`] : []),
                  ...(user
                      ? [
                            // Your Chrome takes no --no-sandbox, which Chrome needs to run as root.
                            `if [ "$(id -u 2>/dev/null)" = "0" ]; then echo root; exit ${LAUNCH_EXIT.root}; fi`,
                            ...copy,
                            'S=""; command -v setsid >/dev/null 2>&1 && S=setsid',
                            '( $S "$C" --remote-debugging-port=$PORT --user-data-dir="$U" about:blank >"$P/chrome.log" 2>&1 </dev/null & echo $! >"$P/chrome.pid" )',
                            "i=0",
                            'while [ $i -lt 200 ] && ! curl -sf -m 1 -o /dev/null "http://127.0.0.1:$PORT/json/version" && kill -0 "$(cat "$P/chrome.pid")" 2>/dev/null; do sleep 0.2; i=$((i+1)); done',
                            'if curl -sf -m 3 -o /dev/null "http://127.0.0.1:$PORT/json/version"; then echo "$PORT" >"$PF"; fi',
                        ]
                      : [
                            // Chrome refuses to run as root with its sandbox; the headless shell is headless already.
                            'F=""; [ "$(id -u 2>/dev/null)" = "0" ] && F="--no-sandbox"',
                            window ? `H="${WINDOW_FLAGS}${software}${flag}"` : `case "$C" in *chrome-headless-shell*) H="${gpu.trim()}${flag}${headless}";; *) H="--headless=new${gpu}${flag}${headless}";; esac`,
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
                        ]),
                  'if [ ! -s "$PF" ]; then echo "Chrome ($C) did not start:"; tail -n 6 "$P/chrome.log"; exit 6; fi',
              ]),
        'echo "$MODE" >"$P/mode"',
        'echo "$FEATURES" >"$P/features"',
        'echo "$STEALTH" >"$P/stealth"',
        'echo "$PROXY" >"$P/proxy"',
        'printf "%s\\n" "$COPIED" >"$P/copied"',
        'printf "%s" "$AGENT" >"$P/agent"',
        'echo "$C" >"$P/binary"',
        'echo "binary $C"',
        'echo "port $(head -n 1 "$PF")"',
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

    if (code === LAUNCH_EXIT.noGoogleChrome) {
        return `${name} has no Google Chrome, which Pi's browser as your Chrome runs: install Google Chrome there, or set Pi's browser on ${name} to headless or a window in Settings › Machines.`;
    }

    if (code === LAUNCH_EXIT.noProfile) {
        const where = /^noprofile (.*)$/m.exec(out)?.[1]?.trim();

        return `${name} has no Google Chrome profile to copy${where === undefined ? "" : ` (${where})`}: open Google Chrome there once, or set Pi's browser on ${name} to headless or a window in Settings › Machines.`;
    }

    if (code === LAUNCH_EXIT.copyFailed) {
        const said = out
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "" && line !== "copyfailed")
            .slice(-4)
            .join(" ");

        return `Pi's browser could not copy your Chrome profile on ${name}${said === "" ? "" : `: ${said}`}. Google Chrome on Windows locks its cookies while it runs: close it there (all its windows) and try again.`;
    }

    if (code === LAUNCH_EXIT.noCurl) {
        return `Pi's browser as your Chrome needs curl on ${name}, to find a free port for its DevTools: install curl there, or set Pi's browser on ${name} to headless or a window in Settings › Machines.`;
    }

    if (code === LAUNCH_EXIT.root) {
        return `Pi's browser as your Chrome does not run as root on ${name}: Chrome needs --no-sandbox for that, a flag your Chrome does not get. Connect ${name} as your own user, or set Pi's browser there to headless or a window in Settings › Machines.`;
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
    /**
     * The forward of Chrome's DevTools port, while it lasts, and the mode and features Chrome was started with; `read`:
     * what a Chrome started without stealth shows a page, read once for a session with stealth (PP-665).
     */
    #forward:
        | {
              port: number;
              remote: number;
              mode: MachineBrowserMode;
              features: string;
              stealth: boolean;
              profile: string;
              facts: BrowserFacts | undefined;
              family: BrowserFamily;
              read?: Promise<BrowserFacts | undefined>;
              close(): void;
          }
        | undefined;
    #starting: Promise<number> | undefined;
    /** What was logged already: each problem once while the engine lasts. */
    readonly #logged = new Set<string>();
    /** Its folder under the machine's home (`WindowOptions.dir`). */
    readonly #dir: string;

    /**
     * Downloads (PP-376): saved by Chrome in `~/.pi/mobile/browser/downloads` there (the launch script makes it), shared
     * by the sessions browsing there, each file named by its id; taken (read, then removed) for the session's folder.
     */
    readonly downloads: EngineDownloads | undefined;

    /** `window`: the machine's setting `browser.machineMode` now, its system, and its desktop setup line (PP-274). */
    constructor(machine: MachineAccess, window: WindowOptions = {}) {
        this.#machine = machine;
        this.#window = window;
        this.#dir = checkBrowserDir(window.dir ?? BROWSER_DIR);
        this.label = window.label ?? `Chrome on ${machine.name}`;

        const dir = this.#dir;

        const read = machine.readFile;

        this.downloads =
            read === undefined
                ? undefined
                : {
                      dir: async () => `${machine.home}/${dir}/downloads`,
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
    /**
     * `on` (PP-665): the session's, before the setting. A session with stealth on a Chrome started without it (the setting
     * off) gets its pages' part: what that Chrome shows a page is read once, as it runs (no flags change, nothing starts
     * again); its automation flags and headless user agent stay as it started.
     */
    async stealth(_tab?: string, on?: boolean): Promise<StealthOptions | undefined> {
        if (this.#window.stealth === undefined || (on ?? this.#window.stealth()) !== true) {
            return undefined;
        }

        await this.#port();

        const forward = this.#forward;

        if (forward !== undefined && forward.facts === undefined && !forward.stealth) {
            forward.read ??= request(forward.port, "/json/version")
                .then(async (version) => probeEndpoint(`ws://127.0.0.1:${forward.port}${new URL(String((JSON.parse(version) as { webSocketDebuggerUrl?: string }).webSocketDebuggerUrl)).pathname}`))
                .catch((error: unknown) => {
                    this.#logOnce(`browser on ${this.#machine.name}: stealth could not read what Chrome shows a page, so a session's pages with stealth go without its identity: ${error instanceof Error ? error.message : String(error)}`);

                    return undefined;
                });

            const facts = await forward.read;

            return facts === undefined ? undefined : { facts, family: forward.family };
        }

        return forward?.facts === undefined ? undefined : { facts: forward.facts, family: forward.family };
    }

    /** Log `line` once while the engine lasts. */
    #logOnce(line: string): void {
        if (!this.#logged.has(line)) {
            this.#logged.add(line);
            this.#window.log?.(line);
        }
    }

    /** In window mode or as your Chrome, the machine whose screen shows it: someone there may use the window (PP-274). */
    get visibleOn(): string | undefined {
        return this.#mode() !== "headless" ? this.#machine.name : undefined;
    }

    /** Chrome asks about no window: it opens one a click opens, and blocks one without. */
    watchWindows(): () => void {
        return () => {};
    }

    /** Chrome's DevTools port here: started on the machine if it is not running, and forwarded. */
    #port(): Promise<number> {
        this.#starting ??= (async () => {
            const mode = this.#mode();
            // Your Chrome (PP-621) gets no Chrome features: no flag but DevTools' port and its copy.
            const features = mode === "user" ? [] : (this.#window.features?.() ?? []);
            const stealth = this.#window.stealth?.() === true;
            // Your Chrome's profile, as the owner chose it (none: refused below, with the profiles there).
            const profile = mode === "user" ? (this.#window.chromeProfile?.() ?? "").normalize("NFC").trim() : "";

            // A Chrome started in the other mode, or with other features, stealth or profile, is started again as they are
            // now (the launch script stops it).
            if (
                this.#forward !== undefined &&
                (this.#forward.mode !== mode || this.#forward.features !== features.join(",") || this.#forward.stealth !== stealth || this.#forward.profile !== profile)
            ) {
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

            if (mode !== "headless" && this.#window.platform === "darwin") {
                throw new Error(`Pi's browser as a window on macOS is not built yet: set Pi's browser on ${this.#machine.name} to headless in Settings › Machines.`);
            }

            /** Start Chrome there (or keep the one running as asked), and forward its DevTools port. */
            const launch = async (agent?: string) => {
                const windows = this.#window.platform === "windows";
                const yours = mode === "user" ? await this.#yourProfile(windows, profile) : undefined;
                const script = launchScript({
                    mode,
                    windows,
                    prepare: mode !== "headless" ? (this.#window.prepare?.() ?? "") : "",
                    features,
                    stealth,
                    dir: this.#dir,
                    ...(this.#window.proxy?.() === undefined ? {} : { proxy: this.#window.proxy()! }),
                    ...(agent === undefined ? {} : { agent }),
                    ...(yours ?? {}),
                    // Your Chrome: a fixed DevTools port (`LaunchOptions.ports`), the first of these free there.
                    ...(mode === "user" ? { ports: Array.from({ length: 6 }, () => 20_000 + Math.floor(Math.random() * 40_000)) } : {}),
                });
                // Copying your Chrome's profile takes longer than starting Chrome.
                const { code, out } = await this.#machine.run(script, mode === "user" ? 300 : 90);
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
                    this.#logOnce(`browser on ${this.#machine.name}: the facts kept in ${this.#dir}/facts.json are not whole; Chrome is read again`);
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
                            .writeFile(`${this.#machine.home}/${this.#dir}/facts.json`, new TextEncoder().encode(JSON.stringify(facts)))
                            .catch((error: unknown) => this.#logOnce(`browser on ${this.#machine.name}: could not keep ${this.#dir}/facts.json: ${error instanceof Error ? error.message : String(error)}`));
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
                profile,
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

    /**
     * Your Chrome's profile (PP-621): where its profiles are on the machine, read there, and the one the owner chose
     * (`WindowOptions.chromeProfile`); none chosen, or none or two by that name, refused with the profiles there. The
     * copy's `Local State` (only that profile, and its keys) staged beside the copy for the launch script.
     */
    async #yourProfile(windows: boolean, wanted: string): Promise<{ source: string; profile: string }> {
        const name = this.#machine.name;
        const { source, localState, profiles } = await readChromeProfiles(this.#machine, windows);
        const chosen = chooseChromeProfile(profiles, wanted);

        if (!("profile" in chosen)) {
            throw new Error(profileProblem(name, wanted, chosen));
        }

        let copied: { profile: string; localState: string };

        try {
            copied = copyLocalState(localState, chosen.profile.folder);
        } catch (error) {
            throw new Error(`Pi's browser could not copy your Chrome profile on ${name}: ${error instanceof Error ? error.message : String(error)}.`);
        }

        await this.#machine.writeFile(`${this.#machine.home}/${this.#dir}/local-state.json`, new TextEncoder().encode(copied.localState));

        return { source, profile: copied.profile };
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
        await this.#machine.run(stopScript(this.#dir), 30);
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
        const path = `${this.#machine.home}/${this.#dir}/uploads/${crypto.randomUUID()}/${name.replace(/[/\\]/g, "_")}`;

        await this.#machine.writeFile(path, bytes);

        return path;
    }
}
