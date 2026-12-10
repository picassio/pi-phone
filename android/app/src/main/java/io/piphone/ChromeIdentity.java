package io.piphone;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pi's browser on the phone as Chrome on Android (PP-620, PiBrowser.java with stealth): the user agent and Client Hints
 * Chrome sends on this device, made from the WebView's own (same engine, same version) and the device's (Build).
 *
 * The user agent is Chrome's reduced one, as Chrome on Android has sent since version 110 on every device:
 * "Android 10; K" and the major version only, "Mobile" on a phone; the WebView's says what it is ("; wv", "Version/4.0",
 * the build id). The real model and Android version are in the high-entropy Client Hints, as Chrome gives them.
 *
 * Plain values only (PiBrowser makes AndroidX's UserAgentMetadata of them): its builder needs Android's WebView, which a
 * unit test has not.
 */
final class ChromeIdentity {

    /** The brand a WebView names itself by in Client Hints, and Chrome's in its place. */
    static final String WEBVIEW_BRAND = "Android WebView";
    static final String CHROME_BRAND = "Google Chrome";

    private static final Pattern CHROME_VERSION = Pattern.compile("Chrome/(\\d+)\\.[\\d.]+");

    /** A brand of Client Hints: its name, major and full version. */
    static final class Brand {
        final String name;
        final String major;
        final String full;

        Brand(String name, String major, String full) {
            this.name = name;
            this.major = major;
            this.full = full;
        }

        @Override
        public String toString() {
            return name + " " + full;
        }
    }

    private ChromeIdentity() {
    }

    /**
     * Chrome on Android's user agent for a WebView whose default user agent is `webView`
     * (WebSettings.getDefaultUserAgent): the same major version, "Mobile" where the WebView says it.
     */
    static String userAgent(String webView) {
        Matcher version = CHROME_VERSION.matcher(webView);

        if (!version.find()) {
            throw new IllegalStateException("The WebView's user agent names no Chrome version: " + webView);
        }

        boolean mobile = webView.contains(" Mobile ");

        return "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + version.group(1) + ".0.0.0 "
                + (mobile ? "Mobile " : "") + "Safari/537.36";
    }

    /**
     * Android's version as Chrome gives it in Client Hints (major.minor.patch, "14.0.0"), from Build.VERSION.RELEASE
     * ("14", "16.1", "17").
     */
    static String platformVersion(String release) {
        String[] parts = release.trim().split("\\.");
        StringBuilder out = new StringBuilder();

        for (int index = 0; index < 3; index++) {
            String part = index < parts.length ? parts[index] : "0";

            if (!part.matches("\\d+")) {
                throw new IllegalStateException("Android's version is not a number: " + release);
            }

            if (index > 0) out.append('.');
            out.append(part);
        }

        return out.toString();
    }

    /** The device's model as Client Hints give it (Build.MODEL); none is an error. */
    static String model(String model) {
        if (model == null || model.trim().isEmpty()) {
            throw new IllegalStateException("The device names no model (Build.MODEL).");
        }

        return model.trim();
    }

    /**
     * Chrome's brands for this device, from the WebView's own (WebSettingsCompat.getUserAgentMetadata before any
     * change): the same brands in the same order with their versions and GREASE, Chrome's brand where the WebView's was.
     */
    static List<Brand> brands(List<Brand> webView) {
        List<Brand> out = new ArrayList<>();
        boolean found = false;

        for (Brand brand : webView) {
            if (WEBVIEW_BRAND.equals(brand.name)) {
                found = true;
                out.add(new Brand(CHROME_BRAND, brand.major, brand.full));
            } else {
                out.add(brand);
            }
        }

        if (!found) {
            throw new IllegalStateException("The WebView's Client Hints name no " + WEBVIEW_BRAND + " brand: " + webView);
        }

        return out;
    }
}
