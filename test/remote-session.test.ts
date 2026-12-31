// A session on a machine: its tools run there through pi-env's daemon, over the test sshd of machines.test.ts's kind;
// the prompt says so; the Files panel says it is not available there yet.
import {
    type App,
    cleanUp,
    context,
    lastText,
    modelTexts,
    openApp,
    owner,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { home, root } from "./helpers.ts";
import { APP_ROOT } from "../src/server/config.ts";
import { BetterDoc } from "../src/server/better.ts";

const sshdPath = ["/usr/sbin/sshd", join(process.env.PREFIX ?? "/usr", "bin", "sshd")].find((path) => existsSync(path));
const skip = sshdPath === undefined ? "no sshd on this machine" : false;

let told = "";
/** Asks the scripted model answers with one tool call, set by the tests. */
const calls: Record<string, [string, Record<string, unknown>]> = {};
/** Asks answered with several tool calls in one answer (a batch). */
const batches: Record<string, [string, Record<string, unknown>][]> = {};
let preamble = "";
let skillsTold = "";

const route: FauxResponseStep = (request) => {
    const messages = (request as { messages: { role: string; sections?: Record<string, string | null> }[] }).messages;

    for (const message of messages) {
        if (message.role === "system" && message.sections?.environment) {
            told = message.sections.environment;
        }

        if (message.role === "system" && message.sections?.preamble) {
            preamble = message.sections.preamble;
        }

        if (message.role === "system" && message.sections && "skills" in message.sections) {
            skillsTold = message.sections.skills ?? "";
        }
    }

    const { role, text } = lastText(request as never);

    // /better's helper (PP-506) looks where it runs, then puts what it saw in its rewrite.
    if (JSON.stringify(messages).includes("## Prompt to deepen")) {
        return role === "toolResult"
            ? fauxAssistantMessage([fauxText(`(1) Look.\n<improved-prompt>\nRead in ${text.trim()}\n</improved-prompt>`)])
            : fauxAssistantMessage([fauxToolCall("bash", { command: "pwd; echo marker-$HOME" })], { stopReason: "toolUse" });
    }

    // The last message may be a system one (a section that changed, such as the secrets'): the ask is the last non-system one.
    const asked = lastText({ messages: messages.filter((message) => message.role !== "system") } as never);

    for (const [ask, batch] of Object.entries(batches)) {
        if (asked.role === "user" && asked.text.endsWith(ask)) {
            return fauxAssistantMessage(
                batch.map(([tool, args]) => fauxToolCall(tool, args as never)),
                { stopReason: "toolUse" },
            );
        }
    }

    for (const [ask, [tool, args]] of Object.entries(calls)) {
        // With guests (an earlier test adds one), a message comes as "[from: Owner] …".
        if (asked.role === "user" && asked.text.endsWith(ask)) {
            return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
        }
    }

    // PP-441: Pi reads html-plan where its skills section says it is.
    if (asked.role === "user" && asked.text.endsWith("read the html-plan skill")) {
        const path = /<location>([^<]*\/html-plan\/SKILL\.md)<\/location>/.exec(skillsTold)?.[1] ?? "html-plan is not listed";

        return fauxAssistantMessage([fauxToolCall("read", { path, limit: 4 })], { stopReason: "toolUse" });
    }

    if (role === "user" && text === "where are you") {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "pwd; echo marker-$HOME" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `saw: ${text.trim()}` : "ok")]);
};

let app: App;
let sshd: ChildProcess | undefined;
let machineId: string;
const remoteHome = join(root, "remote-home");

before(async () => {
    app = await openApp(scriptedModel(route));

    if (skip) {
        return;
    }

    const port = await new Promise<number>((resolve) => {
        const server = createServer();

        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as { port: number };

            server.close(() => resolve(port));
        });
    });
    const etc = join(root, "sshd");

    mkdirSync(etc, { recursive: true });
    mkdirSync(join(remoteHome, ".ssh"), { recursive: true, mode: 0o700 });
    mkdirSync(join(remoteHome, "project"), { recursive: true });
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(etc, "host_key")]);
    chmodSync(join(etc, "host_key"), 0o600);
    const key = await app.sshKeys.generate("test");

    writeFileSync(join(remoteHome, ".ssh", "authorized_keys"), `${key.publicKey}\n`, { mode: 0o600 });
    writeFileSync(
        join(etc, "sshd_config"),
        [
            `Port ${port}`,
            "ListenAddress 127.0.0.1",
            `HostKey ${join(etc, "host_key")}`,
            `AuthorizedKeysFile ${join(remoteHome, ".ssh", "authorized_keys")}`,
            "PasswordAuthentication no",
            "KbdInteractiveAuthentication no",
            "StrictModes no",
            "UsePAM no",
            `PidFile ${join(etc, "sshd.pid")}`,
            // The machine's home is a folder of the test's: what pi-phone puts there (pi-env, tools) never reaches the real one.
            `SetEnv HOME=${remoteHome}`,
            "LogLevel ERROR",
            // scp speaks SFTP: the server's sftp-server, where this system keeps it (Termux, Debian, Fedora).
            ...[join(process.env.PREFIX ?? "/usr", "libexec", "sftp-server"), "/usr/lib/openssh/sftp-server", "/usr/libexec/openssh/sftp-server"]
                .filter((path) => existsSync(path))
                .slice(0, 1)
                .map((path) => `Subsystem sftp ${path}`),
        ].join("\n") + "\n",
    );
    sshd = spawn(sshdPath!, ["-D", "-e", "-f", join(etc, "sshd_config")], { stdio: ["ignore", "ignore", "pipe"] });

    for (let tries = 0; tries < 50 && !existsSync(join(etc, "sshd.pid")); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const machine = app.machines.add({ name: "box", address: `${userInfo().username}@127.0.0.1:${port}`, keyId: key.id });
    const scanned = await app.machines.scan(machine.id);

    await app.machines.accept(machine.id, scanned.lines, scanned.fingerprints[0]);
    await app.machines.connect(machine.id);
    machineId = machine.id;
});

after(async () => {
    sshd?.kill();
    await app?.close();
    cleanUp();
});

test("a session on a machine runs its tools there, and the prompt says where", { skip }, async () => {
    const home = app.machines.get(machineId).remote!.home;
    // The machine's "project": a folder the sshd user can reach; on this test machine the same disk, but reached
    // through the daemon all the same.
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${join(remoteHome, "project")}` });

    assert.equal(app.cwdOf(id), `machine:${machineId}:${join(remoteHome, "project")}`);
    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });

    const { submissionId } = await app.commands.submit(id, owner(app), { text: "where are you", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    const texts = await modelTexts(app, id);

    assert.ok(texts.some((each) => each.includes(join(remoteHome, "project")) && each.includes("marker-")), texts.join("\n"));
    assert.match(told, /run on the machine "box"/);
    assert.match(told, new RegExp(`Working directory there: ${join(remoteHome, "project")}`));
    assert.doesNotMatch(told, /Platform: /);
    // Where it works, and that pi-phone's features work there too: not the phone's Termux.
    assert.match(preamble, /This session works on the owner's machine "box"/);
    assert.match(preamble, /the wiki \(the phone's, one for all sessions\), secrets/);
    assert.doesNotMatch(preamble, /Termux/);
    void home;
});

test("/better's helper in a session on a machine reads there, as the session does (PP-506)", { skip }, async () => {
    const project = join(remoteHome, "project");
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${project}` });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "hello there", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.better.start(id, owner(app), "where do you read");
    await until(async () => (await app.harness.snapshot(BetterDoc, id, context))?.last !== undefined, "the helper's result", 30_000);
    const last = (await app.harness.snapshot(BetterDoc, id, context))!.last!;

    assert.equal(last.ok, true, JSON.stringify(last));
    // The machine's folder and home, through the machine's daemon: not the phone's.
    assert.match(last.ok ? last.improved : "", new RegExp(`Read in ${project}\\s+marker-${remoteHome}`));
    assert.equal(app.cwdOf(last.helper as never), `machine:${machineId}:${project}`);
});

