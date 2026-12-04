// Push notifications for the web UI (PP-127): the service worker shows what the server pushes (`src/server/web-push.ts`)
// and opens its session on a tap. Push only: no fetch handler and no cache, so the app loads as it always does.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/**
 * Whether this browser is still signed in as the device a push is for (PP-564; pi-pocket 3c74dadb by Tanner Middleton):
 * the push service may hand over a message it kept after the device was signed out, or another person signed in here.
 */
async function currentDevice(device) {
    if (typeof device !== "string" || device === "") {
        return false;
    }

    try {
        const response = await fetch(new URL("api/push/device", self.registration.scope).href, { credentials: "same-origin", cache: "no-store" });

        return response.ok && (await response.json()).device === device;
    } catch {
        return false;
    }
}

async function showPush(event) {
    let message;

    try {
        message = event.data ? event.data.json() : {};
    } catch {
        return;
    }

    if (!(await currentDevice(message.device))) {
        return;
    }

    await self.registration.showNotification(message.title || "pi-phone", {
        body: message.body || "",
        // One per session: the newest replaces the one before, and says so again.
        tag: message.tag || "pi-phone",
        renotify: true,
        icon: "icon-192.png",
        badge: "icon-192.png",
        data: { url: message.url || "/" },
    });
}

self.addEventListener("push", (event) => event.waitUntil(showPush(event)));

// A tap: an open pi-phone tab goes to the session (and comes to the front); with none open, one opens there.
self.addEventListener("notificationclick", (event) => {
    event.notification.close();

    const url = new URL(event.notification.data?.url || "/", self.registration.scope).href;

    event.waitUntil(
        (async () => {
            const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
            const open = windows.find((each) => each.url.startsWith(self.registration.scope));

            if (open) {
                await open.focus();
                open.postMessage({ type: "pi-phone-open", url });

                return;
            }

            await self.clients.openWindow(url);
        })(),
    );
});
