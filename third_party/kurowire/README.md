# Kurowire's grid and Kuro, for pi-phone's Grid

From [pasevin/kurowire](https://github.com/pasevin/kurowire) (v0.16.1 by Aleksandr Pasevin; MIT, © 2026 Aleksandr
Pasevin, see `LICENSE`), at commit `020d13a1cd9cc03550efd9f0443c20269dd2fa93`; the lines and their routing from v0.18.0,
at commit `ef20b2cd0a229fe5ef32176d192894835e6f563e` (PP-736). Kurowire is a React plugin of Pi Roam;
pi-phone's Grid is a drop-in that comes with the app (`src/extensions-bundled/grid.ts` and `grid/`, PP-701), drawn with
the app's Preact and htm without a build, so nothing is copied as a file: these parts are ported, and changed:

| Kurowire | pi-phone (`src/extensions-bundled/grid/`) | What came over |
| --- | --- | --- |
| `kuro.ts`, `kuro.tsx`, `kuro.module.css` | `kuro.js`, `motion.js`, `grid.css` (`.grid-kuro`) | Kuro's paths (body, the eyes of each mood), its seven moods, the eyes opening on a new mood, reading, blinking and hopping by transform only, reduced motion. The motion runs on the app's one clock (`pocket.tick`), never a looping CSS animation, and in Kurowire's calm default only what has work moves |
| `kuro.ts` `moodOf` | `model.js` `moodOf` | The moods' meaning (ready, works, waits for another agent, calls for you, glad of an answer not seen, asleep, hurt), from `host.sessions.list` |
| `geometry.ts` | `geometry.js` | The camera as the grid point at the view's top left and a zoom, a zoom about a point, fitting, bounds and overlap, the grid unit, `snapped` (aligning a card with its neighbours, with guides) and `tidied` (columns by links) |
| `grid/gestures.ts`, `grid/stage.ts` | `gestures.js`, `page.js` | A press that becomes a drag past a slop, the world moved by one transform without a redraw, the dots of the grid at coarser steps far out, letters scaled against the zoom, the wheel that pans and zooms with Ctrl; touch (one finger pans, two pinch, a held finger lifts a card) is pi-phone's |
| `routing.ts`, `routing/lines.ts`, `routing/around.ts`, `routing/heap.ts` (`ef20b2c`) | `routing.js` | The sides two cards face each other with, the lines of a side spread as a bundle (`portsOf`), the direct elbow out a margin, corners rounded, the way around cards (A* with a cost for each turn on the lines their edges give, within a reach), and the `Router` that keeps a route until its ends or a card within its reach move, with the dragged card's lines straight meanwhile |
| `links/line.tsx`, `links/links.module.css` (`ef20b2c`) | `page.js`, `grid.css` (`.grid-line`, `.grid-line-end`) | Lines thicker far out (`--thick`), one solid line for kin, dotted only for what is not a link, a ring only at the end of who leads (`originOf`), beside the card; their flow stays on the app's clock, not a looping CSS animation |
| `cards/cards.module.css`, `cards/agent-card.tsx` head, `links/line.tsx` `.glow` and `.flowLabel` (`ef20b2c`) | `grid.css` (`--grid-run`, `--grid-wait`, `--grid-done`, `--grid-fail`, `--grid-lead-tint`, `.grid-pill`, `.grid-role`, `.grid-line-glow`, `.grid-line-chip`), `cards.js`, `page.js` (PP-738) | The colours of a state: a card's border and its corners' brackets lit by its state, the operator's (here: the main card's and a board lead's) tinted body and role tag, the head in two rows with the state's pill and its mark, a line carrying work lit with a faint wide glow under it and its task's title on it in a mono pill, "Answered: …" green a while after; colours from the app's theme, not Kurowire's |
| `glance/far.tsx`, collapsed cards, `controls/top`, the minimap, `welcome.tsx`, "Add something already here…" | `parts.js`, `page.js` | Far out a card says the same in letters that can still be read; a collapsed card says the job, not the words, and a step's time once it hangs; "N for you", "N running", find; the small map with the zoom; an empty grid's welcome; adding sessions one has with Tick all and one Undo |

Not taken: sectors, cells, operators, notes, the rail, protocols, themes, and the lines' looping glow and flow.