test("pi-phone's own skills in a session on a machine: copied there once, listed at their place, read there (PP-441)", { skip }, async () => {
    const copies = join(remoteHome, ".pi", "mobile", "skills");
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${join(remoteHome, "project")}` });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "read the html-plan skill", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    assert.match(skillsTold, /<name>html-plan<\/name>/, "plan mode names html-plan: it is listed");
    const key = app.machineSkillBundle().key;
    const planThere = join(copies, key, "html-plan", "SKILL.md");

    // Plan mode names html-plan: it is listed, at its place on the machine, never the phone's.
    assert.ok(skillsTold.includes(`<location>${planThere}</location>`), skillsTold.slice(0, 600));
    assert.match(skillsTold, /<name>ui-verify<\/name>/);
    assert.match(skillsTold, /<name>unslop<\/name>/, "Design & video's, while it is on");
    assert.doesNotMatch(skillsTold, new RegExp(APP_ROOT.replace(/[/.]/g, "\\$&")), "never the phone's paths");

    // Not those that work on the phone alone.
    for (const name of ["getting-started", "design-system", "brand-extract", "extension-builder"]) {
        assert.doesNotMatch(skillsTold, new RegExp(`<name>${name}</name>`), name);
    }

    // Pi's read, on the machine, finds it: the same file as the phone's.
    const said = (await modelTexts(app, id)).at(-1)!;

    assert.match(said, /saw: ---(\s|\\n)+name: html-plan/, said.slice(0, 300));
    assert.equal(readFileSync(planThere, "utf8"), readFileSync(join(APP_ROOT, "third_party", "effective-html", "skills", "html-plan", "SKILL.md"), "utf8"));
    // And the business-motion-film skill's scripts, which run on a machine.
    assert.ok(existsSync(join(copies, key, "business-motion-film", "scripts", "contact-sheet.sh")));

    // Another request copies nothing again.
    const mark = join(copies, key, ".done");
    const before = readdirSync(copies);

    // A copy made again would start from an empty folder: this file would go.
    writeFileSync(join(copies, key, "html-plan", "left.txt"), "");
    const again = await app.commands.submit(id, owner(app), { text: "read the html-plan skill", requestId: crypto.randomUUID() });

    await (await app.harness.submission(again.submissionId, context))!.wait(context);
    assert.deepEqual(readdirSync(copies), before);
    assert.ok(existsSync(mark));
    assert.ok(existsSync(join(copies, key, "html-plan", "left.txt")), "not copied again while the app runs");

    // Design & video off: its skills are not listed, and their copy has its own key.
    await app.setExtensionEnabled(owner(app), "design.ts", false);

    try {
        const off = await app.commands.submit(id, owner(app), { text: "read the html-plan skill", requestId: crypto.randomUUID() });

        await (await app.harness.submission(off.submissionId, context))!.wait(context);
        assert.doesNotMatch(skillsTold, /<name>unslop<\/name>/);
        assert.match(skillsTold, /<name>html-plan<\/name>/);
        assert.notEqual(app.machineSkillBundle().key, key);
    } finally {
        await app.setExtensionEnabled(owner(app), "design.ts", true);
    }
});

test("a library skill pinned to a session on a machine: copied there with its files, listed at its place first, gone when unpinned (PP-466)", { skip }, async () => {
    const copies = join(remoteHome, ".pi", "mobile", "skills");
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${join(remoteHome, "project")}` });
    const me = owner(app);
    const ask = async (text: string) => {
        const { submissionId } = await app.commands.submit(id, me, { text, requestId: crypto.randomUUID() });

        await (await app.harness.submission(submissionId, context))!.wait(context);
    };

    await app.commands.configure(id, me, { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    app.librarySave(me, "skill", "lib-remote", { files: { "SKILL.md": "---\nname: lib-remote\ndescription: A library skill.\n---\nRun scripts/go.sh.\n", "scripts/go.sh": "echo go\n" } }, "");
    // One of the app's names too: the library's comes first there as on the phone.
    app.librarySave(me, "skill", "ui-verify", { files: { "SKILL.md": "---\nname: ui-verify\ndescription: The library's ui-verify.\n---\nSteps.\n" } }, "");
    await ask("before the pin");
    assert.doesNotMatch(skillsTold, /lib-remote/);

    app.librarySetPin(me, "skill", "lib-remote", "session", String(id), true);
    app.librarySetPin(me, "skill", "ui-verify", "session", String(id), true);
    await ask("after the pin");
    const at = /<location>([^<]*\/lib-remote\/SKILL\.md)<\/location>/.exec(skillsTold)?.[1];

    assert.ok(at !== undefined && at.startsWith(copies), skillsTold.slice(0, 600));
    assert.match(readFileSync(at, "utf8"), /name: lib-remote/);
    assert.equal(readFileSync(join(at, "..", "scripts", "go.sh"), "utf8"), "echo go\n", "its scripts, for bash there");
    assert.match(skillsTold, /<name>ui-verify<\/name>\s*<description>The library&apos;s ui-verify\.<\/description>/);
    assert.equal(skillsTold.match(/<name>ui-verify<\/name>/g)?.length, 1, "listed once");
    assert.doesNotMatch(skillsTold, new RegExp(app.library.root.replace(/[/.]/g, "\\$&")), "never the phone's paths");

    app.librarySetPin(me, "skill", "lib-remote", "session", String(id), false);
    app.librarySetPin(me, "skill", "ui-verify", "session", String(id), false);
    await ask("after the unpin");
    assert.doesNotMatch(skillsTold, /lib-remote/);
    app.libraryRemove(me, "skill", "lib-remote");
    app.libraryRemove(me, "skill", "ui-verify");
});

