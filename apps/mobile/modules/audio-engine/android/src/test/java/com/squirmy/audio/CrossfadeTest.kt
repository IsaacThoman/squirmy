package com.squirmy.audio

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlaybackException
import androidx.media3.exoplayer.ExoPlayer
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentCaptor
import org.mockito.Mockito.*
import org.robolectric.Robolectric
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
  private val resumed = mutableListOf<String>()

  private fun song(id: String) = mock(AudioItem::class.java).apply {
    `when`(entryId).thenReturn(id)
    `when`(url).thenReturn("file:///$id")
    `when`(autoplay).thenReturn(true)
    `when`(gain).thenReturn(1.0)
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

  // Simulates Media3 1.9.1 ExoPlayerImpl.updatePlaybackInfo flush ordering:
  // PlaybackInfo is updated first, then ListenerSet.flushEvents() delivers onMediaItemTransition,
  // followed by any playWhenReady / playbackSuppressionReason callbacks in the same flush (only if
  // outgoing was not released during onMediaItemTransition), and finally onEvents.
  private fun primaryAutoAdvance(
    toId: String,
    stateAfter: Int = Player.STATE_READY,
    playWhenReadyChangeReason: Int? = null,
    suppressionReason: Int? = null,
  ) {
    val item = MediaItem.Builder().setMediaId(toId).build()
    `when`(outgoing.currentMediaItem).thenReturn(item)
    `when`(outgoing.currentMediaItemIndex).thenReturn(1)
    `when`(outgoing.currentPosition).thenReturn(0L)
    `when`(outgoing.playbackState).thenReturn(stateAfter)
    var released = false
    doAnswer {
      released = true
      null
    }.`when`(outgoing).release()
    val listener = requireNotNull(outgoingListener)
    listener.onMediaItemTransition(item, Player.MEDIA_ITEM_TRANSITION_REASON_AUTO)
    // Media3 ListenerSet.release() marks holders released so remaining queued flush callbacks are skipped.
    if (!released && playWhenReadyChangeReason != null) {
      listener.onPlayWhenReadyChanged(outgoing.playWhenReady, playWhenReadyChangeReason)
    }
    if (!released && suppressionReason != null) {
      listener.onPlaybackSuppressionReasonChanged(suppressionReason)
    }
    if (!released) {
      listener.onEvents(outgoing, mock(Player.Events::class.java))
    }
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
        when (event) {
          "ended" -> ended.add(payload["entryId"] as String)
          "interrupted" -> interrupted.add(payload["entryId"] as String)
          "resumed" -> resumed.add(payload["entryId"] as String)
        }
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

  @Test fun primaryBufferingPausedStandbyThenAutoAdvancedStillPromotesAndResumesStandby() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(9_950)
    // Primary briefly buffers -> advanceOverlap pauses standby while playWhenReady remains true.
    `when`(outgoing.isPlaying).thenReturn(false)
    `when`(outgoing.playWhenReady).thenReturn(true)
    outgoing.tick(9_960)
    verify(incoming).pause()
    `when`(incoming.playWhenReady).thenReturn(false)
    `when`(incoming.isPlaying).thenReturn(false)

    // Even if primary.isPlaying is still false when AUTO transition arrives, playWhenReady is true
    // and primary is not suppressed, so healthy standby is promoted and resumed.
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

  @Test fun autoTransitionCombinedWithNoisyRouteKeepsOutgoingAndEmitsInterruptedOnce() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(9_970)
    `when`(incoming.currentPosition).thenReturn(3_995L)

    // Same PlaybackInfoUpdate combines AUTO transition + AUDIO_BECOMING_NOISY (playWhenReady=false)
    // while standby still had playWhenReady=true. Keeping primary preserves its queued interruption
    // callback so JS pauses instead of playing over the noisy route; fallback starts at 0:00.
    `when`(outgoing.playWhenReady).thenReturn(false)
    `when`(outgoing.isPlaying).thenReturn(false)
    primaryAutoAdvance(
      "b",
      playWhenReadyChangeReason = Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY,
    )

    assertSame(outgoing, engine.existingPlayer)
    assertEquals("b", engine.status()["entryId"])
    assertEquals(0L, engine.status()["positionMs"])
    assertEquals("paused", engine.status()["state"])
    assertEquals(false, engine.status()["playing"])
    assertEquals(listOf("a"), ended)
    assertEquals(listOf("b"), interrupted)
    assertEquals(emptyList<String>(), resumed)
    verify(incoming, times(1)).release()
    verify(outgoing, never()).release()
  }

  @Test fun autoTransitionCombinedWithPermanentFocusLossKeepsOutgoingAndEmitsInterruptedOnce() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(9_970)
    `when`(incoming.currentPosition).thenReturn(3_995L)

    `when`(outgoing.playWhenReady).thenReturn(false)
    `when`(outgoing.isPlaying).thenReturn(false)
    primaryAutoAdvance(
      "b",
      playWhenReadyChangeReason = Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS,
    )

    assertSame(outgoing, engine.existingPlayer)
    assertEquals("b", engine.status()["entryId"])
    assertEquals(0L, engine.status()["positionMs"])
    assertEquals("paused", engine.status()["state"])
    assertEquals(false, engine.status()["playing"])
    assertEquals(listOf("a"), ended)
    assertEquals(listOf("b"), interrupted)
    assertEquals(emptyList<String>(), resumed)
    verify(incoming, times(1)).release()
    verify(outgoing, never()).release()
  }

  @Test fun autoTransitionCombinedWithTransientFocusLossEmitsInterruptedAndLaterResumedOnce() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(9_970)
    `when`(incoming.currentPosition).thenReturn(3_995L)

    // Same PlaybackInfoUpdate combines AUTO transition + TRANSIENT_AUDIO_FOCUS_LOSS while
    // playWhenReady remains true. Keeping primary lets onPlaybackSuppressionReasonChanged set
    // focusInterrupted, emit interrupted("b"), keep focus request alive through JS pause(), and
    // emit resumed("b") once focus returns (fallback starts at 0:00).
    `when`(outgoing.playbackSuppressionReason)
      .thenReturn(Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS)
    `when`(outgoing.isPlaying).thenReturn(false)
    primaryAutoAdvance(
      "b",
      suppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS,
    )

    assertSame(outgoing, engine.existingPlayer)
    assertEquals("b", engine.status()["entryId"])
    assertEquals(0L, engine.status()["positionMs"])
    assertEquals("paused", engine.status()["state"])
    assertEquals(false, engine.status()["playing"])
    assertEquals(listOf("a"), ended)
    assertEquals(listOf("b"), interrupted)
    assertEquals(emptyList<String>(), resumed)
    verify(incoming, times(1)).release()
    verify(outgoing, never()).release()

    // JS mirrors interrupted("b") with pause(); primary must keep playWhenReady so Android can signal resume.
    engine.pause()
    verify(outgoing, never()).pause()

    // Transient focus returns on the retained primary deck.
    `when`(outgoing.playbackSuppressionReason).thenReturn(Player.PLAYBACK_SUPPRESSION_REASON_NONE)
    `when`(outgoing.isPlaying).thenReturn(true)
    val listener = requireNotNull(outgoingListener)
    listener.onPlaybackSuppressionReasonChanged(Player.PLAYBACK_SUPPRESSION_REASON_NONE)
    listener.onEvents(outgoing, mock(Player.Events::class.java))

    assertEquals(listOf("a"), ended)
    assertEquals(listOf("b"), interrupted)
    assertEquals(listOf("b"), resumed)
    assertEquals("playing", engine.status()["state"])
    assertEquals(true, engine.status()["playing"])
  }

  @Test fun truePauseAtBoundaryCancelsStandbyWithoutInterruptedOrResume() = withPreload { engine ->
    outgoing.tick(6_000)
    outgoing.tick(9_970)
    `when`(incoming.currentPosition).thenReturn(3_995L)

    // User paused primary (playWhenReady=false) even if standby still had playWhenReady=true when
    // an in-flight AUTO transition arrived. Standby is released (stops immediately) and primary
    // remains paused on fallback B at 0:00 with no spurious interrupted event.
    `when`(outgoing.playWhenReady).thenReturn(false)
    `when`(outgoing.isPlaying).thenReturn(false)
    primaryAutoAdvance(
      "b",
      playWhenReadyChangeReason = Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST,
    )

    assertSame(outgoing, engine.existingPlayer)
    assertEquals("b", engine.status()["entryId"])
    assertEquals(0L, engine.status()["positionMs"])
    assertEquals("paused", engine.status()["state"])
    assertEquals(false, engine.status()["playing"])
    assertEquals(listOf("a"), ended)
    assertEquals(emptyList<String>(), interrupted)
    assertEquals(emptyList<String>(), resumed)
    verify(incoming, times(1)).release()
    verify(incoming, times(1)).play()
    verify(outgoing, never()).release()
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

  @Test fun realEngineAndSessionPlayerPromoteStandbyOnLateTickAutoTransition() {
    val ctx = RuntimeEnvironment.getApplication()
    ReflectionHelpers.setStaticField(AndroidAudioEngine::class.java, "instance", null)
    val service = Robolectric.buildService(SquirmyMediaService::class.java).create().get()
    val engine = AndroidAudioEngine.get(ctx)
    val wavA = File(ctx.cacheDir, "crossfade-real-a.wav").also { writeQuietWav(it, 600, 220.0) }
    val wavB = File(ctx.cacheDir, "crossfade-real-b.wav").also { writeQuietWav(it, 900, 330.0) }
    val realEnded = mutableListOf<String>()
    val sink: AudioEventSink = { event, payload ->
      if (event == "ended") realEnded.add(payload["entryId"] as String)
    }
    engine.listeners.add(sink)
    try {
      engine.setCrossfade(2.0) // Capped to outgoingHalf = 300 ms on 600 ms wavA.
      val itemA = mock(AudioItem::class.java).apply {
        `when`(entryId).thenReturn("a")
        `when`(url).thenReturn(Uri.fromFile(wavA).toString())
        `when`(autoplay).thenReturn(true)
        `when`(gain).thenReturn(1.0)
      }
      val itemB = mock(AudioItem::class.java).apply {
        `when`(entryId).thenReturn("b")
        `when`(url).thenReturn(Uri.fromFile(wavB).toString())
        `when`(autoplay).thenReturn(true)
        `when`(gain).thenReturn(1.0)
      }
      engine.load(itemA)
      engine.preload(itemB)
      val primary = requireNotNull(engine.existingPlayer)

      // Pump main-loop ticks until the real 300 ms overlap has started and standby is playing.
      var standbyPlayer: ExoPlayer? = null
      val startDeadline = System.currentTimeMillis() + 5_000L
      while (System.currentTimeMillis() < startDeadline) {
        shadowOf(Looper.getMainLooper()).idleFor(20, TimeUnit.MILLISECONDS)
        if (ReflectionHelpers.getField<Any?>(engine, "fade") != null) {
          val standbyDeck = ReflectionHelpers.getField<Any?>(engine, "standby")
          standbyPlayer = standbyDeck?.let { ReflectionHelpers.getField<ExoPlayer>(it, "player") }
          break
        }
        Thread.sleep(10)
      }
      val activeStandby = requireNotNull(standbyPlayer) { "Real overlap never started" }
      assertNotSame(primary, activeStandby)

      // Simulate a >25 ms main-loop tick stall by starving tick callbacks while advancing Robolectric's
      // clock so Media3's real AUTO transition on primary fires before advanceOverlap() can promote.
      val mainHandler = ReflectionHelpers.getField<Handler>(engine, "main")
      val tickRunnable = ReflectionHelpers.getField<Runnable>(engine, "tick")
      mainHandler.removeCallbacks(tickRunnable)
      ReflectionHelpers.setField(engine, "tickScheduled", true)

      val transitionDeadline = System.currentTimeMillis() + 5_000L
      while (realEnded.isEmpty() && System.currentTimeMillis() < transitionDeadline) {
        shadowOf(Looper.getMainLooper()).idleFor(40, TimeUnit.MILLISECONDS)
        Thread.sleep(15)
      }
      shadowOf(Looper.getMainLooper()).idle()

      assertEquals(listOf("a"), realEnded)
      assertSame("Real engine must promote audible standby, not primary fallback", activeStandby, engine.existingPlayer)
      assertTrue("Outgoing real ExoPlayer must be released", primary.isReleased)
      assertFalse("Promoted real ExoPlayer must remain alive", activeStandby.isReleased)
      val promotedPos = engine.status()["positionMs"] as Long
      assertTrue("Promoted standby must keep overlap progress (>150 ms), got $promotedPos", promotedPos > 150L)

      val sessionPlayer = ReflectionHelpers.getField<Player>(service, "player")
      assertNotNull(sessionPlayer)
      assertEquals("b", sessionPlayer.currentMediaItem?.mediaId)
    } finally {
      engine.listeners.remove(sink)
      engine.stop()
      service.onDestroy()
      ReflectionHelpers.setStaticField(AndroidAudioEngine::class.java, "instance", null)
      wavA.delete()
      wavB.delete()
    }
  }
}
