/**
 * Muse's page (muse.ai, Meta's agent; PP-667), as pi-phone reads and works it: the scripts that run in the work tab's
 * own world (the page's DOM, not its scripts), and the pure functions that read what they return, so tests give them
 * fixtures. Read live on 2026-12-20 (Chrome 157, headless, through the Singapore relay):
 *
 * - Signed out, `https://muse.ai/` asks "Mobile number or email" (one text box, Continue), then "Enter your code to log
 *   in" with a "6-digit security code" box that confirms by itself once six digits are in, and "Remember this device".
 *   A profile that signed in before, or tried, shows "Log into Muse" with the account (its email masked) and "Log in",
 *   which sends the code.
 * - Signed in, the chat's composer is `textarea[aria-label="Message"]`; `https://muse.ai/thread/new` opens a new side chat
 *   (a thread of its own, its address `/thread/<id>` once the first message is sent). Enter sends.
 * - Each message is `[data-message-item]` with `data-message-id` and `data-message-role` (user, assistant). While Muse
 *   works, a `Stop` button shows and the message being written is `aria-busy`. A video may be made after Muse has
 *   answered ("I'll send it when it's ready"), so a reply without media waits a quiet while before it counts as final.
 * - What Muse makes comes as an attachment in a message of its own: `[data-testid="hatch-chat-attachment-presentation-
 *   image|video|audio"]`, with a small preview (a 498×280 webp). The file itself comes over Muse's own encrypted socket,
 *   never as a URL: the page makes it a `blob:` URL when the viewer opens it (a click on "Open generated image …" or
 *   "Open animated video ….mp4": 2048×1152 webp, 1280×720 mp4 with sound) or when Play is pressed (audio/mpeg). The work
 *   tab hears those `blob:` responses (`Network.responseReceived`) and reads the blob in its own world, in parts.
 */

/** What Muse makes: an image, a video, or speech. */
export type MuseKind = "image" | "video" | "audio";

/** One attachment of a message: its kind, its label (the file's name or title), and its place among the message's. */
export type MuseMedia = { kind: MuseKind; label: string; index: number };

export type MuseMessage = { id: string; role: string; text: string; busy: boolean; media: MuseMedia[] };

/** What the page shows now: its step (signed out: `email` or `code`; signed in: `chat`), and the thread's messages. */
export type MuseSnapshot = {
    url: string;
    step: "chat" | "email" | "account" | "code" | "loading";
    /** Muse works now: its Stop button shows, or a message is being written. */
    busy: boolean;
    messages: MuseMessage[];
    /** What the page says in an alert (a sign-in error, "Something went wrong"), if anything. */
    alert: string;
};

/** The page now, as `MuseSnapshot`: run in the tab's own world. */
export const SNAPSHOT = `(() => {
    const text = (node) => (node?.innerText ?? node?.textContent ?? "").replace(/\\s+\\n/g, "\\n").trim();
    const composer = document.querySelector('textarea[aria-label="Message"]');
    const body = text(document.body);
    const code = document.querySelector('input[autocomplete="one-time-code"], input[maxlength="6"], input[aria-label*="code" i]') ?? ([...document.querySelectorAll("input")].find((input) => /security code|6-digit/i.test(input.getAttribute("aria-label") ?? "")) ?? null);
    const step = composer !== null ? "chat" : code !== null || /Enter your code to log in/i.test(body) ? "code" : /Log in or create an account|Mobile number or email/i.test(body) ? "email" : /Log into Muse/i.test(body) ? "account" : "loading";
    const messages = [...document.querySelectorAll("[data-message-item]")].map((item) => ({
        id: item.getAttribute("data-message-id") ?? "",
        role: item.getAttribute("data-message-role") ?? "",
        text: text(item).replace(/^You:\\s*/, ""),
        busy: item.querySelector('[aria-busy="true"]') !== null,
        media: [...item.querySelectorAll('[data-testid^="hatch-chat-attachment-presentation-"]')].map((node, index) => ({
            kind: (node.getAttribute("data-testid") ?? "").replace("hatch-chat-attachment-presentation-", ""),
            label: (node.querySelector("[aria-label^='Open'], [title]")?.getAttribute("aria-label") ?? node.querySelector("[title]")?.getAttribute("title") ?? "").slice(0, 200),
            index,
        })),
    }));
    const stop = [...document.querySelectorAll("button")].some((button) => /^stop/i.test(button.getAttribute("aria-label") ?? ""));
    const alert = [...document.querySelectorAll('[role="alert"]')].map(text).filter((each) => each !== "").join(" ").slice(0, 500);

    return { url: location.href, step, busy: stop || messages.some((each) => each.busy), messages, alert };
})()`;