test("tools on a machine: offered, installed checked against their sha256, first on bash's PATH there; their skills in the prompt", { skip }, async () => {
    const { createServer: createHttp } = await import("node:http");
    const { createHash } = await import("node:crypto");
    const { MachineTools } = await import("../src/server/machine-tools.ts");
    const machine = app.machines.get(machineId);

    assert.equal(machine.remote!.home, remoteHome, "the test machine's home is the test's own folder");

    // A tool: a .tar.gz holding hello-1.0/hello, served here.
    const build = join(root, "tool-build");

    mkdirSync(join(build, "hello-1.0"), { recursive: true });
    writeFileSync(join(build, "hello-1.0", "hello"), '#!/bin/sh\necho "hello 1.0 skip=$HELLO_SKIP"\n');
    chmodSync(join(build, "hello-1.0", "hello"), 0o755);
    execFileSync("tar", ["-czf", join(build, "hello.tar.gz"), "-C", build, "hello-1.0"]);
    const archive = readFileSync(join(build, "hello.tar.gz"));
    const sha256 = createHash("sha256").update(archive).digest("hex");
    // A tool of two programs (PP-246, as ffmpeg and ffprobe), which needs hello: pair-1.0/one and pair-1.0/two.
    mkdirSync(join(build, "pair-1.0"), { recursive: true });
    writeFileSync(join(build, "pair-1.0", "one"), "#!/bin/sh\necho one 1.0\n");
    writeFileSync(join(build, "pair-1.0", "two"), "#!/bin/sh\necho two 1.0\n");
    execFileSync("tar", ["-czf", join(build, "pair.tar.gz"), "-C", build, "pair-1.0"]);
    const pairArchive = readFileSync(join(build, "pair.tar.gz"));
    // An npm app (as HyperFrames): a "Node" of its own whose npm-cli.js stands in for `npm ci` (it needs the lockfile the
    // app copied, and says how it was run), and whose app script says that.
    mkdirSync(join(build, "node-1.0", "bin"), { recursive: true });
    mkdirSync(join(build, "node-1.0", "lib", "node_modules", "npm", "bin"), { recursive: true });
    writeFileSync(
        join(build, "node-1.0", "bin", "node"),
        '#!/bin/sh\ncase "$1" in\n*npm-cli.js) shift; [ -f package.json ] && [ -f package-lock.json ] || exit 9; mkdir -p node_modules/app/bin; echo "npm $*" > node_modules/app/bin/ran;;\n*) echo "app $(cat "$(dirname "$1")/ran") browser=$APP_BROWSER";;\nesac\n',
    );
    chmodSync(join(build, "node-1.0", "bin", "node"), 0o755);
    writeFileSync(join(build, "node-1.0", "lib", "node_modules", "npm", "bin", "npm-cli.js"), "");
    execFileSync("tar", ["-czf", join(build, "node.tar.gz"), "-C", build, "node-1.0"]);
    const nodeArchive = readFileSync(join(build, "node.tar.gz"));
    const appDir = join(build, "app");

    mkdirSync(appDir);
    writeFileSync(join(appDir, "package.json"), '{"name":"app","private":true}\n');
    writeFileSync(join(appDir, "package-lock.json"), '{"name":"app","lockfileVersion":3}\n');
    const server = createHttp((request, response) =>
        response.end(request.url === "/pair.tar.gz" ? pairArchive : request.url === "/node.tar.gz" ? nodeArchive : archive),
    );

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/hello.tar.gz`;
    const skillsDir = join(build, "skills");

    mkdirSync(join(skillsDir, "hello"), { recursive: true });
    writeFileSync(join(skillsDir, "hello", "SKILL.md"), "---\nname: hello-skill\ndescription: Says hello, with the hello tool.\n---\n\n# hello\n");
    const asset = { url, sha256, member: "hello-1.0/hello" };
    const spec = (sum: string) => ({
        id: "hello",
        name: "Hello",
        command: "hello",
        version: "1.0",
        description: "A test tool",
        size: "tiny",
        env: { HELLO_SKIP: "1" },
        skills: skillsDir,
        assets: { "linux-x64": { ...asset, sha256: sum }, "linux-arm64": { ...asset, sha256: sum }, "android-arm64": { ...asset, sha256: sum }, "darwin-arm64": { ...asset, sha256: sum }, "darwin-x64": { ...asset, sha256: sum } },
    });
    // "sh" is everywhere: never offered, as the machine has its own.
    const own = { ...spec(sha256), id: "sh", name: "sh", command: "sh", onlyIfMissing: true };
    const tools = new MachineTools(app.places, (id) => app.machines.get(id), (id, found) => app.machines.setTools(id, found), app.jobs, [spec(sha256), own]);
    const toolsDir = join(remoteHome, ".pi", "mobile", "tools");

    try {
        const before = await tools.status(machineId);

        assert.deepEqual(before.map((each) => [each.id, each.offered, each.installed, each.own === undefined]), [["hello", true, undefined, true], ["sh", false, undefined, false]]);

        // A wrong sum keeps nothing.
        const wrong = new MachineTools(app.places, (id) => app.machines.get(id), () => {}, app.jobs, [spec("0".repeat(64))]);
        const refused = await wrong.install(machineId, ["hello"]);

        assert.equal(refused.results[0]!.ok, false);
        assert.match(refused.results[0]!.said, /sha256 is [0-9a-f]{64}, not 0{64}: nothing was installed/);
        assert.equal(existsSync(join(toolsDir, "bin", "hello")), false);

        const done = await tools.install(machineId, ["hello"]);

        assert.deepEqual(done.results, [{ id: "hello", ok: true, version: "1.0", said: "hello 1.0 skip=1" }]);
        assert.match(readFileSync(join(toolsDir, "bin", "hello"), "utf8"), /^#!\/bin\/sh\n# pi-phone-tool hello 1\.0\nexport HELLO_SKIP='1'\n/);
        assert.ok(existsSync(join(toolsDir, "hello", "1.0", "skills", "hello", "SKILL.md")), "its skills went with it");
        assert.equal(done.tools.find((each) => each.id === "hello")?.installed, "1.0");
        assert.deepEqual(app.machines.get(machineId).tools, { hello: "1.0" });
        await assert.rejects(tools.install(machineId, ["nope"]), /No tool "nope"/);

        // A session there: hello is first on bash's PATH, the prompt names it, and its skills are listed where they are.
        const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${join(remoteHome, "project")}` });

        await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
        calls["machine tools: say hello"] = ["bash", { command: "command -v hello; hello" }];
        const { submissionId } = await app.commands.submit(id, owner(app), { text: "machine tools: say hello", requestId: crypto.randomUUID() });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        const said = (await modelTexts(app, id)).at(-1)!;

        assert.match(said, new RegExp(`${join(toolsDir, "bin", "hello").replace(/[/.]/g, "\\$&")}`));
        assert.match(said, /hello 1\.0 skip=1/);
        assert.match(told, /pi-phone installed these tools there, first on bash's PATH \(~\/\.pi\/mobile\/tools\/bin\): hello 1\.0\./);
        // The prompt's skills come from the app's own tools: with OfficeCLI there, its skills, named at their place there.
        app.machines.setTools(machineId, { hello: "1.0", officecli: "1.0.157" });
        calls["machine tools: look again"] = ["bash", { command: "true" }];
        const again = await app.commands.submit(id, owner(app), { text: "machine tools: look again", requestId: crypto.randomUUID() });

        await (await app.harness.submission(again.submissionId, context))!.wait(context);
        assert.match(skillsTold, /<name>officecli-pptx<\/name>/);
        assert.ok(skillsTold.includes(join(toolsDir, "officecli", "1.0.157", "skills", "officecli", "SKILL.md")), skillsTold.slice(0, 400));
        assert.doesNotMatch(skillsTold, /third_party/, "never the phone's paths");
        assert.match(told, /officecli 1\.0\.157\. officecli never installs or updates itself/);

        // TLC (PP-316): bash has TLA2TOOLS and JAVA at its files where the machine has a build of it, and its statechart
        // skill is listed at its place there while Formal checks is on.
        const { TLC_TOOL } = await import("../src/server/machine-tools.ts");
        const tlcAsset = TLC_TOOL.assets[`${machine.remote!.platform}-${machine.remote!.arch}` as "linux-x64"];
        const tlcDir = join(toolsDir, "tlc", TLC_TOOL.version);

        app.machines.setTools(machineId, { hello: "1.0", tlc: TLC_TOOL.version });
        calls["machine tools: tlc"] = ["bash", { command: 'echo "tla=$TLA2TOOLS java=$JAVA"' }];
        const tlc = await app.commands.submit(id, owner(app), { text: "machine tools: tlc", requestId: crypto.randomUUID() });

        await (await app.harness.submission(tlc.submissionId, context))!.wait(context);
        const tlcSaid = (await modelTexts(app, id)).at(-1)!;

        assert.ok(tlcSaid.includes(tlcAsset === undefined ? "tla= java=" : `tla=${tlcDir}/tla2tools.jar java=${tlcDir}/files/${tlcAsset.member}`), tlcSaid);
        assert.ok(skillsTold.includes(join(tlcDir, "skills", "statechart", "SKILL.md")), skillsTold.slice(0, 400));
        assert.match(told, /TLC checks TLA\+ models there: bash has TLA2TOOLS/);
        await app.setExtensionEnabled(owner(app), "formal.ts", false);

        try {
            const off = await app.commands.submit(id, owner(app), { text: "machine tools: look again", requestId: crypto.randomUUID() });

            await (await app.harness.submission(off.submissionId, context))!.wait(context);
            assert.doesNotMatch(skillsTold, /<name>statechart<\/name>/, "Formal checks off: not listed");
        } finally {
            await app.setExtensionEnabled(owner(app), "formal.ts", true);
        }

        // A tool that needs another installs it first, unless it is there at its version; each program gets a wrapper.
        const pairAsset = {
            url: url.replace(/hello\.tar\.gz$/, "pair.tar.gz"),
            sha256: createHash("sha256").update(pairArchive).digest("hex"),
            member: "pair-1.0/one",
            more: [{ command: "two", member: "pair-1.0/two" }],
        };
        const pairSpec = {
            id: "pair",
            name: "Pair",
            command: "one",
            version: "1.0",
            description: "A test tool of two programs",
            size: "tiny",
            needs: ["hello"],
            assets: { "linux-x64": pairAsset, "linux-arm64": pairAsset, "android-arm64": pairAsset, "darwin-arm64": pairAsset, "darwin-x64": pairAsset },
        };

        rmSync(toolsDir, { recursive: true, force: true });
        const broken = new MachineTools(app.places, (id) => app.machines.get(id), () => {}, app.jobs, [spec("0".repeat(64)), pairSpec]);
        const unmet = await broken.install(machineId, ["pair"]);

        assert.deepEqual(unmet.results.map((each) => [each.id, each.ok]), [["hello", false], ["pair", false]]);
        assert.equal(unmet.results[1]!.said, "Pair needs hello, which did not install.");
        assert.equal(existsSync(join(toolsDir, "bin", "one")), false);

        const both = new MachineTools(app.places, (id) => app.machines.get(id), () => {}, app.jobs, [spec(sha256), pairSpec]);
        const paired = await both.install(machineId, ["pair"]);

        assert.deepEqual(paired.results.map((each) => [each.id, each.ok, each.said]), [["hello", true, "hello 1.0 skip=1"], ["pair", true, "one 1.0"]]);
        assert.equal(execFileSync(join(toolsDir, "bin", "two"), { encoding: "utf8" }), "two 1.0\n");
        assert.match(readFileSync(join(toolsDir, "bin", "two"), "utf8"), /^#!\/bin\/sh\n# pi-phone-tool pair 1\.0\n/);
        // hello is there at its version now: only pair again.
        assert.deepEqual((await both.install(machineId, ["pair"])).results.map((each) => each.id), ["pair"]);

        // An npm app: its package.json and lockfile copied to <version>/app/, then its own Node's npm runs ci there with
        // no install scripts; the wrapper runs the app's script with that Node, a needed tool's wrapper in its env.
        const nodeAsset = { url: url.replace(/hello\.tar\.gz$/, "node.tar.gz"), sha256: createHash("sha256").update(nodeArchive).digest("hex"), member: "node-1.0/bin/node" };
        const appSpec = {
            id: "app",
            name: "App",
            command: "app",
            version: "2.0",
            description: "A test npm app",
            size: "tiny",
            needs: ["hello"],
            envCommands: { APP_BROWSER: "hello" },
            npm: { dir: appDir, bin: "node_modules/app/bin/app.mjs" },
            whole: true,
            assets: { "linux-x64": nodeAsset, "linux-arm64": nodeAsset, "android-arm64": nodeAsset, "darwin-arm64": nodeAsset, "darwin-x64": nodeAsset },
        };
        const apps = new MachineTools(app.places, (id) => app.machines.get(id), () => {}, app.jobs, [spec(sha256), appSpec]);
        const installedApp = await apps.install(machineId, ["app"]);

        assert.deepEqual(installedApp.results.map((each) => [each.id, each.ok]), [["app", true]], "hello is there already");
        assert.match(installedApp.results[0]!.said, /^app npm ci --ignore-scripts --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error --cache \S+\/npm-cache browser=\S+\/\.pi\/mobile\/tools\/bin\/hello$/);
        assert.ok(existsSync(join(toolsDir, "app", "2.0", "app", "package-lock.json")), "the lockfile went first");
        assert.ok(existsSync(join(toolsDir, "app", "2.0", "files", "node-1.0", "bin", "node")), "its Node, unpacked whole");
    } finally {
        // Its asks go: the route matches the end of any later message.
        delete calls["machine tools: say hello"];
        delete calls["machine tools: look again"];
        delete calls["machine tools: tlc"];
        server.close();
        rmSync(toolsDir, { recursive: true, force: true });
        app.machines.setTools(machineId, {});
    }
});

