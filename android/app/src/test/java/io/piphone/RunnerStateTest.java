package io.piphone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * PP-656: the runner's state, said only by the newest start. The owner's phone showed "The runtime failed" while its
 * server ran on; a runner from before a restart (a destroyed service's, or one Restart replaced) must never say FAILED
 * or STOPPED over the start that replaced it, and Restart must take the screen out of a failure.
 */
public class RunnerStateTest {

    @Test
    public void aRunnerReplacedByANewerStartCannotSayFailedOverIt() {
        RunnerState state = new RunnerState();
        int before = state.begin();
        state.set(before, PiService.State.STARTING);
        // The service is made again (swiped from Recents, Android's restart): a new runner starts a server.
        int now = state.begin();
        state.set(now, PiService.State.STARTING);
        state.markRunning();

        // The runner before it ends late: its server exited (SIGTERM gives 0), or its install threw.
        assertFalse(state.fail(before, "java.io.IOException: server exited with code 0"));
        assertFalse(state.set(before, PiService.State.STOPPED));

        assertEquals(PiService.State.RUNNING, state.state());
        assertNull(state.failure());
    }

    @Test
    public void theNewestRunnerSaysItsFailureWithItsReason() {
        RunnerState state = new RunnerState();
        int runner = state.begin();
        state.set(runner, PiService.State.STARTING);

        assertTrue(state.fail(runner, "java.io.IOException: server exited with code 1"));
        assertEquals(PiService.State.FAILED, state.state());
        assertEquals("java.io.IOException: server exited with code 1", state.failure());
    }

    @Test
    public void restartLeavesTheFailureAndTheFailedRunnerHasNoMoreSay() {
        RunnerState state = new RunnerState();
        int failed = state.begin();
        state.fail(failed, "java.io.IOException: server exited with code 1");

        state.restart();
        assertEquals("waits, not the old failure again", PiService.State.STOPPED, state.state());
        assertNull(state.failure());
        assertFalse(state.current(failed));
        assertFalse(state.fail(failed, "late"));

        int next = state.begin();
        assertTrue(state.set(next, PiService.State.STARTING));
        state.markRunning();
        assertEquals(PiService.State.RUNNING, state.state());
    }

    @Test
    public void runningOnlyFromAStart() {
        RunnerState state = new RunnerState();
        int runner = state.begin();
        state.fail(runner, "x");
        state.markRunning();
        assertEquals(PiService.State.FAILED, state.state());
    }

    @Test
    public void anUpdateSaysUpdatingWhicheverRunnerRuns() {
        RunnerState state = new RunnerState();
        int runner = state.begin();
        state.set(runner, PiService.State.RUNNING);
        state.force(PiService.State.UPDATING);
        assertEquals(PiService.State.UPDATING, state.state());
        assertTrue("the runner goes on after it", state.set(runner, PiService.State.STARTING));
    }

    @Test
    public void theFailureLineSaysWhichStartAndWhyOnOneLine() {
        assertEquals("the runtime failed (start 3): java.io.IOException: server exited with code 1; see /data/log/server.log",
                RunnerState.failureLine(3, "java.io.IOException: server exited with code 1; see /data/log/server.log", true));
        assertEquals("a runner replaced by a newer start ended (start 2): java.io.IOException: tar exited 2 extracting runtime",
                RunnerState.failureLine(2, "java.io.IOException: tar exited 2\nextracting runtime", false));
    }
}
