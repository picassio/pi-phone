// The computer-use driver as a machine tool (PP-690): our fork's releases of badlogic's drivers, pinned by tag and sha256
// per OS, not ticked by default; a wrapper that checks the sha256 before every start (on Windows a PowerShell that holds
// the file open while it starts it); the install's last step wants the driver's hello at its version. The scripts run
// here for real against a stand-in driver (a file:// download): what installs, starts, refuses a changed file, and what
// a wrong hello says. Checked by hand on tualh-laptop (Windows 11, 2026-12-27): the Windows install script, run into a
// temporary HOME, downloaded and checked driver-windows-v2-pp.1, and its hello came through the PowerShell in 1.8 s;
// no task or process stayed. The Linux build (driver-linux-v1, PP-693) checked by hand on tuanlh-sandbox-01 (Ubuntu 24.04,
// ocu's Xvfb desktop, 2026-12-29): started over SSH it found the desktop by itself, and read, typed and pictured windows.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CU_DRIVER_TOOL, cuDriverStart, installScript, removeScript, type ToolSpec, TOOLS, toolOffer, wrapperOf } from "../src/server/machine-tools.ts";

const RELEASES = "https://github.com/picassio/pi-roam-computer-use/releases/download";

test("cu-driver: the fork's driver-windows-v2-pp.1, driver-v7-pp.1 and driver-linux-v1 releases, pinned by their sha256, opt-in, checked at every start", () => {
    assert.ok(TOOLS.includes(CU_DRIVER_TOOL));
    assert.equal(CU_DRIVER_TOOL.id, "cu-driver");
    assert.equal(CU_DRIVER_TOOL.command, "cu-driver");
    assert.equal(CU_DRIVER_TOOL.version, "pp.2");
    // The Linux driver needs a desktop session, as the lists say.
    assert.equal(CU_DRIVER_TOOL.desktop, true);
    assert.equal(CU_DRIVER_TOOL.pinnedStart, true);
    assert.equal(CU_DRIVER_TOOL.hello, true);
    assert.equal(toolOffer(CU_DRIVER_TOOL).optIn, true);
    assert.deepEqual(Object.keys(CU_DRIVER_TOOL.assets).sort(), ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "windows-arm64", "windows-x64"]);

    for (const [target, asset] of Object.entries(CU_DRIVER_TOOL.assets)) {
        assert.match(asset!.sha256, /^[0-9a-f]{64}$/, target);
        assert.equal(asset!.member, undefined, target);

        if (target.startsWith("windows")) {
            assert.equal(asset!.url, `${RELEASES}/driver-windows-v2-pp.1/computer-use-driver-windows.exe`);
            assert.equal(asset!.says, "driver-windows-v2-pp.1");
        } else if (target.startsWith("linux")) {
            assert.equal(asset!.url, `${RELEASES}/driver-linux-v1/computer-use-driver-${target}`);
            assert.equal(asset!.says, "driver-linux-v1");
        } else {
            assert.equal(asset!.url, `${RELEASES}/driver-v7-pp.1/computer-use-driver-macos`);
            assert.equal(asset!.says, "driver-v7-pp.1");
        }
    }

    assert.equal(CU_DRIVER_TOOL.assets["windows-x64"]!.sha256, CU_DRIVER_TOOL.assets["windows-arm64"]!.sha256);
    assert.equal(CU_DRIVER_TOOL.assets["darwin-arm64"]!.sha256, CU_DRIVER_TOOL.assets["darwin-x64"]!.sha256);
});

