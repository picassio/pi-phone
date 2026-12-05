/**
 * Deleting an artifact (PP-573, from pi-pocket #365 and #396): one commit removes its index entry, retires the body of
 * every version (current-only documents, so their stored revisions go with them), and takes it off every person's rail
 * (kept pages, PP-370). A restart finds it all there or all gone. Its number of versions stays in `ended`, so a new
 * artifact with that id starts after it and a number never names two pages. Pi's messages that published it stay, as
 * history. Pi deletes one with app_action artifacts.delete, after the person's card.
 */
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import { ArtifactBodyDoc, ArtifactsDoc, KeptPagesDoc } from "./docs.ts";
import { HttpError } from "./errors.ts";

type Index = { items: Record<string, { versions: { version: number }[] }>; ended?: Record<string, number> };

/** One past its newest version, or past the last one it had before it was deleted. */
export function nextVersion(doc: Index, id: string): number {
    const newest = Object.hasOwn(doc.items, id) ? (doc.items[id]!.versions.at(-1)?.version ?? 0) : 0;
    const ended = doc.ended !== undefined && Object.hasOwn(doc.ended, id) ? doc.ended[id]! : 0;

    return Math.max(newest, ended) + 1;
}

/**
 * Retire one artifact of a conversation (`only`), or all of them (null: its session is removed), in the caller's commit.
 * Answers how many versions went.
 */
export async function retireArtifacts(tx: Tx, conversation: ConversationId, only: string | null): Promise<number> {
    const index = await tx.doc(ArtifactsDoc, conversation);

    if (only !== null && !Object.hasOwn(index.items, only)) {
        throw new HttpError(404, "No such artifact");
    }

    const gone = only === null ? Object.keys(index.items) : [only];
    let count = 0;

    for (const artifact of gone) {
        const last = nextVersion(index, artifact) - 1;

        for (const each of index.items[artifact]!.versions) {
            await tx.retireDoc(ArtifactBodyDoc, conversation, `${artifact}@${each.version}`);
            count += 1;
        }

        delete index.items[artifact];
        index.ended ??= {};
        index.ended[artifact] = last;
    }

    if (gone.length > 0) {
        const kept = await tx.doc(KeptPagesDoc);

        for (const [user, pages] of Object.entries(kept.users)) {
            const left = pages.filter((page) => page.conversation !== Number(conversation) || !gone.includes(page.artifact));

            if (left.length !== pages.length) {
                kept.users[user] = left;
            }
        }
    }

    return count;
}
