// No CSS animation loops in the app's own stylesheets (PP-363): a running one keeps the WebView drawing at the display's
// rate, which heated the phone while the app was on screen. What lives on the page moves with the app's ticker
// (`web/tick.js`, variables on the moving elements alone, PP-610) instead.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const web = new URL("../web/", import.meta.url).pathname;

/** The app's stylesheets: style.css, every theme's, and those of the drop-ins that come with pi-phone (the Grid's, PP-701). */
function sheets(): string[] {
    const themes = join(web, "themes");
    const bundled = new URL("../src/extensions-bundled/", import.meta.url).pathname;
    const found = [
        join(web, "style.css"),
        ...readdirSync(bundled, { recursive: true, encoding: "utf8" })
            .filter((name) => name.endsWith(".css"))
            .map((name) => join(bundled, name)),
    ];

    for (const theme of readdirSync(themes, { withFileTypes: true }).filter((each) => each.isDirectory())) {
        for (const file of readdirSync(join(themes, theme.name)).filter((name) => name.endsWith(".css"))) {
            found.push(join(themes, theme.name, file));
        }
    }

    return found;
}

test("no stylesheet of the app has an animation that loops", () => {
    const found: string[] = [];

    for (const path of sheets()) {
        readFileSync(path, "utf8")
            .split("\n")
            .forEach((line, index) => {
                // `infinite`, or a count of rounds other than one (a count of 2 or more is a loop that ends late).
                if (/\binfinite\b/.test(line) || /animation-iteration-count\s*:(?!\s*1\b)/.test(line)) {
                    found.push(`${path.slice(web.length)}:${index + 1}: ${line.trim()}`);
                }
            });
    }

    assert.deepEqual(found, [], "move it with the ticker (web/tick.js) instead");
});

test("the ticker restyles only what moves: nothing it sets is read from <html>", () => {
    const found: string[] = [];

    for (const path of sheets()) {
        readFileSync(path, "utf8")
            .split("\n")
            .forEach((line, index) => {
                // A value on <html> changed 30 times a second would restyle the whole page each time (PP-610).
                if (/\[data-tick\b/.test(line)) {
                    found.push(`${path.slice(web.length)}:${index + 1}: ${line.trim()}`);
                }
            });
    }

    const tick = readFileSync(join(web, "tick.js"), "utf8");

    assert.deepEqual(found, []);
    assert.doesNotMatch(tick, /\broot\.(dataset\.\w+\s*=(?!=)|style\b|classList\b|setAttribute\b)|delete root\./, "the ticker sets nothing on <html>");
});

test("no script of the app starts an animation that loops", () => {
    const found: string[] = [];

    const scripts = [...readdirSync(web), ...readdirSync(join(web, "sheets")).map((each) => join("sheets", each))];

    for (const name of scripts.filter((each) => each.endsWith(".js"))) {
        readFileSync(join(web, name), "utf8")
            .split("\n")
            .forEach((line, index) => {
                if (/iterations\s*:\s*Infinity|\binfinite\b/.test(line)) {
                    found.push(`${name}:${index + 1}: ${line.trim()}`);
                }
            });
    }

    assert.deepEqual(found, []);
});
