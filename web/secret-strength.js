// Whether a secret's value can be told apart from ordinary text (PP-657), for the server, which hides only those in
// output (src/server/secrets.ts), and for the cards that save one, which warn as it is typed (Settings › Secrets,
// `secret_request`'s card). A value that ordinary text holds too (a Google address, a path, words) would hide that text
// wherever it shows; such a value is kept and used, but not hidden.

/** Values shorter than this are not hidden: so short a string turns up in ordinary text by chance. */
export const SAFE_LENGTH = 12;
/**
 * How many bits of randomness a value needs to be hidden, as `randomBits` counts them: about a 6-character random
 * token's. Words, paths, hosts and their punctuation count nothing; letters that are no word, and digits, count.
 */
export const MIN_RANDOM_BITS = 28;

/**
 * The letter pairs ordinary words are made of: the 286 most common pairs in the app's English documents (DESIGN.md and
 * docs/), 99% of every pair there. A random string's letters make other pairs 58% of the time.
 */
const COMMON =
    "abacadafagaiakalamanaparasatauavawaybabebiblbobrbsbubycacccechcickclcocpcrcsctcudadddedgdidldodrdsdudyeaebecedeeefegeielemeneoepeqeresetevewexeyfafefffiflfofrftfugageghgiglgngogrgsguhahehihohrhthuhyiaibicidieifigikiliminioipirisitivixizjejskakekiksktlaldlelflilllolsltlulymambmcmdmemimlmmmompmsmunancndnenfngninknlnnnonpnsntnunvnyoaobocodoeofogoiojokolomonoooporosotouovowoxpapdpephpiplpoppprpsptpupxpyqurarcrdrergrirkrlrmrnrorrrsrtrurvrysascseshsiskslsmsospsrssstsuswsytatctethtitltmtotptrtstttutwtyuaubucudueuguiulumunupurusutuxvavevivowawewhwiwnwowrwsxexpxtyeyoypysytze";
const PAIRS = new Set(COMMON.match(/../g));
const LETTER_BITS = Math.log2(26);
const DIGIT_BITS = Math.log2(10);
/** A text's pieces: a word (`Google`, `google`, `API`), or a run of digits. Anything else separates them. */
const CHUNK = /[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[0-9]+/g;
const ALNUM = /[A-Za-z0-9]/;

/** Whether lowercase letters make a word: its letter pairs are common ones, but for one in five. */
function wordLike(word) {
    let uncommon = 0;

    for (let at = 0; at + 1 < word.length; at++) {
        if (!PAIRS.has(word.slice(at, at + 2))) {
            uncommon++;
        }
    }

    return uncommon <= Math.floor((word.length - 1) / 5);
}

/**
 * How random a text looks, in bits: each digit counts log2(10); the letters of a piece that is no word log2(26) each. A
 * word counts nothing: one of 3 letters or more whose letter pairs are common; one of 2 in lowercase, standing alone
 * (`us`, `my`); punctuation nothing either. A random token of 12 characters counts 40 bits or more, a URL's path or a
 * sentence about none.
 */
export function randomBits(text) {
    let bits = 0;

    for (const match of text.matchAll(CHUNK)) {
        const chunk = match[0];

        if (chunk.charCodeAt(0) <= 57) {
            bits += chunk.length * DIGIT_BITS;
            continue;
        }

        const word = chunk.toLowerCase();
        const alone =
            chunk === word && !ALNUM.test(text[match.index - 1] ?? "") && !ALNUM.test(text[match.index + chunk.length] ?? "");
        const isWord = word.length >= 3 ? wordLike(word) : word.length === 2 && alone && PAIRS.has(word);

        if (!isWord) {
            bits += word.length * LETTER_BITS;
        }
    }

    return bits;
}

/** A URL: its scheme, its authority (userinfo, host, port), and the rest. */
const URL_PARTS = /^[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/([^/?#\s]*)(.*)$/s;
/** A host or domain name (`oauth2.googleapis.com`, `localhost:8080`), and the path after it. */
const HOST_PARTS = /^((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}|localhost)(?::[0-9]{1,5})?([/?#].*)?$/s;
const EMAIL = /^[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,63}$/;

/**
 * Why a value would not be hidden in output, or undefined when it would be: `short` (under `SAFE_LENGTH` characters);
 * `address` (a URL, host, domain or email address whose path and query hold no token: hosts show in ordinary output, and
 * public ones such as `*.google.com` in much of it); `words` (words, a path or numbers, with fewer than
 * `MIN_RANDOM_BITS` bits of randomness). A URL with a password in it, or a token in its path or query, is hidden.
 */
export function plainReason(value) {
    const text = String(value ?? "").trim();

    if (text.length < SAFE_LENGTH) {
        return "short";
    }

    const url = URL_PARTS.exec(text);

    if (url !== null) {
        const authority = url[1] ?? "";
        const userinfo = authority.includes("@") ? authority.slice(0, authority.lastIndexOf("@")) : "";

        // A password in it (`https://user:password@host`) is a secret, whatever it looks like.
        if (/:[^:]/.test(userinfo)) {
            return undefined;
        }

        return randomBits(`${userinfo} ${url[2] ?? ""}`) < MIN_RANDOM_BITS ? "address" : undefined;
    }

    const host = HOST_PARTS.exec(text);

    if (host !== null) {
        return randomBits(host[2] ?? "") < MIN_RANDOM_BITS ? "address" : undefined;
    }

    if (EMAIL.test(text)) {
        return "address";
    }

    return randomBits(text) < MIN_RANDOM_BITS ? "words" : undefined;
}
