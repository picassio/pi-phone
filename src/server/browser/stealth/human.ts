/**
 * Input as a person's hand gives it (PP-619), with stealth on: what Pi's browser sends through DevTools' `Input.*`
 * (trusted events, from the browser's own input pipeline, never a script's).
 *
 * - The mouse goes along a curve (a quadratic Bezier bowed to one side, eased in and out, with a pixel of jitter) in
 *   14 to 60 steps of 7 to 22 ms; each step is one to three moves sent together, which Chrome coalesces into one
 *   pointer event with `getCoalescedEvents()`, as a mouse polled faster than the screen draws gives them.
 * - A click lands in the middle 30–70 % of the control (`landing`) and holds the button 45–130 ms.
 * - A scroll is a few wheel gestures (`Input.synthesizeScrollGesture`) of uneven length at 700–1600 px/s, with a pause
 *   of 80–260 ms between them, and now and then 300–900 ms more.
 * - Typing is key by key, with each key's own `key`, `code` and `windowsVirtualKeyCode` (a US layout, Shift held for
 *   capitals and the symbols over digits), 45–165 ms apart, and 60–220 ms more after a space or a punctuation mark.
 *   A Vietnamese word goes through an input method's composition, as Telex types it: a keydown of `Process` (229) for
 *   each key, the word as composed so far (`compositionupdate`: "v", "vi", "vie", "viê", "việ", "việt"), and the word
 *   committed at its end (`compositionend`). A character no key makes (another script's, an emoji, a line break) goes
 *   in as text, as an input method or a paste puts it. Text past `HUMAN_TYPE_MAX` characters goes in as one paste.
 *
 * The planners are pure (`rng` gives each choice, so tests can fix them); the senders take a connection.
 */

export type Point = { x: number; y: number };
export type Rng = () => number;
/** Where commands go: a page's DevTools connection. */
export type InputTarget = { send(method: string, params?: Record<string, unknown>): Promise<unknown> };
export type Sleep = (ms: number) => Promise<void>;

export const sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A number from `min` to `max`. */
export const between = (rng: Rng, min: number, max: number): number => min + rng() * (max - min);

export const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** The bounds of each choice, for the tests and the docs. */
export const HUMAN = {
    steps: { min: 14, max: 60 },
    stepMs: { min: 7, max: 22 },
    landing: { min: 0.3, max: 0.7 },
    holdMs: { min: 45, max: 130 },
    scrollSpeed: { min: 700, max: 1600 },
    scrollPauseMs: { min: 80, max: 260 },
    scrollRestMs: { min: 300, max: 900 },
    scrollRestChance: 0.18,
    keyMs: { min: 45, max: 165 },
    afterWordMs: { min: 60, max: 220 },
    perStep: { min: 1, max: 3 },
} as const;

/** Text past this many characters goes in as one paste: a person pastes a long text rather than typing it. */
export const HUMAN_TYPE_MAX = 400;

/** One step of a mouse path: the moves sent together (coalesced into one event), then a pause. */
export type MoveStep = { points: Point[]; pause: number };

const round = (value: number) => Math.round(value * 100) / 100;

/** The mouse's way from `from` to `to`: steps along a bowed, eased curve, ending exactly on `to`. */
export function mousePath(from: Point, to: Point, rng: Rng): MoveStep[] {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.hypot(dx, dy) || 1;
    const steps = Math.max(HUMAN.steps.min, Math.min(HUMAN.steps.max, Math.round(distance / between(rng, 8, 14))));
    const bow = Math.max(6, between(rng, 0.08, 0.26) * distance) * (rng() < 0.5 ? -1 : 1);
    const control = { x: from.x + dx / 2 - (dy / distance) * bow, y: from.y + dy / 2 + (dx / distance) * bow };
    const at = (t: number): Point => {
        const inverse = 1 - t;

        return { x: inverse * inverse * from.x + 2 * inverse * t * control.x + t * t * to.x, y: inverse * inverse * from.y + 2 * inverse * t * control.y + t * t * to.y };
    };
    const shake = distance > 60 ? 1.2 : 0.4;
    const path: MoveStep[] = [];
    let last = from;

    for (let step = 1; step <= steps; step++) {
        const end = step === steps;
        const curve = at(easeInOut(step / steps));
        const point = end ? { ...to } : { x: curve.x + between(rng, -shake, shake), y: curve.y + between(rng, -shake, shake) };
        const count = Math.floor(between(rng, HUMAN.perStep.min, HUMAN.perStep.max + 1 - 1e-9));
        const points: Point[] = [];

        for (let part = 1; part <= count; part++) {
            const share = part / count;

            points.push({ x: round(last.x + (point.x - last.x) * share), y: round(last.y + (point.y - last.y) * share) });
        }

        path.push({ points, pause: between(rng, HUMAN.stepMs.min, HUMAN.stepMs.max) });
        last = point;
    }

    return path;
}

