package com.squirmy.audio

import android.content.Context
import android.os.Looper
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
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
  private val outgoing = player()
  private val incoming = player()
  private val ended = mutableListOf<String>()

  private fun song(id: String) = mock(AudioItem::class.java).apply {
    `when`(entryId).thenReturn(id)
    `when`(url).thenReturn("file:///$id")
    `when`(autoplay).thenReturn(true)
  }

  private fun player() = mock(ExoPlayer::class.java).apply {
    `when`(duration).thenReturn(10_000L)
    `when`(playbackState).thenReturn(Player.STATE_READY)
    `when`(isPlaying).thenReturn(true)
    `when`(playWhenReady).thenReturn(true)
  }

  private fun ExoPlayer.tick(position: Long, delay: Long = 20L) {
    `when`(currentPosition).thenReturn(position)
    shadowOf(Looper.getMainLooper()).idleFor(delay, TimeUnit.MILLISECONDS)
  }

  // Run the engine's real main-loop ticks, with silent players whose media clocks we control.
  private fun withPreload(check: (AndroidAudioEngine) -> Unit) {
    val engine = ReflectionHelpers.callConstructor(AndroidAudioEngine::class.java,
      ReflectionHelpers.ClassParameter.from(Context::class.java, RuntimeEnvironment.getApplication()))
    mockConstruction(ExoPlayer.Builder::class.java, withSettings().defaultAnswer(RETURNS_SELF)) { builder, context ->
      `when`(builder.build()).thenReturn(if (context.count == 1) outgoing else incoming)
    }.use { builders ->
      engine.listeners.add { event, payload -> if (event == "ended") ended.add(payload["entryId"] as String) }
      engine.setCrossfade(4.0)
      engine.load(song("a"))
      engine.preload(song("b"))
      outgoing.tick(3_000, 200)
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
}
