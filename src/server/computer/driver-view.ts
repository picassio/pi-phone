/**
 * What Pi reads of a computer-use driver (PP-692), in the words it reads ocu's (`computer-outline.ts`), so Pi works as
 * it did: a window's elements numbered `[n]`, their role, label, value, states and frame, password fields marked
 * `[password]`, the element in focus. The numbers are pi-phone's: each of an app's refs (`e12`, which names the same
 * element for as long as it lives) gets one the first time a read shows it and keeps it while the session's driver
 * runs, so a number never names another element. Also here: what an action changed around it (the surroundings), and a
 * driver's refusals in Pi's words.
 */
import type { ComputerElement, ComputerOutline } from "../computer-outline.ts";
import type { DriverElement, DriverTree, Surroundings } from "./backend.ts";
import type { DriverFailure } from "./driver-client.ts";

/** How much of a value a read shows, and with `full`. */
export const VALUE_SHOWN = 500;
export const VALUE_FULL = 20_000;
/** How many elements a read asks for, and with `full`. */
export const READ_LIMIT = 300;
export const READ_FULL = 2000;

/** Roles whose value is a toggle's (`0`, `1`, `mixed`): shown as the state checked. */
const TOGGLES = new Set(["CheckBox", "Switch", "Button", "MenuItem", "MenuButton", "RadioButton"]);

/** Each app's refs numbered for Pi, while one driver runs. */
export class RefNumbers {
    readonly #apps = new Map<string, { next: number; byRef: Map<string, number>; byNumber: Map<number, string> }>();

    #app(app: string) {
        let found = this.#apps.get(app);

        if (found === undefined) {
            found = { next: 1, byRef: new Map(), byNumber: new Map() };
            this.#apps.set(app, found);
        }

        return found;
    }

    /** The number of `ref` in `app`: its own, or the next one. */
    number(app: string, ref: string): number {
        const numbers = this.#app(app);
        const known = numbers.byRef.get(ref);

        if (known !== undefined) {
            return known;
        }

        const number = numbers.next++;

        numbers.byRef.set(ref, number);
        numbers.byNumber.set(number, ref);

        return number;
    }

    /** The ref a number names in `app`, if it names one. */
    ref(app: string, number: number): string | undefined {
        return this.#apps.get(app)?.byNumber.get(number);
    }

    /** The driver ended: its refs name nothing any more. */
    clear(): void {
        this.#apps.clear();
    }
}

/** Text of a window on one line. */
const oneLine = (text: string) => text.replace(/\r?\n/g, "\\n").replace(/[\t\r]/g, " ");

/** An element as Pi reads it, numbered. */
export type DriverRead = { outline: ComputerOutline; text: string };

export type ReadInput = {
    tree: DriverTree;
    numbers: RefNumbers;
    pid?: number;
    /** The app's other windows (its number, title). */
    others?: readonly { window: number; title: string }[];
    /** Someone uses the app now (`inFront`): its actions are refused. */
    inFront?: boolean;
    full?: boolean;
    limit?: number;
};

/** One element's parts: what it is (role, label, password), its value and states, as an element line has them. */
function partsOf(element: DriverElement, full: boolean) {
    const states = (element.states ?? []).filter((state) => state !== "password");
    const password = (element.states ?? []).includes("password");
    let value = element.value;

    if (value !== undefined && TOGGLES.has(element.role) && (value === "0" || value === "1")) {
        if (value === "1") {
            states.unshift("checked");
        }

        value = undefined;
    }

    const cut = full ? VALUE_FULL : VALUE_SHOWN;
    const length = element.valueLength ?? value?.length ?? 0;
    const shownValue =
        value === undefined || value === "" || password ? undefined : `${oneLine(value.length > cut ? `${value.slice(0, cut)}…` : value)}${length > cut ? ` (${length} characters)` : ""}`;
    const what = `${element.role}${element.label === undefined || element.label === "" ? "" : ` ${oneLine(element.label).slice(0, 300)}`}${password ? " [password]" : ""}`;

    return { what, value: shownValue, states, password };
}

/** A frame as an outline's line has it. */
const frameText = (at: readonly number[]) => `Frame: {x: ${Math.round(at[0] ?? 0)}, y: ${Math.round(at[1] ?? 0)}, width: ${Math.round(at[2] ?? 0)}, height: ${Math.round(at[3] ?? 0)}}`;

/** An element's line, numbered: `\t3 TextField Name Value: Ada States: focused Frame: {…}`. */
export function elementLine(number: number, element: DriverElement, full = false): string {
    const { what, value, states } = partsOf(element, full);

    return `\t${number} ${what}${value === undefined ? "" : ` Value: ${value}`}${states.length === 0 ? "" : ` States: ${states.join(", ")}`} ${frameText(element.at)}`;
}