/** Where in a control a click lands, as fractions of its width and height (its middle 30–70 %). */
export function landing(rng: Rng): { fx: number; fy: number } {
    return { fx: between(rng, HUMAN.landing.min, HUMAN.landing.max), fy: between(rng, HUMAN.landing.min, HUMAN.landing.max) };
}

export const holdMs = (rng: Rng): number => between(rng, HUMAN.holdMs.min, HUMAN.holdMs.max);

/** One wheel gesture: its distance (positive: down), speed, and the pause after it. */
export type ScrollGesture = { distance: number; speed: number; pause: number };

/** A scroll of `total` pixels (positive: down) as uneven gestures that add up to it exactly. */
export function scrollPlan(total: number, rng: Rng): ScrollGesture[] {
    const whole = Math.round(total);

    if (whole === 0) {
        return [];
    }

    const count = Math.max(2, Math.round(Math.abs(whole) / between(rng, 140, 260)));
    const weights = Array.from({ length: count }, () => between(rng, 0.7, 1.35));
    const sum = weights.reduce((all, each) => all + each, 0);
    const gestures: ScrollGesture[] = [];
    let done = 0;

    weights.forEach((weight, index) => {
        const distance = index === count - 1 ? whole - done : Math.round((whole * weight) / sum);

        done += distance;
        gestures.push({
            distance,
            speed: Math.round(between(rng, HUMAN.scrollSpeed.min, HUMAN.scrollSpeed.max)),
            pause: between(rng, HUMAN.scrollPauseMs.min, HUMAN.scrollPauseMs.max) + (rng() < HUMAN.scrollRestChance ? between(rng, HUMAN.scrollRestMs.min, HUMAN.scrollRestMs.max) : 0),
        });
    });

    return gestures.filter((each) => each.distance !== 0);
}

/** A key on a US keyboard: its `key`, `code`, `windowsVirtualKeyCode`, and whether Shift is held for it. */
export type KeyOf = { key: string; code: string; keyCode: number; shift: boolean };

const UNSHIFTED: Record<string, [string, number]> = {
    "`": ["Backquote", 192],
    "-": ["Minus", 189],
    "=": ["Equal", 187],
    "[": ["BracketLeft", 219],
    "]": ["BracketRight", 221],
    "\\": ["Backslash", 220],
    ";": ["Semicolon", 186],
    "'": ["Quote", 222],
    ",": ["Comma", 188],
    ".": ["Period", 190],
    "/": ["Slash", 191],
};
const SHIFTED: Record<string, string> = { "~": "`", "!": "1", "@": "2", "#": "3", $: "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0", _: "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", '"': "'", "<": ",", ">": ".", "?": "/" };

