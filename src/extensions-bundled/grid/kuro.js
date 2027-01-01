// Kuro, the face on each Grid card (PP-701): the character 黒 (black) with its eyes open, after Kurowire's `kuro.ts` and
// `kuro.tsx` (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire), drawn with the same paths. How it looks says how
// its session does (`model.js` moods). What moves is the eyes' own layer and the face, by transform only, from the app's
// clock (`motion.js`, `pocket.tick`): a face out of view, a hidden page, or reduced motion stands still.

export const VIEW = "0 0 34 29";
/** Its head, around its eyes, and what is below: its neck, its body and four feet. */
const HEAD = "M3 1h28v14h-28Z";
const BELOW =
    "M13 15h8v2h-8Z" +
    "M1 17h32v4.5h-32Z" +
    "M4 23Q6.500 23.200 9.200 23.100Q9 26 8.200 28.700Q4.500 28.500 0.500 28Q3 25.700 4 23Z" +
    "M10.800 23.100H16.100L17 28.500Q13.600 28.300 10.200 28.800Q10.900 26 10.800 23.100Z" +
    "M17.700 23.100L22.300 22.900L25 28.600Q21.700 28.300 18.700 28.700Z" +
    "M23.900 22.900L29.200 22.500L33.600 27.800Q30 28.200 26.600 29Z";
/** All of it but the eyes. */
export const BODY = HEAD + BELOW;
/** The left eye and the right one, 14 beside it, for each mood. */
export const EYES = {
    awake: "M7 5h6v6h-6ZM21 5h6v6h-6Z",
    works: "M7 8h6v3.4h-6ZM21 8h6v3.4h-6Z",
    waits: "M8.6 6.4h6v4.4h-6ZM22.6 6.4h6v4.4h-6Z",
    calls: "M6 4h8v8h-8ZM20 4h8v8h-8Z",
    glad: "M6 9.9L10 4.9L14 9.9L12.2 11.3L10 8.5L7.8 11.3Z" + "M20 9.9L24 4.9L28 9.9L26.2 11.3L24 8.5L21.8 11.3Z",
    asleep: "M7 7.1h6v1.8h-6ZM21 7.1h6v1.8h-6Z",
    hurt:
        "M6.3 5.7L7.7 4.3L10 6.6L12.3 4.3L13.7 5.7L11.4 8L13.7 10.3L12.3 11.7L10 9.4L7.7 11.7L6.3 10.3L8.6 8Z" +
        "M20.3 5.7L21.7 4.3L24 6.6L26.3 4.3L27.7 5.7L25.4 8L27.7 10.3L26.3 11.7L24 9.4L21.7 11.7L20.3 10.3L22.6 8Z",
};

/**
 * The face as a component of the app's Preact (`html` is `pocket.html`): as large as the letters beside it ask for
 * (`font-size`). Its mood is said in words beside it, so it is not read out. A new mood draws its eyes again, which opens
 * them (`grid-kuro-opens`, once), and gives it the clock's kind for that mood (`mood-<mood>`); `still`: it never moves
 * on the clock (the face of "N for you", PP-741).
 */
export const kuroOf = (html) =>
    function Kuro({ mood, still = false }) {
        return html`<span class=${`grid-kuro mood-${mood}`} data-still=${still ? "" : undefined} aria-hidden="true">
            <svg viewBox=${VIEW}><path d=${BODY} /></svg>
            <svg key=${mood} class="grid-kuro-eyes" viewBox=${VIEW}><path d=${EYES[mood] ?? EYES.awake} /></svg>
        </span>`;
    };
