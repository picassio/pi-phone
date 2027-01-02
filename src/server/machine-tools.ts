/**
 * Tools pi-phone installs on a machine, when the owner adds it or later (Settings › Machines; owner's decisions of
 * 2026-10-18, DESIGN.md section 4). Command-line programs run where bash runs, and in a session on a machine that is
 * the machine: so OfficeCLI, ripgrep, and fd go there, not on the phone.
 *
 * Each tool is the machine's own build at a pinned version, downloaded by the machine itself (curl or wget) and checked
 * against its sha256 before anything is kept, into `~/.pi/mobile/tools/<tool>/<version>/` (pi-env's daemon, there until pi-env 1.10, is in Pi's own tools folder now). A
 * small script in `~/.pi/mobile/tools/bin/` runs it, marked `# pi-phone-tool <id> <version>`, with what it needs
 * (OfficeCLI: never update or install itself); that folder is first on the PATH of bash in sessions on the machine
 * (`app.ts`). OfficeCLI's skills go with it, so Pi there reads them where they are. rg and fd are offered only when the
 * machine has none of its own. Nothing is installed without the owner's tick.
 *
 * A tool may be more than one program (ffmpeg and ffprobe), need others installed first (HyperFrames: Chrome and
 * ffmpeg), or be an npm app run by a Node of its own (HyperFrames: Node's release, then the app's pinned lockfile from
 * the phone's `third_party/`, installed with `npm ci --ignore-scripts`). One may be a runtime and a file it runs (TLC:
 * Temurin's JRE and tla2tools.jar), with variables naming them set for bash in sessions on the machine (`sessionEnvOf`).
 *
 * One tool is not a program pi-phone pins: Chrome Remote Desktop (PP-263, `crd.ts`), Google's signed host installer for
 * Windows from a rolling address, so it is checked by its Authenticode signature (Google LLC) instead of a sha256, and
 * installed with msiexec; it is not on bash's PATH.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { APP_ROOT } from "./config.ts";
import { ChromeRemoteDesktop, CRD_SIGNER, type CrdRun, type CrdState, type CrdWord, crdWord } from "./crd.ts";
import { HttpError } from "./errors.ts";
import { FORMAL_MODULE } from "./formal-checks.ts";
import type { Job, JobRecord, Jobs } from "./jobs.ts";
import type { Machine } from "./machines.ts";
import type { Places } from "./places.ts";
import { encodePowerShell } from "./powershell.ts";

/** Where the tools live on a machine, under its home. */
export const TOOLS_DIR = ".pi/mobile/tools";
/** The folder on bash's PATH there. */
export const TOOLS_BIN = `${TOOLS_DIR}/bin`;

type Target = `${"linux" | "darwin" | "android" | "windows"}-${"x64" | "arm64"}`;
/** A download, checked by its sha256. */
type Download = { url: string; sha256: string };
/**
 * The program inside a .tar.gz, .tar.xz, or .zip (by the url); absent: the download is the program. `more`: further
 * programs of the tool, each with a wrapper of its own (ffprobe beside ffmpeg), a member of this download or of their own
 * (`from`).
 */
type Asset = Download & {
    member?: string;
    more?: readonly { command: string; member: string; from?: Download }[];
    /** The version the program says in its hello (`ToolSpec.hello`): a computer-use driver's release tag. */
    says?: string;
};

export type ToolSpec = {
    id: string;
    name: string;
    /** The command bash runs. */
    command: string;
    version: string;
    description: string;
    /** Roughly what goes on the machine. */
    size: string;
    /** Offered only when the machine has no command of this name of its own. */
    onlyIfMissing?: boolean;
    /** Other commands that count as the machine's own (Chrome's other names), and files that do (written for sh). */
    alsoOwn?: string[];
    alsoOwnPaths?: string[];
    /** Set for the program (the wrapper exports them). */
    env?: Record<string, string>;
    /** Skills that go with it, from the phone's copy (`third_party/`): relative to APP_ROOT, or absolute (tests). */
    skills?: string;
    /** The whole archive (a .zip) is unpacked into its folder, and `member` is the program in it (Chrome's many files). */
    whole?: boolean;
    /** It works in the machine's desktop: on Linux it needs a signed-in (or virtual) desktop session (the computer-use driver). */
    desktop?: boolean;
    /** A retired tool's removal runs these sh lines too, after its wrappers and folder go (`RETIRED_TOOLS`). */
    removeAlso?: readonly string[];
    /** What makes it say its version, when not `--version` (ffmpeg: `-version`). */
    versionArg?: string;
    /** Not ticked in the lists until the owner ticks it (a big one: ffmpeg, HyperFrames). */
    optIn?: boolean;
    /** Tools (ids) installed before it when they are not, at their versions, even where the machine has its own. */
    needs?: string[];
    /** Set for the program to the wrapper of another tool's command in the tools' bin (HyperFrames: Chrome, ffmpeg). */
    envCommands?: Record<string, string>;
    /**
     * An npm app, run by the Node of its download (`whole`, `member` is `bin/node`): `dir` (relative to APP_ROOT, or
     * absolute in tests) holds its package.json and pinned package-lock.json, installed into `<version>/app/` with `npm ci
     * --ignore-scripts`; `bin` is its script there.
     */
    npm?: { dir: string; bin: string };
    /**
     * A Node program with no packages, run by the Node of its download (`whole`, `member` its node): `dir` (relative to
     * APP_ROOT, or absolute in tests) is copied whole into `<version>/app/` and `main` there is what the wrapper runs;
     * `with` (the same) is copied into `<version>/<its name>/` beside it (the relay's Chrome extension, PP-636).
     */
    script?: { dir: string; main: string; with?: { dir: string; name: string } };
    /**
     * Installed by its own code, not by `installScript`: Chrome Remote Desktop (`crd.ts`), whose `assets` are empty, as
     * its download is checked by `signer` (its Authenticode signature) rather than a pinned sha256 (a rolling address).
     */
    installer?: "crd";
    /** The download's Authenticode signer, checked instead of a sha256 (`installer`). */
    signer?: string;
    /** Offered on Windows only, for now. */
    windowsOnly?: boolean;
    /**
     * Arguments the wrapper puts before the caller's, `{dir}` standing for the version's folder on the machine (TLC:
     * `-cp {dir}/tla2tools.jar tlc2.TLC` for its Java).
     */
    args?: readonly string[];
    /**
     * The wrapper checks the program against its pinned sha256 before every start, and refuses to start one that changed
     * (the computer-use driver, PP-690): it lies in the user's own folder, where what they run could change it. On Windows
     * a PowerShell holds the file open from the check until the program has started, so nothing changes it in between.
     */
    pinnedStart?: boolean;
    /**
     * The install's last step starts the program without input and wants the computer-use protocol's first frame, its
     * hello, saying the asset's version (`Asset.says`), instead of `--version`.
     */
    hello?: boolean;
    /** Files of every platform, each downloaded and checked, kept as `<version>/<name>` (TLC's tla2tools.jar). */
    files?: readonly (Download & { name: string })[];
    /**
     * Set for bash in sessions on the machine while this version is installed (`sessionEnvOf`): a file of the version's
     * folder, or `{program}`, the program itself (TLC: `TLA2TOOLS` and `JAVA`, which the statechart skill runs).
     */
    sessionEnv?: Record<string, string>;
    /** The built-in extension (its module's file) whose switch shows or hides its skills in sessions there. */
    skillsModule?: string;
    assets: Partial<Record<Target, Asset>>;
};

const OFFICECLI = "https://github.com/iOfficeAI/OfficeCLI/releases/download/v1.0.157";
const RG = "https://github.com/BurntSushi/ripgrep/releases/download/15.2.0";
const FD = "https://github.com/sharkdp/fd/releases/download/v10.5.0";
const CHROME = "https://storage.googleapis.com/chrome-for-testing-public/155.0.8059.84";
/** BtbN's FFmpeg-Builds: the 9.0 release branch (n9.0.2 and 17 fixes), the month's last build, which it keeps two years. */
const BTBN = "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-09-30-13-08";
const BTBN_NAME = "ffmpeg-n9.0.2-17-g2a571b6068";
/** Martin Riedl's macOS release builds of FFmpeg 9.0.2 (signed), one zip per program. */
const RIEDL = "https://ffmpeg.martin-riedl.de/download/macos";
const NODE = "https://nodejs.org/dist/v24.22.2";
/** Eclipse Temurin's JRE 21 (GPLv2 with the Classpath Exception), the release's own `.sha256.txt` sums. */
const TEMURIN = "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13%2B9";
const JRE = "jdk-21.0.13+9-jre";

/** Where Chrome, Chromium, and Edge are put on macOS and Windows (Git Bash's paths), which no PATH may name. */
export const CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/c/Program Files/Google/Chrome/Application/chrome.exe",
    "/c/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "$HOME/AppData/Local/Google/Chrome/Application/chrome.exe",
    "/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/c/Program Files/Microsoft/Edge/Application/msedge.exe",
];

/**
 * Pi's browser on a machine (`browser/machine-engine.ts`) for a machine without its own Chrome: Chrome for Testing's
 * headless shell, offered when the machine has no Chrome, Chromium, or Edge of its own (by name on the PATH, or where
 * their installers put them).
 */
export const CHROME_TOOL: ToolSpec = {
    id: "chrome",
    name: "Chrome (headless)",
    command: "chrome-headless-shell",
    version: "155.0.8059.84",
    description: "Pi's browser for sessions on this machine, when it has no Chrome of its own",
    size: "about 285 MB",
    onlyIfMissing: true,
    alsoOwn: ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"],
    alsoOwnPaths: CHROME_PATHS,
    whole: true,
    // Chrome for Testing publishes no sums: these are of the files as downloaded on 2026-10-20.
    assets: {
        "linux-x64": { url: `${CHROME}/linux64/chrome-headless-shell-linux64.zip`, sha256: "a5d71b91aa996fef00517cd212b2dfb816b43055edefbe727e6fd562d4ae1f9c", member: "chrome-headless-shell-linux64/chrome-headless-shell" },
        "linux-arm64": { url: `${CHROME}/linux-arm64/chrome-headless-shell-linux-arm64.zip`, sha256: "0c83c2520b513835c712590781adbdbcab4c14ca04d4809be5055ff2c8937a51", member: "chrome-headless-shell-linux-arm64/chrome-headless-shell" },
        "darwin-arm64": { url: `${CHROME}/mac-arm64/chrome-headless-shell-mac-arm64.zip`, sha256: "7f111980bcb41e908d0fa3e969a625e7777ff683c1fc43fd7759d05ec3ffe52b", member: "chrome-headless-shell-mac-arm64/chrome-headless-shell" },
        "darwin-x64": { url: `${CHROME}/mac-x64/chrome-headless-shell-mac-x64.zip`, sha256: "3c5bf34eb8daa874e8b50edf900eab618b74c1b9596e596340278eeba4ff1ae1", member: "chrome-headless-shell-mac-x64/chrome-headless-shell" },
        "windows-x64": { url: `${CHROME}/win64/chrome-headless-shell-win64.zip`, sha256: "5ca590a4968864e219ea25ccd134597ef8898a733a4698c07fc3e8b2c480fef4", member: "chrome-headless-shell-win64/chrome-headless-shell.exe" },
        // There is no Windows arm64 build: Windows on Arm runs the x64 one.
        "windows-arm64": { url: `${CHROME}/win64/chrome-headless-shell-win64.zip`, sha256: "5ca590a4968864e219ea25ccd134597ef8898a733a4698c07fc3e8b2c480fef4", member: "chrome-headless-shell-win64/chrome-headless-shell.exe" },
    },
};

