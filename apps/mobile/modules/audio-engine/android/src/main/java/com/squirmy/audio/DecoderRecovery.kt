package com.squirmy.audio

import androidx.media3.common.PlaybackException

/**
 * Whether a playback error is worth another try in place, where the song had got to, before the
 * song is given up on (JavaScript then skips it, or pauses).
 *
 * A decoder or audio output that fails part way through a song (`c2.android.flac.decoder` once
 * stopped a FLAC at 0:48, on an emulator) usually plays on when it is made again; until then the
 * song sat in its error and only a relaunch brought it back, further on than it had stopped. A
 * song that keeps failing is let go after [tries] tries within [windowMs], so a file that cannot
 * be decoded does not loop.
 */
internal class DecoderRecovery(private val tries: Int = 2, private val windowMs: Long = 30_000) {
  private var entryId: String? = null
  private val recent = ArrayDeque<Long>()

  fun shouldRetry(entryId: String, errorCode: Int, nowMs: Long): Boolean {
    if (!recoverable(errorCode)) return false
    if (this.entryId != entryId) {
      this.entryId = entryId
      recent.clear()
    }
    while (recent.isNotEmpty() && nowMs - recent.first() > windowMs) recent.removeFirst()
    if (recent.size >= tries) return false
    recent.addLast(nowMs)
    return true
  }

  companion object {
    /** Failures of the device's decoder or audio output, not of the file or the network. */
    fun recoverable(errorCode: Int) = when (errorCode) {
      PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
      PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
      PlaybackException.ERROR_CODE_DECODING_FAILED,
      PlaybackException.ERROR_CODE_DECODING_RESOURCES_RECLAIMED,
      PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED,
      PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED,
      PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_INIT_FAILED,
      PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_WRITE_FAILED -> true
      else -> false
    }
  }
}
