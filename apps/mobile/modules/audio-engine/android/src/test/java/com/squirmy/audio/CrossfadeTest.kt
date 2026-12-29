package com.squirmy.audio

import android.content.Context
import android.net.Uri
import android.os.Looper
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.exoplayer.ExoPlaybackException
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentCaptor
import org.mockito.Mockito.*
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@UnstableApi
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [35])
class CrossfadeTest {
  private val outgoing = player("a")
  private val incoming = player("b")
  private var outgoingListener: Player.Listener? = null
  private var incomingListener: Player.Listener? = null
  private val ended = mutableListOf<String>()
  private val interrupted = mutableListOf<String>()

  private fun song(id: String) = mock(AudioItem::class.java).apply {
    `when`(entryId).thenReturn(id)
    `when`(url).thenReturn("file:///$id")
    `when`(autoplay).thenReturn(true)
  }

  private fun player(initialId: String) = mock(ExoPlayer::class.java).apply {
    `when`(duration).thenReturn(10_000L)
    `when`(playbackState).thenReturn(Player.STATE_READY)
    `when`(isPlaying).thenReturn(true)
    `when`(playWhenReady).thenReturn(true)
    `when`(playbackSuppressionReason).thenReturn(Player.PLAYBACK_SUPPRESSION_REASON_NONE)
    `when`(currentMediaItem).thenReturn(MediaItem.Builder().setMediaId(initialId).build())
    `when`(currentMediaItemIndex).thenReturn(0)
  }

  private fun ExoPlayer.tick(position: Long, delay: Long = 20L) {
    `when`(currentPosition).thenReturn(position)
    shadowOf(Looper.getMainLooper()).idleFor(delay, TimeUnit.MILLISECONDS)
  }

  // Simulates Media3 ExoPlayerImpl.updatePlaybackInfo auto-advancing primary to fallback item at 0:00.
  private fun primaryAutoAdvance(toId: String, stateAfter: Int = Player.STATE_READY) {
    val item = MediaItem.Builder().setMediaId(toId).build()
    `when`(outgoing.currentMediaItem).thenReturn(item)
    `when`(outgoing.currentMediaItemIndex).thenReturn(1)
    `when`(outgoing.currentPosition).thenReturn(0L)
    `when`(outgoing.playbackState).thenReturn(stateAfter)
    val listener = requireNotNull(outgoingListener)
    listener.onMediaItemTransition(item, Player.MEDIA_ITEM_TRANSITION_REASON_AUTO)
    listener.onEvents(outgoing, mock(Player.Events::class.java))
  }

  private fun writeQuietWav(file: File, durationMs: Int, freqHz: Double) {
    val sampleRate = 8_000
    val numSamples = (sampleRate * durationMs) / 1_000
    val dataSize = numSamples * 2
    val buf = ByteBuffer.allocate(44 + dataSize).order(ByteOrder.LITTLE_ENDIAN)
    buf.put("RIFF".toByteArray()).putInt(36 + dataSize).put("WAVE".toByteArray())
    buf.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
      .putInt(sampleRate).putInt(sampleRate * 2).putShort(2).putShort(16)
    buf.put("data".toByteArray()).putInt(dataSize)
    for (i in 0 until numSamples) {
      // Very quiet synthetic tone (~-46 dBFS) so local test runs stay silent.
      buf.putShort((sin(2.0 * Math.PI * freqHz * i / sampleRate) * 160.0).toInt().toShort())
    }
    FileOutputStream(file).use { it.write(buf.array()) }
  }

  // Run the engine's real main-loop ticks, with silent players whose media clocks we control.
  private fun withPreload(check: (AndroidAudioEngine) -> Unit) {
    val engine = ReflectionHelpers.callConstructor(AndroidAudioEngine::class.java,
      ReflectionHelpers.ClassParameter.from(Context::class.java, RuntimeEnvironment.getApplication()))
    val outCaptor = ArgumentCaptor.forClass(Player.Listener::class.java)
    val inCaptor = ArgumentCaptor.forClass(Player.Listener::class.java)
    mockConstruction(ExoPlayer.Builder::class.java, withSettings().defaultAnswer(RETURNS_SELF)) { builder, context ->
      `when`(builder.build()).thenReturn(if (context.count == 1) outgoing else incoming)
    }.use { builders ->
      engine.listeners.add { event, payload ->
        if (event == "ended") ended.add(payload["entryId"] as String)
        if (event == "interrupted") interrupted.add(payload["entryId"] as String)
      }
      engine.setCrossfade(4.0)
      engine.load(song("a"))
      verify(outgoing).addListener(outCaptor.capture())
      outgoingListener = outCaptor.value

      engine.preload(song("b"))
      outgoing.tick(3_000, 200)
      verify(incoming).addListener(inCaptor.capture())
      incomingListener = inCaptor.value

      check(engine)
      assertEquals(2, builders.constructed().size)
      engine.stop()
    }
  }

