/**
 * Pi's browser in the person's own Chrome through pi-phone's Chrome relay (PP-636, the setting `browser.relay`): a
 * Chrome on a laptop or a VM with no remote debugging flag. Three parts:
 *
 * - pi-phone's Chrome extension (`native/chrome-relay/`), loaded unpacked in that Chrome: it speaks DevTools for the
 *   tabs Pi may use with `chrome.debugger`, attached at a tab's first command and detached when it is idle.
 * - The relay host (`native/chrome-relay-host/`, the machine tool `relay`): on the machine's 127.0.0.1, a token of its
 *   own at each start, which it prints with its port; the extension connects to it there.
 * - This file: pi-phone starts the host over ssh (`RelayHost.start`), reads `{port, token}`, opens the port here
 *   (`forwards.ts`, through `MachineAccess.forward`) and connects with `Cdp` itself. Only the transport changes: the
 *   relay answers as a browser's connection does (`Target.*`, flattened page sessions), so `Cdp`'s `attach`, `send` and
 *   `on`, its guard on commands that wipe a profile's data (PP-637), and `BrowserPage`, the panel's drawing, pictures and
 *   every `browser_*` tool are the ones every engine uses. `RelayEngine` is `AttachedEngine` (a person's own browser:
 *   its window, identity and flags as they are) with the relay's tab rules.
 *
 * Safety: attaching takes the owner's card (`attachRelay` in `app.ts`), and only the tab they chose (the one in front,
 * named on the card) becomes Pi's, with the tabs Pi opens there; the extension refuses every other tab, and commands
 * that delete or read cookies and storage. Every command is noted here (`RelayHost.audit`: who, which tab, which method,
 * when) and in the extension's popup. The host lives only while pi-phone holds it: it ends with pi-phone's connection
 * (Disconnect, detaching, the server stopping), and its token and port with it.
 */
import { encodePowerShell } from "../computer-windows.ts";
import { TOOLS_BIN, TOOLS_DIR } from "../machine-tools.ts";
import { AttachedEngine, type AttachedOptions } from "./attached-engine.ts";
import { Cdp } from "./cdp.ts";

/** The relay host's command in the tools' bin (`RELAY_TOOL`). */
export const RELAY_COMMAND = "pi-relay-host";
/** How long the host may take to say its port and token, and the extension to connect after it started. */
const START_MS = 20_000;
/** The extension looks for the host every 2 seconds while its worker is awake, and Chrome's alarm wakes it every 30. */
export const EXTENSION_WAIT_MS = 45_000;
/** The audit kept per host. */
export const AUDIT_MAX = 2000;

/** One command of the audit: when, who (a session), which Chrome profile (its name), which tab (its target id), which method; why it was refused. */
export type AuditEntry = { at: number; who: string; profile?: string; tab: string; method: string; refused?: string };

/**
 * One Chrome profile's extension connected to the host (PP-642): its id (random, kept in that profile), the name the
 * person gave it in the popup (or "Profile" and 4 of its id), `legacy` for an extension of before profiles (1.0.0).
 */
export type ProfileState = { profile: string; label: string; legacy?: boolean; stopped: boolean; version?: string; browser?: string; userAgent?: string; instance?: string; tabs?: number };

/** A profile with its tab in front (a web page's), as `Relay.profiles` gives it for the card. */
export type ProfileChoice = ProfileState & { front: { targetId: string; title: string; url: string } | null };

/**
 * What the host says of its extensions (`Relay.extension`, `Relay.status`): the profile pi-phone uses (the one chosen,
 * `selected`, or the only one connected) spread at the top, as one extension's state was before profiles, and every
 * profile connected (`profiles`).
 */
export type ExtensionState = {
    connected: boolean;
    stopped: boolean;
    profile?: string;
    label?: string;
    legacy?: boolean;
    version?: string;
    browser?: string;
    userAgent?: string;
    instance?: string;
    tabs?: number;
    selected?: string;
    profiles?: ProfileState[];
};

/** The relay host's version from which it takes several Chrome profiles (`Relay.profiles`, `Relay.select`). */
export const PROFILES_SINCE = "1.1.0";

/** Whether a host's version (`1.2.3`) is at least another. */
export function versionAtLeast(version: string | undefined, least: string): boolean {
    const parts = (text: string) => text.split(".").map((part) => Number.parseInt(part, 10) || 0);
    const have = parts(version ?? "0");
    const want = parts(least);

    for (let i = 0; i < Math.max(have.length, want.length); i++) {
        if ((have[i] ?? 0) !== (want[i] ?? 0)) {
            return (have[i] ?? 0) > (want[i] ?? 0);
        }
    }

    return true;
}

