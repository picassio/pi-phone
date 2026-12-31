// Who is here, smoothed in the app (PP-732, `web/here.js`): the server says a dropped link is a departure at once, and a
// reload or a phone that changes networks comes back a moment later. A departure, or fewer tabs or devices, shows only
// once it lasted `DEPART_MS` (3 s): a flicker under that shows nothing; who comes, and every other change, at once.
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: a browser module, without types.
import { createHere, DEPART_MS } from "../web/here.js";

type Person = { id: string; name: string; tabs: number; devices: number; away?: boolean; typing?: string };

function clock() {
    const timers = new Map<number, { run: () => void; at: number }>();
    let now = 0;
    let next = 0;

    return {
        timers,
        fake: {
            set: (run: () => void, ms: number) => (timers.set(++next, { run, at: now + ms }), next),
            clear: (handle: number) => void timers.delete(handle),
            now: () => now,
        },
        pass(ms: number) {
            const end = now + ms;

            for (;;) {
                const due = [...timers].filter(([, each]) => each.at <= end).sort((a, b) => a[1].at - b[1].at)[0];

                if (due === undefined) {
                    break;
                }

                timers.delete(due[0]);
                now = due[1].at;
                due[1].run();
            }

            now = end;
        },
    };
}

const ann = (devices = 1, more: Partial<Person> = {}): Person => ({ id: "ann", name: "Ann", tabs: devices, devices, ...more });
const bob = (more: Partial<Person> = {}): Person => ({ id: "bob", name: "Bob", tabs: 1, devices: 1, ...more });

test("a departure under 3 s shows nothing; one that lasts shows once, after 3 s", () => {
    const time = clock();
    const shown: Person[][] = [];
    const here = createHere((people: Person[]) => shown.push(people), time.fake);

    assert.equal(DEPART_MS, 3000);
    here.update(7, [ann(), bob()]);
    assert.equal(shown.length, 1);

    // Bob's phone changes networks: gone, and back 1.5 s later as a new link.
    here.update(7, [ann()]);
    time.pass(1500);
    here.update(7, [ann(), bob()]);
    time.pass(5000);
    assert.equal(shown.length, 1, "the flicker did not show");
    assert.equal(time.timers.size, 0);

    // Bob closes the tab: still shown for 3 s, then gone, once.
    here.update(7, [ann()]);
    time.pass(2999);
    assert.equal(shown.length, 1);
    time.pass(1);
    assert.equal(shown.length, 2);
    assert.deepEqual(shown.at(-1), [ann()]);
    time.pass(10_000);
    assert.equal(shown.length, 2, "once");
});

test("who comes, and away or typing, show at once; fewer devices wait as a departure does", () => {
    const time = clock();
    const shown: Person[][] = [];
    const here = createHere((people: Person[]) => shown.push(people), time.fake);

    here.update(7, [ann()]);
    here.update(7, [ann(), bob()]);
    assert.deepEqual(shown.at(-1), [ann(), bob()], "an arrival: at once");
    here.update(7, [ann(), bob({ typing: "chat" })]);
    assert.deepEqual(shown.at(-1), [ann(), bob({ typing: "chat" })], "typing: at once");

    // The owner opens the session on the laptop too: two devices at once.
    here.update(7, [ann(2), bob()]);
    assert.deepEqual(shown.at(-1), [ann(2), bob()]);
    const count = shown.length;

    // The laptop reloads: one device a moment, then two again.
    here.update(7, [ann(1), bob()]);
    time.pass(800);
    here.update(7, [ann(2), bob()]);
    time.pass(5000);
    assert.equal(shown.length, count, "the reload did not show");

    // Fewer devices, and away meanwhile: away shows at once, with the devices held until 3 s.
    here.update(7, [ann(1, { away: true }), bob()]);
    assert.deepEqual(shown.at(-1), [ann(2, { tabs: 2, away: true }), bob()]);
    time.pass(3000);
    assert.deepEqual(shown.at(-1), [ann(1, { away: true }), bob()]);
});

test("another session starts afresh: nothing of the one before is held or shown later", () => {
    const time = clock();
    const shown: { people: Person[]; key: number }[] = [];
    const here = createHere((people: Person[], key: number) => shown.push({ people, key }), time.fake);

    here.update(7, [ann(), bob()]);
    here.update(7, [ann()]);
    here.update(8, [ann()]);
    time.pass(5000);
    assert.deepEqual(shown.map((each) => each.key), [7, 8], "no late departure from session 7");
    assert.equal(time.timers.size, 0);
    here.update(8, []);
    here.close();
    time.pass(5000);
    assert.equal(shown.length, 2, "closed: nothing more");
});
