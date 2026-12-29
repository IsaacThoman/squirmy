package com.squirmy.audio

import android.app.Application
import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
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
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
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
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.eq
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

class TestReactApplication : Application(), ReactApplication {
  override var reactHost: ReactHost? = null
}

@UnstableApi
@RunWith(RobolectricTestRunner::class)
@Config(application = TestReactApplication::class, manifest = Config.NONE, sdk = [35])
class MediaServiceHandoffTest {
  private lateinit var service: SquirmyMediaService
  private lateinit var engine: AndroidAudioEngine
  private lateinit var reactHost: ReactHost
  private lateinit var surface: ReactSurface
  private val createdBundles = mutableListOf<Bundle>()
  private val tempFiles = mutableListOf<File>()

  @Before fun setUp() {
    ReflectionHelpers.setStaticField(AndroidAudioEngine::class.java, "instance", null)
    val app = RuntimeEnvironment.getApplication() as TestReactApplication
    app.getSharedPreferences("media-resumption", Context.MODE_PRIVATE).edit().clear().commit()
    reactHost = mock(ReactHost::class.java)
    app.reactHost = reactHost
    surface = mock(ReactSurface::class.java)
    `when`(reactHost.createSurface(anyNonNull(app), eqNonNull("SquirmyMediaResume"), any())).thenAnswer { invocation ->
      invocation.getArgument<Bundle?>(2)?.let { createdBundles.add(Bundle(it)) }
      surface
    }
    service = Robolectric.buildService(SquirmyMediaService::class.java).create().get()
    engine = AndroidAudioEngine.get(app)
  }

  private fun <T> anyNonNull(fallback: T): T {
    any<T>()
    return fallback
  }

  private fun <T> eqNonNull(value: T): T {
    eq(value)
    return value
  }

