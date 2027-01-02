// Interviews: Pi asks a form of questions in pi-interview's format, the person answers it in the app, and Pi gets the
// answers in pi-interview's words. The call waits like an approval; the draft is saved as the person goes.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { InboxDoc } from "@earendil-works/pi-durable";
import { blockedInPlanMode } from "../src/server/extensions/plan.ts";
import { formatAnswers, InterviewsDoc, outcomeText, prefillOf, validateQuestions } from "../src/server/interviews.ts";

const QUESTIONS = {
    title: "Project setup",
    description: "Review my suggestions and adjust as needed.",
    questions: [
        { id: "context", type: "info", question: "Where we are", context: "SSR and edge.", media: { type: "mermaid", mermaid: "flowchart LR\n A --> B" } },
        { id: "framework", type: "single", question: "Which framework?", options: ["React", "Vue", "Svelte"], recommended: "React", weight: "critical" },
        { id: "features", type: "multi", question: "Which features?", options: ["Auth", { label: "Database", recommended: true }, "API"] },
        { id: "unsure", type: "single", question: "Tabs?", options: ["Tabs", "Spaces"], recommended: "Spaces", conviction: "slight" },
        { id: "notes", type: "text", question: "Anything else?" },
    ],
};
const file = join(work, "questions.json");

type Message = { role: string; content: unknown };
const textOf = (message: Message) => lastText({ messages: [message] }).text;

/**
 * "ask later, then work in steps": an async interview, then a long run of four steps (a second of bash each), then an
 * answer that says whether the interview's answers came into it (PP-761); answers after the run are heard back as ever.
 */
function askThenWork(messages: Message[]) {
    const start = messages.findLastIndex((each) => each.role === "user" && textOf(each) === "ask later, then work in steps");

    if (start < 0) {
        return undefined;
    }

    const since = messages.slice(start + 1);
    const steps = since.filter((each) => each.role === "toolResult").length;
    const seen = since.some((each) => each.role === "user" && /Interview \w+ finished\./.test(textOf(each)));
    const last = messages.at(-1)!;

    if (steps === 0) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: JSON.stringify(QUESTIONS), async: true })], { stopReason: "toolUse" });
    }

    if (steps < 5) {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 1" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(last.role === "user" ? `heard back: ${textOf(last)}` : `done working, answers seen: ${seen ? "yes" : "no"}`)]);
}

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    const working = askThenWork((request as { messages: Message[] }).messages);

    if (working !== undefined) {
        return working;
    }

    if (role === "user" && text.endsWith("ask me")) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: JSON.stringify(QUESTIONS) })], { stopReason: "toolUse" });
    }

    if (role === "user" && text.endsWith("ask from the file")) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: file, timeout: 1 })], { stopReason: "toolUse" });
    }

    // The helpers on the session's model (interview-helpers.ts).
    if (role === "user" && text.startsWith("Someone is answering a form. Suggest")) {
        return fauxAssistantMessage([fauxText('Here: ["Solid", "react", "Angular", "Solid"]')]);
    }

    if (role === "user" && text.startsWith("Someone is answering a form. Review")) {
        return fauxAssistantMessage([fauxText('```json\n{"question": "Which UI framework should the app use?", "options": ["React", "Vue.js", "Svelte"], "why": "Names Vue in full."}\n```')]);
    }

    if (role === "user" && text.startsWith("Someone answering a form asks about one")) {
        const asked = /They ask: (.*)$/.exec(text)?.[1];
        const before = (text.match(/They asked: /g) ?? []).length;

        return fauxAssistantMessage([fauxText(`About ${/The option they ask about: (.*)/.exec(text)?.[1]}: ${asked} (${before} before)`)]);
    }

    if (role === "user" && text.endsWith("ask me later")) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: JSON.stringify(QUESTIONS), async: true })], { stopReason: "toolUse" });
    }

    if (role === "user" && text.endsWith("ask later, briefly")) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: JSON.stringify({ questions: [{ id: "n", type: "text", question: "Name?" }] }), async: true, timeout: 1 })], { stopReason: "toolUse" });
    }

    const withdraw = /withdraw (\w+)$/.exec(text);

    if (role === "user" && withdraw !== null) {
        return fauxAssistantMessage([fauxToolCall("interview_withdraw", { id: withdraw[1]!, reason: "the tests settled it" })], { stopReason: "toolUse" });
    }

    if (role === "user" && /Interview \w+ finished\./.test(text)) {
        return fauxAssistantMessage([fauxText(`heard back: ${text}`)]);
    }

    if (role === "user" && text.endsWith("ask badly")) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: '{"questions": [{"id": "a", "type": "single", "question": "?"}]}' })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : "ok")]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
});

