package io.piphone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

/**
 * PP-744: a file saved to Downloads is named as what it is, and a name Android ran out of numbers for gets the time.
 * PP-754: Android refuses that name at the publish (IS_PENDING 0) too, and a pending row not published is deleted.
 */
public class DownloadNameTest {

    @Test
    public void aJpegCalledPngIsSavedAsJpg() {
        // The owner's "read image 1.png", served as image/jpeg: Android saved it as "read image 1.png.jpg".
        assertEquals("read image 1.jpg", DownloadNames.nameFor("read image 1.png", "image/jpeg"));
        assertEquals("chart.png", DownloadNames.nameFor("chart.jpg", "image/png"));
    }

    @Test
    public void aNameThatFitsItsTypeStays() {
        assertEquals("photo.jpg", DownloadNames.nameFor("photo.jpg", "image/jpeg"));
        assertEquals("photo.JPEG", DownloadNames.nameFor("photo.JPEG", "image/jpeg"));
        assertEquals("film.mp4", DownloadNames.nameFor("film.mp4", "video/mp4"));
    }

    @Test
    public void anUnknownTypeKeepsTheNameAndOtherDotsArePartOfIt() {
        assertEquals("data.bin", DownloadNames.nameFor("data.bin", "application/octet-stream"));
        assertEquals("v1.2 notes.pdf", DownloadNames.nameFor("v1.2 notes", "application/pdf"));
        assertEquals("report.pdf", DownloadNames.nameFor("report", "application/pdf"));
    }

    @Test
    public void aTimedNameKeepsItsExtension() {
        String timed = DownloadNames.timedName("read image 1.jpg");
        assertTrue(timed, timed.matches("read image 1 \\d{4}-\\d{2}-\\d{2} \\d{6}\\.jpg"));
    }

    /** MediaProvider's refusal once its "(1)"…"(31)" are taken: it crosses Binder as whichever RuntimeException. */
    private static RuntimeException refusal(String name) {
        return new IllegalArgumentException("Failed to build unique file: /storage/emulated/0/Download/" + name + " is_pending=0");
    }

    @Test
    public void anInsertRefusedIsRetriedOnceUnderTheTimedName() throws Exception {
        List<String> tried = new ArrayList<>();
        String saved = DownloadNames.withTimedName("read image 1.png", name -> {
            tried.add(name);
            if (tried.size() == 1) throw new IllegalStateException("Failed to build unique file");
        });
        assertEquals(2, tried.size());
        assertEquals(saved, tried.get(1));
    }

    @Test
    public void aPublishRefusedIsRetriedOnceUnderTheTimedName() throws Exception {
        // The owner's save: the insert (IS_PENDING 1) passed, the publish (IS_PENDING 0) was refused, the row stayed.
        List<String> tried = new ArrayList<>();
        boolean[] discarded = {false};
        String saved = DownloadNames.publishOrDiscard("read image 1.png", () -> {}, name -> {
            tried.add(name);
            if (name.equals("read image 1.png")) throw refusal(name);
        }, () -> discarded[0] = true);
        assertEquals(2, tried.size());
        assertTrue(saved, saved.matches("read image 1 \\d{4}-\\d{2}-\\d{2} \\d{6}\\.png"));
        assertEquals("the name shown is the one it was saved under", saved, tried.get(1));
        assertFalse("a published file is kept", discarded[0]);
    }

    @Test
    public void aNameFreeIsPublishedAsItIs() throws Exception {
        List<String> tried = new ArrayList<>();
        String saved = DownloadNames.publishOrDiscard("b1.png", () -> {}, tried::add, () -> {
            throw new AssertionError("nothing to discard");
        });
        assertEquals("b1.png", saved);
        assertEquals(List.of("b1.png"), tried);
    }

    @Test
    public void aSecondRefusalDiscardsThePendingRowAndIsTheOneShown() {
        int[] discarded = {0};
        RuntimeException shown = assertThrows(RuntimeException.class, () -> DownloadNames.publishOrDiscard("read image 1.png",
                () -> {}, name -> {
                    throw refusal(name);
                }, () -> discarded[0]++));
        assertEquals("the pending row is deleted, so no .pending-… file stays", 1, discarded[0]);
        assertTrue(shown.getMessage(), shown.getMessage().matches(".*read image 1 \\d{4}-\\d{2}-\\d{2} \\d{6}\\.png is_pending=0"));
    }

    @Test
    public void aWriteThatFailsDiscardsThePendingRowAndPublishesNothing() {
        int[] discarded = {0};
        List<String> tried = new ArrayList<>();
        assertThrows(java.io.IOException.class, () -> DownloadNames.publishOrDiscard("b1.png", () -> {
            throw new java.io.IOException("connection reset");
        }, tried::add, () -> discarded[0]++));
        assertEquals(1, discarded[0]);
        assertTrue(tried.isEmpty());
    }
}
