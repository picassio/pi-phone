// A stand-in for the window on a machine that says Pi is using it (`src/server/computer/sign.ts`), as the fake driver
// stands in for the computer-use driver: it says `ready`, and goes when its input closes.
// FAKE_SIGN=fail: the window cannot show (no GTK). FAKE_SIGN=stop: Stop is pressed 300 ms after it shows.
if (process.env.FAKE_SIGN === "fail") {
    process.stderr.write("ModuleNotFoundError: No module named 'gi'\n");
    process.exit(1);
}

process.stdout.write("ready\n");

if (process.env.FAKE_SIGN === "stop") {
    setTimeout(() => process.stdout.write("stop\n"), 300);
}

process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