/** The profile a name or id means among those connected: its id, or its name (any case); undefined when none. */
export function findProfile<T extends ProfileState>(profiles: readonly T[], wanted: string): T | undefined {
    const text = wanted.trim();

    return profiles.find((each) => each.profile === text) ?? profiles.find((each) => each.label.toLowerCase() === text.toLowerCase());
}

/** Where a session's browser is while it uses the relay on a machine: an attached browser's place (PP-274), the panel's Detach. */
export const relayPlace = (machineId: string) => `attach:${machineId}:relay`;

/** The relay on a machine, as Settings › Machines › Chrome relay and browser_relay status show it. */
export type RelayStatus = {
    machine: string;
    platform: string;
    /** The relay tool's version installed there, or null. */
    installed: string | null;
    /** The extension's folder there, to load unpacked in Chrome; null when not installed. */
    extensionFolder: string | null;
    running: boolean;
    port?: number;
    startedAt?: number;
    extension?: ExtensionState;
    audit?: AuditEntry[];
    /** The session that drives it, or null. */
    session: number | null;
    /** The Chrome profile it uses (its name), while a session drives it. */
    profile?: string;
};

/** One profile in a line: its name, its Chrome, and its tab in front when known. */
export function profileLine(each: ProfileState & { front?: ProfileChoice["front"] }): string {
    const front = each.front === undefined ? "" : each.front === null ? "; tab in front: none that is a web page" : `; tab in front: ${each.front.title.slice(0, 120) || "(untitled)"} — ${each.front.url.slice(0, 200)}`;

    return `"${each.label}" (${each.browser ?? "Chrome"}${each.legacy ? ", an extension of before profiles: update it" : ""}${each.stopped ? ", stopped by the person" : ""})${front}`;
}

/**
 * The relay's state in words, for Pi (browser_relay status): where it stands, the Chrome profiles connected (with each
 * one's tab in front, `fronts`, when read), and the newest commands.
 */
export function relayReport(status: RelayStatus, fronts?: readonly ProfileChoice[]): string {
    const time = (at: number) => new Date(at).toISOString().slice(11, 19);
    const profiles: readonly (ProfileState & { front?: ProfileChoice["front"] })[] = fronts ?? status.extension?.profiles ?? [];

    return [
        status.installed === null
            ? `The Chrome relay is not installed on ${status.machine}: install it there (machine_tools install relay), then load its extension in Chrome there.`
            : `The Chrome relay ${status.installed} is installed on ${status.machine}; its extension's folder there: ${status.extensionFolder} (Chrome: chrome://extensions, Developer mode, Load unpacked).`,
        !status.running
            ? "Its host is not running: browser_relay starts it."
            : `Its host runs (port ${status.port} on 127.0.0.1 there, since ${time(status.startedAt!)} UTC); the extension is ${status.extension?.stopped ? "stopped (the person pressed Stop)" : status.extension?.connected ? `connected (${status.extension.browser ?? "Chrome"})` : "not connected"}.`,
        ...(status.running && profiles.length > 0 ? [`Chrome profiles connected (${profiles.length}):`, ...profiles.map((each) => `- ${profileLine(each)}`)] : []),
        status.session === null ? "No session uses it." : `Session ${status.session} uses it${status.profile === undefined ? "" : `, in the profile "${status.profile}"`}.`,
        ...(status.audit === undefined || status.audit.length === 0
            ? []
            : [
                  "Newest commands (UTC time, who, profile, tab, method):",
                  ...status.audit.map((each) => `${time(each.at)} ${each.who} ${each.profile === undefined ? "" : `"${each.profile}" `}${each.tab || "browser"} ${each.method}${each.refused === undefined ? "" : ` (refused: ${each.refused})`}`),
              ]),
    ].join("\n");
}

/** What the relay needs of the machine: start its host there, open a port of it here, and its desktop (Open folder). */
export type RelayAccess = {
    name: string;
    home: string;
    windows: boolean;
    /** Run a command there, its output as it comes; `stop` ends it, `ended` says how it ended. */
    launch(command: string, onOutput: (text: string) => void): { ended: Promise<{ code: number; out: string }>; stop(): void };
    run(script: string, timeoutSeconds: number): Promise<{ code: number; out: string }>;
    writeFile(path: string, bytes: Uint8Array): Promise<void>;
    forward(port: number): Promise<{ port: number; close(): void }>;
};

