package com.squirmy.audio

import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.DeviceInfo
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlaybackException
import androidx.media3.exoplayer.ExoPlayer
import com.facebook.react.interfaces.fabric.ReactSurface
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.Duration
import kotlin.math.sin
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentCaptor
import org.mockito.Mockito.RETURNS_SELF
import org.mockito.Mockito.atLeastOnce
import org.mockito.Mockito.mock
import org.mockito.Mockito.mockConstruction
import org.mockito.Mockito.verify
import org.mockito.Mockito.withSettings
import org.mockito.Mockito.`when`
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@UnstableApi
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [35])
class MediaServiceHandoffTest {
  private lateinit var service: SquirmyMediaService
  private lateinit var engine: AndroidAudioEngine
  private lateinit var surface: ReactSurface
  private val tempFiles = mutableListOf<File>()

  @Before fun setUp() {
    ReflectionHelpers.setStaticField(AndroidAudioEngine::class.java, "instance", null)
    val ctx = RuntimeEnvironment.getApplication()
    ctx.getSharedPreferences("media-resumption", Context.MODE_PRIVATE).edit().clear().commit()
    service = Robolectric.buildService(SquirmyMediaService::class.java).create().get()
    engine = AndroidAudioEngine.get(ctx)
    surface = mock(ReactSurface::class.java)
    engine.attachSession("acct-1")
  }

  @After fun tearDown() {
    if (::engine.isInitialized) engine.stop()
    if (::service.isInitialized) service.onDestroy()
    shadowOf(Looper.getMainLooper()).idle()
    ReflectionHelpers.setStaticField(AndroidAudioEngine::class.java, "instance", null)
    for (file in tempFiles) file.delete()
    tempFiles.clear()
  }

