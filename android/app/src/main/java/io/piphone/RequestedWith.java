package io.piphone;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.function.Predicate;

/**
 * What the WebView puts in X-Requested-With (PP-620): the name the app gives Chromium when it reads it, which
 * PiApplication.getPackageName answers with an installed app's (Chrome's) in place of pi-phone's.
 *
 * WebView sends the app's package name in X-Requested-With on every request it makes, and an app cannot leave it out:
 * Google cancelled the header's removal (androidx.webkit 1.15.0-alpha03 deprecated the allow list that left it out;
 * Chromium 67bb78e6 removed the trial's code: AwProxyingURLLoaderFactory::SetRequestedWithHeader adds
 * `apk_info::host_package_name()` unless the request has the header). Chromium reads the name once per process, as
 * WebView starts, from the application's Context: `org.chromium.base.ApkInfo`'s constructor
 * (`appContext.getPackageName()`; WebView 158 on the owner's phone), `org.chromium.base.BuildInfo` before it (split by
 * Chromium f1396351, deleted at #1504262 in August 2025). Their names stay in WebView's shrunk code because its native
 * side calls them by name (JNI): in the owner's WebView 158 (dexdump of its classes.dex, 2026-12-10)
 * `org.chromium.base.ApkInfo` keeps its name and its `<init>` calls `Context.getPackageName()`, while getInstance
 * and most other methods are renamed (`a`, `b`, ...).
 *
 * The idea is Mihon's (mihonapp/mihon, Apache-2.0: App.getPackageName and WebViewUtil.spoofedPackageName; mihon#2020
 * kept it over proxying WebView's requests, mihon#2426 is where it broke on BuildInfo's split); this is pi-phone's own
 * code. It breaks when Chromium renames these classes or reads the name elsewhere: the
 * header then carries io.piphone again, and nothing else changes (docs/stealth/README.md).
 *
 * Plain values only, so a unit test checks it.
 */
final class RequestedWith {

    /** The classes that read the app's package name for WebView, Chromium's newest first. */
    static final Set<String> READERS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "org.chromium.base.ApkInfo", "org.chromium.base.BuildInfo")));

    /**
     * Their methods that do: the constructor (ApkInfo, BuildInfo; a constructor keeps its name in shrunk code) and an
     * older BuildInfo's getAll and getPackageName.
     */
    static final Set<String> READING = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "<init>", "getAll", "getPackageName")));

    /**
     * The names to give in pi-phone's place, the first installed: Chrome's, or Settings' (on every Android). Only an
     * installed app's: ApkInfo reads that package's PackageInfo and installer next, and a name no app has makes it throw
     * as WebView starts (Mihon saw the crash).
     */
    static final String[] STAND_INS = {"com.android.chrome", "com.android.settings"};

    private RequestedWith() {}

    /** Whether Chromium asks for the package name, from the stack of the call to getPackageName. */
    static boolean chromiumAsks(StackTraceElement[] stack) {
        if (stack == null) return false;
        for (StackTraceElement frame : stack) {
            if (frame != null && READERS.contains(frame.getClassName()) && READING.contains(frame.getMethodName())) return true;
        }
        return false;
    }

    /** The first stand-in installed on this device, or null (then pi-phone's own name stays). */
    static String standIn(Predicate<String> installed) {
        for (String name : STAND_INS) {
            if (installed.test(name)) return name;
        }
        return null;
    }
}
