/**
 * The window that says Pi is using a computer, with Stop (PP-692, PP-694), where the computer-use drivers have none of
 * their own. It runs as a program of its own by pi-env's daemon over the machine's connection, as the driver does: it
 * writes `ready` once it shows and `stop` when Stop is pressed, and it goes when its input ends (the session ended) or it
 * is ended.
 *
 * Linux: a small GTK 3 window through python3-gi, after the machine's desktop setup line (a virtual desktop's DISPLAY).
 *
 * Windows: a program started over SSH has no desktop, so a launcher asks the Task Scheduler to start the window in the
 * desktop of the user it runs as, once: a task with no trigger, run only while that user is signed in, with the user's
 * ordinary rights, deleted as soon as the window answered (the way badlogic's driver starts itself: no task stays). The window waits on a named pipe of a random name that only that user may open; the
 * launcher connects to it (it may run with an administrator's rights over SSH, and a stronger process may open a weaker
 * one's pipe, not the other way round) and passes its lines on. The window is pi-phone's small topmost Windows Forms one,
 * never taking the focus, titled "pi-phone", so the driver's lists show it as pi-phone's and Pi never acts in it.
 *
 * macOS (untested: no Mac of the owner's yet): osascript's dialog with a Stop button.
 */
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough, type Readable, Writable } from "node:stream";
import type { Connection } from "@earendil-works/pi-env";
import { encodePowerShell as encoded } from "../powershell.ts";
import { remoteProgram } from "./driver-client.ts";

/** The window's program, as a child process looks: a program by pi-env's daemon, or a stand-in in tests. */
export type SignProcess = {
    stdin: Writable;
    stdout: Readable;
    stderr: Readable;
    kill(signal?: NodeJS.Signals): boolean;
    once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
    once(event: "error", listener: (error: Error) => void): unknown;
};

