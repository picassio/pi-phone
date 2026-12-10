package io.piphone;

import android.app.Application;
import android.content.pm.PackageManager;

/**
 * pi-phone's process (PP-620): it gives Chromium an installed app's package name (Chrome's) when WebView reads the
 * app's, so X-Requested-With carries `com.android.chrome`, not `io.piphone` (RequestedWith says why and how; the idea is
 * Mihon's, Apache-2.0). Everyone else gets pi-phone's own name.
 *
 * WebView reads the name once per process, so it holds for every WebView here: Pi's browser with stealth or without,
 * and the app's own screen (whose server reads no X-Requested-With). DESIGN.md › The phone's WebView.
 */
public final class PiApplication extends Application {

    /** The name Chromium gets, or null before onCreate and where no stand-in is installed. */
    private volatile String standIn;

    @Override
    public void onCreate() {
        super.onCreate();
        // Before any WebView: one look at the package manager, not one per call (and no call back into this one).
        PackageManager packages = getPackageManager();
        standIn = RequestedWith.standIn(name -> {
            try {
                packages.getPackageInfo(name, 0);
                return true;
            } catch (PackageManager.NameNotFoundException absent) {
                return false;
            }
        });
    }

    @Override
    public String getPackageName() {
        String name = standIn;
        if (name != null) {
            try {
                if (RequestedWith.chromiumAsks(Thread.currentThread().getStackTrace())) return name;
            } catch (RuntimeException ignored) {
                // A stack that cannot be read: pi-phone's own name, as without the stand-in.
            }
        }
        return super.getPackageName();
    }
}