  private fun writeQuietWav(name: String, durationMs: Int): File {
    val file = File(RuntimeEnvironment.getApplication().cacheDir, name)
    tempFiles.add(file)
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
      buf.putShort((sin(2.0 * Math.PI * 220.0 * i / sampleRate) * 160.0).toInt().toShort())
    }
    FileOutputStream(file).use { it.write(buf.array()) }
    return file
  }

  private fun audioItem(id: String, uri: String, autoplay: Boolean = true): AudioItem =
    mock(AudioItem::class.java).apply {
      `when`(entryId).thenReturn(id)
      `when`(url).thenReturn(uri)
      `when`(this.autoplay).thenReturn(autoplay)
      `when`(gain).thenReturn(1.0)
    }

  private fun beginHeadlessResumption(entryId: String) {
    engine.recent.update(entryId, NowPlayingItem(title = "Song", durationMs = 5_000.0), 0L)
    engine.resuming = true
    ReflectionHelpers.setField(service, "resumeRoot", surface)
    ReflectionHelpers.setField(service, "hasResumeRoot", true)
    service.updateResumeTimeout()
  }

  private fun audioManager(): AudioManager =
    RuntimeEnvironment.getApplication().getSystemService(Context.AUDIO_SERVICE) as AudioManager

  private fun focusListener(): AudioManager.OnAudioFocusChangeListener {
    val request = shadowOf(audioManager()).lastAudioFocusRequest
    assertNotNull("ExoPlayer must have requested audio focus", request)
    return request.listener
      ?: ReflectionHelpers.callInstanceMethod<AudioManager.OnAudioFocusChangeListener>(
        request.audioFocusRequest,
        "getOnAudioFocusChangeListener",
      )
  }

  private fun drain(player: ExoPlayer? = engine.existingPlayer) {
    player?.playbackLooper?.let { shadowOf(it).idle() }
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun pumpUntil(
    player: ExoPlayer? = engine.existingPlayer,
    advanceClock: Boolean = false,
    maxSteps: Int = 500,
    condition: () -> Boolean,
  ) {
    val main = shadowOf(Looper.getMainLooper())
    val playback = player?.playbackLooper?.let { shadowOf(it) }
    var steps = 0
    while (!condition() && steps++ < maxSteps) {
      playback?.idle()
      main.idle()
      if (condition()) break
      if (advanceClock) {
        main.idleFor(Duration.ofMillis(20))
      } else {
        Thread.yield()
      }
    }
    drain(player)
    assertTrue("Condition was not met within $maxSteps looper steps", condition())
  }

  @Test fun doesNotResumeAfterEndOfTrack() {
    beginHeadlessResumption("entry-end")
    val ended = mutableListOf<String>()
    engine.listeners.add { event, payload ->
      if (event == "ended") ended.add(payload["entryId"] as String)
    }
    val wav = writeQuietWav("handoff-end.wav", 250)
    engine.load(audioItem("entry-end", Uri.fromFile(wav).toString(), autoplay = true))

    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player, advanceClock = true) { player.playbackState == Player.STATE_ENDED && ended.contains("entry-end") }

    assertFalse(engine.resuming)
    assertEquals(Player.STATE_ENDED, player.playbackState)
    assertTrue("ExoPlayer retains playWhenReady=true in STATE_ENDED", player.playWhenReady)
    assertTrue(service.hasResumeRoot)

    service.handOffToActivity()

    assertNull(engine.activityResume)
    assertFalse(service.hasResumeRoot)
    verify(surface).stop()
  }

  @Test fun doesNotResumeWhileTransientlyInterruptedAndAbandonsFocusOnTeardown() {
    beginHeadlessResumption("entry-int")
    val interrupted = mutableListOf<String>()
    val resumed = mutableListOf<String>()
    engine.listeners.add { event, payload ->
      if (event == "interrupted") interrupted.add(payload["entryId"] as String)
      if (event == "resumed") resumed.add(payload["entryId"] as String)
    }
    val wav = writeQuietWav("handoff-int.wav", 3_000)
    engine.load(audioItem("entry-int", Uri.fromFile(wav).toString(), autoplay = true))

    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    val listener = focusListener()
    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
    pumpUntil(player) { interrupted.contains("entry-int") }

    // Mirror JS playback.tsx onInterrupted -> send({ type: 'pause' }) -> engine.pause().
    engine.pause()
    shadowOf(Looper.getMainLooper()).idle()

    assertTrue(player.playWhenReady)
    assertEquals(Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS, player.playbackSuppressionReason)
    // ResumeTimeout keeps the headless surface alive across long transient interruptions so
    // audio can resume if the app stays closed when the call/prompt ends.
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(31))
    assertTrue(service.hasResumeRoot)

    service.handOffToActivity()

    assertNull(engine.activityResume)
    assertFalse(service.hasResumeRoot)
    verify(surface).stop()

    // Background PlaybackProvider teardown calls client.dispose() -> engine.stop(), which
    // abandons audio focus so a later focus return does not resume into the paused foreground.
    engine.stop()
    shadowOf(player.playbackLooper).idle()
    shadowOf(Looper.getMainLooper()).idle()
    assertNotNull(shadowOf(audioManager()).lastAbandonedAudioFocusRequest)

    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
    shadowOf(player.playbackLooper).idle()
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(resumed.isEmpty())
  }

  @Test fun doesNotResumeWhileHeldSilenceIsTransientlyInterrupted() {
    beginHeadlessResumption("entry-held-int")
    engine.resuming = false
    engine.hold(true)
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    focusListener().onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
    pumpUntil(player) {
      player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS
    }

    assertTrue(player.playWhenReady)
    service.handOffToActivity()

    assertNull(engine.activityResume)
    assertFalse(service.hasResumeRoot)
  }

  @Test fun doesNotResumeAfterPausedHeldSilence() {
    beginHeadlessResumption("entry-held-paused")
    engine.resuming = false
    engine.hold(true)
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.playWhenReady }

    engine.hold(false)
    shadowOf(player.playbackLooper).idle()
    shadowOf(Looper.getMainLooper()).idle()

    assertEquals(Player.STATE_IDLE, player.playbackState)
    assertTrue("ExoPlayer.stop() retains playWhenReady=true in STATE_IDLE", player.playWhenReady)

    service.handOffToActivity()

    assertNull(engine.activityResume)
    assertFalse(service.hasResumeRoot)
  }

  @Test fun doesNotResumeAfterUnrecoverableError() {
    beginHeadlessResumption("entry-err")
    val errors = mutableListOf<String>()
    engine.listeners.add { event, payload ->
      if (event == "error") errors.add(payload["entryId"] as String)
    }
    val missing = File(RuntimeEnvironment.getApplication().cacheDir, "handoff-missing.wav")
    engine.load(audioItem("entry-err", Uri.fromFile(missing).toString(), autoplay = true))

    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playerError != null && errors.contains("entry-err") }

    assertEquals(Player.STATE_IDLE, player.playbackState)
    assertTrue(player.playWhenReady)

    service.handOffToActivity()

    assertNull(engine.activityResume)
    assertFalse(service.hasResumeRoot)
  }

  @Test fun doesNotResumeAfterPermanentFocusLossOrManualPause() {
    beginHeadlessResumption("entry-perm")
    val wav = writeQuietWav("handoff-perm.wav", 3_000)
    engine.load(audioItem("entry-perm", Uri.fromFile(wav).toString(), autoplay = true))
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    focusListener().onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
    pumpUntil(player) { !player.playWhenReady }

    service.handOffToActivity()
    assertNull(engine.activityResume)

    // Also verify explicit user pause while playing.
    beginHeadlessResumption("entry-pause")
    engine.load(audioItem("entry-pause", Uri.fromFile(wav).toString(), autoplay = true))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    engine.pause()
    shadowOf(player.playbackLooper).idle()
    shadowOf(Looper.getMainLooper()).idle()

    service.handOffToActivity()
    assertNull(engine.activityResume)
  }

  @Test fun resumesColdStartBeforeTrackLoads() {
    beginHeadlessResumption("entry-cold")

    service.handOffToActivity()

    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-cold"), engine.activityResume)
    assertFalse(service.hasResumeRoot)
    verify(surface).stop()
  }

  @Test fun resumesActivePlayback() {
    beginHeadlessResumption("entry-active")
    val wav = writeQuietWav("handoff-active.wav", 3_000)
    engine.load(audioItem("entry-active", Uri.fromFile(wav).toString(), autoplay = true))
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    service.handOffToActivity()

    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-active"), engine.activityResume)
  }

  @Test fun resumesWhileBufferingAfterLoad() {
    beginHeadlessResumption("entry-buf")
    val wav = writeQuietWav("handoff-buf.wav", 3_000)
    engine.load(audioItem("entry-buf", Uri.fromFile(wav).toString(), autoplay = true))
    val player = requireNotNull(engine.existingPlayer)

    assertFalse(engine.resuming)
    assertEquals(Player.STATE_BUFFERING, player.playbackState)
    assertTrue(player.playWhenReady)

    service.handOffToActivity()

    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-buf"), engine.activityResume)
  }

  @Test fun resumesActiveHeldSilence() {
    beginHeadlessResumption("entry-holding")
    engine.resuming = false
    engine.hold(true)
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    service.handOffToActivity()

    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-holding"), engine.activityResume)
  }

  @Test fun resumesAfterTransientFocusReturnsBeforeHandoff() {
    beginHeadlessResumption("entry-regained")
    val interrupted = mutableListOf<String>()
    val resumed = mutableListOf<String>()
    engine.listeners.add { event, payload ->
      if (event == "interrupted") interrupted.add(payload["entryId"] as String)
      if (event == "resumed") resumed.add(payload["entryId"] as String)
    }
    val wav = writeQuietWav("handoff-regained.wav", 3_000)
    engine.load(audioItem("entry-regained", Uri.fromFile(wav).toString(), autoplay = true))
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    val listener = focusListener()
    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
    pumpUntil(player) { interrupted.contains("entry-regained") }
    engine.pause()

    // Interruption finishes and Android restores focus before the user opens the app.
    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
    pumpUntil(player) { resumed.contains("entry-regained") && player.isPlaying }

    service.handOffToActivity()

    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-regained"), engine.activityResume)
  }

  @Test fun resumesDuringActiveDecoderRecovery() {
    val mockedPlayer = mock(ExoPlayer::class.java).apply {
      `when`(applicationLooper).thenReturn(Looper.getMainLooper())
      `when`(availableCommands).thenReturn(Player.Commands.EMPTY)
      `when`(audioAttributes).thenReturn(AudioAttributes.DEFAULT)
      `when`(deviceInfo).thenReturn(DeviceInfo.UNKNOWN)
      `when`(videoSize).thenReturn(VideoSize.UNKNOWN)
      `when`(surfaceSize).thenReturn(Size.UNKNOWN)
      `when`(currentCues).thenReturn(CueGroup.EMPTY_TIME_ZERO)
      `when`(trackSelectionParameters).thenReturn(TrackSelectionParameters.DEFAULT)
      `when`(currentTimeline).thenReturn(Timeline.EMPTY)
      `when`(currentTracks).thenReturn(Tracks.EMPTY)
      `when`(mediaMetadata).thenReturn(MediaMetadata.EMPTY)
      `when`(playlistMetadata).thenReturn(MediaMetadata.EMPTY)
      `when`(playbackParameters).thenReturn(PlaybackParameters.DEFAULT)
      `when`(playbackState).thenReturn(Player.STATE_IDLE)
      `when`(playWhenReady).thenReturn(true)
      `when`(isPlaying).thenReturn(false)
      `when`(playbackSuppressionReason).thenReturn(Player.PLAYBACK_SUPPRESSION_REASON_NONE)
      `when`(currentMediaItem).thenReturn(MediaItem.Builder().setMediaId("entry-recover").build())
    }
    val listenerCaptor = ArgumentCaptor.forClass(Player.Listener::class.java)
    mockConstruction(ExoPlayer.Builder::class.java, withSettings().defaultAnswer(RETURNS_SELF)) { builder, _ ->
      `when`(builder.build()).thenReturn(mockedPlayer)
    }.use {
      beginHeadlessResumption("entry-recover")
      engine.load(audioItem("entry-recover", "file:///recover.flac", autoplay = true))
      verify(mockedPlayer, atLeastOnce()).addListener(listenerCaptor.capture())
      val deckListener = listenerCaptor.allValues.first()

      val decoderError = ExoPlaybackException.createForRenderer(
        RuntimeException("decoder reset"),
        "MediaCodecAudioRenderer",
        0,
        null,
        0,
        null,
        false,
        PlaybackException.ERROR_CODE_DECODING_FAILED,
      )
      `when`(mockedPlayer.playbackState).thenReturn(Player.STATE_IDLE)
      `when`(mockedPlayer.playerError).thenReturn(decoderError)
      `when`(mockedPlayer.isPlaying).thenReturn(false)

      // Deliver recoverable error; before the posted retry prepare() runs, hand off to Activity.
      deckListener.onPlayerError(decoderError)
      service.handOffToActivity()

      assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-recover"), engine.activityResume)
    }
  }
}
