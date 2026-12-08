package com.squirmy.audio

import androidx.media3.common.PlaybackException
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DecoderRecoveryTest {
  private val decoding = PlaybackException.ERROR_CODE_DECODING_FAILED

  /** A decoder that fails part way through a song is made again, where the song had got to. */
  @Test fun aFailedDecoderIsTriedAgain() {
    val recovery = DecoderRecovery()
    assertTrue(recovery.shouldRetry("a", decoding, 0))
    assertTrue(recovery.shouldRetry("a", PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED, 1_000))
  }

  /** A song that keeps failing is given up on (JavaScript skips it) rather than tried forever. */
  @Test fun aSongThatKeepsFailingIsLetGo() {
    val recovery = DecoderRecovery(tries = 2, windowMs = 30_000)
    assertTrue(recovery.shouldRetry("a", decoding, 0))
    assertTrue(recovery.shouldRetry("a", decoding, 5_000))
    assertFalse(recovery.shouldRetry("a", decoding, 10_000))
    // Long after, a new failure of the same song gets its tries again.
    assertTrue(recovery.shouldRetry("a", decoding, 60_000))
  }

  @Test fun eachSongHasItsOwnTries() {
    val recovery = DecoderRecovery(tries = 1)
    assertTrue(recovery.shouldRetry("a", decoding, 0))
    assertFalse(recovery.shouldRetry("a", decoding, 1))
    assertTrue(recovery.shouldRetry("b", decoding, 2))
  }

  /** A file or network failure is not the decoder's: trying again in place would not help. */
  @Test fun sourceErrorsAreNotRetried() {
    val recovery = DecoderRecovery()
    assertFalse(recovery.shouldRetry("a", PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, 0))
    assertFalse(recovery.shouldRetry("a", PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED, 0))
    assertFalse(recovery.shouldRetry("a", PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, 0))
  }
}
