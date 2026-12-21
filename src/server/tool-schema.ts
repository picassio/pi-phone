/**
 * The two tool schema kinds that pi-schema's builders write differently from TypeBox: a string literal and a record.
 * They give the JSON Schema TypeBox gave, so pi-phone's tools kept their schemas when they moved to pi-schema (Pi 1.5).
 *
 * And objects or lists a tool checks itself (PP-683): a parameter with no `type` (pi-schema's `unknown()`) tells the model
 * nothing, so it sends the object as JSON text. `anyObject` declares it an object, and `jsonText` is the tool's
 * `prepareArguments`, which parses what still comes as JSON text before the call is checked against the schema.
 */
import type { Annotations, Schema } from "@earendil-works/pi-schema";

/** Exactly `value`, as `{ type: "string" | "number", const }`: pi-schema's `lit` has no `type`. */
export function literal<const V extends string | number>(value: V, options?: Annotations<V>): Schema<V> {
    return { type: typeof value === "number" ? "number" : "string", const: value, ...options } as Schema<V>;
}

/** An object with any string keys and `value` values, as `patternProperties`: pi-schema's `map` uses `additionalProperties`. */
export function record<T>(value: Schema<T>, options?: Annotations<Record<string, T>>): Schema<Record<string, T>> {
    return { type: "object", patternProperties: { "^.*$": value }, ...options } as Schema<Record<string, T>>;
}

/** An object the tool checks itself, member by member: `{ type: "object" }`, any keys. */
export function anyObject(options?: Annotations<Record<string, unknown>>): Schema<Record<string, unknown>> {
    return { type: "object", ...options } as Schema<Record<string, unknown>>;
}

/** What a parameter given as JSON text must parse to: an object, a list, or a list of objects (each may be JSON text too). */
export type JsonShape = "object" | "array" | "objects";

const kindOf = (value: unknown): string =>
    value === null ? "null" : Array.isArray(value) ? "a list" : typeof value === "object" ? "an object" : typeof value === "string" ? "a text" : typeof value === "number" ? "a number" : typeof value === "boolean" ? "true or false" : typeof value;
const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** `text` parsed as JSON of `want`, or an error naming the tool, the parameter's path, and where the text breaks. */
function parseJson(tool: string, path: string, text: string, want: "object" | "array"): unknown {
    const wanted = want === "object" ? "an object {…}" : "a list […]";
    let value: unknown;

    try {
        value = JSON.parse(text);
    } catch (error) {
        const words = error instanceof Error ? error.message : String(error);
        const at = /at position (\d+)/.exec(words);
        const near = at === null ? "" : `, near «${text.slice(Math.max(0, Number(at[1]) - 30), Number(at[1]) + 30).replace(/\s+/g, " ")}»`;

        throw new Error(`${tool}: ${path} is JSON text that does not parse (${words})${near}: give ${path} as ${wanted}, not as text.`);
    }

    if (want === "object" ? !isPlain(value) : !Array.isArray(value)) {
        throw new Error(`${tool}: ${path} must be ${wanted}, not ${kindOf(value)}.`);
    }

    return value;
}

/**
 * A tool's `prepareArguments` (run before its arguments are checked against its schema): each parameter `shapes` names
 * that came as JSON text is parsed to the object or list it holds; text that does not parse, or parses to the wrong
 * kind, is refused with an error that names the parameter and where it breaks. A list parameter given as plain text
 * that is no JSON is left as it is (the check makes a single value a list of one); in an `objects` list, each item given
 * as text is parsed too. The arguments are copied, never changed.
 */
export function jsonText<T>(tool: string, shapes: Record<string, JsonShape>): (args: unknown) => T {
    return (args) => {
        if (!isPlain(args)) {
            return args as T;
        }

        const out: Record<string, unknown> = { ...args };

        for (const [name, shape] of Object.entries(shapes)) {
            let value = out[name];

            if (typeof value === "string" && (shape === "object" || /^\s*[[{]/.test(value))) {
                value = parseJson(tool, name, value, shape === "object" ? "object" : "array");
            }

            if (shape === "objects" && Array.isArray(value)) {
                value = value.map((item, index) => (typeof item === "string" ? parseJson(tool, `${name}.${index}`, item, "object") : item));
            }

            if (value !== out[name]) {
                out[name] = value;
            }
        }

        return out as T;
    };
}