test("each set-up machine's health: this one answers; one whose address answers nothing says why", { skip }, async () => {
    const health = await app.places.health(true);

    assert.equal(health[machineId]?.ok, true);
    assert.equal((await app.places.health()) === health, true, "kept a minute");

    // A machine set up at an address where nothing listens (the test machine's port + 1).
    const broken = app.machines.add({ name: "gone", address: `${userInfo().username}@127.0.0.1:1`, keyId: app.machines.get(machineId).keyId });
    const stored = app.machines.get(broken.id);

    Object.assign(stored, { remote: app.machines.get(machineId).remote });
    const again = await app.places.health(true);

    assert.equal(again[broken.id]?.ok, false);
    assert.match(again[broken.id]?.problem ?? "", /not reachable|refused|Connection/i);
    app.machines.remove(broken.id);
});

test("a folder that is not on the machine is refused by name; worktrees stay on the phone", { skip }, async () => {
    await assert.rejects(
        app.commands.createSession(owner(app), { cwd: `machine:${machineId}:/no/such/folder` }),
        /There is no folder \/no\/such\/folder on box/,
    );
    await assert.rejects(
        app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${remoteHome}`, worktree: true }),
        /worktree of its own is for folders on this phone/,
    );

    // A file is not a folder (PP-90); a link to a folder is one, as on the phone.
    writeFileSync(join(remoteHome, "a-file.txt"), "text\n");
    symlinkSync(join(remoteHome, "project"), join(remoteHome, "project-link"));
    await assert.rejects(app.places.checkDirectory(`machine:${machineId}:${join(remoteHome, "a-file.txt")}`, context), {
        status: 400,
        message: /a-file\.txt on box is a file, not a folder/,
    });
    await assert.rejects(app.places.checkDirectory(`machine:${machineId}:${join(remoteHome, "nothing-here")}`, context), {
        status: 404,
        message: /There is no folder .*nothing-here on box/,
    });
    assert.equal(
        await app.places.checkDirectory(`machine:${machineId}:${join(remoteHome, "project-link")}`, context),
        `machine:${machineId}:${join(remoteHome, "project-link")}`,
    );
});

test("a machine that does not answer is refused in seconds by the folder picker and a new session", { skip, timeout: 60_000 }, async () => {
    // Set up, at an address where nothing listens: before PP-91 the check waited on its connection for good.
    const gone = app.machines.add({ name: "silent", address: `${userInfo().username}@127.0.0.1:1`, keyId: app.machines.get(machineId).keyId });

    Object.assign(app.machines.get(gone.id), { hostKey: "SHA256:test (ED25519)", remote: app.machines.get(machineId).remote });

    try {
        const started = Date.now();

        await assert.rejects(app.places.checkDirectory(`machine:${gone.id}:${remoteHome}`, context, 3_000), {
            status: 502,
            message: /^silent does not answer: /,
        });
        assert.ok(Date.now() - started < 10_000, `refused in ${Date.now() - started} ms`);
    } finally {
        await app.machines.remove(gone.id);
    }
});

test("one batch [edit X, bash `head X`] on a machine: bash reads the edited text (PP-203)", { skip }, async () => {
    const file = join(remoteHome, "project", "batch-order.txt");

    writeFileSync(file, `first: old\n${"a line that is only there to make the file long\n".repeat(50_000)}`);

    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${join(remoteHome, "project")}` });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    batches["batch on the machine: edit, then read it"] = [
        ["edit", { path: file, edits: [{ oldText: "first: old", newText: "first: new" }] }],
        ["bash", { command: `head -c 10 ${file}` }],
    ];

    try {
        const { submissionId } = await app.commands.submit(id, owner(app), { text: "batch on the machine: edit, then read it", requestId: crypto.randomUUID() });

        await (await app.harness.submission(submissionId, context))!.wait(context);

        const texts = await modelTexts(app, id);

        assert.match(texts.findLast((each) => each.includes("first: "))!, /first: new/, texts.slice(-3).join("\n"));
    } finally {
        delete batches["batch on the machine: edit, then read it"];
    }
});

test("a session on the phone still works as before", async () => {
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    assert.equal(app.cwdOf(id), work);
});

test("Pi's sessions on a machine are listed from their headers, and one copied here continues in its folder there", { skip }, async () => {
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const project = join(remoteHome, "project");
    const manager = SessionManager.inMemory(project);

    manager.appendSessionInfo("Make the tests pass");
    manager.appendMessage({ role: "user", content: "Please make the tests pass.", timestamp: 1 });
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "On it." }], stopReason: "stop", timestamp: 2 } as never);
    const folder = join(remoteHome, ".pi", "agent", "sessions", "--project--");

    mkdirSync(folder, { recursive: true });
    writeFileSync(
        join(folder, "one.jsonl"),
        [manager.getHeader(), ...manager.getEntries()].map((entry) => JSON.stringify(entry)).join("\n") + "\n",
    );
    // The machine's home, as pi-env detected it, is where its sessions are looked for: on this test machine that is
    // this user's real home, so the file goes there too, under a folder of its own.
    const home = app.machines.get(machineId).remote!.home;
    const real = join(home, ".pi", "agent", "sessions", `--pi-phone-test-${process.pid}--`);

    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, "one.jsonl"), readFileSync(join(folder, "one.jsonl")));

    try {
        const { sessions } = await app.piSessions.listOnMachine(owner(app), machineId);
        const found = sessions.find((each) => each.path === join(real, "one.jsonl"));

        assert.ok(found, JSON.stringify(sessions.slice(0, 3)));
        assert.equal(found.title, "Please make the tests pass.");
        assert.equal(found.cwd, project);

        const imported = await app.piSessions.importFromMachine(owner(app), machineId, found.path);
        const preview = await app.piSessions.preview(owner(app), imported.path);

        assert.equal(preview.cwd, `machine:${machineId}:${project}`);
        assert.equal(preview.cwdExists, true);
        assert.deepEqual(preview.machine, { id: machineId, name: "box" });

        const { id } = await app.commands.continuePiSession(owner(app), imported.path, preview.cwd);

        assert.equal(app.cwdOf(id), `machine:${machineId}:${project}`);
    } finally {
        rmSync(real, { recursive: true, force: true });
    }
});