/** A text as a single-quoted PowerShell string. */
const ps = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** The window itself (C#, as Windows PowerShell 5.1 compiles it): topmost, no task bar button, never activated. */
export const SIGN_FORM = String.raw`using System;
using System.Drawing;
using System.Windows.Forms;
public class PiPhoneSign : Form {
    public Button StopButton;
    public PiPhoneSign(string text) {
        Text = "pi-phone";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        BackColor = Color.FromArgb(30, 30, 46);
        Padding = new Padding(6);
        FlowLayoutPanel row = new FlowLayoutPanel();
        row.AutoSize = true;
        row.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        row.WrapContents = false;
        Label label = new Label();
        label.Text = text;
        label.AutoSize = true;
        label.ForeColor = Color.White;
        label.Margin = new Padding(4, 9, 10, 4);
        StopButton = new Button();
        StopButton.Text = "Stop";
        StopButton.AutoSize = true;
        StopButton.FlatStyle = FlatStyle.Flat;
        StopButton.ForeColor = Color.White;
        StopButton.BackColor = Color.FromArgb(180, 50, 60);
        row.Controls.Add(label);
        row.Controls.Add(StopButton);
        Controls.Add(row);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get {
            CreateParams p = base.CreateParams;
            p.ExStyle |= 0x08000000 | 0x00000080 | 0x00000008;
            return p;
        }
    }
    protected override void OnShown(EventArgs e) {
        Rectangle area = Screen.PrimaryScreen.WorkingArea;
        Location = new Point(area.Right - Width - 16, area.Top + 16);
        base.OnShown(e);
    }
}
`;

/** The script the task runs in the desktop: the pipe's end only the user may open, then the window, until the pipe closes. */
export function windowsSignScript(pipe: string, text: string): string {
    return [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
        `Add-Type -TypeDefinition ${ps(SIGN_FORM)} -ReferencedAssemblies System.Windows.Forms, System.Drawing`,
        "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
        "$security = New-Object System.IO.Pipes.PipeSecurity",
        "$security.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($me, 'ReadWrite', 'Allow')))",
        `$pipe = New-Object System.IO.Pipes.NamedPipeServerStream(${ps(pipe)}, 'InOut', 1, 'Byte', 'Asynchronous', 4096, 4096, $security)`,
        "$connected = $pipe.WaitForConnectionAsync()",
        "if (-not $connected.Wait(30000)) { exit 3 }",
        "function Send([string]$line) { $bytes = [System.Text.Encoding]::ASCII.GetBytes($line + [char]10); $pipe.Write($bytes, 0, $bytes.Length); $pipe.Flush() }",
        `$form = New-Object PiPhoneSign(${ps(text)})`,
        "$box = @{ buffer = (New-Object byte[] 64); read = $null }",
        "$box.read = $pipe.ReadAsync($box.buffer, 0, 64)",
        "$form.add_Shown({ try { Send 'ready' } catch { $form.Close() } })",
        "$form.StopButton.add_Click({ try { Send 'stop' } catch { }; $form.Close() })",
        "$timer = New-Object System.Windows.Forms.Timer",
        "$timer.Interval = 250",
        "$timer.add_Tick({ if ($box.read.IsCompleted) { if ($box.read.IsFaulted -or $box.read.IsCanceled -or $box.read.Result -le 0) { $form.Close() } else { $box.read = $pipe.ReadAsync($box.buffer, 0, 64) } } })",
        "$timer.Start()",
        "[System.Windows.Forms.Application]::Run($form)",
        "$timer.Stop()",
        "$pipe.Dispose()",
    ].join("\n");
}

/**
 * The launcher, run over SSH: the window's script in a file of the user's temp folder (a command line holds at most
 * 32,767 characters), the one-shot task that runs it in the desktop (in conhost's headless console, so no console window
 * flashes up), its pipe opened within 20 s, the task and the file deleted, then the window's lines to its output until
 * either end closes.
 */
export function windowsLauncherScript(pipe: string, text: string): string {
    return [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        `$name = ${ps(pipe)}`,
        "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent()",
        "$file = Join-Path $env:TEMP ($name + '.ps1')",
        `[System.IO.File]::WriteAllText($file, ${ps(windowsSignScript(pipe, text))}, [System.Text.Encoding]::ASCII)`,
        "$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ('--headless powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"' + $file + '\"')",
        "$principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive -RunLevel Limited",
        "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew",
        "$null = Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Force",
        "$pipe = New-Object System.IO.Pipes.NamedPipeClientStream('.', $name, 'InOut', 'Asynchronous')",
        "$shown = $false",
        "try {",
        "    Start-ScheduledTask -TaskName $name",
        "    try { $pipe.Connect(20000); $shown = $true } catch { }",
        "} finally {",
        "    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue",
        "    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue",
        "}",
        "if (-not $shown) { [Console]::Error.WriteLine('the window did not start in the signed-in desktop within 20 s: is someone signed in at the screen?'); exit 3 }",
        "$in = [Console]::OpenStandardInput()",
        "$out = [Console]::OpenStandardOutput()",
        "$a = New-Object byte[] 256",
        "$b = New-Object byte[] 256",
        "$fromIn = $in.ReadAsync($a, 0, 256)",
        "$fromSign = $pipe.ReadAsync($b, 0, 256)",
        "while ($true) {",
        "    $which = [System.Threading.Tasks.Task]::WaitAny([System.Threading.Tasks.Task[]]@($fromIn, $fromSign))",
        "    if ($which -eq 0) {",
        "        if ($fromIn.Result -le 0) { break }",
        "        $fromIn = $in.ReadAsync($a, 0, 256)",
        "    } else {",
        "        $n = $fromSign.Result",
        "        if ($n -le 0) { break }",
        "        $out.Write($b, 0, $n)",
        "        $out.Flush()",
        "        $fromSign = $pipe.ReadAsync($b, 0, 256)",
        "    }",
        "}",
        "$pipe.Dispose()",
    ].join("\n");
}

/** macOS: osascript's dialog, gone when the input ends; refused when it cannot show (it ends at once then). */
export const MACOS_SIGN = [
    "(",
    `  said=$(osascript -e 'on run argv' -e 'display dialog (item 1 of argv) with title "pi-phone" buttons {"Stop"} default button "Stop" giving up after 7200' -e 'end run' "$1" 2>&1)`,
    '  case "$said" in *"button returned:Stop"*"gave up:false"*) echo stop ;; *"gave up:true"*) ;; *) echo "$said" >&2 ;; esac',
    ") &",
    "dialog=$!",
    "sleep 1.5",
    'if ! kill -0 "$dialog" 2>/dev/null; then wait "$dialog"; echo "osascript could not show its dialog: is someone signed in at the screen?" >&2; exit 1; fi',
    "echo ready",
    "cat >/dev/null",
    'pkill -P "$dialog" 2>/dev/null',
    'kill "$dialog" 2>/dev/null',
].join("\n");

/**
 * A program started by pi-env's daemon behind `connection` (`argv`, no shell), as a child process looks: its input, its
 * output and errors as streams, kill, and `exit` once it ended (its code, when it gave one).
 */
export async function openProgram(connection: Connection, cwd: string, argv: readonly string[]): Promise<SignProcess> {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const events = new EventEmitter();
    const program = await remoteProgram(connection, { cwd, argv }, { onStdout: (bytes) => stdout.write(bytes), onStderr: (bytes) => stderr.write(bytes) });
    const stdin = new Writable({
        write(chunk: Buffer, _encoding, done) {
            program.write(chunk);
            done();
        },
        final(done) {
            program.closeInput();
            done();
        },
    });
    const ended = (code: number | null) => {
        stdout.end();
        stderr.end();
        events.emit("exit", code, null);
    };

    program.exited.then(
        (code) => ended(typeof code === "number" ? code : null),
        () => ended(null),
    );

    return {
        stdin,
        stdout,
        stderr,
        kill: () => {
            program.kill();

            return true;
        },
        once: (event: "exit" | "error", listener: ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void)) => events.once(event, listener),
    };
}

/**
 * Linux: a small GTK 3 window (python3-gi), always on top, never taking the focus, with Stop. It prints `ready` once it
 * shows and `stop` when Stop is pressed; it goes when its input closes (the session ended). Its name is pi-phone's, so
 * the driver's lists show it as pi-phone's and Pi never acts in it.
 */
export const LINUX_SIGN = String.raw`import sys, gi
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
 * How a machine of `platform` shows the window saying `text`: the program and its arguments (no shell between). On Linux
 * the machine's desktop setup line (`prepare`, Menu › Computer control) runs first, as before the driver.
 */
export function signCommand(platform: "windows" | "darwin" | "linux", text: string, prepare = ""): string[] {
    if (platform === "darwin") {
        return ["/bin/sh", "-c", MACOS_SIGN, "pi-phone-sign", text];
    }

    if (platform === "linux") {
        return ["/bin/sh", "-c", `${prepare === "" ? "" : `${prepare}\n`}exec python3 -c "$0" "$1"`, LINUX_SIGN, text];
    }

    const pipe = `pi-phone-sign-${randomBytes(12).toString("hex")}`;

    // -InputFormat None: PowerShell leaves its input to the script, which reads it for its end.
    return ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded(windowsLauncherScript(pipe, text))];
}