/** The key that types `char` on a US keyboard, or undefined when none does. */
export function usKey(char: string): KeyOf | undefined {
    if (/^[a-z]$/.test(char)) {
        return { key: char, code: `Key${char.toUpperCase()}`, keyCode: char.toUpperCase().charCodeAt(0), shift: false };
    }

    if (/^[A-Z]$/.test(char)) {
        return { key: char, code: `Key${char}`, keyCode: char.charCodeAt(0), shift: true };
    }

    if (/^[0-9]$/.test(char)) {
        return { key: char, code: `Digit${char}`, keyCode: char.charCodeAt(0), shift: false };
    }

    if (char === " ") {
        return { key: " ", code: "Space", keyCode: 32, shift: false };
    }

    const plain = UNSHIFTED[char];

    if (plain !== undefined) {
        return { key: char, code: plain[0], keyCode: plain[1], shift: false };
    }

    const base = SHIFTED[char];

    if (base !== undefined) {
        const under = usKey(base)!;

        return { key: char, code: under.code, keyCode: under.keyCode, shift: true };
    }

    return undefined;
}

const TONES: Record<string, string> = { "\u0301": "s", "\u0300": "f", "\u0309": "r", "\u0303": "x", "\u0323": "j" };
const SHAPES: Record<string, (base: string) => string | undefined> = {
    "\u0302": (base) => ("aeo".includes(base) ? base : undefined),
    "\u0306": (base) => (base === "a" ? "w" : undefined),
    "\u031B": (base) => ("ou".includes(base) ? "w" : undefined),
};

/**
 * How Telex types one character: its keys (letters) and the character as composed after each; undefined for a
 * character Telex does not make (a plain letter is one key, itself).
 */
export function telex(char: string): { keys: string[]; states: string[] } | undefined {
    if (char === "đ" || char === "Đ") {
        const d = char === "Đ" ? "D" : "d";

        return { keys: [d, "d"], states: [d, char] };
    }

    const parts = [...char.normalize("NFD")];
    const base = parts[0];

    if (base === undefined || !/^[a-zA-Z]$/.test(base)) {
        return undefined;
    }

    if (parts.length === 1) {
        return { keys: [base], states: [base] };
    }

    const lower = base.toLowerCase();
    const marks = parts.slice(1);
    const shapes = marks.filter((mark) => mark in SHAPES);
    const tones = marks.filter((mark) => mark in TONES);

    if (!"aeiouy".includes(lower) || shapes.length > 1 || tones.length > 1 || shapes.length + tones.length !== marks.length) {
        return undefined;
    }

    const keys = [base];
    const states = [base];

    if (shapes.length === 1) {
        const key = SHAPES[shapes[0]!]!(lower);

        if (key === undefined) {
            return undefined;
        }

        keys.push(key);
        states.push(`${base}${shapes[0]}`.normalize("NFC"));
    }

    if (tones.length === 1) {
        keys.push(TONES[tones[0]!]!);
        states.push(`${base}${shapes[0] ?? ""}${tones[0]}`.normalize("NFC"));
    }

    return { keys, states };
}

/** Whether a character is Vietnamese beyond plain Latin letters: Telex makes it with more than one key. */
const vietnamese = (char: string): boolean => (telex(char)?.keys.length ?? 0) > 1;

/** One thing typed: a key, a word through the input method, or text as it is. `pause`: ms after it. */
export type Stroke =
    | ({ kind: "key"; text: string; pause: number } & KeyOf)
    | { kind: "compose"; steps: { key: KeyOf; state: string; pause: number }[]; text: string; pause: number }
    | { kind: "insert"; text: string; pause: number };

const AFTER_WORD = /[\s.,;:!?)\]}"'…]/;

