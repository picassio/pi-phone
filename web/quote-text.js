// A reply to passages of Pi's answers (from pi-pocket, PP-345; several at once, PP-576): each passage goes first as a
// Markdown quote of its own, in order, then what the person wrote; the conversation shows such a message with each
// passage as a quote block.

/** The most of a passage that goes into a message. */
export const QUOTE_MAX = 1500;

/** A passage as quote lines ("> …"), cut at QUOTE_MAX characters. */
function quoteLines(passage) {
    const text = passage.trim().replace(/\r\n?/g, "\n");
    const cut = text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX).trimEnd()}…` : text;

    return cut
        .split("\n")
        .map((line) => (line === "" ? ">" : `> ${line}`))
        .join("\n");
}

/** The message to send: the quoted passage, a blank line, then the reply. */
export function withQuote(passage, reply) {
    return passage ? withQuotes([passage], reply) : reply;
}

/**
 * The message to send with several passages (pi-pocket #306's Separate strips): each a quote of its own, in order, a
 * blank line after each (two quotes on lines in a row would be one), then the reply.
 */
export function withQuotes(passages, reply) {
    const quoted = passages.filter((passage) => passage && passage.trim() !== "");

    return quoted.length === 0 ? reply : [...quoted.map(quoteLines), reply].join("\n\n").trimEnd();
}

const LEADING_QUOTE = /^((?:>[^\n]*(?:\n|$))+)\n*/;

/**
 * A message that starts with quotes, split into their passages (each run of quote lines, in order; a blank line parts
 * two) and the rest; null when it starts with none.
 */
export function splitQuotes(text) {
    const passages = [];
    let rest = text;

    for (let match = LEADING_QUOTE.exec(rest); match; match = LEADING_QUOTE.exec(rest)) {
        passages.push(
            match[1]
                .replace(/\n$/, "")
                .split("\n")
                .map((line) => line.replace(/^> ?/, ""))
                .join("\n"),
        );
        rest = rest.slice(match[0].length);
    }

    return passages.length === 0 ? null : { passages, rest };
}

/** A message that starts with quote lines: its first passage and the rest (other quotes too); null when it has none. */
export function splitQuote(text) {
    const match = LEADING_QUOTE.exec(text);

    return match ? { passage: splitQuotes(match[1]).passages[0], rest: text.slice(match[0].length) } : null;
}
