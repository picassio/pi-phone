/**
 * Pi controls computers (PP-178): desktop apps on the owner's machines, through open-computer-use (`computer-control.ts`),
 * as phone control does Android apps (`extensions/phone.ts`).
 * - `computer_control`: start a session (one card the owner approves: the machine, the apps, the minutes Pi asks for),
 *   stop it, say how the machines stand, or set a machine's desktop setup line.
 * - `computer_screen`: an app's window as numbered elements (ocu's outline).
 * - `computer_act`: click (an element or a point of the window's picture), set a value, type, press a key, scroll, an
 *   element's other action, wait; answers with the window after it. A password field only by a saved secret's name
 *   (`secret`, as Pi's browser's `browser_type`): the secrets module checks the folder and asks first when the secret
 *   says so (`extensions/secrets.ts`), and its value reaches ocu alone, never Pi.
 * - `computer_screenshot`: a picture of the window, with marks; what the owner typed on a sign-in card blacked out.
 * - `computer_sign_in`: the owner types a username, a password or a one-time code on a card (PP-183), each straight into
 *   the element Pi named through ocu; Pi never sees them, and reads `[password for <app>]` and the like in their place.
 * - `computer_control setup` with crd (PP-263): Chrome Remote Desktop on a Windows machine, so the owner unlocks its locked
 *   screen from their phone (ocu cannot pass the lock screen): install, connect, remove, each on a card. Connect's card
 *   takes Google's command and a PIN, which go to the machine through the server (`answerCrdConnect`), never to Pi.
 * The owner's alone; never on the team server, never in plan mode.
 */
import { arr, bool, int, num, obj, opt, str, union } from "@earendil-works/pi-schema";
import { literal, record } from "../tool-schema.ts";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import type { ComputerAction, ComputerApp, ComputerSession } from "../computer-control.ts";
import { ComputerLocked, engineOf, MINUTES } from "../computer-control.ts";
import { runOnComputer } from "../computer-run.ts";
import { approveFor } from "../risky.ts";
import { runModelFor } from "../run-model-card.ts";
import { lockedNote, unlockAdvice } from "../computer-windows.ts";
import { CU_DRIVER_TOOL } from "../machine-tools.ts";
import { report, runDecider } from "../browser/run.ts";
import { ChromeRemoteDesktop, CRD_HEADLESS, crdConnected, crdWord, installPlan, removePlan } from "../crd.ts";
import type { DesktopApp } from "../computer-outline.ts";
import { COMPUTER_TOOLS } from "../deferred-tools.ts";
import { fencedScreen } from "../fence.ts";
import type { PocketHost } from "../host.ts";
import { AREA, MARK_STYLE, MARKS_NOTE } from "../mark-schema.ts";
import { type Mark, markUp } from "../markup.ts";
import { clockText } from "../phone-events.ts";

