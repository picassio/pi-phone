// Pictures and a reading model for the PP-587 tests (media-files, media-remote, media-move).
import { deflateSync } from "node:zlib";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

export type Message = { role: string; content: unknown };
export type Part = { type: string; data?: string; text?: string; pocketMedia?: { store: string; sha256: string; mimeType: string; path?: string; machine?: string } };

function crc32(buffer: Buffer): number {
    let crc = ~0;

    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }

    return ~crc >>> 0;
}

/** A PNG of `width` by `height`, its rows a gradient from `seed` (so two differ). */
export function png(width: number, height: number, seed = 0): Buffer {
    const chunk = (type: string, data: Buffer) => {
        const length = Buffer.alloc(4);
        const crc = Buffer.alloc(4);
        const body = Buffer.concat([Buffer.from(type), data]);

        length.writeUInt32BE(data.length);
        crc.writeUInt32BE(crc32(body));

        return Buffer.concat([length, body, crc]);
    };
    const header = Buffer.alloc(13);

    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2], 8);
    const rows = Array.from({ length: height }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, (y + seed) % 256)]));

    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

/** The model reads the file it is asked to ("read <file>"), and keeps every request's messages. */
export function reader(requests: Message[][]): FauxResponseStep {
    return (request) => {
        const messages = request.messages as Message[];

        requests.push(messages);
        const last = messages.findLast((message) => message.role !== "system")!;
        const text = Array.isArray(last.content) ? (last.content as Part[]).map((part) => part.text ?? "").join("") : String(last.content);
        const asked = /read (\S+)/.exec(text);

        if (last.role === "user" && asked !== null) {
            return fauxAssistantMessage([fauxToolCall("read", { path: asked[1]! })], { stopReason: "toolUse" });
        }

        return fauxAssistantMessage([fauxText("seen")]);
    };
}

/** Image parts of a request's messages of `role`, as the model got them. */
export const imagesIn = (messages: Message[], role = "toolResult") =>
    messages.filter((message) => message.role === role).flatMap((message) => (Array.isArray(message.content) ? (message.content as Part[]) : []).filter((part) => part.type === "image"));

/** Text parts of a request's messages of `role`. */
export const textsIn = (messages: Message[], role = "toolResult") =>
    messages.filter((message) => message.role === role).flatMap((message) => (Array.isArray(message.content) ? (message.content as Part[]) : []).flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])));