/**
 * On Windows, what pi-phone's old computer control left there (PP-179) goes with the retired tool: the scheduled task
 * "pi-phone ocu", its bridge if it runs, and the folder ~/.pi/mobile/computer (bridge.ps1, bridge.json, bridge.log).
 */
const OLD_WINDOWS_TASK = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "$dir = $env:PI_COMPUTER",
    "if ($dir -notlike '*\\.pi\\mobile\\computer') { throw ('not the old bridge folder: ' + $dir) }",
    "if (Get-ScheduledTask -TaskName 'pi-phone ocu' -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName 'pi-phone ocu' -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName 'pi-phone ocu' -Confirm:$false; Write-Output 'its scheduled task removed' }",
    "foreach ($each in @(Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\")) { if ([string]$each.CommandLine -like '*\\.pi\\mobile\\computer\\bridge.ps1*') { Stop-Process -Id $each.ProcessId -Force -ErrorAction SilentlyContinue; Write-Output 'its bridge stopped' } }",
    "Start-Sleep -Milliseconds 500",
    "if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force; Write-Output 'its folder removed' }",
].join("\n");

/**
 * Tools pi-phone no longer offers, installs or updates (PP-694): machine_tools remove still takes one off a machine
 * where it was installed (its wrappers and folder, and what `removeAlso` names). ocu, open-computer-use (PP-177): computer
 * control ran on it until the computer-use drivers replaced it (PP-688).
 */
export const RETIRED_TOOLS: readonly ToolSpec[] = [
    {
        id: "ocu",
        name: "Computer use (ocu, retired)",
        command: "ocu",
        version: "retired",
        description: "Retired: computer control runs on the Computer use driver. Removing it also removes pi-phone's old computer-control task on Windows.",
        size: "about 2.5 MB",
        assets: {},
        removeAlso: [
            `if command -v powershell.exe >/dev/null 2>&1 && command -v cygpath >/dev/null 2>&1; then PI_COMPUTER="$(cygpath -w "$HOME/.pi/mobile/computer")" powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodePowerShell(OLD_WINDOWS_TASK)}; fi`,
        ],
    },
];

const CU = "https://github.com/picassio/pi-roam-computer-use/releases/download";
const CU_WINDOWS = "driver-windows-v2-pp.1";
const CU_MACOS = "driver-v7-pp.1";
const CU_LINUX = "driver-linux-v1";

/**
 * The computer-use drivers (PP-688, PP-690): badlogic's pi-roam-computer-use (MIT), built and released by our fork's
 * GitHub Actions (`picassio/pi-roam-computer-use`, a GitHub fork of badlogic's; PI-PHONE.md there lists our patches and how to take upstream): Windows' in Rust (reads while locked, the owner's
 * decision of 2026-12-27), macOS' in Swift (one file for both kinds of Mac), and Linux's our own in Rust (PP-693: AT-SPI
 * and X11, static, one file per architecture; it finds the user's desktop by itself when started over SSH). pi-phone
 * speaks their protocol
 * (`docs/protocol.md` there) over the machine's connection. Each OS has its driver's own release tag (`says`); `version`
 * names the set pi-phone takes, raised whenever either changes. The wrapper checks the sha256 before every start; on
 * Windows the driver, started over SSH, brings itself into the signed-in desktop by a scheduled task of its own that runs
 * once and is deleted (no task or bridge of pi-phone's stays). Computer control runs on it on every system (PP-692,
 * PP-694). Opt-in: the lists offer it before a machine's system is known; computer control names it, and where to
 * install it, when a machine lacks it.
 */
export const CU_DRIVER_TOOL: ToolSpec = {
    id: "cu-driver",
    name: "Computer use driver",
    command: "cu-driver",
    version: "pp.2",
    description: `The computer-use drivers of badlogic's pi-roam-computer-use (MIT), built by pi-phone's fork: ${CU_WINDOWS} on Windows, ${CU_MACOS} on macOS, pi-phone's own ${CU_LINUX} on Linux (X11). Checked before every start.`,
    size: "about 2 MB",
    // The Linux driver works in a desktop session (X11 or Xvfb), not on Wayland.
    desktop: true,
    optIn: true,
    pinnedStart: true,
    hello: true,
    // The releases' own .sha256 files.
    assets: {
        "windows-x64": { url: `${CU}/${CU_WINDOWS}/computer-use-driver-windows.exe`, sha256: "b4f4d38ad12efa28e3389194c816d8a0d2681e8d6fb23296113938d98f177d99", says: CU_WINDOWS },
        // Windows on Arm runs the x64 build emulated.
        "windows-arm64": { url: `${CU}/${CU_WINDOWS}/computer-use-driver-windows.exe`, sha256: "b4f4d38ad12efa28e3389194c816d8a0d2681e8d6fb23296113938d98f177d99", says: CU_WINDOWS },
        // One file for both kinds of Mac; untried on a Mac of the owner's (none yet).
        "darwin-arm64": { url: `${CU}/${CU_MACOS}/computer-use-driver-macos`, sha256: "de58d07a310fa1a145310f858c66f062e2967fbcfb5db9eebcf3443d510ac999", says: CU_MACOS },
        "darwin-x64": { url: `${CU}/${CU_MACOS}/computer-use-driver-macos`, sha256: "de58d07a310fa1a145310f858c66f062e2967fbcfb5db9eebcf3443d510ac999", says: CU_MACOS },
        // Static (musl): any Linux with X11 and AT-SPI.
        "linux-x64": { url: `${CU}/${CU_LINUX}/computer-use-driver-linux-x64`, sha256: "8bad6e31ddeed93d1c42d099b34438378b337418e65d385fae5a976b0d591ddc", says: CU_LINUX },
        "linux-arm64": { url: `${CU}/${CU_LINUX}/computer-use-driver-linux-arm64`, sha256: "c4850ef7868b35482036666559ed33bfd70bb2e07c7f850e6f2c0057d3db5102", says: CU_LINUX },
    },
};

/**
 * Chrome Remote Desktop (PP-263): Google's host, so the owner unlocks and sees a Windows machine from their phone (the
 * lock screen is out of computer use's reach). The machine downloads Google's MSI itself (never passed on by pi-phone)
 * from its rolling address, so it is checked by its Authenticode signature (Google LLC), not a sha256: the exception to
 * the rule above. `crd.ts` installs, connects, reads and removes it. Windows x64 only for now; Linux and macOS later.
 */
export const CRD_TOOL: ToolSpec = {
    id: "crd",
    name: "Chrome Remote Desktop",
    command: "remoting_start_host",
    version: "Google's current",
    description: "Chrome Remote Desktop: unlock and see this computer from your phone. Google's host, its signature checked; you connect it to your Google account on a card.",
    size: "about 25 MB",
    optIn: true,
    installer: "crd",
    signer: CRD_SIGNER,
    windowsOnly: true,
    assets: {},
};

/**
 * ffmpeg and ffprobe (PP-246), for HyperFrames and video work: static builds, GPL. Linux and Windows: BtbN's (GPLv3), sums
 * from the release's checksums.sha256; macOS: Martin Riedl's (GPL, built with --enable-nonfree, so not to be passed on;
 * the machine downloads it for itself), sums from his .sha256 files. Windows on Arm has BtbN's own arm64 build.
 */
export const FFMPEG_TOOL: ToolSpec = {
    id: "ffmpeg",
    name: "ffmpeg",
    command: "ffmpeg",
    version: "9.0.2",
    description: "ffmpeg and ffprobe: encode, cut, and measure video and audio (static GPL builds)",
    size: "about 350 MB (150 MB on macOS)",
    onlyIfMissing: true,
    optIn: true,
    versionArg: "-version",
    assets: {
        "linux-x64": {
            url: `${BTBN}/${BTBN_NAME}-linux64-gpl-9.0.tar.xz`,
            sha256: "68ee646831adaae2495618346f3bba94ff207ff83bbd34d643e7004730d66269",
            member: `${BTBN_NAME}-linux64-gpl-9.0/bin/ffmpeg`,
            more: [{ command: "ffprobe", member: `${BTBN_NAME}-linux64-gpl-9.0/bin/ffprobe` }],
        },
        "linux-arm64": {
            url: `${BTBN}/${BTBN_NAME}-linuxarm64-gpl-9.0.tar.xz`,
            sha256: "91afcd7695d4bbbb9e0057aa10baaf9875ec4e1a97303f9059ec971336a2ab46",
            member: `${BTBN_NAME}-linuxarm64-gpl-9.0/bin/ffmpeg`,
            more: [{ command: "ffprobe", member: `${BTBN_NAME}-linuxarm64-gpl-9.0/bin/ffprobe` }],
        },
        "windows-x64": {
            url: `${BTBN}/${BTBN_NAME}-win64-gpl-9.0.zip`,
            sha256: "a0e45723c72141975f51d8666302e614711745f3102b704ca3f82c897a58d278",
            member: `${BTBN_NAME}-win64-gpl-9.0/bin/ffmpeg.exe`,
            more: [{ command: "ffprobe", member: `${BTBN_NAME}-win64-gpl-9.0/bin/ffprobe.exe` }],
        },
        "windows-arm64": {
            url: `${BTBN}/${BTBN_NAME}-winarm64-gpl-9.0.zip`,
            sha256: "6dcd0626f9f6d6c7323565e57410e9f37ed14a85946ec9ea9caff294ca32f5c0",
            member: `${BTBN_NAME}-winarm64-gpl-9.0/bin/ffmpeg.exe`,
            more: [{ command: "ffprobe", member: `${BTBN_NAME}-winarm64-gpl-9.0/bin/ffprobe.exe` }],
        },
        "darwin-arm64": {
            url: `${RIEDL}/arm64/1789931890_9.0.2/ffmpeg.zip`,
            sha256: "c8ed4c4e6978a03c485edbfe4e0a5dc2380f8a30bba5150531b31b094492d924",
            member: "ffmpeg",
            more: [
                {
                    command: "ffprobe",
                    member: "ffprobe",
                    from: { url: `${RIEDL}/arm64/1789931890_9.0.2/ffprobe.zip`, sha256: "fcbe839537485eaee7a7a8bc5cbc0f90d53617e80943e8a5b2e31cb851197ea6" },
                },
            ],
        },
        "darwin-x64": {
            url: `${RIEDL}/amd64/1789931006_9.0.2/ffmpeg.zip`,
            sha256: "7c6b4125b191cbf773832dc51f424cf2b6bb7da43007d1e066f95909e47cacd4",
            member: "ffmpeg",
            more: [
                {
                    command: "ffprobe",
                    member: "ffprobe",
                    from: { url: `${RIEDL}/amd64/1789931006_9.0.2/ffprobe.zip`, sha256: "2322438ed2f6319a691291b247d09c69dcaa3a982460d1f269a7e1af335cfdfd" },
                },
            ],
        },
    },
};