/** An element as pi-phone checks actions against it (as `parseOutline` gives ocu's). */
export function elementOf(number: number, element: DriverElement, full = false): ComputerElement {
    const { what, value, states, password } = partsOf(element, full);

    return {
        index: number,
        what,
        name: what,
        ...(value === undefined ? {} : { value }),
        frame: { x: element.at[0] ?? 0, y: element.at[1] ?? 0, width: element.at[2] ?? 0, height: element.at[3] ?? 0 },
        password,
        ...(states.length === 0 ? {} : { states }),
    };
}

/** A window's read as Pi reads it: its numbered outline, and what pi-phone checks against. */
export function driverRead({ tree, numbers, pid, others = [], inFront = false, full = false, limit = full ? READ_FULL : READ_LIMIT }: ReadInput): DriverRead {
    const app = tree.app;
    const lines = [`App=${app}${pid === undefined ? "" : ` (pid ${pid})`}`, `Window: "${oneLine(tree.window.title)}", App: ${app}.`, `Window id: ${tree.window.window}`];

    if (others.length > 0) {
        lines.push(`Other windows: ${others.map((each) => `${each.window} "${oneLine(each.title).replace(/"/g, '\\"')}" (${app})`).join(", ")}`);
    }

    if (tree.locked === true) {
        lines.push("Screen locked: reading works, but clicks, keys and typing are refused until the owner unlocks it.");
    }

    if (inFront) {
        lines.push(`In front: someone is using ${app} now, so actions in it are refused until another app is in front.`);
    }

    if (!tree.window.onScreen) {
        lines.push("Not on screen: the window is minimised or off the screen.");
    }

    const elements: ComputerElement[] = [];
    let focused: ComputerElement | undefined;

    for (const element of tree.elements) {
        const number = numbers.number(app, element.ref);
        const read = elementOf(number, element, full);

        lines.push(elementLine(number, element, full));
        elements.push(read);

        if (focused === undefined && read.states?.includes("focused") === true && element.role !== "Window") {
            focused = read;
        }
    }

    if (tree.elements.length === 0) {
        lines.push("(no elements: the app shows nothing Pi can read here)");
    }

    if ((tree.more ?? 0) > 0) {
        lines.push(`More: ${tree.more} more elements than the ${limit} read${full ? "" : " (computer_screen with full: true reads more)"}.`);
    }

    if ((tree.scrolledOut ?? 0) > 0) {
        lines.push(`Scrolled out: ${tree.scrolledOut} elements are out of view (scroll to bring them in).`);
    }

    if (tree.cut === true) {
        lines.push("Cut short: the app was slow to answer, so the read stopped early.");
    }

    if (focused !== undefined) {
        lines.push("", `The focused UI element is ${focused.name}.`);
    }

    const at = tree.window.at;

    return {
        text: lines.join("\n"),
        outline: {
            app,
            window: tree.window.title,
            elements,
            ...(focused === undefined ? {} : { focused: focused.name }),
            focusedPassword: focused?.password === true,
            size: { width: at[2] ?? 0, height: at[3] ?? 0 },
            windowId: String(tree.window.window),
            ...(others.length === 0 ? {} : { otherWindows: others.map((each) => ({ id: String(each.window), title: each.title, app })) }),
        },
    };
}

/** What changed around an action (the app in front, the keyboard, the pointer, the windows' order), in words; null when nothing did. */
export function surroundingsChange(surroundings: { before: Surroundings; after: Surroundings } | undefined): string | null {
    if (surroundings === undefined) {
        return null;
    }

    const { before, after } = surroundings;
    const changes: string[] = [];

    if (before.front !== after.front) {
        changes.push(`in front: ${before.front || "nothing"} → ${after.front || "nothing"}`);
    }

    if (before.keyboard !== after.keyboard) {
        changes.push(`keyboard: ${before.keyboard} → ${after.keyboard}`);
    }

    if (before.pointer[0] !== after.pointer[0] || before.pointer[1] !== after.pointer[1]) {
        changes.push(`pointer: (${before.pointer.join(", ")}) → (${after.pointer.join(", ")})`);
    }

    if (before.windowOrder.join() !== after.windowOrder.join()) {
        changes.push("the windows' order changed");
    }

    return changes.length === 0 ? null : changes.join("; ");
}

/** The surroundings line every driver action's answer ends with. */
export function surroundingsLine(surroundings: { before: Surroundings; after: Surroundings } | undefined): string {
    if (surroundings === undefined) {
        return "Surroundings: not reported.";
    }

    const changed = surroundingsChange(surroundings);

    return changed === null
        ? `Surroundings: unchanged (in front: ${surroundings.after.front || "nothing"}; keyboard: ${surroundings.after.keyboard}).`
        : `Surroundings changed: ${changed}.`;
}