/** The folder of the extension on the machine (`RELAY_TOOL.script.with`), under its home. */
export const extensionFolder = (home: string, version: string) => `${home}/${TOOLS_DIR}/relay/${version}/extension`;

/** The command that starts the host there: the tool's wrapper, or why it cannot (not installed). */
export function launchCommand(): string {
    return [`R="$HOME/${TOOLS_BIN}/${RELAY_COMMAND}"`, 'if [ ! -x "$R" ]; then echo "norelay" >&2; exit 9; fi', 'exec "$R"'].join("\n");
}

/** The first line the host prints: `{port, token}`, or undefined while it has not. */
export function hostSaid(out: string): { port: number; token: string } | undefined {
    for (const line of out.split("\n")) {
        const text = line.trim();

        if (!text.startsWith("{")) {
            continue;
        }

        try {
            const said = JSON.parse(text) as { port?: unknown; token?: unknown };

            if (typeof said.port === "number" && Number.isInteger(said.port) && typeof said.token === "string" && /^[0-9a-f]{64}$/.test(said.token)) {
                return { port: said.port, token: said.token };
            }
        } catch {
            // Not its line.
        }
    }

    return undefined;
}

/**
 * The script that opens the extension's folder in the machine's file manager, in its desktop (Settings › Machines ›
 * Chrome relay, Open folder): Windows through a one-shot scheduled task in the signed-in desktop session (sshd's commands
 * run in session 0, which has no screen; exit 21 when nobody is signed in), Linux with xdg-open after the desktop setup
 * line, macOS with open.
 */
