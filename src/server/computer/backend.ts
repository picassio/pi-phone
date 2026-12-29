/**
 * What computer_* tools talk to (PP-691): "a driver" of one machine, not ocu. `ComputerBackend` is the requests of the
 * driver's protocol (`docs/protocol.md`, "Requests") with typed answers; `driverBackend` gives one over a machine's
 * running driver (`DriverClients`). pi-phone's own rules (the card, the app list, the Never list, the password guard,
 * asking before paying or sending) stay above it, in the tools (PP-692): a backend does what it is asked.
 *
 * A refusal is a `DriverFailure` with its code (`locked`, `in_use`, `ambiguous` with `candidates`, ...); a driver that
 * ended is a `DriverEnded`; no answer in time is a `DriverTimeout`, after which the driver was told to stop.
 */
import { type DriverAnswer, type DriverClients, DriverFailure } from "./driver-client.ts";
import type { ActionOptions, DriverHello, DriverRequest, ElementName, Rect, Target } from "./protocol.ts";

/** A permission, as the system's settings name it. */
export type DriverPermission = { readonly id: string; readonly name: string; readonly granted: boolean };

/** What a person has to know of a computer before anything works on it. */
export type DriverStatus = {
    readonly system: string;
    readonly osVersion: string;
    readonly locked: boolean;
    readonly permissions: readonly DriverPermission[];
    /** The program the system's settings list for the permissions (macOS). */
    readonly holder?: { readonly name: string; readonly path: string };
    /** Why nothing works there now, for a person: nobody is signed in at its screen (Windows). */
    readonly problem?: string;
    /** Everything else the system said (`signedIn`, `session`, `limits` on Windows; `private` on macOS). */
    readonly fields: Readonly<Record<string, unknown>>;
};

/** A window as the drivers name it: its number (a request's `window` takes it as text), title, frame on the screen in points. */
export type DriverWindow = { readonly window: number; readonly title: string; readonly at: Rect; readonly onScreen: boolean };

export type DriverApp = {
    readonly app: string;
    readonly bundle?: string;
    readonly pid: number;
    /** In front: someone uses it, and every action in it is refused (`in_use`). */
    readonly inFront: boolean;
    readonly windows: readonly DriverWindow[];
    /** Windows: it runs as an administrator, and the driver keeps away from it. */
    readonly administrator?: boolean;
};

export type DriverElement = {
    /** Names the same element for as long as it lives (`e12`). */
    readonly ref: string;
    /** macOS's roles without `AX`: Button, TextField, MenuItem, ... */
    readonly role: string;
    readonly at: Rect;
    readonly label?: string;
    readonly value?: string;
    readonly valueLength?: number;
    /** disabled, focused, selected, expanded, collapsed, password. */
    readonly states?: readonly string[];
};

export type DriverTree = {
    readonly app: string;
    readonly window: DriverWindow;
    /** The screen was locked as it read (pi-phone's fork reads while locked, PP-690). */
    readonly locked?: boolean;
    readonly elements: readonly DriverElement[];
    readonly more?: number;
    readonly scrolledOut?: number;
    readonly cut?: boolean;
};

export type DriverScreenshot = {
    /** The picture's bytes (`mimeType`, PNG). */
    readonly bytes: Uint8Array;
    readonly mimeType: string;
    readonly window: DriverWindow;
    readonly width: number;
    readonly height: number;
    readonly region: Rect;
    readonly pixelsPerPoint: number;
};

/** What the app in front, the keyboard, the pointer and the windows' order were, before or after an action. */
export type Surroundings = {
    readonly front: string;
    readonly keyboard: string;
    readonly pointer: readonly [number, number];
    /** The windows' numbers, the top one first (the first few). */
    readonly windowOrder: readonly number[];
};

/** An action's answer: what it did, and everything else the driver said (`changes`, `menu`, `arrived`, ...). */
export type ActionResult = {
    readonly did: string;
    readonly element?: DriverElement;
    readonly surroundings?: { readonly before: Surroundings; readonly after: Surroundings };
    /** The screenshot `see: "screenshot"` asked for. */
    readonly screenshot?: DriverScreenshot;
    readonly fields: Readonly<Record<string, unknown>>;
};

/** The requests that act in an app. */
export type ActionRequest = Extract<DriverRequest, { do: "press" | "type" | "key" | "click" | "scroll" | "close_menu" }>;

export type Ask = { readonly signal?: AbortSignal; readonly timeoutMs?: number };