/**
 * HyperFrames (HeyGen, Apache-2.0; PP-246): HTML and GSAP compositions rendered to MP4, frame by frame in Chrome headless
 * shell, encoded by ffmpeg. An npm app (Node >= 22) run by Node 24.22.2 LTS of its own (nodejs.org's release, sums from
 * its SHASUMS256.txt), from `third_party/hyperframes/`'s lockfile (hyperframes 0.8.216 and every dependency pinned with
 * its integrity). It needs no install scripts (esbuild's only checks its binary). The wrapper turns off its telemetry
 * (PostHog), update checks, self-installs (of itself, its skills, and optional packages), and points it at pi-phone's
 * Chrome headless shell and ffmpeg, installed before it. Bumping Node or the lockfile bumps `version`.
 */
export const HYPERFRAMES_TOOL: ToolSpec = {
    id: "hyperframes",
    name: "HyperFrames",
    command: "hyperframes",
    version: "0.8.216",
    description: "Render HTML and GSAP compositions to MP4 (HeyGen's HyperFrames, telemetry off); installs Chrome (headless) and ffmpeg with it",
    size: "about 320 MB; with Chrome and ffmpeg about 920 MB",
    optIn: true,
    needs: ["chrome", "ffmpeg"],
    env: {
        HYPERFRAMES_NO_TELEMETRY: "1",
        DO_NOT_TRACK: "1",
        HYPERFRAMES_NO_UPDATE_CHECK: "1",
        HYPERFRAMES_NO_AUTO_INSTALL: "1",
        HYPERFRAMES_NO_OPTIONAL_INSTALL: "1",
        HYPERFRAMES_SKIP_SKILLS: "1",
    },
    envCommands: { HYPERFRAMES_BROWSER_PATH: "chrome-headless-shell", HYPERFRAMES_FFMPEG_PATH: "ffmpeg", HYPERFRAMES_FFPROBE_PATH: "ffprobe" },
    npm: { dir: "third_party/hyperframes", bin: "node_modules/hyperframes/bin/hyperframes.mjs" },
    whole: true,
    // Linux and macOS only: on Windows it is untried, and Node there cannot start the Chrome wrapper (a sh script).
    assets: {
        "linux-x64": { url: `${NODE}/node-v24.22.2-linux-x64.tar.gz`, sha256: "361718c444e49af2ca5a110c83ba6a8901143f23ab285ebbef0341f391f482a9", member: "node-v24.22.2-linux-x64/bin/node" },
        "linux-arm64": { url: `${NODE}/node-v24.22.2-linux-arm64.tar.gz`, sha256: "95c264150aceb7f3437a29fd6984924f5f8d1511ea3cbd6c508b83f6c555dae2", member: "node-v24.22.2-linux-arm64/bin/node" },
        "darwin-arm64": { url: `${NODE}/node-v24.22.2-darwin-arm64.tar.gz`, sha256: "aa9549349e47dffaa42dcf95d6e06ade8c4bdafc980979883b88767670df385a", member: "node-v24.22.2-darwin-arm64/bin/node" },
        "darwin-x64": { url: `${NODE}/node-v24.22.2-darwin-x64.tar.gz`, sha256: "d5e336d588c45be0c37dbd52cc29895593009ca4997a77a1fd02815131ed0e52", member: "node-v24.22.2-darwin-x64/bin/node" },
    },
};

/**
 * TLC (PP-316): the TLA+ model checker, for pstack's statechart skill (the Formal checks extension,
 * `third_party/pstack-statechart/`, copied beside it). Eclipse Temurin's JRE 21.0.13+9 (the release's sums), unpacked
 * whole, and tla2tools.jar 1.7.4 (MIT; the sum the skill's own `run.ts` pins). `tlc` runs TLC itself; bash in sessions
 * on the machine has `TLA2TOOLS` and `JAVA`, which the skill's script uses instead of mise. No Android build: the
 * phone has no Java. Bumping the JRE or the jar bumps `version`.
 */
export const TLC_TOOL: ToolSpec = {
    id: "tlc",
    name: "TLC (TLA+)",
    command: "tlc",
    version: "1.7.4",
    description: "TLC checks TLA+ models, for the statechart skill (Formal checks): Temurin's JRE 21 and tla2tools.jar 1.7.4",
    size: "about 165 MB",
    optIn: true,
    whole: true,
    args: ["-XX:+UseParallelGC", "-cp", "{dir}/tla2tools.jar", "tlc2.TLC"],
    files: [
        {
            name: "tla2tools.jar",
            url: "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar",
            sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
        },
    ],
    sessionEnv: { TLA2TOOLS: "tla2tools.jar", JAVA: "{program}" },
    skills: "third_party/pstack-statechart/skills",
    skillsModule: FORMAL_MODULE,
    assets: {
        "linux-x64": { url: `${TEMURIN}/OpenJDK21U-jre_x64_linux_hotspot_21.0.13_9.tar.gz`, sha256: "a535a1df9c6284d9618872984e026ae0352d1f7e9e0605425c0e6114f47351dd", member: `${JRE}/bin/java` },
        "linux-arm64": { url: `${TEMURIN}/OpenJDK21U-jre_aarch64_linux_hotspot_21.0.13_9.tar.gz`, sha256: "b1734db7ade49c3f6acc6ae06233b8c2dd90e3e2f00f67000ae1c972aaa64d8c", member: `${JRE}/bin/java` },
        "darwin-arm64": { url: `${TEMURIN}/OpenJDK21U-jre_aarch64_mac_hotspot_21.0.13_9.tar.gz`, sha256: "225bab0a09491ef06835488cd942f5d2befa9a0410a2484f0c8bbcf7506ec09a", member: `${JRE}/Contents/Home/bin/java` },
        "darwin-x64": { url: `${TEMURIN}/OpenJDK21U-jre_x64_mac_hotspot_21.0.13_9.tar.gz`, sha256: "c909674b1c10c261b9a3fb7e9c0efebd303e33f88a4fe84be7135b5e2d711f89", member: `${JRE}/Contents/Home/bin/java` },
        "windows-x64": { url: `${TEMURIN}/OpenJDK21U-jre_x64_windows_hotspot_21.0.13_9.zip`, sha256: "2332c0b4cff6bed722da3567c91d5e47568bcba863fa4945d0a8d6fc76158628", member: `${JRE}/bin/java.exe` },
    },
};

/**
 * The Chrome relay (PP-636): its host (`native/chrome-relay-host/relay-host.mjs`, no packages) run by Node 24.22.2 LTS of
 * its own (nodejs.org's release, sums from its SHASUMS256.txt, as HyperFrames'), and pi-phone's Chrome extension
 * (`native/chrome-relay/`) beside it in `extension/`, the folder the person loads unpacked in their Chrome. pi-phone
 * starts the host only while Pi's browser uses it (`browser/relay-engine.ts`). Bumping Node, the host or the extension
 * bumps `version` (1.1.0: several Chrome profiles at once, PP-642).
 */
export const RELAY_TOOL: ToolSpec = {
    id: "relay",
    name: "Chrome relay",
    command: "pi-relay-host",
    version: "1.1.0",
    description: "Pi uses tabs of your own Chrome here that you give it, through pi-phone's Chrome extension: no remote debugging flag. The host runs only while Pi uses it.",
    size: "about 110 MB (Node of its own)",
    optIn: true,
    whole: true,
    script: { dir: "native/chrome-relay-host", main: "relay-host.mjs", with: { dir: "native/chrome-relay", name: "extension" } },
    assets: {
        "linux-x64": { url: `${NODE}/node-v24.22.2-linux-x64.tar.gz`, sha256: "361718c444e49af2ca5a110c83ba6a8901143f23ab285ebbef0341f391f482a9", member: "node-v24.22.2-linux-x64/bin/node" },
        "linux-arm64": { url: `${NODE}/node-v24.22.2-linux-arm64.tar.gz`, sha256: "95c264150aceb7f3437a29fd6984924f5f8d1511ea3cbd6c508b83f6c555dae2", member: "node-v24.22.2-linux-arm64/bin/node" },
        "darwin-arm64": { url: `${NODE}/node-v24.22.2-darwin-arm64.tar.gz`, sha256: "aa9549349e47dffaa42dcf95d6e06ade8c4bdafc980979883b88767670df385a", member: "node-v24.22.2-darwin-arm64/bin/node" },
        "darwin-x64": { url: `${NODE}/node-v24.22.2-darwin-x64.tar.gz`, sha256: "d5e336d588c45be0c37dbd52cc29895593009ca4997a77a1fd02815131ed0e52", member: "node-v24.22.2-darwin-x64/bin/node" },
        "windows-x64": { url: `${NODE}/node-v24.22.2-win-x64.zip`, sha256: "ca1bff5d8ead13c9f2ea404a176db46bd430704d5b5113734049fa365e7799e2", member: "node-v24.22.2-win-x64/node.exe" },
        "windows-arm64": { url: `${NODE}/node-v24.22.2-win-arm64.zip`, sha256: "f47968c213105077f64c6510f007632c0ca2574802a0b5067c327c49abe1c468", member: "node-v24.22.2-win-arm64/node.exe" },
    },
};

/** The tools offered: every one, but the Chrome relay only while its setting (`browser.relay`, PP-636) is on. */
export const toolsOffered = (relay: boolean): readonly ToolSpec[] => (relay ? TOOLS : TOOLS.filter((tool) => tool.id !== RELAY_TOOL.id));