/** Put `text` in the composer's place: focus it (Muse's textarea), so the tab's typing goes there. */
export const FOCUS_COMPOSER = `(() => {
    const composer = document.querySelector('textarea[aria-label="Message"]');

    if (composer === null) {
        return false;
    }

    composer.focus();

    return document.activeElement === composer;
})()`;

/** Whether the composer holds what was typed (its value, trimmed). */
export const COMPOSER_VALUE = `(document.querySelector('textarea[aria-label="Message"]')?.value ?? "").trim()`;

/** Focus the sign-in's email box. */
export const FOCUS_EMAIL = `(() => {
    const input = document.querySelector('input[aria-label*="email" i], input[autocomplete*="username"], input[inputmode="email"]') ?? [...document.querySelectorAll("input")].find((each) => ["text", "email", "tel"].includes(each.type));

    if (input === undefined || input === null) {
        return false;
    }

    input.focus();
    input.select?.();

    return document.activeElement === input;
})()`;

/**
 * Where "Log in" is for the account the page remembers ("Log into Muse", its email masked), in view: the middle of the
 * account card's own button (the page's header has one too), for a real click (a script's click does nothing there,
 * measured); null when there is none. Muse sends the code then.
 */
export const LOG_IN_BUTTON = `(() => {
    const buttons = [...document.querySelectorAll('button, [role="button"]')];
    const other = buttons.findIndex((each) => /^use another account$/i.test((each.innerText ?? "").trim()));
    const button = buttons.slice(0, other < 0 ? buttons.length : other).filter((each) => /^log in$/i.test((each.innerText ?? "").trim()) && !each.disabled).at(-1);

    if (button === undefined) {
        return null;
    }

    // At once: a smooth scroll would still be moving when the click lands.
    button.scrollIntoView({ block: "center", behavior: "instant" });

    const box = button.getBoundingClientRect();

    return box.bottom > innerHeight || box.top < 0 ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
})()`;

/** Focus the sign-in's code box, empty. */
export const FOCUS_CODE = `(() => {
    const input = document.querySelector('input[autocomplete="one-time-code"], input[maxlength="6"], input[aria-label*="code" i]') ?? [...document.querySelectorAll("input")].find((each) => ["text", "tel", "number"].includes(each.type));

    if (input === undefined || input === null) {
        return false;
    }

    input.focus();

    return document.activeElement === input;
})()`;

/** The thread's message ids now, so a new request tells its own messages from those before. */
export const MESSAGE_IDS = `[...document.querySelectorAll("[data-message-item]")].map((item) => item.getAttribute("data-message-id") ?? "")`;

/**
 * Open the `index`th attachment of message `id`: the viewer of an image or a video (its button), or Play of an audio.
 * Answers what it pressed, or "" when there is nothing to press.
 */
export const openMedia = (id: string, index: number): string => `(() => {
    const item = [...document.querySelectorAll("[data-message-item]")].find((each) => each.getAttribute("data-message-id") === ${JSON.stringify(id)});
    const node = item?.querySelectorAll('[data-testid^="hatch-chat-attachment-presentation-"]')[${index}];

    if (node === undefined) {
        return "";
    }

    node.scrollIntoView({ block: "center" });

    const target = node.querySelector('button[aria-label="Play"]') ?? node.querySelector("[data-hatch-thread-media]") ?? node.querySelector("[aria-label^='Open']") ?? node.querySelector("button");

    if (target === null) {
        return "";
    }

    target.click();

    return target.getAttribute("aria-label") ?? "media";
})()`;

/**
 * The biggest picture or video the open viewer shows (the full file, not the preview): its `blob:` address, for when no
 * response of it was heard (the page had it already).
 */