test("Claude Code's sessions on a machine are listed and converted where they are; one continues in its folder there", { skip }, async () => {
    const home = app.machines.get(machineId).remote!.home;
    // The project's folder: the machine's test project, and Claude Code's folder for it, named by its slug.
    const project = join(remoteHome, "project");
    const slug = project.replace(/[^a-zA-Z0-9]/g, "-");
    const folder = join(home, ".claude", "projects", slug);
    const path = join(folder, "5e55e5e5-0000-4000-8000-000000000001.jsonl");

    mkdirSync(folder, { recursive: true });
    writeFileSync(
        path,
        readFileSync(join(import.meta.dirname, "fixtures", "claude", "tools.jsonl"), "utf8").replaceAll("/srv/shop/apps/web", join(project, "apps", "web")),
    );
    const original = readFileSync(path);

    try {
        const { sessions } = await app.piSessions.listOnMachine(owner(app), machineId);
        const found = sessions.find((each) => each.path === path);

        assert.ok(found, JSON.stringify(sessions.slice(0, 3)));
        assert.equal(found.claudeCode, true);
        assert.equal(found.title, "Why does the cart total drift by a cent?");
        assert.equal(found.cwd, project);

        const imported = await app.piSessions.importFromMachine(owner(app), machineId, found.path);
        const preview = await app.piSessions.preview(owner(app), imported.path);

        assert.equal(preview.cwd, `machine:${machineId}:${project}`);
        assert.equal(preview.cwdExists, true);
        assert.equal(preview.claudeCode?.from, "all");
        assert.equal(preview.claudeCode?.messages, 7);

        const { id } = await app.commands.continuePiSession(owner(app), imported.path, preview.cwd);

        assert.equal(app.cwdOf(id), `machine:${machineId}:${project}`);
        assert.deepEqual(readFileSync(path), original, "the machine's file is only read");
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test("Files, the viewer, images, Changes, diffs, and undo work on the machine's folder", { skip }, async () => {
    const repo = join(remoteHome, "repo");
    const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });

    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "app.txt"), "one\ntwo\n");
    writeFileSync(join(repo, "README.md"), "hello\n");
    copyFileSync(join(APP_ROOT, "web", "icon-192.png"), join(repo, "icon.png"));
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "init");
    writeFileSync(join(repo, "src", "app.txt"), "one\nTWO\n");
    writeFileSync(join(repo, "new.txt"), "fresh\n");

    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${repo}` });
    const me = owner(app);

    const listing = await app.workspace.fileList(id, me);

    assert.deepEqual(listing.files, ["README.md", "icon.png", "new.txt", "src/app.txt"]);

    const viewed = await app.workspace.viewFile(id, me, "src/app.txt");

    assert.equal(viewed.kind, "text");
    assert.equal(viewed.path, join(repo, "src", "app.txt"));
    assert.equal((viewed as { text: string }).text, "one\nTWO\n");
    assert.equal((await app.workspace.viewFile(id, me, "src")).kind, "folder");
    // The Files panel names folders as places, its root the session's own: they open the same.
    const asPanel = await app.workspace.viewFile(id, me, `machine:${machineId}:${repo}`);

    assert.equal(asPanel.kind, "folder");
    assert.equal(asPanel.path, repo);
    assert.equal((await app.workspace.viewFile(id, me, `machine:${machineId}:${repo}/src/app.txt`)).path, join(repo, "src", "app.txt"));
    await assert.rejects(app.workspace.viewFile(id, me, `machine:another:${repo}`), /not on this session's machine/);
    await assert.rejects(app.workspace.viewFile(id, me, "missing.txt"), /missing.txt is not there/);

    const image = await app.workspace.remoteImage(me, id, "icon.png");

    assert.equal(image?.type, "image/png");

    const changes = await app.workspace.changes(id, me);

    assert.equal(changes.repo?.root, repo);
    assert.deepEqual(
        changes.files.map((file) => [file.path, file.kind, file.added, file.removed]).sort(),
        [
            ["new.txt", "new", 1, 0],
            ["src/app.txt", "modified", 1, 1],
        ],
    );
    assert.match(await app.workspace.changeDiff(id, me, "src/app.txt"), /-two\n\+TWO/);

    await app.workspace.revertChange(id, me, "src/app.txt");
    await app.workspace.revertChange(id, me, "new.txt");
    assert.equal(readFileSync(join(repo, "src", "app.txt"), "utf8"), "one\ntwo\n");
    assert.equal(existsSync(join(repo, "new.txt")), false);
    assert.deepEqual((await app.workspace.changes(id, me)).files, []);
});

test("an attachment to a session on a machine is copied there, and the message names its path there", { skip }, async () => {
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${join(remoteHome, "project")}` });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const uploads = app.workspace.uploadDirectory(id);

    mkdirSync(uploads, { recursive: true });
    const local = join(uploads, "abc-notes.txt");

    writeFileSync(local, "attached words\n");
    const home = app.machines.get(machineId).remote!.home;
    const there = join(home, ".pi", "mobile", "uploads", app.config.serverId, String(id), "abc-notes.txt");

    try {
        const { submissionId } = await app.commands.submit(id, owner(app), {
            text: "look at this",
            requestId: crypto.randomUUID(),
            attachments: [{ path: local, name: "notes.txt", mime: "text/plain", size: 15 }],
        });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        assert.equal(readFileSync(there, "utf8"), "attached words\n");
        const texts = await modelTexts(app, id);

        assert.ok(texts.some((each) => each.includes(there)), texts.join("\n"));
        assert.ok(!texts.some((each) => each.includes(local)), "the phone's path is not in the message");
        assert.match(told, /copied to ~\/.pi\/mobile\/uploads on that machine/);
    } finally {
        rmSync(join(home, ".pi", "mobile", "uploads", app.config.serverId, String(id)), { recursive: true, force: true });
    }
});

test("attachments on a machine: per server, copied whole, never over another; an invited person sees them, and nothing a link leads to", { skip }, async () => {
    const project = join(remoteHome, "project");
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${project}` });
    const home = app.machines.get(machineId).remote!.home;
    // This server's own folder there, so another pi-phone's session of the same number never meets these (PP-98).
    const folder = join(home, ".pi", "mobile", "uploads", app.config.serverId, String(id));
    const uploads = app.workspace.uploadDirectory(id);
    const local = join(uploads, "k2-pic.png");
    const outside = join(remoteHome, "outside");

    assert.match(app.config.serverId, /^[0-9a-f]{16}$/);
    mkdirSync(uploads, { recursive: true });
    copyFileSync(join(APP_ROOT, "web", "icon-192.png"), local);
    let guestId: string | undefined;

    try {
        const placed = await app.workspace.placeUploads(id, [local]);

        assert.deepEqual(placed, [join(folder, "k2-pic.png")]);
        // Written as .part, then named: nothing half-copied is left under the name (PP-97).
        assert.deepEqual(readdirSync(folder), ["k2-pic.png"]);
        assert.deepEqual(await app.workspace.placeUploads(id, [local]), placed, "a resend keeps the same file");

        const other = join(root, "elsewhere", "k2-pic.png");

        mkdirSync(join(root, "elsewhere"), { recursive: true });
        writeFileSync(other, "not the same picture");
        await assert.rejects(app.workspace.placeUploads(id, [other]), { status: 409, message: /There is another k2-pic\.png/ });
        assert.deepEqual(readFileSync(placed[0]!), readFileSync(local), "the first one is not written over");

        // Someone invited to this session only sees its attachment there (PP-96)…
        const guest = app.config.addUser("Visitor", "guest").user;

        guestId = guest.id;
        app.setAccess(owner(app), guest.id, { sessions: [String(id)] });
        const invited = app.config.userById(guest.id)!;

        assert.equal((await app.workspace.remoteImage(invited, id, placed[0]!))?.type, "image/png");

        // …and not what a link in the folder leads to outside it (PP-95). The owner still reaches it.
        mkdirSync(outside, { recursive: true });
        copyFileSync(join(APP_ROOT, "web", "icon-192.png"), join(outside, "secret.png"));
        symlinkSync(join(outside, "secret.png"), join(project, "peek.png"));
        await assert.rejects(app.workspace.remoteImage(invited, id, "peek.png"), { status: 404 });
        await assert.rejects(app.workspace.remoteImage(invited, id, join(outside, "secret.png")), { status: 404 });
        assert.equal((await app.workspace.remoteImage(owner(app), id, join(outside, "secret.png")))?.type, "image/png");
    } finally {
        // Gone again: with a second person, later tests' messages would say who wrote them, and their routes miss.
        if (guestId !== undefined) {
            app.removeUser(owner(app), guestId);
        }

        rmSync(folder, { recursive: true, force: true });
        rmSync(join(project, "peek.png"), { force: true });
        rmSync(outside, { recursive: true, force: true });
    }
});

test("a fork's guest loads a file of the uploads it inherited on the machine, never that folder's listing (PP-577 S5)", { skip }, async () => {
    const project = join(remoteHome, "project");
    const { id: source } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${project}` });

    await app.commands.configure(source, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const { submissionId } = await app.commands.submit(source, owner(app), { text: "hello", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);
    const page = await (await app.harness.conversation(source, context))!.entries({}, 64, undefined, context);
    const answer = Number(page.items.find((entry) => entry.kind === "pi.assistant")!.id);
    const { id: fork } = await app.commands.fork(source, owner(app), { entryId: answer });
    const home = app.machines.get(machineId).remote!.home;
    const folder = join(home, ".pi", "mobile", "uploads", app.config.serverId, String(source));
    let guestId: string | undefined;

    mkdirSync(join(folder, "nested"), { recursive: true });
    writeFileSync(join(folder, "k1-1a2b3c4d-plan.txt"), "the plan");
    writeFileSync(join(folder, "k9-9f8e7d6c-later.txt"), "later");
    writeFileSync(join(folder, "nested", "deep.txt"), "deeper");

    try {
        const guest = app.config.addUser("Fork visitor", "guest", [String(fork)]).user;

        guestId = guest.id;
        assert.equal((await app.workspace.viewFile(fork, guest, join(folder, "k1-1a2b3c4d-plan.txt"))).kind, "text");
        await assert.rejects(app.workspace.viewFile(fork, guest, folder), /is not there/);
        await assert.rejects(app.workspace.viewFile(fork, guest, join(folder, "nested")), /is not there/);
        await assert.rejects(app.workspace.viewFile(fork, guest, join(folder, "nested", "deep.txt")), /is not there/);
        assert.equal((await app.workspace.viewFile(fork, owner(app), folder)).kind, "folder");

        // A session in the machine's home, whose folder holds the uploads there: its guest gets no other session's.
        const { id: inHome } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${home}` });

        app.setAccess(owner(app), guest.id, { sessions: [String(inHome)] });
        const homeGuest = app.config.userById(guest.id)!;

        await assert.rejects(app.workspace.viewFile(inHome, homeGuest, join(folder, "k1-1a2b3c4d-plan.txt")), /is not there/);
        await assert.rejects(app.workspace.viewFile(inHome, homeGuest, join(home, ".pi", "mobile", "uploads")), /is not there/);
        assert.equal((await app.workspace.viewFile(inHome, owner(app), join(folder, "k1-1a2b3c4d-plan.txt"))).kind, "text");
    } finally {
        if (guestId !== undefined) {
            app.removeUser(owner(app), guestId);
        }

        rmSync(folder, { recursive: true, force: true });
    }
});

test("a photo added to an interview in a session on a machine is copied there: Pi reads it, the form shows it from there", { skip }, async () => {
    calls["ask for a photo"] = ["interview", { questions: JSON.stringify({ title: "Photos", questions: [{ id: "shot", type: "image", question: "A photo?" }] }) }];
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${join(remoteHome, "project")}` });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const local = join(app.workspace.uploadDirectory(id), "k1-photo.png");
    // A 1x1 PNG.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

    writeFileSync(local, png);
    const home = app.machines.get(machineId).remote!.home;
    const there = join(home, ".pi", "mobile", "uploads", app.config.serverId, String(id), "k1-photo.png");

    try {
        const { submissionId } = await app.commands.submit(id, owner(app), { text: "ask for a photo", requestId: crypto.randomUUID() });
        let request;

        for (let tries = 0; tries < 200 && request === undefined; tries++) {
            request = app.approvals.forConversation(id).find((each) => each.form?.type === "interview");
            await new Promise((done) => setTimeout(done, 50));
        }

        assert.ok(request?.form?.type === "interview", "the interview waits");
        const callId = request.form.callId;

        await app.answerInterview(id, callId, owner(app), { draft: [{ id: "shot", value: [local, "/elsewhere/not-an-upload.png"] }] });
        const saved = (await app.interview(id, callId, owner(app))).draft;

        assert.deepEqual(saved, [{ id: "shot", value: [there, "/elsewhere/not-an-upload.png"] }], "an upload is kept by its path there; other paths stay");
        assert.deepEqual(readFileSync(there), png);
        assert.equal((await app.workspace.remoteImage(owner(app), id, there))?.type, "image/png", "the form's thumbnail comes from the machine");

        await app.answerInterview(id, callId, owner(app), { draft: [{ id: "shot", value: [there] }], action: "submit" });
        await (await app.harness.submission(submissionId, context))!.wait(context);
        await app.harness.waitForIdle(context);
        const texts = await modelTexts(app, id);

        assert.ok(texts.some((each) => each.includes(there)), texts.join("\n"));
        assert.ok(!texts.some((each) => each.includes(local)), "the phone's path is not in what Pi gets");
    } finally {
        rmSync(join(home, ".pi", "mobile", "uploads", app.config.serverId, String(id)), { recursive: true, force: true });
    }
});

