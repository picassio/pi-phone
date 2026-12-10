package io.piphone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;

import org.junit.Test;

import java.util.Arrays;
import java.util.List;

/** PP-620: Pi's browser on the phone as Chrome on Android, from the WebView's own identity and the device's. */
public class ChromeIdentityTest {
    /** The phone's WebView, as PP-618 read it (SM-F971B, Android 17, WebView 158). */
    private static final String WEBVIEW_UA = "Mozilla/5.0 (Linux; Android 17; SM-F971B Build/CP2A.260605.016; wv) AppleWebKit/537.36"
            + " (KHTML, like Gecko) Version/4.0 Chrome/158.0.8127.92 Mobile Safari/537.36";

    @Test
    public void theUserAgentIsChromesReducedOneWithoutTheWebViewsSigns() {
        String agent = ChromeIdentity.userAgent(WEBVIEW_UA);

        assertEquals("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36", agent);
        assertFalse(agent.contains("wv"));
        assertFalse(agent.contains("Version/4.0"));
        assertFalse(agent.contains("Build/"));
    }

    @Test
    public void aTabletsWebViewHasNoMobileAndNeitherDoesItsChrome() {
        assertEquals("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
                ChromeIdentity.userAgent("Mozilla/5.0 (Linux; Android 16; SM-X710 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko)"
                        + " Version/4.0 Chrome/159.0.1.2 Safari/537.36"));
    }

    @Test
    public void aUserAgentWithoutChromesVersionIsAnError() {
        assertThrows(IllegalStateException.class, () -> ChromeIdentity.userAgent("Mozilla/5.0 (Linux; Android 17; wv)"));
    }

    @Test
    public void androidsVersionHasThreePartsAndTheModelIsTheDevicesOwn() {
        assertEquals("17.0.0", ChromeIdentity.platformVersion("17"));
        assertEquals("16.1.0", ChromeIdentity.platformVersion("16.1"));
        assertEquals("14.0.1", ChromeIdentity.platformVersion("14.0.1"));
        assertThrows(IllegalStateException.class, () -> ChromeIdentity.platformVersion("Baklava"));
        assertEquals("SM-F971B", ChromeIdentity.model(" SM-F971B "));
        assertThrows(IllegalStateException.class, () -> ChromeIdentity.model(" "));
        assertThrows(IllegalStateException.class, () -> ChromeIdentity.model(null));
    }

    @Test
    public void theBrandsAreTheWebViewsInTheirOrderWithChromesInItsPlace() {
        ChromeIdentity.Brand chromium = new ChromeIdentity.Brand("Chromium", "158", "158.0.8127.92");
        ChromeIdentity.Brand grease = new ChromeIdentity.Brand("Not.A/Brand", "24", "24.0.0.0");
        List<ChromeIdentity.Brand> brands = ChromeIdentity.brands(Arrays.asList(chromium, grease, new ChromeIdentity.Brand("Android WebView", "158", "158.0.8127.92")));

        assertEquals(3, brands.size());
        assertSame(chromium, brands.get(0));
        assertSame(grease, brands.get(1));
        assertEquals("Google Chrome", brands.get(2).name);
        assertEquals("158", brands.get(2).major);
        assertEquals("158.0.8127.92", brands.get(2).full);
    }

    @Test
    public void brandsWithoutTheWebViewsAreAnError() {
        assertThrows(IllegalStateException.class,
                () -> ChromeIdentity.brands(Arrays.asList(new ChromeIdentity.Brand("Chromium", "158", "158.0.8127.92"), new ChromeIdentity.Brand("Not.A/Brand", "24", "24.0.0.0"))));
    }
}