/** What an action's answer says besides what it did: a menu's items, the item taken, whether text arrived, notes. */
export function answerNotes(fields: Readonly<Record<string, unknown>>): string[] {
    const notes: string[] = [];
    const menu = fields.menu;

    if (typeof fields.chose === "string") {
        notes.push(`Chose ${JSON.stringify(fields.chose)}.`);
    }

    if (Array.isArray(menu)) {
        const items = (menu as { item?: unknown; disabled?: unknown }[]).map((each) => `${String(each.item)}${each.disabled === true ? " (disabled)" : ""}`);

        notes.push(`It opened a menu, closed again: ${items.join(", ") || "no items"}. Press again with choose: "<item>" to take one.`);
    }

    if (fields.arrived === "changed") {
        notes.push("The field shows other text than was typed (the app changed it as it came: a mask, a completion).");
    } else if (fields.arrived === "unknown") {
        notes.push("Whether the text arrived is unknown: the field's text cannot be read back.");
    }

    if (typeof fields.warning === "string") {
        notes.push(`Warning: ${fields.warning}`);
    }

    if (typeof fields.note === "string") {
        notes.push(fields.note);
    }

    if (fields.raised === true) {
        notes.push("Its window came above others.");
    }

    if (fields.pictureChanged === false) {
        notes.push("The window looks the same after the click.");
    }

    return notes;
}

/** Candidates of an `ambiguous` refusal, or of a label several elements fit, numbered as Pi reads them. */
export function candidatesText(app: string, candidates: readonly DriverElement[], numbers: RefNumbers): string {
    return candidates
        .slice(0, 12)
        .map((each) => `[${numbers.number(app, each.ref)}] ${partsOf(each, false).what}`)
        .join(", ");
}

/** The drivers' names of keys ocu spells otherwise (`Page_Down`, `Prior`, `KP_Enter`); the rest as given (case does not matter there). */
const KEY_NAMES: Record<string, string> = { page_down: "pagedown", next: "pagedown", page_up: "pageup", prior: "pageup", kp_enter: "return", esc: "escape", del: "delete" };

/** A key or chord as the drivers name it: `ctrl+Page_Down` is `ctrl+pagedown`. */
export function driverKey(key: string): string {
    const trimmed = key.trim();
    const plus = trimmed.lastIndexOf("+");
    // The plus key itself ends a chord: `ctrl++`.
    const [modifiers, main] = trimmed.length > 1 && trimmed.endsWith("+") ? [trimmed.slice(0, -1), "+"] : plus > 0 ? [trimmed.slice(0, plus + 1), trimmed.slice(plus + 1)] : ["", trimmed];

    return `${modifiers}${KEY_NAMES[main.toLowerCase()] ?? main}`;
}

/** A driver's refusal of an action in `app`, in Pi's words: what to do next. */
export function refusalText(failure: DriverFailure, app: string, machine: string, numbers: RefNumbers): string {
    const said = String(failure.fields.message ?? "").trim();
    const around = failure.fields.surroundings === undefined ? "" : ` ${surroundingsLine(failure.fields.surroundings as { before: Surroundings; after: Surroundings })}`;

    switch (failure.code) {
        case "in_use":
            return `${app} is in front on ${machine}: someone is using it, so Pi does not act in it. ${said.includes("stopped") ? "It stopped where it was." : "Nothing was done."} Try again once another app is in front, or ask the owner to switch away from it.`;
        case "busy":
            return `Someone is typing or dragging at ${machine}: ${said || "nothing was done"} Wait a moment and try again.`;
        case "stopped":
            return `The action was taken back before it finished${typeof failure.fields.typed === "number" ? ` (${failure.fields.typed} characters were typed)` : ""}.`;
        case "gone":
            return `That element is no longer in ${app} (the window changed): nothing was done. Read it again with computer_screen and use the new numbers.`;
        case "no_match":
            return `Nothing in ${app} fits: ${said} Read the window again with computer_screen.`;
        case "ambiguous": {
            const candidates = Array.isArray(failure.fields.candidates) ? (failure.fields.candidates as DriverElement[]) : [];

            return `Several elements in ${app} fit: ${candidatesText(app, candidates, numbers)}. Nothing was done: name one by its number (index).`;
        }
        case "no_app":
        case "no_window":
            return `${app} has no such window on ${machine} now (it may have closed): ${said}`;
        case "may_disturb":
            return `That needs the real-mouse mode (the person at ${machine} would notice it: a window coming up, a menu holding the keyboard): nothing was done. press works in the background; or ask for a session with real_mouse: true, which the owner allows on the card.`;
        case "took_keyboard":
        case "took_focus":
        case "raised_window":
        case "moved_pointer":
            return `It was done, but it broke the promise to leave the person at ${machine} alone: ${said}${around} Read the window again before going on.`;
        case "no_desktop":
            return `Nobody is signed in at ${machine}'s screen: ${said}`;
        case "not_permitted":
            return `${machine} does not permit it: ${said}`;
        case "not_typed":
            return `The text did not go in${typeof failure.fields.typed === "number" ? ` (${failure.fields.typed} characters were typed before it stopped)` : ""}: ${said}`;
        default:
            return `${failure.code}: ${said || "the driver gave no reason"}`;
    }
}
