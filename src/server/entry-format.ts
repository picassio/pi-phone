/**
 * What Pi Pocket writes into stored conversations: the kinds of its own entries, and the markers it puts into message
 * text. Stored entries and the web app depend on these exact values: never change them.
 */

/** How a file sent along with a message starts (`<file name="path">`): such parts show as the file's name only. */
export const FILE_BLOCK = '<file name="';
/**
 * How the wiki's pages that came with a person's message start (`<wiki-pages paths="a b">`, PP-276, the wiki
 * `relevant`): such parts are the app's, not the person's words, and show as the pages' names only.
 */
export const WIKI_BLOCK = '<wiki-pages paths="';
/** The entry kind of a note about what a person did (`Commands.note`). */
export const NOTE_ENTRY = "pocket.note";
/**
 * The entry kind of a turn note (`host.annotateTurns`, `turn-notes.ts`, PP-579): text an extension added for the model
 * right after a person's message. It is not the person's words.
 */
export const TURN_NOTE_ENTRY = "pocket.turn-note";

/** What a turn note holds: the name its extension gave, and the text the model reads. */
export type TurnNoteData = { source: string; text: string };

/**
 * The entry kind that leaves a turn a provider's filter refused out of the model's context (`refusals.ts`, PP-658): its
 * context edits only, never shown. The entries it edits still show as they were.
 */
export const REFUSAL_RESET_ENTRY = "pocket.refusal-reset";

/** What a refusal reset holds: whose filter refused, its stop reason and category, and the entries it left out. */
export type RefusalResetData = { provider: string; reason: string; category?: string | null; entries: number[] };

/**
 * How a message spoken in a voice call starts (`voice-bridge.ts`, PP-185): Pi knows speech-to-text may have misheard,
 * and the transcript marks it as voice.
 */
export const VOICE_PREFIX = "[voice] ";

/**
 * The entry kind of what was said in a voice call and did not go to Pi as a message (`Commands.voiceTurns`): the
 * owner's words and the voice's, marked voice. In "Chat only" Pi gets them too, with its next message.
 */
export const VOICE_ENTRY = "pocket.voice";

/** What a voice entry holds. */
export type VoiceData = { turns: { speaker: "you" | "voice"; text: string }[]; chat: boolean; live: string; by: string };

/** The speaker prefix Pi Pocket adds to messages when several people share the server. */
export const FROM_PREFIX = /^\[from: ([^\]\n]{1,60})\] /;

/** What separates a message from the list of files attached to it. The web app splits messages on it too. */
export const ATTACHMENTS_HEADING = "\n\nAttached files (saved on the server):\n";

/**
 * A message shown to people (its speaker taken off) in two: what they wrote, and the list of attached files if any. One
 * of files alone sent before 0.14.0 has the heading without the blank line before it.
 */
export function splitAttachments(text: string): [written: string, files: string | undefined] {
    const whole = text.startsWith(ATTACHMENTS_HEADING.trimStart()) ? `\n\n${text}` : text;
    const [written = "", files] = whole.split(ATTACHMENTS_HEADING);

    return [written, files];
}

/** The entry kind of a command someone ran. */
export const SHELL_ENTRY = "pocket.shell";

/**
 * The entry kind that ends a session continued from Pi in the terminal: what comes before it is Pi's. It gives the model
 * nothing; it carries the context edits Pi had made to that history.
 */
export const FROM_PI_ENTRY = "pocket.from-pi";

/** What that entry holds: the Pi session's id, its title, and its file. */
export type FromPiData = { session: string; title: string; file: string };
/** The `custom` entry of a Pi session file naming the session here it went to Pi from (`pi-handoff.ts`). */
export const LINK_TYPE = "pi-phone";
/** The entry kind of an extension command's card: text for the people here, never in Pi's context. */
export const COMMAND_ENTRY = "pocket.extension-command";

export type CommandData = {
    command: string;
    by: string;
    name: string;
    output: string;
    taskId: number;
    /** Only the end of a longer output is kept. */
    clipped?: boolean;
};

/** What a command's entry holds. */
export type ShellData = {
    command: string;
    by: string;
    name: string;
    /** Pi sees this command and its output. */
    context: boolean;
    output: string;
    /** Absent when the command did not get to exit. */
    code?: number;
    status: "done" | "timeout" | "failed" | "interrupted" | "stopped";
    /** The output was longer: this is its end. */
    clipped?: boolean;
    taskId: number;
};
