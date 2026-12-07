package io.piphone;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** PP-606: the app's earlier exits, as server.log has them when the app opens. */
public class ExitReasonsTest {
    private static final long AT = 1_796_640_000_123L;

    @Test
    public void anExitIsOneLineWithWhenWhyAndMemory() {
        assertEquals("an earlier exit at 2026-12-07T10:40:00.123Z: process io.piphone (pid 8742) ended: low memory (Android's low memory killer),"
                        + " importance 125, RSS 812 MB, PSS 640 MB: lmk kill",
                ExitReasons.line(AT, "io.piphone", 8742, 3, 0, 125, 812 * 1024, 640 * 1024, " lmk\nkill "));
    }

    @Test
    public void aSignalSaysWhichAndNoDescriptionIsLeftOut() {
        assertEquals("an earlier exit at 2026-12-07T10:40:00.123Z: process io.piphone (pid 1) ended: signalled, status 9,"
                        + " importance 400, RSS 0 MB, PSS 0 MB",
                ExitReasons.line(AT, "io.piphone", 1, 2, 9, 400, 0, 0, null));
    }

    @Test
    public void aReasonALaterAndroidAddsIsNamedByItsNumber() {
        assertEquals("the package was updated", ExitReasons.reasonName(16));
        assertEquals("reason 99", ExitReasons.reasonName(99));
    }
}