const reply = (text: string, isError = false) => ({ output: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The sign-in card's field names: fixed, never the window's (a window could put its own words on the card). */
export const SIGN_IN_LABELS = { username: "Username", password: "Password", code: "Code" } as const;

/** The Secrets name a sign-in to an app on a machine is kept under (Remember on the card). */
export const signInSecret = (machineName: string, app: string) => `LOGIN_${`${machineName}_${app}`.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;

/** In every prompt while the module is on. */
export const COMPUTER = `Computer control: you can see and operate desktop apps on the owner's machines (Linux, Windows, macOS: computer_control status says), in a control session the owner approves on a card. computer_control start names the machine, the apps (as computer_control status or the card's error lists them: their window titles or names) and the minutes you need (5 to 60; ask again with a new card for more); only those apps may be read or touched, so ask with a new card for another, or with follow: true when the work opens other apps (a dialog of another program). Then computer_screen reads an app's window as numbered elements (with States: checked, focused, disabled and the like when they hold), computer_act presses, types, presses keys and scrolls (an element by its number, or its label and role), and answers with the window after it (use the newest numbers), and computer_screenshot shows the window as a picture. computer_run carries out one concrete goal in an app on its own, a step at a time (a goal, every text to put in values, a secret as { secret: NAME }), as browser_run does in Pi's browser: faster and cheaper than driving each step yourself; when it stops (needs_value, blocked, stuck_loop, unverified_done), read why and go on yourself or run again. Clicks need the real-mouse mode (real_mouse on start). When an action says the window changed since it was read, nothing was done: read it again. An app in front is refused (someone uses it); a locked screen is read, not acted on. Never type a password or a one-time code as text: fill a password field ([password] in the outline) with type and secret: "NAME" (one of the owner's saved secrets you may use, secrets_list), whose value goes into the field and never to you; otherwise call computer_sign_in with the fields' numbers (username, password, code): the owner types them on a card, they go straight into the window, and you read [password for <app>] and the like in their place. Never ask for a password or a code in the chat. pi-phone itself, banking and payment apps, password managers and the owner's Never list are never read or controlled. While the owner has taken the computer over (the panel's Take over), wait until they hand it back. Ask the owner before anything that pays, sends, books, or deletes. Stop the session with computer_control stop as soon as you are done; it also ends shortly after your turn ends. A window on the machine shows that you are using it, with Stop. Say plainly what you read or did, and what you could not.`;

export default function createComputer(host: PocketHost) {
    const control = host.computer;
    const machine = opt(str({ description: "The machine (name or id); default: the one this session controls" }));
    const appParam = opt(str({ description: "The app, by its label on the card or its name; default: the one the panel shows" }));

    /** The owner's Pi only: refused for guests, and on the team server. */
    const refusedFor = (conversationId: unknown): string | undefined => {
        const unavailable = control.unavailable();

        if (unavailable !== undefined) {
            return unavailable;
        }

        const asker = host.requesterOf(Number(conversationId) as never);

        return asker === undefined || host.person(asker).role !== "owner" ? "Computer control is the owner's: it works only for what the owner asks." : undefined;
    };

    /** The session this conversation's Pi controls a machine in, or why not. */
    const sessionOf = (conversationId: unknown, wanted: string | undefined): ComputerSession => {
        const refused = refusedFor(conversationId);

        if (refused !== undefined) {
            throw new Error(refused);
        }

        if (wanted !== undefined) {
            return control.sessionFor(control.machine(wanted).id, Number(conversationId));
        }

        const session = control.sessionOfConversation(Number(conversationId));

        if (session === undefined) {
            throw new Error("This session controls no computer now. Ask for one with computer_control start, naming the machine and the apps: the owner approves it on a card.");
        }

        return session;
    };

    const left = (session: ComputerSession) => `${Math.max(0, Math.ceil((session.until - Date.now()) / 60_000))} min left, until ${clockText(session.until)}`;
    const footer = (session: ComputerSession) => `(Computer control on ${session.machineName}: ${left(session)}.)`;

    /** An app of the machine's list by window title or name: exact, else the one that contains it. */
    const findApp = <T extends DesktopApp>(apps: readonly T[], wanted: string): T | T[] => {
        const name = wanted.trim().toLowerCase();
        const exact = apps.find((each) => each.name.toLowerCase() === name) ?? apps.find((each) => each.window.toLowerCase() === name) ?? apps.find((each) => each.id.toLowerCase() === name);

        if (exact !== undefined) {
            return exact;
        }

        const near = apps.filter((each) => each.window.toLowerCase().includes(name) || each.name.toLowerCase().includes(name));

        return near.length === 1 ? near[0]! : near;
    };

    const listed = (apps: readonly DesktopApp[]) =>
        apps
            .filter((each) => each.running)
            .map((each) => `${each.window || each.name} (${each.name})`)
            .join(", ") || "none with a window";

    /** How Chrome Remote Desktop stands on a Windows machine, in words, or why that is unknown. */
    const crdLine = (id: string) => host.machineTools.crd.status(id).then(crdWord, (error: unknown) => `unknown (${message(error)})`);

    /** How the owner unlocks a machine's locked screen (on Windows, Chrome Remote Desktop from their phone, PP-263). */
    const unlocking = async (id: string, name: string, full: boolean): Promise<string> => {
        const windows = host.machineStore.list().find((each) => each.id === id)?.remote?.platform === "windows";
        const crd = windows ? await host.machineTools.crd.status(id).then(crdWord, () => undefined) : undefined;

        if (crd === undefined) {
            return full ? `${name}'s screen is locked: Pi reads windows, but clicks and keys wait until the owner unlocks it.` : `Ask the owner to unlock ${name}.`;
        }

        return full ? `${name}'s ${lockedNote(name, crd)}.` : `${unlockAdvice(name, crd)}.`;
    };
    const lockedLine = (id: string, name: string) => unlocking(id, name, true);

    /** An error in Pi's words: a locked screen with how the owner unlocks it. */
    const said = async (error: unknown, session?: ComputerSession): Promise<string> =>
        error instanceof ComputerLocked ? `${error.message} ${await unlocking(error.machine, session?.machineName ?? error.machine, false)}` : message(error);

    /**
     * `computer_control setup` with crd (PP-263): the owner's card first, each time. Install and remove show what changes
     * (`installPlan`, `removePlan`); connect's card takes Google's command and a PIN, sent by the owner straight to the
     * server (`answerCrdConnect`), which answers the card only once the machine is connected: Pi learns the outcome, never
     * the values.
     */
    const crdSetup = async (wanted: string, what: "install" | "connect" | "remove", reason: string, api: { conversationId: unknown; callId?: string; taskId: unknown }, context: unknown) => {
        const name = wanted.trim().toLowerCase();
        const machine = host.machineStore.list().find((each) => each.id === wanted.trim()) ?? host.machineStore.list().find((each) => each.name.toLowerCase() === name);

        if (machine === undefined) {
            return reply(`There is no machine ${wanted}.`, true);
        }

        if (machine.remote === undefined) {
            return reply(`${machine.name} is not connected: connect it in Settings › Machines.`, true);
        }

        if (!ChromeRemoteDesktop.supports(machine)) {
            return reply(`Chrome Remote Desktop is for the owner's own Windows x64 machines for now (Linux and macOS come later); ${machine.name} is ${machine.remote.platform} ${machine.remote.arch}${machine.team === undefined ? "" : ", a team machine"}.`, true);
        }

        const crd = host.machineTools.crd;
        const before = await crd.status(machine.id);

        if (what === "install" && before.installed) {
            return reply(`Chrome Remote Desktop ${before.version ?? ""} is installed on ${machine.name} already: ${crdWord(before)}.${crdConnected(before) ? "" : ' Connect it with crd: "connect".'}`);
        }

        if (what !== "install" && !before.installed) {
            return reply(`Chrome Remote Desktop is not installed on ${machine.name}${what === "connect" ? ': install it first (crd: "install")' : ": nothing to remove"}.`, what === "connect");
        }

        if (what === "connect" && crdConnected(before)) {
            return reply(`Chrome Remote Desktop on ${machine.name} is connected already: the owner unlocks it from the Chrome Remote Desktop app on their phone, with their PIN. To connect it to another account, remove it first.`);
        }

        const answer = await host.approvals.request(
            {
                id: `computer_setup-${String(api.conversationId)}-${String(api.callId)}`,
                conversationId: Number(api.conversationId) as never,
                taskId: api.taskId as never,
                ...(api.callId === undefined ? {} : { callId: api.callId }),
                tool: "computer_control",
                subject:
                    what === "install" ? installPlan(machine.name) : what === "remove" ? removePlan(machine.name) : `Connect Chrome Remote Desktop on ${machine.name} to your Google account`,
                reason: reason || (what === "connect" ? "So you can unlock it from your phone" : what === "install" ? `Unlock and see ${machine.name} from your phone` : `Remove Chrome Remote Desktop from ${machine.name}`),
                ...(what === "connect" ? { form: { type: "crd-connect" as const, machine: machine.id, machineName: machine.name } } : {}),
                createdAt: Date.now(),
            },
            context as never,
        );

        if (!answer.allow) {
            return reply(`${answer.by === "superseded" ? "The request was replaced" : `${answer.by} said ${what === "connect" ? "not now" : "no"}`}: nothing changed on ${machine.name}.`, true);
        }

        if (what === "install") {
            const done = await host.machineTools.installCrd(machine.id);

            return reply(`${done.said}${done.ok ? ' Next, crd: "connect" asks the owner to connect it to their Google account on a card.' : ""}`, !done.ok);
        }

        if (what === "remove") {
            await host.machineTools.removeCrd(machine.id);

            return reply(`Chrome Remote Desktop is removed from ${machine.name}, with its host config. It stays in the owner's list at https://remotedesktop.google.com/access, offline, until they delete it there.`);
        }

        const after = await crd.status(machine.id);

        return reply(
            crdConnected(after)
                ? `Chrome Remote Desktop on ${machine.name} is connected to the owner's Google account. They unlock and see it from the Chrome Remote Desktop app on their phone (or ${CRD_HEADLESS.replace("/headless", "/access")}), with the PIN they chose; you never saw the code or the PIN.`
                : `The owner answered the card, but Chrome Remote Desktop on ${machine.name} is ${crdWord(after)} now.`,
            !crdConnected(after),
        );
    };

    const controlTool = defineTool({
        name: "computer_control",
        description:
            "Start, stop, or check a computer control session: Pi reads and operates desktop apps on one of the owner's machines, through machine tools: ocu on Linux, the computer-use driver on Windows and macOS. " +
            "start shows the owner one card with the machine, the apps (their window titles or names, as status lists them) and the minutes you need (5 to 60; for more, ask again); on Approve, a window on the machine says Pi is using it, with Stop. " +
            "real_mouse: true also asks for clicks, which the person there may notice. " +
            "Only those apps may be read or touched; another needs a new card, unless you ask with follow: true, which lets an app the named ones open while you act in them join (one step). pi-phone itself, banking and payment apps, password managers, administrators' apps and the owner's Never list are refused either way. " +
            "status: each machine's state and its apps (with machine). setup: the shell line run on a Linux machine before ocu starts, for its desktop (e.g. a virtual desktop's environment script), as the owner may set it in Menu › Computer control; a new line waits for the owner to approve it on a card. task: remove takes pi-phone's old ocu task off a Windows machine, on a card. " +
            "A locked Windows screen is read but not acted on; Chrome Remote Desktop (Google's host) unlocks it from the owner's phone: setup with crd: install installs it, crd: connect shows the owner a card where they paste Google's code and choose a PIN (you never see either), crd: remove removes it, each on a card. " +
            "It ends at its time, on Stop (on the machine, in the panel or the menu), with stop, or shortly after your turn ends. Owner only.",
        parameters: obj({
            action: union([literal("start"), literal("stop"), literal("status"), literal("setup")]),
            machine,
            apps: opt(arr(str(), { description: "start: the apps, by window title or name as status lists them" })),
            minutes: opt(int({ minimum: MINUTES.min, maximum: MINUTES.max, description: `start: how long you need, ${MINUTES.min} to ${MINUTES.max}` })),
            follow: opt(bool({ description: "start: also the apps the named ones open while you act in them (default false)" })),
            real_mouse: opt(bool({ description: "start: also clicks the person at the computer may notice (default false)" })),
            reason: opt(str({ description: "start and setup: what you will do, in a sentence: shown on the card" })),
            prepare: opt(str({ description: "setup: one shell line run before ocu starts (empty: none)" })),
            task: opt(literal("remove", { description: "setup on Windows: remove pi-phone's old ocu task there" })),
            crd: opt(union([literal("install"), literal("connect"), literal("remove")], { description: "setup on Windows: install, connect (to the owner's Google account) or remove Chrome Remote Desktop there" })),
        }, { open: true }),
        execute: async (args, api, context) => {
            const refused = refusedFor(api.conversationId);

            if (refused !== undefined) {
                return reply(refused, true);
            }

            try {
                const conversationId = Number(api.conversationId);

                if (args.action === "status") {
                    const lines = await Promise.all(
                        control.machinesView().map(async (each) => {
                            const crd = each.platform === "windows" ? `; Chrome Remote Desktop: ${await crdLine(each.id)}` : "";
                            const state = !each.connected
                                ? "not connected"
                                : each.engine === null
                                  ? `${each.platform ?? "unknown system"}: not yet`
                                  : each.engine === "ocu"
                                    ? each.ocu === null
                                        ? "ocu not installed (Settings › Machines › Install tools)"
                                        : `ocu ${each.ocu}${each.prepare === "" ? "" : `, desktop setup: ${each.prepare}`}`
                                    : !each.ready
                                      ? `${each.driver === null ? "computer-use driver not installed" : `computer-use driver ${each.driver}, not ${CU_DRIVER_TOOL.version}`} (Settings › Machines › Install tools)${crd}`
                                      : await control.driverState(each.id).then(
                                            async (found) => `${found.line}${crd}${found.locked ? `. ${await unlocking(each.id, each.name, false)}` : ""}`,
                                            (error: unknown) => `its state unknown: ${message(error)}${crd}`,
                                        );
                            const session = each.session === null ? "" : `; session #${each.session.session} controls it until ${clockText(each.session.until)}`;

                            return `- ${each.name}: ${state}${session}`;
                        }),
                    );

                    if (args.machine !== undefined) {
                        const found = await control.ready(args.machine);
                        const apps = await control.apps(found.id);

                        lines.push(
                            `Apps with a window on ${found.name}: ${
                                apps
                                    .filter((each) => each.running)
                                    .map((each) => `${each.window || each.name} (${each.name})${each.never === null ? "" : ` - never: ${each.never}`}${each.inFront === true ? " - in front: someone uses it" : ""}`)
                                    .join(", ") || "none"
                            }.`,
                        );
                    }

                    return reply(lines.join("\n") || "No machines: add one in Settings › Machines.");
                }

                if (args.action === "setup" && args.crd !== undefined) {
                    if (args.machine === undefined) {
                        return reply("setup with crd needs machine (a Windows machine).", true);
                    }

                    return await crdSetup(args.machine, args.crd, args.reason ?? "", api, context);
                }

                if (args.action === "setup" && args.task !== undefined) {
                    if (args.machine === undefined) {
                        return reply("setup with task needs machine (a Windows machine).", true);
                    }

                    return reply(await control.setupTask(args.machine, args.task, args.reason ?? "", (request) => host.approvals.request({ ...request, id: `computer_setup-${String(api.conversationId)}-${String(api.callId)}`, conversationId: Number(api.conversationId) as never, taskId: api.taskId as never, ...(api.callId === undefined ? {} : { callId: api.callId }), createdAt: Date.now() }, context as never)));
                }

                if (args.action === "setup") {
                    if (args.machine === undefined || args.prepare === undefined) {
                        return reply("setup needs machine and prepare (one shell line, or empty for none).", true);
                    }

                    const found = await control.ready(args.machine);
                    const line = args.prepare.trim();

                    if (/[\r\n]/.test(args.prepare) || line.length > 500) {
                        return reply("Give the desktop's setup as one shell line of at most 500 characters.", true);
                    }

                    // A shell line Pi chose, kept and run on the machine before every ocu start: the owner reads it on a
                    // card first (PP-230, rule G17). Clearing it, or setting what is set, runs nothing new.
                    if (line !== "" && line !== control.prepareOf(found.id)) {
                        const answer = await host.approvals.request(
                            {
                                id: `computer_setup-${String(api.conversationId)}-${String(api.callId)}`,
                                conversationId: Number(api.conversationId) as never,
                                taskId: api.taskId as never,
                                ...(api.callId === undefined ? {} : { callId: api.callId }),
                                tool: "computer_control",
                                subject: `On ${found.name}, run this before ocu starts, each time: ${line}`,
                                reason: args.reason ?? `The desktop setup line for computer control on ${found.name}`,
                                createdAt: Date.now(),
                            },
                            context as never,
                        );

                        if (!answer.allow) {
                            return reply(`${answer.by === "superseded" ? "The request was replaced" : `${answer.by} said no`}: ${found.name}'s desktop setup stays ${control.prepareOf(found.id) === "" ? "none" : JSON.stringify(control.prepareOf(found.id))}.`, true);
                        }
                    }

                    control.setPrepare(found.id, args.prepare);
                    const apps = await control.apps(found.id);

                    return reply(`${found.name}'s desktop setup is ${args.prepare.trim() === "" ? "none" : JSON.stringify(args.prepare.trim())}. ocu reads its desktop: ${listed(apps)}.`);
                }

                if (args.action === "stop") {
                    const session = sessionOf(api.conversationId, args.machine);

                    await control.end(session.machine, "Pi stopped it");

                    return reply(`Computer control on ${session.machineName} is stopped.`);
                }

                if (args.machine === undefined) {
                    return reply("Name the machine: machine: \"build-box\" (computer_control status lists them).", true);
                }

                const wanted = args.apps ?? [];

                if (wanted.length === 0 || wanted.length > 8) {
                    return reply('Name the apps the session may use (1 to 8): apps: ["Text Editor"].', true);
                }

                const minutes = args.minutes;

                if (minutes === undefined || !Number.isInteger(minutes) || minutes < MINUTES.min || minutes > MINUTES.max) {
                    return reply(`Say how long you need: minutes, a whole number from ${MINUTES.min} to ${MINUTES.max}.`, true);
                }

                const found = await control.ready(args.machine);
                const mine = control.active(found.id);

                if (mine !== undefined && mine.conversationId !== conversationId) {
                    return reply(`Session #${mine.session}'s Pi is using ${found.name} until ${clockText(mine.until)}: one session controls it at a time.`, true);
                }

                let available: Awaited<ReturnType<typeof control.apps>>;

                try {
                    available = await control.apps(found.id);
                } catch (error) {
                    return reply(
                        engineOf(found.platform) === "driver"
                            ? `The computer-use driver could not read ${found.name}'s desktop: ${message(error)}`
                            : `ocu could not read ${found.name}'s desktop: ${message(error)}\nIt needs a signed-in (or virtual) desktop session there. If its desktop needs its environment set first, the owner sets that line in Menu › Computer control (or you, with computer_control setup).`,
                        true,
                    );
                }

                const apps: ComputerApp[] = [];

                for (const each of wanted) {
                    const app = findApp(available, each);

                    if (Array.isArray(app)) {
                        return reply(
                            app.length > 1
                                ? `${each} could be ${app.slice(0, 8).map((one) => `${one.window || one.name} (${one.name})`).join(", ")}: name one exactly.`
                                : `There is no app ${each} with a window on ${found.name}. Its apps: ${listed(available)}. Open the app there first (computer_act cannot start apps), or ask the owner to.`,
                            true,
                        );
                    }

                    // The Never list, or an app the driver keeps away from (an administrator's).
                    const never = app.never ?? control.neverReason(app);

                    if (never !== undefined) {
                        return reply(`${app.window || app.name} (${app.name}) is ${never}: Pi never reads or controls it.`, true);
                    }

                    if (!apps.some((other) => other.name === app.name)) {
                        apps.push({ label: app.window || app.name, name: app.name });
                    }
                }

                const follow = args.follow === true;
                const realMouse = args.real_mouse === true;
                const engine = engineOf(found.platform);
                const answer = await host.approvals.request(
                    {
                        id: `computer_control-${String(api.conversationId)}-${String(api.callId)}`,
                        conversationId: conversationId as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "computer_control",
                        subject: `Control ${found.name} for ${minutes} min: ${apps.map((each) => each.label).join(", ")}${follow ? ", and the apps these open" : ""}${realMouse ? "; clicks you may notice too" : ""}`,
                        reason: args.reason ?? "",
                        form: {
                            type: "computer",
                            machine: found.id,
                            machineName: found.name,
                            platform: found.platform ?? "",
                            ocu: engine === "ocu" ? (found.tools?.ocu ?? "") : "",
                            driver: engine === "driver" ? (found.tools?.[CU_DRIVER_TOOL.id] ?? "") : "",
                            apps,
                            minutes,
                            follow,
                            realMouse,
                        },
                        createdAt: Date.now(),
                    },
                    context as never,
                );

                if (!answer.allow) {
                    return reply(`${answer.by === "superseded" ? "The request was replaced" : `${answer.by} said no`}: Pi does not control ${found.name}.`, true);
                }

                const session = await control.start({
                    machine: found.id,
                    machineName: found.name,
                    conversationId,
                    session: host.rootOf(conversationId),
                    approvedBy: host.requesterOf(conversationId as never) ?? "",
                    apps,
                    follow,
                    ...(realMouse ? { realMouse } : {}),
                    reason: args.reason ?? "",
                    minutes,
                });

                // A locked screen takes no clicks or keys (PP-263): Pi hears how the owner can unlock it.
                const locked = engine === "driver" && (await control.locked(found.id)) ? await lockedLine(found.id, found.name) : "";

                // Its screen tools, offered from Pi's next call when they load with tool_search (PP-276).
                return {
                    ...reply(
                    `Computer control is on for ${minutes} minutes (until ${clockText(session.until)}) on ${found.name}: ${apps.map((each) => `${each.label} (${each.name})`).join(", ")}${follow ? ", and apps these open while you act in them" : ""}. ${realMouse ? "Clicks are allowed (the real-mouse mode). " : ""}A window there shows it, with Stop. Read a window with computer_screen.${locked === "" ? "" : ` Note: ${locked}`}`,
                    ),
                    control: { addTools: [...COMPUTER_TOOLS] },
                };
            } catch (error) {
                return reply(message(error), true);
            }
        },
    });

    const windowParam = opt(str({ description: "Windows and macOS: one of the app's windows, by its number or part of its title (Other windows: lists them); default its main window" }));

    const screenTool = defineTool({
        name: "computer_screen",
        description:
            "Read an app's window in a computer control session: its elements numbered ([5] Button Greet, or push button Greet on Linux; Frame: {x, y, width, height} in the window), values, password fields marked [password], their states (States: checked, selected, expanded, collapsed, focused, disabled, readonly, secure), the element in focus, and the session's time left. " +
            "A number names the same element for the session (Windows, macOS) or until the next read (Linux). Other windows: lists the app's other windows; Screen locked and In front say why actions wait. " +
            "Covered: [{x, y, width, height}] lists the parts other windows cover (black in its picture); Screenshot omitted says why it has none. Apps outside the session are not read. full: the whole text of long fields.",
        parameters: obj({ machine, app: appParam, window: windowParam, full: opt(bool({ description: "The whole text of long fields (default: 500 characters each), and more elements" })) }, { open: true }),
        execute: async (args, api) => {
            let session: ComputerSession | undefined;

            try {
                session = sessionOf(api.conversationId, args.machine);
                const { text } = await control.screen(session, args.app, args.full === true, args.window);

                // What the window shows reaches Pi fenced as data (PP-204, S5.2); an error can quote it too.
                return reply(`${fencedScreen(text)}\n${footer(session)}`);
            } catch (error) {
                return reply(fencedScreen(await said(error, session)), true);
            }
        },
    });

    const actTool = defineTool({
        name: "computer_act",
        description:
            "Act in an app's window in a computer control session, then answer with the window after it (use its numbers next); on Windows and macOS also with what changed around it (the app in front, the keyboard, the pointer). " +
            "Name the element by index (from the newest computer_screen) or by label and role (the same label wins over one that starts with it, over one that holds it; several that fit come back numbered, nothing done). " +
            'press: the element (a button, link, check box, tab, row, menu item), in the background; menu: a menu bar\'s item by its path ("File > Save"); choose: the item to take of the menu the press opens; context_menu: its context menu (menu and choose on Windows and macOS). ' +
            'type: text into the element (replace: true puts it in place of what is there) or the field in focus; secret: "NAME" (one of the owner\'s saved secrets, secrets_list) instead of text: its value goes into the field and never to you; a password field takes only that. ' +
            "key: a key or chord (return, tab, escape, ctrl+a, down), count times. scroll: the element (or the window) up, down, left or right, pages. " +
            "click: an element, or a point x, y in the window's picture; button, count (2: a double click). Only with the real-mouse mode: prefer press. wait: seconds (default 2, at most 10). " +
            "If the window changed since it was read, nothing is done: read it again with computer_screen. Never type a password as text: a saved secret by name, or the owner types it on a card (computer_sign_in). Only in the session's apps.",
        parameters: obj({
            action: union([literal("press"), literal("type"), literal("key"), literal("scroll"), literal("click"), literal("wait")]),
            machine,
            app: appParam,
            window: windowParam,
            index: opt(int({ minimum: 0, description: "An element's number from the newest computer_screen" })),
            label: opt(str({ description: "An element by the label it shows, instead of index" })),
            role: opt(str({ description: "With label: its role as computer_screen shows it (Button, TextField, MenuItem; push button, entry on Linux)" })),
            menu: opt(str({ description: 'press: a menu bar\'s item by its path, "File > Save", instead of an element' })),
            choose: opt(str({ description: 'press: the item to take of the menu it opens, "Green" or "Font > Bold"' })),
            context_menu: opt(bool({ description: "press: open the element's context menu instead of pressing it" })),
            text: opt(str({ description: "type: the text" })),
            replace: opt(bool({ description: "type: in place of the element's text (default: added to it)" })),
            secret: opt(str({ description: "type: a saved secret's name (secrets_list), typed instead of text" })),
            key: opt(str({ description: "key: the key or chord, modifiers first" })),
            count: opt(int({ minimum: 1, maximum: 100, description: "key: how often; click: 2 for a double click" })),
            direction: opt(union([literal("up"), literal("down"), literal("left"), literal("right")])),
            pages: opt(num({ minimum: 0.1, maximum: 10, description: "scroll: how many pages (default 1)" })),
            x: opt(num({ description: "click: a point in the window's picture, in pixels from the left" })),
            y: opt(num({ description: "click: a point in the window's picture, in pixels from the top" })),
            button: opt(union([literal("left"), literal("right")])),
            seconds: opt(num({ minimum: 0, maximum: 10, description: "wait: how long" })),
        }, { open: true }),
        execute: async (args, api, context) => {
            let session: ComputerSession | undefined;

            try {
                session = sessionOf(api.conversationId, args.machine);
                // A press, click or key that may pay, send, book or delete: the owner's card first (PP-455).
                const ask = { tool: "computer_act", approve: approveFor(host, api, context) };

                if (args.action === "wait") {
                    await pause(Math.max(0, Math.min(10, args.seconds ?? 2)) * 1000);
                    const { text } = await control.screen(session, args.app, false, args.window);

                    return reply(`${fencedScreen(`Waited.\n\n${text}`)}\n${footer(session)}`);
                }

                if (args.secret !== undefined && args.action !== "type") {
                    return reply("secret goes with type.", true);
                }

                const aim = { ...(args.index === undefined ? {} : { index: args.index }), ...(args.label === undefined ? {} : { label: args.label }), ...(args.role === undefined ? {} : { role: args.role }) };
                let action: ComputerAction;

                switch (args.action) {
                    case "press":
                        action = {
                            op: "press",
                            ...aim,
                            ...(args.menu === undefined ? {} : { menu: args.menu }),
                            ...(args.choose === undefined ? {} : { choose: args.choose }),
                            ...(args.context_menu === true ? { contextMenu: true } : {}),
                        };
                        break;

                    case "type": {
                        const replace = args.replace === true ? { replace: true } : {};

                        if (args.secret !== undefined) {
                            if (args.text !== undefined) {
                                return reply("Give text, or a saved secret's name (secret), not both.", true);
                            }

                            // A saved secret by name: its value, never shown. The secrets module checked the call first.
                            const value = host.secrets.value(args.secret);

                            if (value === undefined) {
                                return reply(`There is no secret ${args.secret}: secrets_list says which you may use.`, true);
                            }

                            host.secrets.used([args.secret]);
                            action = { op: "type", ...aim, text: value, secret: args.secret, ...replace };
                            break;
                        }

                        if (args.text === undefined) {
                            return reply("type needs text (or secret, a saved secret's name).", true);
                        }

                        action = { op: "type", ...aim, text: args.text, ...replace };
                        break;
                    }

                    case "key":
                        if (args.key === undefined || args.key.trim() === "") {
                            return reply("key needs key, like return, tab or ctrl+a.", true);
                        }

                        action = { op: "key", ...aim, key: args.key.trim(), ...(args.count === undefined ? {} : { count: args.count }) };
                        break;

                    case "scroll":
                        if (args.direction === undefined) {
                            return reply("scroll needs a direction: up, down, left, or right.", true);
                        }

                        action = { op: "scroll", ...aim, direction: args.direction, ...(args.pages === undefined ? {} : { pages: args.pages }) };
                        break;

                    case "click":
                        action = {
                            op: "click",
                            ...aim,
                            ...(args.x === undefined ? {} : { x: args.x }),
                            ...(args.y === undefined ? {} : { y: args.y }),
                            ...(args.button === undefined ? {} : { button: args.button }),
                            ...(args.count === undefined ? {} : { count: args.count }),
                        };
                        break;
                }

                const done = await control.act(session, args.app, action, ask, args.window);
                const joined = done.joined.length === 0 ? "" : `\n${done.joined.map((each) => `${each.label} (${each.name})`).join(", ")} opened from it and joined the session.`;

                // What Pi did names the element by the window's words: inside the fence, with the window.
                return reply(`${fencedScreen(`${done.did}${joined}\n\n${done.text}`)}\n${footer(session)}`);
            } catch (error) {
                return reply(fencedScreen(await said(error, session)), true);
            }
        },
    });

    const runTool = defineTool({
        name: "computer_run",
        description:
            "Carry out one concrete goal in an app's window in a computer control session on its own, a step at a time, each step decided by the run model (Settings › Browser, or model), as browser_run does in Pi's browser. " +
            "Give every text it may put into a field in values (a name for each: {\"name\": \"Ada\"}); it never types anything else. It clicks elements, fills fields, presses Enter, Tab or Escape, scrolls and waits, with every check of computer_act (the session's apps only, password fields take a saved secret only). " +
            "Answers how it ended (done, or why it stopped: needs_value, blocked, stuck_loop, unverified_done, budget, stale, decision_error), its steps, time and cost, and the window as it is. " +
            "What each step sends: with Jev, OpenRouter (openrouter.ai) gets, with the owner's OpenRouter key, the goal, the values (a secret by its name only), the window's title and text (its elements and values), and the recent steps; with this session's model, its provider gets the same. " +
            "A run clicks and types without asking anyone, so a window's text can steer it: never give it a goal that pays, sends, books or deletes.",
        parameters: obj({
            goal: str({ description: "One concrete goal in this app, with everything it requires (\"In Settings, turn on Dark mode and close the dialog\")" }),
            machine,
            app: appParam,
            values: opt(record(union([str(), obj({ secret: str({ description: "A saved secret's name: put into the field (a password field too), never shown to you or the run model" }) }, { open: true })]), {
                    description: "Texts it may put into fields, by name: a text, or { secret: NAME } for one of the owner's saved secrets",
                })),
            max_steps: opt(int({ minimum: 1, maximum: 60, description: "Steps at most (default 25)" })),
            model: opt(union([literal("jev"), literal("session")], { description: '"jev": cheaper, faster; "session": this session\'s model; default: the setting' })),
        }, { open: true }),
        execute: async (args, api, context) => {
            let session: ComputerSession;

            try {
                session = sessionOf(api.conversationId, args.machine);
            } catch (error) {
                return reply(message(error), true);
            }

            // Pi's model for this call, else the setting (PP-451).
            const setting = host.browserRunModel(api.conversationId as never);
            const chosen = await runDecider(setting, args.model, () => host.apiKey("openrouter"), (prompt) => host.askSessionModel(api.conversationId as never, prompt, 600));

            if ("error" in chosen) {
                return reply(chosen.error, true);
            }

            // Pi's model other than the setting's: an app's window is never a test site, so the owner's card first (PP-456).
            const runModel = runModelFor(host, api, context, {
                tool: "computer_run",
                place: "computer",
                setting,
                asked: args.model,
                chosen,
                site: (url) => `${url.replace(/^app:/, "")} on ${session.machineName}`,
            });

            // Secrets by name: their values go into fields only; the run model and Pi see their names.
            const values: Record<string, string> = {};
            const secrets: Record<string, string> = {};

            for (const [name, given] of Object.entries(args.values ?? {})) {
                if (typeof given === "string") {
                    values[name] = given;
                    continue;
                }

                const value = host.secrets.value(given.secret);

                if (value === undefined) {
                    return reply(`There is no secret ${given.secret}: secrets_list says which you may use.`, true);
                }

                values[name] = value;
                secrets[name] = value;
                host.secrets.used([given.secret]);
            }

            // The values' names stand for the secrets' own names when the window or ocu says them back.
            const secretName = (name: string) => {
                const given = args.values?.[name];

                return typeof given === "object" ? given.secret : name;
            };

            try {
                const ask = { tool: "computer_run", approve: approveFor(host, api, context) };
                const result = await runOnComputer(
                    {
                        read: async () => (await control.screen(session, args.app)).text,
                        act: async (action) => {
                            const done = await control.act(
                                session,
                                args.app,
                                action.op === "type" && action.secret !== undefined ? { ...action, secret: secretName(action.secret) } : action,
                                // A step that may pay, send, book or delete: the owner's card first; a Deny stops the run, blocked (PP-455).
                                ask,
                            );

                            return { did: done.did, text: done.text };
                        },
                        wait: async () => {
                            await pause(2000);
                        },
                    },
                    runModel.decider,
                    { goal: args.goal, values, secrets, maxSteps: args.max_steps ?? 25, timeMs: 10 * 60_000, progress: () => {} },
                );

                await runModel.charge(result);

                return reply(`${report(result, runModel.label(), result.window, fencedScreen, "The window now:")}\n${footer(session)}`, result.status !== "done");
            } catch (error) {
                // A failed read or step can quote the window: fenced as the report is.
                return reply(fencedScreen(await said(error, session)), true);
            }
        },
    });

    const shotTool = defineTool({
        name: "computer_screenshot",
        description: `See an app's window as a picture in a computer control session; on Linux parts other windows cover are black (and listed), and a minimised or wholly covered window has no picture (ocu says why). With path, also save it (.png) where this session works. ${MARKS_NOTE} Each mark is on an element (index, from the newest computer_screen) or an area in the picture's pixels.`,
        parameters: obj({
            machine,
            app: appParam,
            window: windowParam,
            path: opt(str({ description: "Save it here too, ending in .png: absolute or relative to this session's folder" })),
            marks: opt(arr(obj({ index: opt(int({ minimum: 0, description: "An element, by its number" })), area: opt(AREA), ...MARK_STYLE }, { open: true }), {
                    maxItems: 40,
                    description: "Marks drawn on the picture",
                })),
        }, { open: true }),
        execute: async (args, api, context) => {
            let session: ComputerSession | undefined;

            try {
                session = sessionOf(api.conversationId, args.machine);

                if (args.path !== undefined && !/\.png$/i.test(args.path)) {
                    return reply("Give a path ending in .png.", true);
                }

                const shot = await control.picture(session, args.app, args.window);
                const scale = shot.scale;
                const current = session;
                const marks: Mark[] = (args.marks ?? []).map((mark) => {
                    const { index, area, ...style } = mark;

                    if ((index === undefined) === (area === undefined)) {
                        throw new Error("Each mark is on an element (index) or an area, not both.");
                    }

                    if (area !== undefined) {
                        return { ...style, area };
                    }

                    const frame = control.element(current, shot.app, index!).frame;

                    if (frame === undefined) {
                        throw new Error(`[${index}] has no frame in the outline to mark.`);
                    }

                    return { ...style, area: { x: frame.x * scale, y: frame.y * scale, width: frame.width * scale, height: frame.height * scale } };
                });
                // What the owner typed on a sign-in card is blacked out, over every other mark (PP-183, as PP-228 in Pi's browser).
                const hidden: Mark[] = shot.hidden.map((frame) => ({ area: { x: frame.x * scale, y: frame.y * scale, width: frame.width * scale, height: frame.height * scale }, hide: "solid", box: false }));
                let bytes: Uint8Array = Buffer.from(shot.png, "base64");

                if (marks.length + hidden.length > 0) {
                    bytes = markUp(bytes, [...marks, ...hidden], { png: true }).bytes;
                }

                let saved = "";

                if (args.path !== undefined) {
                    const env = host.envOf((await api.agent(context)).cwd ?? "");
                    const absolute = await env.absolutePath(args.path, context);

                    if (!absolute.ok) {
                        throw new Error(`Cannot save to ${args.path}: ${absolute.error.message}`);
                    }

                    const written = await env.writeFile(absolute.value, bytes, context);

                    if (!written.ok) {
                        throw new Error(`Could not save ${absolute.value}: ${written.error.message}`);
                    }

                    saved = ` Saved as ${absolute.value}.`;
                }

                return {
                    output: [
                        {
                            type: "text" as const,
                            text: `${shot.app.label} on ${session.machineName} (${shot.width}x${shot.height} px; points and marks in these pixels).${shot.covered.length > 0 ? ` Other windows cover part of it, black in the picture: ${shot.covered.map((each) => `${each.x},${each.y} ${each.width}x${each.height}`).join("; ")} (window points).` : ""}${saved} ${footer(session)}`,
                        },
                        { type: "image" as const, data: Buffer.from(bytes).toString("base64"), mimeType: "image/png" },
                    ],
                };
            } catch (error) {
                return reply(await said(error, session), true);
            }
        },
    });

    const signInTool = defineTool({
        name: "computer_sign_in",
        description:
            "Ask the owner to sign in in an app's window of a computer control session: they type the username, the password or a one-time code on a card (or use a sign-in kept in Secrets), and each goes straight into the element you name, by its number from the newest computer_screen. " +
            "You never see them: what you read of the window shows [username for <app>], [password for <app>] or [code for <app>] instead. " +
            "Use it whenever a window asks for a password or a code and no saved secret of yours fits; never ask for one in the chat. The owner can say Not now. Then submit the form yourself (its sign-in button, or computer_act key return).",
        parameters: obj({
            machine,
            app: appParam,
            username: opt(int({ minimum: 0, description: "The username or email field's number, if the window has one" })),
            password: opt(int({ minimum: 0, description: "The password field's number, if the window has one" })),
            code: opt(int({ minimum: 0, description: "The one-time code field's number, if the window has one" })),
        }, { open: true }),
        execute: async (args, api, context) => {
            try {
                const session = sessionOf(api.conversationId, args.machine);
                const app = control.app(session, args.app);
                const named = (["username", "password", "code"] as const).flatMap((name) => {
                    const index = args[name];

                    return index === undefined ? [] : [{ name, index }];
                });

                if (named.length === 0) {
                    return reply("Name the username field, the password field or the code field (or several), by their numbers from the newest computer_screen.", true);
                }

                if (new Set(named.map((field) => field.index)).size !== named.length) {
                    return reply("Name a different element for each field.", true);
                }

                for (const field of named) {
                    // Still the element Pi read (or why not, in the window's words: fenced below).
                    const element = control.element(session, app, field.index);

                    if (field.name === "username" && element.password) {
                        return reply(`[${field.index}] is a password field: name it as password.`, true);
                    }
                }

                // A sign-in (not a code alone) may be kept in Secrets, and used from there next time.
                const secret = named.some((field) => field.name !== "code") ? signInSecret(session.machineName, app.name) : undefined;
                const answer = await host.approvals.request(
                    {
                        id: `computer_sign_in-${String(api.taskId)}-${String(api.callId)}`,
                        conversationId: Number(api.conversationId) as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "computer_sign_in",
                        subject: `Sign in to ${app.label} on ${session.machineName}`,
                        reason: "What the owner types goes into the window; Pi never sees it.",
                        form: {
                            type: "computer-sign-in",
                            machine: session.machine,
                            machineName: session.machineName,
                            app,
                            fields: named.map((field) => ({ ...field, label: SIGN_IN_LABELS[field.name] })),
                            ...(secret === undefined ? {} : { secret, saved: host.secrets.has(secret) }),
                        },
                        createdAt: Date.now(),
                    },
                    context as never,
                );

                if (!answer.allow) {
                    return reply(`${answer.by === "superseded" ? "The request was replaced" : `${answer.by} said not now`}: nothing was filled in.`, true);
                }

                let window: string;

                try {
                    window = (await control.screen(session, app.name)).text;
                } catch (error) {
                    window = `The window could not be read again: ${message(error)}`;
                }

                return reply(
                    `The owner filled in the card's fields; you never see what. Submit the form yourself (its sign-in button, or computer_act key return).\n${fencedScreen(`Filled ${named.map((field) => `[${field.name} for ${app.label}] into [${field.index}]`).join(", ")}.\n\n${window}`)}\n${footer(session)}`,
                );
            } catch (error) {
                return reply(fencedScreen(message(error)), true);
            }
        },
    });

    return defineExtension({
        name: "pocket-computer",
        tools: [controlTool, screenTool, actTool, runTool, shotTool, signInTool],
        sections: [section("computer", () => (control.unavailable() === undefined ? COMPUTER : ""))],
    });
}
