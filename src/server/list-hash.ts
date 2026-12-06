// A short hash of the session list's JSON, the same as the web app's (`web/list-hash.js`, kept equal by
// `test/list-hash.test.ts`): a tab that connects names the list it holds (`sl`), and gets none when it is the same
// (PP-491). Each switch of session opens a new stream, which sent the whole list again: 100 KB with 400 sessions.

/** FNV-1a over the text's UTF-16 code units, in base 36, then its length: a mismatch only sends the list again. */
export function listHash(text: string): string {
    let hash = 0x811c9dc5;

    for (let at = 0; at < text.length; at++) {
        hash ^= text.charCodeAt(at);
        hash = Math.imul(hash, 0x01000193);
    }

    return `${(hash >>> 0).toString(36)}.${text.length.toString(36)}`;
}