/** The tools, as the list shows them. Versions and sums are pinned: OfficeCLI's and rg's from their releases' own sums. */
export const TOOLS: readonly ToolSpec[] = [
    {
        id: "officecli",
        name: "OfficeCLI",
        command: "officecli",
        version: "1.0.157",
        description: "Create, read, and edit Word, Excel, and PowerPoint files; with its skills for Pi",
        size: "about 35 MB",
        env: { OFFICECLI_SKIP_UPDATE: "1", OFFICECLI_NO_AUTO_INSTALL: "1" },
        skills: "third_party/officecli/skills",
        assets: {
            "linux-x64": { url: `${OFFICECLI}/officecli-linux-x64`, sha256: "f8eefe88dbfa7464bee421e5421efe57fc26bc3180b30e56eef58594c8245c94" },
            "linux-arm64": { url: `${OFFICECLI}/officecli-linux-arm64`, sha256: "60db926c8a1371984b9e99622a834777befb02b6f73d0f3fff914ffcc2760d2f" },
            "darwin-arm64": { url: `${OFFICECLI}/officecli-mac-arm64`, sha256: "0dae0990a9cc29688a5d54469f984c34e5b15ab6bbd194a0ffdc571bb9040124" },
            "darwin-x64": { url: `${OFFICECLI}/officecli-mac-x64`, sha256: "178c1e9ebaf44c24d2b4b359064a5dea6eb7b2f539809871a3de1c09599dff9f" },
            "windows-x64": { url: `${OFFICECLI}/officecli-win-x64.exe`, sha256: "bd64eba587e56cc71709cdd1f38ae9ac77cd65a9c8ea744b0996897c0557e343" },
            "windows-arm64": { url: `${OFFICECLI}/officecli-win-arm64.exe`, sha256: "786e08b1ccf09c3a2107912537fe25fa82970b30145e3c59e09d83bf4032b065" },
            // Termux on Android: the fork's NativeAOT build, as the phone runs it (scripts/officecli.ts).
            "android-arm64": {
                url: "https://github.com/picassio/OfficeCLI/releases/download/android-v1.0.157/officecli-android-arm64.tar.gz",
                sha256: "c51163af08481e0240308d438921e8f367e5017261ad07407fb93b8b50367160",
                member: "officecli/officecli",
            },
        },
    },
    {
        id: "rg",
        name: "ripgrep (rg)",
        command: "rg",
        version: "15.2.0",
        description: "Fast search through files, as Pi uses it",
        size: "about 6 MB",
        onlyIfMissing: true,
        assets: {
            "linux-x64": { url: `${RG}/ripgrep-15.2.0-x86_64-unknown-linux-musl.tar.gz`, sha256: "33e15bcf1624b25cdd2a55813a47a2f95dbe126268203e76aa6a585d1e7b149c", member: "ripgrep-15.2.0-x86_64-unknown-linux-musl/rg" },
            "linux-arm64": { url: `${RG}/ripgrep-15.2.0-aarch64-unknown-linux-musl.tar.gz`, sha256: "800b1e7206afe799dfb5a6901f23147cfaabe0e52210538100f61e86e1740915", member: "ripgrep-15.2.0-aarch64-unknown-linux-musl/rg" },
            "android-arm64": { url: `${RG}/ripgrep-15.2.0-aarch64-unknown-linux-musl.tar.gz`, sha256: "800b1e7206afe799dfb5a6901f23147cfaabe0e52210538100f61e86e1740915", member: "ripgrep-15.2.0-aarch64-unknown-linux-musl/rg" },
            "darwin-arm64": { url: `${RG}/ripgrep-15.2.0-aarch64-apple-darwin.tar.gz`, sha256: "3750b2e93f37e0c692657da574d7019a101c0084da05a790c83fd335bad973e4", member: "ripgrep-15.2.0-aarch64-apple-darwin/rg" },
            "darwin-x64": { url: `${RG}/ripgrep-15.2.0-x86_64-apple-darwin.tar.gz`, sha256: "af7825fcc69a2afc7a7aea55fc9af90e26421d8f20fe59df32e233c0b8a231c1", member: "ripgrep-15.2.0-x86_64-apple-darwin/rg" },
            "windows-x64": { url: `${RG}/ripgrep-15.2.0-x86_64-pc-windows-msvc.zip`, sha256: "71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5", member: "ripgrep-15.2.0-x86_64-pc-windows-msvc/rg.exe" },
            "windows-arm64": { url: `${RG}/ripgrep-15.2.0-aarch64-pc-windows-msvc.zip`, sha256: "e4abca10c3a64ebea742667dd7009449d49403db5460dd6873e389fa2945360f", member: "ripgrep-15.2.0-aarch64-pc-windows-msvc/rg.exe" },
        },
    },
    {
        id: "fd",
        name: "fd",
        command: "fd",
        version: "10.5.0",
        description: "Fast file finding by name, as Pi uses it",
        size: "about 4 MB",
        onlyIfMissing: true,
        // fd's releases publish no sums: these are of the files as downloaded on 2026-10-18.
        assets: {
            "linux-x64": { url: `${FD}/fd-v10.5.0-x86_64-unknown-linux-musl.tar.gz`, sha256: "761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7", member: "fd-v10.5.0-x86_64-unknown-linux-musl/fd" },
            "linux-arm64": { url: `${FD}/fd-v10.5.0-aarch64-unknown-linux-musl.tar.gz`, sha256: "d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4", member: "fd-v10.5.0-aarch64-unknown-linux-musl/fd" },
            "android-arm64": { url: `${FD}/fd-v10.5.0-aarch64-unknown-linux-musl.tar.gz`, sha256: "d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4", member: "fd-v10.5.0-aarch64-unknown-linux-musl/fd" },
            "darwin-arm64": { url: `${FD}/fd-v10.5.0-aarch64-apple-darwin.tar.gz`, sha256: "b67e1836c468e42e411984b56e52fa7abec08c2bd22c867398e7cc134aac5e12", member: "fd-v10.5.0-aarch64-apple-darwin/fd" },
            "darwin-x64": { url: `${FD}/fd-v10.5.0-x86_64-apple-darwin.tar.gz`, sha256: "7e31028c62c6955877735d0406807aa484c2a5e6f86235a59e26c29c301da590", member: "fd-v10.5.0-x86_64-apple-darwin/fd" },
            "windows-x64": { url: `${FD}/fd-v10.5.0-x86_64-pc-windows-msvc.zip`, sha256: "a227701b8551c35a9931d9f6da75503cf86d88e182d71fb849a70864c5d57cd7", member: "fd-v10.5.0-x86_64-pc-windows-msvc/fd.exe" },
            "windows-arm64": { url: `${FD}/fd-v10.5.0-aarch64-pc-windows-msvc.zip`, sha256: "a2bcddcfd259b05357a77bbc6cd671fdb30f63fd266a0e748305890a8c5ceaa6", member: "fd-v10.5.0-aarch64-pc-windows-msvc/fd.exe" },
        },
    },
    CHROME_TOOL,
    CU_DRIVER_TOOL,
    // After Chrome and ffmpeg, which it needs.
    FFMPEG_TOOL,
    HYPERFRAMES_TOOL,
    TLC_TOOL,
    CRD_TOOL,
    RELAY_TOOL,
];

/** One tool on one machine, as the list shows it. */
export type ToolStatus = {
    id: string;
    name: string;
    version: string;
    description: string;
    size: string;
    /** It needs a desktop session on Linux (the computer-use driver). */
    desktop: boolean;
    /** Not ticked until the owner ticks it (`ToolSpec.optIn`). */
    optIn: boolean;
    /** Checked by this Authenticode signer instead of a sha256 (Chrome Remote Desktop). */
    signer?: string;
    /** Windows only, for now. */
    windowsOnly?: boolean;
    /** Chrome Remote Desktop: how it stands there (on a Windows machine). */
    crd?: CrdWord;
    /** The machine has no build of it: not offered. */
    supported: boolean;
    /** Installed by pi-phone, and which version. */
    installed?: string;
    /** The machine's own, where it is (rg, fd): not offered. */
    own?: string;
    /** Whether the list offers it, ticked. */
    offered: boolean;
};

export type InstallResult = { id: string; ok: boolean; version?: string; said: string };

/** A tool as the lists before connecting offer it (Settings › Machines, the machine_add card): ticked, unless `optIn`. */
export type ToolOffer = { id: string; name: string; version: string; description: string; size: string; onlyIfMissing: boolean; desktop: boolean; optIn: boolean; windowsOnly: boolean; signer?: string };

export const toolOffer = (tool: ToolSpec): ToolOffer => ({
    id: tool.id,
    name: tool.name,
    version: tool.version,
    description: tool.description,
    size: tool.size,
    onlyIfMissing: tool.onlyIfMissing === true,
    desktop: tool.desktop === true,
    optIn: tool.optIn === true,
    windowsOnly: tool.windowsOnly === true,
    ...(tool.signer === undefined ? {} : { signer: tool.signer }),
});

/**
 * The tools to install on a machine just connected: those ticked (`wanted`, ids) that it offers (`ToolStatus.offered`:
 * it has a build, it is not installed at this version, and for rg and fd it has none of its own). An id that is no tool
 * is refused.
 */
export function toolsToInstall(statuses: readonly ToolStatus[], wanted: readonly string[], catalog: readonly ToolSpec[] = TOOLS): string[] {
    const unknown = wanted.filter((id) => !catalog.some((tool) => tool.id === id));

    if (unknown.length > 0) {
        throw new Error(`No tool ${unknown.join(", ")}. The tools are ${catalog.map((tool) => tool.id).join(", ")}.`);
    }

    return statuses.filter((status) => status.offered && wanted.includes(status.id)).map((status) => status.id);
}

/** A value for a single-quoted sh word. */
const q = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** The machine's build target, or undefined when the app has none for it. */
function targetOf(machine: Machine): Target | undefined {
    const remote = machine.remote;

    if (remote === undefined) {
        return undefined;
    }

    return `${remote.platform}-${remote.arch}` as Target;
}

/**
 * Status of each tool, from one script: the marker of pi-phone's wrapper, else the machine's own command. Tools with an
 * installer of their own (Chrome Remote Desktop) are read by theirs.
 */
export function statusScript(catalog: readonly ToolSpec[]): string {
    return [
        `T="$HOME/${TOOLS_DIR}"`,
        ...catalog.filter((tool) => tool.installer === undefined).map(
            (tool) =>
                `if [ -f "$T/bin/${tool.command}" ]; then echo "${tool.id} installed $(sed -n 's/^# pi-phone-tool [^ ]* //p' "$T/bin/${tool.command}" | head -n 1)"; ` +
                `else own=$(PATH=$(printf %s "$PATH" | tr ':' '\\n' | grep -v "/${TOOLS_BIN}$" | paste -sd: -); for c in ${[tool.command, ...(tool.alsoOwn ?? [])].join(" ")}; do command -v $c 2>/dev/null && break; done | head -n 1); ` +
                (tool.alsoOwnPaths === undefined ? "" : `[ -n "$own" ] || for p in ${tool.alsoOwnPaths.map((path) => `"${path}"`).join(" ")}; do if [ -x "$p" ]; then own="$p"; break; fi; done; `) +
                `if [ -n "$own" ]; then echo "${tool.id} own $own"; else echo "${tool.id} none"; fi; fi`,
        ),
    ].join("\n");
}

