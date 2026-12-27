/**
 * The computer-use driver's protocol (PP-691), as pi-phone speaks it: frames of a length, a kind, an id and a body, both
 * ways over the driver's standard input and output. The protocol is badlogic/pi-roam-computer-use's `docs/protocol.md`
 * (version 2); this file is after its `protocol.ts` (MIT, Copyright (c) 2026 Mario Zechner, commit d4c3ba3; licence in
 * `third_party/pi-roam-computer-use/LICENSE`), without what pi-phone does not use yet: the live view's input records,
 * and its typebox schemas, which need Pi Roam's own library. Pictures stay bytes: nothing is base64 on the wire.
 *
 * Frame: u32 length of what follows (5 to 1 MiB), u8 kind (high bit: more of the same message follows), u32 id, body.
 * Numbers are little endian. A message over 64 KiB goes in pieces of 64 KiB; pieces of different messages may mix.
 */

/** The protocol's version, in a driver's hello. A driver that says another is refused. */
export const PROTOCOL = 2;

/** The kinds of messages. */
export const KIND = {
    hello: 1,
    request: 2,
    answer: 3,
    failure: 4,
    bytes: 5,
    event: 6,
    video: 7,
    still: 8,
    input: 9,
    feedback: 10,
} as const;

/** In a frame's kind: more of the message follows. */
const MORE = 0x80;

/** The most a frame says it carries. */
export const FRAME_MAX = 1 << 20;

/** The size of a long message's pieces. */
export const PIECE = 64 << 10;

/** The bytes before a frame's body: its length, its kind and its id. */
export const HEAD = 9;

/** What a decoder may have unfinished: how large one message put together may be, and how many may be under way. */
export type DecoderLimits = { readonly message: number; readonly unfinished: number };

/** What a driver may send in pieces: its pictures. */
const PICTURES: DecoderLimits = { message: 64 << 20, unfinished: 16 };

/** One message, put together from its pieces. */
export type Message = { readonly kind: number; readonly id: number; readonly body: Uint8Array };

/** Message `kind` of `id` as the frames that carry it, one after the other. */
export function encode(kind: number, id: number, body: Uint8Array): Uint8Array {
    const pieces = Math.max(1, Math.ceil(body.length / PIECE));
    const out = new Uint8Array(body.length + pieces * HEAD);
    const view = new DataView(out.buffer);

    for (let piece = 0, at = 0; piece < pieces; piece++) {
        const part = body.subarray(piece * PIECE, (piece + 1) * PIECE);

        view.setUint32(at, part.length + HEAD - 4, true);
        out[at + 4] = piece < pieces - 1 ? kind | MORE : kind;
        view.setUint32(at + 5, id, true);
        out.set(part, at + HEAD);
        at += HEAD + part.length;
    }

    return out;
}

/** A JSON message's frames. */
export function encodeJson(kind: number, id: number, value: unknown): Uint8Array {
    return encode(kind, id, new TextEncoder().encode(JSON.stringify(value)));
}

/** Puts a stream of bytes, chunked anyhow, back together into messages. */
export class Decoder {
    readonly #take: (message: Message) => void;
    readonly #limits: DecoderLimits;
    /** Bytes not taken yet, in their chunks, and how many. */
    #chunks: Uint8Array[] = [];
    #length = 0;
    /** Pieces of messages that are not whole yet, by kind and id, and their bytes. */
    readonly #parts = new Map<string, { readonly pieces: Uint8Array[]; size: number }>();

    constructor(take: (message: Message) => void, limits: DecoderLimits = PICTURES) {
        this.#take = take;
        this.#limits = limits;
    }

