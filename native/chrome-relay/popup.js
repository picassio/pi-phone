// The relay's popup (PP-636): where it stands, Pi's tabs, the newest commands, and Stop.
const $ = (id) => document.getElementById(id);

function item(text, muted) {
    const li = document.createElement("li");

    li.textContent = text;

    if (muted) {
        li.className = "muted";
    }

    return li;
}

function show(status) {
    if (status.error !== undefined) {
        $("state").textContent = status.error;

        return;
    }

    $("state").textContent = status.stopped
        ? "Stopped: Pi has no tab here until you resume."
        : status.connected
          ? `Connected to pi-phone (${status.who}) on 127.0.0.1:${status.port}.`
          : `Not connected: pi-phone's relay is not running on this computer (127.0.0.1:${status.port}).`;
    $("state").className = status.connected && !status.stopped ? "state on" : "state";
    $("stop").hidden = status.stopped;
    $("resume").hidden = !status.stopped;
    $("tabs").replaceChildren(...(status.tabs.length === 0 ? [item("None", true)] : status.tabs.map((tab) => item(`${tab.debugging ? "● " : ""}${tab.title || tab.url}`))));
    $("audit").replaceChildren(
        ...(status.audit.length === 0
            ? [item("None yet", true)]
            : status.audit.map((each) => item(`${new Date(each.at).toLocaleTimeString()} ${each.who} ${each.method}${each.refused ? ` (refused: ${each.refused})` : ""}`))),
    );
}

const ask = (type) => chrome.runtime.sendMessage({ type }).then(show);

$("stop").addEventListener("click", () => void ask("stop"));
$("resume").addEventListener("click", () => void ask("resume"));
void ask("status");
