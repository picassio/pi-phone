// The Grid's browser part (PP-701): its button on the rail, its page (bare: it draws all of it, edge to edge), "See on
// the grid" in each session's menu and on each session of Running now, and what moves on the app's clock. Everything of
// the app's comes through `pocket` (PP-706).
import { actPartsOf } from "./act.js";
import { cardPartsOf } from "./cards.js";
import { MOVERS } from "./motion.js";
import { gridPageOf } from "./page.js";
import { partsOf } from "./parts.js";
import { sectorPartsOf } from "./sectors.js";
import { WORDS } from "./words.js";

export const pocketApi = 2;

/** Three cards, two joined to the one above: the Grid's mark. */
const CANVAS = "M8 3h8v5H8zM3 16h7v5H3zM14 16h7v5h-7zM12 8v4M6.5 16v-4h11v4";

export default function createGrid(pocket) {
    const words = () => WORDS[pocket.language()] ?? {};
    const say = (english, vars) => pocket.t(words()[english] ?? english, vars);
    const sayN = (n, one, other, vars) => pocket.tn(n, words()[one] ?? one, words()[other] ?? other, vars);

    pocket.style("grid.css");

    const parts = partsOf(pocket, say, sayN);
    const act = actPartsOf(pocket, say, sayN);
    const GridPage = gridPageOf(pocket, say, sayN, parts, act, cardPartsOf(pocket, say, sayN, parts), sectorPartsOf(pocket, say, sayN, act));

    pocket.page({ id: "main", title: say("Grid"), component: GridPage, bare: true, swipe: false });
    pocket.rail({ id: "grid", title: say("Grid"), iconPath: CANVAS, page: "main" });
    pocket.sessionMenu({
        id: "see",
        label: say("See on the grid"),
        iconPath: CANVAS,
        row: true,
        running: true,
        run: (id) => pocket.openPage("main", { focus: Number(id) }),
    });

    for (const kind of MOVERS) {
        pocket.tick({ selector: kind.selector, variables: kind.variables, set: kind.set });
    }
}
