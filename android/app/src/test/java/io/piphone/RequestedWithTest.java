package io.piphone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** PP-620: Chromium gets an installed app's package name for X-Requested-With; everyone else gets pi-phone's. */
public class RequestedWithTest {

    private static StackTraceElement frame(String type, String method) {
        return new StackTraceElement(type, method, null, -1);
    }

    /**
     * The stack of getPackageName as WebView 158 starts: ApkInfo's constructor reads it from the application (its
     * getInstance is `a` in the shrunk WebView, as dexdump shows).
     */
    private static StackTraceElement[] apkInfo() {
        return new StackTraceElement[] {
            frame("dalvik.system.VMStack", "getThreadStackTrace"),
            frame("java.lang.Thread", "getStackTrace"),
            frame("io.piphone.PiApplication", "getPackageName"),
            frame("android.content.ContextWrapper", "getPackageName"),
            frame("org.chromium.base.ApkInfo", "<init>"),
            frame("org.chromium.base.ApkInfo", "a"),
            frame("org.chromium.base.ApkInfo", "nativeReadyForFields"),
        };
    }

    @Test
    public void webViewsApkInfoGetsTheStandIn() {
        assertTrue(RequestedWith.chromiumAsks(apkInfo()));
    }

    @Test
    public void anOlderWebViewsBuildInfoGetsItToo() {
        assertTrue(RequestedWith.chromiumAsks(new StackTraceElement[] {
            frame("io.piphone.PiApplication", "getPackageName"),
            frame("org.chromium.base.BuildInfo", "<init>"),
            frame("org.chromium.base.BuildInfo", "getAll"),
        }));
        assertTrue(RequestedWith.chromiumAsks(new StackTraceElement[] {frame("org.chromium.base.BuildInfo", "getPackageName")}));
    }

    @Test
    public void theAppsOwnCallsAndOtherChromiumCodeKeepPiPhonesName() {
        assertFalse(RequestedWith.chromiumAsks(new StackTraceElement[] {
            frame("io.piphone.PiApplication", "getPackageName"),
            frame("io.piphone.Dictation", "start"),
            frame("io.piphone.MainActivity", "onCreate"),
        }));
        // Chromium, but not where it reads the name for the header; ApkInfo, but not a method that reads it.
        assertFalse(RequestedWith.chromiumAsks(new StackTraceElement[] {
            frame("org.chromium.android_webview.AwContents", "<init>"),
            frame("org.chromium.base.ContextUtils", "getApplicationContext"),
            frame("org.chromium.base.ApkInfo", "isDebugAndroidOrApp"),
            frame("org.chromium.base.ApkInfo", "a"),
        }));
        // A class of the same simple name elsewhere is not Chromium's.
        assertFalse(RequestedWith.chromiumAsks(new StackTraceElement[] {frame("com.example.ApkInfo", "<init>")}));
        assertFalse(RequestedWith.chromiumAsks(new StackTraceElement[0]));
        assertFalse(RequestedWith.chromiumAsks(null));
    }

    @Test
    public void theStandInIsChromeWhereItIsInstalledElseSettingsElseNone() {
        Set<String> both = new HashSet<>(Arrays.asList("com.android.chrome", "com.android.settings"));
        assertEquals("com.android.chrome", RequestedWith.standIn(both::contains));
        assertEquals("com.android.settings", RequestedWith.standIn("com.android.settings"::equals));
        // No installed stand-in: none, so pi-phone's own name stays (a name no app has makes WebView throw).
        assertNull(RequestedWith.standIn(name -> false));
    }
}
