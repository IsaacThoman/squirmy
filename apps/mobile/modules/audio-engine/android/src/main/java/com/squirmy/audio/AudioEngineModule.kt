package com.squirmy.audio

import android.media.MediaCodecList
import android.os.Handler
import android.os.Looper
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
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.cancel

internal class RemoteSync : Record {
  @Field val positionMs: Double = 0.0
  @Field val anchorMs: Double = 0.0
  @Field val rate: Double = 0.0
}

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
class AudioEngineModule internal constructor(
  private val nowPlayingQueueOverride: CoroutineScope?,
) : Module() {
  constructor() : this(null)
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

  private var publishing = false

  @Synchronized private fun publish(enabled: Boolean) {
    if (publishing == enabled) return
    publishing = enabled
    if (enabled) Spectrum.addVisualizer() else Spectrum.removeVisualizer()
  }

  private val main by lazy { Handler(Looper.getMainLooper()) }
  // Expo's Queues.MAIN uses Dispatchers.Main (async Handler messages), which bypass Android's
  // MessageQueue sync barriers and can overtake synchronous main.post commands such as load,
  // holdAudioSession and stop. Keep Now Playing metadata updates on this same synchronous
  // main Handler so they stay in FIFO order behind playback commands.
  private val nowPlayingQueue: CoroutineScope by lazy {
    nowPlayingQueueOverride ?: CoroutineScope(
      SupervisorJob() + main.asCoroutineDispatcher("SquirmyAudioMain")
    )
  }
  private val eventSink: AudioEventSink = { event, payload -> sendEvent(event, payload) }
  @Volatile private var attached: AndroidAudioEngine? = null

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
      Prop("scene") { view: VisualizerView, scene: VisualizerScene? ->
        view.scene = scene ?: VisualizerScene()
      }
    }
    Function("setVisualizerPublishing") { enabled: Boolean -> publish(enabled) }
    Function("readVisualizer") {
      if (publishing) Spectrum.visualizerFrame(System.nanoTime())?.summary() else null
    }
    Function("setRemoteVisualizer") { values: List<Double>? -> RemoteVisualizer.set(values) }
    Function("setRemoteEnvelope") { bytes: ByteArray? -> RemoteVisualizer.setEnvelope(bytes) }
    Function("setRemoteSync") { sync: RemoteSync? ->
      if (sync == null) RemoteVisualizer.setSync(null, null, null)
      else RemoteVisualizer.setSync(sync.positionMs, sync.anchorMs, sync.rate)
    }
    Events("status", "ended", "interrupted", "resumed", "error", "log",
      "cacheComplete", "cacheDropped", "onRemoteCommand")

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
    Function("clearPendingMediaResume") { requestId: String ->
      val existing = attached ?: AndroidAudioEngine.existing() ?: return@Function Unit
      main.post { existing.clearPendingResume(requestId) }
      Unit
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
    }.runOnQueue(nowPlayingQueue)
    AsyncFunction("setNowPlayingFavorite") { entryId: String, available: Boolean, active: Boolean, label: String ->
      engine().setFavorite(entryId, available, active, label)
    }.runOnQueue(nowPlayingQueue)
    AsyncFunction("clearNowPlaying") { engine().clearMetadata() }.runOnQueue(nowPlayingQueue)

    OnDestroy {
      nowPlayingQueue.cancel()
      publish(false)
      RemoteVisualizer.set(null)
      RemoteVisualizer.setEnvelope(null)
      RemoteVisualizer.setSync(null, null, null)
      val current = synchronized(this) { attached.also { attached = null } }
      current?.listeners?.remove(eventSink)
    }
  }
}

internal typealias AudioEventSink = (String, Map<String, Any?>) -> Unit
