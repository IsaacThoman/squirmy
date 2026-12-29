package com.squirmy.audio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackCacheTest {
  @Test fun streamsWithoutAnAccountKeyBypassDiskCache() {
    assertFalse(shouldCachePlayback("http", null))
    assertFalse(shouldCachePlayback("https", null))
  }

  @Test fun keyedStreamsShareThePrefetchCache() {
    assertTrue(shouldCachePlayback("http", "account:file:original"))
    assertTrue(shouldCachePlayback("https", "account:file:opus_mp4_192"))
  }

  @Test fun localFilesAlwaysPlayDirectly() {
    assertFalse(shouldCachePlayback("file", null))
    assertFalse(shouldCachePlayback("file", "account:file:original"))
    assertFalse(shouldCachePlayback("content", "account:file:original"))
  }
}
