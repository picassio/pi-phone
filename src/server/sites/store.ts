/**
 * Where site packs and their tools are kept (PP-670, PP-679): the owner's own data, no site comes with the app.
 * `<data>/sites/packs/<id>.json` (a pack: the version that is current, and its versions, each with its time, note and
 * pack, signers' scripts and all), and `<data>/sites/tools/<site>/<name>.json` (a tool: on or off, the version that is
 * current, and its versions). Every save is a new version made current; undo makes the one before it current, restore
 * any kept one; `SITE_KEEP_VERSIONS` are kept, never the current one. A new tool is off until the owner turns it on.
 *
 * Files are read again at each change (one change ends before the next: all synchronous), and written whole (`.tmp`,
 * then renamed). A file that does not read as a pack or a tool is not used and is named in `problems`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePack, parseTool } from "./spec.ts";
import { SiteError, type SitePack, type SiteTool } from "./types.ts";

export const SITE_KEEP_VERSIONS = 50;

export type ToolVersion = { n: number; at: number; note: string; tool: SiteTool };
type ToolFile = { enabled: boolean; current: number; versions: ToolVersion[] };
export type PackVersion = { n: number; at: number; note: string; pack: SitePack };
type PackFile = { current: number; versions: PackVersion[] };
export type VersionList = { current: number; versions: { n: number; at: number; note: string }[] };
export type StoredTool = { site: string; name: string; enabled: boolean; current: number; versions: number; tool: SiteTool; updatedAt: number };

const write = (file: string, value: unknown) => {
    writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
};

export class SiteStore {
    readonly #dir: string;
    readonly #now: () => number;
    readonly #listeners = new Set<() => void>();

    constructor(dataDir: string, now: () => number = Date.now) {
        this.#dir = join(dataDir, "sites");
        this.#now = now;
    }

    get #packs(): string {
        return join(this.#dir, "packs");
    }

    #toolsOf(site: string): string {
        return join(this.#dir, "tools", site);
    }

    onChange(listener: () => void): () => void {
        this.#listeners.add(listener);

        return () => this.#listeners.delete(listener);
    }

    #changed(): void {
        for (const listener of [...this.#listeners]) {
            listener();
        }
    }

    /** Files that do not read as a pack or a tool, in words. */
    problems(): string[] {
        const out: string[] = [];

        this.#readPacks(out);

        for (const pack of this.packs()) {
            this.#readTools(pack, out);
        }

        return out;
    }

    #readPacks(problems?: string[]): SitePack[] {
        if (!existsSync(this.#packs)) {
            return [];
        }

        return readdirSync(this.#packs)
            .filter((file) => file.endsWith(".json"))
            .sort()
            .flatMap((file) => {
                try {
                    const kept = JSON.parse(readFileSync(join(this.#packs, file), "utf8")) as Partial<PackFile>;

                    if (!Array.isArray(kept.versions)) {
                        throw new Error("it is no versioned pack (one saved before PP-679): add the site again with site_pack_save");
                    }

                    const version = kept.versions.find((each) => each.n === kept.current);

                    if (version === undefined) {
                        throw new Error(`its current version ${String(kept.current)} is not kept`);
                    }

                    const pack = parsePack(version.pack);

                    if (`${pack.id}.json` !== file) {
                        throw new Error(`its id is ${pack.id}`);
                    }

                    return [pack];
                } catch (error) {
                    problems?.push(`sites/packs/${file}: ${error instanceof Error ? error.message : String(error)}`);

                    return [];
                }
            });
    }

    packs(): SitePack[] {
        return this.#readPacks();
    }

    pack(id: string): SitePack | undefined {
        return this.packs().find((each) => each.id === id);
    }

    need(id: string): SitePack {
        const pack = this.pack(id);

        if (pack === undefined) {
            throw new SiteError("setup", `There is no site ${id}${this.packs().length === 0 ? " (none is added: site_pack_save adds one)" : `: the sites are ${this.packs().map((each) => each.id).join(", ")}`}.`);
        }

        return pack;
    }

    #packFile(id: string): PackFile | undefined {
        const path = join(this.#packs, `${id}.json`);

        if (!existsSync(path)) {
            return undefined;
        }

        const kept = JSON.parse(readFileSync(path, "utf8")) as Partial<PackFile>;

        return Array.isArray(kept.versions) && typeof kept.current === "number" ? (kept as PackFile) : undefined;
    }

    /** Save a pack as a new version, made current. */
    savePack(pack: SitePack, note = ""): { current: number; versions: number } {
        const checked = parsePack(pack);
        const kept = this.#packFile(checked.id) ?? { current: 0, versions: [] };
        const n = Math.max(0, ...kept.versions.map((each) => each.n)) + 1;
        const versions = [...kept.versions, { n, at: this.#now(), note: note.slice(0, 200), pack: checked }];

        while (versions.length > SITE_KEEP_VERSIONS) {
            versions.splice(versions.findIndex((each) => each.n !== n), 1);
        }

        mkdirSync(this.#packs, { recursive: true, mode: 0o700 });
        write(join(this.#packs, `${checked.id}.json`), { current: n, versions });
        this.#changed();

        return { current: n, versions: versions.length };
    }

    packVersions(id: string): VersionList {
        this.need(id);

        const kept = this.#packFile(id)!;

        return { current: kept.current, versions: kept.versions.map((each) => ({ n: each.n, at: each.at, note: each.note })) };
    }

    packVersion(id: string, n: number): SitePack {
        this.need(id);

        const version = this.#packFile(id)!.versions.find((each) => each.n === n);

        if (version === undefined) {
            throw new SiteError("setup", `The site ${id} has no pack version ${n}.`);
        }

        return parsePack(version.pack);
    }

    /** Make version `n` of a pack current (undo: the one before the current one); every version stays. */
    restorePack(id: string, n: number): SitePack {
        const pack = this.packVersion(id, n);
        const kept = this.#packFile(id)!;

        kept.current = n;
        write(join(this.#packs, `${id}.json`), kept);
        this.#changed();

        return pack;
    }

    /** The version before the current one, if any. */
    packBefore(id: string): number | undefined {
        const kept = this.packVersions(id);

        return kept.versions.filter((each) => each.n < kept.current).sort((a, b) => b.n - a.n)[0]?.n;
    }

    /** A pack and every tool of it go. */
    removePack(id: string): void {
        this.need(id);
        rmSync(join(this.#packs, `${id}.json`), { force: true });
        rmSync(this.#toolsOf(id), { recursive: true, force: true });
        this.#changed();
    }

    #file(site: string, name: string): ToolFile | undefined {
        const path = join(this.#toolsOf(site), `${name}.json`);

        if (!existsSync(path)) {
            return undefined;
        }

        return JSON.parse(readFileSync(path, "utf8")) as ToolFile;
    }

    #readTools(pack: SitePack, problems?: string[]): StoredTool[] {
        const dir = this.#toolsOf(pack.id);

        if (!existsSync(dir)) {
            return [];
        }

        return readdirSync(dir)
            .filter((file) => file.endsWith(".json"))
            .sort()
            .flatMap((file) => {
                try {
                    const kept = JSON.parse(readFileSync(join(dir, file), "utf8")) as ToolFile;
                    const version = kept.versions.find((each) => each.n === kept.current);

                    if (version === undefined) {
                        throw new Error(`its current version ${kept.current} is not kept`);
                    }

                    const tool = parseTool(version.tool, pack);

                    return [{ site: pack.id, name: tool.name, enabled: kept.enabled === true, current: kept.current, versions: kept.versions.length, tool, updatedAt: version.at }];
                } catch (error) {
                    problems?.push(`sites/tools/${pack.id}/${file}: ${error instanceof Error ? error.message : String(error)}`);

                    return [];
                }
            });
    }

    /** The tools of a site (or of every site), each at its current version. */
    tools(site?: string): StoredTool[] {
        return (site === undefined ? this.packs() : [this.need(site)]).flatMap((pack) => this.#readTools(pack));
    }

    tool(site: string, name: string): StoredTool | undefined {
        return this.tools(site).find((each) => each.name === name);
    }

    needTool(site: string, name: string): StoredTool {
        const tool = this.tool(site, name);

        if (tool === undefined) {
            const names = this.tools(site).map((each) => each.name);

            throw new SiteError("setup", `${site} has no tool ${name}${names.length === 0 ? " (none learnt yet)" : `: it has ${names.join(", ")}`}.`);
        }

        return tool;
    }

    versions(site: string, name: string): VersionList {
        const kept = this.#file(site, name);

        if (kept === undefined) {
            this.needTool(site, name);
        }

        return { current: kept!.current, versions: kept!.versions.map((each) => ({ n: each.n, at: each.at, note: each.note })) };
    }

    versionTool(site: string, name: string, n: number): SiteTool {
        const version = this.#file(site, name)?.versions.find((each) => each.n === n);

        if (version === undefined) {
            throw new SiteError("setup", `${site} ${name} has no version ${n}.`);
        }

        return version.tool;
    }

    /** Save a tool as a new version, made current: a new tool is off; an edit keeps it on or off as it was. */
    saveTool(tool: SiteTool, note: string): StoredTool {
        const pack = this.need(tool.site);
        const checked = parseTool(tool, pack);
        const kept = this.#file(pack.id, checked.name) ?? { enabled: false, current: 0, versions: [] };
        const n = Math.max(0, ...kept.versions.map((each) => each.n)) + 1;
        const versions = [...kept.versions, { n, at: this.#now(), note: note.slice(0, 200), tool: checked }];

        while (versions.length > SITE_KEEP_VERSIONS) {
            versions.splice(versions.findIndex((each) => each.n !== n), 1);
        }

        mkdirSync(this.#toolsOf(pack.id), { recursive: true, mode: 0o700 });
        write(join(this.#toolsOf(pack.id), `${checked.name}.json`), { enabled: kept.enabled, current: n, versions });
        this.#changed();

        return this.needTool(pack.id, checked.name);
    }

    #update(site: string, name: string, change: (kept: ToolFile) => void): StoredTool {
        this.needTool(site, name);

        const kept = this.#file(site, name)!;

        change(kept);
        write(join(this.#toolsOf(site), `${name}.json`), kept);
        this.#changed();

        return this.needTool(site, name);
    }

    setEnabled(site: string, name: string, enabled: boolean): StoredTool {
        return this.#update(site, name, (kept) => {
            kept.enabled = enabled;
        });
    }

    /** Make the version before the current one current. */
    undo(site: string, name: string): StoredTool {
        return this.#update(site, name, (kept) => {
            const before = kept.versions.filter((each) => each.n < kept.current).sort((a, b) => b.n - a.n)[0];

            if (before === undefined) {
                throw new SiteError("setup", `${site} ${name} has no version before ${kept.current}.`);
            }

            kept.current = before.n;
        });
    }

    restore(site: string, name: string, n: number): StoredTool {
        return this.#update(site, name, (kept) => {
            if (!kept.versions.some((each) => each.n === n)) {
                throw new SiteError("setup", `${site} ${name} has no version ${n}.`);
            }

            kept.current = n;
        });
    }

    removeTool(site: string, name: string): void {
        this.needTool(site, name);
        rmSync(join(this.#toolsOf(site), `${name}.json`), { force: true });
        this.#changed();
    }
}
