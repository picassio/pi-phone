package io.piphone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** PP-744: a file saved to Downloads is named as what it is, and a name Android ran out of numbers for gets the time. */
public class DownloadNameTest {

    @Test
    public void aJpegCalledPngIsSavedAsJpg() {
        // The owner's "read image 1.png", served as image/jpeg: Android saved it as "read image 1.png.jpg".
        assertEquals("read image 1.jpg", MainActivity.nameFor("read image 1.png", "image/jpeg"));
        assertEquals("chart.png", MainActivity.nameFor("chart.jpg", "image/png"));
    }

    @Test
    public void aNameThatFitsItsTypeStays() {
        assertEquals("photo.jpg", MainActivity.nameFor("photo.jpg", "image/jpeg"));
        assertEquals("photo.JPEG", MainActivity.nameFor("photo.JPEG", "image/jpeg"));
        assertEquals("film.mp4", MainActivity.nameFor("film.mp4", "video/mp4"));
    }

    @Test
    public void anUnknownTypeKeepsTheNameAndOtherDotsArePartOfIt() {
        assertEquals("data.bin", MainActivity.nameFor("data.bin", "application/octet-stream"));
        assertEquals("v1.2 notes.pdf", MainActivity.nameFor("v1.2 notes", "application/pdf"));
        assertEquals("report.pdf", MainActivity.nameFor("report", "application/pdf"));
    }

    @Test
    public void aTimedNameKeepsItsExtension() {
        String timed = MainActivity.timedName("read image 1.jpg");
        assertTrue(timed, timed.matches("read image 1 \\d{4}-\\d{2}-\\d{2} \\d{6}\\.jpg"));
    }
}
