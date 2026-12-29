/**
 * Pi controls computers (PP-178): desktop apps on the owner's machines, through open-computer-use ("ocu", the machine
 * tool of PP-177), as phone control does apps on the phone (`phone-control.ts`).
 *
 * A control session is the owner's yes on one card (`extensions/computer.ts`): a machine, the apps it names (by their
 * names in ocu's list), for the minutes Pi asked (5 to 60). It runs one `ocu mcp` on the machine, through the app's ssh,
 * from its start to its end (ocu keeps each app's element numbers in its memory), and a small window on the machine's
 * desktop says Pi is using it, with Stop. It ends at its time, on Stop (that window, the panel, the menu), when Pi stops
 * it, 20 s after Pi's run ends unless another starts, or when the owner puts one of its apps on the Never list.
 *
 * Every call is checked here before ocu gets it: the session's apps only (and, with follow, the apps they open), never
 * pi-phone itself, banking and payment apps, password managers and authenticators, or the owner's own Never list; no
 * typing or character keys from Pi into a password field (ocu's outline marks them `[password]`, and pi-phone's ocu
 * build refuses them too); an element number only while it is still the element Pi read. While the owner has taken the
 * computer over (the panel's Take over), Pi's calls are refused until they hand it back, and what the owner types goes
 * to the field in focus, a password field too: only those calls, Pi's fills with a saved secret by name, and the values
 * the owner types on a computer_sign_in card (`fill`) tell ocu `allow_password_input`. A card's values never come back
 * in what Pi reads of the windows (`computer-typed.ts`).
 *
 * The panel (`web/computer-panel.js`) shows the session's windows: a picture of one after each action and every 3 s while
 * a tab watches, with a box on the element Pi acted on. Only the owner sees it.
 *
 * On Windows and macOS (PP-692) a session runs on the machine's computer-use driver instead (badlogic's, from pi-phone's
 * fork: the cu-driver machine tool, `computer/backend.ts`): its reads are numbered for Pi as ocu's are
 * (`computer/driver-view.ts`), an element is named by its number or by its label and role (several that fit come back
 * as numbered candidates, nothing done), and every action says what changed around it (the app in front, the keyboard,
 * the pointer, the windows' order; the panel shows a change). The driver acts in the background and refuses the app in
 * front (someone uses it), a locked screen (reads still work: the owner's decision, PP-688) and administrators' apps;
 * a click, or anything the person at the computer would notice, needs the session's real-mouse mode, which the owner
 * allows on the card. Every check of pi-phone's above stays the same; a secret or a card's value is typed by the driver
 * itself. The sign is a small window of its own: on Windows a one-shot scheduled task starts it in the signed-in desktop
 * (`computer/sign.ts`), on macOS a dialog.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ComputerElement, type ComputerOutline, type Cover, type DesktopApp, type Frame, parseApps, parseError, parseOutline, pngSize } from "./computer-outline.ts";
import type { ActionRequest, ActionResult, ComputerBackend, DriverApp, Target } from "./computer/backend.ts";
import { DriverFailure } from "./computer/driver-client.ts";
import { answerNotes, type DriverRead, driverKey, driverRead, elementOf, READ_FULL, READ_LIMIT, RefNumbers, refusalText, surroundingsChange, surroundingsLine } from "./computer/driver-view.ts";
import { roleOf } from "./computer-run.ts";
import { signCommand } from "./computer/sign.ts";
import { CU_DRIVER_TOOL } from "./machine-tools.ts";
import { hideTyped, SHORT_TYPED_NOTE, shortTypedShowing, type TypedFill, typedAreas } from "./computer-typed.ts";
import { imageOf, OcuClient, type OcuProcess, type OcuResult, textOf } from "./ocu-client.ts";
import { type Approve, riskOf, RiskyRefused, riskWords } from "./risky.ts";
import {
    describeWindowsState,
    installScript as windowsInstallScript,
    parseWindowsState,
    removeScript as windowsRemoveScript,
    statusScript as windowsStatusScript,
    taskPlan,
    BRIDGE,
    BRIDGE_FILE,
    type WindowsState,
} from "./computer-windows.ts";
import { clockText } from "./phone-events.ts";
import { IDLE_END_MS, MINUTES } from "./phone-control.ts";

export { IDLE_END_MS, MINUTES };

/** The app pi-phone's own window on the machine is (`SIGN`): never read or controlled, like pi-phone on the phone. */
export const PI_PHONE_APP = "pi-phone";

/** How often a watched panel's picture is read again, between Pi's actions. */
export const REFRESH_MS = 3000;

/**
 * Desktop apps Pi never reads or controls, matched in an app's name, id and window title (case does not matter): the
 * phone's groups, as desktop apps. The owner adds others in the app (Menu › Computer control).
 */
export const NEVER_GROUPS = [
    {
        id: "banking",
        label: "Banking and payment apps",
        names: [
            "bank", "paypal", "venmo", "revolut", "transferwise", "wise.com", "payoneer", "skrill", "stripe", "alipay", "paytm", "phonepe", "momo",
            "zalopay", "vnpay", "viettelpay", "vietcombank", "techcombank", "vietinbank", "agribank", "sacombank", "vpbank", "tpbank", "mbbank",
            "hdbank", "seabank", "coinbase", "binance", "metamask", "exodus", "ledger live", "electrum", "trust wallet", "kraken", "bybit", "okx",
            "wallet",
        ],
    },
    {
        id: "passwords",
        label: "Password managers and authenticators",
        names: [
            "1password", "bitwarden", "lastpass", "dashlane", "keepass", "keeper", "enpass", "nordpass", "proton pass", "roboform", "zoho vault",
            "authy", "authenticator", "yubico", "ente auth", "2fas", "aegis", "seahorse", "passwords and keys", "kwallet", "keychain",
        ],
    },
] as const;

export type ComputerApp = { label: string; name: string };

export type ComputerMachine = { id: string; name: string; platform?: string; connected: boolean; tools?: Record<string, string>; user?: string };

/** What a machine's sessions run on: ocu on Linux; the computer-use driver on Windows and macOS (PP-692). */
export type Engine = "ocu" | "driver";

/** The engine of a system (pi-env's `platform`), or undefined where computer control does not run. */
export function engineOf(platform: string | undefined): Engine | undefined {
    return platform === "linux" ? "ocu" : platform === "windows" || platform === "darwin" ? "driver" : undefined;
}

/** A system's name for people. */
const systemName = (platform: string | undefined) => (platform === "darwin" ? "macOS" : platform === "windows" ? "Windows" : platform === "linux" ? "Linux" : (platform ?? "an unknown system"));

/**
 * What Pi does in a window (computer_act, computer_run): an element is named by its number from the newest read
 * (`index`) or by its label and role (several that fit: refused with the candidates, numbered).
 * - press: the element (a button, link, check box, tab, row, menu item), or a menu bar's item by its path (`menu`:
 *   "File > Save"); `choose` takes an item of the menu the press opens; `contextMenu` opens the element's context menu.
 * - type: text into the element, or the field in focus; `replace` puts it in place of what is there. A password field
 *   takes only a saved secret (`secret`, its name; its value in `text`).
 * - key: a key or chord, into the element (it gets the focus first) or the field in focus; `count` times.
 * - scroll: the element (or the window's middle) by pages.
 * - click: an element or a point of the window's picture; the real-mouse mode (`realMouse`) for a point, and for any
 *   click on the driver.
 */
export type ComputerAction = { index?: number; label?: string; role?: string } & (
    | { op: "press"; menu?: string; choose?: string; contextMenu?: boolean }
    | { op: "type"; text: string; replace?: boolean; secret?: string }
    | { op: "key"; key: string; count?: number }
    | { op: "scroll"; direction: "up" | "down" | "left" | "right"; pages?: number }
    | { op: "click"; x?: number; y?: number; button?: "left" | "right"; count?: number }
);

/** A locked screen refused an action (the driver reads while locked, PP-688): the tools add how the owner unlocks it. */
export class ComputerLocked extends Error {
    readonly machine: string;

    constructor(machine: string, machineName: string) {
        super(`${machineName}'s screen is locked: Pi reads its windows, but clicks, keys and typing are refused until the owner unlocks it. Nothing was done.`);
        this.machine = machine;
    }
}

export type ComputerSession = {
    machine: string;
    machineName: string;
    /** What runs it: ocu (Linux), or the machine's computer-use driver (Windows, macOS; PP-692). */
    engine?: Engine;
    /**
     * The owner allowed what the person at the computer would notice (the driver's `mayDisturb`): a click, a window coming
     * up, a menu holding the keyboard; on Linux, ocu's clicks at a point. Off unless the card said so.
     */
    realMouse?: boolean;
    /** The conversation whose Pi it is for, and its session (the root, for a subagent's). */
    conversationId: number;
    session: number;
    approvedBy: string;
    apps: ComputerApp[];
    /** Apps the named ones open while Pi acts in them join (`followed`): one step, never the Never list. */
    follow?: boolean;
    followed?: ComputerApp[];
    reason: string;
    startedAt: number;
    until: number;
};

/** What the panel shows of a session. */
export type ComputerPanel = {
    session: number;
    conversationId: number;
    machine: string;
    machineName: string;
    apps: ComputerApp[];
    /** The app whose window shows (a tab). */
    tab: string;
    /** What Pi is doing now, or null. */
    doing: string | null;
    takenOver: boolean;
    until: number;
    open: boolean;
    /** What covers the tab's window in its newest read (PP-270): parts (black in the picture), all of it, minimised; or null. */
    cover: Cover | null;
    /** What Pi's last action changed around it on the computer (the driver's surroundings, PP-692), or null when nothing. */
    moved: string | null;
    /**
     * How new it is (PP-278): every change the panel is pushed for counts one up. A tab keeps the newest it has: an
     * answer made before a push, arriving after it, does not take the panel back.
     */
    seq: number;
};

/** A picture of a window, for the tabs that watch: with the box on what Pi last acted on, in fractions of the picture. */
export type ComputerFrame = {
    session: number;
    app: string;
    png: string;
    width: number;
    height: number;
    at: number;
    hit?: { x: number; y: number; width: number; height: number; label: string };
};

type Ended = { at: number; why: string };
type Kept = { never: { label: string }[]; ended: Record<string, Ended>; prepare: Record<string, string> };

/** Where the ocu wrapper is on a machine (`machine-tools.ts`). */
const OCU = '"$HOME/.pi/mobile/tools/bin/ocu"';

/** A value for a single-quoted sh word. */
export const shellWord = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
const q = shellWord;

/**
 * The window on the machine's desktop while a session runs (GTK 3, through python3-gi, which ocu needs on Linux too):
 * always on top, never taking the focus, with Stop. It prints `ready` once it shows and `stop` when Stop is pressed; it
 * goes when its input closes (the session ended). Its name is pi-phone's (`PI_PHONE_APP`), so ocu never acts in it.
 */
