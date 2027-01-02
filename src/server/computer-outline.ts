/**
 * An app's window as Pi reads it (computer_screen, PP-178), for pi-phone's own checks: its numbered elements (with their
 * frames in the window, their states, and whether each is a password field, marked `[password]`), and the element in
 * focus. `computer/driver-view.ts` writes the text from the computer-use driver's read; `parseOutline` reads it back
 * (computer_run decides its steps on it, `computer-run.ts`).
 *
 *   App=gedit (pid 27702)
 *   Window: "Notes", App: gedit.
 *   Window id: 4
 *   \t1 TextField Name Value: Ada States: focused Frame: {x: 12, y: 54, width: 396, height: 34}
 *   \t2 TextField Password [password] Frame: {x: 12, y: 96, width: 396, height: 34}
 *
 *   The focused UI element is TextField Name.
 */

export type Frame = { x: number; y: number; width: number; height: number };

export type ComputerElement = {
    index: number;
    /**
     * What it is (its role and label, without its value, states and frame): to tell whether `[n]` is still the same
     * element, whatever was typed into it since.
     */
    what: string;
    /** Its role and label, for saying what Pi acted on. */
    name: string;
    /** What it holds, as the read shows it (`Value: …`), if it shows one. */
    value?: string;
    frame?: Frame;
    password: boolean;
    /** Its states (checked, selected, expanded, collapsed, focused, disabled, readonly, secure), if any. */
    states?: string[];
};

/** Another window of the app, by its number. */
export type OtherWindow = { id: string; title: string; app: string };

export type ComputerOutline = {
    app: string;
    window: string;
    elements: ComputerElement[];
    /** The focused element's summary, if the read named one. */
    focused?: string;
    /** The element in focus is a password field: Pi never types or presses a character there. */
    focusedPassword: boolean;
    /** The window's size (window points). */
    size?: { width: number; height: number };
    /** The window's number (`Window id:`), and the app's other windows (`Other windows:`). */
    windowId?: string;
    otherWindows?: OtherWindow[];
};

const FRAME = /\s*Frame: \{x: (-?\d+(?:\.\d+)?), y: (-?\d+(?:\.\d+)?), width: (\d+(?:\.\d+)?), height: (\d+(?:\.\d+)?)\}/;
const PASSWORD = "[password]";
const STATE = "checked|selected|expanded|collapsed|focused|disabled|readonly|secure";
/** ` States: …` at the end of an element's line once its frame is cut off. */
const STATES = new RegExp(` States: ((?:${STATE})(?:, (?:${STATE}))*)$`);

export function parseOutline(text: string): ComputerOutline {
    const lines = text.split("\n");
    const app = /^App=(.*?)(?: \(pid \d+\))?$/.exec(lines[0] ?? "")?.[1] ?? "";
    const window = /^Window: "(.*)", App: /.exec(lines[1] ?? "")?.[1] ?? "";
    const elements: ComputerElement[] = [];
    let focused: string | undefined;
    const extra: Partial<ComputerOutline> = {};

    for (const line of lines) {
        const element = /^\t*(\d+) (.*)$/.exec(line);

        if (element !== null) {
            const rest = element[2]!;
            const frame = FRAME.exec(rest);
            // What an element is leaves out its value and its states (focus, a tick), which change while it stays the
            // same element.
            const unframed = rest.replace(FRAME, "");
            const states = STATES.exec(unframed)?.[1]?.split(", ");
            const bare = unframed.replace(STATES, "");
            const what = bare.replace(/ Value: .*$/, "").trim();
            const value = / Value: (.*)$/.exec(bare)?.[1];

            elements.push({
                index: Number(element[1]),
                what,
                name: what,
                ...(value === undefined ? {} : { value }),
                ...(frame === null ? {} : { frame: { x: Number(frame[1]), y: Number(frame[2]), width: Number(frame[3]), height: Number(frame[4]) } }),
                password: rest.includes(PASSWORD),
                ...(states === undefined ? {} : { states }),
            });
            continue;
        }

        const focus = /^The focused UI element is (.*)\.$/.exec(line.trim());

        if (focus !== null) {
            focused = focus[1];
            continue;
        }

        const windowId = /^Window id: (\S+)$/.exec(line);
        const others = /^Other windows: (.*)$/.exec(line);

        if (windowId !== null) {
            extra.windowId = windowId[1]!;
        } else if (others !== null) {
            extra.otherWindows = [...others[1]!.matchAll(/(\S+) "((?:[^"\\]|\\.)*)" \(([^)]*)\)/g)].map((each) => ({ id: each[1]!, title: each[2]!.replace(/\\(.)/g, "$1"), app: each[3]! }));
        }
    }

    return {
        app,
        window,
        elements,
        ...(focused === undefined ? {} : { focused }),
        focusedPassword: focused !== undefined && focused.includes(PASSWORD),
        ...extra,
    };
}

/** A PNG's width and height, from its header. */
export function pngSize(base64: string): { width: number; height: number } | undefined {
    const bytes = Buffer.from(base64.slice(0, 64), "base64");

    if (bytes.length < 24 || bytes.toString("ascii", 1, 4) !== "PNG") {
        return undefined;
    }

    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** One app as the driver lists it: its name, its id (bundle or pid), its first window's title, and whether it has one. */
export type DesktopApp = { name: string; id: string; window: string; running: boolean };
