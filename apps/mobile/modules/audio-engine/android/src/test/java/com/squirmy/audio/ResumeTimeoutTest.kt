package com.squirmy.audio

import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ResumeTimeoutTest {
  private var scheduled: Runnable? = null
  private var starts = 0
  private var stops = 0
  private val timeout = ResumeTimeout(
    { scheduled = it; starts++ },
    { if (scheduled === it) scheduled = null },
    { stops++ },
  )

  @Test fun anUnansweredPlayTimesOutOnceEvenWhenTheDeckHoldsSilence() {
    timeout.update(true, false, Player.STATE_IDLE)
    timeout.update(true, true, Player.STATE_READY)
    assertEquals(1, starts)
    scheduled?.run()
    assertEquals(1, stops)
  }

  @Test fun pauseAfterSuccessfulPlaybackGetsAFreshDeadlineAndPlayCancelsIt() {
    timeout.update(true, false, Player.STATE_IDLE)
    timeout.update(false, true, Player.STATE_BUFFERING)
    timeout.update(false, true, Player.STATE_READY)
    assertNull(scheduled)
    timeout.update(false, false, Player.STATE_READY)
    timeout.update(false, false, Player.STATE_READY)
    assertEquals(2, starts)
    timeout.update(false, true, Player.STATE_READY)
    assertNull(scheduled)
    timeout.update(false, false, Player.STATE_READY)
    scheduled?.run()
    assertEquals(1, stops)
  }

  @Test fun endAndStopReleaseTheSurfaceEvenWithPlayWhenReadySet() {
    for (state in listOf(Player.STATE_ENDED, Player.STATE_IDLE)) {
      timeout.update(false, true, Player.STATE_READY)
      timeout.update(false, true, state)
      scheduled?.run()
    }
    assertEquals(2, stops)
  }

  @Test fun foregroundHandoffCancelsTheOutstandingDeadline() {
    timeout.update(true, false, Player.STATE_IDLE)
    timeout.clear()
    assertNull(scheduled)
  }
}