/** A session on the machine's `folder`, on the scripted model; and a turn in it that waits until Pi is done. */
async function machineSession(folder: string) {
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${folder}` });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });

    return {
        id,
        turn: async (text: string) => {
            const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

            await (await app.harness.submission(submissionId, context))!.wait(context);
            await app.harness.waitForIdle(context);

            return (await modelTexts(app, id)).at(-1)!;
        },
    };
}

test("watch_ci in a session on a machine: the repository's HEAD and origin are read there, the runs asked with the phone's gh (PP-443)", { skip }, async () => {
    const project = join(remoteHome, "ci-project");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: project, encoding: "utf8" }).trim();

    mkdirSync(project, { recursive: true });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "one");
    git("remote", "add", "origin", "https://github.com/o/ci-r.git");
    const head = git("rev-parse", "HEAD");
    // The phone's gh, standing in: it lists one run of the commit, still going.
    const fake = join(root, "fake-gh-443");
    const listed = join(fake, "listed");
    const path = process.env.PATH;

    mkdirSync(fake, { recursive: true });
    writeFileSync(
        join(fake, "gh"),
        `#!/bin/sh
case "$*" in
  "run list"*) echo "$*" > '${listed}'; echo '[{"databaseId":443,"workflowName":"CI","number":4,"headBranch":"main","url":"https://github.com/o/ci-r/actions/runs/443","status":"in_progress"}]' ;;
  "run view 443"*) echo '{"status":"in_progress","conclusion":"","url":"https://github.com/o/ci-r/actions/runs/443","displayTitle":"one","workflowName":"CI","headBranch":"main","headSha":"${head}","number":4,"jobs":[]}' ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`,
    );
    chmodSync(join(fake, "gh"), 0o755);
    process.env.PATH = `${fake}:${path}`;
    calls["watch the machine's CI"] = ["watch_ci", { action: "start" }];
    calls["stop the machine's CI"] = ["watch_ci", { action: "stop" }];

    try {
        const session = await machineSession(project);
        const said = await session.turn("watch the machine's CI");

        assert.match(said, /Watching CI #4 on main/, said);
        assert.equal(readFileSync(listed, "utf8").trim().split(" ").slice(0, 6).join(" "), `run list -R o/ci-r --commit ${head}`);
        assert.match(await session.turn("stop the machine's CI"), /Stopped watching: CI #4 on main/);
    } finally {
        process.env.PATH = path;
    }
});

test("wiki_ingest in a session on a machine reads the file there, from its folder or ~; a document as its Markdown saved beside it there (PP-444)", { skip }, async () => {
    const project = join(remoteHome, "project");

    writeFileSync(join(project, "note-for-wiki.md"), "# Relay\nThe relay on the box keeps sessions for 15 minutes.\n");
    writeFileSync(join(project, "budget-for-wiki.csv"), "item,cost\nrelay,42\n");
    calls["ingest the machine's note"] = ["wiki_ingest", { source: "~/project/note-for-wiki.md", sourceType: "file", category: "resources", scope: ["pp444-test"] }];
    calls["ingest the machine's sheet"] = ["wiki_ingest", { source: "budget-for-wiki.csv", sourceType: "file", category: "resources", scope: ["pp444-test"] }];
    calls["ingest a missing file"] = ["wiki_ingest", { source: "not-there.md", sourceType: "file" }];
    const session = await machineSession(project);

    const note = await session.turn("ingest the machine's note");

    assert.match(note, new RegExp(`Read box:${join(project, "note-for-wiki.md")}\\. Raw source saved to: raw/docs/note-for-wiki`), note.slice(0, 400));
    assert.match(note, /<source-content>[\s\S]*keeps sessions for 15 minutes[\s\S]*<\/source-content>/);
    assert.match(
        readFileSync(join(home, ".pi", "wiki", "raw", "docs", "note-for-wiki.md"), "utf8"),
        new RegExp(`original_path: "box:${join(project, "note-for-wiki.md")}"[\\s\\S]*keeps sessions for 15 minutes`),
    );

    const sheet = await session.turn("ingest the machine's sheet");

    assert.match(sheet, /as its Markdown \(markit\), saved as .*budget-for-wiki\.csv\.md/, sheet.slice(0, 400));
    assert.match(sheet, /relay[\s|]*42/);
    assert.match(readFileSync(join(project, "budget-for-wiki.csv.md"), "utf8"), /relay/);

    assert.match(await session.turn("ingest a missing file"), /Could not read not-there\.md on box: /);
});

test("a session goes to Pi on a machine, comes back with what Pi did there, and goes again to the same file", { skip }, async () => {
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const project = join(remoteHome, "project");
    const place = `machine:${machineId}:${project}`;
    const { id } = await app.commands.createSession(owner(app), { cwd: place });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const turn = async (text: string) => {
        const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        await app.harness.waitForIdle(context);
    };

    await turn("where are you");
    const home = app.machines.get(machineId).remote!.home;
    const folder = join(home, ".pi", "agent", "sessions", `--${project.replace(/^\//, "").replace(/[/:]/g, "-")}--`);

    try {
        const gone = await app.piHandoff.continueInPi(owner(app), id, place);

        assert.equal(gone.cwd, project);
        assert.ok(gone.path.startsWith(`${folder}/`), gone.path);

        // Pi itself opens it: the conversation with its tool call and result, its name and model.
        const pi = SessionManager.open(gone.path);
        const opened = pi.buildSessionContext();

        assert.deepEqual(opened.messages.map((message) => message.role), ["user", "assistant", "toolResult", "assistant"]);
        assert.equal(pi.getSessionName(), app.sessionMeta(id)!.title);
        assert.deepEqual(opened.model, { provider: "faux", modelId: "faux-1" });
        assert.equal((await app.piHandoff.status(owner(app), id)).link!.added, 0);
        assert.equal(app.sessions(owner(app)).find((each) => each.id === Number(id))?.inPi, machineId);
        assert.equal(app.sessions(app.config.addUser("Guest", "guest").user).find((each) => each.id === Number(id))?.inPi, undefined);

        // Pi goes on there, and compacts, keeping the last answer it was given from here.
        const kept = pi.getBranch().findLast((entry) => entry.type === "message")!.id;

        pi.appendMessage({ role: "user", content: "and now in pi", timestamp: Date.now() });
        pi.appendMessage({ role: "assistant", content: [{ type: "text", text: "pi answers" }], stopReason: "stop", timestamp: Date.now() } as never);
        pi.appendCompaction("what happened so far", kept, 1000);
        pi.appendMessage({ role: "user", content: "after the compaction", timestamp: Date.now() });

        const status = (await app.piHandoff.status(owner(app), id)).link!;

        assert.equal(status.machine, "box");
        assert.equal(status.added, 4);
        assert.equal(status.sessionWentOn, false);
        assert.equal(status.branchMoved, false);

        const back = await app.piHandoff.bringBack(owner(app), id);

        assert.deepEqual(back, { id: Number(id), added: 4 });
        const texts = (await modelTexts(app, id)).join("\n");

        assert.match(texts, /what happened so far/);
        assert.match(texts, /after the compaction/);
        assert.match(texts, /saw: /, "the kept answer from here stays");
        // The model gets what Pi's own context of the file is: the summary, and everything from the kept message on.
        const piTexts = SessionManager.open(gone.path)
            .buildSessionContext()
            .messages.map((message) => JSON.stringify((message as { content: unknown }).content));

        // (Pi's summary is a message of its own kind, which becomes the user message above for the model.)
        assert.deepEqual((await modelTexts(app, id)).slice(1), piTexts.slice(1));
        assert.equal((await app.piHandoff.status(owner(app), id)).link!.added, 0);

        // A turn here, and to Pi again: the same file, which Pi continues from where it was.
        await turn("hello again");
        const again = await app.piHandoff.continueInPi(owner(app), id);

        assert.equal(again.path, gone.path);
        const reopened = SessionManager.open(gone.path).buildSessionContext();

        assert.deepEqual(reopened.messages.slice(-2).map((message) => message.role), ["user", "assistant"]);
        assert.match(JSON.stringify(reopened.messages.at(-2)), /hello again/);
        assert.match(JSON.stringify(reopened.messages), /what happened so far/);

        // Both go on: it cannot come back into this session, only as a new one.
        const pi2 = SessionManager.open(gone.path);

        pi2.appendMessage({ role: "user", content: "pi went on", timestamp: Date.now() });
        await turn("so did the phone");
        assert.equal((await app.piHandoff.status(owner(app), id)).link!.sessionWentOn, true);
        await assert.rejects(app.piHandoff.bringBack(owner(app), id), /went on here too/);
        await assert.rejects(app.piHandoff.continueInPi(owner(app), id), /Pi went on/);

        const copy = await app.piHandoff.bringBack(owner(app), id, true);

        assert.notEqual(copy.id, Number(id));
        assert.match((await modelTexts(app, copy.id as never)).join("\n"), /pi went on/);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test("a file uploaded from the Files panel lands in the session's folder on the machine, never over another", { skip }, async () => {
    const project = join(remoteHome, "project");
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${project}` });
    const target = join(project, "uploaded.txt");

    try {
        const put = await app.workspace.putFile(id, owner(app), `machine:${machineId}:${project}`, "uploaded.txt", Buffer.from("from the phone\n"));

        assert.equal(put.path, target);
        assert.equal(readFileSync(target, "utf8"), "from the phone\n");
        assert.ok((await app.workspace.fileList(id, owner(app))).files.includes("uploaded.txt"));
        await assert.rejects(
            app.workspace.putFile(id, owner(app), project, "uploaded.txt", Buffer.from("again")),
            /already a uploaded.txt there/,
        );
        assert.equal(readFileSync(target, "utf8"), "from the phone\n");
        await assert.rejects(app.workspace.putFile(id, owner(app), "/etc", "x.txt", Buffer.from("x")), /session's folder/);
    } finally {
        rmSync(target, { force: true });
    }
});

test("the machine answers, as the dock's machine bar asks", { skip }, async () => {
    assert.deepEqual(await app.places.reach(machineId), { ok: true });
});

test("branches on the machine: the chip shows what is checked out there, the sheet lists them, and switching works", { skip }, async () => {
    const repo = join(remoteHome, "branchy");
    const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });

    mkdirSync(repo, { recursive: true });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git("add", "-A");
    git("commit", "-qm", "first");
    git("branch", "feature");
    const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${repo}` });

    // Asked of git there, so the first look says nothing yet, and the next one knows.
    app.workspace.head(id);
    for (let tries = 0; tries < 100 && app.workspace.head(id) === undefined; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    assert.deepEqual(app.workspace.head(id), { branch: "main" });
    const branches = await app.workspace.branches(id, owner(app));

    assert.deepEqual(branches.head, { branch: "main" });
    assert.deepEqual(branches.local.map((branch) => branch.name).sort(), ["feature", "main"]);

    assert.deepEqual(await app.workspace.switchBranch(id, owner(app), { name: "feature" }), { branch: "feature" });
    assert.equal(git("branch", "--show-current").trim(), "feature");
    await assert.rejects(app.workspace.switchBranch(id, owner(app), { name: "bad name..x" }), /cannot be a branch name/);

    for (let tries = 0; tries < 100 && JSON.stringify(app.workspace.head(id)) !== '{"branch":"feature"}'; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    assert.deepEqual(app.workspace.head(id), { branch: "feature" });
});

test("a call Pi left running comes back unfinished, and its result comes back once when Pi finishes it", { skip }, async () => {
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const project = join(remoteHome, "project");
    const place = `machine:${machineId}:${project}`;
    const { id } = await app.commands.createSession(owner(app), { cwd: place });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "hello", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);
    const home = app.machines.get(machineId).remote!.home;
    const folder = join(home, ".pi", "agent", "sessions", `--${project.replace(/^\//, "").replace(/[/:]/g, "-")}--`);

    try {
        const gone = await app.piHandoff.continueInPi(owner(app), id, place);
        const pi = SessionManager.open(gone.path);
        const call = { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "sleep 100" } };

        pi.appendMessage({ role: "user", content: "run it", timestamp: Date.now() });
        pi.appendMessage({ role: "assistant", content: [call], stopReason: "toolUse", timestamp: Date.now() } as never);
        assert.equal((await app.piHandoff.bringBack(owner(app), id)).added, 2);

        pi.appendMessage({ role: "toolResult", toolCallId: "call-1", toolName: "bash", content: [{ type: "text", text: "slept" }], isError: false, timestamp: Date.now() } as never);
        pi.appendMessage({ role: "assistant", content: [{ type: "text", text: "done sleeping" }], stopReason: "stop", timestamp: Date.now() } as never);
        assert.equal((await app.piHandoff.bringBack(owner(app), id)).added, 2);

        const view = await (await app.harness.conversation(id, context))!.context(context);
        const results = view.messages.filter((message) => message.role === "toolResult" && message.toolCallId === "call-1");

        assert.equal(results.length, 1, JSON.stringify(results));
        assert.match(JSON.stringify(results[0]), /slept/);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test("a port of the machine opens here: its dev server answers at the forward's address, until it is closed", { skip }, async () => {
    const { createServer: createHttpServer } = await import("node:http");
    const devServer = createHttpServer((_request, response) => response.end("dev server here"));

    await new Promise<void>((resolve) => devServer.listen(0, "127.0.0.1", resolve));
    const port = (devServer.address() as { port: number }).port;

    try {
        const forward = await app.forwards.open(machineId, port);

        assert.equal(forward.remotePort, port);
        assert.equal(await (await fetch(forward.url)).text(), "dev server here");
        assert.equal((await app.forwards.open(machineId, port)).id, forward.id, "the same port opens once");
        assert.deepEqual(app.forwards.list().map((each) => each.id), [forward.id]);

        app.forwards.close(forward.id);
        assert.deepEqual(app.forwards.list(), []);
        await assert.rejects(app.forwards.open(machineId, 70000), /whole number from 1 to 65535/);
    } finally {
        devServer.close();
    }
});

test("screenshot of the machine's localhost in a session there: rendered through a port opened to the phone, closed after; the app's own address stays the app (PP-440)", { skip }, async () => {
    const { createServer: createHttpServer } = await import("node:http");
    const { createRequire } = await import("node:module");
    const devServer = createHttpServer((request, response) => response.end(`dev server here: ${request.url}`));

    await new Promise<void>((resolve) => devServer.listen(0, "127.0.0.1", resolve));
    const port = (devServer.address() as { port: number }).port;
    const photon = createRequire(import.meta.url)("@silvia-odwyer/photon-node") as {
        PhotonImage: new (raw: Uint8Array, width: number, height: number) => { get_bytes_jpeg(quality: number): Uint8Array; free(): void };
    };
    const image = new photon.PhotonImage(new Uint8Array(8 * 8 * 4).fill(255), 8, 8);
    const jpeg = Buffer.from(image.get_bytes_jpeg(80)).toString("base64");

    image.free();
    // Stands in for the phone's renderer: loads each page as the phone would, from the phone's side.
    const seen: { url: string; body: string }[] = [];
    const stop = new AbortController();
    const renders = (async () => {
        let at = -1;

        while (!stop.signal.aborted) {
            const { seq, requests } = await app.screenshots.after(at, stop.signal);

            for (const request of requests) {
                const body = await fetch(request.url).then((answer) => answer.text(), (error: Error) => `unreachable: ${error.message}`);

                seen.push({ url: request.url, body });
                app.screenshots.answer(request.id, { shots: request.widths.map((width) => ({ width, height: 844, parts: [jpeg] })) });
            }

            at = seq;
        }
    })();
    const before = app.serverPort;

    app.serverPort = 8799;

    try {
        const { id } = await app.commands.createSession(owner(app), { cwd: `machine:${machineId}:${join(remoteHome, "project")}` });

        await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
        const ask = async (text: string) => {
            const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

            await (await app.harness.submission(submissionId, context))!.wait(context);
            await app.harness.waitForIdle(context);

            return (await modelTexts(app, id)).at(-1)!;
        };

        calls["shoot the machine's localhost"] = ["screenshot", { url: `http://localhost:${port}/app?tab=2`, widths: [390] }];
        const answer = await ask("shoot the machine's localhost");
        const local = /^http:\/\/127\.0\.0\.1:(\d+)\/app\?tab=2$/.exec(seen[0]?.url ?? "");

        assert.ok(local !== null && Number(local[1]) !== port, `rendered through a port here, not the phone's own ${port}: ${seen[0]?.url}`);
        assert.equal(seen[0]!.body, "dev server here: /app?tab=2", "the phone's side reached the machine's server");
        assert.match(answer, new RegExp(`localhost:${port}/app\\?tab=2 \\(on box, through its port opened to the phone's ${local![1]}\\), as the phone renders it: 390×844`));
        assert.deepEqual(app.forwards.list(), [], "the port closed after the shot");

        // A port the owner opened stays open.
        const theirs = await app.forwards.open(machineId, port, "127.0.0.1");

        calls["shoot 127.0.0.1 there"] = ["screenshot", { url: `http://127.0.0.1:${port}/`, widths: [390] }];
        await ask("shoot 127.0.0.1 there");
        assert.equal(seen[1]!.url, `http://127.0.0.1:${theirs.localPort}/`);
        assert.deepEqual(app.forwards.list().map((each) => each.id), [theirs.id]);
        app.forwards.close(theirs.id);

        // The app's own address is the app, not the machine.
        calls["shoot the app"] = ["screenshot", { url: "http://127.0.0.1:8799/?sheet=hooks", widths: [390] }];
        await ask("shoot the app");
        assert.equal(seen[2]!.url, "http://127.0.0.1:8799/?sheet=hooks");
        assert.deepEqual(app.forwards.list(), []);
    } finally {
        stop.abort();
        await renders;
        app.serverPort = before;
        devServer.close();
    }
});

test("Pi reaches machines with machine_run and machine_copy, never ssh; the app's key stores are refused; ~/.ssh stays empty", { skip }, async () => {
    const { home } = await import("./helpers.ts");
    const note = join(root, "note.txt");
    const back = join(root, "back.txt");

    writeFileSync(note, "from the phone\n");
    app.secrets.set("BOX_TOKEN", { value: "box-token-123456789" });
    calls["run on box"] = ["machine_run", { machine: "box", command: 'echo ran-$((40+2)); printf "%s" "$BOX_TOKEN" | wc -c; echo "$BOX_TOKEN"' }];
    calls["copy to box"] = ["machine_copy", { from: note, to: "box:~/copied/" }];
    calls["copy back"] = ["machine_copy", { from: "box:~/copied/note.txt", to: back }];
    calls["read the keys"] = ["read", { path: join(app.dataDir, "ssh", "keys") }];
    calls["pi-ssh it"] = ["bash", { command: `pi-ssh box 'echo via-pi-ssh-$((40+2))' && rsync -a -e pi-ssh ${note} box:${join(remoteHome, "synced.txt")} && pi-ssh box 'cat ${join(remoteHome, "synced.txt")}' && scp -q -S pi-ssh box:${join(remoteHome, "synced.txt")} ${join(root, "scp-back.txt")} && cat ${join(root, "scp-back.txt")}` }];
    calls["dump the database"] = ["bash", { command: `sqlite3 ${join(app.dataDir, "pocket.sqlite")} .dump` }];

    const { id } = await app.commands.createSession(owner(app), { cwd: join(remoteHome, "..") });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const say = async (text: string) => {
        const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        await app.harness.waitForIdle(context);

        return (await modelTexts(app, id)).at(-1)!;
    };

    const ran = await say("run on box");

    assert.match(ran, /box:[^ ]* · exit 0/);
    assert.match(ran, /ran-42/);
    assert.ok(ran.includes("\\n19\\n"), "the secret reached the command on the machine: 19 characters");
    assert.match(ran, /\[secret BOX_TOKEN\]/);
    assert.doesNotMatch(ran, /box-token-123456789/);

    assert.match(await say("copy to box"), /Copied phone:[^ ]*note\.txt to box:[^ ]*copied\/note\.txt \(15 bytes\)/);
    assert.match(await say("copy back"), /Copied box:/);
    assert.equal(readFileSync(back, "utf8"), "from the phone\n");

    // pi-ssh: ssh with the app's machines, signing through its agent: a command, rsync, and scp.
    const piSsh = await say("pi-ssh it");

    assert.match(piSsh, /via-pi-ssh-42/);
    assert.equal((piSsh.match(/from the phone/g) ?? []).length, 2, `rsync there and scp back: ${piSsh}`);

    assert.match(await say("read the keys"), /keeps its keys .* out of Pi's tools/);
    assert.match(await say("dump the database"), /keeps its keys .* out of Pi's tools/);

    // The phone session's prompt names the machines, and the tools to use; no ssh.
    assert.match(told, /The owner's machines: box \(/);
    assert.match(told, /machine_run[^\n]*machine_copy/);
    assert.match(told, /use pi-ssh, ssh with these machines by name/);
    assert.equal(existsSync(join(home, ".ssh", "pi-phone_config")), false);
    assert.equal(existsSync(join(home, ".ssh", "keys")), false);
    app.secrets.remove("BOX_TOKEN");
});

test("a machine connected, renamed, or removed reaches every tab at once: hello is sent again with the machines", { skip }, async () => {
    const { fakeTab } = await import("./helpers.ts");
    const tab = fakeTab(undefined, owner(app));
    const machinesOf = () =>
        ((tab.events.findLast((each) => each.event === "hello")?.data.server as { machines?: { id: string; name: string }[] }) ?? {})
            .machines ?? [];

    await app.attach(tab.client);
    const name = app.machines.get(machineId).name;
    const { host, user, port, keyId } = app.machines.get(machineId);
    const address = `${user}@${host}${port === undefined ? "" : `:${port}`}`;
    const sent = tab.events.filter((each) => each.event === "hello").length;

    try {
        await app.machines.edit(machineId, { name: "box-renamed", address, keyId });

        for (let tries = 0; tries < 50 && !machinesOf().some((each) => each.name === "box-renamed"); tries++) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }

        assert.ok(tab.events.filter((each) => each.event === "hello").length > sent, "hello was sent again");
        assert.ok(machinesOf().some((each) => each.id === machineId && each.name === "box-renamed"), JSON.stringify(machinesOf()));
    } finally {
        await app.machines.edit(machineId, { name, address, keyId });
        app.detach?.(tab.client);
    }
});
