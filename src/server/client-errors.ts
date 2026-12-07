/**
 * Errors the web app did not catch (PP-606): the page (`web/index.html`) posts each `error` and `unhandledrejection` to
 * `POST /api/client-errors`, and they go to server.log here, beside the server's own lines, with the time, who, and the
 * page. The page sends at most 10 a load; here each field is cut, secrets are redacted (`Secrets.redact`), and at most
 * `perWindow` a person are logged in `windowMs`, the next logged line saying how many were not.
 */
import type { User } from "./config.ts";
import { HttpError } from "./errors.ts";

export const CLIENT_ERRORS = {
    perWindow: 20,
    windowMs: 10 * 60_000,
    /** The most of each field kept, in characters. */
    cut: { message: 500, source: 300, page: 200, stack: 2000 },
    /** The most of a stack's lines kept. */
    stackLines: 12,
};

const cut = (value: unknown, max: number): string => {
    const text = typeof value === "string" ? value.replace(/[\r\n]+/g, " ") : "";

    return text.length > max ? `${text.slice(0, max)}…` : text;
};

export class ClientErrorLog {
    /** Each person's window: when it began, how many were logged in it, and how many were not since the last line. */
    private readonly windows = new Map<string, { start: number; count: number; skipped: number }>();
    private readonly write: (text: string) => void;
    private readonly redact: (text: string) => string;
    private readonly now: () => number;

    constructor(write: (text: string) => void, redact: (text: string) => string, now: () => number = Date.now) {
        this.write = write;
        this.redact = redact;
        this.now = now;
    }

    /** Log one the page sent: `{ kind: "error" | "rejection", message, source?, line?, column?, page?, stack? }`. */
    take(user: Pick<User, "id" | "name">, body: unknown): void {
        const sent = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;

        if (sent.kind !== "error" && sent.kind !== "rejection") {
            throw new HttpError(400, "kind is error or rejection");
        }

        if (typeof sent.message !== "string" || sent.message === "") {
            throw new HttpError(400, "message is the error's text");
        }

        const now = this.now();
        let window = this.windows.get(user.id);

        if (window === undefined || now - window.start >= CLIENT_ERRORS.windowMs) {
            window = { start: now, count: 0, skipped: window?.skipped ?? 0 };
            this.windows.set(user.id, window);
        }

        if (window.count >= CLIENT_ERRORS.perWindow) {
            window.skipped++;

            return;
        }

        window.count++;
        const position = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value > 0 ? `:${value}` : "");
        const source = cut(sent.source, CLIENT_ERRORS.cut.source);
        const where = source === "" ? "" : ` (at ${source}${position(sent.line)}${position(sent.line) === "" ? "" : position(sent.column)})`;
        const more =
            window.skipped === 0 ? "" : ` (${window.skipped} error${window.skipped === 1 ? "" : "s"} before this one not logged: more than ${CLIENT_ERRORS.perWindow} in ${CLIENT_ERRORS.windowMs / 60_000} minutes)`;
        const stack =
            typeof sent.stack === "string" && sent.stack !== ""
                ? sent.stack
                      .slice(0, CLIENT_ERRORS.cut.stack)
                      .split(/\r?\n/)
                      .slice(0, CLIENT_ERRORS.stackLines)
                      .map((line) => `    ${line.trim().startsWith("at ") ? line.trim() : line}\n`)
                      .join("")
                : "";

        window.skipped = 0;
        this.write(
            this.redact(
                `pi-phone web: ${new Date(now).toISOString()} ${sent.kind === "error" ? "an uncaught error" : "an unhandled rejection"} in ${cut(user.name, 80)}'s page ${cut(sent.page, CLIENT_ERRORS.cut.page) || "?"}: ${cut(sent.message, CLIENT_ERRORS.cut.message)}${where}${more}\n${stack}`,
            ),
        );
    }
}