test("on Windows the wrapper is a PowerShell that opens the driver for reading only, checks its sha256, starts it and closes the file", () => {
    const asset = CU_DRIVER_TOOL.assets["windows-x64"]!;
    const script = installScript(CU_DRIVER_TOOL, asset, "C:/Users/me", true);

    assert.match(script, /fetch 'https:\/\/github\.com\/picassio\/pi-roam-computer-use\/releases\/download\/driver-windows-v2-pp\.1\/computer-use-driver-windows\.exe'/);
    assert.ok(script.includes(`if [ "$got" != '${asset.sha256}' ]`));
    assert.match(script, /cp "\$tmp\/download" "\$T\/cu-driver\/pp\.2"\/cu-driver\.exe/);
    assert.match(script, /export PI_PHONE_TOOL_ARGS="\$\*"/);

    const encoded = /exec powershell\.exe -NoLogo -NoProfile -NonInteractive -InputFormat None -EncodedCommand ([A-Za-z0-9+/=]+)\n/.exec(script)?.[1];

    assert.ok(encoded !== undefined, "an encoded command");
    const ps = Buffer.from(encoded, "base64").toString("utf16le");

    assert.ok(ps.includes("$path = 'C:/Users/me/.pi/mobile/tools/cu-driver/pp.2/cu-driver.exe'"));
    assert.ok(ps.includes("[IO.File]::Open($path, 'Open', 'Read', 'Read')"));
    assert.ok(ps.includes(`if ($hash -ne '${asset.sha256}')`));
    assert.match(ps, /exit 97 \}/);
    assert.match(ps, /Install it again in Settings > Machines > Install tools/);
    // The file stays open until the driver runs: closed after Start, before the wait.
    assert.ok(ps.indexOf("[Diagnostics.Process]::Start($start)") < ps.indexOf("$file.Close()"));
    assert.ok(ps.indexOf("$file.Close()") < ps.indexOf("$program.WaitForExit()"));
    assert.match(ps, /\$start\.UseShellExecute = \$false/);
    assert.match(ps, /\$start\.Arguments = \[string\]\$env:PI_PHONE_TOOL_ARGS/);
    // The last step: its hello, at the Windows driver's version, not --version (it knows no such argument).
    assert.ok(script.includes(`grep -Eq '"version": ?"driver-windows-v2-pp\\.1"'`));
    assert.doesNotMatch(script, /--version/);
});