  @Test fun offBeforeTheOverlapDiscardsTheSilentStandby() = withPreload { engine ->
    engine.setCrossfade(0.0)
    outgoing.tick(6_000)
    outgoing.tick(9_980, 200)
    verify(incoming).release()
    verify(incoming, never()).play()
    assertSame(outgoing, engine.existingPlayer)
  }

  @Test fun offDuringTheOverlapKeepsMixingBothSongs() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(7_000)
    engine.setCrossfade(0.0)
    outgoing.tick(8_000)
    verify(incoming).setVolume(floatThat { abs(it - 0.7071f) < 0.0001f })
    verify(outgoing).setVolume(floatThat { abs(it - 0.7071f) < 0.0001f })
  }

  @Test fun offDuringTheOverlapPromotesThePlayingSongOnceAndSkipsTheNextFade() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(7_000)
    engine.setCrossfade(0.0)
    // B must take over before A's fallback playlist starts B at zero.
    `when`(incoming.currentPosition).thenReturn(3_980L)
    outgoing.tick(9_980)
    assertSame(incoming, engine.existingPlayer)
    assertEquals(3_980L, engine.status()["positionMs"])
    verify(outgoing).release()

    engine.preload(song("c"))
    incoming.tick(6_000, 200)
    incoming.tick(9_980, 200)
    assertEquals(listOf("a"), ended)
    verify(incoming).play()
    verify(incoming).prepare()
    verify(incoming, never()).seekTo(anyLong())
    verify(incoming, never()).release()
  }

  @Test fun lateTickAutoTransitionPromotesAudibleStandbyOnce() = withPreload { engine ->
    val service = mock(SquirmyMediaService::class.java)
    engine.service = service
    outgoing.tick(6_000)
    outgoing.tick(9_970) // 30 ms remaining (> 25 ms timer lead), so tick has not promoted yet.
    assertSame(outgoing, engine.existingPlayer)

    // Main-loop tick arrives >25 ms late; primary auto-advances to fallback B at 0:00 while
    // audible standby B is already 3,995 ms into playback.
    `when`(incoming.currentPosition).thenReturn(3_995L)
    primaryAutoAdvance("b", stateAfter = Player.STATE_ENDED)
    outgoing.tick(0L, 40L)

    assertSame(incoming, engine.existingPlayer)
    assertEquals("b", engine.status()["entryId"])
    assertEquals(3_995L, engine.status()["positionMs"])
    assertEquals(listOf("a"), ended)
    val order = inOrder(service, outgoing, incoming)
    order.verify(service).refreshPlayer()
    order.verify(outgoing).release()
    order.verify(incoming).setAudioAttributes(any(), eq(true))
    order.verify(service).refreshFavorite()
    order.verify(service).refreshLibrary()
    verify(outgoing, times(1)).release()
    verify(incoming, never()).release()
    verify(incoming, never()).seekTo(anyLong())
    verify(incoming).setHandleAudioBecomingNoisy(true)
    verify(incoming).setVolume(1f)
  }

  @Test fun lateTickAfterCrossfadeOffStillPromotesStandbyAndSkipsNextFade() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(7_000)
    engine.setCrossfade(0.0)
    outgoing.tick(9_970)

    `when`(incoming.currentPosition).thenReturn(3_995L)
    primaryAutoAdvance("b")
    outgoing.tick(0L, 40L)

    assertSame(incoming, engine.existingPlayer)
    assertEquals(3_995L, engine.status()["positionMs"])
    assertEquals(listOf("a"), ended)
    verify(outgoing, times(1)).release()
    verify(incoming, never()).release()

    engine.preload(song("c"))
    incoming.tick(6_000, 200)
    incoming.tick(9_980, 200)
    assertEquals(listOf("a"), ended)
    verify(incoming, never()).release()
  }

  @Test fun shortenedOutgoingTrackDuringOverlapPromotesAudibleStandby() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(7_500)
    `when`(incoming.currentPosition).thenReturn(1_500L)
    primaryAutoAdvance("b")
    outgoing.tick(0L, 40L)

    assertSame(incoming, engine.existingPlayer)
    assertEquals(1_500L, engine.status()["positionMs"])
    assertEquals(listOf("a"), ended)
    verify(outgoing, times(1)).release()
    verify(incoming, never()).release()
    verify(incoming).setVolume(1f)
  }

  @Test fun pausedPrimaryWithStandbyStillPlayingPausesPromotedStandbyBeforeFocus() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(9_970)
    `when`(incoming.currentPosition).thenReturn(3_995L)
    doAnswer {
      `when`(incoming.playWhenReady).thenReturn(false)
      `when`(incoming.isPlaying).thenReturn(false)
      null
    }.`when`(incoming).pause()

    // Primary is already paused (e.g. pause or noisy route) while standby still has playWhenReady=true.
    `when`(outgoing.playWhenReady).thenReturn(false)
    `when`(outgoing.isPlaying).thenReturn(false)
    primaryAutoAdvance("b")
    // Late noisy callback on the released outgoing deck must be ignored.
    requireNotNull(outgoingListener).onPlayWhenReadyChanged(
      false,
      Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY,
    )

    assertSame(incoming, engine.existingPlayer)
    assertEquals(3_995L, engine.status()["positionMs"])
    assertEquals("paused", engine.status()["state"])
    assertEquals(false, engine.status()["playing"])
    assertEquals(listOf("a"), ended)
    assertEquals(emptyList<String>(), interrupted)
    val order = inOrder(outgoing, incoming)
    order.verify(outgoing).release()
    order.verify(incoming).pause()
    order.verify(incoming).setAudioAttributes(any(), eq(true))
    verify(incoming, times(1)).play()
    verify(incoming, never()).release()
  }

  @Test fun suppressedPrimaryWithStandbyStillPlayingPausesPromotedStandby() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(9_970)
    `when`(incoming.currentPosition).thenReturn(3_995L)
    doAnswer {
      `when`(incoming.playWhenReady).thenReturn(false)
      `when`(incoming.isPlaying).thenReturn(false)
      null
    }.`when`(incoming).pause()

    // Suppression reason updated in PlaybackInfo in the same batch before onPlaybackSuppressionReasonChanged.
    `when`(outgoing.playbackSuppressionReason)
      .thenReturn(Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS)
    `when`(outgoing.isPlaying).thenReturn(false)
    primaryAutoAdvance("b")
    requireNotNull(outgoingListener).onPlaybackSuppressionReasonChanged(
      Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS,
    )

    assertSame(incoming, engine.existingPlayer)
    assertEquals(3_995L, engine.status()["positionMs"])
    assertEquals("paused", engine.status()["state"])
    assertEquals(false, engine.status()["playing"])
    assertEquals(listOf("a"), ended)
    assertEquals(emptyList<String>(), interrupted)
    val order = inOrder(outgoing, incoming)
    order.verify(outgoing).release()
    order.verify(incoming).pause()
    order.verify(incoming).setAudioAttributes(any(), eq(true))
    verify(incoming, times(1)).play()
    verify(incoming, never()).release()
  }

  @Test fun primaryBufferingPausedStandbyThenAutoAdvancedResumesStandby() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(9_950)
    `when`(outgoing.isPlaying).thenReturn(false)
    `when`(outgoing.playWhenReady).thenReturn(true)
    outgoing.tick(9_960)
    verify(incoming).pause()
    `when`(incoming.playWhenReady).thenReturn(false)
    `when`(incoming.isPlaying).thenReturn(false)

    `when`(outgoing.isPlaying).thenReturn(true)
    `when`(incoming.currentPosition).thenReturn(3_960L)
    primaryAutoAdvance("b")

    assertSame(incoming, engine.existingPlayer)
    assertEquals(3_960L, engine.status()["positionMs"])
    assertEquals(listOf("a"), ended)
    val order = inOrder(outgoing, incoming)
    order.verify(outgoing).release()
    order.verify(incoming).setAudioAttributes(any(), eq(true))
    order.verify(incoming).play()
    verify(incoming, times(2)).play()
    verify(incoming, never()).release()
  }

  @Test fun preparedOnlyStandbyBeforeOverlapKeepsPrimaryGaplessFallback() = withPreload { engine ->
    outgoing.tick(4_000)
    primaryAutoAdvance("b")

    assertSame(outgoing, engine.existingPlayer)
    assertEquals(0L, engine.status()["positionMs"])
    assertEquals(listOf("a"), ended)
    verify(incoming, times(1)).release()
    verify(outgoing, never()).release()
  }

  @Test fun failedOrNotReadyStandbyKeepsPrimaryGaplessFallback() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(8_000)
    val error = mock(ExoPlaybackException::class.java)
    `when`(incoming.playerError).thenReturn(error)
    `when`(incoming.playbackState).thenReturn(Player.STATE_IDLE)
    requireNotNull(incomingListener).onPlayerError(error)

    // Primary auto-advances before standby's posted cancelOverlap runnable executes.
    primaryAutoAdvance("b")
    shadowOf(Looper.getMainLooper()).idle()

    assertSame(outgoing, engine.existingPlayer)
    assertEquals("b", engine.status()["entryId"])
    assertEquals(0L, engine.status()["positionMs"])
    assertEquals(listOf("a"), ended)
    verify(incoming, times(1)).release()
    verify(outgoing, never()).release()
    verify(outgoing, atLeastOnce()).setVolume(1f)
  }

  @Test fun bufferingStandbyKeepsPrimaryGaplessFallback() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(8_000)
    `when`(incoming.playbackState).thenReturn(Player.STATE_BUFFERING)
    primaryAutoAdvance("b")

    assertSame(outgoing, engine.existingPlayer)
    assertEquals("b", engine.status()["entryId"])
    assertEquals(0L, engine.status()["positionMs"])
    assertEquals(listOf("a"), ended)
    verify(incoming, times(1)).release()
    verify(outgoing, never()).release()
  }

  @Test fun endedStandbyKeepsPrimaryGaplessFallback() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(8_000)
    `when`(incoming.playbackState).thenReturn(Player.STATE_ENDED)
    primaryAutoAdvance("b")

    assertSame(outgoing, engine.existingPlayer)
    assertEquals("b", engine.status()["entryId"])
    assertEquals(0L, engine.status()["positionMs"])
    assertEquals(listOf("a"), ended)
    verify(incoming, times(1)).release()
    verify(outgoing, never()).release()
  }

  @Test fun noisyRouteBeforeTransitionCancelsOverlapWithoutPromotingStandby() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(8_000)
    `when`(outgoing.playWhenReady).thenReturn(false)
    `when`(outgoing.isPlaying).thenReturn(false)
    requireNotNull(outgoingListener).onPlayWhenReadyChanged(
      false,
      Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY,
    )
    assertEquals(listOf("a"), interrupted)
    verify(incoming, times(1)).release()

    // Even if a queued transition later arrived, standby was already cancelled and is not promoted.
    primaryAutoAdvance("b")
    assertSame(outgoing, engine.existingPlayer)
    assertEquals(listOf("a"), ended)
    verify(outgoing, never()).release()
    verify(incoming, times(1)).play()
  }

  @Test fun realMedia3ReleaseInsideOnMediaItemTransitionIsReentrantSafe() {
    val ctx = RuntimeEnvironment.getApplication()
    val wavA = File(ctx.cacheDir, "crossfade-a.wav").also { writeQuietWav(it, 200, 220.0) }
    val wavB = File(ctx.cacheDir, "crossfade-b.wav").also { writeQuietWav(it, 400, 330.0) }
    val ds = DefaultDataSource.Factory(ctx)
    val p1 = ExoPlayer.Builder(ctx).build()
    val p2 = ExoPlayer.Builder(ctx).build()
    val wrapper = object : ForwardingSimpleBasePlayer(p1) {
      fun swapTo(next: Player) {
        setPlayer(next)
        invalidateState()
      }
    }
    var transitions = 0
    var postReleaseEvents = 0
    var released = false
    try {
      p1.addListener(object : Player.Listener {
        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
          if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && mediaItem?.mediaId == "b") {
            transitions++
            released = true
            wrapper.swapTo(p2)
            p1.release()
            p2.volume = 1f
          }
        }
        override fun onEvents(player: Player, events: Player.Events) {
          if (released) postReleaseEvents++
        }
      })
      val a = ProgressiveMediaSource.Factory(ds)
        .createMediaSource(MediaItem.Builder().setMediaId("a").setUri(Uri.fromFile(wavA)).build())
      val b1 = ProgressiveMediaSource.Factory(ds)
        .createMediaSource(MediaItem.Builder().setMediaId("b").setUri(Uri.fromFile(wavB)).build())
      val b2 = ProgressiveMediaSource.Factory(ds)
        .createMediaSource(MediaItem.Builder().setMediaId("b").setUri(Uri.fromFile(wavB)).build())
      p1.setMediaSources(listOf(a, b1))
      p1.prepare()
      p1.play()
      p2.setMediaSource(b2)
      p2.prepare()
      p2.play()

      val deadline = System.currentTimeMillis() + 5_000L
      while (transitions == 0 && System.currentTimeMillis() < deadline) {
        shadowOf(Looper.getMainLooper()).idleFor(25, TimeUnit.MILLISECONDS)
        Thread.sleep(15)
      }
      shadowOf(Looper.getMainLooper()).idle()
      assertEquals(1, transitions)
      assertTrue(p1.isReleased)
      assertFalse(p2.isReleased)
      assertEquals("b", wrapper.currentMediaItem?.mediaId)
      assertTrue(postReleaseEvents <= 1)
    } finally {
      wrapper.release()
      if (!p1.isReleased) p1.release()
      if (!p2.isReleased) p2.release()
      wavA.delete()
      wavB.delete()
    }
  }
}
