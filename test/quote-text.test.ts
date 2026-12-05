// A reply to a selected passage (web/quote-text.js, PP-345 from pi-pocket): the passage goes out as a Markdown quote and
// shows as one.
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: plain JS, no types.
import { QUOTE_MAX, splitQuote, splitQuotes, withQuote, withQuotes } from "../web/quote-text.js";

test("a quoted passage goes out first, and reads back as it was", () => {
    const sent = withQuote("first line\n\nthird line", "why?");

    assert.equal(sent, "> first line\n>\n> third line\n\nwhy?");
    assert.deepEqual(splitQuote(sent), { passage: "first line\n\nthird line", rest: "why?" });
});

test("with no passage the reply goes out as it is, and a plain message shows no quote", () => {
    assert.equal(withQuote(null, "hello"), "hello");
    assert.equal(splitQuote("hello > not a quote"), null);
});

test("several passages go out first, each a quote of its own in order, and read back as they were (PP-576)", () => {
    const sent = withQuotes(["first passage", "second\n\nwith a gap", "third"], "why all three?");

    assert.equal(sent, "> first passage\n\n> second\n>\n> with a gap\n\n> third\n\nwhy all three?");
    assert.deepEqual(splitQuotes(sent), {
        passages: ["first passage", "second\n\nwith a gap", "third"],
        rest: "why all three?",
    });
    // Quotes alone, with no words after them.
    assert.deepEqual(splitQuotes(withQuotes(["a", "b"], "")), { passages: ["a", "b"], rest: "" });
    // A quote line later in the words is the person's own text.
    assert.deepEqual(splitQuotes("> a\n\nwords\n\n> mine"), { passages: ["a"], rest: "words\n\n> mine" });
    assert.equal(splitQuotes("no quote"), null);
    assert.equal(withQuotes([], "hello"), "hello");
    assert.equal(withQuotes(["one"], "x"), withQuote("one", "x"));
    // The first passage alone, as before: the second stays in the rest.
    assert.deepEqual(splitQuote("> a\n\n> b\n\nc"), { passage: "a", rest: "> b\n\nc" });
});

test("a long passage is cut", () => {
    const sent = withQuote("x".repeat(QUOTE_MAX + 500), "ok");

    assert.ok(sent.length < QUOTE_MAX + 20);
    assert.ok(sent.includes("…"));
});
