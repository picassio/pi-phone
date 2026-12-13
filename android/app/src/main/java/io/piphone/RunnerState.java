package io.piphone;

/**
 * Where the server's runner is (PiService's state), kept so that only the newest start may say it (PP-656). Each start
 * of the runner takes a number (`begin`); a runner from before a restart (a destroyed service's, or one the failure
 * screen's Restart replaced) still holds its old number, and what it says after that (STOPPED as it is interrupted,
 * FAILED as its server exits) is dropped, never shown over the start that replaced it. Plain Java: JUnit tests it.
 */
final class RunnerState {

    private int generation = 0;
    private PiService.State state = PiService.State.STOPPED;
    private String failure = null;

    synchronized PiService.State state() { return state; }

    synchronized String failure() { return failure; }

    /** A runner starts: its number, which makes every earlier runner's word stale. */
    synchronized int begin() {
        return ++generation;
    }

    /** Whether `runner` is the newest start. */
    synchronized boolean current(int runner) {
        return runner == generation;
    }

    /** `runner` says where it is; false (and nothing changes) when a newer start replaced it. */
    synchronized boolean set(int runner, PiService.State next) {
        if (runner != generation) return false;
        state = next;
        if (next != PiService.State.FAILED) failure = null;
        return true;
    }

    /** `runner` failed with `reason`; false (and nothing changes) when a newer start replaced it. */
    synchronized boolean fail(int runner, String reason) {
        if (runner != generation) return false;
        state = PiService.State.FAILED;
        failure = reason;
        return true;
    }

    /** Anyone (an update being applied): the state, whichever runner runs. */
    synchronized void force(PiService.State next) {
        state = next;
        if (next != PiService.State.FAILED) failure = null;
    }

    /**
     * A restart asked for (the failure screen's Restart): every runner so far is stale, the failure is gone, and the
     * state is STOPPED until the new runner starts.
     */
    synchronized void restart() {
        generation++;
        state = PiService.State.STOPPED;
        failure = null;
    }

    /** The activity saw the server answer: a start becomes running. */
    synchronized void markRunning() {
        if (state == PiService.State.STARTING) state = PiService.State.RUNNING;
    }

    /** The line server.log gets as a runner fails: why, so the next look at the log can tell (PP-656). */
    static String failureLine(int runner, String reason, boolean current) {
        return (current ? "the runtime failed" : "a runner replaced by a newer start ended")
                + " (start " + runner + "): " + (reason == null ? "no reason given" : reason.replace('\n', ' '));
    }
}