export function openFolderScript(path: string, platform: string, prepare = ""): string {
    if (/[\0\r\n'"]/.test(path)) {
        throw new Error("The folder's path has a character the script cannot carry.");
    }

    if (platform === "windows") {
        const ps = [
            "$ErrorActionPreference = 'Stop'",
            "$desks = @(Get-CimInstance Win32_Process -Filter \"Name='explorer.exe'\" | Where-Object { $_.SessionId -gt 0 -and (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User -eq $env:USERNAME })",
            "if ($desks.Count -eq 0) { exit 21 }",
            "$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name",
            `$action = New-ScheduledTaskAction -Execute 'explorer.exe' -Argument '"${path.replace(/\//g, "\\")}"'`,
            "$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited",
            "Register-ScheduledTask -TaskName 'pi-phone relay folder' -Description 'pi-phone: opens the Chrome relay extension folder, once; removed right after.' -Action $action -Principal $principal -Force | Out-Null",
            "try { Start-ScheduledTask -TaskName 'pi-phone relay folder'; Start-Sleep -Seconds 2 } finally { Unregister-ScheduledTask -TaskName 'pi-phone relay folder' -Confirm:$false -ErrorAction SilentlyContinue }",
        ].join("\n");

        return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodePowerShell(ps)}`;
    }

    if (platform === "darwin") {
        return `open '${path}'`;
    }

    return [
        ...(prepare.trim() === "" ? [] : [prepare.trim()]),
        'if [ -z "$DISPLAY" ] && [ -z "$WAYLAND_DISPLAY" ]; then echo "nodisplay" >&2; exit 7; fi',
        'if ! command -v xdg-open >/dev/null 2>&1; then echo "noxdg" >&2; exit 8; fi',
        `nohup xdg-open '${path}' >/dev/null 2>&1 &`,
        "echo opened",
    ].join("\n");
}

/**
 * The relay host on one machine, while pi-phone holds it: started over ssh, its port forwarded here, and pi-phone's
 * connection to it (a `Cdp`, the browser's). Stopping it (or the connection closing) ends the host there.
 */
export class RelayHost {
    readonly machine: string;
    readonly cdp: Cdp;
    readonly port: number;
    readonly startedAt = Date.now();
    readonly #forward: { port: number; close(): void };
    readonly #process: { stop(): void };
    readonly #audit: AuditEntry[] = [];
    /** Page sessions → the tab (target id) they are of: the audit's tab. */
    readonly #tabs = new Map<string, string>();
    readonly #waiting = new Set<() => void>();
    readonly #log: (line: string) => void;
    extension: ExtensionState = { connected: false, stopped: false };
    /** The host's version there (`Relay.status`): several profiles from `PROFILES_SINCE`. */
    version = "";
    /** Who drives it now, for the audit ("session 12"). */
    who = "pi-phone";
    /** The Chrome profile it uses (`select`), for the audit. */
    profile: { id: string; label: string } | undefined;
    /** Called once when it ended (stopped, or its connection closed). */
    onEnd: (() => void) | undefined;
    /** Resolves when its process there has exited (its port free again), or 5 seconds after it was told to stop. */
    exited: Promise<void> = Promise.resolve();
    #ended = false;

    private constructor(machine: string, cdp: Cdp, port: number, forward: { port: number; close(): void }, process: { stop(): void }, log: (line: string) => void) {
        this.machine = machine;
        this.cdp = cdp;
        this.port = port;
        this.#forward = forward;
        this.#process = process;
        this.#log = log;
        cdp.audit = (method, sessionId, refused) => {
            this.#audit.push({
                at: Date.now(),
                who: this.who,
                ...(this.profile === undefined ? {} : { profile: this.profile.label }),
                tab: sessionId === undefined ? "" : (this.#tabs.get(sessionId) ?? "a frame"),
                method,
                ...(refused === undefined ? {} : { refused }),
            });
            this.#audit.splice(0, Math.max(0, this.#audit.length - AUDIT_MAX));

            if (refused !== undefined) {
                log(`relay on ${machine}: ${this.who}${this.profile === undefined ? "" : ` (profile ${this.profile.label})`} sent ${method}, refused (${refused})`);
            }
        };
        cdp.on("Relay.extension", (params) => {
            this.extension = params as ExtensionState;

            // The profile it uses renamed in its popup: the audit names it so from now on.
            const used = this.extension.profiles?.find((each) => each.profile === this.profile?.id);

            if (this.profile !== undefined && used !== undefined) {
                this.profile = { id: used.profile, label: used.label };
            }

            for (const each of [...this.#waiting]) {
                each();
            }
        });
        cdp.onClose = () => this.#end("its connection closed");
    }

    /**
     * Start the host on a machine (`access`), read its port and token, forward the port here and connect: the host, its
     * extension's state read once. Rejects with why (not installed, the port taken there, no answer).
     */
    static async start(access: RelayAccess, log: (line: string) => void): Promise<RelayHost> {
        let out = "";
        let said: { port: number; token: string } | undefined;
        let heard: () => void = () => {};
        const process = access.launch(launchCommand(), (text) => {
            out += text;
            said ??= hostSaid(out);

            if (said !== undefined) {
                heard();
            }
        });
        const ended = process.ended.then((result) => ({ ...result, out: out || result.out }));

        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                process.stop();
                reject(new Error(`The relay host on ${access.name} said no port within ${START_MS / 1000} seconds.`));
            }, START_MS);

            heard = () => {
                clearTimeout(timer);
                resolve();
            };

            if (said !== undefined) {
                heard();
            }

            void ended.then(({ code, out: all }) => {
                clearTimeout(timer);

                if (said === undefined) {
                    reject(
                        new Error(
                            /norelay/.test(all)
                                ? `The Chrome relay is not installed on ${access.name}: install it there (Settings › Machines › Install tools, Chrome relay; or machine_tools install relay).`
                                : `The relay host on ${access.name} ended (exit ${code}): ${all.trim().split("\n").slice(-3).join(" ") || "it said nothing"}`,
                        ),
                    );
                }
            });
        });

        const { port, token } = said!;
        let forward: { port: number; close(): void };

        try {
            forward = await access.forward(port);
        } catch (error) {
            process.stop();

            throw error;
        }

        let cdp: Cdp;

        try {
            cdp = await Cdp.connect({ url: `ws://127.0.0.1:${forward.port}/pi?token=${token}` });
        } catch (error) {
            forward.close();
            process.stop();

            throw new Error(`Could not connect to the relay host on ${access.name}: ${error instanceof Error ? error.message : String(error)}`);
        }

        const host = new RelayHost(access.name, cdp, port, forward, process, log);
        const status = await cdp.send<{ extension?: ExtensionState; version?: string }>("Relay.status").catch(() => ({ extension: undefined, version: undefined }));

        host.extension = status.extension ?? host.extension;
        host.version = status.version ?? "";
        host.exited = ended.then(() => {});
        void ended.then(({ code }) => host.#end(`its process ended (exit ${code})`));
        log(`relay on ${access.name}: started on port ${port} (127.0.0.1 there)`);

        return host;
    }

    get ended(): boolean {
        return this.#ended;
    }

    /** The audit, newest last: at most `limit`. */
    audit(limit = 50): AuditEntry[] {
        return this.#audit.slice(-limit);
    }

    /** A page session of a tab: its commands are noted with the tab. */
    track(sessionId: string | undefined, tab: string): void {
        if (sessionId !== undefined) {
            this.#tabs.set(sessionId, tab);
        }
    }

    /** Whether its host takes several Chrome profiles (1.1.0 and later). */
    get profilesKnown(): boolean {
        return versionAtLeast(this.version, PROFILES_SINCE);
    }

    /** Wait until `ready` says so (checked now and at each `Relay.extension`), or `ms` passed. */
    async waitFor(ready: () => boolean, ms: number): Promise<void> {
        if (ready()) {
            return;
        }

        await new Promise<void>((resolve) => {
            const check = () => ready() && done();
            const done = () => {
                clearTimeout(timer);
                this.#waiting.delete(check);
                resolve();
            };
            const timer = setTimeout(done, ms);

            this.#waiting.add(check);
        });
    }

    /**
     * Wait for the Chrome profiles pi-phone saw on this machine before (`expected`, their ids) to connect too, up to
     * `ms`: each profile's extension finds the host on its own time (every 2 seconds while its worker is awake, Chrome's
     * 30-second alarm otherwise). Then `settleMs` more, for one not seen before.
     */
    async profilesReady(expected: readonly string[], ms: number, settleMs = 0): Promise<ProfileState[]> {
        const connected = () => new Set((this.extension.profiles ?? []).map((each) => each.profile));

        await this.waitFor(() => expected.every((id) => connected().has(id)), ms);

        if (settleMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, settleMs));
        }

        return this.extension.profiles ?? [];
    }

    /** Every Chrome profile connected now, with its tab in front (`Relay.profiles`). */
    async profiles(): Promise<ProfileChoice[]> {
        return (await this.cdp.send<{ profiles: ProfileChoice[] }>("Relay.profiles")).profiles;
    }

    /** Use one Chrome profile from now on: pi-phone's commands go to its extension (`Relay.select`). */
    async select(profile: ProfileState): Promise<void> {
        await this.cdp.send("Relay.select", { profile: profile.profile });
        this.profile = { id: profile.profile, label: profile.label };
    }

    /** Resolves once the extension is connected (now or within `ms`); rejects with what to do when it is not. */
    async extensionReady(ms = EXTENSION_WAIT_MS): Promise<ExtensionState> {
        await this.waitFor(() => this.extension.connected, ms);

        if (this.extension.stopped) {
            throw new Error(`The person pressed Stop in pi-phone's relay in Chrome on ${this.machine}: Resume is in its popup there.`);
        }

        if (!this.extension.connected) {
            throw new Error(
                `pi-phone's Chrome extension did not connect from Chrome on ${this.machine} within ${Math.round(ms / 1000)} seconds: load it there once (Settings › Machines › ${this.machine} › Chrome relay: chrome://extensions, Developer mode, Load unpacked, its folder), and keep Chrome open.`,
            );
        }

        return this.extension;
    }

    stop(why = "stopped"): void {
        this.#end(why);
    }

    #end(why: string): void {
        if (this.#ended) {
            return;
        }

        this.#ended = true;
        this.cdp.close();
        this.#forward.close();
        this.#process.stop();
        this.#log(`relay on ${this.machine}: ended (${why})`);
        this.onEnd?.();
    }
}

/**
 * Pi's browser in the person's Chrome through the relay: `AttachedEngine` (their window, identity and flags kept), with
 * the relay's rules. Its page sessions are noted for the audit; site permissions stay the person's (Chrome gives the
 * extension no `Browser.setPermission`); letting go gives every tab back to the person (`Relay.release`, their
 * debuggers detached) and leaves the host for its owner to stop.
 */
export class RelayEngine extends AttachedEngine {
    override readonly grantsPermissions = false;
    readonly #host: RelayHost;
    readonly #owners: AttachedOptions["owners"];
    readonly #ownerKey: string;

    constructor(options: AttachedOptions, host: RelayHost) {
        super(options);
        this.#host = host;
        this.#owners = options.owners;
        this.#ownerKey = options.ownerKey;
    }

    override async connect(id: string): Promise<Cdp> {
        const session = await super.connect(id);

        this.#host.track(session.sessionId, id);

        return session;
    }

    /** Let go: the person's tabs are theirs again, Pi's sessions end there; the host stays (its owner stops it). */
    override release(): void {
        this.#owners.keepOnly(this.#ownerKey, []);

        if (!this.#host.ended) {
            void this.#host.cdp.send("Relay.release").catch(() => {});
        }
    }
}