  @After fun tearDown() {
    if (::engine.isInitialized) engine.stop()
    if (::service.isInitialized) service.onDestroy()
    shadowOf(Looper.getMainLooper()).idle()
    ReflectionHelpers.setStaticField(AndroidAudioEngine::class.java, "instance", null)
    for (file in tempFiles) file.delete()
    tempFiles.clear()
    createdBundles.clear()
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

  /** Starts headless resumption through the real MediaLibrarySession.Callback.onPlaybackResumption path. */
  private fun beginHeadlessResumption(entryId: String, account: String = "acct-1", attach: Boolean = true): Bundle {
    engine.detachSession()
    engine.recent.select(account)
    engine.recent.update(entryId, NowPlayingItem(title = "Song", durationMs = 5_000.0), 0L)
    val session = ReflectionHelpers.getField<MediaLibraryService.MediaLibrarySession>(service, "session")
    val libraryClass = SquirmyMediaService::class.java.declaredClasses.first { it.simpleName == "Library" }
    val ctor = libraryClass.getDeclaredConstructor(SquirmyMediaService::class.java).apply { isAccessible = true }
    val callback = ctor.newInstance(service) as MediaLibraryService.MediaLibrarySession.Callback
    val controller = mock(MediaSession.ControllerInfo::class.java)
    callback.onPlaybackResumption(session, controller, true).get()
    assertTrue(service.hasResumeRoot)
    assertTrue(engine.resuming)
    if (attach) engine.attachSession(account)
    return createdBundles.last()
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

  @Test fun doesNotResumeAfterColdStartHoldIsCancelled() {
    beginHeadlessResumption("entry-cold-hold-cancel")
    assertTrue("First-track cold hold runs while resuming is still true", engine.resuming)
    engine.hold(true)
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    engine.hold(false)
    drain(player)

    assertEquals(Player.STATE_IDLE, player.playbackState)
    service.handOffToActivity()

    assertNull(engine.activityResume)
    assertFalse(service.hasResumeRoot)
  }

  @Test fun doesNotResumeDuringColdStartHoldFocusInterruptionsAndPause() {
    // 1. Transient focus loss during first-track cold hold (resuming still true).
    beginHeadlessResumption("entry-cold-int")
    val interrupted = mutableListOf<String>()
    val resumed = mutableListOf<String>()
    engine.listeners.add { event, payload ->
      if (event == "interrupted") interrupted.add(payload["entryId"] as String)
      if (event == "resumed") resumed.add(payload["entryId"] as String)
    }
    engine.hold(true)
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    val transientListener = focusListener()
    transientListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
    pumpUntil(player) {
      player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS
    }
    assertTrue("Mid-hold transient focus loss must emit interrupted so JS pauses session.playing", interrupted.contains("entry-cold-int"))
    assertFalse("Handoff before JS hold(false) must still see inactive request", engine.hasActivePlayRequest())

    service.handOffToActivity()
    assertNull(engine.activityResume)
    assertFalse(service.hasResumeRoot)

    engine.hold(false)
    engine.stop()
    drain(player)
    transientListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
    drain(player)
    assertTrue(resumed.isEmpty())

    // 2. Permanent focus loss during first-track cold hold.
    interrupted.clear()
    beginHeadlessResumption("entry-cold-perm")
    engine.hold(true)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    focusListener().onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
    pumpUntil(player) { !player.playWhenReady }
    assertTrue(interrupted.contains("entry-cold-perm"))
    service.handOffToActivity()
    assertNull(engine.activityResume)
    engine.hold(false)
    drain(player)

    // 3. Explicit pause during first-track cold hold.
    beginHeadlessResumption("entry-cold-pause")
    engine.hold(true)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    engine.pause()
    drain(player)
    service.handOffToActivity()
    assertNull(engine.activityResume)
    engine.hold(false)
    drain(player)
  }

  @Test fun emitsInterruptedAndDoesNotResumeOnBetweenTrackMidHoldTransientFocusLoss() {
    beginHeadlessResumption("entry-track-1")
    val wav = writeQuietWav("handoff-between.wav", 3_000)
    engine.load(audioItem("entry-track-1", Uri.fromFile(wav).toString(), autoplay = true))
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    // Track 1 stops and track 2 enters preparing/resolve hold with session.playing == true.
    val interrupted = mutableListOf<String>()
    engine.listeners.add { event, payload ->
      if (event == "interrupted") interrupted.add(payload["entryId"] as String)
    }
    engine.stop()
    engine.hold(true)
    engine.setMetadata("entry-track-2", NowPlayingItem(title = "Track 2", durationMs = 4_000.0))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    focusListener().onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
    pumpUntil(player) {
      player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS
    }

    assertTrue(interrupted.contains("entry-track-2"))
    service.handOffToActivity()
    assertNull(engine.activityResume)
    engine.hold(false)
    drain(player)
  }

  @Test fun doesNotMintNewEntryWhenRecentSwitchesBeforeResumeDeclines() {
    beginHeadlessResumption("entry-old", account = "acct-1")
    // JS followRecentSession replaces recent with a paused newer entry (or another account
    // attaches) before Resume declines the cold-start request for the original entry.
    engine.recent.update("entry-new", NowPlayingItem(title = "New Song", durationMs = 4_000.0), 1_000L)
    engine.attachSession("acct-2")
    engine.recent.update("entry-other-acct", NowPlayingItem(title = "Other", durationMs = 4_000.0), 500L)

    service.handOffToActivity()

    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-old"), engine.activityResume)
    assertFalse(service.hasResumeRoot)
  }

  @Test fun clearsDeclinedColdStartWithoutAffectingNewerSurfaceOrAcceptedPlayback() {
    // 1. Declining the active cold start clears pending intent so handoff stays paused
    // even if recent switched to a paused new entry and initial restore loaded it paused.
    val firstProps = beginHeadlessResumption("entry-old", account = "acct-1")
    val firstRequestId = requireNotNull(firstProps.getString("requestId"))
    engine.recent.update("entry-new", NowPlayingItem(title = "New Song", durationMs = 4_000.0), 1_000L)
    val wav = writeQuietWav("handoff-decline.wav", 3_000)
    engine.load(audioItem("entry-new", Uri.fromFile(wav).toString(), autoplay = false))
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && !player.playWhenReady }

    assertTrue(engine.clearPendingResume(firstRequestId))
    assertFalse(engine.resuming)
    service.handOffToActivity()
    assertNull(engine.activityResume)
    assertFalse(service.hasResumeRoot)

    // 2. A stale clear from an earlier surface must not clear a newer surface's pending intent.
    val secondProps = beginHeadlessResumption("entry-surface-2", account = "acct-1")
    val secondRequestId = requireNotNull(secondProps.getString("requestId"))
    assertFalse(engine.clearPendingResume(firstRequestId))
    assertTrue(engine.resuming)
    service.handOffToActivity()
    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-surface-2"), engine.activityResume)
    engine.activityResume = null

    // 3. A stale clear arriving after playback was accepted must not affect active playback.
    val thirdProps = beginHeadlessResumption("entry-old-3", account = "acct-1")
    val thirdRequestId = requireNotNull(thirdProps.getString("requestId"))
    engine.recent.update("entry-accepted", NowPlayingItem(title = "Accepted", durationMs = 3_000.0), 0L)
    engine.load(audioItem("entry-accepted", Uri.fromFile(wav).toString(), autoplay = true))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    assertFalse(engine.clearPendingResume(thirdRequestId))
    assertFalse(engine.clearPendingResume(secondRequestId))
    service.handOffToActivity()
    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-accepted"), engine.activityResume)
  }

  @Test fun resumesColdStartActiveHoldInitialRestoreAndKeeps30sTimeout() {
    // 1. Valid active cold hold hands off original entry.
    beginHeadlessResumption("entry-cold-hold")
    engine.hold(true)
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    service.handOffToActivity()
    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-cold-hold"), engine.activityResume)
    engine.activityResume = null
    engine.hold(false)
    drain(player)

    // 2. Initial paused restore (load(autoplay=false)) and idempotent pause/stop during hello keep pending cold startup.
    beginHeadlessResumption("entry-restore")
    val wav = writeQuietWav("handoff-restore.wav", 3_000)
    engine.load(audioItem("entry-restore", Uri.fromFile(wav).toString(), autoplay = false))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && !player.playWhenReady }
    engine.pause()
    drain(player)
    service.handOffToActivity()
    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-restore"), engine.activityResume)
    engine.activityResume = null
    engine.stop()
    drain(player)

    // 3. Unanswered cold start still times out after 30s even while holding silence.
    beginHeadlessResumption("entry-timeout")
    engine.hold(true)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(31))
    assertFalse(service.hasResumeRoot)
    engine.hold(false)
    drain(player)
  }

  @Test fun preservesPendingColdRequestWhenHoldFollowsPausedInitialRestore() {
    val wav = writeQuietWav("handoff-restore-hold.wav", 3_000)

    // 1. beginHeadlessResumption -> load(autoplay=false) -> hold(true) keeps current != null
    // with playWhenReady == false until autoplay/play runs; handoff must preserve the request.
    beginHeadlessResumption("entry-restore-hold")
    engine.load(audioItem("entry-restore-hold", Uri.fromFile(wav).toString(), autoplay = false))
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && !player.playWhenReady }
    engine.hold(true)
    drain(player)
    assertFalse(player.playWhenReady)

    service.handOffToActivity()
    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-restore-hold"), engine.activityResume)
    engine.activityResume = null
    engine.hold(false)
    engine.stop()
    drain(player)

    // 2. Cancelling hold(false) or explicit pause() after load(autoplay=false) -> hold(true) still vetoes.
    beginHeadlessResumption("entry-restore-hold-cancel")
    engine.load(audioItem("entry-restore-hold-cancel", Uri.fromFile(wav).toString(), autoplay = false))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && !player.playWhenReady }
    engine.hold(true)
    engine.hold(false)
    drain(player)
    service.handOffToActivity()
    assertNull(engine.activityResume)
    engine.stop()
    drain(player)

    beginHeadlessResumption("entry-restore-hold-pause")
    engine.load(audioItem("entry-restore-hold-pause", Uri.fromFile(wav).toString(), autoplay = false))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && !player.playWhenReady }
    engine.hold(true)
    engine.pause()
    drain(player)
    service.handOffToActivity()
    assertNull(engine.activityResume)
    engine.hold(false)
    engine.stop()
    drain(player)

    // 3. Declining by requestId after load(autoplay=false) -> hold(true) still vetoes.
    val declinedProps = beginHeadlessResumption("entry-restore-hold-decline")
    val declinedId = requireNotNull(declinedProps.getString("requestId"))
    engine.load(audioItem("entry-restore-hold-decline", Uri.fromFile(wav).toString(), autoplay = false))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && !player.playWhenReady }
    engine.hold(true)
    assertTrue(engine.clearPendingResume(declinedId))
    drain(player)
    service.handOffToActivity()
    assertNull(engine.activityResume)
    engine.hold(false)
    engine.stop()
    drain(player)

    // 4. Transitioning to actual held silence via stop() still lets focus loss veto handoff,
    // and a paused load(autoplay=false) arriving after active silence hold(true) also vetoes.
    beginHeadlessResumption("entry-restore-hold-stop-int")
    engine.load(audioItem("entry-restore-hold-stop-int", Uri.fromFile(wav).toString(), autoplay = false))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && !player.playWhenReady }
    engine.hold(true)
    engine.stop()
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    focusListener().onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
    pumpUntil(player) {
      player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS
    }
    service.handOffToActivity()
    assertNull(engine.activityResume)
    engine.hold(false)
    drain(player)

    beginHeadlessResumption("entry-hold-then-paused-load")
    engine.hold(true)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    engine.load(audioItem("entry-hold-then-paused-load", Uri.fromFile(wav).toString(), autoplay = false))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && !player.playWhenReady }
    service.handOffToActivity()
    assertNull(engine.activityResume)
    engine.hold(false)
    engine.stop()
    drain(player)
  }

  @Test fun preservesHeldEntryIdentityWhenSkippedDuringActiveColdHoldBeforeFirstTrackLoads() {
    beginHeadlessResumption("entry-1", account = "acct-1")
    engine.hold(true)
    val player = requireNotNull(engine.existingPlayer)
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }
    engine.setMetadata("entry-1", NowPlayingItem(title = "Song 1", durationMs = 4_000.0))

    // User skips to entry-2 while still holding silence before entry-1 ever loads.
    engine.setMetadata("entry-2", NowPlayingItem(title = "Song 2", durationMs = 4_000.0))
    engine.recent.update("entry-2", NowPlayingItem(title = "Song 2", durationMs = 4_000.0), 0L)

    service.handOffToActivity()
    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-2"), engine.activityResume)
    engine.hold(false)
    drain(player)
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
    drain(player)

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

  @Test fun resumesActivePlaybackAndBuffering() {
    beginHeadlessResumption("entry-buf")
    val wav = writeQuietWav("handoff-buf.wav", 3_000)
    engine.load(audioItem("entry-buf", Uri.fromFile(wav).toString(), autoplay = true))
    val player = requireNotNull(engine.existingPlayer)

    assertFalse(engine.resuming)
    assertEquals(Player.STATE_BUFFERING, player.playbackState)
    assertTrue(player.playWhenReady)

    service.handOffToActivity()
    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-buf"), engine.activityResume)
    engine.activityResume = null

    beginHeadlessResumption("entry-active")
    engine.load(audioItem("entry-active", Uri.fromFile(wav).toString(), autoplay = true))
    pumpUntil(player) { player.playbackState == Player.STATE_READY && player.isPlaying }

    service.handOffToActivity()
    assertEquals(mapOf("account" to "acct-1", "entryId" to "entry-active"), engine.activityResume)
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
