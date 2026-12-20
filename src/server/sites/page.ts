/**
 * What a site tool runs in its work tab's own world (PP-670): the site's own request with the page's cookies and
 * origin, and for UI tools the page's controls found by role and name, typed into, and read. Each is an expression
 * `SiteTab.evaluate` runs; values come back as JSON. Every page here is a site's, so nothing it holds goes into code:
 * values are passed as JSON.
 */

/** The most of an answer read, in characters. */
export const ANSWER_MAX = 4 * 1024 * 1024;

export type Fetched = { status: number; type: string; text: string; cut: boolean } | { error: string };

/** One request as the page makes it (`credentials: include`): its status, type and text (cut at `ANSWER_MAX`). */
export function fetchScript(request: { method: string; url: string; body?: string; contentType?: string }): string {
    return `(async () => {
        const request = ${JSON.stringify(request)};
        try {
            const init = { method: request.method, credentials: "include" };
            if (request.body !== undefined) {
                init.body = request.body;
                init.headers = { "content-type": request.contentType || "application/x-www-form-urlencoded" };
            }
            const response = await fetch(request.url, init);
            const text = await response.text();
            return { status: response.status, type: response.headers.get("content-type") || "", text: text.slice(0, ${ANSWER_MAX}), cut: text.length > ${ANSWER_MAX} };
        } catch (error) {
            return { error: String(error && error.message || error) };
        }
    })()`;
}

/**
 * The page's controls a person sees, with their role and name as Pi's browser reads them (a sketch of it: the
 * element's role, else its tag's; its aria-label, labelled-by text, label, placeholder, title, alt, value or text).
 * Shared by the scripts below as `controls()`.
 */
const CONTROLS = `
    const layout = document.documentElement.getBoundingClientRect().width > 0;
    const shown = (el) => {
        if (el.hidden || el.closest("[hidden],[aria-hidden=true]")) return false;
        if (!layout) return true;
        const box = el.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== "hidden" && style.display !== "none";
    };
    const roleOf = (el) => {
        const given = el.getAttribute("role");
        if (given) return given.split(" ")[0];
        const tag = el.tagName.toLowerCase();
        if (tag === "a") return "link";
        if (tag === "button" || tag === "summary") return "button";
        if (tag === "select") return "combobox";
        if (tag === "textarea") return "textbox";
        if (tag === "input") {
            const type = (el.getAttribute("type") || "text").toLowerCase();
            if (["button", "submit", "reset", "image"].includes(type)) return "button";
            if (type === "checkbox") return "checkbox";
            if (type === "radio") return "radio";
            if (type === "search") return "searchbox";
            return "textbox";
        }
        if (el.isContentEditable || el.getAttribute("contenteditable") === "true") return "textbox";
        return tag;
    };
    const squeeze = (text) => String(text || "").replace(/\\s+/g, " ").trim();
    const nameOf = (el) => {
        const label = el.getAttribute("aria-label");
        if (label) return squeeze(label);
        const by = el.getAttribute("aria-labelledby");
        if (by) {
            const text = by.split(" ").map((id) => document.getElementById(id)?.textContent || "").join(" ");
            if (squeeze(text)) return squeeze(text);
        }
        if (el.id) {
            const forIt = document.querySelector("label[for='" + el.id.replace(/'/g, "") + "']");
            if (forIt && squeeze(forIt.textContent)) return squeeze(forIt.textContent);
        }
        for (const name of ["placeholder", "title", "alt"]) {
            const value = el.getAttribute(name);
            if (value) return squeeze(value);
        }
        const tag = el.tagName.toLowerCase();
        if (tag === "input" && ["button", "submit", "reset"].includes((el.getAttribute("type") || "").toLowerCase())) return squeeze(el.value || el.getAttribute("value"));
        return squeeze(el.textContent).slice(0, 120);
    };
    const SELECTOR = "a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=searchbox],[role=textbox],[role=combobox],[role=checkbox],[role=switch],[contenteditable=true]";
    const controls = () => [...document.querySelectorAll(SELECTOR)].filter(shown).map((el) => ({ el, role: roleOf(el), name: nameOf(el) }));
`;