test("a tool that starts checked takes no download it unpacks, and refuses a wrapper without a sha256", () => {
    const tool: ToolSpec = { ...CU_DRIVER_TOOL, assets: {} };
    const pinned = { url: "https://example.com/d", sha256: "a".repeat(64), says: "driver-v1" };

    assert.throws(() => installScript(tool, { ...pinned, url: "https://example.com/d.zip", member: "d" }, "/home/me"), /must be the program itself/);
    assert.throws(() => installScript(tool, { ...pinned, says: undefined }, "/home/me"), /must name the version it says/);
    assert.throws(() => wrapperOf(tool, "/x/d", "/home/me"), /needs the download's sha256/);
    assert.throws(() => wrapperOf(tool, "/x/d", "/home/me", [], { sha256: "nope", windows: false }), /needs the download's sha256/);
    assert.match(removeScript(CU_DRIVER_TOOL), /\^# pi-phone-tool cu-driver /);
});

test("the driver client's command: the checking PowerShell itself on Windows, sh with the wrapper elsewhere; refused where it is not installed at this version", () => {
    const laptop = { name: "laptop", remote: { platform: "windows" as const, arch: "x64" as const, home: "C:/Users/me" }, tools: { "cu-driver": "pp.2" } };
    const windows = cuDriverStart(laptop);

    assert.deepEqual(windows.slice(0, 7), ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-EncodedCommand"]);
    const ps = Buffer.from(windows[7]!, "base64").toString("utf16le");

    assert.ok(ps.includes("$path = 'C:/Users/me/.pi/mobile/tools/cu-driver/pp.2/cu-driver.exe'"));
    assert.ok(ps.includes(`if ($hash -ne '${CU_DRIVER_TOOL.assets["windows-x64"]!.sha256}')`));
    // The same command the wrapper runs.
    assert.ok(installScript(CU_DRIVER_TOOL, CU_DRIVER_TOOL.assets["windows-x64"]!, "C:/Users/me", true).includes(`exec ${windows.join(" ")}\n`));

    const mac = { name: "mac", remote: { platform: "darwin" as const, arch: "arm64" as const, home: "/Users/me" }, tools: { "cu-driver": "pp.2" } };

    assert.deepEqual(cuDriverStart(mac), ["/bin/sh", "/Users/me/.pi/mobile/tools/bin/cu-driver"]);
    const box = { name: "box", remote: { platform: "linux" as const, arch: "arm64" as const, home: "/home/me" }, tools: { "cu-driver": "pp.2" } };

    assert.deepEqual(cuDriverStart(box), ["/bin/sh", "/home/me/.pi/mobile/tools/bin/cu-driver"]);
    // A Linux desktop's setup line runs first in the same shell (PP-694); the wrapper is its $0, never quoted into it.
    assert.deepEqual(cuDriverStart(box, " . ~/tmp/ocu/env.sh "), ["/bin/sh", "-c", '. ~/tmp/ocu/env.sh\nexec /bin/sh "$0"', "/home/me/.pi/mobile/tools/bin/cu-driver"]);
    assert.deepEqual(cuDriverStart(box, "  "), ["/bin/sh", "/home/me/.pi/mobile/tools/bin/cu-driver"]);
    // Elsewhere it has none.
    assert.deepEqual(cuDriverStart(mac, "export DISPLAY=:1"), ["/bin/sh", "/Users/me/.pi/mobile/tools/bin/cu-driver"]);
    assert.throws(() => cuDriverStart({ ...laptop, tools: {} }), /^Error: Computer use driver is not installed on laptop: install it in Settings › Machines › laptop › Install tools \(or machine_tools\)\.$/);
    assert.throws(() => cuDriverStart({ ...laptop, tools: { "cu-driver": "pp.1" } }), /Computer use driver pp\.1 on laptop is not pp\.2: install it in Settings › Machines/);
    assert.throws(() => cuDriverStart({ name: "phone", remote: { platform: "android", arch: "arm64", home: "/data/me" }, tools: {} }), /has no build for phone \(android arm64\)/);
    assert.throws(() => cuDriverStart({ name: "new" }), /has no build for new \(not connected\)/);
});

/** A stand-in driver: a program that writes the protocol's hello frame (4 bytes of length, kind 1, id 0, JSON) and ends. */
function standIn(folder: string, version: string): { file: string; sha256: string } {
    const body = JSON.stringify({ pid: 1, protocol: 2, system: "macos", version });
    const head = [body.length + 5, 0, 0, 0, 1, 0, 0, 0, 0].map((byte) => `\\${byte.toString(8).padStart(3, "0")}`).join("");
    const file = join(folder, "driver");

    writeFileSync(file, `#!/bin/sh\nprintf '${head}%s' '${body}'\n`);
    chmodSync(file, 0o755);

    return { file, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
}

test("the install runs: downloaded and checked, its wrapper starts it, refuses it once the file changed, and the hello names its version", () => {
    const work = mkdtempSync(join(tmpdir(), "cu-driver-"));

    try {
        const home = join(work, "home");
        const driver = standIn(work, "driver-v7-pp.1");
        const asset = { url: `file://${driver.file}`, sha256: driver.sha256, says: "driver-v7-pp.1" };
        const env = { ...process.env, HOME: home, TMPDIR: work };
        const install = spawnSync("sh", ["-c", installScript(CU_DRIVER_TOOL, asset, home)], { env, encoding: "utf8" });

        assert.equal(install.status, 0, install.stderr);
        assert.equal(install.stdout.trim().split("\n").at(-1), '{"pid":1,"protocol":2,"system":"macos","version":"driver-v7-pp.1"}');

        const wrapper = join(home, ".pi/mobile/tools/bin/cu-driver");
        const started = spawnSync(wrapper, [], { env, encoding: "latin1" });

        assert.equal(started.status, 0, started.stderr);
        assert.match(started.stdout, /"protocol":2/);

        // What the user runs could change it: the wrapper starts nothing then.
        writeFileSync(join(home, ".pi/mobile/tools/cu-driver/pp.2/cu-driver"), "#!/bin/sh\necho changed\n");
        const changed = spawnSync(wrapper, [], { env, encoding: "utf8" });

        assert.equal(changed.status, 97);
        assert.equal(changed.stdout, "");
        assert.match(changed.stderr, /cu-driver: its file changed on this machine since it was installed: nothing was started\. Install it again in Settings > Machines > Install tools\./);

        // Another driver than the one pinned: the install fails, saying what it said.
        const other = standIn(work, "driver-v6");
        const wrong = spawnSync("sh", ["-c", installScript(CU_DRIVER_TOOL, { url: `file://${other.file}`, sha256: other.sha256, says: "driver-v7-pp.1" }, home)], { env, encoding: "utf8" });

        assert.equal(wrong.status, 6);
        assert.match(wrong.stderr, /cu-driver said \{.*"version":"driver-v6"\}, not version driver-v7-pp\.1: it is not the driver pinned\./);
        assert.match(wrong.stderr, /Failed while starting cu-driver for its hello/);

        // A download that is not the one pinned is never kept.
        const bad = spawnSync("sh", ["-c", installScript(CU_DRIVER_TOOL, { ...asset, sha256: "0".repeat(64) }, home)], { env, encoding: "utf8" });

        assert.equal(bad.status, 4);
        assert.match(bad.stderr, /nothing was installed/);
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
});
