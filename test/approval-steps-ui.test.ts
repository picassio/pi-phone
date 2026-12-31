// Cards as flows with numbered steps (PP-729), in a real browser at 390, 1280 and 1920 px: a plain card answers with its
// step; a card for several people says whom it asks and how they decide, takes one answer from each, and shows the
// answers so far; the Interview sheet reads its interview again when its card goes (a Stop, another tab) and says how
// it ended. With PHONE_SHOTS, screenshots and the layout check's report go there.
import { type App, cleanUp, cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel } from "./helpers.ts";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ApprovalAnswer, ApprovalRequest } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";
import { describeLayout, layoutCheck, parseLayout } from "../src/server/layout-check.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
const LARGE = { width: 1920, height: 1080, scale: 1, mobile: false };
const QUESTIONS = { title: "Release plan", questions: [{ id: "go", type: "single", question: "Ship it today?", options: ["Yes", "No"] }] };

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("ask me")) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: JSON.stringify(QUESTIONS) })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("ok")]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;
let cards = 0;

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel(route));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "steps-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    session = await newSession(app);
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

async function until(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> {
    const started = Date.now();

    while (!(await check())) {
        if (Date.now() - started > timeoutMs) {
            throw new Error(`Timed out waiting for ${what}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const present = (selector: string, what: string) => until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`), what);
const textOf = (selector: string) => inPage<string>(`return JSON.stringify((document.querySelector(${JSON.stringify(selector)})?.innerText ?? "").trim().replace(/\\s+/g, " "))`);
const click = (selector: string, label: string) =>
    page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].find((each) => each.innerText.trim() === ${JSON.stringify(label)}).click(); return "true";`);

/** A bash call's card waiting in the session; the promise is its answer. */
function ask(extra: Partial<ApprovalRequest> = {}): { id: string; answered: Promise<ApprovalAnswer> } {
    cards += 1;
    const id = `steps-ui-${cards}`;

    return {
        id,
        answered: app.approvals.request(
            { id, conversationId: session, taskId: cards as never, callId: `call-${cards}`, tool: "bash", subject: "npm publish", reason: "It publishes the package.", createdAt: Date.now(), ...extra },
            context,
        ),
    };
}

/** The layout check's report now, as the screenshot tool gives it; with PHONE_SHOTS, a picture and the report saved too. */
async function measure(name: string, width: number) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const report = parseLayout(JSON.parse(await page.evaluate(`return JSON.stringify(${layoutCheck(width)})`)), width);

    assert.ok(report !== undefined, "the layout check answered");

    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        writeFileSync(join(SHOTS, `${name}.layout.txt`), `${describeLayout(report)}\nRAW ${JSON.stringify(report.found)}\n`);
    }

    return report;
}

/**
 * The kinds the ui-verify skill must bring to zero, of what is inside `within`. A command's `$` is a hint in `--faint`
 * (3:1 or more by design, PP-399: test/theme-contrast.test.ts), as on master: named in the report, not fixed here.
 */
async function mustFix(report: Awaited<ReturnType<typeof measure>>, within: string) {
    const kinds = report.found.filter(
        (each) => ["cut", "covered", "contrast", "small-text", "emoji", "small-target"].includes(each.kind) && !(each.kind === "contrast" && each.what.startsWith("span.cmd-sign ")),
    );
    const inside = await inPage<boolean[]>(
        `return JSON.stringify(${JSON.stringify(kinds.map((each) => each.what.split(" ")[0]))}.map((selector) => { try { return document.querySelector(${JSON.stringify(within)}).querySelector(selector) !== null; } catch { return true; } }))`,
    );

    return kinds.filter((_, index) => inside[index]);
}

const WIDTHS = [[VIEWPORTS.mobile, "390"], [VIEWPORTS.desktop, "1280"], [LARGE, "1920"]] as const;

for (const [viewport, label] of WIDTHS) {
    test(`at ${label} px: a plain card's Allow names its step and answers it`, real, async () => {
        await page.setViewport(viewport);
        const card = ask();

        await page.navigate(`${base}/s/${Number(session)}`);
        await present("[data-part=approval]", "the card");

        const report = await measure(`steps-plain-${label}`, viewport.width);

        assert.deepEqual(await mustFix(report, "[data-part=approval]"), [], describeLayout(report));
        await click("[data-part=approval] button", "Allow");
        assert.deepEqual(await card.answered, { allow: true, by: owner(app).name });
    });

    test(`at ${label} px: a card for two people says whom it asks, takes one answer from each, and shows them`, real, async () => {
        await page.setViewport(viewport);
        const bea = app.config.users.find((each) => each.name === "Bea") ?? app.config.addUser("Bea", "guest").user;
        const me = owner(app);
        const card = ask({ audience: { people: [me.id, bea.id], policy: "quorum", quorum: 2 } });

        await page.navigate(`${base}/s/${Number(session)}`);
        await present("[data-part=approval-audience]", "whom it asks");
        assert.equal(await textOf("[data-part=approval-audience]"), `Asks ${me.name}, Bea: 2 yes decide.`);

        const asked = await measure(`steps-audience-${label}`, viewport.width);

        assert.deepEqual(await mustFix(asked, "[data-part=approval]"), [], describeLayout(asked));
        await click("[data-part=approval] button", "Allow");
        await present("[data-part=approval-votes]", "the answers so far");
        assert.equal(await textOf("[data-part=approval-audience]"), `Asks ${me.name}, Bea: 2 yes decide. ${me.name}: yes You answered: it waits for the others.`);
        assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll("[data-part=approval] .approval-actions button").length)`), 0, "no second answer to give");

        const voted = await measure(`steps-audience-voted-${label}`, viewport.width);

        assert.deepEqual(await mustFix(voted, "[data-part=approval]"), [], describeLayout(voted));
        assert.equal(await app.answerApproval(card.id, true, bea, false, undefined, { step: app.approvals.waiting(card.id)?.step }), true);
        assert.deepEqual(await card.answered, { allow: true, by: `${me.name}, Bea` });
    });
}

for (const [viewport, label] of WIDTHS) {
    test(`at ${label} px: the Interview sheet open while its session is stopped reads it again and says who stopped it`, real, async () => {
        await page.setViewport(viewport);
        const id = await newSession(app);
        const me = owner(app);
        const interview = () => app.approvals.forConversation(id).find((each) => each.form?.type === "interview");

        await app.commands.submit(id, me, { text: "ask me", requestId: crypto.randomUUID() });
        await until(() => interview() !== undefined, "the interview");
        await page.navigate(`${base}/s/${Number(id)}`);
        await present(".interview-card", "the interview's card");
        await click(".interview-card button", "Answer");
        await present(".interview button.primary", "the form with Submit");
        await app.commands.abort(id, me, { hold: true });
        await app.endingInterview;
        await present("[data-part=interview-ended]", "how it ended");
        assert.equal(await textOf("[data-part=interview-ended]"), `This interview ended: ${me.name} stopped the session before it was answered.`);

        const report = await measure(`steps-interview-stopped-${label}`, viewport.width);

        assert.deepEqual(await mustFix(report, ".interview"), [], describeLayout(report));
    });
}