export const VIEWER_MEDIA = `(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const media = [...(dialog ?? document).querySelectorAll("img, video")].map((each) => ({ src: each.currentSrc || each.src || "", size: (each.naturalWidth || each.videoWidth || 0) * (each.naturalHeight || each.videoHeight || 0), kind: each.tagName === "VIDEO" ? "video" : "image" }));

    return media.filter((each) => each.src.startsWith("blob:")).sort((a, b) => b.size - a.size);
})()`;

/**
 * What the open viewer shows while its file loads (PP-672): its players' sources, readiness and what they buffered, and
 * its progress bars' values, as one string: when it changes, the file is still coming.
 */
export const VIEWER_STATE = `(() => {
    const root = document.querySelector('[role="dialog"]') ?? document;
    const players = [...root.querySelectorAll("video, audio")].map((each) => [each.currentSrc.slice(0, 80), each.readyState, each.buffered.length > 0 ? Math.round(each.buffered.end(each.buffered.length - 1)) : 0]);
    const bars = [...root.querySelectorAll('[role="progressbar"], progress')].map((each) => each.getAttribute("aria-valuenow") ?? String(each.value ?? ""));

    return JSON.stringify([players, bars, root.querySelectorAll('[aria-busy="true"]').length]);
})()`;

/** Close the viewer (its Close button), and pause what plays. */
export const CLOSE_VIEWER = `(() => {
    document.querySelector('[role="dialog"] button[aria-label="Close"]')?.click();
    for (const button of document.querySelectorAll('button[aria-label="Pause"]')) button.click();
    return true;
})()`;

/** Read blob `url` into the world's keeping (`globalThis.__piMuse`): its type and size. */
export const loadBlob = (url: string): string => `(async () => {
    const blob = await (await fetch(${JSON.stringify(url)})).blob();

    globalThis.__piMuse = blob;

    return { type: blob.type, size: blob.size };
})()`;

/** A part of the kept blob, from `start` to `end`, as base64. */
export const blobPart = (start: number, end: number): string => `(async () => {
    const bytes = new Uint8Array(await globalThis.__piMuse.slice(${start}, ${end}).arrayBuffer());
    let binary = "";

    for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    }

    return btoa(binary);
})()`;

export const FORGET_BLOB = "(() => { delete globalThis.__piMuse; return true; })()";

/**
 * Once a file is read (PP-677): let the page let go of it. The viewer closes, every player stops and drops its `blob:`
 * source, and those blobs and `urls` (the ones heard while opening it) are revoked; the kept copy goes. Answers how many
 * blob addresses were revoked. After a dozen videos (two of 50-90 MB) the tab's renderer held 386 MB and stayed busy.
 */
export const releaseMedia = (urls: readonly string[]): string => `(() => {
    ${CLOSE_VIEWER};
    const urls = new Set(${JSON.stringify(urls.filter((each) => each.startsWith("blob:")))});

    for (const media of document.querySelectorAll("video, audio")) {
        const src = media.currentSrc || media.src || "";

        media.pause();

        if (src.startsWith("blob:")) {
            urls.add(src);
            media.removeAttribute("src");
            for (const source of media.querySelectorAll("source")) source.remove();
            media.load();
        }
    }

    for (const url of urls) {
        try { URL.revokeObjectURL(url); } catch {}
    }

    ${FORGET_BLOB};

    return urls.size;
})()`;

/**
 * The work tab's health check (PP-677): a script its renderer runs at once when it is well. A renderer kept busy (live:
 * 27-45% CPU, 386 MB) answers it late or never, and then every page load and read of the tab times out.
 */
export const PROBE = "document.readyState";

/**
 * Where the composer's "Attach file" button is, in view, for a real click (PP-673): Muse takes files only as a person's
 * chosen ones (files a script puts in its file box are not taken: "took 0 of 1", live); null when there is none.
 */
export const ATTACH_BUTTON = `(() => {
    const root = document.querySelector("[data-hatch-composer-chrome]") ?? document;
    const button = [...root.querySelectorAll('button, [role="button"]')].find((each) => /^attach( a)? files?$/i.test((each.getAttribute("aria-label") ?? each.innerText ?? "").trim()) && !each.disabled);

    if (button === undefined) {
        return null;
    }

    button.scrollIntoView({ block: "center", behavior: "instant" });

    const box = button.getBoundingClientRect();

    return box.width === 0 || box.bottom > innerHeight || box.top < 0 ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
})()`;

