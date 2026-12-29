// The extension loader on its own, with a real registry: a version that fails part way through installing, a load that
// never finishes, and who hears about it all.
import { cleanUp, root, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { createRegistry } from "@earendil-works/pi-durable";
import { ExtensionWebs } from "../src/server/extension-web.ts";
import type { PocketHost } from "../src/server/host.ts";
import { ExtensionLoader } from "../src/server/reload.ts";

after(cleanUp);

// The loader loads every file in the built-in extensions' folder: a shared module there (no default export) fails to
// load on every start, so shared code lives beside the folder, not in it.
test("every module in the built-in extensions' folder is an extension", async () => {
    const folder = join(import.meta.dirname, "../src/server/extensions");
    const files = readdirSync(folder).filter((name) => name.endsWith(".ts"));
    assert.ok(files.length > 10);

    for (const file of files) {
        const loaded = (await import(pathToFileURL(join(folder, file)).href)) as { default?: unknown };
        assert.equal(typeof loaded.default, "function", `${file} has no default export function`);
    }
});

/** What the test modules reach on `globalThis`: gates to hold their import, and counts of their cleanups. */
const shared = globalThis as unknown as {
    gates?: Record<string, Promise<void>>;
    cleaned?: Record<string, number>;
};

shared.gates = {};
shared.cleaned = {};

let folders = 0;

/** A loader on fresh folders, with every drop-in on. */
function setUp(loadLimitMs?: number, changed?: () => void) {
    const directory = join(root, `loader-${++folders}`);
    const builtIn = join(directory, "built-in");
    const dropIn = join(directory, "drop-ins");

    mkdirSync(builtIn, { recursive: true });
    mkdirSync(dropIn, { recursive: true });

    const registry = createRegistry();
    const notices: { to: string; level: string; message: string }[] = [];
    const host = {
        notice: (level: string, message: string) =>
            notices.push({ to: "everyone", level, message }),
    } as unknown as PocketHost;
    const webs = new ExtensionWebs(changed === undefined ? {} : { changed });
    const loader = new ExtensionLoader(registry, host, { builtIn, dropIn }, () => true, {
        webs,
        notify: (level, message) => notices.push({ to: "owner", level, message }),
        ...(loadLimitMs === undefined ? {} : { loadLimitMs }),
    });
    const installed = () =>
        registry
            .snapshot()
            .installed()
            .filter((extension) => extension.name.startsWith("t-"))
            .map((extension) => `${extension.name}@${(extension as { v?: number }).v}`);

    return { dropIn, notices, webs, loader, installed };
}

/** A module that adds a route answering its version, and one extension. */
const gated = (name: string, version: number) => `/** ${name}, version ${version}. */
export default (_host, web) => {
	web.route("GET", "v", () => ({ v: ${version} }));
	return { name: "t-${name}", v: ${version} };
};
`;

/** A gate the test opens by hand. */
function gate(name: string): () => void {
    let open!: () => void;

    shared.gates![name] = new Promise<void>((resolve) => (open = resolve));

    return open;
}

const owner = { role: "owner" as const };

const answer = (webs: ExtensionWebs, module: string) => {
    const found = webs.match(module, "GET", ["v"], owner);

    return found !== undefined && "route" in found
        ? (found.route.handle({} as never) as { v?: unknown })
        : undefined;
};

test("a version that fails part way through installing leaves the version before whole", async () => {
    const { dropIn, loader, webs, installed } = setUp();
    const module = (version: number, extra: string) => `/** Halves, version ${version}. */
export default (_host, web) => {
	web.route("GET", "v", () => ({ v: ${version} }));
	web.onDispose(() => { globalThis.cleaned.halves = (globalThis.cleaned.halves ?? 0) + 1; });
	return [{ name: "t-halves-a", v: ${version} }, ${extra}];
};
`;

    writeFileSync(join(dropIn, "halves.ts"), module(1, `{ name: "t-halves-b", v: 1 }`));
    await loader.reload("halves.ts");
    assert.deepEqual(installed(), ["t-halves-a@1", "t-halves-b@1"]);

    // The second extension of version 2 is refused by the registry (a bad section key), after the first installed.
    writeFileSync(
        join(dropIn, "halves.ts"),
        module(2, `{ name: "t-halves-c", v: 2, sections: [{ key: "BAD" }] }`),
    );
    // Pi 1.9.1 names it a tagged section's key (an untagged one's may be any text).
    await assert.rejects(loader.reload("halves.ts"), /Tagged section key "BAD"/);
    assert.deepEqual(installed(), ["t-halves-a@1", "t-halves-b@1"]);
    assert.deepEqual(answer(webs, "halves"), { v: 1 });
    // Version 2's own cleanup ran; version 1's did not.
    assert.equal(shared.cleaned!.halves, 1);
});

test("what the loader says about modules goes to the owner alone", async () => {
    const { dropIn, loader, notices } = setUp();

    writeFileSync(join(dropIn, "tell.ts"), gated("tell", 1));
    await loader.reload("tell.ts");
    loader.watch();

    try {
        // An edit that fails to load names what failed: words for the owner, as they can quote a secret.
        writeFileSync(
            join(dropIn, "tell.ts"),
            `/** Tell. */\nexport default () => { throw new Error("provider said sk-not-for-guests"); };\n`,
        );
        await until(
            () => notices.some((each) => /sk-not-for-guests/.test(each.message)),
            "the failure is told",
        );
        assert.ok(notices.every((each) => each.to === "owner"));
    } finally {
        await loader.close();
    }
});

test("a load that never finishes fails after the limit, and installs nothing if it finishes later", async () => {
    const { dropIn, loader, webs } = setUp(200);

    writeFileSync(
        join(dropIn, "stuck.ts"),
        `/** Stuck: waits for ever while it sets up. */
export default async (_host, web) => {
	web.route("GET", "v", () => ({ v: "stuck" }));
	await globalThis.gates.stuck;
};
`,
    );
    const open = gate("stuck");

    await assert.rejects(
        loader.reload("stuck.ts"),
        /did not finish loading in time \(0\.2 s at most/,
    );
    open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(answer(webs, "stuck"), undefined);
});

test("a new version with other tools tells the tabs, though its browser module stayed the same", async () => {
    let told = 0;
    const { dropIn, loader } = setUp(undefined, () => told++);
    const module = (tool: string) => `/** Tooled. */
export default (_host, web) => {
	web.client("tooled.js", { access: "view" });
	return { name: "t-tooled", tools: [{ name: "${tool}", description: "", parameters: { type: "object" }, execute: () => {} }] };
};
`;

    writeFileSync(join(dropIn, "tooled.js"), "export default () => {};\n");
    writeFileSync(join(dropIn, "tooled.ts"), module("tooled_a"));
    await loader.reload("tooled.ts");
    // Its browser module may now describe the new tool's calls, and no longer the old one's.
    writeFileSync(join(dropIn, "tooled.ts"), module("tooled_b"));
    await loader.reload("tooled.ts");
    assert.equal(told, 2);
});

// Extension API v2 (pi-pocket 0.21.0, PP-132): a module says which version it was written for.
test("a module for API 2, 1, or none loads; a newer, older or broken version is refused with its reason", async () => {
    const { dropIn, loader, installed } = setUp();
    const versioned = (name: string, api: string) =>
        `/** ${name}. */\n${api}\nexport default () => ({ name: "t-${name}", v: 1 });\n`;

    for (const [name, api] of [
        ["api-two", "export const pocketApi = 2;"],
        ["api-one", "export const pocketApi = 1;"],
        ["api-none", ""],
    ] as const) {
        writeFileSync(join(dropIn, `${name}.ts`), versioned(name, api));
        await loader.reload(`${name}.ts`);
    }

    assert.deepEqual(installed().sort(), ["t-api-none@1", "t-api-one@1", "t-api-two@1"]);

    for (const [name, api, why] of [
        ["api-three", "export const pocketApi = 3;", /needs version 3 of pi-phone's extension API, and this pi-phone has 2: update pi-phone/],
        ["api-zero", "export const pocketApi = 0;", /written for version 0 of pi-phone's extension API, and this pi-phone loads 1 to 2: update the module/],
        ["api-half", "export const pocketApi = 1.5;", /needs version 1\.5 of pi-phone's extension API/],
    ] as const) {
        writeFileSync(join(dropIn, `${name}.ts`), versioned(name, api));
        await assert.rejects(loader.reload(`${name}.ts`), why);
    }

    assert.equal(installed().length, 3, "the refused ones installed nothing");
});

test("drop-ins that come with pi-phone: off until turned on, checked as drop-ins, listed as bundled, and an owner's drop-in of their name never loads (PP-706)", async () => {
    const directory = join(root, `loader-${++folders}`);
    const [builtIn, bundled, dropIn] = [join(directory, "built-in"), join(directory, "bundled"), join(directory, "drop-ins")] as const;

    for (const folder of [builtIn, bundled, dropIn]) {
        mkdirSync(folder, { recursive: true });
    }

    const registry = createRegistry();
    const notices: string[] = [];
    const choices = new Map<string, boolean>();
    const host = { notice: () => {} } as unknown as PocketHost;
    const loader = new ExtensionLoader(registry, host, { builtIn, bundled, dropIn }, (file) => choices.get(file), {
        notify: (_level, message) => notices.push(message),
    });

    writeFileSync(join(bundled, "grid.ts"), `/** The grid, bundled. */\nexport default () => ({ name: "t-grid" });\n`);
    // A bundled drop-in is a drop-in: a built-in tool's name is refused whole, as an owner's would be.
    writeFileSync(join(bundled, "clash.ts"), `/** Clashes. */\nexport default () => ({ name: "t-clash", tools: [{ name: "bash", description: "x", parameters: { type: "object" }, execute: async () => ({ output: [] }) }] });\n`);
    writeFileSync(join(dropIn, "grid.ts"), `/** The owner's grid. */\nexport default () => ({ name: "t-owners-grid" });\n`);
    writeFileSync(join(dropIn, "mine.ts"), `/** Mine. */\nexport default () => ({ name: "t-mine" });\n`);
    await loader.loadAll();

    const list = loader.list().map((module) => [module.file, module.source, module.enabled]);

    assert.deepEqual(list, [
        ["clash.ts", "bundled", false],
        ["grid.ts", "bundled", false],
        ["mine.ts", "drop-in", false],
    ], "off until the owner turns them on; the owner's grid.ts is left out");
    assert.equal(loader.list().find((module) => module.file === "grid.ts")?.path, join(bundled, "grid.ts"));
    assert.deepEqual(loader.nameClashes(), [{ file: "grid.ts", path: join(dropIn, "grid.ts") }]);
    assert.ok(loader.builtInFiles().includes("grid.ts"), "an install of that name is refused");

    choices.set("grid.ts", true);
    await loader.apply("grid.ts");
    assert.ok(registry.snapshot().installed().some((extension) => extension.name === "t-grid"));
    assert.ok(!registry.snapshot().installed().some((extension) => extension.name === "t-owners-grid"));

    choices.set("clash.ts", true);
    await assert.rejects(loader.apply("clash.ts"), /bash/);
    assert.equal(loader.list().find((module) => module.file === "clash.ts")?.refused?.kind, "tool-names");
    await loader.close();
});

test("an event that leaves a module's file as it was loads nothing again (PP-381)", async () => {
    const { dropIn, loader, notices, installed } = setUp();
    const file = join(dropIn, "still.ts");

    writeFileSync(file, gated("still", 1));
    await loader.reload("still.ts");
    loader.watch();

    try {
        // New permissions: Linux reports them, as Windows reports a read.
        chmodSync(file, 0o600);
        await new Promise((resolve) => setTimeout(resolve, 800));
        assert.ok(!notices.some((each) => /Reloaded still\.ts/.test(each.message)));

        writeFileSync(file, gated("still", 2));
        await until(() => installed().includes("t-still@2"), "the edit loads");
    } finally {
        await loader.close();
    }
});