export const SIGN = String.raw`import sys, gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gtk, Gdk, GLib
GLib.set_prgname("pi-phone")
GLib.set_application_name("pi-phone")
window = Gtk.Window(title="pi-phone")
window.set_keep_above(True)
window.set_decorated(False)
window.set_skip_taskbar_hint(True)
window.set_skip_pager_hint(True)
window.set_accept_focus(False)
window.set_focus_on_map(False)
window.set_type_hint(Gdk.WindowTypeHint.UTILITY)
box = Gtk.Box(spacing=10, margin=8)
label = Gtk.Label(label=sys.argv[1])
button = Gtk.Button(label="Stop")
def stop(_):
    print("stop", flush=True)
    Gtk.main_quit()
button.connect("clicked", stop)
box.pack_start(label, False, False, 0)
box.pack_start(button, False, False, 0)
window.add(box)
window.show_all()
screen = Gdk.Screen.get_default()
width, _ = window.get_size()
window.move(max(0, screen.get_width() - width - 16), 16)
def heard(source, condition):
    line = sys.stdin.readline()
    if not line:
        Gtk.main_quit()
        return False
    return True
GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, heard)
print("ready", flush=True)
Gtk.main()
`;

/**
 * What Pi is told when ocu refuses an action: a stale_ref (ocu 1.1.2-pp.3, PP-270: the element at that number, or the
 * window, is no longer the one read) plainly as "read it again"; any other refusal as ocu says it.
 */
export function ocuRefusal(text: string, app: ComputerApp): string {
    if (parseError(text)?.code === "stale_ref") {
        return `${app.label} changed since it was read (that element is no longer there as you read it, or its window was replaced): nothing was done. Read it again with computer_screen and use the new numbers.`;
    }

    return `ocu: ${text}`;
}

/** Whether a press_key chord types a character (a, shift+a, space), not a command (ctrl+a, Return). */
export function typesCharacter(key: string): boolean {
    const parts = key.split("+").filter((part) => part !== "");
    const main = parts.at(-1);

    if (main === undefined || parts.slice(0, -1).some((part) => part.toLowerCase() !== "shift")) {
        return false;
    }

    return main.length === 1 || main.toLowerCase() === "space" || /^KP_\d$/.test(main);
}

/** A driver session's own (PP-692): the machine's driver, the numbers of its refs, and what each number names. */
type DriverLive = {
    backend: ComputerBackend;
    numbers: RefNumbers;
    /** Every element a read or an answer showed, by app and number, and the window it was read in. */
    known: Map<string, Map<number, { element: ComputerElement; window: string }>>;
    /** Each app's newest picture's pixels per window point. */
    scales: Map<string, number>;
    /** Ends the session's hold on the driver (its pings), and the listener of its end. */
    release(): void;
};

type Live = {
    engine: Engine;
    /** ocu's (Linux). */
    ocu?: OcuClient;
    /** The driver's (Windows, macOS). */
    driver?: DriverLive;
    sign: OcuProcess;
    /** What Pi's last action changed around it (the driver's surroundings), for the panel. */
    moved: string | null;
    /** The newest read of each app ocu made (its element numbers), and the one Pi read last. */
    outlines: Map<string, ComputerOutline>;
    piOutlines: Map<string, ComputerOutline>;
    frames: Map<string, ComputerFrame>;
    hit?: { app: string; frame: Frame; label: string };
    tab: string;
    doing: string | null;
    takenOver: boolean;
    /** Calls in flight: the panel does not read again meanwhile. */
    busy: number;
    /** The calls' turns, one at a time (`#call`): the end of the last one asked. */
    turn: Promise<unknown>;
    /** What the owner typed on computer_sign_in cards (PP-183): kept out of all Pi reads of the windows (`computer-typed.ts`). */
    typed: TypedFill[];
};

export type ComputerControlOptions = {
    dataDir: string;
    gateway: boolean;
    /** The owner's machines, as the Machines sheet has them. */
    machines: () => ComputerMachine[];
    /** Run `script` with sh on a machine, its input, output and errors here (ssh through the app's keys). */
    launch: (machine: string, script: string) => OcuProcess;
    /** Ask a machine again which tools it has, and keep the answer (`machines()` then has it). */
    refreshTools?: (machine: string) => Promise<void>;
    /** Windows (PP-179): port `port` of the machine's 127.0.0.1, open here (the app's ssh forward): its port here, and how to close it. */
    forward?: (machine: string, port: number) => Promise<{ port: number; close(): void }>;
    /**
     * Windows: run a script with Git Bash on the machine, through pi-env's daemon (Windows' sshd's own shell may be
     * cmd.exe): its exit code and output (stdout and stderr together).
     */
    run?: (machine: string, script: string, timeoutSeconds: number) => Promise<{ code: number; out: string }>;
    /** Windows: write a file under the machine's home (a `/`-separated path relative to it), its folder made first. */
    writeFile?: (machine: string, path: string, text: string) => Promise<void>;
    /** The computer-use driver of a machine (Windows, macOS; PP-692): `driverBackend` over the app's `DriverClients`. */
    driver?: (machine: string) => ComputerBackend;
    /** Start a program on a machine by pi-env's daemon (no shell): the sign on Windows and macOS. */
    open?: (machine: string, argv: readonly string[]) => Promise<OcuProcess>;
    now?: () => number;
    log?: (line: string) => void;
    idleEndMs?: number;
    refreshMs?: number;
};

export class ComputerControl {
    readonly #file: string;
    readonly #kept: Kept;
    readonly #options: ComputerControlOptions;
    readonly #now: () => number;
    readonly #log: (line: string) => void;
    readonly #sessions = new Map<string, ComputerSession>();
    readonly #live = new Map<string, Live>();
    readonly #timers = new Map<string, NodeJS.Timeout>();
    readonly #idle = new Map<number, NodeJS.Timeout>();
    readonly #listeners = new Set<() => void>();
    readonly #panelListeners = new Set<(panel: ComputerPanel) => void>();
    /** The panels' changes so far: each panel says how new it is (`ComputerPanel.seq`). */
    #seq = 0;
    readonly #frameListeners = new Set<(frame: ComputerFrame) => void>();
    /** Tabs watching each machine's panel, and its refresh timer. */
    readonly #watchers = new Map<string, number>();
    readonly #refresh = new Map<string, NodeJS.Timeout>();

    constructor(options: ComputerControlOptions) {
        this.#options = options;
        this.#file = join(options.dataDir, "computer-control.json");
        this.#now = options.now ?? Date.now;
        this.#log = options.log ?? (() => {});
        const kept = existsSync(this.#file) ? (JSON.parse(readFileSync(this.#file, "utf8")) as Partial<Kept> & { sessions?: ComputerSession[] }) : {};

        this.#kept = { never: kept.never ?? [], ended: kept.ended ?? {}, prepare: kept.prepare ?? {} };

        // A session's ocu and its window on the machine went with the server: it ends, and Pi asks again.
        for (const session of kept.sessions ?? []) {
            this.#kept.ended[session.machine] = { at: this.#now(), why: "pi-phone restarted" };
        }

        if ((kept.sessions ?? []).length > 0) {
            this.#save();
        }
    }

    #save(): void {
        writeFileSync(this.#file, JSON.stringify({ ...this.#kept, sessions: [...this.#sessions.values()] }), { mode: 0o600 });
    }

    onChange(listener: () => void): () => void {
        this.#listeners.add(listener);

        return () => this.#listeners.delete(listener);
    }

    onPanel(listener: (panel: ComputerPanel) => void): () => void {
        this.#panelListeners.add(listener);

        return () => this.#panelListeners.delete(listener);
    }

    onFrame(listener: (frame: ComputerFrame) => void): () => void {
        this.#frameListeners.add(listener);

        return () => this.#frameListeners.delete(listener);
    }

    #changed(): void {
        for (const listener of this.#listeners) {
            listener();
        }
    }

    #panelChanged(machine: string): void {
        this.#seq += 1;
        const panel = this.panelOf(machine);