/** The composer's file box itself (an element, not a value): for files given to it as chosen when no button opens it. */
export const FILE_FIELD = `document.querySelector('[data-hatch-composer-chrome] input[type="file"]') ?? document.querySelector('input[type="file"]')`;

/**
 * Whether the composer shows attachments still uploading (any of its parts busy, or a progress bar), and how many it
 * shows: each file's chip ("<name> Remove attachment", live) or preview.
 */
export const COMPOSER_UPLOADING = `(() => {
    const row = document.querySelector("[data-hatch-composer-chrome]") ?? document.querySelector("[data-hatch-composer-input-row]")?.parentElement ?? document.body;
    const chips = [...row.querySelectorAll('button, [role="button"]')].filter((each) => /remove attachment/i.test(each.getAttribute("aria-label") ?? each.innerText ?? "")).length;

    return { busy: row.querySelector('[aria-busy="true"], [role="progressbar"]') !== null, previews: Math.max(chips, row.querySelectorAll("img").length) };
})()`;

/** The messages of a request: those not among `before`, in order. */
export function newMessages(snapshot: MuseSnapshot, before: readonly string[]): MuseMessage[] {
    const known = new Set(before);

    return snapshot.messages.filter((each) => each.id !== "" && !known.has(each.id));
}

/**
 * What Muse said in reply (its messages' text after the request's own), as it wrote it: not the players' own words of a
 * message holding a file ("Video duration: 0:05").
 */
export function replyText(messages: readonly MuseMessage[]): string {
    return messages
        .filter((each) => each.role === "assistant" && each.media.length === 0)
        .map((each) => each.text.trim())
        .filter((each) => each !== "")
        .join("\n");
}

/** The attachments of `kind` Muse sent in reply, with the message each is in, newest last. */
export function mediaOf(messages: readonly MuseMessage[], kind: MuseKind): { message: string; media: MuseMedia }[] {
    return messages.filter((each) => each.role === "assistant").flatMap((each) => each.media.filter((one) => one.kind === kind).map((media) => ({ message: each.id, media })));
}

/**
 * Where a request stands, from what the page shows and how long it has been quiet: `wait` (Muse works, or may still
 * send it), `made` (its attachment is there and Muse is done), or `said` (Muse is done and quiet for `quietMs` with no
 * attachment of that kind: a refusal, a quota, a question; its words verbatim).
 */
export function outcome(
    snapshot: MuseSnapshot,
    before: readonly string[],
    kind: MuseKind,
    quiet: { since: number; now: number; quietMs: number },
): { state: "wait" } | { state: "made"; message: string; media: MuseMedia; text: string } | { state: "said"; text: string } {
    const messages = newMessages(snapshot, before);
    const made = mediaOf(messages, kind).at(-1);
    const text = replyText(messages);

    if (snapshot.busy) {
        return { state: "wait" };
    }

    if (made !== undefined) {
        return { state: "made", message: made.message, media: made.media, text };
    }

    if (!messages.some((each) => each.role === "assistant") || quiet.now - quiet.since < quiet.quietMs) {
        return { state: "wait" };
    }

    return { state: "said", text: text === "" ? (snapshot.alert === "" ? "(Muse wrote nothing)" : snapshot.alert) : text };
}

/** The file type of a blob's MIME type, as files are named (webp, png, jpg, mp4, mp3, m4a, wav, ogg). */
export function extensionOf(mimeType: string): string {
    const type = mimeType.toLowerCase().split(";")[0]!.trim();
    const known: Record<string, string> = {
        "image/webp": "webp",
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/gif": "gif",
        "video/mp4": "mp4",
        "video/webm": "webm",
        "video/quicktime": "mov",
        "audio/mpeg": "mp3",
        "audio/mp4": "m4a",
        "audio/aac": "aac",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/ogg": "ogg",
        "audio/webm": "webm",
    };

    return known[type] ?? type.split("/")[1]?.replace(/[^a-z0-9]/g, "") ?? "bin";
}
