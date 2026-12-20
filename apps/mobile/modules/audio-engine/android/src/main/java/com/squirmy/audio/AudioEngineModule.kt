package com.squirmy.audio

import android.content.pm.ActivityInfo
import android.media.MediaCodecList
import android.os.Handler
import android.os.Looper
import android.view.OrientationEventListener
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.types.ColorCompat
import expo.modules.kotlin.types.EitherOfThree
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

internal class Timing : Record {
  @Field val bpm: Double? = null
  @Field val beatOffsetMs: Double? = null
  @Field val audibleStartMs: Double? = null
  @Field val audibleEndMs: Double? = null
  @Field val introEndMs: Double? = null
  @Field val outroStartMs: Double? = null
}

internal class Gapless : Record {
  @Field val sampleRate: Int = 0
  @Field val primingFrames: Long = 0
  @Field val frames: Long = 0
}

internal class AudioItem : Record {
  @Field val entryId: String = ""
  @Field val url: String = ""
  @Field val startMs: Double = 0.0
  @Field val gain: Double = 1.0
  @Field val cacheKey: String? = null
  @Field val gapless: Gapless? = null
  @Field val decoder: String = "file"
  @Field val albumRun: Boolean = false
  @Field val timing: Timing? = null
  @Field val autoplay: Boolean = false
}

internal data class ParametricFilter(
  @Field val type: String = "peaking",
  @Field val frequencyHz: Double = 1000.0,
  @Field val gainDb: Double = 0.0,
  @Field val q: Double = 1.0,
) : Record

internal data class EqualizerCurve(
  @Field val bandsDb: List<Double> = emptyList(),
  @Field val preampDb: Double = 0.0,
  @Field val filters: List<ParametricFilter> = emptyList(),
) : Record

internal data class NowPlayingItem(
  @Field val title: String = "",
  @Field val artist: String? = null,
  @Field val album: String? = null,
  @Field val artworkUrl: String? = null,
  @Field val durationMs: Double = 0.0,
) : Record