        if (panel !== undefined) {
            for (const listener of this.#panelListeners) {
                listener(panel);
            }
        }
    }

    unavailable(): string | undefined {
        return this.#options.gateway ? "Computer control is the owner's, on their pi-phone: not on the team server." : undefined;
    }

    // ─── Machines ───────────────────────────────────────────────────────────

    /** A machine by name or id, connected: or why not. */
    #connected(wanted: string): ComputerMachine {
        const machines = this.#options.machines();
        const name = wanted.trim().toLowerCase();
        const machine = machines.find((each) => each.id === wanted.trim()) ?? machines.find((each) => each.name.toLowerCase() === name);

        if (machine === undefined) {
            throw new Error(`There is no machine ${wanted}. Machines: ${machines.map((each) => each.name).join(", ") || "none"}.`);
        }

        if (!machine.connected) {
            throw new Error(`${machine.name} is not connected: connect it in Settings › Machines.`);
        }

        return machine;
    }

    /** Whether a machine has what its engine needs: ocu (Linux), the computer-use driver at pi-phone's version (Windows, macOS). */
    static hasEngine(machine: Pick<ComputerMachine, "platform" | "tools">): boolean {
        const engine = engineOf(machine.platform);

        return engine === "ocu" ? machine.tools?.ocu !== undefined : engine === "driver" ? machine.tools?.[CU_DRIVER_TOOL.id] === CU_DRIVER_TOOL.version : false;
    }

    /**
     * A machine by name or id, connected, on a system computer control runs on, with its engine installed (ocu on Linux,
     * the computer-use driver on Windows and macOS): or why not.
     */
    machine(wanted: string): ComputerMachine {
        const machine = this.#connected(wanted);
        const engine = engineOf(machine.platform);

        if (engine === undefined) {
            throw new Error(`Computer control runs on Linux, Windows and macOS machines; ${machine.name} is ${machine.platform ?? "of an unknown system"}.`);
        }

        if (engine === "ocu" && machine.tools?.ocu === undefined) {
            throw new Error(`Computer use (ocu) is not installed on ${machine.name}: install it in Settings › Machines › Install tools.`);
        }

        if (engine === "driver" && !ComputerControl.hasEngine(machine)) {
            const installed = machine.tools?.[CU_DRIVER_TOOL.id];

            throw new Error(
                `${installed === undefined ? `The computer-use driver is not installed on ${machine.name}` : `The computer-use driver on ${machine.name} is ${installed}, not ${CU_DRIVER_TOOL.version}`}: install it in Settings › Machines › ${machine.name} › Install tools (${CU_DRIVER_TOOL.name}).`,
            );
        }

        return machine;
    }

    /**
     * `machine`, after asking the machine itself when the app's record says its engine is not there: the record is only as
     * new as the last look at its tools (Settings › Machines), and it may have been installed since.
     */
    async ready(wanted: string): Promise<ComputerMachine> {
        try {
            return this.machine(wanted);
        } catch (error) {
            const found = this.#options.machines().find((each) => each.id === wanted.trim() || each.name.toLowerCase() === wanted.trim().toLowerCase());

            if (found === undefined || !found.connected || engineOf(found.platform) === undefined || ComputerControl.hasEngine(found) || this.#options.refreshTools === undefined) {
                throw error;
            }

            await this.#options.refreshTools(found.id);

            return this.machine(found.id);
        }
    }

    /** The computer-use driver of a machine (Windows, macOS). */
    #driverOf(machine: string): ComputerBackend {
        if (this.#options.driver === undefined) {
            throw new Error("Computer control on Windows and macOS needs the computer-use drivers' client, which this server has not got.");
        }

        return this.#options.driver(machine);
    }

    /** Whether a machine's screen is locked now (its driver says; Linux machines' are not asked): reads work, actions not. */
    async locked(wanted: string): Promise<boolean> {
        const machine = this.machine(wanted);

        return engineOf(machine.platform) === "driver" ? (await this.#driverOf(machine.id).status()).locked : false;
    }

    /** What a machine's driver says of it now, in a line: its system, what stands in the way (`problem`), permissions; and whether its screen is locked. */
    async driverState(wanted: string): Promise<{ line: string; locked: boolean }> {
        const machine = this.machine(wanted);
        const backend = this.#driverOf(machine.id);
        const status = await backend.status();
        const hello = await backend.hello();

        return {
            line: [
                `${systemName(machine.platform)} ${status.osVersion}, computer-use driver ${hello.version}`,
                status.problem ?? (status.locked ? "its screen is locked: Pi reads windows, but clicks and keys wait until the owner unlocks it" : "ready"),
                ...status.permissions
                    .filter((each) => !each.granted)
                    .map((each) => `${each.name} not granted${status.holder === undefined ? "" : ` (to ${status.holder.name}, in System Settings › Privacy & Security)`}`),
            ].join("; "),
            locked: status.locked && status.problem === undefined,
        };
    }

    /** The shell line run on a machine before ocu starts (its desktop's environment), as the owner set it. */
    prepareOf(machine: string): string {
        return this.#kept.prepare[machine] ?? "";
    }

    /** Set it (Menu › Computer control, or Pi's `computer_control setup`): one line, or empty. */
    setPrepare(machine: string, line: string): void {
        if (line.trim() !== "" && this.#options.machines().find((each) => each.id === machine)?.platform === "windows") {
            throw new Error("A desktop setup line is for Linux: on Windows, ocu runs in your desktop session through pi-phone's task (computer_control setup with task: install).");
        }

        if (/[\r\n]/.test(line) || line.length > 500) {
            throw new Error("Give the desktop's setup as one shell line of at most 500 characters.");
        }

        if (line.trim() === "") {
            delete this.#kept.prepare[machine];
        } else {
            this.#kept.prepare[machine] = line.trim();
        }

        this.#save();
        this.#changed();
    }

    #script(machine: string, command: string): string {
        const prepare = this.prepareOf(machine);

        return [
            `if [ ! -x ${OCU} ]; then echo "Computer use (ocu) is not installed here: Settings › Machines › Install tools." >&2; exit 9; fi`,
            ...(prepare === "" ? [] : [prepare]),
            command,
        ].join("\n");
    }

    /** A new ocu on a (Linux) machine, started (its handshake done). */
    async #ocu(machine: string, onEnd: (why: string) => void = () => {}): Promise<OcuClient> {
        this.machine(machine);
        const client = new OcuClient(this.#options.launch(machine, this.#script(machine, `exec ${OCU} mcp`)), onEnd);

        try {
            await client.start();
        } catch (error) {
            client.close();

            throw error;
        }

        return client;
    }

    // ─── Windows (PP-179) ─────────────────────────────────────────────────────

    /** Run a script on a Windows machine with Git Bash: its exit code and output. */
    #run(machine: string, script: string, timeoutSeconds = 90): Promise<{ code: number; out: string }> {
        if (this.#options.run === undefined) {
            throw new Error("Computer control on Windows needs pi-env's daemon to run its scripts, which this server has not got.");
        }

        return this.#options.run(machine, script, timeoutSeconds);
    }

    /** The last lines of a script's output, for an error (never a connect script's success line: it holds the token). */
    #tail(out: string, lines = 4): string {
        return out
            .trim()
            .split("\n")
            .filter((line) => !line.startsWith("bridge "))
            .slice(-lines)
            .join(" ");
    }

    /** A Windows machine by name or id, or why it is not one. */
    #windows(wanted: string): ComputerMachine {
        const machine = this.#connected(wanted);

        if (machine.platform !== "windows") {
            throw new Error(`${machine.name} is not a Windows machine: pi-phone's task is for Windows. On Linux, ocu runs in its desktop session itself (with a desktop setup line where needed).`);
        }

        return machine;
    }

    /** How a Windows machine stands: pi-phone's task, someone signed in to its desktop, its bridge. */
    async windowsState(wanted: string): Promise<WindowsState> {
        const machine = this.#windows(wanted);
        const { out } = await this.#run(machine.id, windowsStatusScript());

        try {
            return parseWindowsState(out);
        } catch (error) {
            throw new Error(`${machine.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** That state as a line, for Pi and the menu. */
    describeWindows(machine: ComputerMachine, state: WindowsState): string {
        return describeWindowsState(machine.name, state);
    }

    /** Make pi-phone's task on a Windows machine (after the owner's yes: a card, or their tap in the menu): how it stands then. */
    async installTask(wanted: string): Promise<WindowsState> {
        const machine = this.#windows(wanted);

        if (this.#options.writeFile === undefined) {
            throw new Error("Computer control on Windows needs pi-env's daemon to write its bridge, which this server has not got.");
        }

        await this.#options.writeFile(machine.id, BRIDGE_FILE, BRIDGE);
        const { code, out } = await this.#run(machine.id, windowsInstallScript());

        if (code !== 0) {
            throw new Error(`pi-phone's task could not be made on ${machine.name}: ${this.#tail(out) || `exit ${code}`}`);
        }

        this.#log(`Computer control: pi-phone's task was made on ${machine.name}.`);

        return parseWindowsState(out);
    }

    /**
     * Pi's `computer_control setup` with task (install or remove) on a Windows machine: the owner reads on a card exactly
     * what changes there (`taskPlan`) and approves it first; then it is done. What to tell Pi.
     */
    async setupTask(
        wanted: string,
        what: "install" | "remove",
        reason: string,
        ask: (request: { tool: string; subject: string; reason: string }) => Promise<{ allow: boolean; by: string }>,
    ): Promise<string> {
        const machine = this.#windows(wanted);
        const answer = await ask({
            tool: "computer_control",
            subject: taskPlan(machine.name, machine.user ?? "the user pi-phone signs in as", what),
            reason: reason || (what === "install" ? `Let Pi use ${machine.name}'s desktop apps, in sessions you approve` : `Remove computer control from ${machine.name}`),
        });

        if (!answer.allow) {
            return `${answer.by === "superseded" ? "The request was replaced" : `${answer.by} said no`}: nothing changed on ${machine.name}.`;
        }

        const state = what === "install" ? await this.installTask(machine.id) : await this.removeTask(machine.id);

        return what === "install"
            ? `pi-phone's task is on ${machine.name}. It is ${describeWindowsState(machine.name, state)}.`
            : `pi-phone's task, its bridge and ~/.pi/mobile/computer are gone from ${machine.name} (ocu stays installed).`;
    }

    /** Remove pi-phone's task, its bridge and its folder from a Windows machine (its sessions end first). */
    async removeTask(wanted: string): Promise<WindowsState> {
        const machine = this.#windows(wanted);

        await this.end(machine.id, "pi-phone's task was removed");
        const { code, out } = await this.#run(machine.id, windowsRemoveScript());

        if (code !== 0) {
            throw new Error(`pi-phone's task could not be removed from ${machine.name}: ${this.#tail(out) || `exit ${code}`}`);
        }

        this.#log(`Computer control: pi-phone's task was removed from ${machine.name}.`);

        return parseWindowsState(out);
    }

    /**
     * The apps with a window on a machine's desktop now, as ocu or its driver lists them (each with why it is never
     * controlled; the driver also says which one is in front, someone using it, and which run as an administrator).
     */
    async apps(machineId: string): Promise<(DesktopApp & { never: string | null; inFront?: boolean })[]> {
        const machine = this.machine(machineId);

        if (engineOf(machine.platform) === "driver") {
            return (await this.#driverOf(machine.id).apps()).map((app) => this.#desktopApp(app));
        }

        const ocu = await this.#ocu(machine.id);

        try {
            const result = await ocu.call("list_apps", {});
            const text = textOf(result);

            if (result.isError) {
                throw new Error(`ocu on ${machine.name} could not list its apps: ${text}`);
            }

            return parseApps(text).map((app) => ({ ...app, never: this.neverReason(app) ?? null }));
        } finally {
            ocu.close();
        }
    }

    /** A driver's app as ocu's list has one, with why Pi never touches it (the Never list, or an administrator's app). */
    #desktopApp(app: DriverApp): DesktopApp & { never: string | null; inFront: boolean } {
        const desktop = { name: app.app, id: app.bundle ?? String(app.pid), window: app.windows[0]?.title ?? "", running: app.windows.length > 0 };

        return {
            ...desktop,
            never: this.neverReason(desktop) ?? (app.administrator === true ? "run as an administrator, which the computer-use driver keeps away from" : null),
            inFront: app.inFront,
        };
    }

    // ─── Never ──────────────────────────────────────────────────────────────

    /** Why Pi never touches an app (its name, id or window title), or undefined. */
    neverReason(app: { name: string; id?: string; window?: string; label?: string }): string | undefined {
        const words = [app.name, app.id ?? "", app.window ?? "", app.label ?? ""].map((each) => each.toLowerCase());

        if (words.some((each) => each === PI_PHONE_APP)) {
            return "pi-phone itself";
        }

        for (const group of NEVER_GROUPS) {
            if (group.names.some((name) => words.some((each) => each.includes(name)))) {
                return group.id === "banking" ? "a banking or payment app" : "a password manager or authenticator";
            }
        }

        const own = this.#kept.never.find((each) => words.some((word) => word.includes(each.label.toLowerCase())));

        return own === undefined ? undefined : "on the owner's Never list";
    }

    neverList(): { groups: { id: string; label: string; names: string[] }[]; own: { label: string }[] } {
        return { groups: NEVER_GROUPS.map((group) => ({ id: group.id, label: group.label, names: [...group.names] })), own: [...this.#kept.never] };
    }

    /** The owner adds an app (by a name it shows) to their Never list: Menu › Computer control only. It ends a session using it. */
    async addNever(label: string): Promise<void> {
        const name = label.trim();

        if (name.length < 2 || name.length > 80) {
            throw new Error("Give the app's name as the machine shows it (2 to 80 characters).");
        }

        if (!this.#kept.never.some((each) => each.label.toLowerCase() === name.toLowerCase())) {
            this.#kept.never.push({ label: name });
            this.#save();
        }

        for (const session of this.sessions()) {
            const app = [...session.apps, ...(session.followed ?? [])].find((each) => this.neverReason(each) !== undefined);

            if (app !== undefined) {
                await this.end(session.machine, `the owner put ${app.label} on the Never list`);
            }
        }

        this.#changed();
    }

    removeNever(label: string): void {
        this.#kept.never = this.#kept.never.filter((each) => each.label.toLowerCase() !== label.trim().toLowerCase());
        this.#save();
        this.#changed();
    }

    // ─── Sessions ───────────────────────────────────────────────────────────

    sessions(): ComputerSession[] {
        const now = this.#now();

        for (const session of [...this.#sessions.values()].filter((each) => each.until <= now)) {
            void this.end(session.machine, "time ran out");
        }

        return [...this.#sessions.values()].filter((each) => each.until > now);
    }

    active(machine: string): ComputerSession | undefined {
        return this.sessions().find((each) => each.machine === machine);
    }

    /** Why there is no session on a machine, with what to do. */
    noSession(machine: string, name = machine): string {
        const ended = this.#kept.ended[machine];
        const last = ended === undefined ? "" : ` (the last one ended at ${clockText(ended.at)}: ${ended.why})`;

        return `No computer control session is active on ${name}${last}. Ask for one with computer_control start, naming the machine and the apps: the owner approves it on a card.`;
    }

    /** The session a conversation's Pi controls a machine in: or why not. */
    sessionFor(machine: string, conversationId: number): ComputerSession {
        const session = this.active(machine);

        if (session === undefined) {
            throw new Error(this.noSession(machine, this.#options.machines().find((each) => each.id === machine)?.name));
        }

        if (session.conversationId !== conversationId) {
            throw new Error(`Session #${session.session}'s Pi is using ${session.machineName} until ${clockText(session.until)}: one session controls it at a time.`);
        }

        return session;
    }

    /** The session a conversation's Pi controls any machine in (the newest), or undefined. */
    sessionOfConversation(conversationId: number): ComputerSession | undefined {
        return this.sessions()
            .filter((each) => each.conversationId === conversationId)
            .at(-1);
    }

    /**
     * Start a session the owner approved: on Windows and macOS its driver first (it says whether anyone is signed in at
     * the screen), then the window on the machine (when the machine cannot show it, nothing starts: nobody would see
     * that Pi has the computer), then ocu on Linux.
     */
    async start(given: Omit<ComputerSession, "startedAt" | "until" | "engine"> & { minutes: number }): Promise<ComputerSession> {
        const { minutes, ...rest } = given;

        if (!Number.isInteger(minutes) || minutes < MINUTES.min || minutes > MINUTES.max) {
            throw new Error(`minutes is a whole number from ${MINUTES.min} to ${MINUTES.max}.`);
        }

        const engine = engineOf(this.machine(given.machine).platform)!;

        await this.end(given.machine, "a new session started");
        const startedAt = this.#now();
        const session: ComputerSession = { ...rest, engine, startedAt, until: startedAt + minutes * 60_000 };
        const backend = engine === "driver" ? this.#driverOf(session.machine) : undefined;

        if (backend !== undefined) {
            const status = await backend.status().catch((error: unknown) => {
                throw new Error(`The computer-use driver did not start on ${session.machineName}: ${error instanceof Error ? error.message : String(error)}`);
            });

            if (status.problem !== undefined) {
                throw new Error(`${session.machineName}: ${status.problem}`);
            }

            const missing = status.permissions.filter((each) => !each.granted);

            if (missing.length > 0) {
                throw new Error(
                    `${session.machineName} has not granted ${missing.map((each) => each.name).join(" and ")}${status.holder === undefined ? "" : ` to ${status.holder.name}`}: someone at it switches them on in System Settings › Privacy & Security.`,
                );
            }
        }

        // Stop pressed on the machine before the session is up ends it as soon as it is.
        let stopped = false;
        const sign = await this.#sign(session, () => {
            if (this.#sessions.get(session.machine) === session) {
                void this.end(session.machine, "Stop on the computer");
            } else {
                stopped = true;
            }
        });
        let ocu: OcuClient | undefined;
        let driver: DriverLive | undefined;

        if (backend !== undefined) {
            const release = backend.keep();
            const numbers = new RefNumbers();
            const known: DriverLive["known"] = new Map();
            // A driver that ended took its refs with it: a number must never name another element of the next one.
            const offEnd = backend.onEnd((why) => {
                const live = this.#live.get(session.machine);

                numbers.clear();
                known.clear();
                live?.outlines.clear();
                live?.piOutlines.clear();
                this.#log(`Computer control on ${session.machineName}: its computer-use driver ended (${why}); the next call starts it again.`);
            });

            driver = {
                backend,
                numbers,
                known,
                scales: new Map(),
                release: () => {
                    release();
                    offEnd();
                },
            };
        } else {
            try {
                ocu = await this.#ocu(session.machine, (why) => void this.end(session.machine, why));
            } catch (error) {
                sign.stdin.end();
                sign.kill();

                throw new Error(`ocu did not start on ${session.machineName}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }

        this.#sessions.set(session.machine, session);
        this.#live.set(session.machine, {
            engine,
            ...(ocu === undefined ? {} : { ocu }),
            ...(driver === undefined ? {} : { driver }),
            sign,
            moved: null,
            outlines: new Map(),
            piOutlines: new Map(),
            frames: new Map(),
            tab: session.apps[0]!.name,
            doing: null,
            takenOver: false,
            busy: 0,
            turn: Promise.resolve(),
            typed: [],
        });
        this.#save();
        this.#arm(session);
        this.#log(`Computer control on ${session.machineName} started for session #${session.session}: ${session.apps.map((each) => each.label).join(", ")}.`);
        this.#changed();
        this.#panelChanged(session.machine);
        this.#startRefresh(session.machine);

        if (stopped) {
            await this.end(session.machine, "Stop on the computer");

            throw new Error(`Stop was pressed on ${session.machineName} as the session started: it is stopped.`);
        }

        return session;
    }

    /**
     * The window on the machine that says Pi is using it, with Stop: shown, or why not. Linux: GTK through python3, over
     * ssh. Windows and macOS: a small program of its own by pi-env's daemon (`computer/sign.ts`): the driver has none.
     */
    async #sign(session: ComputerSession, onStop: () => void): Promise<OcuProcess> {
        const text = `Pi is using this computer until ${clockText(session.until)} (pi-phone)`;
        const machine = this.machine(session.machine);
        const platform = machine.platform;
        let sign: OcuProcess;

        if (platform === "windows" || platform === "darwin") {
            if (this.#options.open === undefined) {
                throw new Error("Computer control on Windows and macOS needs pi-env's daemon to show its window there, which this server has not got.");
            }

            sign = await this.#options.open(session.machine, signCommand(platform, text));
        } else {
            sign = this.#options.launch(session.machine, this.#script(session.machine, `exec python3 -c ${q(SIGN)} ${q(text)}`));
        }

        const needs =
            platform === "windows"
                ? "It is a small Windows Forms window, started in the signed-in desktop by a scheduled task that runs once."
                : platform === "darwin"
                  ? "It is a dialog of osascript's."
                  : "It needs python3 with GTK 3 (python3-gi) on its desktop, as ocu does.";
        let said = "";

        sign.stderr.on("data", (chunk: Buffer) => {
            said = (said + chunk.toString()).slice(-2000);
        });

        await new Promise<void>((resolve, reject) => {
            let buffer = "";
            let shown = false;
            const timer = setTimeout(() => fail("it did not show in 20 s"), 20_000);
            const fail = (why: string) => {
                clearTimeout(timer);
                sign.kill();
                reject(
                    new Error(
                        `${session.machineName} could not show that Pi is using it, so the session did not start: ${said.trim().split("\n").at(-1) || why}. ${needs}`,
                    ),
                );
            };

            sign.stdout.on("data", (chunk: Buffer) => {
                buffer += chunk.toString();

                for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
                    const line = buffer.slice(0, end).trim();

                    buffer = buffer.slice(end + 1);

                    if (line === "ready" && !shown) {
                        shown = true;
                        clearTimeout(timer);
                        resolve();
                    } else if (line === "stop") {
                        onStop();
                    }
                }
            });
            sign.once("exit", (code) => {
                if (!shown) {
                    fail(`it ended (exit ${code})`);
                } else {
                    void this.end(session.machine, "its window on the computer closed");
                }
            });
            sign.once("error", (error) => fail(error.message));
        });

        return sign;
    }

    #arm(session: ComputerSession): void {
        clearTimeout(this.#timers.get(session.machine));
        const timer = setTimeout(() => void this.end(session.machine, "time ran out"), Math.max(0, session.until - this.#now()) + 50);

        timer.unref();
        this.#timers.set(session.machine, timer);
    }

    /** End a machine's session (`why`: "time ran out", "Stop on the computer", …): its ocu and its window go. */
    async end(machine: string, why: string): Promise<boolean> {
        const session = this.#sessions.get(machine);
        const live = this.#live.get(machine);

        clearTimeout(this.#timers.get(machine));
        this.#timers.delete(machine);
        this.#stopRefresh(machine);

        if (session === undefined) {
            return false;
        }

        this.#sessions.delete(machine);
        this.#live.delete(machine);
        this.#kept.ended[machine] = { at: this.#now(), why };
        this.#save();

        if (live !== undefined) {
            live.ocu?.close();
            live.driver?.release();
            live.sign.stdin.end();
            setTimeout(() => live.sign.kill(), 2000).unref();
        }

        this.#log(`Computer control on ${session.machineName} ended: ${why}.`);
        this.#changed();
        this.#seq += 1;

        for (const listener of this.#panelListeners) {
            listener({ ...this.#panelBase(session), open: false, doing: null, takenOver: false });
        }

        return true;
    }

    /** Pi's run in `conversationId` ended: its sessions end a little later, unless a run starts again. */
    runEnded(conversationId: number): void {
        if (![...this.#sessions.values()].some((each) => each.conversationId === conversationId)) {
            return;
        }

        clearTimeout(this.#idle.get(conversationId));
        const timer = setTimeout(() => {
            this.#idle.delete(conversationId);

            for (const session of [...this.#sessions.values()].filter((each) => each.conversationId === conversationId)) {
                void this.end(session.machine, "Pi's turn ended");
            }
        }, this.#options.idleEndMs ?? IDLE_END_MS);

        timer.unref();
        this.#idle.set(conversationId, timer);
    }

    runStarted(conversationId: number): void {
        clearTimeout(this.#idle.get(conversationId));
        this.#idle.delete(conversationId);
    }

    // ─── Reading and acting ─────────────────────────────────────────────────

    #liveOf(session: ComputerSession): Live {
        const live = this.#live.get(session.machine);

        if (live === undefined) {
            throw new Error(this.noSession(session.machine, session.machineName));
        }

        return live;
    }

    /** An app of the session by its label or name (default: the panel's tab), checked: or why Pi may not touch it. */
    app(session: ComputerSession, wanted?: string): ComputerApp {
        const apps = [...session.apps, ...(session.followed ?? [])];
        const live = this.#liveOf(session);
        const name = (wanted ?? live.tab).trim().toLowerCase();
        const app = apps.find((each) => each.name.toLowerCase() === name) ?? apps.find((each) => each.label.toLowerCase() === name);

        if (app === undefined) {
            throw new Error(
                `${wanted} is not in this session (${apps.map((each) => `${each.label} (${each.name})`).join(", ")}): Pi does not read or touch it. Ask for it with computer_control start${session.follow === true ? "" : " (follow: true lets apps the named ones open join)"}.`,
            );
        }

        const never = this.neverReason(app);

        if (never !== undefined) {
            throw new Error(`${app.label} is ${never}: Pi never reads or controls it.`);
        }

        return app;
    }

    /** Pi may act now: not while the owner has taken the computer over. */
    #mayAct(live: Live): void {
        if (live.takenOver) {
            throw new Error("The owner took the computer over: wait until they hand it back (or ask them to).");
        }
    }

    /**
     * A call to the session's ocu, the panel saying what Pi does meanwhile; its picture goes to the tabs that watch. An
     * action names the newest read of the app (ocu 1.1.2-pp.3, PP-270: `snapshot_id`, refused with stale_ref once the
     * window was read again or changed under it), and its window when the app's name matches more than one.
     *
     * The calls take turns (PP-470): each names the newest read as it is when its turn comes, after the calls before it
     * have answered, so a read of the panel's sent just before an action no longer makes ocu refuse it as stale. An
     * action on an element Pi read (`read`) checks then that the newest read still has it at that number.
     */
    async #call(
        session: ComputerSession,
        app: ComputerApp,
        tool: string,
        args: Record<string, unknown>,
        doing: string | null,
        hit?: { frame: Frame; label: string },
        read?: ComputerElement,
    ): Promise<OcuResult> {
        const live = this.#liveOf(session);

        return this.#turn(session, live, app, doing, () => this.#send(session, live, app, tool, args, hit, read));
    }

    /** One call's turn (ocu's or the driver's): after the calls before it, the panel saying what Pi does meanwhile. */
    async #turn<T>(session: ComputerSession, live: Live, app: ComputerApp, doing: string | null, work: () => Promise<T>): Promise<T> {
        live.busy += 1;

        if (doing !== null) {
            live.doing = doing;
            live.tab = app.name;
            this.#panelChanged(session.machine);
        }

        const turn = live.turn.then(work);

        live.turn = turn.catch(() => undefined);

        try {
            return await turn;
        } finally {
            live.busy -= 1;

            if (doing !== null) {
                live.doing = null;
                this.#panelChanged(session.machine);
            }
        }
    }

    /** A call's turn: what `#call` sends, and the newest read, picture and box it brings. */
    async #send(session: ComputerSession, live: Live, app: ComputerApp, tool: string, args: Record<string, unknown>, hit: { frame: Frame; label: string } | undefined, read: ComputerElement | undefined): Promise<OcuResult> {
        if (read !== undefined) {
            this.#stillThere(live, app, read);
        }

        const newest = live.outlines.get(app.name);
        const refs =
            tool === "get_app_state" || tool === "list_apps" || newest === undefined
                ? {}
                : {
                      ...(newest.snapshot === undefined ? {} : { snapshot_id: newest.snapshot }),
                      ...(newest.windowId !== undefined && (newest.otherWindows?.length ?? 0) > 0 ? { window_id: newest.windowId } : {}),
                  };
        const result = await live.ocu!.call(tool, { app: app.name, ...args, ...refs });

        if (!result.isError && textOf(result).startsWith("App=")) {
            const outline = parseOutline(textOf(result));

            live.outlines.set(app.name, outline);

            // The panel says when its window is covered (its picture black there) or has no picture.
            if (app.name === live.tab && (newest?.cover ?? null) !== (outline.cover ?? null)) {
                this.#panelChanged(session.machine);
            }
        }

        if (hit !== undefined) {
            live.hit = { app: app.name, ...hit };
        }

        const png = imageOf(result);

        if (png !== undefined) {
            this.#frame(session, live, app.name, png);
        }

        return result;
    }

    #frame(session: ComputerSession, live: Live, app: string, png: string): void {
        const size = pngSize(png);

        if (size === undefined) {
            return;
        }

        const outline = live.outlines.get(app);
        const window = outline?.size;
        const hit = live.hit?.app === app && window !== undefined ? live.hit : undefined;
        const frame: ComputerFrame = {
            session: session.session,
            app,
            png,
            width: size.width,
            height: size.height,
            at: this.#now(),
            ...(hit === undefined || window === undefined
                ? {}
                : {
                      hit: {
                          x: hit.frame.x / window.width,
                          y: hit.frame.y / window.height,
                          width: hit.frame.width / window.width,
                          height: hit.frame.height / window.height,
                          label: hit.label,
                      },
                  }),
        };

        live.frames.set(app, frame);

        for (const listener of this.#frameListeners) {
            listener(frame);
        }
    }

    // ─── The driver (Windows, macOS; PP-692) ────────────────────────────────────────

    /** A driver's refusal or failure in Pi's words; a locked screen as `ComputerLocked`; what it changed around it to the panel. */
    #driverError(session: ComputerSession, live: Live, app: ComputerApp, error: unknown): Error {
        if (!(error instanceof DriverFailure)) {
            return error instanceof Error ? error : new Error(String(error));
        }

        if (error.code === "locked") {
            return new ComputerLocked(session.machine, session.machineName);
        }

        this.#moved(session, live, error.fields.surroundings as ActionResult["surroundings"]);

        return new Error(hideTyped(refusalText(error, app.label, session.machineName, live.driver!.numbers), live.typed));
    }

    /** What an action changed around it, for the panel (said again only when it differs). */
    #moved(session: ComputerSession, live: Live, surroundings: ActionResult["surroundings"]): void {
        const moved = surroundingsChange(surroundings);

        if (moved !== live.moved) {
            live.moved = moved;
            this.#panelChanged(session.machine);
        }
    }

    /** Keeps an element a read or an answer showed, by its number, with the window it is in. */
    #remember(live: Live, app: ComputerApp, element: ComputerElement, window: string): void {
        const known = live.driver!.known;
        let byNumber = known.get(app.name);

        if (byNumber === undefined) {
            byNumber = new Map();
            known.set(app.name, byNumber);
        }

        byNumber.set(element.index, { element, window });
    }

    /** The window to name in a request: the one Pi named, else the one of the element, else the one Pi read last. */
    #target(live: Live, app: ComputerApp, window: string | undefined, element?: ComputerElement): Target {
        const of = element === undefined ? undefined : live.driver!.known.get(app.name)?.get(element.index)?.window;
        const chosen = window ?? of ?? live.outlines.get(app.name)?.windowId;

        return { app: app.name, ...(chosen === undefined ? {} : { window: chosen }) };
    }

    /** A read of an app's window by its driver, numbered (in a call's turn already). */
    async #driverReadNow(session: ComputerSession, live: Live, app: ComputerApp, window: string | undefined, full: boolean): Promise<DriverRead> {
        const driver = live.driver!;

        try {
            const listed = (await driver.backend.apps(app.name)).find((each) => each.app.toLowerCase() === app.name.toLowerCase());
            const tree = await driver.backend.tree({ app: app.name, ...(window === undefined ? {} : { window }), limit: full ? READ_FULL : READ_LIMIT });
            const others = (listed?.windows ?? []).filter((each) => each.window !== tree.window.window).map((each) => ({ window: each.window, title: each.title }));
            const read = driverRead({ tree, numbers: driver.numbers, ...(listed === undefined ? {} : { pid: listed.pid, inFront: listed.inFront }), others, full });

            for (const element of read.outline.elements) {
                this.#remember(live, app, element, String(tree.window.window));
            }

            live.outlines.set(app.name, read.outline);

            return read;
        } catch (error) {
            throw this.#driverError(session, live, app, error);
        }
    }

    /** A picture of an app's window by its driver, to the tabs that watch (in a call's turn already). */
    async #driverShotNow(session: ComputerSession, live: Live, app: ComputerApp, window: string | undefined): Promise<{ png: string; width: number; height: number; scale: number }> {
        try {
            const shot = await live.driver!.backend.screenshot({ app: app.name, ...(window === undefined ? {} : { window }) });
            const png = Buffer.from(shot.bytes).toString("base64");

            live.driver!.scales.set(app.name, shot.pixelsPerPoint);
            this.#frame(session, live, app.name, png);

            return { png, width: shot.width, height: shot.height, scale: shot.pixelsPerPoint };
        } catch (error) {
            throw this.#driverError(session, live, app, error);
        }
    }

    /** Whether a tab watches the machine's panel now (then an action brings a picture too). */
    #watched(machine: string): boolean {
        return (this.#watchers.get(machine) ?? 0) > 0;
    }

    /**
     * The driver acts, in a call's turn; then the window is read again (and pictured, while a tab watches). What it did,
     * its notes and what changed around it, and the window after it.
     */
    async #driverAct(
        session: ComputerSession,
        live: Live,
        app: ComputerApp,
        request: ActionRequest,
        doing: string,
        hit: { frame: Frame; label: string } | undefined,
        window: string | undefined,
    ): Promise<{ result: ActionResult; text: string; outline: ComputerOutline | undefined }> {
        return this.#turn(session, live, app, doing, async () => {
            let result: ActionResult;

            try {
                result = await live.driver!.backend.act(request);
            } catch (error) {
                throw this.#driverError(session, live, app, error);
            }

            this.#moved(session, live, result.surroundings);

            if (hit !== undefined) {
                live.hit = { app: app.name, ...hit };
            }

            const lines = [...answerNotes(result.fields), surroundingsLine(result.surroundings)];

            try {
                const read = await this.#driverReadNow(session, live, app, window ?? request.window, false);

                if (this.#watched(session.machine)) {
                    await this.#driverShotNow(session, live, app, window ?? request.window).catch(() => undefined);
                }

                return { result, text: `${lines.join("\n")}\n\n${read.text}`, outline: read.outline };
            } catch (error) {
                return { result, text: `${lines.join("\n")}\n\nThe window could not be read after it: ${error instanceof Error ? error.message : String(error)}`, outline: undefined };
            }
        });
    }

    /**
     * The element of `app` with this label (and role): the same label wins over one that starts with it, over one that
     * holds it, in any case. The driver reads the window for it now; ocu's newest read is searched. Several that fit:
     * refused with them, numbered; none: refused.
     */
    async #find(session: ComputerSession, live: Live, app: ComputerApp, label: string, role: string | undefined, window: string | undefined): Promise<ComputerElement> {
        let candidates: { element: ComputerElement; label: string }[];

        if (live.engine === "driver") {
            const driver = live.driver!;
            const tree = await this.#turn(session, live, app, null, async () => {
                try {
                    return await driver.backend.tree({ ...this.#target(live, app, window), label, ...(role === undefined ? {} : { role }), limit: 50 });
                } catch (error) {
                    throw this.#driverError(session, live, app, error);
                }
            });

            candidates = tree.elements.map((each) => {
                const read = elementOf(driver.numbers.number(app.name, each.ref), each);

                this.#remember(live, app, read, String(tree.window.window));

                return { element: read, label: each.label ?? "" };
            });
        } else {
            const read = live.piOutlines.get(app.name);

            if (read === undefined) {
                throw new Error(`Read ${app.label} first (computer_screen): a label is found in your newest read.`);
            }

            const wantedRole = role?.toLowerCase().replace(/\s+/g, "");

            candidates = read.elements
                .filter((each) => wantedRole === undefined || roleOf(each).replace(/\s+/g, "").endsWith(wantedRole))
                .map((each) => ({ element: each, label: each.name.slice(roleOf(each).length).replace(" [password]", "").trim() }));
        }

        const wanted = label.trim().toLowerCase();
        const exact = candidates.filter((each) => each.label.toLowerCase() === wanted);
        const starts = candidates.filter((each) => each.label.toLowerCase().startsWith(wanted));
        const holds = candidates.filter((each) => each.label.toLowerCase().includes(wanted));
        const fit = exact.length > 0 ? exact : starts.length > 0 ? starts : holds;
        const named = `${JSON.stringify(label)}${role === undefined ? "" : ` (${role})`}`;

        if (fit.length === 0) {
            throw new Error(`Nothing in ${app.label} is labelled ${named}: nothing was done. Read the window with computer_screen for its elements.`);
        }

        if (fit.length > 1) {
            throw new Error(
                `Several elements in ${app.label} fit ${named}: ${fit
                    .slice(0, 12)
                    .map((each) => `[${each.element.index}] ${each.element.name}`)
                    .join(", ")}. Nothing was done: name one by its number (index).`,
            );
        }

        return fit[0]!.element;
    }

    /** Pi reads an app's window: ocu's outline, or the driver's read numbered as ocu's, as Pi then names its actions. */
    async screen(session: ComputerSession, wanted?: string, full = false, window?: string): Promise<{ app: ComputerApp; text: string }> {
        const live = this.#liveOf(session);

        this.#mayAct(live);
        const app = this.app(session, wanted);

        if (live.engine === "driver") {
            const read = await this.#turn(session, live, app, `Reading ${app.label}`, async () => {
                const done = await this.#driverReadNow(session, live, app, window, full);

                if (this.#watched(session.machine)) {
                    await this.#driverShotNow(session, live, app, window).catch(() => undefined);
                }

                return done;
            });

            live.piOutlines.set(app.name, read.outline);

            return { app, text: shortTypedShowing(live.typed, read.outline) ? SHORT_TYPED_NOTE : hideTyped(read.text, live.typed) };
        }

        this.#ocuOnly(window);
        const result = await this.#call(session, app, "get_app_state", full ? { text_limit: "max" } : {}, `Reading ${app.label}`);
        const text = textOf(result);

        if (result.isError) {
            throw new Error(`ocu could not read ${app.label}: ${hideTyped(text, live.typed)}`);
        }

        const outline = parseOutline(text);

        live.piOutlines.set(app.name, outline);

        return { app, text: shortTypedShowing(live.typed, outline) ? SHORT_TYPED_NOTE : hideTyped(text, live.typed) };
    }

    /** `window` names one of an app's windows, which only the driver does: refused on ocu. */
    #ocuOnly(window: string | undefined): void {
        if (window !== undefined) {
            throw new Error("window works with the computer-use driver (Windows, macOS); on Linux, ocu reads the app's window it finds: leave window out.");
        }
    }

    /**
     * An element of the window as Pi read it last, still the same element in ocu's newest read: or why not. On the
     * driver, any element a read or an answer numbered (a number names one element while its driver runs).
     */
    element(session: ComputerSession, app: ComputerApp, index: number): ComputerElement {
        const live = this.#liveOf(session);

        if (live.engine === "driver") {
            const found = live.driver!.known.get(app.name)?.get(index);

            if (found === undefined) {
                throw new Error(`There is no [${index}] in ${app.label} as you read it: read it again with computer_screen.`);
            }

            return found.element;
        }

        const read = live.piOutlines.get(app.name);

        if (read === undefined) {
            throw new Error(`Read ${app.label} first (computer_screen): [n] numbers are from your newest read.`);
        }

        const element = read.elements.find((each) => each.index === index);

        if (element === undefined) {
            throw new Error(`There is no [${index}] in ${app.label} as you read it last: read it again.`);
        }

        this.#stillThere(live, app, element);

        return element;
    }

    /** The element Pi read is still at its number in ocu's newest read of the app (whoever made it), or why not. */
    #stillThere(live: Live, app: ComputerApp, element: ComputerElement): void {
        const now = live.outlines.get(app.name)?.elements.find((each) => each.index === element.index);

        if (now === undefined || now.what !== element.what) {
            throw new Error(`[${element.index}] in ${app.label} is no longer what you read (the window changed): read it again with computer_screen.`);
        }
    }

    /** The newest read of an app (whoever made it), for its focus. */
    outlineOf(session: ComputerSession, app: ComputerApp): ComputerOutline | undefined {
        return this.#liveOf(session).outlines.get(app.name);
    }

    /**
     * Pi acts in an app: checked here first (the app, the owner's hands, the element still the one read, password
     * fields, the real-mouse mode), then ocu or the driver acts and answers with the window after it (the driver also
     * with what changed around it). With follow, an app that opens from it joins the session. A password field takes only
     * a saved secret by name (`secret`, `extensions/computer.ts`), never Pi's own text; ocu is told
     * `allow_password_input` for it alone, the driver types it as any text. A press or click, or Enter or Space, on an
     * element that may pay, send, book or delete (or a menu item or choice that may) waits for the owner's card first
     * (`ask`, PP-455): a Deny or a timeout throws `RiskyRefused` and nothing is called.
     */
    async act(
        session: ComputerSession,
        wanted: string | undefined,
        action: ComputerAction,
        ask: { tool: string; approve: Approve },
        window?: string,
    ): Promise<{ app: ComputerApp; did: string; text: string; joined: ComputerApp[] }> {
        const live = this.#liveOf(session);

        this.#mayAct(live);
        const app = this.app(session, wanted);
        const driver = live.engine === "driver";

        if (!driver) {
            this.#ocuOnly(window);
        }

        if (action.index !== undefined && action.label !== undefined) {
            throw new Error("Name the element by its number (index) or by its label (and role), not both.");
        }

        const element =
            action.index !== undefined ? this.element(session, app, action.index) : action.label !== undefined ? await this.#find(session, live, app, action.label, action.role, window) : undefined;
        const outline = live.outlines.get(app.name);
        const named = element === undefined ? "" : `[${element.index}] ${element.name}`;
        const password = element === undefined ? outline?.focusedPassword === true : element.password;
        const field = element === undefined ? "The field in focus" : `[${element.index}]`;
        const passwordNote = 'Fill it with a saved secret by name (secret: "NAME", secrets_list), or ask the owner to type it with computer_sign_in.';
        const target = driver ? this.#target(live, app, window, element) : undefined;
        const disturb = session.realMouse === true ? { mayDisturb: true } : {};
        const ref = (): { ref?: string } => {
            if (element === undefined) {
                return {};
            }

            const found = live.driver!.numbers.ref(app.name, element.index);

            if (found === undefined) {
                throw new Error(`[${element.index}] in ${app.label} is no longer known (the computer-use driver started again): read it again with computer_screen.`);
            }

            return { ref: found };
        };
        /** The driver's request. */
        let request: ActionRequest | undefined;
        /** ocu's tool and arguments. */
        let tool = "";
        let args: Record<string, unknown> = {};
        let did: string;
        /** What may pay, send, book or delete: the element, a menu item, a choice, the element in focus for Enter. */
        let risky: (string | undefined)[] = [];

        switch (action.op) {
            case "press": {
                if (action.menu !== undefined && element !== undefined) {
                    throw new Error('press takes an element or menu (a menu bar\'s item by its path, "File > Save"), not both.');
                }

                if (action.menu === undefined && element === undefined) {
                    throw new Error('press needs an element: index (from the newest computer_screen) or label (and role); or menu, a menu bar\'s item by its path ("File > Save").');
                }

                if (!driver && (action.menu !== undefined || action.choose !== undefined)) {
                    throw new Error("menu and choose work with the computer-use driver (Windows, macOS); on Linux, press the menu, read the window, then press its item.");
                }

                did =
                    action.menu !== undefined
                        ? `Pressed ${action.menu}`
                        : `${action.contextMenu === true ? "Opened the context menu of" : "Pressed"} ${named}${action.choose === undefined ? "" : `, choosing ${JSON.stringify(action.choose)}`}`;
                risky = [element?.name, action.menu?.split(">").at(-1)?.trim(), action.choose?.split(">").at(-1)?.trim()];

                if (driver) {
                    request = {
                        do: "press",
                        ...target!,
                        ...ref(),
                        ...(action.menu === undefined ? {} : { menu: action.menu }),
                        ...(action.choose === undefined ? {} : { choose: action.choose }),
                        ...(action.contextMenu === true ? { contextMenu: true } : {}),
                        ...disturb,
                    };
                } else {
                    tool = "click";
                    args = { element_index: String(element!.index), ...(action.contextMenu === true ? { mouse_button: "right" } : {}) };
                }

                break;
            }

            // A saved secret by name (`secret`, its value in text): the one way Pi fills a password field. What it did says
            // the name, never the value.
            case "type": {
                if (password && action.secret === undefined) {
                    throw new Error(`${field} is a password field: Pi never types a password as text. ${passwordNote}`);
                }

                if (!driver && element !== undefined && action.replace !== true) {
                    throw new Error(`On Linux, ocu puts text into an element in place of what is there: say replace: true, or press [${element.index}] first and type without naming it.`);
                }

                if (!driver && element === undefined && action.replace === true) {
                    throw new Error("On Linux, replace needs the element (index or label): ocu cannot clear the field in focus.");
                }

                const shown = action.secret === undefined ? JSON.stringify(action.text) : `[secret ${action.secret}]`;

                did = action.replace === true ? `Set ${named || "the field in focus"} to ${shown}` : `Typed ${shown} into ${named || "the field in focus"}`;

                if (driver) {
                    request = { do: "type", ...target!, ...ref(), text: action.text, ...(action.replace === true ? { replace: true } : {}), ...disturb };
                } else if (element !== undefined) {
                    tool = "set_value";
                    args = { element_index: String(element.index), value: action.text, ...(action.secret === undefined ? {} : { allow_password_input: true }) };
                } else {
                    tool = "type_text";
                    args = { text: action.text, ...(action.secret === undefined ? {} : { allow_password_input: true }) };
                }

                break;
            }

            case "key": {
                if (typesCharacter(action.key) && password) {
                    throw new Error(`${field} is a password field: Pi never types a password as text, a key at a time either. ${passwordNote}`);
                }

                if (!driver && element !== undefined) {
                    throw new Error(`On Linux, ocu presses keys in the field in focus: press [${element.index}] first, then the key without naming the element.`);
                }

                if (!driver && action.count !== undefined && action.count !== 1) {
                    throw new Error("On Linux, ocu presses a key once a call: leave count out and press it again.");
                }

                const count = action.count ?? 1;

                did = `Pressed ${action.key}${count === 1 ? "" : ` ${count} times`}${element === undefined ? "" : ` in ${named}`}`;

                // Enter or Space presses what has the focus (a key's last part: ctrl+Return is Return).
                if (/^(return|enter|kp_enter|space)$/i.test(action.key.trim().split("+").pop() ?? "")) {
                    risky = [element?.name ?? outline?.elements.find((each) => each.states?.includes("focused"))?.name ?? outline?.focused];
                }

                if (driver) {
                    request = { do: "key", ...target!, ...ref(), key: driverKey(action.key), ...(count === 1 ? {} : { count }), ...disturb };
                } else {
                    tool = "press_key";
                    args = { key: action.key };
                }

                break;
            }

            case "scroll": {
                if (!driver && element === undefined) {
                    throw new Error("On Linux, scroll needs the element to scroll (index or label): a list, a document, a pane.");
                }

                const pages = action.pages ?? 1;

                did = `Scrolled ${element === undefined ? "the window" : named} ${action.direction}${pages === 1 ? "" : ` ${pages} pages`}`;

                if (driver) {
                    const across = action.direction === "left" || action.direction === "right";
                    const span = element?.frame === undefined ? outline?.size?.[across ? "width" : "height"] : element.frame[across ? "width" : "height"];

                    if (span === undefined) {
                        throw new Error(`Read ${app.label} first (computer_screen): a page is the height of what scrolls.`);
                    }

                    const amount = Math.max(1, Math.min(10_000, Math.round(pages * span * 0.9))) * (action.direction === "up" || action.direction === "left" ? -1 : 1);

                    request = { do: "scroll", ...target!, ...ref(), ...(across ? { dx: amount } : { dy: amount }), ...disturb };
                } else {
                    tool = "scroll";
                    args = { element_index: String(element!.index), direction: action.direction, pages };
                }

                break;
            }

            case "click": {
                const point = element === undefined;

                if (point && (action.x === undefined || action.y === undefined)) {
                    throw new Error("click needs an element (index or label), or x and y in the window's picture.");
                }

                // A point is real pointer input; any click of the driver's may bring the window above the owner's: both need
                // the session's real-mouse mode, which the owner allows on the card.
                if ((driver || point) && session.realMouse !== true) {
                    throw new Error(
                        `${point ? `Clicking a point (${action.x},${action.y})` : "A click"} needs the real-mouse mode${driver ? " (it can bring the window above the owner's)" : ""}, which this session has not got: ${point ? "press an element by its number or label instead" : `press [${element.index}] instead (press works in the background)`}, ask for a session with real_mouse: true (the owner allows it on the card), or ask the owner to click there (Take over).`,
                    );
                }

                did = `${action.count === 2 ? "Double-clicked" : action.button === "right" ? "Right-clicked" : "Clicked"} ${point ? `(${action.x},${action.y})` : named}`;
                risky = [element?.name];
                const how = { ...(action.count === undefined ? {} : { count: action.count }), ...(action.button === undefined ? {} : { button: action.button }) };

                if (driver) {
                    let at = {};

                    if (point) {
                        const scale = live.driver!.scales.get(app.name);

                        if (scale === undefined) {
                            throw new Error(`Look at ${app.label} first (computer_screenshot): x and y are in its picture's pixels.`);
                        }

                        at = { x: action.x! / scale, y: action.y! / scale };
                    }

                    request = { do: "click", ...target!, ...ref(), ...at, ...how, mayDisturb: true };
                } else {
                    tool = "click";
                    args = {
                        ...(point ? { x: action.x, y: action.y, headed: true } : { element_index: String(element.index) }),
                        ...(action.count === undefined ? {} : { click_count: action.count }),
                        ...(action.button === undefined ? {} : { mouse_button: action.button }),
                    };
                }

                break;
            }
        }

        // Ask before paying, sending, booking or deleting (PP-455): one card for the action, on the first risky name.
        for (const control of risky) {
            const risk = control === undefined ? undefined : riskOf(control);

            if (control !== undefined && risk !== undefined) {
                const answer = await ask.approve({ tool: ask.tool, control, risk, where: `${app.label} — ${outline?.window ?? ""}`, place: "computer" });

                if (answer !== true) {
                    throw new RiskyRefused(`${answer} nothing was done (the action: ${did}; it may pay, send, book or delete: ${riskWords(risk)}).`);
                }

                break;
            }
        }

        const before = session.follow === true && session.apps.some((each) => each.name === app.name) ? await this.#appNames(live) : undefined;
        const scale = driver ? (live.driver!.scales.get(app.name) ?? 1) : 1;
        const hit =
            element?.frame !== undefined
                ? { frame: element.frame, label: `${action.op} [${element.index}]` }
                : action.op === "click" && action.x !== undefined && action.y !== undefined && outline?.size !== undefined
                  ? { frame: { x: action.x / scale - 6, y: action.y / scale - 6, width: 12, height: 12 }, label: "click" }
                  : undefined;
        const filled = action.op === "type" ? action.text : "";
        // A secret's value never comes back in what Pi reads (a password field shows none; elsewhere, its name). What the
        // owner typed on a sign-in card never either (`computer-typed.ts`).
        const conceal = (text: string) => hideTyped(action.op === "type" && action.secret !== undefined && filled !== "" ? text.split(filled).join(`[secret ${action.secret}]`) : text, live.typed);
        let text: string;
        let after: ComputerOutline | undefined;

        if (driver) {
            try {
                const done = await this.#driverAct(session, live, app, request!, did, hit, window);

                text = conceal(done.text);
                after = done.outline;
            } catch (error) {
                if (error instanceof ComputerLocked || !(error instanceof Error)) {
                    throw error;
                }

                throw new Error(conceal(error.message));
            }
        } else {
            const result = await this.#call(session, app, tool, args, did, hit, element);

            text = conceal(textOf(result));

            if (result.isError) {
                throw new Error(ocuRefusal(text, app));
            }

            after = parseOutline(textOf(result));
        }

        if (after !== undefined) {
            live.piOutlines.set(app.name, after);
        }

        const joined = before === undefined ? [] : await this.#follow(session, live, before);

        return { app, did: `${did}.`, text: after !== undefined && shortTypedShowing(live.typed, after) ? SHORT_TYPED_NOTE : text, joined };
    }

    /** The apps on the machine now, with why Pi never touches each (ocu's list, or the driver's). */
    async #listed(live: Live): Promise<(DesktopApp & { never: string | null })[]> {
        if (live.engine === "driver") {
            return (await live.driver!.backend.apps()).map((app) => this.#desktopApp(app));
        }

        return parseApps(textOf(await live.ocu!.call("list_apps", {}))).map((app) => ({ ...app, never: this.neverReason(app) ?? null }));
    }

    async #appNames(live: Live): Promise<Set<string>> {
        return new Set((await this.#listed(live)).filter((app) => app.running).map((app) => app.name));
    }

    /** Apps that came up after Pi acted in a named app join a session that follows along (never the Never list or an administrator's). */
    async #follow(session: ComputerSession, live: Live, before: Set<string>): Promise<ComputerApp[]> {
        const now = await this.#listed(live);
        const known = new Set([...session.apps, ...(session.followed ?? [])].map((each) => each.name));
        const joined = now
            .filter((app) => app.running && !before.has(app.name) && !known.has(app.name) && app.never === null)
            .map((app) => ({ label: app.window || app.name, name: app.name }));

        if (joined.length > 0) {
            session.followed = [...(session.followed ?? []), ...joined];
            this.#save();
            this.#log(`Computer control on ${session.machineName} follows into ${joined.map((each) => each.name).join(", ")}.`);
            this.#changed();
            this.#panelChanged(session.machine);
        }

        return joined;
    }

    /**
     * A picture of an app's window (PNG), read now, with its size in pixels and its pixels per window point (`scale`), and
     * where it must be blacked out before a model gets it (`hidden`, window points: what the owner typed on a sign-in card).
     */
    async picture(
        session: ComputerSession,
        wanted?: string,
        window?: string,
    ): Promise<{ app: ComputerApp; png: string; width: number; height: number; scale: number; text: string; hidden: Frame[]; covered: Frame[] }> {
        const live = this.#liveOf(session);

        this.#mayAct(live);
        const app = this.app(session, wanted);

        if (live.engine === "driver") {
            // The driver pictures a window also while others cover it: nothing is black.
            const { read, shot } = await this.#turn(session, live, app, `Looking at ${app.label}`, async () => ({
                read: await this.#driverReadNow(session, live, app, window, false),
                shot: await this.#driverShotNow(session, live, app, window),
            }));

            live.piOutlines.set(app.name, read.outline);

            if (shortTypedShowing(live.typed, read.outline)) {
                throw new Error(SHORT_TYPED_NOTE);
            }

            return { app, png: shot.png, width: shot.width, height: shot.height, scale: shot.scale, text: hideTyped(read.text, live.typed), hidden: typedAreas(live.typed, read.outline), covered: [] };
        }

        this.#ocuOnly(window);
        const result = await this.#call(session, app, "get_app_state", {}, `Looking at ${app.label}`);
        const png = imageOf(result);
        const size = png === undefined ? undefined : pngSize(png);

        if (result.isError || png === undefined || size === undefined) {
            // ocu says why it has no picture (a window minimised or covered by others, PP-270).
            const omitted = result.isError ? undefined : parseOutline(textOf(result)).omitted;

            throw new Error(
                `ocu sent no picture of ${app.label}${result.isError ? `: ${hideTyped(textOf(result), live.typed)}` : omitted === undefined ? " (its window may be hidden or too small)" : `: ${omitted}`}${omitted === undefined ? "." : ""}`,
            );
        }

        const outline = parseOutline(textOf(result));

        live.piOutlines.set(app.name, outline);

        if (shortTypedShowing(live.typed, outline)) {
            throw new Error(SHORT_TYPED_NOTE);
        }

        return {
            app,
            png,
            ...size,
            scale: outline.size === undefined || outline.size.width === 0 ? 1 : size.width / outline.size.width,
            text: hideTyped(textOf(result), live.typed),
            hidden: typedAreas(live.typed, outline),
            covered: outline.covered ?? [],
        };
    }

    /**
     * The owner's values from a computer_sign_in card (PP-183), each into the element Pi named, as ocu's set_value with
     * `allow_password_input` (the owner's own, a password field too). Each is kept first, so it stays out of all Pi reads
     * of the window from then on (`computer-typed.ts`), whatever ocu answers; an error never quotes it.
     */
    async fill(session: ComputerSession, wanted: string, fields: readonly { name: "username" | "password" | "code"; index: number; value: string }[]): Promise<void> {
        const live = this.#liveOf(session);
        const app = this.app(session, wanted);

        for (const field of fields) {
            const element = this.element(session, app, field.index);

            if (field.name === "username" && element.password) {
                throw new Error(`[${field.index}] in ${app.label} is a password field, not a username field.`);
            }

            live.typed.push({ what: element.what, value: field.value, password: element.password, mask: `[${field.name} for ${app.label}]` });

            if (live.engine === "driver") {
                const ref = live.driver!.numbers.ref(app.name, element.index);

                if (ref === undefined) {
                    throw new Error(`[${element.index}] in ${app.label} is no longer known (the computer-use driver started again): read it again with computer_screen.`);
                }

                // The driver types it itself, as any text: the owner's own, a password field too.
                await this.#turn(session, live, app, `Filling in the sign-in in ${app.label}`, async () => {
                    try {
                        await live.driver!.backend.act({ do: "type", ...this.#target(live, app, undefined, element), ref, text: field.value, replace: true });
                    } catch (error) {
                        throw this.#driverError(session, live, app, error);
                    }

                    live.hit = { app: app.name, frame: element.frame!, label: `set [${element.index}]` };
                });
                continue;
            }

            const result = await this.#call(
                session,
                app,
                "set_value",
                { element_index: String(element.index), value: field.value, allow_password_input: true },
                `Filling in the sign-in in ${app.label}`,
                element.frame === undefined ? undefined : { frame: element.frame, label: `set [${element.index}]` },
                element,
            );

            if (result.isError) {
                throw new Error(parseError(textOf(result))?.code === "stale_ref" ? ocuRefusal("", app) : `ocu could not fill [${element.index}] in ${app.label}: ${hideTyped(textOf(result), live.typed)}`);
            }
        }
    }

    // ─── The panel ──────────────────────────────────────────────────────────

    #panelBase(session: ComputerSession): ComputerPanel {
        const live = this.#live.get(session.machine);

        return {
            session: session.session,
            conversationId: session.conversationId,
            machine: session.machine,
            machineName: session.machineName,
            apps: [...session.apps, ...(session.followed ?? [])],
            tab: live?.tab ?? session.apps[0]!.name,
            doing: live?.doing ?? null,
            takenOver: live?.takenOver ?? false,
            until: session.until,
            open: live !== undefined,
            cover: live?.outlines.get(live.tab)?.cover ?? null,
            moved: live?.moved ?? null,
            seq: this.#seq,
        };
    }

    /** What the panel of a machine's session shows, or undefined without one. */
    panelOf(machine: string): ComputerPanel | undefined {
        const session = this.#sessions.get(machine);

        return session === undefined ? undefined : this.#panelBase(session);
    }

    /** The panel of a session (by its number), and its newest picture of the tab shown. */
    panelOfSession(sessionNumber: number): { panel: ComputerPanel; frame?: ComputerFrame } | undefined {
        const session = [...this.#sessions.values()].find((each) => each.session === sessionNumber);

        if (session === undefined) {
            return undefined;
        }

        const panel = this.#panelBase(session);
        const frame = this.#live.get(session.machine)?.frames.get(panel.tab);

        return { panel, ...(frame === undefined ? {} : { frame }) };
    }

    #bySession(sessionNumber: number): { session: ComputerSession; live: Live } {
        const session = [...this.#sessions.values()].find((each) => each.session === sessionNumber);
        const live = session === undefined ? undefined : this.#live.get(session.machine);

        if (session === undefined || live === undefined) {
            throw new Error("This session controls no computer now.");
        }

        return { session, live };
    }

    /** A tab watches a session's panel (or stops): while any watches, its picture is read again every few seconds. */
    watch(sessionNumber: number, on: boolean): void {
        const found = [...this.#sessions.values()].find((each) => each.session === sessionNumber);

        if (found === undefined) {
            return;
        }

        const count = Math.max(0, (this.#watchers.get(found.machine) ?? 0) + (on ? 1 : -1));

        this.#watchers.set(found.machine, count);

        if (on) {
            void this.#refreshOnce(found.machine);
        }
    }

    #startRefresh(machine: string): void {
        this.#stopRefresh(machine);
        const timer = setInterval(() => {
            if ((this.#watchers.get(machine) ?? 0) > 0) {
                void this.#refreshOnce(machine);
            }
        }, this.#options.refreshMs ?? REFRESH_MS);

        timer.unref();
        this.#refresh.set(machine, timer);
    }

    #stopRefresh(machine: string): void {
        clearInterval(this.#refresh.get(machine));
        this.#refresh.delete(machine);
    }

    /** Read the tab shown again for its picture, unless Pi is acting (its action brings one). */
    async #refreshOnce(machine: string): Promise<void> {
        const session = this.#sessions.get(machine);
        const live = this.#live.get(machine);

        if (session === undefined || live === undefined || live.busy > 0) {
            return;
        }

        const app = [...session.apps, ...(session.followed ?? [])].find((each) => each.name === live.tab);

        if (app === undefined || this.neverReason(app) !== undefined) {
            return;
        }

        const failed = (error: unknown) => this.#log(`Computer control's panel could not read ${app.label}: ${error instanceof Error ? error.message : String(error)}`);

        if (live.engine === "driver") {
            // A picture is enough: the box is on the newest read's frames. The window Pi read last, if it read one.
            const window = live.outlines.get(app.name)?.windowId;

            await this.#turn(session, live, app, null, () => this.#driverShotNow(session, live, app, window)).catch(failed);

            return;
        }

        await this.#call(session, app, "get_app_state", {}, null).catch(failed);
    }

    /** The panel shows another of the session's windows. */
    async setTab(sessionNumber: number, name: string): Promise<ComputerPanel> {
        const { session, live } = this.#bySession(sessionNumber);
        const app = this.app(session, name);

        live.tab = app.name;
        this.#panelChanged(session.machine);
        await this.#refreshOnce(session.machine);

        return this.#panelBase(session);
    }

    /** The owner takes the computer over (Pi waits), or hands it back. */
    takeOver(sessionNumber: number, on: boolean): ComputerPanel {
        const { session, live } = this.#bySession(sessionNumber);

        live.takenOver = on;
        this.#panelChanged(session.machine);

        return this.#panelBase(session);
    }

    /**
     * What the owner does on the window while they have it (Take over): a tap is ocu's click at that point of the picture;
     * text and keys go to the field in focus, a password field too (the owner's own: these calls alone tell ocu
     * `allow_password_input`, so its guard stays for Pi's). What they type is never logged, shown on the panel, or kept.
     * Answers whether the focus is in a password field now, for the panel's keyboard.
     */
    async input(
        sessionNumber: number,
        given: { type: "tap"; x: number; y: number } | { type: "text"; text: string } | { type: "key"; key: string },
    ): Promise<{ password: boolean }> {
        const { session, live } = this.#bySession(sessionNumber);

        if (!live.takenOver) {
            throw new Error("Take the computer over first.");
        }

        const app = this.app(session, live.tab);
        const KEYS: Record<string, string> = { Enter: "Return", Backspace: "BackSpace", Tab: "Tab", Escape: "Escape", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };

        if (given.type === "key" && KEYS[given.key] === undefined) {
            throw new Error(`The keys are ${Object.keys(KEYS).join(", ")}.`);
        }

        if (given.type === "tap" && (!Number.isFinite(given.x) || !Number.isFinite(given.y))) {
            throw new Error("A tap needs x and y in the picture.");
        }

        if (live.engine === "driver") {
            return this.#driverInput(session, live, app, given, KEYS);
        }

        let result: OcuResult;

        if (given.type === "tap") {
            if (!Number.isFinite(given.x) || !Number.isFinite(given.y)) {
                throw new Error("A tap needs x and y in the picture.");
            }

            // The owner's own tap is a real click at that point: ocu 1.1.2-pp.3 takes a point only with `headed`, which
            // only Take over sends (PP-270).
            result = await this.#call(session, app, "click", { x: Math.round(given.x), y: Math.round(given.y), headed: true }, null, { frame: { x: given.x - 6, y: given.y - 6, width: 12, height: 12 }, label: "tap" });
        } else if (given.type === "text") {
            result = await this.#call(session, app, "type_text", { text: given.text, allow_password_input: true }, null);
        } else {
            const key = KEYS[given.key];

            if (key === undefined) {
                throw new Error(`The keys are ${Object.keys(KEYS).join(", ")}.`);
            }

            result = await this.#call(session, app, "press_key", { key, allow_password_input: true }, null);
        }

        if (result.isError) {
            // ocu's message, never what was typed.
            throw new Error(given.type === "text" && given.text !== "" ? `ocu could not type there: ${textOf(result).split(given.text).join("…")}` : textOf(result));
        }

        return { password: live.outlines.get(app.name)?.focusedPassword === true };
    }

    /**
     * Take over on the driver: the owner's tap is a click at that point (the owner's own, so it may disturb: `mayDisturb`),
     * text and keys go to the field in focus, typed by the driver. Then the window is read again for where the focus is.
     */
    async #driverInput(
        session: ComputerSession,
        live: Live,
        app: ComputerApp,
        given: { type: "tap"; x: number; y: number } | { type: "text"; text: string } | { type: "key"; key: string },
        keys: Record<string, string>,
    ): Promise<{ password: boolean }> {
        const target = this.#target(live, app, undefined);
        let request: ActionRequest;

        if (given.type === "tap") {
            const perPoint = live.driver!.scales.get(app.name);

            if (perPoint === undefined) {
                throw new Error("There is no picture of the window yet to tap on.");
            }

            request = { do: "click", ...target, x: given.x / perPoint, y: given.y / perPoint, mayDisturb: true };
            live.hit = { app: app.name, frame: { x: given.x / perPoint - 6, y: given.y / perPoint - 6, width: 12, height: 12 }, label: "tap" };
        } else if (given.type === "text") {
            request = { do: "type", ...target, text: given.text, mayDisturb: true };
        } else {
            request = { do: "key", ...target, key: driverKey(keys[given.key]!), mayDisturb: true };
        }

        return this.#turn(session, live, app, null, async () => {
            try {
                await live.driver!.backend.act(request);
            } catch (error) {
                const refused = this.#driverError(session, live, app, error);

                // The driver's message, never what was typed.
                throw given.type === "text" && given.text !== "" ? new Error(refused.message.split(given.text).join("…")) : refused;
            }

            const read = await this.#driverReadNow(session, live, app, target.window, false);

            await this.#driverShotNow(session, live, app, target.window).catch(() => undefined);

            return { password: read.outline.focusedPassword };
        });
    }

    /** The sessions as the owner's tabs and Menu › Computer control show them. */
    view(): { machine: string; machineName: string; conversationId: number; session: number; apps: ComputerApp[]; follow: boolean; until: number }[] {
        return this.sessions().map((each) => ({
            machine: each.machine,
            machineName: each.machineName,
            conversationId: each.conversationId,
            session: each.session,
            apps: [...each.apps, ...(each.followed ?? [])],
            follow: each.follow === true,
            until: each.until,
        }));
    }

    /** Each machine as Menu › Computer control lists it: its system, ocu, its desktop's setup line, and its session. */
    machinesView(): {
        id: string;
        name: string;
        platform: string | null;
        connected: boolean;
        /** What its sessions run on (ocu on Linux, the computer-use driver on Windows and macOS), or null where none runs. */
        engine: Engine | null;
        ocu: string | null;
        /** The computer-use driver's installed version, if any (current when it is `CU_DRIVER_TOOL.version`). */
        driver: string | null;
        /** Its engine is installed, at the version computer control needs. */
        ready: boolean;
        prepare: string;
        session: ReturnType<ComputerControl["view"]>[number] | null;
        ended: Ended | null;
    }[] {
        const sessions = this.view();

        return this.#options.machines().map((machine) => ({
            id: machine.id,
            name: machine.name,
            platform: machine.platform ?? null,
            connected: machine.connected,
            engine: engineOf(machine.platform) ?? null,
            ocu: machine.tools?.ocu ?? null,
            driver: machine.tools?.[CU_DRIVER_TOOL.id] ?? null,
            ready: ComputerControl.hasEngine(machine),
            prepare: this.prepareOf(machine.id),
            session: sessions.find((each) => each.machine === machine.id) ?? null,
            ended: this.#kept.ended[machine.id] ?? null,
        }));
    }

    close(): void {
        for (const machine of [...this.#sessions.keys()]) {
            void this.end(machine, "pi-phone stopped");
        }

        for (const timer of this.#idle.values()) {
            clearTimeout(timer);
        }
    }
}
