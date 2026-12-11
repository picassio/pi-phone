// The relay's popup (PP-636, PP-642): this profile's name and whether pi-phone uses it, Pi's tabs, the newest commands,
// and Stop.
const $ = (id) => document.getElementById(id);

function item(text, muted) {
    const li = document.createElement("li");

    li.textContent = text;

    if (muted) {
        li.className = "muted";
    }

    return li;
}

/** Where this profile stands with pi-phone, in a sentence. */
function stateText(status) {
    if (status.stopped) {
        return "Stopped: Pi has no tab here until you resume.";
    }

    if (status.connected) {
        if (status.use.selected) {
            return `Connected to pi-phone (${status.who}) on 127.0.0.1:${status.port}: Pi uses this profile, ${status.label}.`;
        }

        return status.use.using === null
            ? `Connected to pi-phone on 127.0.0.1:${status.port}: Pi does not use this profile now.`
            : `Connected to pi-phone on 127.0.0.1:${status.port}: Pi uses another profile, ${status.use.using}${status.use.who === null ? "" : ` (${status.use.who})`}, not this one.`;
    }

    if (status.retryAt !== null) {
        return `Not connected: the relay on this computer refused the connection. Next try at ${new Date(status.retryAt).toLocaleTimeString()}.`;
    }

    return `Not connected: pi-phone's relay is not running on this computer (127.0.0.1:${status.port}).`;
}

let typed = false;

function show(status) {
    if (status.error !== undefined) {
        $("state").textContent = status.error;

        return;
    }

    $("state").textContent = stateText(status);
    $("state").className = status.connected && !status.stopped && status.use.selected ? "state on" : "state";
    $("name").placeholder = `Profile ${status.profile.slice(0, 4)}`;

    if (!typed) {
        $("name").value = status.named ? status.label : "";
    }

    $("stop").hidden = status.stopped;
    $("resume").hidden = !status.stopped;
    $("tabs").replaceChildren(...(status.tabs.length === 0 ? [item("None", true)] : status.tabs.map((tab) => item(`${tab.debugging ? "● " : ""}${tab.title || tab.url}`))));
    $("audit").replaceChildren(
        ...(status.audit.length === 0
            ? [item("None yet", true)]
            : status.audit.map((each) => item(`${new Date(each.at).toLocaleTimeString()} ${each.who} ${each.method}${each.refused ? ` (refused: ${each.refused})` : ""}`))),
    );
}

const ask = (message) => chrome.runtime.sendMessage(message).then(show);

$("name").addEventListener("input", () => (typed = true));
$("name-form").addEventListener("submit", (event) => {
    event.preventDefault();
    typed = false;
    void ask({ type: "label", label: $("name").value });
});
$("stop").addEventListener("click", () => void ask({ type: "stop" }));
$("resume").addEventListener("click", () => void ask({ type: "resume" }));
void ask({ type: "status" });
// While it is open: pi-phone may start or stop using this profile.
setInterval(() => void ask({ type: "status" }), 2000);