/** All ExoPlayer and MediaSession access stays on the application looper. */
class AudioEngineModule : Module() {
  private companion object {
    @Volatile private var cachedCodecs: List<String>? = null
    private val codecProbe = AtomicReference<FutureTask<List<String>>?>(null)

    fun warmCodecs() {
      if (cachedCodecs != null || codecProbe.get() != null) return
      val task = FutureTask { computeCodecs() }
      if (codecProbe.compareAndSet(null, task)) {
        Thread({
          try {
            task.run()
          } finally {
            if (cachedCodecs == null) codecProbe.compareAndSet(task, null)
          }
        }, "squirmy-codec-probe").apply { isDaemon = true }.start()
      }
    }

    fun codecs(): List<String> {
      cachedCodecs?.let { return it }
      warmCodecs()
      return codecProbe.get()?.get() ?: computeCodecs()
    }

    private fun computeCodecs(): List<String> {
      val types = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
        .filterNot { it.isEncoder }.flatMap { it.supportedTypes.toList() }.toSet()
      return buildList {
        if ("audio/flac" in types) add("flac")
        if ("audio/alac" in types) add("alac")
        addAll(listOf("aac", "mp3", "wav"))
        if ("audio/opus" in types) add("opus")
      }.also { cachedCodecs = it }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val eventSink: AudioEventSink = { event, payload -> sendEvent(event, payload) }
  @Volatile private var attached: AndroidAudioEngine? = null

  // On-demand 25 Hz remote visualizer telemetry emitter (active only while demanded).
  private val telemetryLock = Any()
  @Volatile private var telemetryActive = false
  @Volatile private var telemetryServerOffsetMs = 0.0
  private var telemetryExecutor: ScheduledExecutorService? = null
  private var telemetryTask: ScheduledFuture<*>? = null
  private val telemetryProcessor = VisualizerAudioProcessor()
  private val telemetryFrame = VisualizerFrame()
  private val telemetryBytes = ByteArray(VisualizerConstants.TELEMETRY_FRAME_BYTES)
  private var telemetryLastNanos = 0L

  // Device orientation listener (main thread only).
  private var orientationListener: OrientationEventListener? = null
  private var orientationWatching = false
  private var lastReportedOrientation: String? = null

  private fun setTelemetryDemand(active: Boolean, serverOffsetMs: Double) {
    telemetryServerOffsetMs = if (serverOffsetMs.isFinite()) serverOffsetMs else 0.0
    synchronized(telemetryLock) {
      if (active) {
        if (telemetryActive) return
        telemetryActive = true
        telemetryLastNanos = 0L
        telemetryProcessor.reset()
        telemetryFrame.reset()
        Spectrum.addRichObserver()
        val executor = Executors.newSingleThreadScheduledExecutor { runnable ->
          Thread(runnable, "squirmy-visualizer-telemetry").apply { isDaemon = true }
        }
        telemetryExecutor = executor
        telemetryTask = executor.scheduleAtFixedRate(::emitTelemetryTick, 0L, 40L, TimeUnit.MILLISECONDS)
      } else {
        if (!telemetryActive) return
        telemetryActive = false
        telemetryTask?.cancel(false)
        telemetryTask = null
        telemetryExecutor?.shutdownNow()
        telemetryExecutor = null
        telemetryLastNanos = 0L
        Spectrum.removeRichObserver()
      }
    }
  }

  private fun emitTelemetryTick() {
    try {
      if (!telemetryActive) return
      val nowNanos = System.nanoTime()
      val snapshot = Spectrum.richSnapshot(nowNanos)
      if (snapshot == null) {
        telemetryLastNanos = 0L
        return
      }
      val dtSec = if (telemetryLastNanos == 0L) {
        0.04f
      } else {
        ((nowNanos - telemetryLastNanos) / 1e9).toFloat().coerceIn(0.004f, 0.1f)
      }
      telemetryLastNanos = nowNanos
      telemetryProcessor.updateFromSnapshot(snapshot, dtSec, telemetryFrame)
      val serverTimeMs = System.currentTimeMillis().toDouble() + telemetryServerOffsetMs
      val playing = (attached ?: AndroidAudioEngine.existing())?.currentStatus()?.get("playing") as? Boolean ?: true
      VisualizerTelemetry.encodeVisualizerFrame(
        frame = telemetryFrame,
        serverTimeMs = serverTimeMs,
        playing = playing,
        beatLocked = false,
        out = telemetryBytes,
      )
      val base64 = VisualizerTelemetry.encodeBase64(telemetryBytes)
      sendEvent("onVisualizerFrame", mapOf("data" to base64))
    } catch (_: Throwable) {
      // Keep scheduled telemetry executor alive across transient errors.
    }
  }

  private fun setOrientationWatch(enabled: Boolean) {
    lifecycleOnMain {
      if (enabled) {
        if (orientationWatching) return@lifecycleOnMain
        val context = appContext.reactContext?.applicationContext ?: return@lifecycleOnMain
        val listener = object : OrientationEventListener(context) {
          override fun onOrientationChanged(orientation: Int) {
            val next = classifyOrientationDegrees(orientation, lastReportedOrientation)
            if (next != null && next != lastReportedOrientation) {
              lastReportedOrientation = next
              sendEvent("onDeviceOrientation", mapOf("orientation" to next))
            }
          }
        }
        if (listener.canDetectOrientation()) {
          orientationListener = listener
          orientationWatching = true
          listener.enable()
        }
      } else {
        if (!orientationWatching) return@lifecycleOnMain
        orientationWatching = false
        orientationListener?.disable()
        orientationListener = null
        lastReportedOrientation = null
      }
    }
  }

  private fun setLandscapeUnlocked(unlocked: Boolean) {
    lifecycleOnMain {
      val activity = appContext.currentActivity ?: return@lifecycleOnMain
      try {
        activity.requestedOrientation = if (unlocked) {
          ActivityInfo.SCREEN_ORIENTATION_FULL_USER
        } else {
          ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
      } catch (_: Throwable) {
        // Ignore translucent-activity orientation restrictions on older Android builds.
      }
    }
  }

  private fun engine(): AndroidAudioEngine {
    attached?.let { return it }
    synchronized(this) {
      attached?.let { return it }
      val context = requireNotNull(appContext.reactContext)
      return AndroidAudioEngine.get(context).also {
        it.listeners.add(eventSink)
        attached = it
      }
    }
  }

  private fun <T> onMain(block: () -> T): T {
    if (Looper.myLooper() === main.looper) return block()
    val task = FutureTask(block)
    main.post(task)
    try {
      return task.get(4, TimeUnit.SECONDS)
    } finally {
      task.cancel(false)
    }
  }

  private fun postToEngine(block: (AndroidAudioEngine) -> Unit) {
    val target = engine()
    main.post { block(target) }
  }

  // On a cold launch Expo may deliver queued lifecycle events on the JS thread while
  // holding the module registry lock. The main thread can be posting its own event to
  // that registry, so a lifecycle callback must never wait for the main looper.
  private fun lifecycleOnMain(block: () -> Unit) {
    if (Looper.myLooper() === main.looper) block() else main.post(block)
  }

  override fun definition() = ModuleDefinition {
    Name("SquirmyAudioEngine")

    // Reads the decks' meters (`Spectrum`) without making the engine.
    View(PlayingBarsView::class) {
      Prop("playing") { view: PlayingBarsView, playing: Boolean -> view.playing = playing }
      Prop("color") { view: PlayingBarsView, color: android.graphics.Color? ->
        view.color = color?.let(ColorCompat::toArgb) ?: android.graphics.Color.BLACK
      }
      Prop("scale") { view: PlayingBarsView, scale: Double? -> view.scale = scale ?: 1.0 }
      Prop("covered") { view: PlayingBarsView, covered: Boolean? -> view.covered = covered ?: false }
    }

    View(VisualizerView::class) {
      Prop("mode") { view: VisualizerView, mode: String? -> view.setMode(mode) }
      Prop("playing") { view: VisualizerView, playing: Boolean? -> view.setPlaying(playing ?: false) }
      Prop("overlayDim") { view: VisualizerView, dim: Double? -> view.setOverlayDim((dim ?: 0.0).toFloat()) }
      Prop("reducedMotion") { view: VisualizerView, reduced: Boolean? -> view.setReducedMotion(reduced ?: false) }
      Prop("ambient") { view: VisualizerView, ambient: Boolean? -> view.setAmbient(ambient ?: false) }
      Prop("lightMode") { view: VisualizerView, light: Boolean? -> view.setLightMode(light ?: false) }
      Prop("palette") { view: VisualizerView, palette: Any? -> view.setPalette(palette) }
      Prop("thumbhash") { view: VisualizerView, hash: String? -> view.setThumbhash(hash) }
      Prop("coverUri") { view: VisualizerView, uri: String? -> view.setCoverUri(uri) }
      Prop("bpm") { view: VisualizerView, bpm: Double? -> view.setBpm(bpm) }
      Prop("beatOffsetMs") { view: VisualizerView, ms: Double? -> view.setBeatOffsetMs(ms) }
      Prop("energy") { view: VisualizerView, energy: Double? -> view.setEnergy(energy) }
      Prop("danceability") { view: VisualizerView, danceability: Double? -> view.setDanceability(danceability) }
      Prop("introEndMs") { view: VisualizerView, ms: Double? -> view.setIntroEndMs(ms) }
      Prop("outroStartMs") { view: VisualizerView, ms: Double? -> view.setOutroStartMs(ms) }
      Prop("keyIndex") { view: VisualizerView, index: Double? -> view.setKeyIndex(index?.toInt()) }
      Prop("positionMs") { view: VisualizerView, ms: Double? -> view.setPositionMs(ms ?: 0.0) }
      Prop("positionAt") { view: VisualizerView, at: Double? -> view.setPositionAt(at ?: 0.0) }
      Prop("playbackRate") { view: VisualizerView, rate: Double? -> view.setPlaybackRate(rate ?: 1.0) }
      Prop("remote") { view: VisualizerView, remote: Boolean? -> view.setRemote(remote ?: false) }
      Prop("covered") { view: VisualizerView, covered: Boolean? -> view.setCovered(covered ?: false) }
      Prop("serverOffsetMs") { view: VisualizerView, offset: Double? -> view.setServerOffsetMs(offset ?: 0.0) }
    }

    Events(
      "status", "ended", "interrupted", "resumed", "error", "log",
      "cacheComplete", "cacheDropped", "onRemoteCommand",
      "onVisualizerFrame", "onDeviceOrientation",
    )

    // Makes the engine and warms the codec list off JavaScript; ExoPlayer itself stays lazy until playback.
    AsyncFunction("start") {
      warmCodecs()
      engine()
      Unit
    }.runOnQueue(Queues.MAIN)
    Function("load") { item: AudioItem -> engine().enqueueLoad(item) }
    Function("preload") { item: AudioItem? -> postToEngine { it.preload(item) } }
    Function("play") { engine().enqueuePlay() }
    Function("pause") { engine().enqueuePause() }
    Function("seek") { positionMs: Double -> engine().enqueueSeek(positionMs.toLong()) }
    Function("setRate") { rate: Double -> engine().enqueueSetRate(rate) }
    Function("setGain") { gain: Double -> postToEngine { it.setGain(gain) } }
    Function("stop") { engine().enqueueStop() }
    Function("holdAudioSession") { hold: Boolean -> postToEngine { it.hold(hold) } }
    Function("setEqualizer") { curve: EqualizerCurve? -> postToEngine { it.setEqualizer(curve) } }
    Function("setCrossfade") { seconds: Double -> postToEngine { it.setCrossfade(seconds) } }
    Function("setSmartTransitions") { smart: Boolean -> postToEngine { it.setSmartTransitions(smart) } }
    Function("setFade") { level: Double -> postToEngine { it.setFade(level) } }
    Function("getStatus") {
      (attached ?: AndroidAudioEngine.existing())?.currentStatus() ?: StatusSnapshot().toMap()
    }
    Function("probeCodecs") { codecs() }
    Function("prefetch") { key: String, url: String -> postToEngine { it.prefetch(key, url) } }
    Function("cancelPrefetch") { key: String -> postToEngine { it.cancelPrefetch(key) } }
    Function("clearCache") { prefix: String? -> postToEngine { it.clearCache(prefix) } }

    Function("setVisualizerTelemetryDemand") { active: Boolean, serverOffsetMs: Double? ->
      setTelemetryDemand(active, serverOffsetMs ?: 0.0)
    }
    Function("pushRemoteVisualizerFrame") { payload: EitherOfThree<String, ByteArray, IntArray> ->
      when {
        payload.`is`(String::class) -> RemoteVisualizerBus.pushBase64(payload.first())
        payload.`is`(ByteArray::class) -> RemoteVisualizerBus.push(payload.second())
        payload.`is`(IntArray::class) -> {
          val ints = payload.third()
          RemoteVisualizerBus.push(ByteArray(ints.size) { ints[it].toByte() })
        }
      }
      Unit
    }
    Function("setOrientationWatchEnabled") { enabled: Boolean ->
      setOrientationWatch(enabled)
    }
    Function("setLandscapeUnlocked") { unlocked: Boolean ->
      setLandscapeUnlocked(unlocked)
    }

    Function("startMediaResumeTask") {
      val context = appContext.reactContext as? ReactContext ?: return@Function Unit
      main.post {
        HeadlessJsTaskContext.getInstance(context).startTask(
          HeadlessJsTaskConfig("SquirmyMediaResume", Arguments.createMap(), 0, true))
      }
      Unit
    }
    Function("attachMediaSession") { account: String -> postToEngine { it.attachSession(account) } }
    Function("detachMediaSession") { postToEngine { it.detachSession() } }
    Function("forgetMediaSession") {
      val context = appContext.reactContext?.applicationContext ?: return@Function Unit
      main.post {
        val target = attached ?: AndroidAudioEngine.existing()
        if (target != null) target.forgetSession() else RecentSession(context).select(null)
      }
      Unit
    }
    Function("setRecentItem") { account: String, id: String?, item: NowPlayingItem?, positionMs: Double ->
      postToEngine { engine ->
        if (engine.sessionAttached && engine.recent.account == account) {
          engine.recent.update(id, item, positionMs.toLong())
          engine.service?.refreshPlayer()
        }
      }
    }
    Function("takeActivityResume") {
      val existing = AndroidAudioEngine.existing() ?: return@Function null
      if (!existing.hasPendingActivityResume()) return@Function null
      onMain {
        existing.service?.handOffToActivity()
        existing.activityResume.also { existing.activityResume = null }
      }
    }
    OnActivityEntersForeground {
      val existing = AndroidAudioEngine.existing()
      if (existing != null && existing.hasPendingActivityResume()) {
        lifecycleOnMain { existing.service?.handOffToActivity() }
      }
    }

    AsyncFunction("setNowPlayingItem") { entryId: String, item: NowPlayingItem ->
      engine().setMetadata(entryId, item)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setNowPlayingFavorite") { entryId: String, available: Boolean, active: Boolean, label: String ->
      engine().setFavorite(entryId, available, active, label)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("clearNowPlaying") { engine().clearMetadata() }.runOnQueue(Queues.MAIN)

    OnDestroy {
      setTelemetryDemand(false, 0.0)
      setOrientationWatch(false)
      val current = synchronized(this) { attached.also { attached = null } }
      current?.listeners?.remove(eventSink)
    }
  }
}

internal typealias AudioEventSink = (String, Map<String, Any?>) -> Unit