/**
 * The wrapper bash runs as the tool's command: its marker names the tool and version (`statusScript`). It runs `binary`
 * with `args` first (an npm app's script, for its Node), and sets `envCommands` to wrappers in the tools' bin under `home`.
 */
export function wrapperOf(tool: ToolSpec, binary: string, home: string, args: readonly string[] = [], pin?: { sha256: string; windows: boolean }): string {
    if (tool.pinnedStart === true) {
        if (pin === undefined || !/^[0-9a-f]{64}$/.test(pin.sha256)) {
            throw new Error(`${tool.name} starts only checked: its wrapper needs the download's sha256.`);
        }

        if (args.length > 0) {
            throw new Error(`${tool.name} starts only checked: its wrapper puts no arguments before the caller's.`);
        }

        return pinnedWrapper(tool, binary, pin.sha256, pin.windows);
    }

    return [
        "#!/bin/sh",
        `# pi-phone-tool ${tool.id} ${tool.version}`,
        ...Object.entries(tool.env ?? {}).map(([name, value]) => `export ${name}=${q(value)}`),
        ...Object.entries(tool.envCommands ?? {}).map(([name, command]) => `export ${name}=${q(`${home}/${TOOLS_BIN}/${command}`)}`),
        // Android's OfficeCLI needs Termux's OpenSSL (Android's own libssl aborts it); elsewhere $PREFIX is unset.
        ...(tool.id === "officecli" ? ['if [ -n "$PREFIX" ] && [ -d "$PREFIX/lib" ]; then export LD_LIBRARY_PATH="$PREFIX/lib"; fi'] : []),
        `exec ${[binary, ...args].map(q).join(" ")} "$@"`,
        "",
    ].join("\n");
}

/** What a wrapper that checks says when the program changed since it was installed (`ToolSpec.pinnedStart`). */
const changedSaid = (tool: ToolSpec) => `${tool.command}: its file changed on this machine since it was installed: nothing was started. Install it again in Settings > Machines > Install tools.`;

/**
 * The wrapper of a tool that starts only checked (`ToolSpec.pinnedStart`): the program's sha256 against `sha256`, then
 * the program, with the caller's arguments. On Windows a PowerShell (as an encoded command: no quoting between Git Bash
 * and Windows) opens the file so that nobody may write it, checks it, starts it with its own input and output, closes
 * the file once it runs, and ends with it; the arguments go to it in `PI_PHONE_TOOL_ARGS`. The exit code 97 says it
 * changed. As badlogic's plugin starts its driver (`systems.ts` there).
 */
function pinnedWrapper(tool: ToolSpec, binary: string, sha256: string, windows: boolean): string {
    const head = ["#!/bin/sh", `# pi-phone-tool ${tool.id} ${tool.version}`, ...Object.entries(tool.env ?? {}).map(([name, value]) => `export ${name}=${q(value)}`)];

    if (!windows) {
        return [
            ...head,
            `f=${q(binary)}`,
            'if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$f" | cut -d" " -f1); else got=$(shasum -a 256 "$f" | cut -d" " -f1); fi',
            `if [ "$got" != ${q(sha256)} ]; then echo ${q(changedSaid(tool))} >&2; exit 97; fi`,
            'exec "$f" "$@"',
            "",
        ].join("\n");
    }

    return [
        ...head,
        'export PI_PHONE_TOOL_ARGS="$*"',
        `exec ${pinnedPowerShell(tool, binary, sha256).join(" ")}`,
        "",
    ].join("\n");
}

/**
 * The PowerShell command line that starts a checked program on Windows (`pinnedWrapper`, `cuDriverStart`), its script
 * encoded (UTF-16LE base64), so no shell between quotes any of it. Its arguments come in `PI_PHONE_TOOL_ARGS`.
 */
