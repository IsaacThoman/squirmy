package com.squirmy.audio

import androidx.media3.common.C
import org.junit.Assert.assertEquals
import org.junit.Test

class StatusSnapshotTest {
  @Test fun extrapolatesPlayingPositionByRateAndClampsToDuration() {
    val snap = StatusSnapshot(
      entryId = "track-1",
      state = "playing",
      positionMs = 10_000L,
      anchorElapsedMs = 1_000L,
      rate = 1.5,
      durationMs = 20_000L,
      playing = true,
    )
    assertEquals(10_000L, snap.currentPositionMs(1_000L))
    assertEquals(13_000L, snap.currentPositionMs(3_000L))
    assertEquals(20_000L, snap.currentPositionMs(50_000L))
  }

  @Test fun doesNotClampWhenDurationIsUnset() {
    val snap = StatusSnapshot(
      entryId = "stream-1",
      state = "playing",
      positionMs = 5_000L,
      anchorElapsedMs = 2_000L,
      rate = 1.0,
      durationMs = C.TIME_UNSET,
      playing = true,
    )
    assertEquals(15_000L, snap.currentPositionMs(12_000L))
  }

  @Test fun freezesPositionWhenNotPlayingAndZeroesWhenIdle() {
    val paused = StatusSnapshot(
      entryId = "track-1",
      state = "paused",
      positionMs = 7_500L,
      anchorElapsedMs = 1_000L,
      rate = 1.0,
      durationMs = 60_000L,
      playing = false,
    )
    assertEquals(7_500L, paused.currentPositionMs(9_000L))

    val idle = StatusSnapshot(
      entryId = null,
      state = "idle",
      positionMs = 7_500L,
      anchorElapsedMs = 1_000L,
      playing = false,
    )
    assertEquals(0L, idle.currentPositionMs(9_000L))
  }
}
