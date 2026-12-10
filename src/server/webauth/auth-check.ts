/**
 * Whether a web account's profile is signed in (PP-632), from what its work tab shows: the site's cookies and the
 * page's own token. Pure functions of what was read, so tests give them fake cookies.
 *
 * Gemini: Google's session cookie `__Secure-1PSID` (on .google.com), not expired, and the Gemini page's `SNlM0e` token
 * (the `at` every request sends), which the page has only when it is signed in. Either missing: signed out, or the
 * sign-in expired: sign in again (app_action webauth.signIn).
 */
import type { AuthState } from "./types.ts";

/** A cookie as DevTools' `Network.getCookies` gives it: `expires` in seconds since 1970, -1 for a session cookie. */
export type Cookie = { name: string; domain: string; expires: number; value?: string };

/** Google's session cookie: without it, nobody is signed in. */
export const GEMINI_SESSION_COOKIE = "__Secure-1PSID";

/** Gemini's sign-in, from the cookies of gemini.google.com and the tokens its page holds (`at`: SNlM0e). */
export function geminiAuth({ cookies, at, now, domain = "google.com" }: { cookies: readonly Cookie[]; at: string | undefined; now: number; domain?: string }): AuthState {
    const session = cookies.find((cookie) => cookie.name === GEMINI_SESSION_COOKIE && (cookie.domain.replace(/^\./, "") === domain || cookie.domain.endsWith(`.${domain}`)));

    if (session === undefined) {
        return { signedIn: false, why: `Google has no session in this profile (no ${GEMINI_SESSION_COOKIE} cookie): nobody signed in, or Google signed it out.` };
    }

    if (session.expires !== -1 && session.expires * 1000 <= now) {
        return { signedIn: false, why: `Google's session in this profile expired on ${new Date(session.expires * 1000).toISOString()}.` };
    }

    if (at === undefined || at === "") {
        return { signedIn: false, why: "Gemini's page shows no signed-in account (its SNlM0e token is missing): the sign-in expired or was ended." };
    }

    return { signedIn: true };
}