function pinnedPowerShell(tool: ToolSpec, binary: string, sha256: string): string[] {
    const ps = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const script = [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        `$path = ${ps(binary)}`,
        "$file = [IO.File]::Open($path, 'Open', 'Read', 'Read')",
        "$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($file)).Replace('-', '').ToLower()",
        `if ($hash -ne ${ps(sha256)}) { [Console]::Error.WriteLine(${ps(changedSaid(tool))}); exit 97 }`,
        "$start = New-Object Diagnostics.ProcessStartInfo $path",
        "$start.Arguments = [string]$env:PI_PHONE_TOOL_ARGS",
        "$start.UseShellExecute = $false",
        "$program = [Diagnostics.Process]::Start($start)",
        "$file.Close()",
        "$program.WaitForExit()",
        "exit $program.ExitCode",
    ].join("\n");

    // -InputFormat None: else PowerShell reads the input that is the program's.
    return ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

/**
 * How pi-phone starts the computer-use driver on a machine (PP-691's driver client, over pi-env's processes): the
 * command, which checks the driver's sha256 before it starts it, as its wrapper does. On Windows the PowerShell itself
 * (a process starts no sh script there); elsewhere sh with the wrapper. Its arguments, if any, go in
 * `PI_PHONE_TOOL_ARGS` on Windows. On Linux the machine's desktop setup line (`prepare`, Menu › Computer control: a
 * virtual desktop's DISPLAY and session bus) runs first, in the same shell. A machine without the driver at the current
 * version is refused, naming where to install it.
 */
export function cuDriverStart(machine: Pick<Machine, "name" | "remote" | "tools">, prepare = ""): readonly string[] {
    const tool = CU_DRIVER_TOOL;
    const target = targetOf(machine as Machine);
    const asset = target === undefined ? undefined : tool.assets[target];

    if (asset === undefined) {
        throw new Error(`${tool.name} has no build for ${machine.name}${machine.remote === undefined ? " (not connected)" : ` (${machine.remote.platform} ${machine.remote.arch})`}.`);
    }

    const installed = machine.tools?.[tool.id];

    if (installed !== tool.version) {
        throw new Error(
            `${installed === undefined ? `${tool.name} is not installed on ${machine.name}` : `${tool.name} ${installed} on ${machine.name} is not ${tool.version}`}: install it in Settings › Machines › ${machine.name} › Install tools (or machine_tools).`,
        );
    }

    const base = `${machine.remote!.home}/${TOOLS_DIR}`;
    const platform = machine.remote!.platform;

    if (platform === "windows") {
        return pinnedPowerShell(tool, `${base}/${tool.id}/${tool.version}/${tool.command}.exe`, asset.sha256);
    }

    const wrapper = `${base}/bin/${tool.command}`;

    return platform === "linux" && prepare.trim() !== "" ? ["/bin/sh", "-c", `${prepare.trim()}\nexec /bin/sh "$0"`, wrapper] : ["/bin/sh", wrapper];
}

/** How a downloaded archive unpacks, by its url: tar's flag for a .tar.gz or .tar.xz, "zip", or none (the program). */
function packOf(url: string): "z" | "J" | "zip" | undefined {
    return url.endsWith(".zip") ? "zip" : url.endsWith(".tar.gz") || url.endsWith(".tgz") ? "z" : url.endsWith(".tar.xz") ? "J" : undefined;
}

/**
 * The script that installs one tool's asset (its downloads, each checked), and writes its wrappers, one per program; its
 * last line is the tool's version. An npm app's package.json and package-lock.json are in `<version>/app/` before it runs
 * (`MachineTools.install` copies them there).
 */
export function installScript(tool: ToolSpec, asset: Asset, home: string, windows = false): string {
    const dir = `"$T/${tool.id}/${tool.version}"`;
    const base = `${home}/${TOOLS_DIR}/${tool.id}/${tool.version}`;
    // On Windows a program keeps its .exe: Windows runs files by it. Git Bash (Pi's shell there) runs the wrapper.
    const fileOf = (command: string) => (windows ? `${command}.exe` : command);
    const file = fileOf(tool.command);
    const whole = tool.whole === true && asset.member !== undefined;
    // A whole archive's program stays among its files (Chrome needs those beside it); the wrapper runs it there.
    const program = whole ? `files/${asset.member}` : file;
    const npm = tool.npm;

    if (npm !== undefined && (!whole || !asset.member!.endsWith("/bin/node"))) {
        throw new Error(`${tool.name} is an npm app: its download must be Node's, unpacked whole, with bin/node as its member.`);
    }

    if (tool.script !== undefined && (!whole || !/(\/bin\/node|\/node\.exe)$/.test(asset.member!))) {
        throw new Error(`${tool.name} is a Node program: its download must be Node's, unpacked whole, with its node as its member.`);
    }

    // Checked before every start: the program is the download itself, whose sha256 the wrapper knows.
    if (tool.pinnedStart === true && (asset.member !== undefined || asset.more !== undefined || tool.whole === true || npm !== undefined || tool.script !== undefined)) {
        throw new Error(`${tool.name} starts only checked: its download must be the program itself.`);
    }

    if (tool.hello === true && (asset.says === undefined || !/^[A-Za-z0-9._-]+$/.test(asset.says))) {
        throw new Error(`${tool.name} says hello: its download must name the version it says.`);
    }

    // Each download once, by its url: the asset's, and those of further programs that have their own.
    const downloads: (Download & { path: string })[] = [{ url: asset.url, sha256: asset.sha256, path: "$tmp/download" }];

    for (const more of asset.more ?? []) {
        if (more.from !== undefined && !downloads.some((each) => each.url === more.from!.url)) {
            downloads.push({ ...more.from, path: `$tmp/download-${downloads.length}` });
        }
    }

    // Files of every platform (TLC's tla2tools.jar), each a download of its own, kept by name in the version's folder.
    const files = (tool.files ?? []).map((file, index) => ({ ...file, path: `$tmp/file-${index}` }));

    for (const file of files) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file.name) || file.name === "files" || file.name === "app" || file.name === "skills") {
            throw new Error(`${tool.name}'s file name ${file.name} is not a plain name of its own in the version's folder.`);
        }
    }

    const pathOf = (url: string) => downloads.find((each) => each.url === url)!.path;
    const packs = downloads.map((each) => packOf(each.url));
    // The programs, each out of its download into the version's folder; a tar's members come out in one go.
    const programs = [
        { download: asset as Download, member: asset.member, to: file },
        ...(asset.more ?? []).map((more) => ({ download: more.from ?? asset, member: more.member as string | undefined, to: fileOf(more.command) })),
    ];
    const extract = (): string[] => {
        const lines: string[] = [];

        for (const download of downloads) {
            const pack = packOf(download.url);
            const members = programs.filter((each) => each.download.url === download.url && each.member !== undefined).map((each) => each.member!);

            if (members.length > 0 && pack === undefined) {
                throw new Error(`${download.url} is no .tar.gz, .tar.xz, or .zip to take ${members.join(", ")} from.`);
            }

            if (members.length > 0 && pack !== "zip") {
                lines.push(`tar -x${pack}f "${download.path}" -C "$tmp" ${members.map(q).join(" ")}`);
            }
        }

        for (const { download, member, to } of programs) {
            const from = pathOf(download.url);

            lines.push(
                member === undefined
                    ? `cp "${from}" ${dir}/${to}`
                    : packOf(download.url) === "zip"
                      ? `unzip -p "${from}" ${q(member)} > ${dir}/${to}`
                      : `cp "$tmp/${member}" ${dir}/${to}`,
            );
        }

        return lines;
    };
    const wrappers = [
        {
            command: tool.command,
            text: wrapperOf(
                tool,
                `${base}/${program}`,
                home,
                npm !== undefined ? [`${base}/app/${npm.bin}`] : tool.script !== undefined ? [`${base}/app/${tool.script.main}`] : (tool.args ?? []).map((arg) => arg.replaceAll("{dir}", base)),
                tool.pinnedStart === true ? { sha256: asset.sha256, windows } : undefined,
            ),
        },
        ...(asset.more ?? []).map((more) => ({ command: more.command, text: wrapperOf(tool, `${base}/${fileOf(more.command)}`, home) })),
    ];

    if (wrappers.some((wrapper) => wrapper.text.includes("PI_PHONE_TOOL_END"))) {
        throw new Error("A wrapper may not hold its own heredoc's end.");
    }

    // Each step names itself (`step`): a failure's last line says which it was (Settings › Machines and machine_tools).
    const step = (what: string) => `step=${q(what)}`;

    return [
        "set -e",
        step("making its folders"),
        'tmp=""',
        "trap 'code=$?; [ -z \"$tmp\" ] || rm -rf \"$tmp\"; [ \"$code\" = 0 ] || echo \"Failed while $step (exit $code).\" >&2' EXIT",
        `T="$HOME/${TOOLS_DIR}"`,
        `mkdir -p "$T/bin" ${dir}`,
        'tmp=$(mktemp -d "${TMPDIR:-/tmp}/pi-phone-tool.XXXXXX")',
        step("looking for curl or wget, and sha256sum or shasum"),
        'if command -v curl >/dev/null 2>&1; then fetch() { curl -fsSL --retry 2 -o "$2" "$1"; }',
        'elif command -v wget >/dev/null 2>&1; then fetch() { wget -q -O "$2" "$1"; }',
        'else echo "This machine has neither curl nor wget to download with." >&2; exit 3; fi',
        'if command -v sha256sum >/dev/null 2>&1; then sum() { sha256sum "$1" | cut -d" " -f1; }',
        'elif command -v shasum >/dev/null 2>&1; then sum() { shasum -a 256 "$1" | cut -d" " -f1; }',
        'else echo "This machine has neither sha256sum nor shasum to check the download with." >&2; exit 3; fi',
        ...(packs.includes("J") ? ['if ! command -v xz >/dev/null 2>&1; then echo "This machine has no xz to unpack the .tar.xz download with." >&2; exit 3; fi'] : []),
        ...[...downloads, ...files].flatMap((download) => [
            step(`downloading ${download.url}`),
            `fetch ${q(download.url)} "${download.path}"`,
            step(`checking the sha256 of ${download.url}`),
            `got=$(sum "${download.path}")`,
            `if [ "$got" != ${q(download.sha256)} ]; then echo "The download's sha256 is $got, not ${download.sha256}: nothing was installed." >&2; exit 4; fi`,
        ]),
        step("unpacking the download"),
        ...files.map((file) => `cp "${file.path}" ${dir}/${file.name}`),
        ...(whole
            ? [
                  `rm -rf ${dir}/files && mkdir -p ${dir}/files`,
                  ...(packOf(asset.url) === "zip"
                      ? [
                            // Unzip keeps the programs' modes; Python's zipfile does not, so they are set after.
                            `if command -v unzip >/dev/null 2>&1; then unzip -q "$tmp/download" -d ${dir}/files;`,
                            `elif command -v python3 >/dev/null 2>&1; then python3 -m zipfile -e "$tmp/download" ${dir}/files && chmod -R u+x ${dir}/files;`,
                            'else echo "This machine has neither unzip nor python3 to unpack the download with." >&2; exit 3; fi',
                        ]
                      : [`tar -x${packOf(asset.url) === "J" ? "J" : "z"}f "$tmp/download" -C ${dir}/files`]),
                  // A program that needs libraries the machine lacks says which, rather than failing when first run.
                  ...(windows ? [] : [`if command -v ldd >/dev/null 2>&1 && ldd ${dir}/files/${q(asset.member!)} 2>/dev/null | grep -q "not found"; then`]),
                  ...(windows
                      ? []
                      : [
                            `  echo "It needs libraries this machine lacks: $(ldd ${dir}/files/${q(asset.member!)} | grep "not found" | awk '{print $1}' | tr '\\n' ' ')- install them${tool.id === "chrome" ? " (Ubuntu: sudo apt install libnss3 libatk-bridge2.0-0 libgbm1 libasound2t64, or the packages that have them)" : ""}, then install it again." >&2; exit 7; fi`,
                        ]),
              ]
            : [...extract(), ...programs.map((each) => `chmod 755 ${dir}/${each.to}`)]),
        // An npm app: its pinned lockfile, installed by its own Node's npm, every package checked by its integrity, no
        // install scripts; npm's cache is the download folder's, gone after.
        ...(tool.script === undefined
            ? []
            : [
                  step("checking its program"),
                  `if [ ! -f ${dir}/app/${q(tool.script.main)} ]; then echo "${tool.name}'s ${tool.script.main} is not in ${base}/app: nothing was installed." >&2; exit 5; fi`,
              ]),
        ...(npm === undefined
            ? []
            : [
                  step("installing its npm packages"),
                  `if [ ! -f ${dir}/app/package-lock.json ]; then echo "${tool.name}'s package-lock.json is not in ${base}/app: nothing was installed." >&2; exit 5; fi`,
                  `(cd ${dir}/app && rm -rf node_modules && ${dir}/files/${q(asset.member!)} ${dir}/files/${q(asset.member!.replace(/bin\/node$/, "lib/node_modules/npm/bin/npm-cli.js"))} ci --ignore-scripts --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error --cache "$tmp/npm-cache")`,
              ]),
        // The wrappers, as written (a quoted heredoc expands nothing).
        step("writing its wrappers"),
        ...wrappers.flatMap((wrapper) => [
            `cat > "$T/bin/${wrapper.command}.new" <<'PI_PHONE_TOOL_END'`,
            wrapper.text.trimEnd(),
            "PI_PHONE_TOOL_END",
            `chmod 755 "$T/bin/${wrapper.command}.new"`,
            `mv "$T/bin/${wrapper.command}.new" "$T/bin/${wrapper.command}"`,
        ]),
        // Older versions of it go.
        step("removing its older versions"),
        `for old in "$T/${tool.id}"/*; do [ "$old" = "$T/${tool.id}/${tool.version}" ] || rm -rf "$old"; done`,
        ...(tool.hello === true
            ? helloCheck(tool, asset.says!)
            : [step(`running ${tool.command} ${tool.versionArg ?? "--version"}`), `"$T/bin/${tool.command}" ${tool.versionArg ?? "--version"} | head -n 1`]),
    ].join("\n");
}

/**
 * The install's last step for a computer-use driver (`ToolSpec.hello`): its wrapper (which checks the sha256 again)
 * starts it without input; its first frame (4 bytes of length, a kind, 4 of id, then JSON) is the hello, whose JSON must
 * name the protocol and say `version`. The hello is the last line. Without input the driver ends by itself; on Windows,
 * over SSH, it says hello before it brings itself into the signed-in desktop, and leaves no task there.
 */
function helloCheck(tool: ToolSpec, version: string): string[] {
    return [
        `step=${q(`starting ${tool.command} for its hello`)}`,
        `hello=$("$T/bin/${tool.command}" </dev/null | head -c 4096 | LC_ALL=C tr -c '[:print:]' '\\n' | grep -o '{.*"protocol".*}' | head -n 1)`,
        `if [ -z "$hello" ]; then echo ${q(`${tool.command} started but said no hello.`)} >&2; exit 6; fi`,
        `if ! printf '%s' "$hello" | grep -Eq ${q(`"version": ?"${version.replaceAll(".", "\\.")}"`)}; then echo "${tool.command} said $hello, not version ${version}: it is not the driver pinned." >&2; exit 6; fi`,
        'echo "$hello"',
    ];
}

/** Every command a tool puts in the tools' bin, on any system: its own and its further programs' (ffprobe). */
export function commandsOf(tool: ToolSpec): string[] {
    const more = Object.values(tool.assets).flatMap((asset) => (asset?.more ?? []).map((each) => each.command));

    return [...new Set([tool.command, ...more])];
}

/**
 * The script that removes a tool pi-phone installed (machine_tools remove, PP-325): its wrappers, only those marked as
 * this tool's (`# pi-phone-tool <id> `), and its folder with every version; its last line says so.
 */
export function removeScript(tool: ToolSpec): string {
    if (tool.installer !== undefined) {
        throw new Error(`${tool.name} is removed by its own installer, not by a script.`);
    }

    return [
        "set -e",
        `T="$HOME/${TOOLS_DIR}"`,
        `for c in ${commandsOf(tool).map(q).join(" ")}; do`,
        `  if [ -f "$T/bin/$c" ] && grep -q ${q(`^# pi-phone-tool ${tool.id} `)} "$T/bin/$c"; then rm -f "$T/bin/$c"; fi`,
        "done",
        `rm -rf "$T/${tool.id}"`,
        ...(tool.removeAlso ?? []),
        `echo ${q(`${tool.id} removed`)}`,
    ].join("\n");
}

/** A tool pi-phone installed on a machine at another version than the catalog's: an update is there. */
export type OutdatedTool = { id: string; name: string; installed: string; version: string };

/**
 * The tools on a machine (as recorded, `Machine.tools`) at another version than the catalog's, which it has a build of:
 * what machine_tools update would update. Chrome Remote Desktop is Google's current at any version: never outdated.
 */
export function outdatedTools(machine: Pick<Machine, "remote" | "tools">, catalog: readonly ToolSpec[] = TOOLS): OutdatedTool[] {
    const target = targetOf(machine as Machine);

    return catalog.flatMap((tool) => {
        const installed = machine.tools?.[tool.id];

        return tool.installer !== undefined || installed === undefined || installed === tool.version || target === undefined || tool.assets[target] === undefined
            ? []
            : [{ id: tool.id, name: tool.name, installed, version: tool.version }];
    });
}

