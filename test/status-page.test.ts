// The app's failure screen (android/app/src/main/assets/status.html, shown by MainActivity): the log's last error is
// found for the top of the screen, a crash (a FATAL line from src/server/fatal.ts) before any other error, with the
// stack under it (PP-198: "server exited with code 1" with the error below the fold of a box showing the log's top).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { fatalText } from "../src/server/fatal.ts";

const page = readFileSync(join(import.meta.dirname, "../android/app/src/main/assets/status.html"), "utf8");

/** The page's `lastError`, run as the page has it. */
const lastError = (() => {
    const script = /<\/main><script>([\s\S]*)<\/script>/.exec(page)![1]!;
    const context = createContext({ copy: {}, share: {}, restart: {}, window: {} });

    runInContext(script, context);

    return context.lastError as (log: string) => string;
})();

const crash = fatalText(new TypeError("Cannot read properties of undefined (reading 'data')"), "uncaughtException").replace(/\n$/, "");

test("a crash is the last error, with its stack, even with image guard lines and other errors after it", () => {
    const log = [
        "Pi Pocket is running.",
        "Unhandled rejection: Error: a tool failed",
        ...Array.from({ length: 40 }, () => "image guard: scaled 1/15 image(s) over 2000 px for anthropic/claude-opus-5-5"),
        crash,
        "Server error: Error: listen EADDRINUSE",
    ].join("\n");
    const found = lastError(log);

    assert.match(found, /^FATAL .*: pi-phone stopped on an uncaught exception:\nTypeError: Cannot read properties of undefined \(reading 'data'\)\n\s+at /);
    assert.ok(!found.includes("image guard"), found);
    assert.ok(!found.includes("EADDRINUSE"), "the crash, not what came after it");
});

test("without a crash, the last line that looks like an error, with what is indented under it", () => {
    const log = ["Pi Pocket is running.", "Error: the first", "image guard: scaled 2 image(s)", "Unhandled rejection: RangeError: WebAssembly.Memory(): could not allocate memory", "    at Photon.prepare (node.js:12:3)", "    at next (node.js:20:1)"].join("\n");

    assert.equal(lastError(log), "Unhandled rejection: RangeError: WebAssembly.Memory(): could not allocate memory\n    at Photon.prepare (node.js:12:3)\n    at next (node.js:20:1)");
});

test("V8 running out of memory counts as a crash", () => {
    assert.match(lastError("Error: before\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\nimage guard: scaled 1 image(s)"), /^FATAL ERROR: Reached heap limit/);
});

// PP-656, the owner's phone on 2026-12-12: the server ran for a day; the screen's LAST ERROR was a session's answer that
// failed (Antigravity's license refusal), not the server's.
const refusal = '[error] No answer (model_error): "Google Antigravity (403): PERMISSION_DENIED: The selected license is not valid. Please choose another license."';
const running = ["", "pi-phone is running.", "  since:    2026-12-11T07:33:45.578Z (pid 23788)", "  data:     /data/user/0/io.piphone/files/home/.pi-pocket", ""];

test("a session's failed answer (a model's or a provider's error) is never the last error", () => {
    const log = [
        ...running,
        "google-antigravity~tuanlh-ent: background fetchConfig failed: Google Antigravity (403): PERMISSION_DENIED: The selected license is not valid.",
        refusal,
        "2026-12-12T10:40:01.000Z [error] No answer (model_error): \"Connection error.: read ECONNRESET\"",
        "[error] No answer (reset)",
        "[error] Wiki capture of session #925119 failed: model_error: 429 too many requests",
        "pi-phone slow: 2026-12-12T11:05:17.039Z 276 ms sqlite all",
    ].join("\n");

    assert.equal(lastError(log), "");
});

test("errors from before the newest start are not the last error: after the app's start line, else the server's", () => {
    const before = ["Unhandled rejection: Error: from the start before", "    at old (old.js:1:1)", crash];

    // The app's line before each start (PiService.START_MARK): what came before it is an earlier start's.
    assert.equal(lastError([...before, ...running, "pi-phone app: 2026-12-12T11:07:30.100Z starting the server (start 2)", "image guard: scaled 1 image(s)"].join("\n")), "");
    // An older log, without the app's line: from the server's "is running" on.
    assert.equal(lastError([...before, ...running, refusal].join("\n")), "");
    // A start that fails before it runs: its error, after the app's start line, with what came before left out.
    const failed = [...running, "Unhandled rejection: Error: old", "pi-phone app: 2026-12-12T11:07:30.100Z starting the server (start 3)", "LockHeldError: pi-phone is still stopping its earlier server (pid 15635), so it cannot start. Restart the app.", "    at takeLock (lock.ts:349:15)", "pi-phone app: 2026-12-12T11:07:31.000Z the runtime failed (start 3): java.io.IOException: server exited with code 1"];

    assert.equal(lastError(failed.join("\n")), "LockHeldError: pi-phone is still stopping its earlier server (pid 15635), so it cannot start. Restart the app.\n    at takeLock (lock.ts:349:15)");
});

test("the app's own lines are not the last error: the screen's note says the app's reason", () => {
    assert.equal(lastError([...running, "pi-phone app: 2026-12-12T11:07:31.000Z the app shows a failure: The runtime failed: java.io.IOException: server exited with code 0"].join("\n")), "");
});

test("a log with no error has none", () => {
    assert.equal(lastError("Pi Pocket is running.\nimage guard: scaled 15 image(s) over 2000 px for anthropic/claude-opus-5-5"), "");
});

test("the page has Copy log and Share log, and the log box scrolled to its end", () => {
    assert.match(page, /PiPhoneApp\.copyLog\(\)/);
    assert.match(page, /PiPhoneApp\.shareLog\(\)/);
    assert.match(page, /log\.scrollTop = log\.scrollHeight/);
});

test("the page has Restart pi-phone, which calls the app", () => {
    assert.match(page, /PiPhoneApp\.restart\(\)/);
});

test("the page's start line is the one PiService writes before each start", () => {
    const service = readFileSync(join(import.meta.dirname, "../android/app/src/main/java/io/piphone/PiService.java"), "utf8");
    const mark = /START_MARK = "([^"]+)"/.exec(service)?.[1];

    assert.equal(mark, "starting the server");
    assert.equal(lastError(["Error: before", `pi-phone app: 2026-12-13T01:00:00.000Z ${mark} (start 1)`].join("\n")), "");
});
