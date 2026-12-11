// pi-phone's Chrome relay (PP-636): the service worker. The relay itself is `relay.js`; this wires it to Chrome.
import { createRelay } from "./relay.js";

const relay = createRelay({
    chrome,
    WebSocket,
    fetch: (url, init) => fetch(url, init),
    userAgent: navigator.userAgent,
    log: (line) => console.log(`pi-phone relay: ${line}`),
});

chrome.debugger.onEvent.addListener((source, method, params) => void relay.ready.then(() => relay.onEvent(source, method, params)));
chrome.debugger.onDetach.addListener((source, reason) => void relay.ready.then(() => relay.onDetach(source, reason)));
chrome.tabs.onCreated.addListener((tab) => void relay.ready.then(() => relay.onCreated(tab)));
chrome.tabs.onRemoved.addListener((tabId) => void relay.ready.then(() => relay.onRemoved(tabId)));
chrome.tabs.onReplaced.addListener((added, removed) => void relay.ready.then(() => relay.onReplaced(added, removed)));

// The popup's Stop, Resume, Profile name and status.
chrome.runtime.onMessage.addListener((message, _sender, answer) => {
    const run =
        message?.type === "stop" ? relay.stop() : message?.type === "resume" ? relay.resume() : message?.type === "label" ? relay.setLabel(String(message.label ?? "")) : Promise.resolve();

    run.then(() => relay.status()).then(answer, (error) => answer({ error: String(error) }));

    return true;
});

// While pi-phone's relay host runs on this machine, the relay connects to it: now, when Chrome starts, and when the
// 30-second alarm wakes the worker, trying every 2 seconds for a minute (the host's pings keep it awake while connected).
chrome.runtime.onStartup.addListener(() => void relay.watch());
chrome.alarms.create("pi-relay", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "pi-relay") {
        void relay.watch();
    }
});
void relay.watch();
