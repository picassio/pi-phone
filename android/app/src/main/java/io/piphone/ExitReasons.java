package io.piphone;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;

import java.io.File;
import java.util.List;

/**
 * Why the app's process ended before (PP-606): Android keeps its last exits (`ApplicationExitInfo`, Android 11 and
 * later), and as the app opens, those since the last ones logged go to server.log, oldest first, with when, the reason,
 * RSS and PSS, and Android's words. So a session that would not load, or an app that was gone, can be told from a
 * server that stood still (the loop watch's lines) or a crash.
 */
final class ExitReasons {
    private ExitReasons() {}

    private static final String PREFS = "exit-reasons";
    /** The newest exit logged (its timestamp, ms): only newer ones are logged next time. */
    private static final String LOGGED_UNTIL = "logged-until";

    /** Log the exits Android kept since the last ones logged. Off the main thread: it reads from Android's service. */
    static synchronized void log(Context context, File log) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        logSince(context, log);
    }

    @android.annotation.TargetApi(Build.VERSION_CODES.R)
    private static void logSince(Context context, File log) {
        ActivityManager manager = context.getSystemService(ActivityManager.class);
        // Newest first; every process of this app (0: any pid, 0: all Android keeps).
        List<ApplicationExitInfo> exits = manager.getHistoricalProcessExitReasons(context.getPackageName(), 0, 0);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long until = prefs.getLong(LOGGED_UNTIL, 0);
        long newest = until;
        for (int index = exits.size() - 1; index >= 0; index--) {
            ApplicationExitInfo exit = exits.get(index);
            if (exit.getTimestamp() <= until) continue;
            PiService.note(log, line(exit.getTimestamp(), exit.getProcessName(), exit.getPid(), exit.getReason(), exit.getStatus(),
                    exit.getImportance(), exit.getRss(), exit.getPss(), exit.getDescription()));
            newest = Math.max(newest, exit.getTimestamp());
        }
        if (newest != until) prefs.edit().putLong(LOGGED_UNTIL, newest).apply();
    }

    /** One exit as server.log has it. `rssKb` and `pssKb` in kilobytes, as Android gives them. */
    static String line(long at, String process, int pid, int reason, int status, int importance, long rssKb, long pssKb, String description) {
        StringBuilder text = new StringBuilder("an earlier exit at ").append(java.time.Instant.ofEpochMilli(at))
                .append(": process ").append(process).append(" (pid ").append(pid).append(") ended: ").append(reasonName(reason));
        if (status != 0) text.append(", status ").append(status);
        text.append(", importance ").append(importance)
                .append(", RSS ").append(rssKb / 1024).append(" MB, PSS ").append(pssKb / 1024).append(" MB");
        if (description != null && !description.trim().isEmpty()) {
            text.append(": ").append(description.trim().replaceAll("\\s+", " "));
        }
        return text.toString();
    }

    /** `ApplicationExitInfo.REASON_*` in words: their values, as later Android versions add some. */
    static String reasonName(int reason) {
        switch (reason) {
            case 0: return "unknown";
            case 1: return "exited itself";
            case 2: return "signalled";
            case 3: return "low memory (Android's low memory killer)";
            case 4: return "crash (Java)";
            case 5: return "crash (native)";
            case 6: return "ANR (not responding)";
            case 7: return "failed to start";
            case 8: return "a permission changed";
            case 9: return "used too many resources";
            case 10: return "the user asked (force stop or removed from recents)";
            case 11: return "the user stopped";
            case 12: return "a process it depends on died";
            case 13: return "other (Android's own)";
            case 14: return "frozen";
            case 15: return "the package's state changed";
            case 16: return "the package was updated";
            default: return "reason " + reason;
        }
    }
}