after(async () => {
    await app?.close();
    cleanUp();
});

async function ask(id: Parameters<App["commands"]["submit"]>[0], text: string) {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });
    const done = async () => {
        await (await app.harness.submission(submissionId, context))!.wait(context);
        await app.harness.waitForIdle(context);

        return (await modelTexts(app, id)).at(-1)!;
    };

    return { done };
}

const waiting = (id: Parameters<App["approvals"]["forConversation"]>[0]) =>
    app.approvals.forConversation(id).find((each) => each.form?.type === "interview");

test("questions are checked and normalised as pi-interview does", () => {
    const checked = validateQuestions(structuredClone(QUESTIONS));

    assert.deepEqual(checked.questions[2]!.recommended, ["Database"], "an option marked recommended");
    assert.throws(() => validateQuestions({ questions: [{ id: "a", type: "single", question: "?" }] }), /options required/);
    assert.throws(() => validateQuestions({ questions: [{ id: "a", type: "text", question: "?" }, { id: "a", type: "text", question: "?" }] }), /Duplicate question id/);
    assert.throws(() => validateQuestions({ questions: [{ id: "a", type: "single", question: "?", options: ["x"], recommended: "y" }] }), /not in options/);
    assert.throws(() => validateQuestions({ questions: [{ id: "a", type: "text", question: "?", conviction: "strong" }] }), /conviction requires recommended/);

    const text = formatAnswers([{ id: "framework", value: { option: "Vue", note: "smaller" } }, { id: "notes", value: "" }], checked.questions);

    assert.match(text, /^- Which framework\?: Vue \(smaller\)\n\nStructured response data:/);
    assert.doesNotMatch(text, /Anything else/, "empty answers are left out");
    assert.match(outcomeText({ questions: checked, draft: [], status: "cancelled", createdAt: 0 }), /^User closed the interview without answering/);
});