/** One machine's computer use. */
export interface ComputerBackend {
    readonly machine: string;
    /** The driver's hello (started when none runs). */
    hello(ask?: Ask): Promise<DriverHello>;
    status(ask?: Ask): Promise<DriverStatus>;
    apps(app?: string, ask?: Ask): Promise<readonly DriverApp[]>;
    tree(target: Target & { readonly label?: string; readonly role?: string; readonly limit?: number; readonly offscreen?: boolean }, ask?: Ask): Promise<DriverTree>;
    screenshot(target: Target & { readonly size?: number; readonly region?: Rect }, ask?: Ask): Promise<DriverScreenshot>;
    act(action: ActionRequest, ask?: Ask): Promise<ActionResult>;
    /** Keeps the driver running (and pinged) until the answer is called: a control session. */
    keep(): () => void;
    /** Ends the driver; the next request starts another. */
    stop(): void;
    /** Heard when this machine's driver ends (its refs name nothing any more): why. */
    onEnd(listener: (why: string) => void): () => void;
}

export type { ActionOptions, DriverHello, ElementName, Rect, Target };

/** The backend of `machine`'s driver. */
export function driverBackend(clients: DriverClients, machine: string): ComputerBackend {
    const ask = (request: DriverRequest, options: Ask = {}) => clients.ask(machine, request, options);

    return {
        machine,
        hello: async (options = {}) => (await clients.client(machine, options.signal)).hello,
        status: async (options) => statusOf(await ask({ do: "status" }, options)),
        apps: async (app, options) => appsOf(await ask(app === undefined ? { do: "apps" } : { do: "apps", app }, options)),
        tree: async (target, options) => treeOf(await ask({ do: "tree", ...target }, options)),
        screenshot: async (target, options) => {
            const { fields, picture } = await ask({ do: "screenshot", ...target }, options);

            return screenshotOf(fields, picture, "screenshot");
        },
        act: async (action, options) => actionOf(action.do, await ask(action, options)),
        keep: () => clients.keep(machine),
        stop: () => clients.stop(machine),
        onEnd: (listener) =>
            clients.onEnd((end) => {
                if (end.machine === machine) {
                    listener(end.why);
                }
            }),
    };
}

/** What the driver answered is not what the protocol says it answers. */
function broken(request: string, what: string): Error {
    return new DriverFailure({ code: "failed", message: `the driver answered ${request} without ${what}` });
}

function statusOf({ fields }: DriverAnswer): DriverStatus {
    if (typeof fields.system !== "string" || typeof fields.osVersion !== "string" || typeof fields.locked !== "boolean" || !Array.isArray(fields.permissions)) {
        throw broken("status", "system, osVersion, locked and permissions");
    }

    return {
        system: fields.system,
        osVersion: fields.osVersion,
        locked: fields.locked,
        permissions: fields.permissions as DriverPermission[],
        ...(fields.holder === undefined ? {} : { holder: fields.holder as { name: string; path: string } }),
        ...(typeof fields.problem === "string" ? { problem: fields.problem } : {}),
        fields,
    };
}

function appsOf({ fields }: DriverAnswer): readonly DriverApp[] {
    if (!Array.isArray(fields.apps)) {
        throw broken("apps", "apps");
    }

    return fields.apps as DriverApp[];
}

function treeOf({ fields }: DriverAnswer): DriverTree {
    if (typeof fields.app !== "string" || !Array.isArray(fields.elements) || !isWindow(fields.window)) {
        throw broken("tree", "app, window and elements");
    }

    return fields as unknown as DriverTree;
}

function screenshotOf(fields: Readonly<Record<string, unknown>>, bytes: Uint8Array | undefined, request: string): DriverScreenshot {
    if (bytes === undefined || bytes.length === 0) {
        throw broken(request, "the picture's bytes");
    }

    const { mimeType, window, width, height, region, pixelsPerPoint } = fields;

    if (
        typeof mimeType !== "string" ||
        !isWindow(window) ||
        typeof width !== "number" ||
        typeof height !== "number" ||
        !Array.isArray(region) ||
        region.length !== 4 ||
        typeof pixelsPerPoint !== "number"
    ) {
        throw broken(request, "the picture's mimeType, window, width, height, region and pixelsPerPoint");
    }

    return { bytes, mimeType, window, width, height, region: region as unknown as Rect, pixelsPerPoint };
}

/** A window as the protocol answers one (`{ window, title, at, onScreen }`). */
function isWindow(value: unknown): value is DriverWindow {
    const window = value as Partial<DriverWindow> | null;

    return typeof window === "object" && window !== null && typeof window.window === "number" && typeof window.title === "string" && Array.isArray(window.at);
}

function actionOf(request: string, { fields, picture }: DriverAnswer): ActionResult {
    if (typeof fields.did !== "string") {
        throw broken(request, "did");
    }

    const seen = fields.screenshot;

    return {
        did: fields.did,
        ...(fields.element === undefined ? {} : { element: fields.element as DriverElement }),
        ...(fields.surroundings === undefined ? {} : { surroundings: fields.surroundings as ActionResult["surroundings"] & object }),
        ...(typeof seen === "object" && seen !== null ? { screenshot: screenshotOf(seen as Record<string, unknown>, picture, request) } : {}),
        fields,
    };
}
