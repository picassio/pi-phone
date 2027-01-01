package io.piphone;

/**
 * The names a file from the server is saved to Downloads under, and the steps MediaProvider may refuse one at (insert,
 * publish), apart from Android so plain JUnit runs them (PP-744, PP-754). `MainActivity.download` uses them.
 */
final class DownloadNames {

    private DownloadNames() {}

    /** The extension files of a type are saved with, for the types the server sends; another type keeps its name. */
    private static final java.util.Map<String, String> EXTENSIONS = new java.util.HashMap<>();

    static {
        // A HashMap, not Map.of: minSdk 26 has no Map.of without desugaring.
        String[] pairs = {"image/jpeg", "jpg", "image/png", "png", "image/webp", "webp", "image/gif", "gif", "video/mp4", "mp4",
            "video/webm", "webm", "audio/mp4", "m4a", "audio/mpeg", "mp3", "audio/wav", "wav", "application/pdf", "pdf"};
        for (int at = 0; at < pairs.length; at += 2) EXTENSIONS.put(pairs[at], pairs[at + 1]);
    }

    /**
     * "read image 1.png" of a JPEG → "read image 1.jpg": Android adds the type's extension to a name whose own does not
     * fit ("read image 1.png.jpg"), so the name takes the type's. jpeg and jpg are one; an unknown type keeps the name.
     */
    static String nameFor(String name, String mime) {
        String wanted = EXTENSIONS.get(mime);
        if (wanted == null) return name;
        int dot = name.lastIndexOf('.');
        String has = dot > 0 ? name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT) : "";
        if (has.equals(wanted) || (wanted.equals("jpg") && has.equals("jpeg"))) return name;
        // Another type's extension is replaced (".png" of a JPEG); any other dot is part of the name ("v1.2 notes").
        boolean known = has.equals("jpeg") || EXTENSIONS.containsValue(has);
        return (known ? name.substring(0, dot) : name) + "." + wanted;
    }

    /** A step of saving a file under a name MediaProvider may refuse: the insert, or the publish. */
    interface NamedStep {
        void run(String name) throws Exception;
    }

    /** Writing the pending file's bytes. */
    interface Step {
        void run() throws Exception;
    }

    /**
     * The step under `name`; refused (any RuntimeException MediaProvider sends: it numbers a name taken already "name (1)"
     * to "name (31)", then gives up with "Failed to build unique file"), once more under `timedName(name)`, whose refusal
     * is thrown. Answers the name it took.
     */
    static String withTimedName(String name, NamedStep step) throws Exception {
        try {
            step.run(name);
            return name;
        } catch (RuntimeException refused) {
            String timed = timedName(name);
            step.run(timed);
            return timed;
        }
    }

    /**
     * Writes and publishes (IS_PENDING 0) a pending file, with the timed name when the publish is refused: Android renames
     * the pending file to its final name there, not at the insert (PP-754). Any failure removes the pending row first
     * (`discard`), so no ".pending-…" file stays in Downloads; the failure is the one thrown.
     */
    static String publishOrDiscard(String name, Step write, NamedStep publish, Runnable discard) throws Exception {
        try {
            write.run();
            return withTimedName(name, publish);
        } catch (Exception failed) {
            try {
                discard.run();
            } catch (RuntimeException also) {
                failed.addSuppressed(also);
            }
            throw failed;
        }
    }

    /** "read image 1.png" → "read image 1 2026-12-31 113056.png": a name of its own when Android ran out of numbers. */
    static String timedName(String name) {
        String time = new java.text.SimpleDateFormat("yyyy-MM-dd HHmmss", java.util.Locale.ROOT).format(new java.util.Date());
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) + " " + time + name.substring(dot) : name + " " + time;
    }
}