/** The controls in view, for the model learning a UI tool: role and name, the first `max`. */
export function controlsScript(max: number): string {
    return `(() => {
        ${CONTROLS}
        const seen = new Set();
        const out = [];
        for (const each of controls()) {
            const key = each.role + "|" + each.name;
            if (each.name === "" || seen.has(key)) continue;
            seen.add(key);
            out.push({ role: each.role, name: each.name });
            if (out.length >= ${max}) break;
        }
        return { url: location.href, title: document.title, controls: out, text: String(document.body?.innerText ?? document.body?.textContent ?? "").replace(/\\s+/g, " ").trim().slice(0, 1500) };
    })()`;
}

export const TARGET = "data-pi-site-target";

/**
 * Find the control of `role` (any, when none) named `name` (the same name first, else one whose name holds it),
 * mark it, bring it into view, and give its middle; null when none is there. `focus`: focus it and select its text.
 */
export function findScript(target: { role?: string; name: string }, focus: boolean): string {
    return `(() => {
        ${CONTROLS}
        const wanted = ${JSON.stringify(target)};
        const name = squeeze(wanted.name).toLowerCase();
        const roles = wanted.role === undefined ? undefined : (wanted.role === "textbox" || wanted.role === "searchbox" ? ["textbox", "searchbox", "combobox"] : [wanted.role]);
        const all = controls().filter((each) => roles === undefined || roles.includes(each.role));
        const found = all.find((each) => each.name.toLowerCase() === name) || all.find((each) => each.name.toLowerCase().includes(name));
        for (const old of document.querySelectorAll("[${TARGET}]")) old.removeAttribute("${TARGET}");
        if (!found) return null;
        const el = found.el;
        el.setAttribute("${TARGET}", "1");
        if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", inline: "center" });
        if (${focus}) {
            if (typeof el.focus === "function") el.focus();
            if (typeof el.select === "function") el.select();
        }
        const box = el.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2, role: found.role, name: found.name };
    })()`;
}

/** Whether the page shows `text`, or has an element `selector` finds. */
export function waitScript(wait: { text?: string; selector?: string }): string {
    return `(() => {
        const wait = ${JSON.stringify(wait)};
        if (wait.selector !== undefined && document.querySelector(wait.selector) === null) return false;
        if (wait.text !== undefined && !String(document.body?.innerText ?? document.body?.textContent ?? "").includes(wait.text)) return false;
        return true;
    })()`;
}

/** Each element `read.list` finds (at most `limit`), as its fields. A bad selector comes back as `{ error }`. */
export function readScript(read: { list: string; fields: Record<string, string>; limit?: number }): string {
    return `(() => {
        const read = ${JSON.stringify(read)};
        const squeeze = (text) => String(text || "").replace(/\\s+/g, " ").trim();
        const field = (item, spec) => {
            const at = spec.lastIndexOf("@");
            const selector = at === -1 ? spec : spec.slice(0, at);
            const attr = at === -1 ? undefined : spec.slice(at + 1);
            const el = selector === "" ? item : item.querySelector(selector);
            if (el === null) return null;
            if (attr !== undefined) {
                const value = el.getAttribute(attr);
                if (value !== null && (attr === "href" || attr === "src") && typeof URL === "function") {
                    try { return new URL(value, location.href).href; } catch { return value; }
                }
                return value;
            }
            return squeeze(el.innerText ?? el.textContent);
        };
        let items;
        try {
            items = [...document.querySelectorAll(read.list)];
        } catch (error) {
            return { error: String(error && error.message || error) };
        }
        return { items: items.slice(0, read.limit ?? 20).map((item) => Object.fromEntries(Object.entries(read.fields).map(([name, spec]) => [name, field(item, spec)]))), found: items.length };
    })()`;
}