    /** Takes the next bytes. Throws when they break the protocol: the stream can't be read any further. */
    push(chunk: Uint8Array): void {
        this.#chunks.push(chunk);
        this.#length += chunk.length;

        for (;;) {
            if (this.#length < 4) {
                return;
            }

            const head = this.#peek(4);
            const length = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, true);

            if (length < HEAD - 4 || length > FRAME_MAX) {
                throw new Error(`a frame of ${length} bytes`);
            }

            if (this.#length < length + 4) {
                return;
            }

            this.#frame(this.#read(length + 4));
        }
    }

    #frame(frame: Uint8Array): void {
        const flagged = frame[4]!;
        const kind = flagged & ~MORE;
        const last = (flagged & MORE) === 0;
        const id = new DataView(frame.buffer, frame.byteOffset, HEAD).getUint32(5, true);
        const body = frame.subarray(HEAD);
        const key = `${kind} ${id}`;
        const parts = this.#parts.get(key) ?? { pieces: [], size: 0 };

        parts.pieces.push(body);
        parts.size += body.length;

        // An empty piece brings its message no nearer to its end.
        if (parts.size > this.#limits.message || (!last && body.length === 0)) {
            throw new Error("a message without end");
        }

        if (last) {
            this.#parts.delete(key);
            this.#take({ kind, id, body: parts.pieces.length === 1 ? body : joined(parts.pieces) });

            return;
        }

        this.#parts.set(key, parts);

        if (this.#parts.size > this.#limits.unfinished) {
            throw new Error("too many messages without end");
        }
    }

    /** The first `count` bytes, left where they are. */
    #peek(count: number): Uint8Array {
        if (this.#chunks[0]!.length < count) {
            this.#chunks = [joined(this.#chunks)];
        }

        return this.#chunks[0]!;
    }

    /** Takes the first `count` bytes. */
    #read(count: number): Uint8Array {
        const out = new Uint8Array(count);

        for (let have = 0; have < count; ) {
            const chunk = this.#chunks[0]!;
            const part = chunk.subarray(0, count - have);

            out.set(part, have);
            have += part.length;

            if (part.length === chunk.length) {
                this.#chunks.shift();
            } else {
                this.#chunks[0] = chunk.subarray(part.length);
            }
        }

        this.#length -= count;

        return out;
    }
}

/** `parts` in one piece. */
function joined(parts: readonly Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
    let at = 0;

    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }

    return out;
}

/** A JSON body: an object, by the protocol. Throws on anything else. */
export function jsonBody(body: Uint8Array): Record<string, unknown> {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));

    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("a body that is no JSON object");
    }

    return value as Record<string, unknown>;
}

/** A driver's first message. */
export type DriverHello = {
    readonly protocol: number;
    /** The driver's release, as its tag names it (`driver-windows-v2`). */
    readonly version: string;
    /** `windows`, `macos`, `linux`. */
    readonly system: string;
    readonly pid?: number;
};

/** A frame of `[x, y, width, height]`, in a window's points. */
export type Rect = readonly [number, number, number, number];

/** Where to act: an app (bundle id, name, file or process id) and a window of it (its number or part of its title). */
export type Target = { readonly app: string; readonly window?: string };

/** An element: by `ref` from a read, or by the label a person reads and its role (`ambiguous` when several fit). */
export type ElementName = { readonly ref?: string; readonly label?: string; readonly role?: string };

/** What every action also takes. */
export type ActionOptions = {
    readonly see?: "changes" | "screenshot";
    /** The item to take of the menu the action opens (`Font > Bold`). */
    readonly choose?: string;
    /** The caller accepts what the person at the computer notices (a raised window, a menu holding the keyboard). */
    readonly mayDisturb?: boolean;
};

/** The requests of `docs/protocol.md`, "Requests", as pi-phone sends them. */
export type DriverRequest =
    | { readonly do: "ping" }
    | { readonly do: "cancel"; readonly request: number }
    | { readonly do: "status" }
    | { readonly do: "permissions"; readonly settings?: boolean }
    | { readonly do: "apps"; readonly app?: string }
    | ({ readonly do: "tree"; readonly label?: string; readonly role?: string; readonly limit?: number; readonly offscreen?: boolean } & Target)
    | ({ readonly do: "screenshot"; readonly size?: number; readonly region?: Rect } & Target)
    | ({ readonly do: "press"; readonly menu?: string; readonly contextMenu?: boolean } & Target & ElementName & ActionOptions)
    | ({ readonly do: "type"; readonly text: string; readonly replace?: boolean } & Target & ElementName & ActionOptions)
    | ({ readonly do: "key"; readonly key: string; readonly count?: number } & Target & ElementName & ActionOptions)
    | ({
          readonly do: "click";
          readonly x?: number;
          readonly y?: number;
          readonly button?: "left" | "right";
          readonly count?: number;
      } & Target &
          ElementName &
          ActionOptions)
    | ({ readonly do: "scroll"; readonly dx?: number; readonly dy?: number; readonly x?: number; readonly y?: number } & Target & ElementName & ActionOptions)
    | ({ readonly do: "close_menu" } & Target & ActionOptions);

/** The failure codes of `docs/protocol.md`. */
export const FAILURE_CODES = [
    "no_desktop",
    "locked",
    "not_permitted",
    "no_app",
    "no_window",
    "no_match",
    "gone",
    "ambiguous",
    "in_use",
    "stopped",
    "busy",
    "may_disturb",
    "took_keyboard",
    "took_focus",
    "raised_window",
    "moved_pointer",
    "disabled",
    "no_action",
    "no_focus",
    "not_typed",
    "scrolled_out",
    "not_on_screen",
    "menu_open",
    "bad_request",
    "unsupported",
    "failed",
] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];
