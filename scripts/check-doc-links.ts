/**
 * Relative links in the READMEs and docs/features.md (PP-678): each link or image that is not a web address must name
 * a file or folder that exists in the repository, and a `#part` must be a heading of that Markdown file, slugged as
 * GitHub slugs it (lower case, punctuation dropped, spaces to hyphens, a repeated heading -1, -2, …).
 *
 *   node scripts/check-doc-links.ts            the files below
 *   node scripts/check-doc-links.ts a.md b.md  other Markdown files
 *
 * `npm run check` runs it: a broken link fails, with its file and line.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const files = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["README.md", "README.vi.md", "README.zh-CN.md", "docs/features.md"];

/** A heading's anchor as GitHub makes it. */
export function slug(heading: string): string {
    return heading
        .replace(/<[^>]+>/g, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[`*~]/g, "")
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-");
}

/** The anchors of a Markdown file, outside code fences. */
export function anchors(text: string): Set<string> {
    const seen = new Map<string, number>();
    const out = new Set<string>();
    let fenced = false;

    for (const line of text.split("\n")) {
        if (/^\s*```/.test(line)) {
            fenced = !fenced;
            continue;
        }
        const heading = !fenced && /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);

        if (!heading) {
            continue;
        }
        const base = slug(heading[1] ?? "");
        const count = seen.get(base) ?? 0;

        out.add(count === 0 ? base : `${base}-${count}`);
        seen.set(base, count + 1);
    }

    for (const [, id = ""] of text.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) {
        out.add(id);
    }

    return out;
}

/** The links of a Markdown file with their lines: `[x](target)`, `![x](target)`, `src="target"`, `href="target"`. */
export function links(text: string): { line: number; target: string }[] {
    const out: { line: number; target: string }[] = [];
    let fenced = false;

    text.split("\n").forEach((line, index) => {
        if (/^\s*```/.test(line)) {
            fenced = !fenced;
            return;
        }
        if (fenced) {
            return;
        }
        const plain = line.replace(/`[^`]*`/g, "");

        for (const [, target = ""] of plain.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
            out.push({ line: index + 1, target });
        }
        for (const [, target = ""] of plain.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
            out.push({ line: index + 1, target });
        }
    });

    return out;
}

const problems: string[] = [];
let checked = 0;

for (const file of files) {
    const path = resolve(root, file);
    const text = readFileSync(path, "utf8");

    for (const { line, target } of links(text)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
            continue;
        }
        checked += 1;
        const [part = "", hash] = target.split("#", 2);
        const into = part === "" ? path : resolve(dirname(path), decodeURIComponent(part));
        const where = `${file}:${line}`;

        if (!existsSync(into)) {
            problems.push(`${where}: ${target}: no ${relative(root, into)}`);
            continue;
        }
        if (hash === undefined || hash === "") {
            continue;
        }
        if (statSync(into).isDirectory() || !into.endsWith(".md")) {
            problems.push(`${where}: ${target}: #${hash} in a file that is not Markdown`);
            continue;
        }
        if (!anchors(readFileSync(into, "utf8")).has(decodeURIComponent(hash))) {
            problems.push(`${where}: ${target}: no heading #${hash} in ${relative(root, into)}`);
        }
    }
}

if (problems.length > 0) {
    console.error(`check-doc-links: ${problems.length} broken of ${checked} relative links\n${problems.join("\n")}`);
    process.exit(1);
}
console.log(`check-doc-links: ${checked} relative links in ${files.length} files, all found (${files.map((each) => join(each)).join(", ")})`);
