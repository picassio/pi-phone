/**
 * Workers a page does not own say what the page says (PP-619): a service worker and a shared worker are the browser's
 * targets, not the page's, so the page's override (`Emulation.setUserAgentOverride`) and its own auto-attach (which
 * covers its frames and dedicated workers) do not reach them, and they would say HeadlessChrome. On the browser's own
 * connection every new target is attached, held at its start (`waitForDebuggerOnStart`), given the same identity
 * (`Network.setUserAgentOverride`, which lasts while its session does: kept until the worker ends), given the preload
 * (its WebGL in an OffscreenCanvas reads as the page's), and let go. Every other target goes on at once, its session
 * closed.
 *
 * Not a `--user-agent` flag: Chrome then blanks Client Hints' high-entropy values (platformVersion "",
 * fullVersionList [], measured on Chrome 157), which no person's Chrome does.
 */
import type { Cdp } from "../cdp.ts";
import type { Identity } from "./identity.ts";

/** The target types whose identity the browser-level session sets. */
const BROWSER_WORKERS = new Set(["service_worker", "shared_worker"]);

/**
 * Cover the browser's own workers on its connection `browser` (kept open while they should be covered): `identity`,
 * and `preload` (`preloadSource`) run in each before its script.
 */
export async function coverWorkers(browser: Cdp, identity: Identity, preload: string): Promise<void> {
    browser.on("Target.attachedToTarget", (params) => {
        const info = params.targetInfo as { type?: string } | undefined;
        const session = browser.adopt(String(params.sessionId));
        const worker = BROWSER_WORKERS.has(info?.type ?? "");

        void (async () => {
            try {
                if (worker) {
                    await session.send("Network.setUserAgentOverride", identity, 5000);
                    await session.send("Runtime.evaluate", { expression: preload, returnByValue: true }, 5000);
                }
            } finally {
                // It runs whether or not the override took; one that went away meanwhile has ended its session.
                if (params.waitingForDebugger === true) {
                    await session.send("Runtime.runIfWaitingForDebugger", {}, 5000);
                }

                if (!worker) {
                    session.close();
                }
            }
        })().catch(() => {});
    });
    await browser.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
}