/** How `text` is typed (`Stroke`s, in order). */
export function typingPlan(text: string, rng: Rng): Stroke[] {
    const chars = [...text];
    const typed = chars.slice(0, HUMAN_TYPE_MAX);
    const strokes: Stroke[] = [];
    const keyPause = (char: string) => between(rng, HUMAN.keyMs.min, HUMAN.keyMs.max) + (AFTER_WORD.test(char) ? between(rng, HUMAN.afterWordMs.min, HUMAN.afterWordMs.max) : 0);

    for (let index = 0; index < typed.length; ) {
        // A word (letters) with a Vietnamese character goes through the input method whole.
        let end = index;

        while (end < typed.length && /\p{L}/u.test(typed[end]!)) {
            end += 1;
        }

        const word = typed.slice(index, end);

        if (word.length > 0 && word.some(vietnamese) && word.every((char) => telex(char) !== undefined)) {
            const steps: { key: KeyOf; state: string; pause: number }[] = [];
            let done = "";

            for (const char of word) {
                const way = telex(char)!;

                way.keys.forEach((key, at) => {
                    steps.push({ key: usKey(key)!, state: done + way.states[at]!, pause: between(rng, HUMAN.keyMs.min, HUMAN.keyMs.max) });
                });
                done += char;
            }

            strokes.push({ kind: "compose", steps, text: done, pause: 0 });
            index = end;
            continue;
        }

        const char = typed[index]!;
        const key = usKey(char);

        strokes.push(key === undefined ? { kind: "insert", text: char, pause: keyPause(char) } : { kind: "key", ...key, text: char, pause: keyPause(char) });
        index += 1;
    }

    if (chars.length > HUMAN_TYPE_MAX) {
        strokes.push({ kind: "insert", text: chars.slice(HUMAN_TYPE_MAX).join(""), pause: 0 });
    }

    return strokes;
}

const SHIFT = { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 };

/**
 * Move the mouse from `from` to `to` along `mousePath` (`buttons`: those held, for a drag). Each step's moves go
 * together, then its pause. Answers where it is.
 */
export async function moveMouse(target: InputTarget, from: Point, to: Point, rng: Rng, { buttons = 0, wait = sleep }: { buttons?: number; wait?: Sleep } = {}): Promise<Point> {
    for (const step of mousePath(from, to, rng)) {
        await Promise.all(step.points.map((point) => target.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, ...(buttons === 0 ? {} : { button: "left", buttons }) })));
        await wait(step.pause);
    }

    return { ...to };
}

/** Press and release a button at `at`, held `hold` ms (`clickCount` 2: a double click's second). */
export async function pressMouse(target: InputTarget, at: Point, hold: number, { button = "left", clickCount = 1, wait = sleep }: { button?: "left" | "right"; clickCount?: number; wait?: Sleep } = {}): Promise<void> {
    const buttons = button === "left" ? 1 : 2;

    await target.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button, buttons, clickCount });
    await wait(hold);
    await target.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button, buttons: 0, clickCount });
}

/** A finger's tap at `at`, held `hold` ms (a page laid out as a phone's, with touch). */
export async function tap(target: InputTarget, at: Point, hold: number, wait: Sleep = sleep): Promise<void> {
    await target.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y, radiusX: 11.5, radiusY: 11.5, force: 1 }] });
    await wait(hold);
    await target.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Scroll `total` pixels (positive: down) at `at` in `scrollPlan`'s gestures, with a wheel or (`touch`) a finger. */
export async function scrollBy(target: InputTarget, at: Point, total: number, rng: Rng, { touch = false, wait = sleep }: { touch?: boolean; wait?: Sleep } = {}): Promise<void> {
    for (const gesture of scrollPlan(total, rng)) {
        await target.send("Input.synthesizeScrollGesture", {
            x: Math.round(at.x),
            y: Math.round(at.y),
            xDistance: 0,
            // DevTools' distance is the content's way: negative scrolls down.
            yDistance: -gesture.distance,
            speed: gesture.speed,
            gestureSourceType: touch ? "touch" : "mouse",
            preventFling: true,
        });
        await wait(gesture.pause);
    }
}

/**
 * The distance a finger moves before a page scrolls with it (Chrome's touch slop): a swipe goes that much further, so the
 * page scrolls by about what was asked (measured on Chrome 157: a 200 px swipe scrolled 185 px).
 */
export const SWIPE_SLOP = 15;

/** One finger's swipe: where it goes down, its moves (each a point and the pause after it), its rest before it lifts. */
export type Swipe = { from: Point; moves: { point: Point; pause: number }[]; rest: number; pause: number };

/**
 * A scroll of `total` pixels (positive: down) at `at` as a finger's swipes (PP-620): `scrollPlan`'s gestures, each one
 * longer than `room` (the height a finger has there) in several; the finger moves the other way to the page, eased, at
 * the gesture's speed in steps of 12 to 20 ms with a little sideways wander, and rests a moment before it lifts, so the
 * page does not fling on.
 */
