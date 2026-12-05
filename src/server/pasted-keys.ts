/**
 * Keys a person pastes into a message (PP-591). The scan by shape (`secret-scan.ts`, PP-578) hides each one as
 * `[hidden <kind>]` before the message is stored or sent, so the message goes to Pi at once, hidden. The owner's own
 * message keeps each key's value here, in memory only, as `Shell` keeps a `!` command as typed: a card on the message
 * offers to save it in Secrets under a name it suggests. Save stores it and tells Pi the name with a note, never the value;
 * Dismiss, or the server's restart, forgets it, and the key is lost as before.
 *
 * Only the owner keeps secrets (`answerSecretRequest`), so only the owner's messages hold keys here, and only the person
 * who sent the message sees its card. A private key is not offered: Secrets keeps one line.
 */
import { randomUUID } from "node:crypto";
import { MAX_SECRET_LENGTH, MIN_SECRET_LENGTH } from "./secrets.ts";

/** The name a key of each kind is offered under: the variable its tools read. */
const NAMES: Readonly<Record<string, string>> = {
    "github-token": "GITHUB_TOKEN",
    "anthropic-key": "ANTHROPIC_API_KEY",
    "openai-key": "OPENAI_API_KEY",
    "openrouter-key": "OPENROUTER_API_KEY",
    "stripe-live-key": "STRIPE_SECRET_KEY",
    "slack-token": "SLACK_TOKEN",
    "slack-webhook": "SLACK_WEBHOOK_URL",
    "aws-access-key": "AWS_ACCESS_KEY_ID",
    "google-api-key": "GOOGLE_API_KEY",
    "google-oauth-token": "GOOGLE_OAUTH_TOKEN",
    "sendgrid-key": "SENDGRID_API_KEY",
    "npm-token": "NPM_TOKEN",
    "pypi-token": "PYPI_TOKEN",
    "gitlab-token": "GITLAB_TOKEN",
    "huggingface-token": "HF_TOKEN",
    "discord-webhook": "DISCORD_WEBHOOK_URL",
    "digitalocean-token": "DIGITALOCEAN_TOKEN",
    "linear-key": "LINEAR_API_KEY",
    "telegram-bot-token": "TELEGRAM_BOT_TOKEN",
    jwt: "JWT",
};

/** The most keys held at once, everyone's: past it, the oldest is forgotten (its card goes). */
const MAX_HELD = 20;

/** A key's card as the person who pasted it sees it: never its value. */
export interface PastedKeyOffer {
    readonly id: string;
    /** The message's entry, once it is in the transcript; until then the card shows at the transcript's end. */
    readonly entry?: number;
    readonly kind: string;
    /** The name offered: its kind's, with `_2`, `_3` after it when that is taken. */
    readonly name: string;
}

type Held = {
    id: string;
    conversationId: number;
    requestId: string;
    by: string;
    kind: string;
    name: string;
    value: string;
    entry?: number;
};

/** The name a key is offered under. A Claude sign-in token is not an API key. */
export function pastedKeyName(kind: string, value: string): string {
    return kind === "anthropic-key" && /^sk-ant-o(?:at|rt)/.test(value) ? "CLAUDE_CODE_OAUTH_TOKEN" : (NAMES[kind] ?? "PASTED_KEY");
}

export class PastedKeys {
    readonly #held = new Map<string, Held>();
    readonly #changed: (conversationId: number) => void;

    /** `changed`: a session's cards changed, so its view builds again. */
    constructor(changed: (conversationId: number) => void) {
        this.#changed = changed;
    }

    /**
     * Keep the keys found in a person's message, by its request: `taken` says which names are used already (saved
     * secrets). A request sent again replaces what it held. How many are held for it now.
     */
    hold(conversationId: number, by: string, requestId: string, keys: readonly { kind: string; value: string }[], taken: (name: string) => boolean): number {
        // A request sent again was placed already: its new cards go under its message too.
        const entry = [...this.#held.values()].find((each) => each.conversationId === conversationId && each.requestId === requestId)?.entry;

        this.drop(conversationId, requestId);

        const values = new Set<string>();
        const names = new Set([...this.#held.values()].filter((each) => each.conversationId === conversationId).map((each) => each.name));

        for (const { kind, value } of keys) {
            if (kind === "private-key" || values.has(value) || value.length < MIN_SECRET_LENGTH || value.length > MAX_SECRET_LENGTH || /[\r\n]/.test(value)) {
                continue;
            }

            values.add(value);
            const base = pastedKeyName(kind, value);
            let name = base;

            for (let n = 2; taken(name) || names.has(name); n++) {
                name = `${base}_${n}`;
            }

            names.add(name);
            const id = randomUUID();

            this.#held.set(id, { id, conversationId, requestId, by, kind, name, value, ...(entry === undefined ? {} : { entry }) });
        }

        for (const oldest of this.#held.keys()) {
            if (this.#held.size <= MAX_HELD) {
                break;
            }

            const gone = this.#held.get(oldest)!;

            this.#held.delete(oldest);
            this.#changed(gone.conversationId);
        }

        const count = [...this.#held.values()].filter((each) => each.conversationId === conversationId && each.requestId === requestId).length;

        if (count > 0) {
            this.#changed(conversationId);
        }

        return count;
    }

    /** A message entered the transcript as `entry`: its cards go under it. */
    placed(conversationId: number, requestId: string | undefined, entry: number): void {
        let changed = false;

        for (const each of this.#held.values()) {
            if (each.conversationId === conversationId && each.requestId === requestId && each.entry !== entry) {
                each.entry = entry;
                changed = true;
            }
        }

        if (changed) {
            this.#changed(conversationId);
        }
    }

    /** Forget what a request held: its message did not go. */
    drop(conversationId: number, requestId: string): void {
        let changed = false;

        for (const [id, each] of this.#held) {
            if (each.conversationId === conversationId && each.requestId === requestId) {
                this.#held.delete(id);
                changed = true;
            }
        }

        if (changed) {
            this.#changed(conversationId);
        }
    }

    /** The cards a person sees in a session: those of their own messages. */
    forPerson(conversationId: number, userId: string): PastedKeyOffer[] {
        return [...this.#held.values()]
            .filter((each) => each.conversationId === conversationId && each.by === userId)
            .map(({ id, entry, kind, name }) => ({ id, ...(entry === undefined ? {} : { entry }), kind, name }));
    }

    /**
     * A key the person pasted in this session, by its card: their own only. Undefined when there is none (dismissed,
     * saved, or the server restarted).
     */
    get(conversationId: number, userId: string, id: string): { kind: string; value: string } | undefined {
        const held = this.#held.get(id);

        return held === undefined || held.conversationId !== conversationId || held.by !== userId ? undefined : { kind: held.kind, value: held.value };
    }

    /** Forget a key: saved, or dismissed. */
    forget(id: string): void {
        const held = this.#held.get(id);

        if (held !== undefined) {
            this.#held.delete(id);
            this.#changed(held.conversationId);
        }
    }
}