// PP-696: a cancelled form decides nothing. Pi's own pre-selections never come back as the person's answers, and the
// words never tell Pi to go on with them.
test("a cancelled interview decides nothing: pre-selections are not the person's answers, and Pi is told not to act", () => {
    const checked = validateQuestions(structuredClone(QUESTIONS));
    const prefill = prefillOf(checked);
    const at = (draft: Parameters<typeof outcomeText>[0]["draft"], status: "cancelled" | "timeout" | "completed") =>
        outcomeText({ questions: checked, draft, status, createdAt: 0 }, 30);

    assert.deepEqual(prefill, [
        { id: "framework", value: { option: "React" } },
        { id: "features", value: [{ option: "Database" }] },
    ], "what Pi recommends, without the unsure one");

    // Cancelled with only what Pi pre-selected.
    const untouched = at(prefill, "cancelled");

    assert.match(untouched, /^User cancelled the interview\. Nothing in it is their decision/);
    assert.match(untouched, /Do not act on any of it/);
    assert.doesNotMatch(untouched, /Proceed with these inputs|Answered responses|use your best judgment/);
    assert.match(untouched, /Your pre-selected recommendations, left as they were \(not the person's answers\):\n- Which framework\?: React\n- Which features\?: Database/);

    // Cancelled after the person changed one and wrote a note: theirs, as a hint, apart from what they left.
    const changed = at([{ id: "framework", value: { option: "Svelte" } }, prefill[1]!, { id: "notes", value: "Friday" }], "cancelled");

    assert.match(changed, /What they had picked before cancelling \(not confirmed\):\n- Which framework\?: Svelte\n- Anything else\?: Friday/);
    assert.match(changed, /left as they were \(not the person's answers\):\n- Which features\?: Database/);
    assert.doesNotMatch(changed, /Proceed with these inputs/);

    // A pick the same as the recommendation but with a note is the person's.
    assert.match(at([{ id: "framework", value: { option: "React", note: "we know it" } }], "cancelled"), /before cancelling \(not confirmed\):\n- Which framework\?: React \(we know it\)/);

    // Nothing at all: no "use recommended options", no "don't ask".
    const empty = at([], "cancelled");

    assert.doesNotMatch(empty, /use recommended options|Don't ask for clarification/);
    assert.match(empty, /Do not act as if anything was chosen/);

    // A timeout Pi set goes on with its judgment, but its pre-selections are not answers given before it.
    const timedOut = at(prefill, "timeout");

    assert.match(timedOut, /timed out after 30 seconds, without answers from the person/);
    assert.doesNotMatch(timedOut, /Answered responses before timeout/);
    assert.match(timedOut, /left as they were \(not the person's answers\):\n- Which framework\?: React/);

    // Sending the form confirms what was pre-selected.
    assert.match(at(prefill, "completed"), /^User completed the interview form\.\n\nAnswered responses:\n- Which framework\?: React\n- Which features\?: Database/);
});

test("Pi asks; the person answers in the form, saved as they go, and submits: Pi gets the answers", async () => {
    const id = await newSession(app);
    const turn = await ask(id, "ask me");

    await until(() => waiting(id) !== undefined, "the interview");
    const request = waiting(id)!;

    assert.equal(request.form?.type === "interview" && request.form.count, 4, "info is not a question to answer");
    assert.equal(request.form?.type === "interview" && request.form.title, "Project setup");

    const callId = request.form?.type === "interview" ? request.form.callId : "";
    const asked = await app.interview(id, callId, owner(app));

    // What Pi recommends is pre-selected, unless it is unsure.
    assert.deepEqual(asked.draft, [
        { id: "framework", value: { option: "React" } },
        { id: "features", value: [{ option: "Database" }] },
    ]);
    await assert.rejects(app.answerApproval(request.id, true, owner(app)), /answer it in its form/);
    await assert.rejects(app.answerInterview(id, callId, owner(app), { draft: [{ id: "nope", value: "x" }] }), /names one of the questions/);

    const draft = [
        { id: "framework", value: { option: "Svelte", note: "we know it" } },
        { id: "features", value: [{ option: "Auth" }, { option: "Database" }] },
        { id: "notes", value: "Ship by Friday" },
    ];

    await app.answerInterview(id, callId, owner(app), { draft });
    assert.deepEqual((await app.interview(id, callId, owner(app))).draft, draft, "saved as they go");
    assert.ok(waiting(id) !== undefined, "and still waiting");

    await app.answerInterview(id, callId, owner(app), { action: "submit" });
    const answer = await turn.done();

    assert.match(answer, /User completed the interview form/);
    assert.match(answer, /Which framework\?: Svelte \(we know it\)/);
    assert.match(answer, /Which features\?: Auth, Database/);
    assert.match(answer, /Anything else\?: Ship by Friday/);
    assert.equal((await app.interview(id, callId, owner(app))).status, "completed");
    // A second answer is told why (PP-729).
    await assert.rejects(app.answerInterview(id, callId, owner(app), { action: "submit" }), {
        status: 409,
        message: `This interview is no longer waiting: ${owner(app).name} sent it already.`,
    });
});

test("skipping from the card, or a timeout, tells Pi nothing was decided; bad questions say why", async () => {
    const id = await newSession(app);
    const turn = await ask(id, "ask me");

    await until(() => waiting(id) !== undefined, "the interview");
    assert.ok(await app.answerApproval(waiting(id)!.id, false, owner(app)));
    const cancelled = await turn.done();

    assert.match(cancelled, /User cancelled the interview\. Nothing in it is their decision[^]*not the person's answers\):[^]*- Which framework\?: React/);
    assert.doesNotMatch(cancelled, /Proceed with these inputs/);

    mkdirSync(work, { recursive: true });
    writeFileSync(file, JSON.stringify({ title: "Quick", questions: [{ id: "n", type: "text", question: "Name?" }] }));
    const timed = await ask(id, "ask from the file");

    assert.match(await timed.done(), /timed out after 1 seconds, without answers/);
    assert.equal(waiting(id), undefined);

    assert.match(await (await ask(id, "ask badly")).done(), /options required for type ..single/);
});

test("async: the call returns at once, Pi keeps going, and the answers come later as a message that starts a turn", async () => {
    const id = await newSession(app);
    const answer = await (await ask(id, "ask me later")).done();
    const shortId = /Interview (\w+) is open in the app/.exec(answer)?.[1];

    assert.ok(shortId, answer);
    assert.match(answer, new RegExp(`answers come in a message starting \\\\?"Interview ${shortId} finished\\.`));
    // The turn ended, and the form still waits for the person.
    await until(() => waiting(id) !== undefined, "the interview");
    const request = waiting(id)!;
    const callId = request.form?.type === "interview" ? request.form.callId : "";

    await app.answerInterview(id, callId, owner(app), { draft: [{ id: "framework", value: { option: "Vue" } }, { id: "notes", value: "later is fine" }], action: "submit" });
    await until(async () => (await modelTexts(app, id)).some((text) => text.includes("heard back:")), "the answers' message, and Pi's turn");
    const heard = (await modelTexts(app, id)).find((text) => text.includes("heard back:"))!;

    assert.match(heard, new RegExp(`Interview ${shortId} finished\\.`));
    assert.match(heard, /User completed the interview form/);
    assert.match(heard, /Which framework\?: Vue/);
    assert.match(heard, /Anything else\?: later is fine/);
    assert.equal(waiting(id), undefined);

    // A timeout ends it too, and says so.
    await (await ask(id, "ask later, briefly")).done();
    await until(async () => (await modelTexts(app, id)).filter((text) => text.includes("heard back:")).length === 2, "the timeout's message");
    assert.match((await modelTexts(app, id)).filter((text) => text.includes("heard back:"))[1]!, /timed out after 1 seconds, without answers/);
});

test("steer is the default: an async interview's answers come to Pi while it works", () => {
    assert.equal(app.config.delivery("interview"), "steer");
});

for (const mode of ["steer", "queue"] as const) {
    test(`async answers given during a long run, ${mode}: ${mode === "steer" ? "in the run, and Pi's next step sees them" : "after the run"} (PP-761)`, async () => {
        app.config.setDelivery("interview", mode);

        try {
            const id = await newSession(app);
            const { submissionId } = await app.commands.submit(id, owner(app), { text: "ask later, then work in steps", requestId: crypto.randomUUID() });

            await until(() => waiting(id) !== undefined, "the interview");
            const request = waiting(id)!;
            const callId = request.form?.type === "interview" ? request.form.callId : "";

            assert.ok(app.isBusy(id), "Pi works on");
            await app.answerInterview(id, callId, owner(app), { draft: [{ id: "framework", value: { option: "Vue" } }], action: "submit" });
            await (await app.harness.submission(submissionId, context))!.wait(context);
            await app.harness.waitForIdle(context);
            // The answers' message itself: not the tool's result, which names how it will start, nor Pi's words on it.
            const isAnswers = (text: string) => /Interview \w+ finished\./.test(text) && text.includes("User completed the interview form") && !text.includes("heard back");

            await until(async () => (await modelTexts(app, id)).some(isAnswers), "the answers");

            const texts = await modelTexts(app, id);
            const answers = texts.findIndex(isAnswers);
            const done = texts.findIndex((text) => text.includes("done working"));

            assert.ok(answers >= 0 && done >= 0, texts.join("\n"));
            assert.equal(texts.filter(isAnswers).length, 1, "once");

            if (mode === "steer") {
                assert.ok(answers < done, "in the transcript before the run's answer");
                assert.match(texts[done]!, /answers seen: yes/);
            } else {
                assert.match(texts[done]!, /answers seen: no/);
                assert.ok(answers > done, "after the run's answer");
                await until(async () => (await modelTexts(app, id)).at(-1)!.includes("heard back"), "Pi's turn on them");
            }
        } finally {
            app.config.setDelivery("interview", "steer");
        }
    });
}

test("async answers steered into a run that is stopped are sent again, and reach Pi once (PP-761)", async () => {
    const id = await newSession(app);
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "ask later, then work in steps", requestId: crypto.randomUUID() });
    const isAnswers = (text: string) => text.includes("User completed the interview form") && !text.includes("heard back");

    await until(() => waiting(id) !== undefined, "the interview");
    const request = waiting(id)!;
    const callId = request.form?.type === "interview" ? request.form.callId : "";

    await app.answerInterview(id, callId, owner(app), { draft: [{ id: "framework", value: { option: "Vue" } }], action: "submit" });
    await until(async () => ((await app.harness.snapshot(InboxDoc, id, context))?.items ?? []).some((each) => each.mode === "steer"), "the answers, waiting on the run's next step");
    // Stopping the run withdraws what waits on it, the answers too.
    await app.commands.abort(id, owner(app));
    await (await app.harness.submission(submissionId, context))!.wait(context);

    await until(async () => (await modelTexts(app, id)).some(isAnswers), "the answers, sent again", 15_000);
    await app.harness.waitForIdle(context);
    assert.equal((await modelTexts(app, id)).filter(isAnswers).length, 1);
});

test("Pi withdraws its open questions: the form closes saying why, and no message about them comes (PP-702)", async () => {
    const id = await newSession(app);
    const answer = await (await ask(id, "ask me later")).done();
    const shortId = /Interview (\w+) is open in the app/.exec(answer)![1]!;

    await until(() => waiting(id) !== undefined, "the interview");
    assert.match(await (await ask(id, `please withdraw ${shortId}`)).done(), /tool said: Interview \w+ is withdrawn; the person sees why/);
    await until(() => waiting(id) === undefined, "its card gone");

    const kept = Object.values((await app.harness.snapshot(InterviewsDoc, id, context))!.items)[0]!;

    assert.equal(kept.status, "withdrawn");
    assert.equal(kept.reason, "the tests settled it");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(!(await modelTexts(app, id)).some((text) => text.includes("heard back:")), "Pi is not told of what it withdrew");
    assert.match(await (await ask(id, `please withdraw ${shortId}`)).done(), /is withdrawn/, "again: it stays so");
    assert.match(await (await ask(id, "please withdraw nothing1")).done(), /There is no interview nothing1/);
    assert.match(outcomeText(kept), /You withdrew this interview before the person answered \(the tests settled it\)/);
});

test("helpers on the session's model: more options, a review to take, and asking about an option, kept with the interview", async () => {
    const id = await newSession(app);
    const turn = await ask(id, "ask me");

    await until(() => waiting(id) !== undefined, "the interview");
    const request = waiting(id)!;
    const callId = request.form?.type === "interview" ? request.form.callId : "";
    const helpers = app.interviewHelpers;
    const framework = async () => (await app.interview(id, callId, owner(app))).questions.questions.find((each) => each.id === "framework")!;
    const check = app.checkFor(owner(app), id, "steer");

    // More options: new ones only, once each, whatever their case.
    await helpers.moreOptions(id, callId, "framework", check);
    assert.deepEqual((await framework()).options, ["React", "Vue", "Svelte", "Solid", "Angular"]);
    await assert.rejects(helpers.moreOptions(id, callId, "notes", check), /single and multiple choice/);

    // A review is a proposal; using it renames the options, and the person's choice and note go with theirs.
    await app.answerInterview(id, callId, owner(app), { draft: [{ id: "framework", value: { option: "Vue", note: "we know it" } }] });
    const review = await helpers.review(id, callId, "framework");

    assert.deepEqual(review, { question: "Which UI framework should the app use?", options: ["React", "Vue.js", "Svelte"], why: "Names Vue in full." });
    assert.equal((await framework()).question, "Which framework?", "not applied until used");
    const used = await helpers.useReview(id, callId, "framework", review, check);

    assert.equal((await framework()).question, "Which UI framework should the app use?");
    assert.deepEqual((await framework()).options, ["React", "Vue.js", "Svelte"]);
    assert.equal((await framework()).recommended, "React");
    assert.deepEqual(used.draft.find((each) => each.id === "framework")?.value, { option: "Vue.js", note: "we know it" });
    await assert.rejects(helpers.useReview(id, callId, "framework", { question: "?", options: ["one"] }, check), /at least two options/);

    // Asking: the thread grows, the model reads what came before, and it stays with the interview.
    await helpers.ask(id, callId, "framework", "Svelte", "Pros and cons?", check);
    const asked = await helpers.ask(id, callId, "framework", "Svelte", "Is it fast?", check);

    assert.deepEqual(
        asked.asked?.["framework\nSvelte"]?.map((each) => [each.q, each.a]),
        [
            ["Pros and cons?", "About Svelte: Pros and cons? (0 before)"],
            ["Is it fast?", "About Svelte: Is it fast? (1 before)"],
        ],
    );
    await assert.rejects(helpers.ask(id, callId, "framework", "Ember", "Hm?", check), /Not one of this question's options/);

    // Pi gets the answer with the question as it is now.
    await app.answerInterview(id, callId, owner(app), { action: "submit" });
    assert.match(await turn.done(), /Which UI framework should the app use\?: Vue\.js \(we know it\)/);
    await assert.rejects(helpers.moreOptions(id, callId, "framework", check), /This interview is no longer waiting: .* sent it already/);
});

test("asking is allowed in plan mode: the person answers, Pi changes nothing", () => {
    assert.equal(blockedInPlanMode("interview", { questions: "{}" }), undefined);
});