export class MachineTools {
    readonly #places: Places;
    readonly #machine: (id: string) => Machine;
    readonly #record: (id: string, tools: Record<string, string>) => void;
    /** Installs and removals as jobs (PP-731): their output's tail, recorded interrupted when a restart cuts one off. */
    readonly #jobs: Jobs;
    /** The tools offered: `TOOLS` (as `toolsOffered` says, now); tests stand in their own. */
    readonly #catalog: readonly ToolSpec[] | (() => readonly ToolSpec[]);
    /** Chrome Remote Desktop on the machines (`crd.ts`): installed from here, connected and removed by the app. */
    readonly crd: ChromeRemoteDesktop;

    constructor(
        places: Places,
        machine: (id: string) => Machine,
        /** Keep what is installed on the machine (`Machine.tools`), for the prompt of sessions there. */
        record: (id: string, tools: Record<string, string>) => void,
        jobs: Jobs,
        catalog: readonly ToolSpec[] | (() => readonly ToolSpec[]) = TOOLS,
        /** How Chrome Remote Desktop's scripts run on a machine: through its pi-env daemon, unless a test stands in. */
        crdRun?: CrdRun,
    ) {
        this.#places = places;
        this.#machine = machine;
        this.#record = record;
        this.#jobs = jobs;
        this.#catalog = catalog;
        this.crd = new ChromeRemoteDesktop((id) => this.#connected(id), crdRun ?? ((found, script, timeout, env) => this.#run(found, script, timeout, env)));
    }

    /** The tools offered now (the relay only while its setting is on, PP-636). */
    get catalog(): readonly ToolSpec[] {
        return typeof this.#catalog === "function" ? this.#catalog() : this.#catalog;
    }

    /** The machine's connected record, or why not. */
    #connected(id: string): Machine & { remote: NonNullable<Machine["remote"]> } {
        const machine = this.#machine(id);

        if (machine.remote === undefined) {
            throw new HttpError(409, `Connect ${machine.name} first.`);
        }

        return machine as Machine & { remote: NonNullable<Machine["remote"]> };
    }

    /**
     * A script run on the machine; `variables` are set for it alone (pi-env sends them in its protocol, on no command line).
     * `job` hears its output as it comes.
     */
    async #run(machine: Machine & { remote: NonNullable<Machine["remote"]> }, script: string, timeout = 120, variables?: Record<string, string>, job?: Job): Promise<{ code: number; out: string }> {
        const env = this.#places.env(`machine:${machine.id}:${machine.remote.home}`);
        let out = "";
        // On Windows the daemon runs a command line with Git Bash; `sh` may not be on Windows' own PATH.
        const result = await env.exec(
            machine.remote.platform === "windows" ? script : ["sh", "-c", script],
            {
                cwd: machine.remote.home,
                timeout,
                onOutput: (chunk) => {
                    out += chunk;
                    job?.write(chunk);
                },
                ...(variables === undefined ? {} : { env: variables }),
            },
            BACKGROUND_CONTEXT,
        );

        if (!result.ok) {
            throw new HttpError(502, `${machine.name}: ${result.error.message}`);
        }

        return { code: result.value.exitCode, out };
    }

    /** Each tool on the machine: installed by pi-phone (which version), the machine's own, or offered. */
    async status(id: string): Promise<ToolStatus[]> {
        const machine = this.#connected(id);
        const target = targetOf(machine);
        const { out } = await this.#run(machine, statusScript(this.catalog), 60);
        // Chrome Remote Desktop, on the machines it is for: read by its own script (Windows PowerShell).
        const crd = this.catalog.some((tool) => tool.installer === "crd") && ChromeRemoteDesktop.supports(machine) ? await this.crd.status(id) : undefined;
        const lines = new Map(
            out
                .split("\n")
                .map((line) => line.trim().split(" "))
                .filter((parts) => parts.length >= 2)
                .map(([tool, state, ...rest]) => [tool!, { state: state!, rest: rest.join(" ") }]),
        );
        const installed: Record<string, string> = {};
        const statuses = this.catalog.map((tool): ToolStatus => {
            if (tool.installer === "crd") {
                const version = crd?.installed === true ? (crd.version ?? "unknown") : undefined;

                if (version !== undefined) {
                    installed[tool.id] = version;
                }

                return {
                    ...toolOffer(tool),
                    supported: crd !== undefined,
                    ...(version === undefined ? {} : { installed: version }),
                    ...(crd === undefined ? {} : { crd: crdWord(crd) }),
                    // Google's current build at its address: installed at any version counts as installed.
                    offered: crd !== undefined && !crd.installed,
                };
            }

            const seen = lines.get(tool.id);
            const supported = target !== undefined && tool.assets[target] !== undefined;
            const version = seen?.state === "installed" ? seen.rest.split(" ")[0] || "unknown" : undefined;
            const own = seen?.state === "own" ? seen.rest : undefined;

            if (version !== undefined) {
                installed[tool.id] = version;
            }

            return {
                id: tool.id,
                name: tool.name,
                version: tool.version,
                description: tool.description,
                size: tool.size,
                desktop: tool.desktop === true,
                optIn: tool.optIn === true,
                windowsOnly: tool.windowsOnly === true,
                supported,
                ...(version === undefined ? {} : { installed: version }),
                ...(own === undefined ? {} : { own }),
                offered: supported && (version === undefined || version !== tool.version) && !(tool.onlyIfMissing === true && own !== undefined),
            };
        });

        this.#record(id, installed);

        return statuses;
    }

    /**
     * Install the tools named, one after another, each checked before it is kept: what each said. A tool the machine has
     * no build of is refused by name. The tools one needs come first, when they are not installed at their versions; one
     * whose needs did not install is not tried. Skills go with OfficeCLI; an npm app's lockfile goes before its script.
     * It runs as a job (`machine-tools.install`, PP-731): the scripts' output in its tail, the tool at work in its status.
     */
    async install(id: string, ids: readonly string[]): Promise<{ results: InstallResult[]; tools: ToolStatus[] }> {
        const machine = this.#connected(id);
        const unknown = ids.find((toolId) => !this.catalog.some((each) => each.id === toolId));

        if (unknown !== undefined) {
            throw new HttpError(400, `No tool "${unknown}". The tools are ${this.catalog.map((each) => each.id).join(", ")}.`);
        }

        const job = this.#jobs.start("machine-tools.install", { label: `Install ${ids.join(", ")} on ${machine.name}`, args: { machine: id, tools: [...ids] } });

        return await job.run(
            () => this.#install(machine, ids, job),
            (done) => ({ results: done.results }),
        );
    }

    async #install(machine: Machine & { remote: NonNullable<Machine["remote"]> }, ids: readonly string[], job: Job): Promise<{ results: InstallResult[]; tools: ToolStatus[] }> {
        const id = machine.id;
        const target = targetOf(machine);
        const results: InstallResult[] = [];
        const needy = ids.some((toolId) => (this.catalog.find((each) => each.id === toolId)!.needs ?? []).length > 0);
        const order = installOrder(ids, needy ? await this.status(id) : [], this.catalog);

        for (const toolId of order) {
            const tool = this.catalog.find((each) => each.id === toolId)!;
            const missing = (tool.needs ?? []).filter((need) => results.some((result) => result.id === need && !result.ok));

            job.say(`installing ${tool.name}`);

            if (missing.length > 0) {
                results.push({ id: tool.id, ok: false, said: `${tool.name} needs ${missing.join(", ")}, which did not install.` });
                continue;
            }

            if (tool.installer === "crd") {
                if (!ChromeRemoteDesktop.supports(machine)) {
                    results.push({ id: tool.id, ok: false, said: `${tool.name} is for your own Windows x64 machines for now; ${machine.name} is ${machine.remote.platform} ${machine.remote.arch}.` });
                    continue;
                }

                const done = await this.crd.install(machine.id);

                results.push({ id: tool.id, ok: done.ok, ...(done.ok ? { version: done.state?.version ?? "unknown" } : {}), said: done.said });
                continue;
            }

            const asset = target === undefined ? undefined : tool.assets[target];

            if (asset === undefined) {
                results.push({ id: tool.id, ok: false, said: `${tool.name} has no build for ${machine.remote.platform} ${machine.remote.arch}.` });
                continue;
            }

            if (tool.npm !== undefined) {
                await this.#placeApp(machine, tool, tool.npm.dir);
            }

            // A Node program's folder, and what goes beside it (the relay's extension), before the script checks it.
            if (tool.script !== undefined) {
                await this.#placeFolder(machine, tool, tool.script.dir, "app");

                if (tool.script.with !== undefined) {
                    await this.#placeFolder(machine, tool, tool.script.with.dir, tool.script.with.name);
                }
            }

            const { code, out } = await this.#run(
                machine,
                installScript(tool, asset, machine.remote.home, machine.remote.platform === "windows"),
                tool.npm === undefined ? 600 : 1200,
                undefined,
                job,
            );
            const said = out.trim().split("\n").slice(-6).join("\n");

            if (code !== 0) {
                results.push({ id: tool.id, ok: false, said: said || `exit ${code}` });
                continue;
            }

            if (tool.skills !== undefined) {
                await this.#placeSkills(machine, tool);
            }

            results.push({ id: tool.id, ok: true, version: tool.version, said: said.split("\n").at(-1) ?? "" });
        }

        job.say("reading the machine's tools");

        return { results, tools: await this.status(id) };
    }

    /**
     * Chrome Remote Desktop alone, installed (Pi's card) or removed (the card, or the row): its result, and the machine's
     * record of tools kept up to date without reading the other tools again.
     */
    async installCrd(id: string): Promise<InstallResult> {
        const done = await this.crd.install(id);

        if (done.state !== undefined) {
            this.#keepCrd(id, done.state.installed ? (done.state.version ?? "unknown") : undefined);
        }

        return { id: CRD_TOOL.id, ok: done.ok, ...(done.ok ? { version: done.state?.version ?? "unknown" } : {}), said: done.said };
    }

    async removeCrd(id: string): Promise<CrdState> {
        const state = await this.crd.remove(id);

        this.#keepCrd(id, undefined);

        return state;
    }

    /**
     * Remove the tools named (machine_tools remove, PP-325), one after another: what each said, and the machine's tools
     * read again (which records them). Chrome Remote Desktop goes by its own uninstaller; the others by `removeScript`.
     */
    async remove(id: string, ids: readonly string[]): Promise<{ results: InstallResult[]; tools: ToolStatus[] }> {
        const machine = this.#connected(id);
        const known = [...this.catalog, ...RETIRED_TOOLS];
        const unknown = ids.find((toolId) => !known.some((each) => each.id === toolId));

        if (unknown !== undefined) {
            throw new HttpError(400, `No tool "${unknown}". The tools are ${known.map((each) => each.id).join(", ")}.`);
        }

        const job = this.#jobs.start("machine-tools.remove", { label: `Remove ${ids.join(", ")} from ${machine.name}`, args: { machine: id, tools: [...ids] } });

        return await job.run(
            () => this.#remove(machine, ids, job),
            (done) => ({ results: done.results }),
        );
    }

    async #remove(machine: Machine & { remote: NonNullable<Machine["remote"]> }, ids: readonly string[], job: Job): Promise<{ results: InstallResult[]; tools: ToolStatus[] }> {
        const id = machine.id;
        const results: InstallResult[] = [];

        for (const toolId of ids) {
            const tool = [...this.catalog, ...RETIRED_TOOLS].find((each) => each.id === toolId)!;

            job.say(`removing ${tool.name}`);

            if (tool.installer === "crd") {
                try {
                    const state = await this.crd.remove(machine.id);

                    results.push({ id: tool.id, ok: !state.installed, said: state.installed ? `${tool.name} is still installed after its uninstaller ran.` : `${tool.name} removed` });
                } catch (error) {
                    results.push({ id: tool.id, ok: false, said: error instanceof Error ? error.message : String(error) });
                }

                continue;
            }

            const { code, out } = await this.#run(machine, removeScript(tool), 120, undefined, job);
            const said = out.trim().split("\n").slice(-6).join("\n");

            results.push(code === 0 ? { id: tool.id, ok: true, said: said.split("\n").at(-1) ?? "" } : { id: tool.id, ok: false, said: said || `exit ${code}` });
        }

        return { results, tools: await this.status(id) };
    }

    /**
     * The installs and removals on machine `id` a restart cut off (PP-731), not told yet: each is told once
     * (`machine_tools status`), with its status and the end of its output.
     */
    interrupted(id: string): JobRecord[] {
        const found = ["machine-tools.install", "machine-tools.remove"]
            .flatMap((kind) => this.#jobs.list({ kind, phase: "interrupted" }))
            .filter((record) => record.told === undefined && typeof record.args === "object" && record.args !== null && !Array.isArray(record.args) && record.args.machine === id);

        for (const record of found) {
            this.#jobs.told(record.id);
        }

        return found;
    }

    #keepCrd(id: string, version: string | undefined): void {
        const { [CRD_TOOL.id]: _old, ...others } = this.#machine(id).tools ?? {};

        this.#record(id, version === undefined ? others : { ...others, [CRD_TOOL.id]: version });
    }

    /** An npm app's package.json and package-lock.json, from the phone's copy, in `<tool>/<version>/app/` there. */
    async #placeApp(machine: Machine & { remote: NonNullable<Machine["remote"]> }, tool: ToolSpec, dir: string): Promise<void> {
        const env = this.#places.env(`machine:${machine.id}:${machine.remote.home}`);
        const remote = `${machine.remote.home}/${TOOLS_DIR}/${tool.id}/${tool.version}/app`;
        const made = await env.createDir(remote, { recursive: true }, BACKGROUND_CONTEXT);

        if (!made.ok) {
            throw new HttpError(502, `Could not make ${remote} on ${machine.name}: ${made.error.message}`);
        }

        for (const name of ["package.json", "package-lock.json"]) {
            const written = await env.writeFile(`${remote}/${name}`, readFileSync(resolve(APP_ROOT, dir, name)), BACKGROUND_CONTEXT);

            if (!written.ok) {
                throw new HttpError(502, `Could not copy ${tool.name}'s ${name} to ${machine.name}: ${written.error.message}`);
            }
        }
    }

    /** A tool's skills, from the phone's copy, beside it on the machine: `<tool>/<version>/skills/`. */
    async #placeSkills(machine: Machine & { remote: NonNullable<Machine["remote"]> }, tool: ToolSpec): Promise<void> {
        await this.#placeFolder(machine, tool, tool.skills!, "skills");
    }

    /** A folder of the phone's copy (relative to APP_ROOT, or absolute), whole in `<tool>/<version>/<name>/` there. */
    async #placeFolder(machine: Machine & { remote: NonNullable<Machine["remote"]> }, tool: ToolSpec, from: string, name: string): Promise<void> {
        const work = mkdtempSync(join(tmpdir(), "tool-folder-"));

        try {
            const archive = join(work, `${name}.tar.gz`);

            execFileSync("tar", ["-czf", archive, "-C", resolve(APP_ROOT, from), "."]);
            const env = this.#places.env(`machine:${machine.id}:${machine.remote.home}`);
            const folder = `${machine.remote.home}/${TOOLS_DIR}/${tool.id}/${tool.version}`;
            const made = await env.createDir(folder, { recursive: true }, BACKGROUND_CONTEXT);
            const written = made.ok ? await env.writeFile(`${folder}/${name}.tar.gz`, readFileSync(archive), BACKGROUND_CONTEXT) : made;

            if (!written.ok) {
                throw new HttpError(502, `Could not copy ${tool.name}'s ${name} to ${machine.name}: ${written.error.message}`);
            }

            const { code, out } = await this.#run(
                machine,
                [
                    "set -e",
                    `D="$HOME/${TOOLS_DIR}/${tool.id}/${tool.version}"`,
                    `rm -rf "$D/${name}"`,
                    `mkdir -p "$D/${name}"`,
                    `tar -xzf "$D/${name}.tar.gz" -C "$D/${name}"`,
                    `rm -f "$D/${name}.tar.gz"`,
                ].join("\n"),
            );

            if (code !== 0) {
                throw new HttpError(502, `Could not unpack ${tool.name}'s ${name} on ${machine.name}: ${out.trim()}`);
            }
        } finally {
            rmSync(work, { recursive: true, force: true });
        }
    }
}

