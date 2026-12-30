package com.squirmy.audio

import androidx.media3.common.Player

/** Bound the lifetime of a headless playback surface even while a browser stays connected. */
internal class ResumeTimeout(
  private val schedule: (Runnable) -> Unit,
  private val cancel: (Runnable) -> Unit,
  expired: () -> Unit,
) {
  private var scheduled = false
  private val timeout = Runnable {
    scheduled = false
    expired()
  }

  fun update(resuming: Boolean, playWhenReady: Boolean, state: Int) {
    // During startup a silence source can have playWhenReady set before a song loads.
    // Afterwards keep the client through buffering, with a fresh grace period on pause.
    val active = playWhenReady && (state == Player.STATE_READY || state == Player.STATE_BUFFERING)
    if (!resuming && active) clear()
    else if (!scheduled) {
      scheduled = true
      schedule(timeout)
    }
  }

  fun clear() {
    if (scheduled) cancel(timeout)
    scheduled = false
  }
}
