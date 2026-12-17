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
  private val main = Handler(Looper.getMainLooper())
  private val eventSink: AudioEventSink = { event, payload -> sendEvent(event, payload) }
  private var attached: AndroidAudioEngine? = null

  private fun engine(): AndroidAudioEngine {
    attached?.let { return it }
    val context = requireNotNull(appContext.reactContext)
    return AndroidAudioEngine.get(context).also {
      it.listeners.add(eventSink)
      attached = it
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

  // On a cold launch Expo may deliver queued lifecycle events on the JS thread while
  // holding the module registry lock. The main thread can be posting its own event to
  // that registry, so a lifecycle callback must never wait for the main looper.
  private fun lifecycleOnMain(block: () -> Unit) {
    if (Looper.myLooper() === main.looper) block() else main.post(block)
  }

  private val codecs by lazy {
    val types = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
      .filterNot { it.isEncoder }.flatMap { it.supportedTypes.toList() }.toSet()
    buildList {
      if ("audio/flac" in types) add("flac")
      if ("audio/alac" in types) add("alac")
      addAll(listOf("aac", "mp3", "wav"))
      if ("audio/opus" in types) add("opus")
    }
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
    Events("status", "ended", "interrupted", "resumed", "error", "log",
      "cacheComplete", "cacheDropped", "onRemoteCommand")

    // Makes the engine without holding up JavaScript; every other command makes it too.
    AsyncFunction("start") { engine(); Unit }.runOnQueue(Queues.MAIN)
    Function("load") { item: AudioItem -> onMain { engine().load(item) } }
    Function("preload") { item: AudioItem? -> onMain { engine().preload(item) } }
    Function("play") { onMain { engine().play() } }
    Function("pause") { onMain { engine().pause() } }
    Function("seek") { positionMs: Double -> onMain { engine().seek(positionMs.toLong()) } }
    Function("setRate") { rate: Double -> onMain { engine().setRate(rate) } }
    Function("setGain") { gain: Double -> onMain { engine().setGain(gain) } }
    Function("stop") { onMain { engine().stop() } }
    Function("holdAudioSession") { hold: Boolean -> onMain { engine().hold(hold) } }
    Function("setEqualizer") { curve: EqualizerCurve? -> onMain { engine().setEqualizer(curve) } }
    Function("setCrossfade") { seconds: Double -> onMain { engine().setCrossfade(seconds) } }
    Function("setSmartTransitions") { smart: Boolean -> onMain { engine().setSmartTransitions(smart) } }
    Function("setFade") { level: Double -> onMain { engine().setFade(level) } }
    Function("getStatus") { onMain { engine().status() } }
    Function("probeCodecs") { codecs }
    Function("prefetch") { key: String, url: String -> onMain { engine().prefetch(key, url) } }
    Function("cancelPrefetch") { key: String -> onMain { engine().cancelPrefetch(key) } }
    Function("clearCache") { prefix: String? -> onMain { engine().clearCache(prefix) } }

    Function("startMediaResumeTask") { onMain {
      val context = appContext.reactContext as ReactContext
      HeadlessJsTaskContext.getInstance(context).startTask(
        HeadlessJsTaskConfig("SquirmyMediaResume", Arguments.createMap(), 0, true))
      Unit
    } }
    Function("attachMediaSession") { account: String -> onMain { engine().attachSession(account) } }
    Function("detachMediaSession") { onMain { engine().detachSession() } }
    Function("forgetMediaSession") { onMain {
      val context = requireNotNull(appContext.reactContext)
      if (attached != null) attached?.forgetSession() else RecentSession(context).select(null)
      Unit
    } }
    Function("setRecentItem") { account: String, id: String?, item: NowPlayingItem?, positionMs: Double ->
      onMain {
        val engine = engine()
        if (engine.sessionAttached && engine.recent.account == account) {
          engine.recent.update(id, item, positionMs.toLong())
          engine.service?.refreshPlayer()
        }
      }
    }
    Function("takeActivityResume") { onMain {
      AndroidAudioEngine.existing()?.let { engine ->
        engine.service?.handOffToActivity()
        engine.activityResume.also { engine.activityResume = null }
      }
    } }
    OnActivityEntersForeground { lifecycleOnMain { AndroidAudioEngine.existing()?.service?.handOffToActivity() } }

    AsyncFunction("setNowPlayingItem") { entryId: String, item: NowPlayingItem ->
      engine().setMetadata(entryId, item)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setNowPlayingFavorite") { entryId: String, available: Boolean, active: Boolean, label: String ->
      engine().setFavorite(entryId, available, active, label)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("clearNowPlaying") { engine().clearMetadata() }.runOnQueue(Queues.MAIN)

    OnDestroy {
      lifecycleOnMain {
        attached?.listeners?.remove(eventSink)
        attached = null
      }
    }
  }
}

internal typealias AudioEventSink = (String, Map<String, Any?>) -> Unit