/**
 * The order to install tools in: each one's needs before it (once), unless the machine has them at their versions
 * (`statuses`, `installed`); then the tool.
 */
export function installOrder(ids: readonly string[], statuses: readonly ToolStatus[], catalog: readonly ToolSpec[] = TOOLS): string[] {
    const order: string[] = [];
    const current = (toolId: string) => {
        const status = statuses.find((each) => each.id === toolId);

        return status !== undefined && status.installed === status.version;
    };

    for (const toolId of ids) {
        for (const need of catalog.find((each) => each.id === toolId)?.needs ?? []) {
            if (!order.includes(need) && !current(need)) {
                order.push(need);
            }
        }

        if (!order.includes(toolId)) {
            order.push(toolId);
        }
    }

    return order;
}

/**
 * What the environment section of a session on a machine says of the tools pi-phone installed there (`Machine.tools`):
 * which, at which versions, and how to use those that need it (OfficeCLI never updates itself; how HyperFrames renders).
 */
export function toolsNote(tools: Readonly<Record<string, string>>): string | undefined {
    // Chrome Remote Desktop is Google's host, a service, not a command on the PATH; a retired tool is not said (PP-694).
    const onPath = Object.entries(tools).filter(([tool]) => tool !== CRD_TOOL.id && !RETIRED_TOOLS.some((each) => each.id === tool));

    if (onPath.length === 0 && tools[CRD_TOOL.id] === undefined) {
        return undefined;
    }

    const hyperframes = tools[HYPERFRAMES_TOOL.id];

    return [
        ...(onPath.length === 0
            ? []
            : [
                  `pi-phone installed these tools there, first on bash's PATH (~/${TOOLS_BIN}): ${onPath
                      .map(([tool, version]) => `${tool} ${version}`)
                      .join(", ")}.`,
              ]),
        ...(tools[CRD_TOOL.id] === undefined ? [] : ["Chrome Remote Desktop's host (Google's) is installed there: the owner can unlock and see it from their phone."]),
        ...(tools.officecli === undefined ? [] : ["officecli never installs or updates itself: never run its installers or officecli install."]),
        ...(tools[TLC_TOOL.id] === undefined
            ? []
            : ["TLC checks TLA+ models there: bash has TLA2TOOLS (tla2tools.jar) and JAVA (Temurin's JRE 21) set for the statechart skill's script, and `tlc` runs TLC itself; never install Java or TLC another way, and never use mise."]),
        ...(hyperframes === undefined
            ? []
            : [
                  "HyperFrames renders an HTML and GSAP composition to MP4 here: `hyperframes render <project folder> -o <folder>/<name>.mp4` (the folder holds index.html, the root composition; `-c <file>.html` renders one file of it), into the working directory unless the person names a place; check the result with ffprobe (duration, fps, size), and copy it to the phone with machine_copy when they want it there.",
                  `Its guide to writing compositions is ~/${TOOLS_DIR}/hyperframes/${hyperframes}/app/node_modules/hyperframes/dist/skills/hyperframes/SKILL.md: read it before writing one. Run \`hyperframes\`, never \`npx hyperframes\` (that fetches another version, with its telemetry on), also where the guide says npx. Its telemetry, update checks, and self-installs are off: never turn them on.`,
              ]),
    ].join(" ");
}

/**
 * The variables bash gets in a session on the machine from the tools installed there at their current versions
 * (`ToolSpec.sessionEnv`: TLC's `TLA2TOOLS` and `JAVA`), as paths under the machine's home. A tool at another version
 * than the catalog's sets none: its files are where an older catalog put them, and Install tools updates it.
 */
export function sessionEnvOf(machine: Machine, catalog: readonly ToolSpec[] = TOOLS): Record<string, string> {
    const target = targetOf(machine);
    const env: Record<string, string> = {};

    if (target === undefined) {
        return env;
    }

    const windows = machine.remote!.platform === "windows";

    for (const tool of catalog) {
        const asset = tool.assets[target];

        if (tool.sessionEnv === undefined || asset === undefined || machine.tools?.[tool.id] !== tool.version) {
            continue;
        }

        const base = `${machine.remote!.home}/${TOOLS_DIR}/${tool.id}/${tool.version}`;
        const program = tool.whole === true && asset.member !== undefined ? `${base}/files/${asset.member}` : `${base}/${windows ? `${tool.command}.exe` : tool.command}`;

        for (const [name, value] of Object.entries(tool.sessionEnv)) {
            env[name] = value === "{program}" ? program : `${base}/${value}`;
        }
    }

    return env;
}

/** `env` as sh lines that export it, for the start of a command. */
export const exportsOf = (env: Readonly<Record<string, string>>): string => Object.entries(env).map(([name, value]) => `export ${name}=${q(value)}\n`).join("");

/** Where a tool's skills are on a machine, for the prompt of sessions there. */
export function machineSkillsDir(home: string, tool: ToolSpec, version: string): string {
    return `${home}/${TOOLS_DIR}/${tool.id}/${version}/skills`;
}