export function swipePlan(at: Point, total: number, room: number, rng: Rng): Swipe[] {
    const most = Math.max(40, Math.round(room * 0.7) - SWIPE_SLOP);
    const swipes: Swipe[] = [];

    for (const gesture of scrollPlan(total, rng)) {
        const parts = Math.ceil(Math.abs(gesture.distance) / most);

        for (let part = 0; part < parts; part++) {
            const share = part === parts - 1 ? gesture.distance - Math.trunc(gesture.distance / parts) * (parts - 1) : Math.trunc(gesture.distance / parts);
            // Down the page: the finger goes up.
            const travel = -(share + Math.sign(share) * SWIPE_SLOP);
            const from = { x: round(at.x + between(rng, -6, 6)), y: round(at.y - travel / 2) };
            const duration = (Math.abs(travel) / gesture.speed) * 1000;
            const moves: { point: Point; pause: number }[] = [];
            let elapsed = 0;

            while (elapsed < duration) {
                const pause = between(rng, 12, 20);

                elapsed = Math.min(duration, elapsed + pause);
                const t = easeInOut(elapsed / duration);
                const end = elapsed >= duration;

                moves.push({ point: { x: end ? from.x : round(from.x + between(rng, -1.5, 1.5)), y: round(from.y + travel * t) }, pause });
            }

            swipes.push({ from, moves, rest: between(rng, 60, 120), pause: part === parts - 1 ? gesture.pause : between(rng, 60, 140) });
        }
    }

    return swipes;
}

/** Scroll `total` pixels (positive: down) at `at` with a finger's swipes (`swipePlan`; `room`: the height it has there). */
export async function swipeBy(target: InputTarget, at: Point, total: number, room: number, rng: Rng, wait: Sleep = sleep): Promise<void> {
    const finger = { radiusX: 11.5, radiusY: 11.5, force: 1 };

    for (const swipe of swipePlan(at, total, room, rng)) {
        await target.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...swipe.from, ...finger }] });

        for (const move of swipe.moves) {
            await wait(move.pause);
            await target.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...move.point, ...finger }] });
        }

        await wait(swipe.rest);
        await target.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await wait(swipe.pause);
    }
}

/** Type `text` into the control in focus (`typingPlan`). */
export async function typeText(target: InputTarget, text: string, rng: Rng, wait: Sleep = sleep): Promise<void> {
    for (const stroke of typingPlan(text, rng)) {
        if (stroke.kind === "insert") {
            await target.send("Input.insertText", { text: stroke.text });
        } else if (stroke.kind === "key") {
            const keys = { key: stroke.key, code: stroke.code, windowsVirtualKeyCode: stroke.keyCode, modifiers: stroke.shift ? 8 : 0 };

            if (stroke.shift) {
                await target.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...SHIFT, modifiers: 8 });
            }

            await target.send("Input.dispatchKeyEvent", { type: "keyDown", ...keys, text: stroke.text, unmodifiedText: stroke.text });
            await target.send("Input.dispatchKeyEvent", { type: "keyUp", ...keys });

            if (stroke.shift) {
                await target.send("Input.dispatchKeyEvent", { type: "keyUp", ...SHIFT, modifiers: 0 });
            }
        } else {
            // An input method: each key is `Process` going down (229), the composition so far, the key coming up.
            for (const step of stroke.steps) {
                const modifiers = step.key.shift ? 8 : 0;

                await target.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Process", code: step.key.code, windowsVirtualKeyCode: 229, modifiers });
                await target.send("Input.imeSetComposition", { text: step.state, selectionStart: step.state.length, selectionEnd: step.state.length });
                await target.send("Input.dispatchKeyEvent", { type: "keyUp", key: step.key.key, code: step.key.code, windowsVirtualKeyCode: step.key.keyCode, modifiers });
                await wait(step.pause);
            }

            await target.send("Input.insertText", { text: stroke.text });
        }

        await wait(stroke.pause);
    }
}
