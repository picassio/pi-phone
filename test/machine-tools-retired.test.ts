// Computer use (ocu) is retired (PP-694): computer control runs on the computer-use driver everywhere, so ocu is no
// longer offered, installed, updated, or said in the environment section; machine_tools remove still takes it off a
// machine (its wrappers and folder, and on Windows pi-phone's old computer-control task, its bridge and its folder).
// And which ticked tools a machine just connected installs (`toolsToInstall`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { outdatedTools, RETIRED_TOOLS, removeScript, type ToolStatus, TOOLS, toolsNote, toolsToInstall } from "../src/server/machine-tools.ts";

const OCU = RETIRED_TOOLS.find((tool) => tool.id === "ocu")!;
/** The PowerShell inside a script's -EncodedCommand. */
const powershell = (script: string) => Buffer.from(/-EncodedCommand (\S+)/.exec(script)![1]!, "base64").toString("utf16le");

test("ocu is no tool pi-phone offers, installs, updates or tells sessions about; it is retired, to be removed", () => {
    assert.equal(TOOLS.some((tool) => tool.id === "ocu"), false);
    assert.deepEqual(Object.keys(OCU.assets), []);
    assert.deepEqual(outdatedTools({ remote: { platform: "linux", arch: "x64", home: "/home/me" }, tools: { ocu: "1.1.2-pp.3" } }), []);
    // A machine's record may still name it until its tools are read again: the environment section leaves it out.
    assert.equal(toolsNote({ ocu: "1.1.2-pp.3", rg: "15.2.0" }), "pi-phone installed these tools there, first on bash's PATH (~/.pi/mobile/tools/bin): rg 15.2.0.");
    assert.equal(toolsNote({ ocu: "1.1.2-pp.3" }), undefined);
});

test("its removal takes its wrapper and folder, and on Windows pi-phone's old task, bridge and folder; only those", () => {
    const script = removeScript(OCU);

    assert.match(script, /for c in 'ocu'; do\n {2}if \[ -f "\$T\/bin\/\$c" \] && grep -q '\^# pi-phone-tool ocu ' "\$T\/bin\/\$c"; then rm -f "\$T\/bin\/\$c"; fi\ndone\nrm -rf "\$T\/ocu"\n/);
    assert.match(script, /if command -v powershell\.exe >\/dev\/null 2>&1 && command -v cygpath >\/dev\/null 2>&1; then PI_COMPUTER="\$\(cygpath -w "\$HOME\/\.pi\/mobile\/computer"\)" powershell\.exe /);
    assert.match(script, /\necho 'ocu removed'$/);
    const ps = powershell(script);

    assert.match(ps, /if \(\$dir -notlike '\*\\\.pi\\mobile\\computer'\) \{ throw/);
    assert.match(ps, /Unregister-ScheduledTask -TaskName 'pi-phone ocu' -Confirm:\$false/);
    assert.match(ps, /\[string\]\$each\.CommandLine -like '\*\\\.pi\\mobile\\computer\\bridge\.ps1\*'/);
    assert.match(ps, /Remove-Item -LiteralPath \$dir -Recurse -Force/);
    // No `$_`: Git Bash through pi-env's daemon would not rewrite it, but the owner's machine_run would (wiki).
    assert.doesNotMatch(ps, /\$_/);
});

test("a machine just connected installs the ticked tools it offers; an id that is no tool is refused", () => {
    const status = (id: string, offered: boolean): ToolStatus => ({ id, name: id, version: "1", description: "", size: "", desktop: false, optIn: false, supported: true, offered });
    const statuses = [status("officecli", true), status("rg", false), status("fd", true), status("cu-driver", true)];

    assert.deepEqual(toolsToInstall(statuses, ["cu-driver", "rg", "officecli"]), ["officecli", "cu-driver"]);
    assert.deepEqual(toolsToInstall(statuses, []), []);
    assert.throws(() => toolsToInstall(statuses, ["ocu", "nope"]), /No tool ocu/);
});
