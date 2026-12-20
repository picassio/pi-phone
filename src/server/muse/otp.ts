/**
 * Muse's sign-in code from the owner's OTP inbox (PP-667): an address kept as one of the owner's secrets (the setting
 * `muse.otpSecret` names it) that answers JSON `{ otp, receivedAt }` with the newest code mailed to the account. It is
 * asked every few seconds until a code newer than the moment Muse was asked for one comes, two minutes at most. The
 * code goes from here to the page; it is never logged, said or kept.
 */
import { MuseError } from "./site.ts";

/** How much older than the ask a code may be (the inbox's clock and ours differ a little). */
const SKEW_MS = 30_000;

/** A fresh code from the inbox's answer: six digits received after `asked`, or undefined. */
export function codeOf(answer: unknown, asked: number): string | undefined {
    if (typeof answer !== "object" || answer === null) {
        return undefined;
    }

    const { otp, receivedAt } = answer as { otp?: unknown; receivedAt?: unknown };
    const code = typeof otp === "string" || typeof otp === "number" ? String(otp).replace(/\D/g, "") : "";
    const at = typeof receivedAt === "string" || typeof receivedAt === "number" ? new Date(receivedAt).getTime() : Number.NaN;

    if (code.length !== 6 || !Number.isFinite(at) || at < asked - SKEW_MS) {
        return undefined;
    }

    return code;
}

/** Ask the inbox at `url` until a code newer than `asked` comes (`waitMs` at most). */
export async function fetchCode(
    url: string,
    asked: number,
    { fetch: get = fetch, now = Date.now, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)), waitMs = 120_000, signal }: { fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; waitMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
    if (!/^https:\/\//.test(url)) {
        throw new MuseError("setup", "The OTP inbox's address (the secret muse.otpSecret names) is not an https address.");
    }

    const until = now() + waitMs;
    let problem = "";

    for (;;) {
        try {
            const response = await get(url, { signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal === undefined ? [] : [signal])]), redirect: "error" });

            if (response.ok) {
                const code = codeOf(await response.json().catch(() => undefined), asked);

                if (code !== undefined) {
                    return code;
                }

                problem = "";
            } else {
                problem = ` (it answered HTTP ${response.status})`;
            }
        } catch (error) {
            if (signal?.aborted === true) {
                throw error;
            }

            problem = ` (${error instanceof Error ? error.message : String(error)})`;
        }

        if (now() > until) {
            throw new MuseError("signin", `No new code for Muse came to the OTP inbox within ${Math.round(waitMs / 1000)} s${problem}.`);
        }

        await sleep(3000);
    }
}
