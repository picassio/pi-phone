/**
 * The order of releases (PP-734). Builds merged minutes apart run together and reach the release job in any order, so
 * the job (.github/workflows/build-apk.yml) runs one at a time (its `concurrency` group) and, holding it, asks
 *
 *   node scripts/releases.ts order <owner/repo> <run number>     >> "$GITHUB_OUTPUT"
 *
 * which prints `previous=build-<n>` (the highest build below this one: the notes start there) and `ahead=build-<n>`
 * (the highest build at or above this one, already released: this build is older code and is not released, so the
 * latest release, which phones update from, is always the newest build). Each is empty when there is none.
 *
 *   node scripts/releases.ts stale <owner/repo> <keep>
 *
 * prints the builds' tags past the newest <keep>, by build number, for the job to delete.
 */
import { execFileSync } from "node:child_process";

/** A build's number from its tag `build-<n>`; none for another tag. */
export function buildNumber(tag: string): number | undefined {
    const match = /^build-(\d+)$/.exec(tag);

    return match === null ? undefined : Number(match[1]);
}

/** The builds among the tags, highest number first. */
function builds(tags: readonly string[]): { tag: string; number: number }[] {
    return tags
        .flatMap((tag) => {
            const number = buildNumber(tag);

            return number === undefined ? [] : [{ tag, number }];
        })
        .sort((a, b) => b.number - a.number);
}

/** For build <number>: the highest release below it, and the highest at or above it. */
export function releaseOrder(tags: readonly string[], number: number): { previous?: string; ahead?: string } {
    const all = builds(tags);
    const previous = all.find((build) => build.number < number);
    const ahead = all.find((build) => build.number >= number);

    return { ...(previous === undefined ? {} : { previous: previous.tag }), ...(ahead === undefined ? {} : { ahead: ahead.tag }) };
}

/** The builds' tags past the newest <keep>, by build number. Other tags are left alone. */
export function staleReleases(tags: readonly string[], keep: number): string[] {
    return builds(tags)
        .slice(keep)
        .map((build) => build.tag);
}

/** The repository's releases' tags (`gh`; its error stops the job). */
function releaseTags(repo: string): string[] {
    return execFileSync("gh", ["release", "list", "--repo", repo, "--limit", "100", "--json", "tagName", "--jq", ".[].tagName"], {
        encoding: "utf8",
    })
        .split("\n")
        .filter(Boolean);
}

function positive(text: string | undefined, name: string): number {
    const number = Number(text);

    if (!Number.isInteger(number) || number <= 0) {
        throw new Error(`${name} must be a positive whole number, not ${JSON.stringify(text)}`);
    }

    return number;
}

if (import.meta.main) {
    const [command, repo, value] = process.argv.slice(2);

    if ((command !== "order" && command !== "stale") || repo === undefined) {
        throw new Error("usage: node scripts/releases.ts order <owner/repo> <run number> | stale <owner/repo> <keep>");
    }

    if (command === "order") {
        const { previous, ahead } = releaseOrder(releaseTags(repo), positive(value, "the run number"));

        process.stdout.write(`previous=${previous ?? ""}\nahead=${ahead ?? ""}\n`);
    } else {
        const stale = staleReleases(releaseTags(repo), positive(value, "keep"));

        process.stdout.write(stale.map((tag) => `${tag}\n`).join(""));
    }
}
